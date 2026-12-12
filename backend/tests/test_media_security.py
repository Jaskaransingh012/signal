import io
import json
import struct
import zlib
from dataclasses import replace
from datetime import timedelta

import pytest
from botocore.response import StreamingBody

from app.core.config import UPLOAD_DIR, settings
from app.core.database import SessionLocal
from app.models import Message, MessageAttachment, MessageAttachmentContent, now
from app.routers import messages as message_routes
from app.services import expiration_worker
from app.services.storage_service import AWSS3StorageService

from .conftest import auth, ws_url
from .test_websocket import receive_type


def png():
    def box(kind, data):
        return (
            struct.pack(">I", len(data))
            + kind
            + data
            + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)
        )

    return (
        b"\x89PNG\r\n\x1a\n"
        + box(b"IHDR", struct.pack(">IIBBBBB", 1, 1, 8, 2, 0, 0, 0))
        + box(b"IDAT", zlib.compress(b"\x00\x55\x66\x77"))
        + box(b"IEND", b"")
    )


def wav():
    samples = b"\x00\x00" * 800
    return (
        b"RIFF"
        + struct.pack("<I", 36 + len(samples))
        + b"WAVEfmt "
        + struct.pack("<IHHIIHH", 16, 1, 1, 8000, 16000, 2, 16)
        + b"data"
        + struct.pack("<I", len(samples))
        + samples
    )


def upload(client, headers, chat_id, name, data, kind, mime="image/png", **fields):
    return client.post(
        f"/api/conversations/{chat_id}/messages/media",
        headers=headers,
        data={"attachment_type": kind, **fields},
        files={"file": (name, io.BytesIO(data), mime)},
    )


def chat(client, headers):
    return next(
        c
        for c in client.get("/api/conversations", headers=headers).json()
        if c["name"] == "Bob Rivera"
    )


def test_s3_upload_download_range_and_expiry(client, monkeypatch):
    class InMemoryS3:
        def __init__(self):
            self.objects = {}

        def put_object(self, *, Bucket, Key, Body, ContentType, ServerSideEncryption):
            assert Bucket == "private-test" and ServerSideEncryption == "AES256"
            assert Key.startswith("attachments/") and ContentType
            self.objects[Key] = Body.read()

        def get_object(self, *, Bucket, Key, Range=None):
            assert Bucket == "private-test"
            data = self.objects[Key]
            item = {}
            if Range:
                assert Range == "bytes=0-3"
                item["ContentRange"] = f"bytes 0-3/{len(data)}"
                data = data[:4]
            return {
                **item,
                "Body": StreamingBody(io.BytesIO(data), len(data)),
                "ContentLength": len(data),
            }

        def delete_object(self, *, Bucket, Key):
            assert Bucket == "private-test"
            self.objects.pop(Key, None)

    memory = InMemoryS3()
    storage = AWSS3StorageService("private-test", memory)
    monkeypatch.setattr(
        message_routes, "settings", replace(settings, media_storage="s3")
    )
    monkeypatch.setattr(message_routes, "get_s3_storage", lambda: storage)
    monkeypatch.setattr(expiration_worker, "get_s3_storage", lambda: storage)
    alice, bob, elena = (auth(client, user) for user in ("alice", "bob", "elena"))
    chat_id = chat(client, alice)["id"]
    for name in (
        "file.pdf",
        "file.zip",
        "file.customext",
        "file.svg",
        "file.html",
        "file.mp4",
        "file",
    ):
        result = upload(
            client,
            alice,
            chat_id,
            name,
            b"arbitrary data",
            "file",
            mime="application/octet-stream",
        )
        assert result.status_code == 201, result.text
        attachment = result.json()["attachments"][0]
        assert attachment["attachment_type"] == "file"
        response = client.get(attachment["url"], headers=bob)
        assert response.content == b"arbitrary data"
        assert response.headers["content-disposition"].startswith("attachment")
        if name.endswith((".svg", ".html")):
            assert response.headers["content-type"] == "application/octet-stream"
            assert response.headers["content-security-policy"] == "default-src 'none'"
            assert response.headers["x-content-type-options"] == "nosniff"
    result = upload(client, alice, chat_id, "photo.png", png(), "image")
    url = result.json()["attachments"][0]["url"]
    assert (
        client.get(url, headers=bob).headers["content-disposition"].startswith("inline")
    )
    assert client.get(url, headers=elena).status_code == 403
    webm = b"\x1a\x45\xdf\xa3" + b"browser audio"
    result = upload(
        client,
        alice,
        chat_id,
        "note.webm",
        webm,
        "voice",
        mime="audio/webm;codecs=opus",
        duration_ms="100",
    )
    assert result.status_code == 201, result.text
    note = result.json()
    attachment = note["attachments"][0]
    partial = client.get(attachment["url"], headers={**bob, "Range": "bytes=0-3"})
    assert partial.status_code == 206 and partial.content == webm[:4]
    assert partial.headers["content-type"] == "audio/webm"
    with SessionLocal.begin() as db:
        key = db.get(MessageAttachment, attachment["id"]).storage_key
        db.get(Message, note["id"]).expires_at = now() - timedelta(seconds=2)
    assert client.portal.call(expiration_worker.expire_messages) >= 1
    assert key not in memory.objects


def test_database_voice_note_preserves_authorization_and_range(client, monkeypatch):
    monkeypatch.setattr(
        message_routes, "settings", replace(settings, media_storage="database")
    )
    alice = auth(client, "alice")
    payload = b"\x1a\x45\xdf\xa3" + b"browser recording"
    response = upload(
        client,
        alice,
        chat(client, alice)["id"],
        "memo.webm",
        payload,
        "voice",
        mime="audio/webm;codecs=opus",
        duration_ms="250",
    )
    assert response.status_code == 201, response.text
    attachment = response.json()["attachments"][0]
    with SessionLocal() as db:
        metadata = db.get(MessageAttachment, attachment["id"])
        assert not (UPLOAD_DIR / metadata.storage_key).exists()
        assert db.get(MessageAttachmentContent, attachment["id"]).data == payload

    assert client.get(attachment["url"]).status_code == 401
    served = client.get(attachment["url"], headers=alice)
    assert served.content == payload
    assert served.headers["content-type"] == "audio/webm"
    assert served.headers["content-disposition"].startswith("inline")
    partial = client.get(
        attachment["url"],
        headers={**alice, "Range": "bytes=0-3", "If-Range": served.headers["etag"]},
    )
    assert partial.status_code == 206
    assert partial.content == payload[:4]


def test_png_broadcast_history_and_duplicate(client):
    alice, bob = auth(client, "alice"), auth(client, "bob")
    conversation = chat(client, alice)
    identifier = "photo-test-1"
    with client.websocket_connect(ws_url(client, bob)) as socket:
        receive_type(socket, "presence:update")
        result = upload(
            client,
            alice,
            conversation["id"],
            "photo.png",
            png(),
            "image",
            content="A picture",
            client_temp_id=identifier,
        )
        assert result.status_code == 201, result.text
        message = result.json()
        assert (
            message["message_type"] == "image"
            and message["client_temp_id"] == identifier
        )
        assert len(message["attachments"]) == 1
        attachment = message["attachments"][0]
        assert attachment["url"] == "/api/attachments/" + attachment["id"]
        assert "storage_key" not in attachment
        broadcast = receive_type(socket, "message:new")["message"]
        assert (
            broadcast["id"] == message["id"]
            and broadcast["attachments"] == message["attachments"]
        )
        retry = upload(
            client,
            alice,
            conversation["id"],
            "photo.png",
            png(),
            "image",
            client_temp_id=identifier,
        )
        assert retry.json()["id"] == message["id"]
    history = client.get(
        f"/api/conversations/{conversation['id']}/messages", headers=alice
    ).json()
    assert sum(m["id"] == message["id"] for m in history) == 1
    latest = client.get("/api/conversations", headers=alice).json()
    assert (
        next(c for c in latest if c["id"] == conversation["id"])["last_message"][
            "attachments"
        ][0]["id"]
        == attachment["id"]
    )
    with SessionLocal() as db:
        assert db.get(Message, message["id"])
        assert db.get(MessageAttachment, attachment["id"])
    served = client.get(attachment["url"], headers=bob)
    assert served.content == png() and served.headers["content-type"].startswith(
        "image/png"
    )
    assert served.headers["content-disposition"].startswith("inline")
    assert served.headers["content-security-policy"] == "default-src 'none'"
    assert (
        client.get(attachment["url"] + "?download=1", headers=alice)
        .headers["content-disposition"]
        .startswith("attachment")
    )


def test_voice_and_pdf(client):
    alice = auth(client, "alice")
    conversation = chat(client, alice)
    voice = upload(
        client,
        alice,
        conversation["id"],
        "memo.wav",
        wav(),
        "voice",
        mime="audio/wav",
        duration_ms="100",
        waveform=json.dumps([0.02, 2] + [0.5] * 34),
    )
    assert voice.status_code == 201, voice.text
    attachment = voice.json()["attachments"][0]
    assert attachment["duration_ms"] == 100 and attachment["waveform"][:2] == [
        0.05,
        1.0,
    ]
    served = client.get(attachment["url"], headers=alice)
    assert served.content == wav() and served.headers["content-type"].startswith(
        "audio/wav"
    )
    assert served.headers["accept-ranges"] == "bytes"
    pdf = b"%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF"
    document = upload(client, alice, conversation["id"], "report.pdf", pdf, "file")
    assert document.status_code == 201
    data = client.get(document.json()["attachments"][0]["url"], headers=alice)
    assert data.content == pdf and data.headers["content-disposition"].startswith(
        "attachment"
    )
    assert data.headers["x-content-type-options"] == "nosniff"


@pytest.mark.parametrize(
    ("name", "declared", "signature", "stored"),
    [
        ("memo.webm", "audio/webm;codecs=opus", b"\x1a\x45\xdf\xa3", "audio/webm"),
        ("memo.webm", " Video/WebM ; codecs=opus", b"\x1a\x45\xdf\xa3", "audio/webm"),
        ("voice-note", "application/octet-stream", b"\x1a\x45\xdf\xa3", "audio/webm"),
        ("memo.ogg", "audio/ogg;codecs=opus", b"OggS", "audio/ogg"),
        ("memo.m4a", "audio/mp4", b"\x00\x00\x00\x18ftypM4A ", "audio/mp4"),
        ("memo.mp3", "audio/mpeg", b"ID3", "audio/mpeg"),
        ("memo.mp3", "audio/mpeg", b"\xff\xe3\x44\xc4", "audio/mpeg"),
    ],
)
def test_browser_voice_upload_and_inline_download(
    client, name, declared, signature, stored
):
    alice, bob = auth(client, "alice"), auth(client, "bob")
    voice = upload(
        client,
        alice,
        chat(client, alice)["id"],
        name,
        signature,
        "voice",
        mime=declared,
        client_temp_id="voice-format",
        duration_ms="100",
        waveform=json.dumps([0.5] * 36),
    )
    assert voice.status_code == 201, voice.text
    assert voice.json()["client_temp_id"] == "voice-format"
    attachment = voice.json()["attachments"][0]
    assert attachment["mime_type"] == stored
    assert attachment["duration_ms"] == 100
    assert attachment["waveform"] == [0.5] * 36
    served = client.get(attachment["url"], headers=bob)
    assert served.status_code == 200
    assert served.content == signature
    assert served.headers["content-type"] == stored
    assert served.headers["content-disposition"].startswith("inline")


def test_spoof_block_size_waveform_and_traversal(client):
    alice = auth(client, "alice")
    conversation = chat(client, alice)
    identifier = conversation["id"]
    for name, body in [
        ("fake.png", b"<html><script>alert(1)</script></html>"),
        ("evil.svg", png()),
        ("index.html", png()),
        ("program.js", png()),
    ]:
        result = upload(client, alice, identifier, name, body, "image")
        assert result.status_code == 201
        attachment = result.json()["attachments"][0]
        assert attachment["attachment_type"] == "file"
        download = client.get(attachment["url"], headers=alice)
        assert download.headers["content-disposition"].startswith("attachment")
    for name, body, kind in [
        ("huge.png", png() + b"0" * (25 * 1024 * 1024), "image"),
        ("huge.wav", wav() + b"0" * (10 * 1024 * 1024), "voice"),
    ]:
        fields = {"duration_ms": "100"} if kind == "voice" else {}
        assert (
            upload(client, alice, identifier, name, body, kind, **fields).status_code
            == 413
        )
    assert (
        upload(
            client, alice, identifier, "voice.wav", wav(), "voice", duration_ms="300001"
        ).status_code
        == 400
    )
    assert (
        upload(
            client,
            alice,
            identifier,
            "voice.wav",
            wav(),
            "voice",
            duration_ms="100",
            waveform="[NaN]",
        ).status_code
        == 400
    )
    assert (
        upload(
            client,
            alice,
            identifier,
            "voice.wav",
            wav(),
            "voice",
            duration_ms="100",
            waveform="[0.5]",
        ).status_code
        == 400
    )
    result = upload(client, alice, identifier, "../../etc/passwd.png", png(), "image")
    assert result.status_code == 201
    attachment = result.json()["attachments"][0]
    assert attachment["original_filename"] == "passwd.png"
    with SessionLocal() as db:
        stored = db.get(MessageAttachment, attachment["id"])
        assert (
            (UPLOAD_DIR / stored.storage_key)
            .resolve()
            .is_relative_to(UPLOAD_DIR.resolve())
        )
        assert "/" not in stored.storage_key


def test_idor_and_missing(client):
    alice, elena = auth(client, "alice"), auth(client, "elena")
    group = next(
        c
        for c in client.get("/api/conversations", headers=alice).json()
        if c["type"] == "group"
    )
    assert (
        upload(client, elena, group["id"], "image.png", png(), "image").status_code
        == 403
    )
    result = upload(client, alice, group["id"], "image.png", png(), "image")
    url = result.json()["attachments"][0]["url"]
    assert client.get(url, headers=elena).status_code == 403
    assert client.get(url).status_code == 401
    assert client.get("/api/attachments/missing", headers=alice).status_code == 404
    assert client.get(url, headers=alice).status_code == 200
    with SessionLocal() as db:
        key = db.get(
            MessageAttachment, result.json()["attachments"][0]["id"]
        ).storage_key
    (UPLOAD_DIR / key).unlink()
    assert client.get(url, headers=alice).status_code == 404
