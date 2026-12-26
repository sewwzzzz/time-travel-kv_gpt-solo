"""FastAPI 路由入口。骨架阶段仅提供健康检查，模型实现时按 contracts/api.md 扩展。"""

from fastapi import FastAPI

app = FastAPI(title="Time-Travel KV Store")


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}
