"""Auth contract and lifecycle checks against the isolated fixture database."""

from base64 import b64encode
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from datetime import timedelta
from secrets import token_urlsafe
from threading import Barrier

import jwt
import pytest
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec, utils
from sqlalchemy import select, update
from starlette.websockets import WebSocketDisconnect

from app.core.config import SECRET_KEY
from app.core.database import SessionLocal
from app.core.rate_limit import SlidingWindow
from app.core.security import digest
from app.models import OTPChallenge, RefreshSession, User, WebSocketTicket, now
from app.routers import auth as auth_router
from app.services import challenges

from .conftest import auth, bearer, login, login_identifier, ws_url
from .test_websocket import receive_type

ROOT = "/api/auth/"


def test_demo_otp_creates_fresh_profiles_without_verified_identities(
    client, monkeypatch
):
    path = ROOT + "demo-otp"
    signup = {
        "display_name": "Demo Visitor",
        "code": "123456",
        "phone_number": "+12025550119",
    }
    assert client.post(path, json=signup).status_code == 404
    monkeypatch.setattr(
        auth_router, "settings", replace(auth_router.settings, otp_provider="demo")
    )

    def begin(number):
        return client.post(path + "/request", json={"phone_number": number})

    assert begin(signup["phone_number"]).json() == {"requires_profile": True}
    wrong = client.post(path, json={**signup, "code": "654321"})
    assert wrong.status_code == 400
    assert wrong.json()["detail"]["remaining_attempts"] == 4
    assert (
        client.post(path, json={**signup, "identifier": "+12025550119"}).status_code
        == 422
    )
    first = client.post(path, json=signup)
    duplicate = begin(signup["phone_number"])
    assert duplicate.status_code == 409
    assert "access_token" not in duplicate.json()
    assert begin(login_identifier("alice")).status_code == 409
    second_number = "+12025550118"
    assert begin(second_number).json() == {"requires_profile": True}
    created = [first, client.post(path, json={**signup, "phone_number": second_number})]
    assert all(response.status_code == 201 for response in created)
    sessions = [response.json() for response in created]
    assert sessions[0]["user"]["id"] != sessions[1]["user"]["id"]
    with SessionLocal() as db:
        for session, number in zip(
            sessions, (signup["phone_number"], second_number), strict=True
        ):
            user = db.get(User, session["user"]["id"])
            assert (user.auth_kind, user.phone_number, user.verified_email) == (
                "demo",
                None,
                None,
            )
            assert user.demo_phone_number == number
            assert client.get(ROOT + "me", headers=bearer(session)).status_code == 200
    headers = bearer(sessions[0])
    assert sessions[0]["requires_pin_setup"]
    assert client.get("/api/contacts", headers=headers).status_code == 403
    assert (
        client.post(ROOT + "pin", headers=headers, json={"pin": "380574"}).status_code
        == 200
    )
    for query in ("+1 (202) 555-0118", "Demo Visitor"):
        hits = client.get(
            "/api/users/search", params={"q": query}, headers=headers
        ).json()
        assert [hit["id"] for hit in hits] == [sessions[1]["user"]["id"]]
        assert hits[0]["demo_phone_number"] == second_number
        assert hits[0]["phone_number"] is None
    monkeypatch.setattr(auth_router, "local_demo_login", lambda request: True)
    assert begin(second_number).json() == {"requires_profile": False}
    returning = client.post(
        path, json={"phone_number": second_number, "code": "123456"}
    )
    assert returning.status_code == 200
    assert returning.json()["user"]["id"] == sessions[1]["user"]["id"]
    assert returning.json()["requires_pin_setup"]


def test_demo_device_sign_in_reopens_expired_account(client, monkeypatch):
    monkeypatch.setattr(
        auth_router, "settings", replace(auth_router.settings, otp_provider="demo")
    )
    number = "+12025550129"
    submitted = {"phone_number": number, "code": "123456"}
    path = ROOT + "demo-otp"
    opts = {"phone_number": number}
    assert client.post(path + "/request", json=opts).status_code == 200
    created = client.post(
        path, json={**submitted, "display_name": "Returning Demo"}
    ).json()
    account = created["user"]["id"]
    key = ec.generate_private_key(ec.SECP256R1())

    def encode(value):
        return b64encode(value).decode("ascii")

    def public(k):
        return encode(
            k.public_key().public_bytes(
                serialization.Encoding.X962,
                serialization.PublicFormat.UncompressedPoint,
            )
        )

    def signature(k, payload):
        first, second = utils.decode_dss_signature(
            k.sign(payload, ec.ECDSA(hashes.SHA256()))
        )
        return encode(first.to_bytes(32, "big") + second.to_bytes(32, "big"))

    assert (
        client.post(
            ROOT + "pin", headers=bearer(created), json={"pin": "428679"}
        ).status_code
        == 200
    )
    identity = ec.generate_private_key(ec.SECP256R1())
    prekey = ec.generate_private_key(ec.SECP256R1())
    response = client.put(
        "/api/keys/bundle",
        headers=bearer(created),
        json={
            "identity_public_key": public(identity),
            "signing_public_key": public(key),
            "signed_pre_key": public(prekey),
            "signed_pre_key_signature": signature(key, b"fixture prekey"),
        },
    )
    assert response.status_code == 200, response.text
    with SessionLocal.begin() as db:
        db.execute(
            update(RefreshSession)
            .where(RefreshSession.user_id == account)
            .values(expires_at=now() - timedelta(seconds=1))
        )

    assert me(client, created).status_code == 401
    assert rotate(client, created).status_code == 401
    assert client.post(path + "/request", json=opts).json() == {
        "requires_profile": False,
        "pin_available": True,
    }
    entered = client.post(path, json={**submitted, "use_pin": False})
    assert entered.status_code == 200
    challenge = entered.json()
    assert challenge["user_id"] == account
    assert challenge["requires_device_proof"] is True
    assert "access_token" not in challenge
    token = challenge["device_challenge"]
    payload = ("signal-clone-demo-device-v1\0" + token).encode("ascii")
    other_key = ec.generate_private_key(ec.SECP256R1())
    device_path = ROOT + "demo-device"
    assert (
        client.post(
            device_path,
            json={"challenge": token, "signature": signature(other_key, payload)},
        ).status_code
        == 401
    )
    proof = {"challenge": token, "signature": signature(key, payload)}
    valid = client.post(device_path, json=proof)
    assert valid.status_code == 200, valid.text
    pin = valid.json()
    assert pin["requires_pin"] is True and "access_token" not in pin
    resumed = client.post(
        ROOT + "verify-pin",
        json={"pin_challenge_token": pin["pin_challenge_token"], "pin": "428679"},
    )
    assert resumed.status_code == 200
    assert resumed.json()["user"]["id"] == account
    assert resumed.json()["user"]["demo_phone_number"] == number
    assert client.post(device_path, json=proof).status_code == 400
    with SessionLocal() as db:
        assert (
            len(
                db.scalars(
                    select(User.id).where(User.demo_phone_number == number)
                ).all()
            )
            == 1
        )


def test_demo_pin_opens_same_account_without_the_browser_key(client, monkeypatch):
    monkeypatch.setattr(
        auth_router, "settings", replace(auth_router.settings, otp_provider="demo")
    )
    path = ROOT + "demo-otp"
    number = "+12025550139"
    phone = {"phone_number": number}
    code = {**phone, "code": "123456"}
    pin = "795068"

    def begin():
        status = client.post(path + "/request", json=phone)
        assert status.status_code == 200, status.text
        reply = client.post(path, json=code)
        assert reply.status_code == 200, reply.text
        bundle = reply.json()
        assert bundle["requires_demo_pin"] is True
        assert "access_token" not in bundle and "requires_device_proof" not in bundle
        return bundle["demo_pin_challenge"]

    def verify_pin(challenge, value):
        return client.post(
            ROOT + "demo-pin", json={"challenge": challenge, "pin": value}
        )

    assert client.post(path + "/request", json=phone).status_code == 200
    initial = client.post(
        path, json={**code, "display_name": "Cross-device Demo"}
    ).json()
    uid = initial["user"]["id"]
    assert (
        client.post(
            ROOT + "pin", headers=bearer(initial), json={"pin": "123456"}
        ).status_code
        == 400
    )
    assert (
        client.post(
            ROOT + "pin", headers=bearer(initial), json={"pin": pin}
        ).status_code
        == 200
    )
    with SessionLocal.begin() as db:
        db.execute(
            update(RefreshSession)
            .where(RefreshSession.user_id == uid)
            .values(expires_at=now() - timedelta(seconds=1))
        )
    assert me(client, initial).status_code == 401

    ticket = begin()
    assert verify_pin(ticket, "123456").json()["detail"]["remaining_attempts"] == 4
    ticket = begin()
    assert verify_pin(ticket, "795069").json()["detail"]["remaining_attempts"] == 3
    ticket = begin()
    assert verify_pin(ticket, "795069").json()["detail"]["remaining_attempts"] == 2
    assert verify_pin(ticket, "795069").json()["detail"]["remaining_attempts"] == 1
    assert verify_pin(ticket, "795069").status_code == 429
    ticket = begin()
    limited = verify_pin(ticket, pin)
    assert limited.status_code == 429 and int(limited.headers["Retry-After"]) > 30

    with SessionLocal.begin() as db:
        db.execute(
            update(OTPChallenge)
            .where(OTPChallenge.identifier == "demo-pin:" + uid)
            .values(expires_at=now() - timedelta(seconds=1))
        )
    ticket = begin()
    signed_in = verify_pin(ticket, pin)
    assert signed_in.status_code == 200, signed_in.text
    assert signed_in.json()["user"]["id"] == uid
    assert signed_in.json()["user"]["demo_phone_number"] == number
    assert verify_pin(ticket, pin).status_code == 400
    with SessionLocal() as db:
        assert (
            len(
                db.scalars(
                    select(User.id).where(User.demo_phone_number == number)
                ).all()
            )
            == 1
        )


def test_request_otp_checks_account_before_issuing_a_challenge(client):
    path = ROOT + "request-otp"
    for data, status, code in (
        (
            {"identifier": "+1 555 0101", "mode": "register"},
            409,
            "PHONE_ALREADY_EXISTS",
        ),
        (
            {"identifier": "+12025550144", "mode": "register", "username": " @alice "},
            409,
            "USERNAME_ALREADY_EXISTS",
        ),
        ({"identifier": "+12025550144", "mode": "login"}, 404, "ACCOUNT_NOT_FOUND"),
    ):
        response = client.post(path, json=data)
        assert response.status_code == status, response.text
        assert response.json()["detail"]["code"] == code
    with SessionLocal() as db:
        assert db.scalar(select(OTPChallenge)) is None


def request_code(client, identifier="alice"):
    return client.post(
        ROOT + "request-otp", json={"identifier": login_identifier(identifier)}
    )


def verify(client, identifier="alice", code=None, **kwargs):
    identifier = login_identifier(identifier)
    if code is None:
        code = client.otp_inbox.codes.get(identifier.strip().lower(), "000000")
    return client.post(
        ROOT + "verify-otp", json={"identifier": identifier, "code": code, **kwargs}
    )


def rotate(client, tokens):
    return client.post(
        ROOT + "refresh", json={"refresh_token": tokens["refresh_token"]}
    )


def me(client, tokens):
    return client.get(ROOT + "me", headers=bearer(tokens))


def test_otp_normalization_and_hashing(client):
    result = request_code(client, "  +15550101  ")
    assert result.json() == {
        "message": "Verification code sent",
        "expires_in_seconds": 300,
    }
    with SessionLocal() as db:
        challenge = db.scalar(select(OTPChallenge))
        assert challenge.identifier == "+15550101" and len(challenge.otp_hash) == 64
        assert challenge.otp_hash != digest(client.otp_inbox.codes["+15550101"])
        assert 295 < (challenge.expires_at - now()).total_seconds() <= 300
    tokens = verify(client).json()
    assert me(client, tokens).json()["username"] == "alice"
    claims = jwt.decode(tokens["access_token"], SECRET_KEY, algorithms=["HS256"])
    assert claims["exp"] - claims["iat"] == 900
    assert claims["type"] == "access" and claims["tv"] == 1
    assert claims["sub"] == tokens["user"]["id"] and claims["jti"]
    assert verify(client).status_code == 400
    with SessionLocal() as db:
        row = db.scalar(select(RefreshSession))
        assert row.token_hash == digest(tokens["refresh_token"])
        assert timedelta(days=6) < row.expires_at - now() <= timedelta(days=7)


@pytest.mark.parametrize(
    "identifier",
    [
        "",
        "aa",
        "a-b",
        "1234567890123456789012345678901",
        "+123",
        "+0123456789",
        "a@b",
    ],
)
def test_malformed_identifier(client, identifier):
    assert request_code(client, identifier).status_code == 400
    assert verify(client, identifier).status_code == 400


def test_expiry_replacement_and_lockout(client):
    request_code(client)
    with SessionLocal.begin() as db:
        old = db.scalar(select(OTPChallenge)).id
        db.execute(update(OTPChallenge).values(expires_at=now() - timedelta(seconds=1)))
    assert verify(client).status_code == 400
    request_code(client)
    with SessionLocal() as db:
        assert db.get(OTPChallenge, old) is None
    for n in range(5):
        code = client.otp_inbox.codes["+15550101"]
        result = verify(client, code="000000" if code != "000000" else "000001")
        assert result.status_code == (429 if n == 4 else 400)
    assert verify(client).status_code == 429
    with SessionLocal() as db:
        assert db.scalar(select(OTPChallenge)).attempts == 5
    assert request_code(client).status_code == 200
    assert verify(client).status_code == 200


def test_random_delivery_replaces_old_code(client, monkeypatch):
    delivered = []
    codes = iter([19, 825900])
    monkeypatch.setattr(challenges.secrets, "randbelow", lambda upper: next(codes))
    for _ in range(2):
        result = request_code(client, "+14155550123")
        assert result.json() == {
            "message": "Verification code sent",
            "expires_in_seconds": 300,
        }
        delivered.append(client.otp_inbox.codes["+14155550123"])
    assert delivered == ["000019", "825900"]
    assert verify(client, "+14155550123", delivered[0]).status_code == 400
    assert verify(client, "+14155550123", delivered[1]).json()["requires_profile"]


def test_delivery_unavailable_invalidates_challenge(client, monkeypatch):
    def unavailable(identifier, code):
        raise OSError("Provider unavailable")

    monkeypatch.setattr(client.otp_inbox, "send", unavailable)
    assert request_code(client).status_code == 503
    assert verify(client).status_code == 400


def test_profile_scoped_single_use(client):
    identifier = "+14155550123"
    request_code(client, identifier)
    token = verify(client, identifier).json()["profile_token"]
    assert me(client, {"access_token": token}).status_code == 401
    data = {
        "profile_token": token,
        "display_name": "  Avery  ",
        "avatar_color": "#abcdef",
        "pin": "0461",
    }
    result = client.post(ROOT + "complete-profile", json=data)
    assert result.json()["user"]["display_name"] == "Avery"
    assert result.json()["user"]["pin_enabled"]
    assert client.post(ROOT + "complete-profile", json=data).status_code == 400
    request_code(client, identifier)
    assert verify(client, identifier).json()["requires_pin"]


def test_verified_mobile_registration_requires_pin_and_can_sign_in_on_second_device(
    client,
):
    identifier = "+14155550124"
    assert request_code(client, identifier).status_code == 200
    pending = verify(client, identifier, display_name="Onboarding").json()
    assert pending["is_new_user"] and pending["requires_pin_setup"]
    assert not pending["has_pin"] and not pending["requires_pin_verification"]
    headers = bearer(pending)
    assert not me(client, pending).json()["has_pin"]
    assert client.get("/api/conversations", headers=headers).status_code == 403
    assert client.post(ROOT + "ws-ticket", headers=headers).status_code == 403

    # The same verified number can return during incomplete onboarding.
    assert request_code(client, identifier).status_code == 200
    legacy = verify(client, identifier).json()
    assert not legacy["is_new_user"] and legacy["requires_pin_setup"]
    assert legacy["user"]["id"] == pending["user"]["id"]
    pin_result = client.post(ROOT + "pin", headers=bearer(legacy), json={"pin": "7391"})
    assert pin_result.status_code == 200
    assert pin_result.json()["has_pin"] and pin_result.json()["user"]["has_pin"]
    assert me(client, legacy).json()["has_pin"]
    assert (
        client.request(
            "DELETE", ROOT + "pin", headers=headers, json={"current_pin": "7391"}
        ).status_code
        == 400
    )

    assert request_code(client, identifier).status_code == 200
    challenge = verify(client, identifier).json()
    assert challenge["has_pin"] and challenge["requires_pin_verification"]
    assert "access_token" not in challenge
    second = client.post(
        ROOT + "verify-pin",
        headers={"User-Agent": "Device-2"},
        json={"pin_challenge_token": challenge["pin_challenge_token"], "pin": "7391"},
    )
    assert second.status_code == 200
    result = second.json()
    assert result["has_pin"] and result["user"]["id"] == pending["user"]["id"]
    devices = client.get(ROOT + "sessions", headers=bearer(result)).json()
    assert len(devices) >= 2
    assert any(
        device["user_agent"] == "Device-2" and device["current"] for device in devices
    )


def test_otp_cannot_open_password_accounts(client):
    data = {
        "username": "legacy",
        "password": "a private long passphrase",
        "display_name": "Legacy",
    }
    registered = client.post(ROOT + "register", json=data)
    assert registered.status_code == 201
    with SessionLocal.begin() as db:
        db.get(
            User, registered.json()["user"]["id"]
        ).verified_email = "legacy@example.test"
    request_code(client, "legacy@example.test")
    assert verify(client, "legacy@example.test").status_code == 400
    assert client.post(ROOT + "login", json=data).status_code == 200


def test_rate_limits_scope_and_headers(client):
    for _ in range(5):
        assert request_code(client).status_code == 200
    blocked = request_code(client, " +15550101 ")
    assert blocked.status_code == 429 and int(blocked.headers["retry-after"]) > 0
    assert request_code(client, "bob").status_code == 200
    for _ in range(10):
        assert verify(client, "unknown@example.test").status_code == 400
    assert verify(client, "unknown@example.test").status_code == 429
    for _ in range(20):
        assert rotate(client, {"refresh_token": "invalid"}).status_code == 401
    assert rotate(client, {"refresh_token": "invalid"}).status_code == 429
    assert blocked.headers["x-frame-options"] == "DENY"
    assert blocked.headers["x-content-type-options"] == "nosniff"
    assert blocked.headers["referrer-policy"] == "strict-origin-when-cross-origin"


def test_window_cleanup_and_thread_safety():
    clock = [0]
    limiter = SlidingWindow(clock=lambda: clock[0])
    with ThreadPoolExecutor(max_workers=6) as pool:
        assert (
            list(pool.map(lambda _: limiter.retry_after("a", 5), range(20))).count(0)
            == 5
        )
    clock[0] = 61
    assert limiter.retry_after("b", 1) == 0 and "a" not in limiter.entries


def test_invalid_jwts(client):
    tokens = login(client)
    raw = tokens["access_token"]
    payload = jwt.decode(raw, SECRET_KEY, algorithms=["HS256"])
    unsigned = jwt.encode(payload, key=None, algorithm="none")
    invalid = [
        raw + "bad",
        unsigned,
        jwt.encode(payload, token_urlsafe(48), algorithm="HS256"),
    ]
    for changes in [
        {"exp": 1},
        {"type": "pin"},
        {"tv": 2},
        {"iat": int(now().timestamp()) + 3600},
    ]:
        invalid.append(
            jwt.encode({**payload, **changes}, SECRET_KEY, algorithm="HS256")
        )
    for key in ("sub", "exp", "iat", "jti", "type", "tv", "sid"):
        invalid.append(
            jwt.encode(
                {k: v for k, v in payload.items() if k != key},
                SECRET_KEY,
                algorithm="HS256",
            )
        )
    for token in invalid:
        assert me(client, {"access_token": token}).status_code == 401


def test_refresh_replay_isolated_to_family(client):
    original = login(client)
    independent = login(client)
    successor = rotate(client, original).json()
    assert successor["access_token"] != original["access_token"]
    assert successor["refresh_token"] != original["refresh_token"]
    with SessionLocal() as db:
        row = db.scalar(
            select(RefreshSession).where(
                RefreshSession.token_hash == digest(original["refresh_token"])
            )
        )
        assert row.revoked_at and row.replaced_by_id
        assert (
            db.get(RefreshSession, row.replaced_by_id).token_family_id
            == row.token_family_id
        )
    assert rotate(client, original).status_code == 401
    assert rotate(client, successor).status_code == 401
    assert me(client, successor).status_code == 401
    assert me(client, independent).status_code == 200


def test_simultaneous_refresh_serialized(client):
    tokens = login(client)
    barrier = Barrier(2)

    def renew(_):
        barrier.wait(timeout=5)
        return rotate(client, tokens)

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(renew, range(2)))
    assert sorted(r.status_code for r in results) == [200, 401]
    assert (
        rotate(
            client, next(r.json() for r in results if r.status_code == 200)
        ).status_code
        == 401
    )


def test_device_scope_logout_and_global_version(client):
    one, two, other = login(client), login(client), login(client, "bob")
    devices = client.get(ROOT + "sessions", headers=bearer(one)).json()
    assert len(devices) == 2 and sum(d["current"] for d in devices) == 1
    assert all("token_hash" not in d for d in devices)
    target = next(d["id"] for d in devices if not d["current"])
    assert (
        client.delete(ROOT + "sessions/" + target, headers=bearer(other)).status_code
        == 404
    )
    assert (
        client.delete(ROOT + "sessions/" + target, headers=bearer(one)).status_code
        == 200
    )
    assert me(client, two).status_code == 401
    assert rotate(client, two).status_code == 401
    assert client.post(ROOT + "logout", headers=bearer(one)).status_code == 200
    assert rotate(client, one).status_code == 401
    a, b = login(client), login(client)
    with client.websocket_connect(ws_url(client, bearer(b))) as socket:
        receive_type(socket, "presence:update")
        assert client.post(ROOT + "logout-all", headers=bearer(a)).status_code == 200
        with pytest.raises(WebSocketDisconnect) as exc:
            receive_type(socket, "never")
        assert exc.value.code == 4401
    for tokens in (a, b):
        assert (
            me(client, tokens).status_code == 401
            and rotate(client, tokens).status_code == 401
        )
    assert me(client, other).status_code == 200
    with SessionLocal() as db:
        assert db.get(User, a["user"]["id"]).token_version == 2


def test_pin_scope_lock_change_and_remove(client):
    h = auth(client, "alice")
    assert client.post(ROOT + "pin", headers=h, json={"pin": "0456"}).json()[
        "pin_enabled"
    ]
    with SessionLocal() as db:
        assert db.scalar(
            select(User.pin_hash).where(User.username == "alice")
        ).startswith("$2b$")
    challenge = login(client)
    assert challenge["requires_pin"] and "access_token" not in challenge
    token = challenge["pin_challenge_token"]
    assert me(client, {"access_token": token}).status_code == 401

    def check(pin):
        return client.post(
            ROOT + "verify-pin", json={"pin_challenge_token": token, "pin": pin}
        )

    assert check("1234").status_code == 400
    assert me(client, check("0456").json()).status_code == 200
    assert check("0456").status_code == 400
    assert client.post(ROOT + "pin", headers=h, json={"pin": "6699"}).status_code == 400
    assert (
        client.post(
            ROOT + "pin", headers=h, json={"pin": "6699", "current_pin": "0456"}
        ).status_code
        == 200
    )
    token = login(client)["pin_challenge_token"]
    for _ in range(5):
        check("1111")
    assert check("6699").status_code == 429
    assert (
        client.request(
            "DELETE", ROOT + "pin", headers=h, json={"current_pin": "6699"}
        ).status_code
        == 200
    )
    assert me(client, login(client)).status_code == 200


def test_ticket_single_use_and_expiry(client):
    h = auth(client, "alice")
    used = ws_url(client, h)
    with client.websocket_connect(used) as ws:
        receive_type(ws, "presence:update")
    expired = ws_url(client, h)
    with SessionLocal.begin() as db:
        db.execute(
            update(WebSocketTicket).values(expires_at=now() - timedelta(seconds=1))
        )
    for url in [used, expired, "/ws?ticket=unknown", "/ws", "/ws?token=invalid"]:
        with pytest.raises(WebSocketDisconnect) as exc, client.websocket_connect(url):
            pytest.fail("Invalid socket accepted")
        assert exc.value.code == 1008
    pending = ws_url(client, h)
    client.post(ROOT + "logout", headers=h)
    with pytest.raises(WebSocketDisconnect) as exc, client.websocket_connect(pending):
        pytest.fail("Revoked session connected")
    assert exc.value.code == 1008


def test_preflight_and_cookie_free_auth(client):
    headers = {
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "Authorization,Content-Type",
    }
    result = client.options(ROOT + "ws-ticket", headers=headers)
    assert result.status_code == 200
    assert result.headers["access-control-allow-origin"] == "http://localhost:3000"
    assert "access-control-allow-credentials" not in result.headers
    assert "authorization" in result.headers["access-control-allow-headers"].lower()
    assert (
        client.options(
            ROOT + "ws-ticket", headers={**headers, "Origin": "https://other.example"}
        ).status_code
        == 400
    )
    assert client.post(ROOT + "ws-ticket").status_code == 401


def test_live_devices_and_offline_transition(client):
    first = login(client)
    other = login(client)
    with (
        client.websocket_connect(ws_url(client, bearer(first))) as a,
        client.websocket_connect(ws_url(client, bearer(other))) as b,
    ):
        receive_type(a, "presence:update")
        assert client.post(ROOT + "logout", headers=bearer(first)).status_code == 200
        with pytest.raises(WebSocketDisconnect):
            receive_type(a, "never")
        assert me(client, other).json()["is_online"] is True
        assert client.post(ROOT + "logout", headers=bearer(other)).status_code == 200
        with pytest.raises(WebSocketDisconnect):
            receive_type(b, "never")
        with SessionLocal() as db:
            assert not db.get(User, first["user"]["id"]).is_online


def test_ticket_reuse_while_unexpired(client):
    h = auth(client, "bob")
    url = ws_url(client, h)
    with client.websocket_connect(url) as socket:
        receive_type(socket, "presence:update")
        with pytest.raises(WebSocketDisconnect) as exc, client.websocket_connect(url):
            pytest.fail("reused a valid ticket")
        assert exc.value.code == 1008


def test_simultaneous_code_redemption(client):
    request_code(client)
    barrier = Barrier(2)

    def redeem(_):
        barrier.wait(timeout=5)
        return verify(client).status_code

    with ThreadPoolExecutor(max_workers=2) as pool:
        assert sorted(pool.map(redeem, range(2))) == [200, 400]
