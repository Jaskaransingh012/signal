from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

import pytest
from sqlalchemy import delete

from app.core.database import SessionLocal
from app.models import Contact

from .conftest import auth, ws_url
from .test_websocket import receive_type


def me(client, headers):
    return client.get("/api/auth/me", headers=headers).json()["id"]


def demo_group(client, headers):
    return next(
        chat
        for chat in client.get("/api/conversations", headers=headers).json()
        if chat["name"] == "Engineering Team"
    )


def clear_contacts(owner_id, ids):
    with SessionLocal.begin() as db:
        db.execute(
            delete(Contact).where(
                Contact.owner_id == owner_id, Contact.contact_user_id.in_(ids)
            )
        )


@pytest.mark.parametrize(
    "lookup",
    [
        {"identifier": "+15550102"},
        {"identifier": "+1 (555) 010-2"},
        {"identifier": "00 1 (555) 010-2"},
        {"phone_number": "15550102"},
        {"identifier": "555-0102"},
        {"identifier": "bob"},
        {"username": " @BOB "},
    ],
)
def test_add_contact_by_phone_or_username(client, lookup):
    alice, bob = auth(client, "alice"), auth(client, "bob")
    bob_id = me(client, bob)
    clear_contacts(me(client, alice), [bob_id])

    response = client.post(
        "/api/contacts", headers=alice, json={**lookup, "nickname": "  Bobby  "}
    )
    assert response.status_code == 201, response.text
    contact = response.json()
    assert contact["id"] == bob_id
    assert contact["username"] == "bob" and contact["phone_number"] == "+15550102"
    assert contact["nickname"] == "Bobby"
    assert {
        "display_name",
        "avatar_color",
        "avatar_initials",
        "is_online",
        "last_seen",
    } <= contact.keys()
    saved = client.get("/api/contacts", headers=alice).json()
    assert (
        sum(user["id"] == bob_id and user["nickname"] == "Bobby" for user in saved) == 1
    )
    duplicate = client.post("/api/contacts", headers=alice, json={"user_id": bob_id})
    assert duplicate.status_code == 409
    assert duplicate.json()["detail"] == "This user is already in your contacts."


def test_contact_opens_chat_by_returned_user_id(client):
    alice, bob, elena = (auth(client, name) for name in ("alice", "bob", "elena"))
    bob_id = me(client, bob)
    clear_contacts(me(client, alice), [bob_id])
    contact = client.post(
        "/api/contacts", headers=alice, json={"identifier": "00 1 (555) 010-2"}
    )
    assert contact.status_code == 201, contact.text
    assert contact.json()["id"] == bob_id
    direct = client.post(
        "/api/conversations/direct", headers=alice, json={"user_id": bob_id}
    )
    assert direct.status_code == 200, direct.text
    chat_id = direct.json()["id"]
    reverse = client.post(
        "/api/conversations/direct", headers=bob, json={"user_id": me(client, alice)}
    )
    assert reverse.status_code == 200 and reverse.json()["id"] == chat_id
    messages_url = f"/api/conversations/{chat_id}/messages"
    assert client.get(messages_url, headers=alice).status_code == 200
    assert client.get(messages_url, headers=elena).status_code == 403
    assert client.get(messages_url).status_code == 401


def test_search_and_contact_errors(client):
    alice, bob = auth(client, "alice"), auth(client, "bob")
    bob_id = me(client, bob)
    clear_contacts(me(client, alice), [bob_id])
    for query in (" BOB RI ", "@BOB", " +1 555 0102 ", "555.0102"):
        users = client.get(
            "/api/users/search", headers=alice, params={"q": query}
        ).json()
        assert users[0]["id"] == bob_id and users[0]["is_contact"] is False
        assert users[0]["phone_number"] == ("+15550102" if "0102" in query else None)
    for query in ("@alice", "0102", "555010", "+925550102", "%_"):
        assert (
            client.get("/api/users/search", headers=alice, params={"q": query}).json()
            == []
        )
    client.post("/api/contacts", headers=alice, json={"user_id": bob_id})
    saved = client.get("/api/users/search", headers=alice, params={"q": "@BOB"}).json()[
        0
    ]
    assert saved["is_contact"] is True and saved["phone_number"] == "+15550102"
    for identifier, status, detail in (
        ("@alice", 400, "You cannot add yourself as a contact."),
        (
            "does_not_exist",
            404,
            "No Signal user found with that phone number or username.",
        ),
    ):
        result = client.post(
            "/api/contacts", headers=alice, json={"identifier": identifier}
        )
        assert result.status_code == status and result.json()["detail"] == detail


def test_group_add_sources_and_live_delivery(client):
    alice, bob, maya, elena, david = (
        auth(client, name) for name in ("alice", "bob", "maya", "elena", "david")
    )
    bob_id, maya_id, elena_id, david_id = (
        me(client, headers) for headers in (bob, maya, elena, david)
    )
    clear_contacts(me(client, alice), [elena_id, david_id])
    chat = client.post(
        "/api/conversations/group",
        headers=alice,
        json={
            "name": "Release planning",
            "member_ids": [bob_id],
        },
    ).json()
    path = f"/api/conversations/{chat['id']}"
    saved = client.post(path + "/members", headers=alice, json={"user_ids": [maya_id]})
    assert saved.status_code == 200
    assert saved.json()["added_members"][0]["role"] == "member"
    assert saved.json()["last_message"]["content"] == "Alice Chen added Maya Patel"
    with client.websocket_connect(ws_url(client, elena)) as socket:
        added = client.post(
            path + "/members",
            headers=alice,
            json={
                "identifier": "+1 (555) 0105",
                "save_to_contacts": True,
            },
        )
        assert added.status_code == 200, added.text
        event = receive_type(socket, "group:updated")
        assert event["conversation_id"] == chat["id"]
        assert event["conversation"]["name"] == chat["name"]
        assert event["added_user_ids"] == [elena_id]
        assert {user["id"]: user["role"] for user in event["members"]}[
            elena_id
        ] == "member"
        message = receive_type(socket, "message:new")["message"]
        assert message["message_type"] == "system"
        assert message["content"] == "Alice Chen added Elena Brooks"
        assert any(
            item["id"] == chat["id"]
            for item in client.get("/api/conversations", headers=elena).json()
        )
    batched = client.post(
        path + "/members",
        headers=alice,
        json={
            "identifiers": ["@DAVID", "unknown_user"],
            "user_ids": [maya_id],
        },
    )
    assert batched.status_code == 200, batched.text
    result = batched.json()
    assert [user["id"] for user in result["added_members"]] == [david_id]
    assert [user["id"] for user in result["skipped_already_in_group"]] == [maya_id]
    assert result["not_found_identifiers"] == ["unknown_user"]
    ids = {
        contact["id"] for contact in client.get("/api/contacts", headers=alice).json()
    }
    assert elena_id in ids and david_id not in ids
    unknown = client.post(
        path + "/members", headers=alice, json={"identifiers": ["missing"]}
    )
    assert unknown.status_code == 404


def test_admin_roles_and_removal_broadcast(client):
    alice, bob, maya, david, elena = (
        auth(client, name) for name in ("alice", "bob", "maya", "david", "elena")
    )
    alice_id, bob_id, maya_id, elena_id = (
        me(client, headers) for headers in (alice, bob, maya, elena)
    )
    chat = demo_group(client, alice)
    path = f"/api/conversations/{chat['id']}"

    def role(actor, target, value):
        return client.patch(
            f"{path}/members/{target}/role", headers=actor, json={"role": value}
        )

    assert role(alice, alice_id, "member").status_code == 400
    assert client.delete(f"{path}/members/{alice_id}", headers=alice).status_code == 400
    assert role(alice, bob_id, "superadmin").status_code == 422
    assert role(alice, elena_id, "admin").status_code == 404
    assert role(bob, bob_id, "admin").status_code == 403
    assert role(bob, maya_id, "admin").status_code == 403
    assert role(elena, bob_id, "admin").status_code == 403
    assert (
        client.post(
            path + "/members", headers=elena, json={"user_ids": [elena_id]}
        ).status_code
        == 403
    )
    direct = next(
        c["id"]
        for c in client.get("/api/conversations", headers=alice).json()
        if c["name"] == "Bob Rivera"
    )
    assert (
        client.post(
            f"/api/conversations/{direct}/members",
            headers=alice,
            json={"user_id": elena_id},
        ).status_code
        == 400
    )

    with (
        client.websocket_connect(ws_url(client, bob)) as bob_ws,
        client.websocket_connect(ws_url(client, elena)) as elena_ws,
    ):
        promoted = role(alice, bob_id, "admin")
        assert promoted.status_code == 200
        event = receive_type(bob_ws, "group:updated")
        assert (
            next(member for member in event["members"] if member["id"] == bob_id)[
                "role"
            ]
            == "admin"
        )
        first = receive_type(bob_ws, "message:new")["message"]
        assert first["content"] == "Alice Chen made Bob Rivera an admin"
        noop = role(alice, bob_id, "admin")
        assert noop.json()["last_message"]["id"] == first["id"]
        assert (
            client.post(
                path + "/members", headers=bob, json={"user_id": elena_id}
            ).status_code
            == 200
        )
        receive_type(elena_ws, "group:updated")
        receive_type(elena_ws, "message:new")
        assert (
            client.delete(f"{path}/members/{elena_id}", headers=bob).status_code == 200
        )
        removed = receive_type(elena_ws, "group:removed")
        assert removed["name"] == "Engineering Team"
        assert client.get(path + "/messages", headers=elena).status_code == 403
        assert role(bob, maya_id, "admin").status_code == 200
        demoted = role(alice, bob_id, "member")
        assert demoted.status_code == 200
        assert (
            demoted.json()["last_message"]["content"]
            == "Alice Chen dismissed Bob Rivera as admin"
        )
        assert role(bob, maya_id, "member").status_code == 403
        assert (
            client.post(
                path + "/members", headers=bob, json={"user_id": elena_id}
            ).status_code
            == 403
        )
        assert (
            client.delete(f"{path}/members/{maya_id}", headers=bob).status_code == 403
        )

    timeline = client.get(path + "/messages", headers=david).json()
    assert sum(item["content"] == first["content"] for item in timeline) == 1
    assert any(
        item["content"] == "Bob Rivera removed Elena Brooks" for item in timeline
    )
    assert any(
        item["content"] == "Bob Rivera made Maya Patel an admin" for item in timeline
    )


def test_concurrent_admin_demotions_keep_an_admin(client):
    alice, bob = auth(client, "alice"), auth(client, "bob")
    alice_id, bob_id = me(client, alice), me(client, bob)
    chat = demo_group(client, alice)
    path = f"/api/conversations/{chat['id']}/members"
    assert (
        client.patch(
            f"{path}/{bob_id}/role", headers=alice, json={"role": "admin"}
        ).status_code
        == 200
    )
    ready = Barrier(2)

    def demote(headers, target):
        ready.wait(timeout=5)
        return client.patch(
            f"{path}/{target}/role", headers=headers, json={"role": "member"}
        )

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = [
            pool.submit(demote, alice, bob_id),
            pool.submit(demote, bob, alice_id),
        ]
        assert sorted(result.result(timeout=10).status_code for result in results) == [
            200,
            403,
        ]
    assert (
        sum(
            member["role"] == "admin" for member in demo_group(client, alice)["members"]
        )
        == 1
    )
