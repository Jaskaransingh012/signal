from datetime import datetime, timedelta

from sqlalchemy import select

from app.core.config import UPLOAD_DIR
from app.core.database import SessionLocal
from app.models import Message, MessageAttachment, MessageReaction, MessageReceipt, now
from app.services import expiration_worker as expiration

from .conftest import auth, ws_url
from .test_media_security import png, upload, wav
from .test_voice_calls import conversation
from .test_websocket import receive_type


def send(socket, chat, content, **fields):
    socket.send_json(
        {
            "type": "message:send",
            "conversation_id": chat,
            "content": content,
            **fields,
        }
    )
    return receive_type(socket, "message:new")["message"]


def history(client, headers, chat):
    return client.get(f"/api/conversations/{chat}/messages", headers=headers).json()


def test_reaction_toggle_swap_and_membership(client):
    alice, bob, elena = (auth(client, name) for name in ("alice", "bob", "elena"))
    chat = conversation(client, alice, "Bob Rivera")
    with (
        client.websocket_connect(ws_url(client, alice)) as a,
        client.websocket_connect(ws_url(client, bob)) as b,
    ):
        message = send(a, chat, "React to this")
        assert receive_type(b, "message:new")["message"]["id"] == message["id"]
        mid = message["id"]
        endpoint = f"/api/conversations/{chat}/messages/{mid}/reactions"
        assert (
            client.post(endpoint, headers=elena, json={"emoji": "👍"}).status_code
            == 403
        )
        for invalid in ("", "<tag>", "\n👍", "x" * 17):
            assert (
                client.post(
                    endpoint, headers=alice, json={"emoji": invalid}
                ).status_code
                == 400
            )
        for emoji, expected in (("❤️", ["❤️"]), ("😂", ["😂"]), ("😂", []), ("❤️", ["❤️"])):
            result = client.post(endpoint, headers=alice, json={"emoji": emoji})
            assert result.status_code == 200
            event = receive_type(b, "message:reaction_updated")
            assert event == result.json() and event["message_id"] == mid
            assert [row["emoji"] for row in event["reactions"]] == expected
            assert receive_type(a, "message:reaction_updated") == event
        b.send_json(
            {
                "type": "message:react",
                "conversation_id": chat,
                "message_id": mid,
                "emoji": "👍",
            }
        )
        event = receive_type(a, "message:reaction_updated")
        assert {r["emoji"] for r in event["reactions"]} == {"❤️", "👍"}
        assert len({r["user_id"] for r in event["reactions"]}) == 2
        assert receive_type(b, "message:reaction_updated") == event
        assert (
            next(m for m in history(client, bob, chat) if m["id"] == mid)["reactions"]
            == event["reactions"]
        )
        with SessionLocal() as db:
            rows = db.scalars(
                select(MessageReaction).where(MessageReaction.message_id == mid)
            ).all()
            assert len(rows) == 2


def test_quoted_text_and_media_replies_cannot_cross_chats(client):
    alice, bob = auth(client, "alice"), auth(client, "bob")
    chat = conversation(client, alice, "Bob Rivera")
    other = conversation(client, alice, "Maya Patel")
    with (
        client.websocket_connect(ws_url(client, alice)) as a,
        client.websocket_connect(ws_url(client, bob)) as b,
    ):
        original = send(b, chat, "Quoted source")
        receive_type(a, "message:new")
        quoted = send(a, chat, "Text reply", reply_to_message_id=original["id"])
        assert quoted["reply_to"]["content"] == "Quoted source"
        assert quoted["reply_to"]["sender_name"] == "Bob Rivera"
        assert (
            receive_type(b, "message:new")["message"]["reply_to"] == quoted["reply_to"]
        )
        assert (
            next(m for m in history(client, bob, chat) if m["id"] == quoted["id"])[
                "reply_to"
            ]
            == quoted["reply_to"]
        )
        a.send_json(
            {
                "type": "message:send",
                "conversation_id": other,
                "content": "Cross-chat quote",
                "reply_to_message_id": original["id"],
            }
        )
        assert receive_type(a, "error")["message"] == "Original message unavailable"
        blocked = upload(
            client,
            alice,
            other,
            "blocked.png",
            png(),
            "image",
            reply_to_message_id=original["id"],
        )
        assert blocked.status_code == 404
        assert all(
            m["content"] != "Cross-chat quote" for m in history(client, alice, other)
        )

        original_voice = upload(
            client, bob, chat, "voice.wav", wav(), "voice", "audio/wav", duration_ms=100
        )
        assert original_voice.status_code == 201, original_voice.text
        source = original_voice.json()
        for participant in (a, b):
            assert (
                receive_type(participant, "message:new")["message"]["id"]
                == source["id"]
            )
        text = send(a, chat, "Voice quote", reply_to_message_id=source["id"])
        receive_type(b, "message:new")
        photo = upload(
            client,
            alice,
            chat,
            "reply.png",
            png(),
            "image",
            reply_to_message_id=source["id"],
        )
        assert photo.status_code == 201, photo.text
        for reply in (text, photo.json(), receive_type(b, "message:new")["message"]):
            assert reply["reply_to"]["attachment_name"] == "voice.wav"
            assert reply["reply_to"]["message_type"] == "voice"


def test_group_timer_requires_admin_and_valid_preset(client):
    alice, bob, elena = (auth(client, name) for name in ("alice", "bob", "elena"))
    chat = conversation(client, alice, "Engineering Team")
    endpoint = f"/api/conversations/{chat}/disappearing-timer"
    for member in (bob, elena):
        assert (
            client.patch(
                endpoint, headers=member, json={"timer_seconds": 30}
            ).status_code
            == 403
        )
    for invalid in (12, -5, True, "30"):
        assert client.patch(
            endpoint, headers=alice, json={"timer_seconds": invalid}
        ).status_code in (400, 422)
    assert (
        client.patch(endpoint, headers=alice, json={"timer_seconds": 300}).status_code
        == 200
    )
    messages = history(client, bob, chat)
    assert (
        messages[-1]["content"] == "Alice Chen set disappearing messages to 5 minutes"
    )
    assert messages[-1]["expires_at"] is None


def test_expiration_filters_reads_and_deletes_attachments(client, monkeypatch):
    alice, bob = auth(client, "alice"), auth(client, "bob")
    chat = conversation(client, alice, "Bob Rivera")
    endpoint = f"/api/conversations/{chat}/disappearing-timer"
    clock = now() - timedelta(minutes=5)
    monkeypatch.setattr(expiration, "now", lambda: clock)
    with client.websocket_connect(ws_url(client, bob)) as b:
        assert (
            client.patch(endpoint, headers=bob, json={"timer_seconds": 30}).status_code
            == 200
        )
        assert (
            receive_type(b, "conversation:timer_updated")["disappearing_timer_seconds"]
            == 30
        )
        notice = receive_type(b, "message:new")["message"]
        assert notice["message_type"] == "system" and notice["expires_at"] is None
        reaction_path = f"/api/conversations/{chat}/messages/{notice['id']}/reactions"
        assert (
            client.post(reaction_path, headers=alice, json={"emoji": "👍"}).status_code
            == 404
        )
        text = send(b, chat, "Temporary text")
        result = upload(client, alice, chat, "temporary.png", png(), "image")
        assert result.status_code == 201, result.text
        media = result.json()
        receive_type(b, "message:new")
        timed_ids = {text["id"], media["id"]}
        for post in (text, media):
            assert datetime.fromisoformat(post["expires_at"]) - datetime.fromisoformat(
                post["created_at"]
            ) == timedelta(seconds=30)
        attachment = media["attachments"][0]
        assert (
            client.get(attachment["url"], headers=bob).headers["cache-control"]
            == "private, no-store"
        )
        assert (
            client.post(
                f"/api/conversations/{chat}/messages/{media['id']}/reactions",
                headers=bob,
                json={"emoji": "❤️"},
            ).status_code
            == 200
        )
        receive_type(b, "message:reaction_updated")
        assert (
            client.patch(
                endpoint, headers=alice, json={"timer_seconds": None}
            ).status_code
            == 200
        )
        assert (
            receive_type(b, "conversation:timer_updated")["disappearing_timer_seconds"]
            is None
        )
        receive_type(b, "message:new")
        reply = send(b, chat, "Stays after expiry", reply_to_message_id=media["id"])
        assert reply["expires_at"] is None

        with SessionLocal.begin() as db:
            for mid in timed_ids:
                db.get(Message, mid).expires_at = now() - timedelta(seconds=1)
            key = db.get(MessageAttachment, attachment["id"]).storage_key
        file = UPLOAD_DIR / key
        assert file.is_file()
        found = {m["id"]: m for m in history(client, bob, chat)}
        assert (
            timed_ids.isdisjoint(found)
            and found[reply["id"]]["reply_to"]["is_unavailable"]
        )
        assert found[reply["id"]]["reply_to"]["attachment_name"] is None
        assert client.get(attachment["url"], headers=bob).status_code == 404
        assert (
            upload(
                client,
                alice,
                chat,
                "another.png",
                png(),
                "image",
                reply_to_message_id=media["id"],
            ).status_code
            == 404
        )
        summary = next(
            c
            for c in client.get("/api/conversations", headers=bob).json()
            if c["id"] == chat
        )
        assert summary["last_message"]["id"] == reply["id"]
        assert summary["unread_count"] == sum(
            m["sender_id"] != reply["sender_id"] and m["status"] != "read"
            for m in found.values()
        )
        clock = now()
        assert client.portal.call(expiration.expire_messages) == 2
        assert set(receive_type(b, "messages:expired")["message_ids"]) == timed_ids
        assert not file.exists()
        with SessionLocal() as db:
            assert db.get(MessageAttachment, attachment["id"]) is None
            assert not db.scalars(
                select(MessageReceipt).where(MessageReceipt.message_id.in_(timed_ids))
            ).all()
            assert not db.scalars(
                select(MessageReaction).where(MessageReaction.message_id.in_(timed_ids))
            ).all()
            assert all(db.get(Message, mid) is None for mid in timed_ids)
            assert db.get(Message, reply["id"]).reply_to_message_id is None
        assert next(m for m in history(client, bob, chat) if m["id"] == reply["id"])[
            "reply_to"
        ]["is_unavailable"]
