import os
import socket
import subprocess
import sys
from contextlib import ExitStack
from datetime import timedelta
from time import monotonic, sleep
from uuid import uuid4

import httpx
import pytest
from sqlalchemy import select

from app.core.database import SessionLocal
from app.models import Message, RealtimeClient, Story, now

from .conftest import auth
from .test_e2ee_and_stories import b64, bundle, connect_author, user_id
from .test_voice_calls import ANSWER, ICE, OFFER, conversation


@pytest.fixture
def workers(client, tmp_path):
    with ExitStack() as stack:
        urls = []
        for name in ("A", "B"):
            listener = stack.enter_context(socket.socket())
            listener.bind(("127.0.0.1", 0))
            listener.listen()
            output = stack.enter_context((tmp_path / name).open("w+"))
            worker = subprocess.Popen(
                [
                    sys.executable,
                    "-m",
                    "uvicorn",
                    "app.main:app",
                    "--fd",
                    str(listener.fileno()),
                ],
                stdin=subprocess.DEVNULL,
                stdout=output,
                stderr=output,
                pass_fds=(listener.fileno(),),
            )
            stack.callback(stop_worker, worker)
            base = f"http://127.0.0.1:{listener.getsockname()[1]}"
            expires = monotonic() + 10
            while monotonic() < expires and worker.poll() is None:
                try:
                    if httpx.get(base + "/ready", timeout=0.5).is_success:
                        break
                except httpx.HTTPError:
                    pass
                sleep(0.05)
            else:
                output.seek(0)
                pytest.fail(f"Worker {name} did not start:\n{output.read()}")
            urls.append(base)
        yield urls


def stop_worker(worker):
    worker.terminate()
    try:
        worker.wait(timeout=5)
    except subprocess.TimeoutExpired:
        worker.kill()
        worker.wait(timeout=5)


class LiveBrowser:
    def __init__(self, transport, origin, headers):
        self.transport = transport
        self.url = f"{origin}/api/realtime/connections/{uuid4()}"
        self.headers = headers
        self.pending = []
        response = transport.post(self.url, headers=headers)
        assert response.status_code == 200, response.text
        self.cursor = response.json()["cursor"]

    def send(self, kind, **fields):
        response = self.transport.post(
            self.url + "/events", headers=self.headers, json={"type": kind, **fields}
        )
        assert response.status_code == 200, response.text

    def drain(self):
        response = self.transport.get(
            self.url, headers=self.headers, params={"cursor": self.cursor}
        )
        assert response.status_code == 200, response.text
        batch = response.json()
        self.cursor = batch["cursor"]
        return batch["events"]

    def receive(self, kind):
        deadline = monotonic() + 4
        while monotonic() < deadline:
            self.pending.extend(self.drain())
            for index, event in enumerate(self.pending):
                if event["type"] == kind:
                    return self.pending.pop(index)
                if event["type"] in {
                    "error",
                    "call:error",
                    "call:unavailable",
                    "group_call:error",
                }:
                    pytest.fail(str(event))
            sleep(0.05)
        pytest.fail(f"Missing {kind}, got {[event['type'] for event in self.pending]}")

    def close(self):
        assert self.transport.delete(self.url, headers=self.headers).status_code == 204


def test_message_crosses_processes_as_ciphertext(client, workers):
    alice, bob, third = (auth(client, name) for name in ("alice", "bob", "elena"))
    aid, bid = (user_id(client, headers) for headers in (alice, bob))
    keys = {aid: bundle(), bid: bundle()}
    for headers, account in [(alice, aid), (bob, bid)]:
        assert client.put(
            "/api/keys/bundle", headers=headers, json=keys[account]
        ).is_success
    chat = conversation(client, alice, "Bob Rivera")
    cipher = b64(os.urandom(48))
    envelope = {
        "version": 1,
        "sender_identity_key": keys[aid]["identity_public_key"],
        "sender_signing_key": keys[aid]["signing_public_key"],
        "sender_ephemeral_key": keys[aid]["signed_pre_key"],
        "sender_signature": b64(os.urandom(64)),
        "message_nonce": b64(os.urandom(16)),
        "iv": b64(os.urandom(12)),
        "wrapped_keys": {
            account: {
                "wrapped_key": b64(os.urandom(48)),
                "iv": b64(os.urandom(12)),
                "identity_key": material["identity_public_key"],
                "opk_id": None,
            }
            for account, material in keys.items()
        },
    }
    with httpx.Client(timeout=4) as http:
        sender, receiver = [
            LiveBrowser(http, origin, headers)
            for origin, headers in zip(workers, [alice, bob])
        ]
        other = LiveBrowser(http, workers[1], third)
        sender.send(
            "message:send",
            conversation_id=chat,
            content=cipher,
            is_encrypted=True,
            encryption_metadata=envelope,
        )
        sent = sender.receive("message:new")["message"]
        received = receiver.receive("message:new")["message"]
        assert received == sent
        assert (
            received["content"] == cipher
            and received["encryption_metadata"] == envelope
        )
        assert not any(event["type"] == "message:new" for event in other.drain())
        assert (
            http.get(receiver.url, headers=third, params={"cursor": 0}).status_code
            == 409
        )
        with SessionLocal() as db:
            record = db.get(Message, sent["id"])
            assert record.is_encrypted and record.content == cipher


@pytest.mark.parametrize("mode", ["voice", "video"])
def test_direct_and_group_calls_across_workers(client, workers, mode):
    alice, bob = (auth(client, name) for name in ("alice", "bob"))
    aid, bid = (user_id(client, headers) for headers in (alice, bob))
    direct = conversation(client, alice, "Bob Rivera")
    group = conversation(client, alice, "Engineering Team")
    with httpx.Client(timeout=4) as http:
        caller, callee = [
            LiveBrowser(http, origin, headers)
            for origin, headers in zip(workers, [alice, bob])
        ]
        caller.send(
            "call:invite",
            conversation_id=direct,
            call_type=mode,
            request_id=str(uuid4()),
        )
        ringing = caller.receive("call:ringing")
        incoming = callee.receive("call:incoming")
        call = ringing["call_id"]
        assert incoming["call_id"] == call and incoming["call_type"] == mode
        callee.send("call:accept", call_id=call)
        assert caller.receive("call:accepted")["call_id"] == call
        caller.send("call:ice", call_id=call, candidate=ICE)
        assert callee.receive("call:ice")["candidate"] == ICE
        caller.send("call:offer", call_id=call, sdp=OFFER)
        assert callee.receive("call:offer")["sdp"] == OFFER
        callee.send("call:answer", call_id=call, sdp=ANSWER)
        assert caller.receive("call:answer")["sdp"] == ANSWER
        caller.send("call:end", call_id=call)
        assert callee.receive("call:ended")["status"] == "completed"

        caller.send(
            "call:group_start",
            conversation_id=group,
            call_type=mode,
            request_id=str(uuid4()),
        )
        started = caller.receive("call:room_state")
        call = started["call_id"]
        assert callee.receive("call:group_started")["call_id"] == call
        callee.send("call:group_join", conversation_id=group, call_id=call)
        joined = callee.receive("call:room_state")
        peers = {
            peer["user_id"]: peer["participant_id"] for peer in joined["participants"]
        }
        assert set(peers) == {aid, bid} and joined["offer_to"] == [aid]
        assert joined["call_type"] == mode
        assert (
            caller.receive("call:participant_joined")["participant"]["user_id"] == bid
        )
        callee.send(
            "call:offer",
            call_id=call,
            target_user_id=aid,
            target_participant_id=peers[aid],
            sdp=OFFER,
        )
        assert caller.receive("call:offer")["sdp"] == OFFER
        caller.send(
            "call:answer",
            call_id=call,
            target_user_id=bid,
            target_participant_id=peers[bid],
            sdp=ANSWER,
        )
        assert callee.receive("call:answer")["sdp"] == ANSWER
        callee.send(
            "call:ice",
            call_id=call,
            target_user_id=aid,
            target_participant_id=peers[aid],
            candidate=ICE,
        )
        assert caller.receive("call:ice")["candidate"] == ICE
        active = http.get(
            workers[1] + f"/api/conversations/{group}/active-call", headers=bob
        )
        assert active.json()["active_call"]["participant_count"] == 2
        callee.close()
        assert caller.receive("call:participant_left")["user_id"] == bid
        caller.close()


def test_story_expiry_and_lease_expiry_use_shared_utc_state(client, workers):
    alice, bob = (auth(client, name) for name in ("alice", "bob"))
    bid = user_id(client, bob)
    connect_author(client, alice, [bid])
    with httpx.Client(timeout=4) as http:
        response = http.post(
            workers[0] + "/api/stories",
            headers=alice,
            json={
                "story_type": "text",
                "text_content": "Will expire",
            },
        )
        assert response.status_code == 201, response.text
        story_id = response.json()["id"]
        path = workers[1] + "/api/stories"
        assert any(
            group["stories"][0]["id"] == story_id
            for group in http.get(path + "/feed", headers=bob).json()["contact_stories"]
        )
        with SessionLocal.begin() as db:
            story = db.get(Story, story_id)
            story.created_at = now() - timedelta(hours=24, seconds=1)
            story.expires_at = now() + timedelta(hours=1)
        assert all(
            item["id"] != story_id
            for group in http.get(path + "/feed", headers=bob).json()["contact_stories"]
            for item in group["stories"]
        )
        for method, endpoint, headers in [
            ("GET", "media", bob),
            ("POST", "view", bob),
            ("GET", "viewers", alice),
            ("POST", "reply", bob),
        ]:
            assert (
                http.request(
                    method,
                    f"{path}/{story_id}/{endpoint}",
                    headers=headers,
                    json={"content": "too late"},
                ).status_code
                == 404
            )

        other = LiveBrowser(http, workers[1], bob)
        with SessionLocal.begin() as db:
            row = db.scalar(select(RealtimeClient).where(RealtimeClient.user_id == bid))
            row.heartbeat_at = now() - timedelta(minutes=5)
        caller = LiveBrowser(http, workers[0], alice)
        assert (
            http.get(
                other.url, headers=bob, params={"cursor": other.cursor}
            ).status_code
            == 409
        )
        caller.send(
            "call:invite", conversation_id=conversation(client, alice, "Bob Rivera")
        )
        assert caller.receive("call:unavailable")["reason"] == "offline"
