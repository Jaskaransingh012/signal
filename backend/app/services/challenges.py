import hmac
import secrets
from datetime import timedelta

import httpx
from fastapi import HTTPException
from sqlalchemy import delete, select, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.orm import Session

from app.core.config import DEMO_MODE, OTP_DELIVERY_TOKEN, OTP_DELIVERY_URL
from app.core.security import encode_secret, matches, proof, sign
from app.models import OTPChallenge, User, now, uid
from app.services.sessions import issue


def deliver(identifier: str, code: str):
    if not OTP_DELIVERY_URL.startswith("https://") or not OTP_DELIVERY_TOKEN:
        raise HTTPException(503, "OTP delivery is unavailable")
    try:
        response = httpx.post(
            OTP_DELIVERY_URL,
            headers={"Authorization": "Bearer " + OTP_DELIVERY_TOKEN},
            json={"identifier": identifier, "code": code},
            timeout=5,
            follow_redirects=False,
        )
        response.raise_for_status()
    except httpx.HTTPError as exc:
        raise HTTPException(503, "OTP delivery is unavailable") from exc


def challenge(db: Session, identifier: str, value: str):
    key = uid()
    data = {
        "id": key,
        "identifier": identifier,
        "otp_hash": proof(f"challenge:{DEMO_MODE}:{key}", value),
        "created_at": now(),
        "expires_at": now() + timedelta(minutes=5),
        "attempts": 0,
        "consumed": False,
    }
    insert = sqlite_insert if db.get_bind().dialect.name == "sqlite" else pg_insert
    db.execute(delete(OTPChallenge).where(OTPChallenge.expires_at <= now()))
    db.execute(
        insert(OTPChallenge)
        .values(**data)
        .on_conflict_do_update(index_elements=["identifier"], set_=data)
    )
    db.commit()
    return key


def request_code(db: Session, identifier: str):
    code = "123456" if DEMO_MODE else f"{secrets.randbelow(1_000_000):06d}"
    key = challenge(db, identifier, code)
    if not DEMO_MODE:
        try:
            deliver(identifier, code)
        except HTTPException:
            db.execute(delete(OTPChallenge).where(OTPChallenge.id == key))
            db.commit()
            raise
    return {"expires_in": 300, **({"mock_otp": code} if DEMO_MODE else {})}


def consume(
    db: Session,
    identifier: str,
    value: str,
    pin_hash: str | None = None,
    pin: str | None = None,
):
    # Acquire a write lock before inspecting counters. Keep consumption and login atomic.
    row = db.scalar(
        update(OTPChallenge)
        .where(
            OTPChallenge.identifier == identifier,
            OTPChallenge.expires_at > now(),
            OTPChallenge.consumed.is_(False),
        )
        .values(attempts=OTPChallenge.attempts)
        .returning(OTPChallenge)
    )
    if not row:
        raise HTTPException(400, "Expired or already used. Request a new code.")
    if row.attempts >= 5:
        raise HTTPException(
            429, "Challenge locked. Request a new code.", headers={"Retry-After": "30"}
        )
    valid = hmac.compare_digest(
        row.otp_hash, proof(f"challenge:{DEMO_MODE}:{row.id}", value)
    )
    if pin is not None:
        valid = valid and matches(pin_hash, pin)
    if not valid:
        row.attempts += 1
        db.commit()
        if row.attempts >= 5:
            raise HTTPException(
                429,
                "Challenge locked. Request a new code.",
                headers={"Retry-After": "30"},
            )
        raise HTTPException(
            400,
            f"Invalid {'PIN' if pin else 'code'}. {5 - row.attempts} attempts remaining.",
        )
    row.consumed = True
    db.flush()


def lookup(db, identifier):
    return db.scalar(
        select(User).where(
            User.phone_number == identifier
            if identifier.startswith("+")
            else User.username == identifier
        )
    )


def finish_login(db, user, request):
    if user.pin_hash:
        token = sign(user.id, "pin", user.token_version)
        challenge(db, "pin:" + user.id, token)
        return {"requires_pin": True, "pin_challenge_token": token}
    return issue(db, user, request)


def create_user(db, identifier, body, request):
    if not body.display_name:
        token = sign(identifier, "profile", 0)
        challenge(db, "profile:" + identifier, token)
        return {"requires_profile": True, "profile_token": token}
    phone = identifier.startswith("+")
    name = body.display_name
    user = User(
        username="user_" + secrets.token_hex(6) if phone else identifier,
        phone_number=identifier if phone else None,
        password_hash="!",
        auth_kind="demo" if DEMO_MODE else "otp",
        display_name=name,
        avatar_color=body.avatar_color,
        avatar_initials="".join(part[0] for part in name.split())[:2].upper()[:4],
        pin_hash=encode_secret(body.pin) if body.pin else None,
    )
    db.add(user)
    db.flush()
    return issue(db, user, request)
