import json
from datetime import timedelta
from uuid import uuid4

import pytest

from app.core.database import SessionLocal
from app.models import CallLog, now
from app.services import call_manager
from app.services.call_manager import calls

from .conftest import auth, ws_url
from .test_websocket import receive_type

OFFER = "v=0\r\ns=offer\r\n"
ANSWER = "v=0\r\ns=answer\r\n"
ICE = {
    "candidate": "candidate:1 1 udp 1 192.0.2.1 4567 typ host",
    "sdpMid": "0",
    "sdpMLineIndex": 0,
}


def conversation(client, headers, name):
    return next(
        chat["id"]
        for chat in client.get("/api/conversations", headers=headers).json()
        if chat["name"] == name
    )


def invite(caller, callee, chat_id):
    request_id = str(uuid4())
    caller.send_json(
        {
            "type": "call:invite",
            "conversation_id": chat_id,
            "request_id": request_id,
            # The client cannot redirect the call or spoof the caller.
            "caller_id": str(uuid4()),
            "target_user_id": str(uuid4()),
        }
    )
    ringing = receive_type(caller, "call:ringing")
    incoming = receive_type(callee, "call:incoming")
    assert ringing["request_id"] == request_id
    assert ringing["call_id"] == incoming["call_id"]
    assert ringing["conversation_id"] == incoming["conversation_id"] == chat_id
    return incoming


def signal(socket, action, call_id, **payload):
    socket.send_json({"type": "call:" + action, "call_id": call_id, **payload})


def accept(caller, callee, call_id):
    signal(callee, "accept", call_id)
    assert receive_type(callee, "call:accepted")["call_id"] == call_id
    assert receive_type(caller, "call:accepted")["call_id"] == call_id


def ended(socket, call_id, status, reason=None):
    event = receive_type(socket, "call:ended")
    assert event["call_id"] == call_id
    assert event["status"] == status and event["reason"] == (reason or status)
    message = receive_type(socket, "message:new")["message"]
    assert message["id"] == call_id and message["message_type"] == "call"
    content = json.loads(message["content"])
    assert content["call_id"] == call_id and content["status"] == status
    return content


def test_signaling_lifecycle_persists_history_and_chat_preview(client):
    alice, bob = auth(client, "alice"), auth(client, "bob")
    chat_id = conversation(client, alice, "Bob Rivera")
    assert client.get("/api/calls").status_code == 401
    with (
        client.websocket_connect(ws_url(client, alice)) as caller,
        client.websocket_connect(ws_url(client, bob)) as callee,
    ):
        incoming = invite(caller, callee, chat_id)
        assert incoming["caller"]["username"] == "alice"
        call_id = incoming["call_id"]
        accept(caller, callee, call_id)
        signal(caller, "ice", call_id, candidate=ICE)
        assert receive_type(callee, "call:ice")["candidate"] == ICE
        signal(caller, "offer", call_id, sdp=OFFER)
        assert receive_type(callee, "call:offer")["sdp"] == OFFER
        signal(callee, "answer", call_id, sdp=ANSWER)
        assert receive_type(caller, "call:answer")["sdp"] == ANSWER
        signal(callee, "ice", call_id, candidate=ICE)
        assert receive_type(caller, "call:ice")["candidate"] == ICE
        signal(callee, "mute_state", call_id, is_muted=True)
        assert receive_type(caller, "call:mute_state")["is_muted"] is True
        with SessionLocal.begin() as db:
            log = db.get(CallLog, call_id)
            assert log.status == "connected" and log.answered_at is not None
            log.answered_at = now() - timedelta(seconds=84)
        signal(caller, "end", call_id)
        content = ended(callee, call_id, "completed")
        assert ended(caller, call_id, "completed") == content
        assert content["duration_seconds"] >= 84
        assert content["caller_id"] == incoming["caller"]["id"]
    for headers, direction, peer in (
        (alice, "outgoing", "bob"),
        (bob, "incoming", "alice"),
    ):
        history = client.get("/api/calls", headers=headers).json()
        assert history[0]["id"] == call_id and history[0]["status"] == "completed"
        assert (
            history[0]["direction"] == direction
            and history[0]["peer"]["username"] == peer
        )
        assert history[0]["duration_seconds"] == content["duration_seconds"]
        assert history[0]["started_at"] >= history[-1]["started_at"]
    timeline = client.get(f"/api/conversations/{chat_id}/messages", headers=bob).json()
    assert [item["id"] for item in timeline].count(call_id) == 1
    previews = client.get("/api/conversations", headers=bob).json()
    assert (
        next(chat for chat in previews if chat["id"] == chat_id)["last_message"]["id"]
        == call_id
    )


def test_decline_cancel_and_busy(client):
    alice, bob, maya = (auth(client, name) for name in ("alice", "bob", "maya"))
    chat_id = conversation(client, alice, "Bob Rivera")
    other_chat = conversation(client, maya, "Alice Chen")
    with (
        client.websocket_connect(ws_url(client, alice)) as caller,
        client.websocket_connect(ws_url(client, bob)) as callee,
        client.websocket_connect(ws_url(client, maya)) as third,
    ):
        call_id = invite(caller, callee, chat_id)["call_id"]
        accept(caller, callee, call_id)
        third.send_json({"type": "call:invite", "conversation_id": other_chat})
        busy = receive_type(third, "call:busy")
        assert busy["reason"] == "busy"
        assert client.get("/api/calls", headers=maya).json()[0]["status"] == "busy"
        signal(caller, "end", call_id)
        ended(caller, call_id, "completed")
        ended(callee, call_id, "completed")
        for actor, action, status in [
            (callee, "reject", "declined"),
            (caller, "cancel", "canceled"),
        ]:
            call_id = invite(caller, callee, chat_id)["call_id"]
            signal(actor, action, call_id)
            assert ended(caller, call_id, status)["duration_seconds"] == 0
            ended(callee, call_id, status)


def test_other_callee_tab_dismissed_and_cannot_relay_or_end(client):
    alice, bob = auth(client, "alice"), auth(client, "bob")
    chat_id = conversation(client, alice, "Bob Rivera")
    with (
        client.websocket_connect(ws_url(client, alice)) as caller,
        client.websocket_connect(ws_url(client, bob)) as callee,
        client.websocket_connect(ws_url(client, bob)) as other_tab,
    ):
        other_tab.send_json({"type": "call:accept", "call_id": str(uuid4())})
        receive_type(other_tab, "call:error")
        call_id = invite(caller, callee, chat_id)["call_id"]
        assert receive_type(other_tab, "call:incoming")["call_id"] == call_id
        accept(caller, callee, call_id)
        assert receive_type(other_tab, "call:dismiss")["call_id"] == call_id
        for action in ("accept", "answer", "end"):
            signal(other_tab, action, call_id, sdp=ANSWER)
            assert receive_type(other_tab, "call:error")["action"] == "call:" + action
        signal(caller, "offer", call_id, sdp=OFFER)
        assert receive_type(callee, "call:offer")["call_id"] == call_id
        signal(callee, "end", call_id)
        ended(caller, call_id, "completed")


def test_abrupt_disconnect_releases_both_users(client):
    alice, bob = auth(client, "alice"), auth(client, "bob")
    chat_id = conversation(client, alice, "Bob Rivera")
    with client.websocket_connect(ws_url(client, bob)) as callee:
        with client.websocket_connect(ws_url(client, alice)) as caller:
            incoming = invite(caller, callee, chat_id)
            call_id = incoming["call_id"]
            accept(caller, callee, call_id)
        ended(callee, call_id, "completed", "disconnected")
        with SessionLocal() as db:
            log = db.get(CallLog, call_id)
            assert log.status == "completed"
            assert log.caller_id not in calls.user_active_call
            assert log.callee_id not in calls.user_active_call
        with client.websocket_connect(ws_url(client, alice)) as reconnected:
            callback = invite(callee, reconnected, chat_id)["call_id"]
            signal(callee, "cancel", callback)
            ended(callee, callback, "canceled")


def test_idor_and_malformed_signals_leave_the_call_usable(client):
    alice, bob, elena = (auth(client, name) for name in ("alice", "bob", "elena"))
    chat_id = conversation(client, alice, "Bob Rivera")
    group_id = conversation(client, alice, "Engineering Team")
    with (
        client.websocket_connect(ws_url(client, alice)) as caller,
        client.websocket_connect(ws_url(client, bob)) as callee,
        client.websocket_connect(ws_url(client, elena)) as third,
    ):
        third.send_json({"type": "call:invite", "conversation_id": chat_id})
        assert (
            receive_type(third, "call:error")["message"] == "Not a conversation member"
        )
        caller.send_json({"type": "call:invite", "conversation_id": group_id})
        assert (
            receive_type(caller, "call:error")["message"]
            == "Voice calls require a one-to-one chat"
        )
        call_id = invite(caller, callee, chat_id)["call_id"]
        signal(third, "accept", call_id)
        assert receive_type(third, "call:error")["message"] == "Call is unavailable"
        accept(caller, callee, call_id)
        for action in ("offer", "end"):
            signal(third, action, call_id, sdp=OFFER)
            assert receive_type(third, "call:error")["message"] == "Call is unavailable"
        assert all(
            item["id"] != call_id
            for item in client.get("/api/calls", headers=elena).json()
        )

        for sdp in ([], "v=0" + "x" * 32768, "not-sdp"):
            signal(caller, "offer", call_id, sdp=sdp)
            assert receive_type(caller, "call:error")["action"] == "call:offer"
        for candidate in (
            [],
            {"candidate": "candidate:without-media-id"},
            {**ICE, "candidate": ICE["candidate"] + "x" * 4096},
        ):
            signal(caller, "ice", call_id, candidate=candidate)
            assert receive_type(caller, "call:error")["action"] == "call:ice"
        signal(caller, "mute_state", call_id, is_muted="true")
        assert receive_type(caller, "call:error")["action"] == "call:mute_state"
        signal(caller, "offer", call_id, sdp=OFFER)
        assert receive_type(callee, "call:offer")["sdp"] == OFFER
        signal(caller, "end", call_id)
        ended(callee, call_id, "completed")


def test_offline_and_server_ring_timeout(client, monkeypatch: pytest.MonkeyPatch):
    alice, bob = auth(client, "alice"), auth(client, "bob")
    chat_id = conversation(client, alice, "Bob Rivera")
    with client.websocket_connect(ws_url(client, alice)) as caller:
        caller.send_json({"type": "call:invite", "conversation_id": chat_id})
        unavailable = receive_type(caller, "call:unavailable")
        assert unavailable["reason"] == "offline"
        assert (
            receive_type(caller, "message:new")["message"]["id"]
            == unavailable["call_id"]
        )
        monkeypatch.setattr(call_manager, "RING_SECONDS", 0.2)
        with client.websocket_connect(ws_url(client, bob)) as callee:
            call_id = invite(caller, callee, chat_id)["call_id"]
            ended(caller, call_id, "missed")
            ended(callee, call_id, "missed")
    history = client.get("/api/calls", headers=bob).json()
    assert history[0]["id"] == call_id and history[0]["status"] == "missed"
