import json
from contextlib import ExitStack
from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, event, select, text
from sqlalchemy.orm import Session

from app.core.database import SessionLocal
from app.core.group_call_schema import ensure_sqlite_call_schema
from app.models import CallLog, CallParticipant, User, now, uid

from .conftest import auth, ws_url
from .test_group_voice_calls import active, user_id
from .test_voice_calls import ANSWER, ICE, OFFER, conversation, signal


def receive(socket, kind, *, call_id=None, reject_peer_signals=False):
    for _ in range(40):
        event = socket.receive_json()
        if reject_peer_signals:
            assert event["type"].split(":")[-1] not in {"offer", "answer", "ice"}
        if event["type"] == kind and (
            call_id is None or event.get("call_id") == call_id
        ):
            return event
    raise AssertionError(f"{kind} not received")


def start_video(socket, chat):
    socket.send_json(
        {"type": "call:group_start", "conversation_id": chat, "call_type": "video"}
    )


def test_direct_video_targeting_media_state_and_history(client):
    alice, bob = auth(client, "alice"), auth(client, "bob")
    alice_id, bob_id = user_id(client, alice), user_id(client, bob)
    chat = conversation(client, alice, "Bob Rivera")
    with (
        client.websocket_connect(ws_url(client, alice)) as a,
        client.websocket_connect(ws_url(client, bob)) as b,
    ):
        a.send_json(
            {"type": "call:invite", "conversation_id": chat, "call_type": "video"}
        )
        ringing = receive(a, "call:ringing")
        call_id = ringing["call_id"]
        assert (
            ringing["call_type"] == receive(b, "call:incoming")["call_type"] == "video"
        )
        signal(b, "accept", call_id, is_video_off=True)
        assert receive(b, "call:accepted")["call_type"] == "video"
        assert receive(a, "call:accepted")["is_video_off"] is True

        signal(a, "offer", call_id, target_user_id=alice_id, sdp=OFFER)
        assert receive(a, "call:error")["action"] == "call:offer"
        sdp = OFFER + "a=" + "x" * 40000
        signal(a, "offer", call_id, target_user_id=bob_id, sdp=sdp, from_user_id=bob_id)
        offer = receive(b, "call:offer")
        assert offer["from_user_id"] == alice_id and offer["sdp"] == sdp
        signal(b, "answer", call_id, target_user_id=alice_id, sdp=ANSWER)
        assert receive(a, "call:answer")["from_user_id"] == bob_id
        signal(a, "ice", call_id, target_user_id=bob_id, candidate=ICE)
        assert receive(b, "call:ice")["candidate"] == ICE
        signal(a, "media_state", call_id, is_video_off=True, is_muted=True)
        media = receive(b, "call:media_state")
        assert (
            media["user_id"] == alice_id and media["is_video_off"] and media["is_muted"]
        )
        signal(a, "end", call_id)
        assert receive(b, "call:ended", call_id=call_id)["call_type"] == "video"
        message = receive(b, "message:new")["message"]
        assert message["message_type"] == "call"
        assert json.loads(message["content"])["call_type"] == "video"
    with SessionLocal() as db:
        log = db.get(CallLog, call_id)
        assert (log.call_type, log.status, log.is_group) == (
            "video",
            "completed",
            False,
        )
    assert client.get("/api/calls", headers=bob).json()[0]["call_type"] == "video"


def test_video_mesh_leave_disconnect_and_targeted_signaling(client):
    alice, bob, maya = (auth(client, name) for name in ("alice", "bob", "maya"))
    alice_id, bob_id = user_id(client, alice), user_id(client, bob)
    chat = conversation(client, alice, "Engineering Team")
    with (
        client.websocket_connect(ws_url(client, alice)) as a,
        client.websocket_connect(ws_url(client, maya)) as c,
    ):
        with client.websocket_connect(ws_url(client, bob)) as b:
            start_video(a, chat)
            state = receive(a, "call:room_state")
            call_id = state["call_id"]
            assert state["offer_to"] == []
            for member in (b, c):
                assert (
                    receive(member, "call:group_started", call_id=call_id)["call_type"]
                    == "video"
                )
            assert active(client, bob, chat)["call_type"] == "video"
            signal(b, "group_join", call_id, is_video_off=True)
            assert receive(b, "call:room_state")["offer_to"] == [alice_id]
            joined = receive(a, "call:participant_joined")["participant"]
            assert joined["user_id"] == bob_id and joined["is_video_off"]
            signal(b, "offer", call_id, target_user_id=alice_id, sdp=OFFER)
            assert receive(a, "call:offer")["from_user_id"] == bob_id
            signal(a, "answer", call_id, target_user_id=bob_id, sdp=ANSWER)
            assert receive(b, "call:answer")["from_user_id"] == alice_id
            signal(b, "ice", call_id, target_user_id=alice_id, candidate=ICE)
            assert receive(a, "call:ice")["candidate"] == ICE
            c.send_text("{")
            receive(c, "error", reject_peer_signals=True)

            signal(c, "group_join", call_id)
            assert receive(c, "call:room_state")["offer_to"] == [alice_id, bob_id]
            signal(b, "media_state", call_id, is_video_off=False)
            assert not receive(c, "call:media_state")["is_video_off"]
            signal(a, "group_leave", call_id)
            for peer in (b, c):
                left = receive(peer, "call:participant_left")
                assert left["user_id"] == alice_id and left["participant_count"] == 2
        left = receive(c, "call:participant_left")
        assert left["user_id"] == bob_id and left["participant_count"] == 1
        assert active(client, maya, chat)["call_id"] == call_id
        signal(c, "group_leave", call_id)
        assert receive(c, "call:ended", call_id=call_id)["status"] == "completed"
        message = receive(c, "message:new")["message"]
        content = json.loads(message["content"])
        assert message["message_type"] == "call" and content["is_group"]
        assert content["call_type"] == "video" and content["participant_count"] == 3
        assert active(client, maya, chat) is None
    with SessionLocal() as db:
        log = db.get(CallLog, call_id)
        assert log.is_group and log.status == "completed" and log.callee_id is None
        joins = db.scalars(
            select(CallParticipant).where(CallParticipant.call_id == call_id)
        ).all()
        assert len(joins) == 3 and all(row.left_at for row in joins)
    assert client.get("/api/calls", headers=maya).json()[0]["participant_count"] == 3


def test_concurrent_video_starts_use_one_room(client):
    alice, bob = auth(client, "alice"), auth(client, "bob")
    chat = conversation(client, alice, "Engineering Team")
    with (
        client.websocket_connect(ws_url(client, alice)) as a,
        client.websocket_connect(ws_url(client, bob)) as b,
    ):
        start_video(a, chat)
        start_video(b, chat)
        states = [receive(peer, "call:room_state") for peer in (a, b)]
        assert states[0]["call_id"] == states[1]["call_id"]
        assert sorted(len(state["offer_to"]) for state in states) == [0, 1]
        assert active(client, alice, chat)["participant_count"] == 2
    with SessionLocal() as db:
        logs = db.scalars(
            select(CallLog).where(
                CallLog.conversation_id == chat, CallLog.call_type == "video"
            )
        ).all()
        assert len(logs) == 1


def test_seventh_video_participant_rejected(client):
    extra = ("extraone", "extratwo")
    with SessionLocal.begin() as db:
        db.add_all(
            User(
                username=name,
                display_name=name,
                auth_kind="seed",
                verified_email=f"{name}@example.test",
                password_hash="!",
                avatar_initials="E",
            )
            for name in extra
        )
    users = [
        auth(client, name)
        for name in (
            "alice",
            "bob",
            "maya",
            "david",
            "elena",
            *(f"{name}@example.test" for name in extra),
        )
    ]
    response = client.post(
        "/api/conversations/group",
        headers=users[0],
        json={
            "name": "Capacity test",
            "member_ids": [user_id(client, h) for h in users[1:]],
        },
    )
    assert response.status_code == 200
    chat = response.json()["id"]
    with ExitStack() as stack:
        peers = [
            stack.enter_context(client.websocket_connect(ws_url(client, h)))
            for h in users
        ]
        start_video(peers[0], chat)
        call_id = receive(peers[0], "call:room_state")["call_id"]
        for count, peer in enumerate(peers[1:6], 2):
            signal(peer, "group_join", call_id)
            assert receive(peer, "call:room_state")["participant_count"] == count
        signal(peers[6], "group_join", call_id)
        assert receive(peers[6], "call:room_full")["max_participants"] == 6
        assert active(client, users[6], chat)["participant_count"] == 6


def test_video_mesh_idor_and_payload_limits(client):
    alice, bob, outsider = (auth(client, name) for name in ("alice", "bob", "elena"))
    alice_id = user_id(client, alice)
    chat = conversation(client, alice, "Engineering Team")
    assert (
        client.get(
            f"/api/conversations/{chat}/active-call", headers=outsider
        ).status_code
        == 403
    )
    with (
        client.websocket_connect(ws_url(client, alice)) as a,
        client.websocket_connect(ws_url(client, bob)) as b,
        client.websocket_connect(ws_url(client, outsider)) as d,
    ):
        start_video(a, chat)
        call_id = receive(a, "call:room_state")["call_id"]
        signal(b, "group_join", call_id)
        receive(b, "call:room_state")
        start_video(d, chat)
        assert receive(d, "call:error")["code"] == "FORBIDDEN"
        for action, payload in (
            ("group_join", {}),
            ("offer", {"sdp": OFFER, "target_user_id": alice_id}),
            ("ice", {"candidate": ICE, "target_user_id": alice_id}),
            ("media_state", {"is_video_off": True}),
        ):
            signal(d, action, call_id, **payload)
            assert receive(d, "call:error")["code"] == "FORBIDDEN"

        signal(b, "offer", call_id, sdp=OFFER + "x" * 65536, target_user_id=alice_id)
        assert receive(b, "call:error")["code"] == "INVALID_SIGNAL"
        signal(
            b,
            "ice",
            call_id,
            candidate={**ICE, "candidate": ICE["candidate"] + "x" * 4096},
            target_user_id=alice_id,
        )
        assert receive(b, "call:error")["code"] == "INVALID_SIGNAL"
        a.send_text("{bad json")
        receive(a, "error", reject_peer_signals=True)
        signal(b, "offer", call_id, target_user_id=alice_id, sdp=OFFER)
        assert receive(a, "call:offer")["sdp"] == OFFER


@pytest.mark.parametrize("startup_repair", [False, True])
def test_video_schema_upgrade_preserves_existing_participants(tmp_path, startup_repair):
    engine = create_engine(f"sqlite:///{tmp_path / 'legacy.db'}")

    @event.listens_for(engine, "connect")
    def enable_foreign_keys(connection, _record):
        connection.execute("PRAGMA foreign_keys=ON")

    backend = Path(__file__).resolve().parents[1]
    config = Config(str(backend / "alembic.ini"))
    config.set_main_option("script_location", str(backend / "migrations"))

    def migrate(revision):
        with engine.begin() as connection:
            config.attributes["connection"] = connection
            command.upgrade(config, revision)

    migrate("e4c2b5a18d32")
    # Seed only the user and group required by the old call schema.
    with engine.begin() as connection:
        connection.exec_driver_sql(
            "ALTER TABLE users ADD COLUMN verified_email VARCHAR(100)"
        )
        connection.exec_driver_sql(
            "ALTER TABLE users ADD COLUMN demo_phone_number VARCHAR(16)"
        )
    with Session(engine) as db, db.begin():
        caller = User(
            username="legacy_caller",
            display_name="Legacy caller",
            password_hash="!",
            avatar_initials="LC",
        )
        db.add(caller)
        db.flush()
        chat_id = uid()
        db.execute(
            text(
                "INSERT INTO conversations (id, type, name, created_by, created_at, updated_at) "
                "VALUES (:id, 'group', 'Legacy group', :caller, :now, :now)"
            ),
            {
                "id": chat_id,
                "caller": caller.id,
                "now": now().replace(tzinfo=None).isoformat(sep=" "),
            },
        )
        log = CallLog(
            conversation_id=chat_id,
            caller_id=caller.id,
            is_group=True,
            status="completed",
            ended_at=now(),
        )
        db.add(log)
        db.flush()
        row = CallParticipant(
            call_id=log.id, user_id=caller.id, status="left", left_at=now()
        )
        db.add(row)
        db.flush()
        log_id, row_id = log.id, row.id
    if startup_repair:
        ensure_sqlite_call_schema(engine)
    migrate("head")
    with Session(engine) as db, db.begin():
        row = db.get(CallParticipant, row_id)
        assert row.call_id == log_id and row.left_at
        log = db.get(CallLog, log_id)
        assert log.call_type == "voice"
        log.call_type = "video"
        db.flush()
        assert db.execute(text("PRAGMA foreign_key_check")).all() == []
    engine.dispose()
