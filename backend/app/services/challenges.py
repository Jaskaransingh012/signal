import hmac
import secrets
from datetime import timedelta
from math import ceil

from fastapi import HTTPException
from sqlalchemy import delete, or_, select, update
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.orm import Session

from app.core.security import encode_pin, matches, proof, sign
from app.models import OTPChallenge, User, now, uid
from app.services.otp_delivery import OTPDeliveryService, send_code
from app.services.sessions import issue


def challenge(
    db: Session, identifier: str, value: str, *, attempt_window: timedelta | None = None
):
    key = uid()
    data = {
        "id": key,
        "identifier": identifier,
        "otp_hash": proof(f"challenge:{key}", value),
        "created_at": now(),
        "expires_at": now() + (attempt_window or timedelta(minutes=5)),
        "attempts": 0,
        "consumed": False,
    }
    db.execute(delete(OTPChallenge).where(OTPChallenge.expires_at <= now()))
    renewed = (
        {
            **data,
            "attempts": OTPChallenge.attempts,
            "expires_at": OTPChallenge.expires_at,
        }
        if attempt_window
        else data
    )
    db.execute(
        sqlite_insert(OTPChallenge)
        .values(**data)
        .on_conflict_do_update(index_elements=["identifier"], set_=renewed)
    )
    db.commit()
    return key


def request_code(db: Session, identifier: str, provider: OTPDeliveryService):
    if not provider.accepts(identifier):
        raise HTTPException(
            400, "This service does not deliver codes to that type of address"
        )
    code = f"{secrets.randbelow(1_000_000):06d}"
    key = challenge(db, identifier, code)
    try:
        send_code(provider, identifier, code)
    except HTTPException:
        db.execute(delete(OTPChallenge).where(OTPChallenge.id == key))
        db.commit()
        raise
    return {"message": "Verification code sent", "expires_in_seconds": 300}


def consume(
    db: Session,
    identifier: str,
    value: str,
    pin_hash: str | None = None,
    pin: str | None = None,
    *,
    lock_until_expiry: bool = False,
):
    # Acquire a write lock before inspecting counters. Keep consumption and login atomic.
    row = db.scalar(
        update(OTPChallenge)
        .where(
            OTPChallenge.identifier == identifier,
            OTPChallenge.expires_at > now(),
            or_(OTPChallenge.consumed.is_(False), OTPChallenge.attempts >= 5),
        )
        .values(attempts=OTPChallenge.attempts)
        .returning(OTPChallenge)
    )
    if not row:
        db.execute(
            update(OTPChallenge)
            .where(
                OTPChallenge.identifier == identifier, OTPChallenge.expires_at <= now()
            )
            .values(consumed=True)
        )
        db.commit()
        raise HTTPException(
            400,
            {
                "code": "OTP_EXPIRED",
                "message": "Expired or already used. Request a new code.",
            },
        )
    retry_after = (
        str(max(1, ceil((row.expires_at - now()).total_seconds())))
        if lock_until_expiry
        else "30"
    )
    lock_message = (
        "Too many incorrect PIN attempts. Try again later."
        if lock_until_expiry
        else "Challenge locked. Request a new code."
    )
    if row.attempts >= 5:
        raise HTTPException(
            429,
            {
                "code": "OTP_MAX_ATTEMPTS",
                "message": lock_message,
                "remaining_attempts": 0,
            },
            headers={"Retry-After": retry_after},
        )
    valid = hmac.compare_digest(row.otp_hash, proof(f"challenge:{row.id}", value))
    if pin is not None:
        valid = valid and matches(pin_hash, pin)
    if not valid:
        row.attempts += 1
        row.consumed = row.attempts >= 5
        db.commit()
        if row.attempts >= 5:
            raise HTTPException(
                429,
                {
                    "code": "OTP_MAX_ATTEMPTS",
                    "message": lock_message,
                    "remaining_attempts": 0,
                },
                headers={"Retry-After": retry_after},
            )
        raise HTTPException(
            400,
            {
                "code": "INVALID_PIN" if pin else "INVALID_OTP",
                "message": f"Incorrect {'PIN' if pin else 'code'}. Please try again.",
                "remaining_attempts": 5 - row.attempts,
            },
        )
    row.consumed = True
    db.flush()


def lookup(db, identifier):
    return db.scalar(
        select(User).where(
            User.phone_number == identifier
            if identifier.startswith("+")
            else User.verified_email == identifier
            if "@" in identifier
            else User.username == identifier
        )
    )


def finish_login(db, user, request):
    if user.pin_hash:
        token = sign(user.id, "pin", user.token_version)
        challenge(db, "pin:" + user.id, token)
        return {
            "requires_pin": True,
            "pin_challenge_token": token,
            "is_new_user": False,
            "has_pin": True,
            "requires_pin_setup": False,
            "requires_pin_verification": True,
        }
    return issue(db, user, request)


def create_user(db, identifier, body, request):
    if not body.display_name:
        token = sign(identifier, "profile", 0)
        challenge(db, "profile:" + identifier, token)
        return {
            "requires_profile": True,
            "profile_token": token,
            "is_new_user": True,
            "has_pin": False,
            "requires_pin_setup": True,
            "requires_pin_verification": False,
        }
    phone = identifier.startswith("+")
    name = body.display_name
    user = User(
        username=getattr(body, "username", None) or "user_" + secrets.token_hex(6),
        phone_number=identifier if phone else None,
        verified_email=None if phone else identifier,
        password_hash="!",
        auth_kind="otp",
        display_name=name,
        avatar_color=body.avatar_color,
        avatar_initials="".join(part[0] for part in name.split())[:2].upper()[:4],
        pin_hash=encode_pin(body.pin) if body.pin else None,
    )
    db.add(user)
    db.flush()
    return issue(db, user, request, is_new_user=True)
