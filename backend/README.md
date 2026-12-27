# 后端 · 时间旅行 KV 存储 API

基于 Python FastAPI 的本地键值服务，同源 UTF-8 JSON 接口，实现写入/读取/删除、单键变更历史与全库版本回滚；数据持久化在仓库根的 `data/`（SQLite），服务重启后保留。

## 目录

```
backend/
├── app/
│   ├── main.py         # FastAPI 路由、严格参数校验、统一错误映射
│   ├── storage.py      # 唯一持久化层：SQLite 变更记录、快照/回滚逻辑
│   └── __init__.py
├── tests/
│   ├── test_health.py  # /health 自检
│   └── test_store.py   # 覆盖 REQ-0006-01~06 的接口测试（临时隔离 data/）
├── requirements.txt    # fastapi、uvicorn、httpx、pytest、ruff、mypy
└── pyproject.toml      # pytest pythonpath、ruff src 配置
```

## 运行

Python 3.13，依赖见 `requirements.txt`。在项目根目录执行 `npm run dev:backend`（等价于 `python -m uvicorn app.main:app --app-dir backend --no-access-log --reload`），监听 `127.0.0.1:8000`；也可在本目录启动 uvicorn。离线安装可用 `python -m pip install --no-index --find-links <本地轮子目录> -r requirements.txt`。

| 检查（在仓库根目录执行） | 说明 |
| --- | --- |
| `python -m pytest -q backend` | 后端测试 |
| `python -m mypy --ignore-missing-imports backend/app` | 类型检查 |
| `python -m ruff check backend` | 代码风格检查 |

## 接口与数据

- 路由、字段格式、错误码与重试约定见 `contracts/api.md`，机器定义见运行中的 `/openapi.json`（`/docs` 重定向到它，不加载外部脚本）。
- `GET /health` 存活检查；`/api/store`、`/api/keys`、`/api/history`、`/api/rollback` 为业务端点。
- 版本 `0` 恒为空库；每次成功写入或删除分配严格递增版本，回滚后不复用编号并永久移除更大版本的记录。
- 数据只落在 `backend/app/storage.py` 定义的 `data/` 下，测试通过 monkeypatch 将 `DATA_DIR` 指到临时目录以隔离运行期数据。

## 约束

- 业务红线（见 `docs/10-architecture/红线与约束.md` 第 11~13 条）：持久化收口到 `storage.py` 且只写 `data/`、不碰 HTTP 请求对象；前后端不互相依赖；每条验收标准有对应测试且测试名标注 REQ ID。
- 严格校验重复字段、重复查询参数、非法编码与类型，错误统一返回 `{"error":{"code":...,"message":...}}`；失败不产生新版本。
