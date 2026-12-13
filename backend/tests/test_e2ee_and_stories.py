import asyncio
import io
import os
from base64 import b64encode
from datetime import timedelta

from fastapi.testclient import TestClient
from sqlalchemy import func, select

from app.core.database import SessionLocal
from app.models import Contact, Message, OneTimePreKey, Story, StoryView, now
from app.routers import stories
from app.services import expiration_worker

from .conftest import auth, ws_url


def b64(value):
    return b64encode(value).decode()


def point():
    # The directory validates the wire format; browsers validate curve points and signatures.
    return b64(b"\x04" + os.urandom(64))


def bundle(keys=0):
    return {
        "identity_public_key": point(),
        "signing_public_key": point(),
        "signed_pre_key": point(),
        "signed_pre_key_signature": b64(os.urandom(64)),
        "one_time_pre_keys": [
            {"key_id": str(i), "public_key": point()} for i in range(keys)
        ],
    }


def event(socket, name):
    for _ in range(15):
        value = socket.receive_json()
        if value["type"] == name:
            return value
    raise AssertionError(f"Missing event {name}")


def user_id(client, headers):
    return client.get("/api/auth/me", headers=headers).json()["id"]


def connect_author(client, headers, users):
    owner = user_id(client, headers)
    with SessionLocal.begin() as db:
        for user in users:
            prior = db.scalar(
                select(Contact).where(
                    Contact.owner_id == owner, Contact.contact_user_id == user
                )
            )
            if prior is None:
                db.add(Contact(owner_id=owner, contact_user_id=user))


def test_key_claim_rotation_and_encrypted_relay(client: TestClient):
    alice, bob = auth(client, "alice"), auth(client, "bob")
    aid, bid = user_id(client, alice), user_id(client, bob)
    chat = client.post(
        "/api/conversations/direct", headers=alice, json={"user_id": bid}
    ).json()["id"]
    a, b = bundle(5), bundle(5)
    assert client.put("/api/keys/bundle", headers=alice, json=a).status_code == 200
    assert client.put("/api/keys/bundle", headers=bob, json=b).status_code == 200
    results = [
        client.get(f"/api/keys/bundle/{aid}", headers=bob).json() for _ in range(2)
    ]
    assert results[0]["identity_public_key"] == a["identity_public_key"]
    assert results[0]["one_time_pre_key"] != results[1]["one_time_pre_key"]
    assert client.get("/api/keys/prekey-count", headers=alice).json() == {"count": 3}
    batch = client.post(
        "/api/keys/bundles/batch", headers=alice, json={"user_ids": [aid, bid]}
    ).json()
    assert batch[aid]["one_time_pre_key"] is None
    assert batch[bid]["one_time_pre_key"]
    with SessionLocal() as db:
        assert (
            db.scalar(
                select(func.count())
                .select_from(OneTimePreKey)
                .where(OneTimePreKey.user_id == aid, OneTimePreKey.consumed.is_(True))
            )
            == 2
        )
    assert (
        client.put(
            "/api/keys/bundle",
            headers=alice,
            json={**a, "private_key": "must be rejected"},
        ).status_code
        == 422
    )

    cipher = b64(os.urandom(96))
    metadata = {
        "version": 1,
        "sender_identity_key": a["identity_public_key"],
        "sender_signing_key": a["signing_public_key"],
        "sender_ephemeral_key": point(),
        "sender_signature": b64(os.urandom(64)),
        "message_nonce": b64(os.urandom(16)),
        "iv": b64(os.urandom(12)),
        "wrapped_keys": {
            user: {
                "wrapped_key": b64(os.urandom(48)),
                "iv": b64(os.urandom(12)),
                "identity_key": material["identity_public_key"],
                "opk_id": None,
            }
            for user, material in ((aid, a), (bid, b))
        },
    }
    with client.websocket_connect(ws_url(client, bob)) as bob_socket:
        with client.websocket_connect(ws_url(client, alice)) as alice_socket:
            alice_socket.send_json(
                {
                    "type": "message:send",
                    "conversation_id": chat,
                    "content": "never-store-this",
                }
            )
            assert "Encrypted" in event(alice_socket, "error")["message"]
            alice_socket.send_json(
                {
                    "type": "message:send",
                    "conversation_id": chat,
                    "content": cipher,
                    "is_encrypted": True,
                    "encryption_metadata": metadata,
                }
            )
            received = event(bob_socket, "message:new")["message"]
            assert (
                received["content"] == cipher
                and received["encryption_metadata"] == metadata
            )
            with SessionLocal() as db:
                stored = db.get(Message, received["id"])
                assert stored.is_encrypted and stored.content == cipher
                assert not db.scalar(
                    select(Message.id).where(Message.content == "never-store-this")
                )
        replacement = bundle()
        assert (
            client.put("/api/keys/bundle", headers=alice, json=replacement).status_code
            == 200
        )
        notice = event(bob_socket, "keys:updated")
        assert (
            notice["user_id"] == aid
            and notice["identity_public_key"] == replacement["identity_public_key"]
        )


class Body(io.BytesIO):
    def iter_chunks(self, size):
        while data := self.read(size):
            yield data


class FakeS3:
    def __init__(self):
        self.objects = {}
        self.deleted = []

    async def upload_file(self, key, data, mime):
        self.objects[key] = data.read(), mime

    async def get_object_stream(self, key, range_header):
        data, _ = self.objects[key]
        if range_header:
            start, end = map(int, range_header.removeprefix("bytes=").split("-"))
            return {
                "Body": Body(data[start : end + 1]),
                "ContentLength": end - start + 1,
                "ContentRange": f"bytes {start}-{end}/{len(data)}",
            }
        return {"Body": Body(data), "ContentLength": len(data)}

    async def delete_file(self, key):
        self.deleted.append(key)
        self.objects.pop(key, None)


def create_text(client, author, privacy="contacts", targets=None):
    result = client.post(
        "/api/stories",
        headers=author,
        json={
            "story_type": "text",
            "text_content": "Hello connections",
            "privacy_mode": privacy,
            "target_user_ids": targets or [],
        },
    )
    assert result.status_code == 201, result.text
    return result.json()


def test_story_audience_receipts_reply_and_expiration(client, monkeypatch):
    store = FakeS3()
    monkeypatch.setattr(stories, "get_s3_storage", lambda: store)
    monkeypatch.setattr(expiration_worker, "get_s3_storage", lambda: store)
    monkeypatch.setattr(
        stories, "settings", type("StorySettings", (), {"media_storage": "s3"})()
    )
    alice, bob, carol = (auth(client, name) for name in ("alice", "bob", "maya"))
    aid, bid, cid = (user_id(client, headers) for headers in (alice, bob, carol))
    connect_author(client, alice, [bid])
    connect_author(client, bob, [aid])
    with SessionLocal.begin() as db:
        contact = db.scalar(
            select(Contact).where(
                Contact.owner_id == aid, Contact.contact_user_id == cid
            )
        )
        if contact:
            db.delete(contact)
    text_item = create_text(client, alice)
    result = client.post(
        "/api/stories",
        headers=alice,
        data={"story_type": "image"},
        files={
            "file": ("photo.png", b"\x89PNG\r\n\x1a\nabcdef", "image/png"),
        },
    )
    assert result.status_code == 201, result.text
    media = result.json()
    url = media["media_url"]
    assert (
        len(
            client.get("/api/stories/feed", headers=bob).json()["contact_stories"][0][
                "stories"
            ]
        )
        == 2
    )
    assert (
        client.get("/api/stories/feed", headers=carol).json()["contact_stories"] == []
    )
    assert client.get(url, headers=carol).status_code == 403
    assert (
        client.post(f"/api/stories/{media['id']}/view", headers=carol).status_code
        == 403
    )
    status = client.get(url, headers={**bob, "Range": "bytes=4-7"})
    assert status.status_code == 206 and status.content == b"\r\n\x1a\n"
    assert status.headers["Cache-Control"] == "private, no-store"
    excluded = create_text(client, alice, "except", [bid])
    assert (
        client.post(f"/api/stories/{excluded['id']}/view", headers=bob).status_code
        == 403
    )
    assert (
        client.get(f"/api/stories/{excluded['id']}/media", headers=bob).status_code
        == 403
    )
    allowed = create_text(client, alice, "only", [bid])
    assert (
        client.post(f"/api/stories/{allowed['id']}/view", headers=carol).status_code
        == 403
    )
    assert (
        client.post(f"/api/stories/{allowed['id']}/view", headers=bob).status_code
        == 200
    )

    view_path = f"/api/stories/{media['id']}/view"
    with client.websocket_connect(ws_url(client, alice)) as ws:
        assert client.post(view_path, headers=bob).status_code == 200
        notice = event(ws, "story:viewed")
        assert notice["view_count"] == 1 and notice["viewer"]["id"] == bid
        assert client.post(view_path, headers=bob).status_code == 200
        viewer_path = f"/api/stories/{media['id']}/viewers"
        assert client.get(viewer_path, headers=bob).status_code == 403
        rows = client.get(viewer_path, headers=alice).json()
        assert len(rows) == 1 and rows[0]["viewer"]["id"] == bid
        with SessionLocal() as db:
            assert (
                db.scalar(
                    select(func.count())
                    .select_from(StoryView)
                    .where(StoryView.story_id == media["id"])
                )
                == 1
            )
        response = client.post(
            f"/api/stories/{text_item['id']}/reply",
            headers=bob,
            json={"content": "A private reply"},
        )
        assert response.status_code == 201, response.text
        msg = event(ws, "message:new")["message"]
        assert msg["story_reply_preview"]["story_id"] == text_item["id"]
        chats = client.get("/api/conversations", headers=bob).json()
        assert (
            next(chat for chat in chats if chat["id"] == msg["conversation_id"])["type"]
            == "direct"
        )

    assert client.delete(f"/api/stories/{media['id']}", headers=bob).status_code == 403
    assert (
        client.delete(f"/api/stories/{media['id']}", headers=alice).status_code == 200
    )
    assert len(store.deleted) == 1
    with SessionLocal() as db:
        assert db.get(Story, media["id"]) is None
        assert (
            db.scalar(
                select(func.count())
                .select_from(StoryView)
                .where(StoryView.story_id == media["id"])
            )
            == 0
        )
    stale = client.post(
        "/api/stories",
        headers=alice,
        data={"story_type": "video"},
        files={
            "file": ("clip.webm", b"\x1a\x45\xdf\xa3data", "video/webm"),
        },
    ).json()
    with SessionLocal.begin() as db:
        old = db.get(Story, stale["id"])
        key = old.storage_key
        old.expires_at = now() - timedelta(seconds=1)
    assert client.get(stale["media_url"], headers=bob).status_code == 404
    assert all(
        item["id"] != stale["id"]
        for group in client.get("/api/stories/feed", headers=bob).json()[
            "contact_stories"
        ]
        for item in group["stories"]
    )
    assert asyncio.run(expiration_worker.expire_stories()) == 1
    assert key in store.deleted
