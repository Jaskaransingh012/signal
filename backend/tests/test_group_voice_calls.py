import json

from sqlalchemy import select

from app.core.database import SessionLocal
from app.models import CallLog, CallParticipant
from app.services import group_call_manager as mesh

from .conftest import auth, ws_url
from .test_voice_calls import ANSWER, ICE, OFFER, conversation
from .test_websocket import receive_type


def user_id(client, headers):
    return client.get("/api/auth/me", headers=headers).json()["id"]


def event(socket, action, **fields):
    socket.send_json({"type": f"group_call:{action}", **fields})


def active(client, headers, chat_id):
    response = client.get(f"/api/conversations/{chat_id}/active-call", headers=headers)
    assert response.status_code == 200, response.text
    return response.json()["active_call"]


def start(socket, chat_id):
    event(socket, "start", conversation_id=chat_id)
    return receive_type(socket, "group_call:state")


def join(socket, chat_id, call_id):
    event(socket, "join", conversation_id=chat_id, call_id=call_id)
    return receive_type(socket, "group_call:state")


def event_for(socket, kind, **fields):
    for _ in range(16):
        message = socket.receive_json()
        if message["type"] == kind and all(
            message.get(key) == value for key, value in fields.items()
        ):
            return message
    raise AssertionError(f"{kind} with {fields} not received")


def test_mesh_lifecycle_history_and_single_room(client):
    alice, bob, maya = (auth(client, name) for name in ("alice", "bob", "maya"))
    alice_id, bob_id, maya_id = (user_id(client, h) for h in (alice, bob, maya))
    chat = conversation(client, alice, "Engineering Team")
    with (
        client.websocket_connect(ws_url(client, alice)) as a,
        client.websocket_connect(ws_url(client, bob)) as b,
        client.websocket_connect(ws_url(client, maya)) as c,
    ):
        state = start(a, chat)
        call_id = state["call_id"]
        assert state["started_by"] == alice_id
        assert state["offer_to"] == []
        assert receive_type(b, "group_call:started")["call_id"] == call_id
        assert active(client, maya, chat)["participant_count"] == 1
        state = join(b, chat, call_id)
        assert state["offer_to"] == [alice_id]
        assert (
            receive_type(a, "group_call:participant_joined")["participant"]["user_id"]
            == bob_id
        )
        state = start(c, chat)
        assert state["call_id"] == call_id and state["offer_to"] == [alice_id, bob_id]
        assert start(c, chat)["offer_to"] == []
        listed = client.get("/api/conversations", headers=maya).json()
        assert (
            next(item for item in listed if item["id"] == chat)["active_call"][
                "participant_count"
            ]
            == 3
        )
        assert {p["user_id"] for p in active(client, alice, chat)["participants"]} == {
            alice_id,
            bob_id,
            maya_id,
        }

        for peer, target in ((a, alice_id), (b, bob_id)):
            event(c, "ice", call_id=call_id, target_user_id=target, candidate=ICE)
            assert receive_type(peer, "group_call:ice")["candidate"] == ICE
            event(
                c,
                "offer",
                call_id=call_id,
                target_user_id=target,
                sdp=OFFER,
                from_user_id=alice_id,
            )
            signal = receive_type(peer, "group_call:offer")
            assert signal["from_user_id"] == maya_id and signal["sdp"] == OFFER
            event(peer, "answer", call_id=call_id, target_user_id=maya_id, sdp=ANSWER)
            assert receive_type(c, "group_call:answer")["from_user_id"] == target
        event(a, "offer", call_id=call_id, target_user_id=maya_id, sdp=OFFER)
        assert receive_type(a, "group_call:error")["code"] == "INVALID_SIGNAL"
        event(b, "mute_state", call_id=call_id, is_muted=True)
        assert receive_type(c, "group_call:mute_state")["user_id"] == bob_id
        assert next(
            p
            for p in active(client, alice, chat)["participants"]
            if p["user_id"] == bob_id
        )["is_muted"]

        event(c, "leave", call_id=call_id)
        assert receive_type(a, "group_call:participant_left")["participant_count"] == 2
        rejoin = join(c, chat, call_id)
        assert rejoin["offer_to"] == [alice_id, bob_id]
        event(c, "leave", call_id=call_id)
        assert receive_type(c, "group_call:participant_left")["participant_count"] == 2
        event(b, "leave", call_id=call_id)
        assert (
            event_for(b, "group_call:participant_left", user_id=bob_id)[
                "participant_count"
            ]
            == 1
        )
        event(a, "leave", call_id=call_id)
        ended = receive_type(a, "group_call:ended")
        assert ended["status"] == "completed"
        message = receive_type(a, "message:new")["message"]
        assert (
            message["message_type"] == "call"
            and json.loads(message["content"])["participant_count"] == 3
        )

    assert active(client, bob, chat) is None
    with SessionLocal() as db:
        log = db.get(CallLog, call_id)
        assert (
            log.is_group
            and log.callee_id is None
            and log.ended_at
            and log.duration_seconds >= 0
        )
        joins = db.scalars(
            select(CallParticipant).where(CallParticipant.call_id == call_id)
        ).all()
        assert len(joins) == 4 and all(p.status == "left" and p.left_at for p in joins)
    history = client.get("/api/calls", headers=maya).json()
    item = next(entry for entry in history if entry["id"] == call_id)
    assert item["is_group"] and item["conversation_name"] == "Engineering Team"
    assert item["participant_count"] == 3 and len(item["participants"]) == 3
    assert any(
        item["id"] == call_id
        for item in client.get(
            f"/api/conversations/{chat}/messages", headers=bob
        ).json()
    )


def test_mesh_security_cap_and_decline(client, monkeypatch):
    monkeypatch.setattr(mesh, "MAX_GROUP_CALL_PARTICIPANTS", 2)
    alice, bob, maya, elena = (
        auth(client, name) for name in ("alice", "bob", "maya", "elena")
    )
    alice_id, bob_id, maya_id = (user_id(client, h) for h in (alice, bob, maya))
    chat = conversation(client, alice, "Engineering Team")
    assert (
        client.get(f"/api/conversations/{chat}/active-call", headers=elena).status_code
        == 403
    )
    with (
        client.websocket_connect(ws_url(client, alice)) as a,
        client.websocket_connect(ws_url(client, bob)) as b,
        client.websocket_connect(ws_url(client, maya)) as c,
        client.websocket_connect(ws_url(client, maya)) as second_c,
        client.websocket_connect(ws_url(client, elena)) as outsider,
    ):
        event(
            second_c, "start", conversation_id=conversation(client, maya, "Alice Chen")
        )
        assert (
            receive_type(second_c, "group_call:error")["code"] == "INVALID_CONVERSATION"
        )
        event(outsider, "start", conversation_id=chat)
        assert receive_type(outsider, "group_call:error")["code"] == "FORBIDDEN"
        call_id = start(a, chat)["call_id"]
        join(b, chat, call_id)
        for action in ("join", "offer"):
            event(
                outsider,
                action,
                conversation_id=chat,
                call_id=call_id,
                target_user_id=alice_id,
                sdp=OFFER,
            )
            assert receive_type(outsider, "group_call:error")["code"] == "FORBIDDEN"
        event(b, "offer", call_id=call_id, target_user_id=maya_id, sdp=OFFER)
        assert receive_type(b, "group_call:error")["code"] == "INVALID_TARGET"
        event(
            b,
            "offer",
            call_id=call_id,
            target_user_id=alice_id,
            sdp=OFFER + "x" * 32768,
        )
        assert receive_type(b, "group_call:error")["code"] == "INVALID_SIGNAL"
        event(c, "join", conversation_id=chat, call_id=call_id)
        assert receive_type(c, "group_call:error")["code"] == "CALL_FULL"
        event(c, "decline", call_id=call_id)
        assert receive_type(c, "group_call:dismiss")["call_id"] == call_id
        assert receive_type(second_c, "group_call:dismiss")["call_id"] == call_id
        assert active(client, maya, chat)["participant_count"] == 2
        event(b, "offer", call_id=call_id, target_user_id=alice_id, sdp=OFFER)
        assert receive_type(a, "group_call:offer")["from_user_id"] == bob_id
    with SessionLocal() as db:
        row = db.scalar(
            select(CallParticipant).where(
                CallParticipant.call_id == call_id, CallParticipant.user_id == maya_id
            )
        )
        assert row.status == "declined"


def test_call_reservations_shared_with_direct_and_other_groups(client):
    alice, bob, maya = (auth(client, name) for name in ("alice", "bob", "maya"))
    bob_id = user_id(client, bob)
    chat = conversation(client, alice, "Engineering Team")
    direct = conversation(client, alice, "Bob Rivera")
    other = client.post(
        "/api/conversations/group",
        headers=alice,
        json={
            "name": "Other team",
            "member_ids": [bob_id],
        },
    ).json()["id"]
    with (
        client.websocket_connect(ws_url(client, alice)) as a,
        client.websocket_connect(ws_url(client, bob)) as b,
        client.websocket_connect(ws_url(client, maya)) as c,
    ):
        a.send_json({"type": "call:invite", "conversation_id": direct})
        call_id = receive_type(a, "call:ringing")["call_id"]
        receive_type(b, "call:incoming")
        event(b, "start", conversation_id=chat)
        assert receive_type(b, "group_call:error")["code"] == "ALREADY_IN_CALL"
        b.send_json({"type": "call:accept", "call_id": call_id})
        receive_type(a, "call:accepted")
        event(a, "start", conversation_id=chat)
        assert receive_type(a, "group_call:error")["code"] == "ALREADY_IN_CALL"
        a.send_json({"type": "call:end", "call_id": call_id})
        receive_type(a, "call:ended")
        room = start(a, chat)["call_id"]
        event(a, "start", conversation_id=other)
        assert receive_type(a, "group_call:error")["code"] == "ALREADY_IN_CALL"
        b.send_json({"type": "call:invite", "conversation_id": direct})
        assert receive_type(b, "call:busy")["reason"] == "busy"
        join(c, chat, room)


def test_socket_binding_disconnect_and_logout_all(client):
    alice, bob = auth(client, "alice"), auth(client, "bob")
    alice_id, bob_id = user_id(client, alice), user_id(client, bob)
    chat = conversation(client, alice, "Engineering Team")
    with client.websocket_connect(ws_url(client, alice)) as a:
        call_id = start(a, chat)["call_id"]
        with client.websocket_connect(ws_url(client, bob)) as b:
            join(b, chat, call_id)
            with client.websocket_connect(ws_url(client, bob)) as spectator:
                event(spectator, "join", conversation_id=chat, call_id=call_id)
                assert (
                    receive_type(spectator, "group_call:error")["code"]
                    == "ALREADY_IN_CALL"
                )
                event(
                    spectator,
                    "ice",
                    call_id=call_id,
                    target_user_id=alice_id,
                    candidate=ICE,
                )
                assert (
                    receive_type(spectator, "group_call:error")["code"] == "FORBIDDEN"
                )
                event(a, "ice", call_id=call_id, target_user_id=bob_id, candidate=ICE)
                assert receive_type(b, "group_call:ice")["from_user_id"] == alice_id
            assert active(client, alice, chat)["participant_count"] == 2
        left = receive_type(a, "group_call:participant_left")
        assert left["participant_count"] == 1 and left["user_id"] == bob_id
        assert client.post("/api/auth/logout-all", headers=alice).status_code == 200
    assert active(client, bob, chat) is None


def test_evict_and_solo_timeout(client, monkeypatch):
    alice, bob, maya = (auth(client, name) for name in ("alice", "bob", "maya"))
    bob_id = user_id(client, bob)
    chat = conversation(client, alice, "Engineering Team")
    with (
        client.websocket_connect(ws_url(client, alice)) as a,
        client.websocket_connect(ws_url(client, bob)) as b,
    ):
        call_id = start(a, chat)["call_id"]
        join(b, chat, call_id)
        assert (
            client.delete(
                f"/api/conversations/{chat}/members/{bob_id}", headers=alice
            ).status_code
            == 200
        )
        assert receive_type(b, "group_call:ended")["reason"] == "removed_from_group"
        assert receive_type(a, "group_call:participant_left")["user_id"] == bob_id
        event(b, "join", conversation_id=chat, call_id=call_id)
        assert receive_type(b, "group_call:error")["code"] == "FORBIDDEN"
        event(a, "leave", call_id=call_id)
        assert receive_type(a, "group_call:ended")["status"] == "completed"
        monkeypatch.setattr(mesh, "SOLO_TIMEOUT_SECONDS", 0.1)
        solo = start(a, chat)["call_id"]
        assert solo != call_id
        ended = receive_type(a, "group_call:ended")
        assert ended["call_id"] == solo and ended["status"] == "missed"
    assert active(client, maya, chat) is None
