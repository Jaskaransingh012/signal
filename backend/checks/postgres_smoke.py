"""Exercise a freshly migrated, disposable PostgreSQL database via HTTPS test clients."""

from unittest.mock import patch
from uuid import uuid4

from fastapi.testclient import TestClient
from sqlalchemy import func, select

from app.core.config import ALLOWED_ORIGINS, DEMO_MODE, PRODUCTION
from app.core.database import SessionLocal
from app.main import app
from app.models import User


def main():
    assert PRODUCTION and not DEMO_MODE
    with SessionLocal() as db:
        assert db.scalar(select(func.count()).select_from(User)) == 0
    origin = ALLOWED_ORIGINS[0]
    with TestClient(app, base_url=origin, headers={"Origin": origin}) as client:
        assert client.get("/api/auth/demo-users").json() == []
        identifier = "+14155550123"
        with patch("app.services.challenges.deliver") as provider:
            result = client.post(
                "/api/auth/request-otp", json={"identifier": identifier}
            )
            assert result.status_code == 200 and "mock_otp" not in result.json()
            code = provider.call_args.args[1]
            assert len(code) == 6 and code.isdigit()
        response = client.post(
            "/api/auth/verify-otp",
            json={"identifier": identifier, "code": code, "display_name": "Phone user"},
        )
        assert response.status_code == 200 and "access_token" in response.json()
        users = []
        for name in ("alice", "bob"):
            client.cookies.clear()
            result = client.post(
                "/api/auth/register",
                json={"username": name, "display_name": name, "password": uuid4().hex},
            )
            assert result.status_code == 201, result.text
            assert "set-cookie" not in result.headers
            rotated = client.post(
                "/api/auth/refresh",
                json={"refresh_token": result.json()["refresh_token"]},
            )
            assert rotated.status_code == 200
            users.append(
                (
                    result.json()["user"]["id"],
                    {"Authorization": "Bearer " + rotated.json()["access_token"]},
                )
            )
        (alice, a), (bob, b) = users
        chat = client.post(
            "/api/conversations/direct", headers=a, json={"user_id": bob}
        ).json()
        assert (
            client.post(
                "/api/conversations/direct", headers=b, json={"user_id": alice}
            ).json()["id"]
            == chat["id"]
        )
        path = f"/api/conversations/{chat['id']}"
        ticket = client.post("/api/auth/ws-ticket", headers=a).json()["ticket"]
        with client.websocket_connect("/ws?ticket=" + ticket) as ws:
            assert ws.receive_json()["type"] == "presence:update"
            ws.send_json(
                {
                    "type": "message:send",
                    "conversation_id": chat["id"],
                    "content": "hello",
                    "client_temp_id": uuid4().hex,
                }
            )
            assert ws.receive_json()["message"]["content"] == "hello"
            assert client.post(path + "/read", headers=b).json()["updated"] == 1
            assert ws.receive_json()["status"] == "read"
        assert client.get(path + "/messages", headers=b).json()[0]["content"] == "hello"
        assert client.post("/api/auth/logout", headers=a).status_code == 200
        assert client.get("/api/auth/me", headers=a).status_code == 401
        print("PostgreSQL smoke test passed")


if __name__ == "__main__":
    main()
