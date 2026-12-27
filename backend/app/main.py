"""同源 JSON 接口，见 contracts/api.md。"""

import json
import re
from collections.abc import Callable, Coroutine
from typing import Annotated, Any
from urllib.parse import unquote

from fastapi import FastAPI, Query, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, RedirectResponse
from fastapi.routing import APIRoute
from pydantic import AfterValidator, BaseModel, ConfigDict, Field, field_validator
from pydantic.json_schema import SkipJsonSchema
from starlette.responses import Response

from .storage import (
    MAX_VERSION,
    Entry,
    MissingKey,
    MissingVersion,
    Snapshot,
    StaleVersion,
    StorageError,
    Store,
)


def validate_key(key: str) -> str:
    if not key.strip() or any(char in key for char in "\0\r\n"):
        raise ValueError("键名不能为空或包含换行或空字符")
    return key


Key = Annotated[str, AfterValidator(validate_key)]
Version = Annotated[int, Field(strict=True, ge=0, le=MAX_VERSION)]


class WriteBody(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")
    key: Key
    value: str


class RollbackBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    version: Version
    expected_version: Version | SkipJsonSchema[None] = Field(
        default_factory=lambda: None
    )

    @field_validator("expected_version")
    @classmethod
    def reject_null(cls, value: int | None) -> int:
        if value is None:
            raise ValueError("请提供有效版本号")
        return value


class History(BaseModel):
    entries: list[Entry]


class Problem(BaseModel):
    code: str
    message: str


class ErrorBody(BaseModel):
    error: Problem


class InvalidArgument(Exception):
    """只传固定提示，不回显请求内容。"""


def unique_fields(pairs: list[tuple[str, object]]) -> dict[str, object]:
    fields = dict(pairs)
    if len(fields) != len(pairs):
        raise InvalidArgument("请删除重复的 JSON 字段")
    # 转义的孤立代理码能通过字节解码，但不能作为 Unicode 文本落盘。
    for key, value in pairs:
        key.encode("utf-8")
        if isinstance(value, str):
            value.encode("utf-8")
    return fields


async def check_json(request: Request) -> None:
    types = request.headers.getlist("content-type")
    if len(types) != 1:
        raise InvalidArgument("请指定唯一的 Content-Type: application/json")
    media, *params = (part.strip().lower() for part in types[0].split(";"))
    if media != "application/json":
        raise InvalidArgument("写入和回滚只接受 application/json")
    if params and (
        len(params) != 1
        or not re.fullmatch(r'charset\s*=\s*(utf-8|"utf-8")', params[0])
    ):
        raise InvalidArgument("请使用 application/json 和 UTF-8 字符集")

    raw = await request.body()
    try:
        # 传给 loads 的必须是文本。无 BOM 的 UTF-16/32 可能只含 ASCII 和 NUL。
        if b"\x00" in raw:
            raise InvalidArgument("请使用 UTF-8 编码，JSON 中不能有原始空字节")
        obj = json.loads(raw.decode("utf-8"), object_pairs_hook=unique_fields)
    except UnicodeDecodeError as exc:
        raise InvalidArgument("请求正文必须使用有效的 UTF-8 编码") from exc
    except UnicodeEncodeError as exc:
        raise InvalidArgument("请使用有效的 Unicode 字符，代理码必须成对") from exc
    except (ValueError, RecursionError) as exc:
        raise InvalidArgument("JSON 格式错误，请检查引号、逗号和括号") from exc
    if not isinstance(obj, dict):
        raise InvalidArgument("请求正文必须是 JSON 对象")


def check_query(request: Request) -> None:
    try:
        query = request.scope["query_string"].decode("ascii")
        if re.search(r"%(?![0-9a-fA-F]{2})", query):
            raise ValueError
        unquote(query, errors="strict")
    except ValueError as exc:
        raise InvalidArgument(
            "查询参数编码有误，请用 UTF-8 和有效的百分号编码"
        ) from exc
    pairs = request.query_params.multi_items()
    if len(pairs) != len(request.query_params):
        raise InvalidArgument("请删除重复的查询参数")
    if pairs and (
        request.method not in {"GET", "DELETE"}
        or request.url.path not in {"/api/keys", "/api/history"}
        or set(request.query_params) != {"key"}
    ):
        raise InvalidArgument("此接口不支持这些查询参数，请移除多余参数")


class ContractRoute(APIRoute):
    def get_route_handler(self) -> Callable[[Request], Coroutine[Any, Any, Response]]:
        handle = super().get_route_handler()

        async def checked(request: Request) -> Response:
            # 在框架按媒体类型和 BOM 自动解析 JSON 之前检查原始请求。
            check_query(request)
            if request.method == "POST":
                await check_json(request)
            return await handle(request)

        return checked


app = FastAPI(
    title="Time-Travel KV Store",
    docs_url=None,
    redoc_url=None,
    responses={status: {"model": ErrorBody} for status in (404, 409, 422, 503)},
)
app.router.route_class = ContractRoute
store = Store()


def invalid(message: str) -> JSONResponse:
    return JSONResponse(
        {"error": {"code": "INVALID_ARGUMENT", "message": message}}, 422
    )


@app.exception_handler(InvalidArgument)
async def argument_error(request: Request, exc: InvalidArgument) -> JSONResponse:
    return invalid(str(exc))


@app.exception_handler(RequestValidationError)
async def invalid_argument(
    request: Request, exc: RequestValidationError
) -> JSONResponse:
    messages = {
        "key": "请输入非空的单行字符串键名",
        "value": "值必须是字符串，可以为空字符串",
        "version": f"版本号必须是 0 至 {MAX_VERSION} 的整数",
        "expected_version": f"预期版本号必须是 0 至 {MAX_VERSION} 的整数，或省略该字段",
    }
    error = exc.errors()[0]
    if error["type"] == "extra_forbidden":
        return invalid("请移除当前接口不支持的额外字段")
    return invalid(
        messages.get(
            error["loc"][1] if len(error["loc"]) > 1 else "",
            "请检查 JSON 对象的必填字段和类型",
        )
    )


ERRORS = {
    MissingKey: (404, "KEY_NOT_FOUND", "键不存在或已删除"),
    MissingVersion: (404, "VERSION_NOT_FOUND", "指定的版本不存在"),
    StaleVersion: (409, "VERSION_CONFLICT", "当前版本已变化，请刷新后重新确认"),
    StorageError: (503, "STORAGE_ERROR", "存储不可用，请检查磁盘和文件权限"),
}


async def store_error(request: Request, exc: Exception) -> JSONResponse:
    status, code, message = ERRORS[type(exc)]
    return JSONResponse({"error": {"code": code, "message": message}}, status)


for error_type in ERRORS:
    app.add_exception_handler(error_type, store_error)


@app.get("/docs", include_in_schema=False)
def docs() -> RedirectResponse:
    # 使用本机接口定义，避免默认文档页面加载外部脚本。
    return RedirectResponse("/openapi.json")


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/api/store")
def snapshot() -> Snapshot:
    return store.snapshot()


@app.post("/api/keys")
def write(body: WriteBody) -> Entry:
    return store.put(body.key, body.value)


@app.get("/api/keys")
def read(key: Annotated[Key, Query()]) -> Entry:
    return store.get(key)


@app.delete("/api/keys")
def delete(key: Annotated[Key, Query()]) -> Entry:
    return store.delete(key)


@app.get("/api/history")
def history(key: Annotated[Key, Query()]) -> History:
    return History(entries=store.history(key))


@app.post("/api/rollback")
def rollback(body: RollbackBody) -> dict[str, int]:
    store.rollback(body.version, body.expected_version)
    return {"version": body.version}
