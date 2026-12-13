"""Exercise fresh SQLite startup via HTTPS test clients."""

from base64 import b64encode
from secrets import token_bytes
from uuid import uuid4

from fastapi.testclient import TestClient
from sqlalchemy import func, select

from app.core.config import ALLOWED_ORIGINS, PRODUCTION
from app.core.database import SessionLocal, engine
from app.main import app
from app.models import User
from app.services.otp_delivery import get_otp_delivery
from tests.otp_fixture import InMemoryTestOTPProvider


def fixture_bytes(length, prefix=b""):
    return b64encode(prefix + token_bytes(length - len(prefix))).decode()


def fixture_bundle():
    return {
        "identity_public_key": fixture_bytes(65, b"\x04"),
        "signing_public_key": fixture_bytes(65, b"\x04"),
        "signed_pre_key": fixture_bytes(65, b"\x04"),
        "signed_pre_key_signature": fixture_bytes(64),
    }


def main():
    assert PRODUCTION
    assert engine.dialect.name == "sqlite"
    origin = ALLOWED_ORIGINS[0]
    provider = InMemoryTestOTPProvider()
    app.dependency_overrides[get_otp_delivery] = lambda: provider
    with TestClient(app, base_url=origin, headers={"Origin": origin}) as client:
        assert client.get("/health").json() == {
            "status": "ok",
            "db": "ok",
            "storage": "ok",
            "missing_tables": [],
        }
        with SessionLocal() as db:
            assert db.scalar(select(func.count()).select_from(User)) == 0
        identifier = "+14155550123"
        result = client.post("/api/auth/request-otp", json={"identifier": identifier})
        assert result.status_code == 200 and result.json()["expires_in_seconds"] == 300
        code = provider.codes[identifier]
        assert len(code) == 6 and code.isdigit()
        response = client.post(
            "/api/auth/verify-otp",
            json={"identifier": identifier, "code": code, "display_name": "Phone user"},
        )
        assert response.status_code == 200 and "access_token" in response.json()
        pending = response.json()
        assert pending["requires_pin_setup"]
        assert client.post(
            "/api/auth/pin",
            headers={"Authorization": "Bearer " + pending["access_token"]},
            json={"pin": "9518"},
        ).json()["has_pin"]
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
        bundles = {alice: fixture_bundle(), bob: fixture_bundle()}
        for account, headers in users:
            assert (
                client.put(
                    "/api/keys/bundle", headers=headers, json=bundles[account]
                ).status_code
                == 200
            )
        ciphertext = fixture_bytes(32)
        envelope = {
            "version": 1,
            "sender_identity_key": bundles[alice]["identity_public_key"],
            "sender_signing_key": bundles[alice]["signing_public_key"],
            "sender_ephemeral_key": fixture_bytes(65, b"\x04"),
            "sender_signature": fixture_bytes(64),
            "message_nonce": fixture_bytes(16),
            "iv": fixture_bytes(12),
            "wrapped_keys": {
                account: {
                    "identity_key": bundle["identity_public_key"],
                    "wrapped_key": fixture_bytes(48),
                    "iv": fixture_bytes(12),
                }
                for account, bundle in bundles.items()
            },
        }
        path = f"/api/conversations/{chat['id']}"
        ticket = client.post("/api/auth/ws-ticket", headers=a).json()["ticket"]
        with client.websocket_connect(
            "/ws", subprotocols=["signal", "ticket." + ticket]
        ) as ws:
            assert ws.receive_json()["type"] == "presence:update"
            ws.send_json(
                {
                    "type": "message:send",
                    "conversation_id": chat["id"],
                    "content": ciphertext,
                    "is_encrypted": True,
                    "encryption_metadata": envelope,
                    "client_temp_id": uuid4().hex,
                }
            )
            assert ws.receive_json()["message"]["content"] == ciphertext
            assert client.post(path + "/read", headers=b).json()["updated"] == 1
            assert ws.receive_json()["status"] == "read"
        assert (
            client.get(path + "/messages", headers=b).json()[0]["content"] == ciphertext
        )
        assert client.post("/api/auth/logout", headers=a).status_code == 200
        assert client.get("/api/auth/me", headers=a).status_code == 401


if __name__ == "__main__":
    main()
