import json
import logging
import os
import subprocess
import sys
from dataclasses import replace
from ipaddress import ip_network
from secrets import token_hex

import pytest
from sqlalchemy import text
from sqlalchemy.exc import OperationalError
from starlette.requests import Request

from app import main
from app.core import rate_limit
from app.core.database import engine
from app.core.logging import SafeJSONFormatter
from app.routers import calls

from .conftest import auth


@pytest.fixture
def production_env(tmp_path):
    uploads = tmp_path / "uploads"
    uploads.mkdir()
    return dict(
        os.environ,
        APP_ENV="production",
        SECRET_KEY=token_hex(32),
        ALLOWED_ORIGINS="https://chat.example.com",
        DATABASE_URL=f"sqlite:///{tmp_path / 'prod.db'}",
        UPLOAD_DIR=str(uploads),
        OTP_PROVIDER="resend",
        RESEND_API_KEY="re_" + "a" * 32,
        EMAIL_FROM="signal@example.com",
        TRUST_PROXY_HEADERS="false",
    )


@pytest.mark.parametrize(
    ("override", "error"),
    [
        ({"SECRET_KEY": ""}, "SECRET_KEY"),
        ({"SECRET_KEY": "changeMe" + "abcdefgh0123456789" * 2}, "SECRET_KEY"),
        ({"ALLOWED_ORIGINS": "*"}, "ALLOWED_ORIGINS"),
        ({"ALLOWED_ORIGINS": "http://chat.example.com"}, "ALLOWED_ORIGINS"),
        ({"OTP_PROVIDER": "console"}, "OTP_PROVIDER"),
        ({"RESEND_API_KEY": ""}, "RESEND_API_KEY"),
    ],
)
def test_invalid_production_configs_abort(production_env, override, error):
    result = subprocess.run(
        [sys.executable, "-c", "from app.main import app"],
        env=production_env | override,
        capture_output=True,
        text=True,
        timeout=15,
        check=False,
    )
    assert result.returncode != 0 and error in result.stderr


def test_production_lifespan_docs_and_readiness(production_env):
    source = """
from fastapi.testclient import TestClient
from sqlalchemy import func, inspect, select
from app.core.database import SessionLocal, engine
from app.main import app
from app.models import User

with TestClient(app) as client, SessionLocal() as db:
    assert {'users', 'message_attachments', 'alembic_version'} <= set(inspect(engine).get_table_names())
    assert db.scalar(select(func.count()).select_from(User)) == 0
    for path in ('/docs', '/openapi.json', '/redoc'):
        assert client.get(path).status_code == 404
    response = client.get('/health')
    assert response.status_code == 200
    assert response.json() == {'status': 'ok', 'db': 'ok', 'storage': 'ok', 'missing_tables': []}
    assert response.headers['strict-transport-security'] == 'max-age=31536000; includeSubDomains'
    assert response.headers['permissions-policy'] == 'camera=(self), microphone=(self), geolocation=()'
with TestClient(app) as client:
    assert client.get('/health').status_code == 200
"""
    subprocess.run(
        [sys.executable, "-c", source], env=production_env, check=True, timeout=15
    )


def test_production_auth_contract_and_turn_relay(client, monkeypatch):
    response = client.post("/api/auth/request-otp", json={"identifier": "+15550101"})
    assert response.json() == {
        "message": "Verification code sent",
        "expires_in_seconds": 300,
    }
    assert client.get("/api/auth/demo-users").status_code == 404
    endpoint = "/api/calls/ice-servers"
    assert client.get(endpoint).status_code == 401
    monkeypatch.setattr(
        calls,
        "settings",
        replace(
            calls.settings,
            turn_urls=("turns:relay.example.com:5349",),
            turn_shared_secret=token_hex(32),
        ),
    )
    response = client.get(endpoint, headers=auth(client, "alice"))
    assert (
        response.status_code == 200
        and response.headers["cache-control"] == "private, no-store"
    )
    stun, relay = response.json()["iceServers"]
    assert stun["urls"][0].startswith("stun:")
    assert relay["urls"] == ["turns:relay.example.com:5349"]
    assert (
        ":" in relay["username"]
        and calls.settings.turn_shared_secret not in response.text
    )


def test_health_degraded_and_generic_errors(client, monkeypatch, tmp_path):
    assert client.get("/health").status_code == 200
    monkeypatch.setattr(main, "UPLOAD_DIR", tmp_path / "absent")
    response = client.get("/health")
    assert response.status_code == 503 and response.json()["storage"] == "unavailable"

    def no_connection():
        raise OperationalError("sensitive SQL", None, OSError("driver failure"))

    with monkeypatch.context() as local:
        local.setattr(main.engine, "connect", no_connection)
        response = client.get("/ready")
        assert response.status_code == 503 and response.json()["db"] == "unavailable"
        assert "sensitive" not in response.text

    def fail():
        raise RuntimeError("sensitive header or credential")

    monkeypatch.setattr(main, "storage_ready", fail)
    response = client.get("/health")
    assert response.status_code == 500
    assert response.json() == {
        "detail": "Internal server error",
        "request_id": response.headers["X-Request-ID"],
    }


def test_asgi_forwarded_chain_and_sqlite_pragmas(monkeypatch):
    monkeypatch.setattr(
        rate_limit,
        "settings",
        replace(
            rate_limit.settings,
            trusted_proxies=(ip_network("10.0.0.0/8"),),
        ),
    )

    def request(peer, chain):
        return Request(
            {
                "type": "http",
                "client": (peer, 1234),
                "headers": [(b"x-forwarded-for", chain.encode())],
            }
        )

    assert rate_limit.client_ip(request("198.51.100.2", "192.0.2.1")) == "198.51.100.2"
    assert (
        rate_limit.client_ip(request("10.0.0.2", "192.0.2.1, 198.51.100.2, 10.0.0.1"))
        == "198.51.100.2"
    )
    assert rate_limit.client_ip(request("10.0.0.2", "invalid")) == "10.0.0.2"
    with engine.connect() as conn:
        for pragma, value in {
            "journal_mode": "wal",
            "foreign_keys": 1,
            "busy_timeout": 5000,
            "synchronous": 1,
        }.items():
            assert conn.scalar(text(f"PRAGMA {pragma}")) == value


def test_structured_logs_drop_untrusted_message_and_args():
    record = logging.LogRecord(
        "uvicorn.access", logging.INFO, "", 0, "%s", ("/ws?ticket=sensitive",), None
    )
    logged = SafeJSONFormatter().format(record)
    assert json.loads(logged)["event"] == "runtime_log"
    assert "ticket" not in logged and "sensitive" not in logged
