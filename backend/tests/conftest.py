import os
import tempfile
from pathlib import Path
from secrets import token_hex

import pytest
from fastapi.testclient import TestClient

DB_FILE = Path(tempfile.mkdtemp()) / "test.db"
os.environ["DATABASE_URL"] = f"sqlite:///{DB_FILE}"
os.environ["UPLOAD_DIR"] = str(DB_FILE.parent / "uploads")
os.environ["MEDIA_STORAGE"] = "filesystem"
os.environ["MAX_FILE_SIZE_MB"] = "25"
os.environ["APP_ENV"] = "test"
os.environ["OTP_PROVIDER"] = "console"
os.environ["SECRET_KEY"] = token_hex(32)
os.environ["ALLOWED_ORIGINS"] = "http://localhost:3000"
from app.core.database import Base, SessionLocal, engine
from app.core.rate_limit import limiter
from app.core.seed import PEOPLE, seed, seed_calls, seed_media
from app.main import app
from app.services.otp_delivery import get_otp_delivery

from .otp_fixture import InMemoryTestOTPProvider


@pytest.fixture
def otp_inbox():
    return InMemoryTestOTPProvider()


@pytest.fixture
def client(otp_inbox):
    limiter.clear()
    Base.metadata.drop_all(engine)
    Base.metadata.create_all(engine)
    with SessionLocal() as db:
        seed(db)
        seed_calls(db)
        seed_media(db, DB_FILE.parent / "uploads")
    app.dependency_overrides[get_otp_delivery] = lambda: otp_inbox
    try:
        with TestClient(
            app, headers={"Origin": "http://localhost:3000"}
        ) as test_client:
            test_client.otp_inbox = otp_inbox
            yield test_client
    finally:
        app.dependency_overrides.pop(get_otp_delivery, None)


def login_identifier(username):
    return next((phone for _, phone, name, _ in PEOPLE if username == name), username)


def login(client, username="alice"):
    identifier = login_identifier(username)
    assert (
        client.post(
            "/api/auth/request-otp", json={"identifier": identifier}
        ).status_code
        == 200
    )
    result = client.post(
        "/api/auth/verify-otp",
        json={"identifier": identifier, "code": client.otp_inbox.codes[identifier]},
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
