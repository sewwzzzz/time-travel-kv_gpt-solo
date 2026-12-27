"""通过接口核对全库状态。所有数据库均位于隔离的临时 data/ 下。"""

import hashlib
import json
import sqlite3
import subprocess
import sys
from contextlib import closing
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app import storage
from app.main import app


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(storage, "DATA_DIR", tmp_path / "data")
    with TestClient(app, raise_server_exceptions=False) as test_client:
        yield test_client


def write(client, key, value):
    response = client.post("/api/keys", json={"key": key, "value": value})
    assert response.status_code == 200, response.text
    return response.json()


def read(client, key):
    return client.get("/api/keys", params={"key": key})


def history(client, key):
    return client.get("/api/history", params={"key": key}).json()["entries"]


def snapshot(client):
    return client.get("/api/store").json()


def reopen(script):
    # 新 Python 进程重新构造服务，无法共享父进程内存。
    return subprocess.run(
        [
            sys.executable,
            "-c",
            """
from app import storage
from app.main import app
from fastapi.testclient import TestClient
from pathlib import Path
import sys
storage.DATA_DIR = Path(sys.argv[1])
client = TestClient(app)
"""
            + script,
            str(storage.DATA_DIR),
        ],
        cwd=Path(__file__).parents[1],
        capture_output=True,
        check=False,
        timeout=45,
    )


def test_REQ_0006_01_overwrite_and_restart(client):
    key = " 空 /+?&# "
    write(client, key, "")
    latest = write(client, key, "第一行\n第二行 🚀")
    assert latest["version"] == 2
    assert read(client, key).json() == latest
    result = reopen(
        f"assert client.get('/api/keys', params={{'key':{key!r}}}).json() == {latest!r}"
    )
    assert result.returncode == 0, result.stderr


def test_REQ_0006_02_delete_only_one(client):
    write(client, "a", "1")
    other = write(client, "b", "")
    deleted = client.delete("/api/keys?key=a")
    assert deleted.json()["value"] == "1"
    assert read(client, "a").status_code == 404
    assert read(client, "b").json() == other
    assert client.delete("/api/keys?key=a").json()["error"]["code"] == "KEY_NOT_FOUND"
    assert snapshot(client)["items"] == [other]
    assert snapshot(client)["version"] == 3


def test_REQ_0006_03_interleaved_history(client):
    assert history(client, "a") == []
    write(client, "a", "old")
    write(client, "b", "other")
    write(client, "a", "new")
    client.delete("/api/keys?key=a")
    assert history(client, "a")[-1]["operation"] == "delete"
    write(client, "a", "back")
    entries = history(client, "a")
    assert [(e["version"], e["operation"], e["value"]) for e in entries] == [
        (1, "put", "old"),
        (3, "put", "new"),
        (4, "delete", "new"),
        (5, "put", "back"),
    ]
    assert all(e["timestamp"].endswith("+00:00") for e in entries)


def test_REQ_0006_04_restore_whole_store(client):
    write(client, "a", "one")
    write(client, "b", "two")
    write(client, "c", "three")
    client.delete("/api/keys?key=c")
    before = snapshot(client)
    client.delete("/api/keys?key=a")
    write(client, "b", "later")
    write(client, "c", "again")
    write(client, "d", "extra")
    assert client.post(
        "/api/rollback", json={"version": 4, "expected_version": 8}
    ).json() == {"version": 4}
    assert snapshot(client) == before
    assert history(client, "d") == []
    assert [e["version"] for e in history(client, "c")] == [3, 4]
    assert client.post("/api/rollback", json={"version": 4}).status_code == 200
    assert client.post("/api/rollback", json={"version": 0}).status_code == 200
    assert snapshot(client) == {"version": 0, "items": [], "changes": []}


def test_REQ_0006_05_branch_and_reopen(client):
    first = write(client, "a", "origin")
    write(client, "a", "discarded")
    client.post("/api/rollback", json={"version": 1})
    new = write(client, "a", "new")
    assert new["version"] == 3
    assert client.post("/api/rollback", json={"version": 2}).status_code == 404
    assert history(client, "a") == [first, new]
    result = reopen(f"assert client.get('/api/store').json() == {snapshot(client)!r}")
    assert result.returncode == 0, result.stderr
    client.post("/api/rollback", json={"version": 0})
    assert write(client, "a", "fresh")["version"] == 4
    assert len(history(client, "a")) == 1


def test_REQ_0006_06_bad_arguments_do_not_mutate(client):
    write(client, "safe", "keep")
    before = snapshot(client)
    for bad in (True, None, -1, 1.0, "1", 2**53, {}, []):
        resp = client.post("/api/rollback", json={"version": bad})
        assert resp.status_code == 422 and resp.json()["error"]["message"]
    for key, value in [
        (" ", ""),
        ("", "1"),
        ("\na", ""),
        (1, ""),
        ("safe", 0),
        ("safe", False),
        ("safe", []),
        ("safe", None),
        ("safe", {}),
    ]:
        resp = client.post("/api/keys", json={"key": key, "value": value})
        assert (
            resp.status_code == 422
            and resp.json()["error"]["code"] == "INVALID_ARGUMENT"
        )
    for query in ("", "?key=", "?key=+", "?key=x&key=safe", "?key=safe&force=1"):
        assert client.delete("/api/keys" + query).status_code == 422
    for body in (
        {},
        {"version": 0, "other": 1},
        {"version": 0, "expected_version": None},
    ):
        assert client.post("/api/rollback", json=body).status_code == 422
    assert client.post("/api/keys", content="{").status_code == 422
    missing = client.post("/api/rollback", json={"version": 42})
    assert (
        missing.status_code == 404
        and missing.json()["error"]["code"] == "VERSION_NOT_FOUND"
    )
    stale = client.post("/api/rollback", json={"version": 0, "expected_version": 0})
    assert (
        stale.status_code == 409 and stale.json()["error"]["code"] == "VERSION_CONFLICT"
    )
    assert snapshot(client) == before
    assert write(client, "safe", "after")["version"] == 2


def test_REQ_0006_04_crash_during_truncation(client):
    write(client, "a", "x" * 100000)
    before = snapshot(client)
    result = reopen("""
import os
with storage.Store()._transaction(write=True) as db:
    db.execute("PRAGMA cache_size = 2")
    db.execute("DELETE FROM changes")
    os._exit(17)
""")
    assert result.returncode == 17, result.stderr
    assert snapshot(client) == before


def test_REQ_0006_06_corruption_is_not_reset(client):
    storage.DATA_DIR.mkdir()
    damaged = storage.DATA_DIR / "store.sqlite3"
    damaged.write_bytes(b"invalid sqlite file" * 10)
    original = damaged.read_bytes()
    response = client.post("/api/keys", json={"key": "x", "value": "y"})
    assert response.status_code == 503
    assert response.json()["error"]["code"] == "STORAGE_ERROR"
    assert damaged.read_bytes() == original


def test_REQ_0006_06_reject_ambiguous_input(client):
    write(client, "\ufffd", "keep")
    write(client, "%XX", "keep")
    before = snapshot(client)
    for query in ("%FF", "%XX"):
        assert client.delete("/api/keys?key=" + query).status_code == 422
    for body in (b'{"version":2,"version":0}', b'{"version":\xff}'):
        response = client.post(
            "/api/rollback", content=body, headers={"content-type": "application/json"}
        )
        assert response.status_code == 422
        assert response.json()["error"]["code"] == "INVALID_ARGUMENT"
    assert snapshot(client) == before


KEYS = "/api/keys"
ROLLBACK = "/api/rollback"
HISTORY = "/api/history"
STORE = "/api/store"
JSON = "application/json"
LIMIT = 2**53 - 1
KEY_ROUTES = (("GET", KEYS), ("DELETE", KEYS), ("GET", HISTORY))
WRITES = ((KEYS, {"key": "a", "value": "NEW"}), (ROLLBACK, {"version": 0}))


def full_snapshot(client, keys):
    """同时核对两个读视图，保留时间、操作、错误体和所有历史。"""
    state = client.get(STORE)
    assert state.status_code == 200
    reads, histories = {}, {}
    for key in keys:
        response = read(client, key)
        reads[key] = response.status_code, response.json()
        histories[key] = history(client, key)
    return state.json(), reads, histories


def wire_cases():
    """按独立评审 W1–132 的顺序构造原始请求，不依赖工作区的评审日志。"""

    def case(method, path, body=None, hint="", *, media=JSON, extra=None, status=422):
        if body is not None and not isinstance(body, bytes):
            body = json.dumps(body).encode()
        return method, path, body, media, extra, status, hint

    for path, obj in WRITES:
        raw = json.dumps(obj, separators=(",", ":"))
        for encoding in (
            "utf-16",
            "utf-32",
            "utf-16-le",
            "utf-16-be",
            "utf-32-le",
            "utf-32-be",
        ):
            yield case("POST", path, raw.encode(encoding), "UTF-8")
        yield case("POST", path, raw.encode().replace(b'"', b'"\xff', 1), "UTF-8")
        for media in ("text/plain", "application/other+json", None):
            yield case("POST", path, raw.encode(), "application/json", media=media)
        yield case("POST", path + "?SECRET=1", obj, "不支持")
        yield case("POST", path + "?key=a&key=b", obj, "重复")
        yield case("POST", path, {**obj, "SECRET": 7}, "额外")
        yield case("POST", path, {})
        yield case("POST", path, b"{", "JSON 格式")
        yield case(
            "POST", path, ('{"' + next(iter(obj)) + '":1,' + raw[1:]).encode(), "重复"
        )
        yield case("POST", path, [], "对象")
        yield case("POST", path, b"null", "对象")

    for query, alias in (("%FF", "�"), ("%ZZ", "%ZZ"), ("%2", "%2"), ("%C3%28", "�(")):
        for method, path in KEY_ROUTES:
            yield case(method, path + "?key=" + query, extra=alias, hint="编码")
    for method, path in KEY_ROUTES:
        for query in (
            "",
            "?key=",
            "?key=+",
            "?key=a&key=b",
            "?key=a&SECRET=x",
            "?key=a%00",
            "?key=a%0D",
            "?key=a%0A",
        ):
            hint = (
                "重复" if "&key" in query else "不支持" if "SECRET" in query else "键名"
            )
            yield case(method, path + query, hint=hint)

    for field in ("version", "expected_version", "key", "value"):
        is_number = field in {"version", "expected_version"}
        path, obj = (
            (ROLLBACK, {"version": 0, "expected_version": 2})
            if is_number
            else WRITES[0]
        )
        if field != "expected_version":
            yield case("POST", path, {k: v for k, v in obj.items() if k != field})
        duplicate = ('{"' + field + '":1,' + json.dumps(obj)[1:]).encode()
        yield case("POST", path, duplicate, "重复")
        values = [False, True, None, [], {}, 0.0]
        values += [-1, "1", LIMIT + 1, LIMIT] if is_number else [1, -1]
        if field == "expected_version":
            values.append(0)
        for value in values:
            status = 422
            if type(value) is int and is_number and 0 <= value <= LIMIT:
                status = 404 if field == "version" else 409
            hint = "整数" if status == 422 and is_number else ""
            yield case("POST", path, {**obj, field: value}, hint, status=status)

    for key in ("", " ", "\t", "a\n", "a\r", "\0", "\ud800"):
        yield case("POST", KEYS, {"key": key, "value": "NEW"})
    yield case("POST", KEYS, {"key": "a", "value": "\ud800"}, "Unicode")
    yield case("DELETE", KEYS + "?key=missing", extra="other", status=404)
    yield case("POST", ROLLBACK, {"version": 3}, status=404)
    for path in (STORE, "/health"):
        yield case("GET", path + "?key=a", hint="不支持")
    yield case("POST", ROLLBACK, {"version": 0, "key": "SECRET"}, "额外")
    yield case("POST", KEYS, {"key": "a", "value": "NEW", "version": 1}, "额外")
    yield case("POST", KEYS, b'{"key":"a","value":"\xed\xa0\x80"}', "UTF-8")
    yield case("POST", ROLLBACK, b'{"version":"\xed\xa0\x80"}', "UTF-8")


def assert_rejected(client, method, path, body, media, extra, status, hint):
    keys = ["a", "b"] + ([extra] if extra else [])
    for key in keys:
        write(client, key, "keep-" + key)
    before = full_snapshot(client, keys)
    headers = {"Content-Type": media} if body is not None and media else {}
    response = client.request(method, path, headers=headers, content=body)
    after = full_snapshot(client, keys)
    next_id = write(client, "probe", "next")["version"]
    assert (response.status_code, after, next_id) == (status, before, len(keys) + 1)
    error = response.json()["error"]
    codes = {
        422: "INVALID_ARGUMENT",
        409: "VERSION_CONFLICT",
        404: "KEY_NOT_FOUND" if method == "DELETE" else "VERSION_NOT_FOUND",
    }
    assert error["code"] == codes[status]
    assert "SECRET" not in response.text
    assert error["message"] and hint in error["message"]
    assert error["message"] != "请求参数或 JSON 格式不正确"


@pytest.mark.parametrize(
    "case", [pytest.param(case, id=f"W{i}") for i, case in enumerate(wire_cases(), 1)]
)
def test_REQ_0006_06_wire(client, case):
    assert_rejected(client, *case)


@pytest.mark.parametrize("path,obj", WRITES)
@pytest.mark.parametrize("encoding", ["utf-16-be", "utf-32-be", "wrong-charset"])
def test_REQ_0006_06_B1_B2_extra_encodings(client, path, obj, encoding):
    raw = json.dumps(obj)
    if encoding == "wrong-charset":
        body, media = raw.encode(), JSON + "; charset=utf-16"
    else:
        body, media = ("\ufeff" + raw).encode(encoding), JSON
    assert_rejected(client, "POST", path, body, media, None, 422, "UTF-8")


@pytest.mark.parametrize("field", ["key", "value"])
@pytest.mark.parametrize("bad", [b"\\ud800", b"\\udfff", b"\xed\xa0\x80"])
def test_REQ_0006_06_B3_invalid_unicode(client, field, bad):
    body = (
        json.dumps({"key": "a", "value": "ok", field: "BAD"})
        .encode()
        .replace(b"BAD", bad)
    )
    hint = "UTF-8" if bad.startswith(b"\xed") else "Unicode"
    assert_rejected(client, "POST", KEYS, body, JSON, None, 422, hint)


@pytest.mark.parametrize("escaped", [False, True])
def test_REQ_0006_01_valid_utf8_and_pairs(client, escaped):
    headers = {"Content-Type": "application/json; charset=UTF-8"}
    for key in ("�", "%FF", "中文🚀", "�("):
        obj = {"key": key, "value": "中文🚀\n \t\0�"}
        raw = json.dumps(obj, ensure_ascii=escaped).encode()
        result = client.post(KEYS, content=raw, headers=headers)
        assert result.status_code == 200
        assert read(client, key).json()["value"] == obj["value"]
        assert history(client, key) == [result.json()]
    assert client.delete(KEYS, params={"key": "�"}).status_code == 200
    assert read(client, "�").status_code == 404
    assert read(client, "%FF").status_code == 200
    assert (
        client.post(ROLLBACK, content=b'{"version":0}', headers=headers).status_code
        == 200
    )


@pytest.mark.parametrize(
    "method,path,body,normal",
    [
        ("GET", STORE, None, 200),
        ("GET", KEYS + "?key=a", None, 404),
        ("GET", HISTORY + "?key=a", None, 200),
        ("DELETE", KEYS + "?key=a", None, 404),
        ("POST", KEYS, {"key": "a", "value": "new"}, 200),
        ("POST", ROLLBACK, {"version": 0}, 200),
    ],
)
@pytest.mark.parametrize(
    "raw", [None, b"", b"invalid sqlite file" * 10], ids=["new", "empty", "damaged"]
)
def test_REQ_0006_06_B4_all_routes(client, method, path, body, normal, raw):
    db = storage.DATA_DIR / "store.sqlite3"
    if raw is not None:
        db.parent.mkdir()
        db.write_bytes(raw)
    for attempt in range(3):
        response = client.request(method, path, json=body)
        health = client.get("/health")
        assert (health.status_code, health.json()) == (200, {"status": "ok"})
        if raw is None:
            assert response.status_code == normal and db.stat().st_size > 0
            if path == KEYS:
                assert response.json()["version"] == attempt + 1
        else:
            actual = db.read_bytes()
            assert (response.status_code, len(actual)) == (503, len(raw))
            assert response.json()["error"]["code"] == "STORAGE_ERROR"
            assert actual == raw
            assert hashlib.sha256(actual).digest() == hashlib.sha256(raw).digest()


def test_REQ_0006_06_B5_schema_and_runtime(client):
    schema = client.get("/openapi.json").json()["components"]["schemas"]["RollbackBody"]
    assert schema["required"] == ["version"]
    for name in ("version", "expected_version"):
        field = schema["properties"][name]
        assert field.get("type") == "integer" and "anyOf" not in field
        assert "default" not in field and not field.get("nullable")
        assert (field["minimum"], field["maximum"]) == (0, LIMIT)
    for body in ({"version": 0}, {"version": 0, "expected_version": 0}):
        assert client.post(ROLLBACK, json=body).status_code == 200
    write(client, "a", "first")
    with closing(sqlite3.connect(storage.DATA_DIR / "store.sqlite3")) as db, db:
        db.execute(
            "UPDATE sqlite_sequence SET seq=? WHERE name='changes'", (LIMIT - 1,)
        )
    assert write(client, "b", "last")["version"] == LIMIT
    before = full_snapshot(client, ["a", "b"])
    assert client.post(KEYS, json={"key": "a", "value": "overflow"}).status_code == 503
    assert full_snapshot(client, ["a", "b"]) == before
    assert (
        client.post(
            ROLLBACK, json={"version": LIMIT, "expected_version": LIMIT}
        ).status_code
        == 200
    )
    assert (
        client.post(
            ROLLBACK, json={"version": 0, "expected_version": LIMIT}
        ).status_code
        == 200
    )
    assert client.post(KEYS, json={"key": "a", "value": "overflow"}).status_code == 503
    assert snapshot(client)["version"] == 0


@pytest.mark.parametrize("operation", ["put", "delete", "rollback"])
@pytest.mark.parametrize("when", ["before", "after"])
def test_REQ_0006_04_commit_boundary(client, operation, when):
    keys = ["a", "b", "c"]
    write(client, "a", "old")
    write(client, "b", "keep")
    two = full_snapshot(client, keys)
    write(client, "c", "x" * 100000)
    write(client, "a", "more")
    four = full_snapshot(client, keys)
    result = reopen(f"""
import os, sqlite3
original = sqlite3.connect
class Crash(sqlite3.Connection):
    def __exit__(self, *args):
        assert args[0] is None
        if {when!r} == 'before':
            os._exit(71)
        super().__exit__(*args)
        os._exit(72)
def connect(*args, **kwargs):
    conn = original(*args, **kwargs, factory=Crash)
    conn.execute("PRAGMA cache_size=2")
    return conn
sqlite3.connect = connect
store = storage.Store()
actions = {{'rollback': lambda: store.rollback(2, 4), 'put': lambda: store.put('a', 'fresh'),
           'delete': lambda: store.delete('a')}}
actions[{operation!r}]()
""")
    assert result.returncode == (71 if when == "before" else 72), result.stderr
    recovered = full_snapshot(client, keys)
    if when == "before":
        assert recovered == four
    elif operation == "rollback":
        assert recovered == two
    else:
        state, reads, histories = recovered
        assert state["version"] == 5 and state["changes"][1:] == four[0]["changes"]
        for key in ("b", "c"):
            assert reads[key] == four[1][key] and histories[key] == four[2][key]
        assert histories["a"][:-1] == four[2]["a"]
        assert histories["a"][-1]["operation"] == operation
        assert histories["a"][-1]["value"] == (
            "fresh" if operation == "put" else "more"
        )
        assert reads["a"][0] == (200 if operation == "put" else 404)
    assert write(client, "probe", "next")["version"] == (
        6 if when == "after" and operation != "rollback" else 5
    )


def test_REQ_0006_01_B6_verify_lost_receipt_and_B7_stale_rollback(client):
    # 模拟客户端未收到提交回执。通过读取与历史核对，无需再写一次。
    keys = ["Alpha", "Bravo"]
    write(client, "Alpha", "old")
    write(client, "Bravo", "")
    client.post(KEYS, json={"key": "Alpha", "value": "changed"})
    verified = full_snapshot(client, keys)
    assert verified[0]["version"] == 3
    assert verified[1]["Alpha"][1]["value"] == "changed"
    assert [row["version"] for row in verified[2]["Alpha"]] == [1, 3]
    write(client, "Bravo", "outside")
    current = full_snapshot(client, keys)
    stale = client.post(ROLLBACK, json={"version": 0, "expected_version": 3})
    assert stale.status_code == 409
    assert stale.json()["error"]["code"] == "VERSION_CONFLICT"
    assert full_snapshot(client, keys) == current
    assert (
        client.post(ROLLBACK, json={"version": 0, "expected_version": 4}).status_code
        == 200
    )
    assert write(client, "probe", "next")["version"] == 5


def test_REQ_0006_05_review_branch_sequence(client):
    keys = ["a", "b", "c"]
    empty = full_snapshot(client, keys)
    write(client, "a", "a1")
    write(client, "b", "b1")
    write(client, "a", "a1")
    assert client.delete(KEYS + "?key=a").status_code == 200
    four = full_snapshot(client, keys)
    write(client, "c", "c1")
    write(client, "a", "a2")
    assert client.delete(KEYS + "?key=b").status_code == 200
    write(client, "c", "c2")
    assert (
        client.post(ROLLBACK, json={"version": 4, "expected_version": 8}).status_code
        == 200
    )
    assert full_snapshot(client, keys) == four
    assert write(client, "c", "branch")["version"] == 9
    branch = full_snapshot(client, keys)
    assert client.post(ROLLBACK, json={"version": 8}).status_code == 404
    assert full_snapshot(client, keys) == branch
    assert write(client, "b", "b2")["version"] == 10
    assert client.post(ROLLBACK, json={"version": 0}).status_code == 200
    assert full_snapshot(client, keys) == empty
    assert write(client, "a", "again")["version"] == 11
