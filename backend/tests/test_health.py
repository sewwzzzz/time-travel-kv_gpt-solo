"""后端测试骨架：每条验收标准 REQ-0001-0N 应有对应测试。"""

from fastapi.testclient import TestClient

from app.main import app

client = TestClient(app)


def test_health() -> None:
    """骨架自检：健康检查返回 ok。"""
    resp = client.get("/health")
    assert resp.status_code == 200
    assert resp.json() == {"status": "ok"}
