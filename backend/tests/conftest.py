import os
import tempfile
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

DB_FILE = Path(tempfile.mkdtemp()) / "test.db"
os.environ["DATABASE_URL"] = f"sqlite:///{DB_FILE}"
os.environ["UPLOAD_DIR"] = str(DB_FILE.parent / "uploads")
os.environ["DEMO_MODE"] = "true"
os.environ["ENVIRONMENT"] = "test"
os.environ["ALLOWED_ORIGINS"] = "http://localhost:3000"
from app.core.database import Base, SessionLocal, engine
from app.core.rate_limit import limiter
from app.core.seed import seed
from app.main import app


@pytest.fixture
def client():
    limiter.clear()
    Base.metadata.drop_all(engine)
    Base.metadata.create_all(engine)
    with SessionLocal() as db:
        seed(db)
    with TestClient(app, headers={"Origin": "http://localhost:3000"}) as test_client:
        yield test_client


def login(client, username="alice"):
    assert (
        client.post("/api/auth/request-otp", json={"identifier": username}).status_code
        == 200
    )
    result = client.post(
        "/api/auth/verify-otp", json={"identifier": username, "code": "123456"}
    )
    assert result.status_code == 200, result.text
    return result.json()


def bearer(tokens):
    return {"Authorization": "Bearer " + tokens["access_token"]}


def auth(client, username):
    return bearer(login(client, username))


def ws_url(client, headers):
    result = client.post("/api/auth/ws-ticket", headers=headers)
    assert result.status_code == 200
    return "/ws?ticket=" + result.json()["ticket"]
