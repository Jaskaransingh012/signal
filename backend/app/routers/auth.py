from datetime import timedelta
from secrets import token_hex

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec, utils
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from sqlalchemy import delete, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.database import get_db
from app.core.rate_limit import SlidingWindow, get_limiter
from app.core.security import (
    decode,
    digest,
    encode_pin,
    encode_secret,
    get_current_user,
    matches,
    proof,
    sign,
    unauthorized,
)
from app.models import OTPChallenge, RefreshSession, User, UserKeyBundle, now
from app.schemas import (
    Credentials,
    DemoDeviceProof,
    DemoOTP,
    DemoPhone,
    DemoPINProof,
    OTPRequest,
    OTPVerify,
    PinChange,
    PinRemove,
    PINVerify,
    ProfileComplete,
    ProfileUpdate,
    RefreshRequest,
    Registration,
)
from app.schemas.encryption import canonical_base64
from app.services import challenges, sessions
from app.services.otp_delivery import OTPDeliveryService, get_otp_delivery

router = APIRouter(prefix="/api/auth", tags=["auth"])


def local_demo_login(request: Request) -> bool:
    return (
        settings.app_env == "development"
        and request.client is not None
        and request.client.host in {"127.0.0.1", "::1"}
        and request.url.hostname in {"localhost", "127.0.0.1", "::1"}
        and not any(
            name in request.headers
            for name in ("forwarded", "x-forwarded-for", "x-forwarded-host")
        )
    )


def demo_account(db: Session, phone: str):
    return db.scalar(
        select(User).where(User.auth_kind == "demo", User.demo_phone_number == phone)
    )


@router.post("/demo-otp/request")
def request_demo_otp(
    body: DemoPhone,
    request: Request,
    db: Session = Depends(get_db),
    limits: SlidingWindow = Depends(get_limiter),
):
    if settings.otp_provider != "demo":
        raise HTTPException(404, "Demo sign-in is unavailable")
    limits.check(request, "request-demo-otp", 10)
    existing = demo_account(db, body.phone_number)
    if db.scalar(select(User.id).where(User.phone_number == body.phone_number)):
        raise HTTPException(
            409,
            {
                "code": "PHONE_ALREADY_EXISTS",
                "message": "This phone number already has an account.",
            },
        )
    if (
        existing
        and not local_demo_login(request)
        and not existing.pin_hash
        and not db.get(UserKeyBundle, existing.id)
    ):
        raise HTTPException(
            409,
            "This account has no sign-in PIN or registered browser key. Set a PIN from an existing signed-in session.",
        )
    challenges.challenge(db, "demo:" + body.phone_number, "123456")
    return {
        "requires_profile": existing is None,
        **({"pin_available": True} if existing and existing.pin_hash else {}),
    }


@router.post("/demo-otp", status_code=201)
def demo_otp(
    body: DemoOTP,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
    limits: SlidingWindow = Depends(get_limiter),
):
    if settings.otp_provider != "demo":
        raise HTTPException(404, "Demo sign-in is unavailable")
    limits.check(request, "demo-otp", 12)
    challenges.consume(db, "demo:" + body.phone_number, body.code)
    returning = demo_account(db, body.phone_number)
    if returning:
        response.status_code = 200
        returning = sessions.lock_user(db, returning.id)
        if returning is None:
            raise unauthorized()
        bundle = db.get(UserKeyBundle, returning.id)
        if body.use_pin or (
            bundle is None and returning.pin_hash and not local_demo_login(request)
        ):
            if not returning.pin_hash:
                raise HTTPException(
                    409, "Set a six-digit PIN from an existing signed-in device first."
                )
            token = sign(
                returning.id,
                "demo-pin",
                returning.token_version,
                credential=proof(
                    "demo-pin-credential:" + returning.id, returning.pin_hash
                ),
            )
            challenges.challenge(
                db, "demo-pin:" + returning.id, token, attempt_window=timedelta(hours=1)
            )
            return {
                "requires_demo_pin": True,
                "demo_pin_challenge": token,
                "is_new_user": False,
                "has_pin": True,
                "requires_pin_setup": False,
                "requires_pin_verification": True,
            }
        if local_demo_login(request):
            return challenges.finish_login(db, returning, request)
        if bundle is None:
            raise HTTPException(
                409,
                "Set a PIN or register a browser key from an existing signed-in session.",
            )
        token = sign(
            returning.id,
            "demo-device",
            returning.token_version,
            device_key=digest(bundle.signing_public_key),
        )
        challenges.challenge(db, "demo-device:" + returning.id, token)
        return {
            "requires_device_proof": True,
            "device_challenge": token,
            "user_id": returning.id,
            "is_new_user": False,
            "has_pin": returning.pin_hash is not None,
            "requires_pin_setup": returning.pin_hash is None,
            "requires_pin_verification": returning.pin_hash is not None,
        }
    existing = (
        select(User.id)
        .where(
            or_(
                User.demo_phone_number == body.phone_number,
                User.phone_number == body.phone_number,
            )
        )
        .limit(1)
    )
    duplicate = HTTPException(409, "This phone number already has an account.")
    if db.scalar(existing):
        raise duplicate
    if not body.display_name:
        token = sign(body.phone_number, "demo-profile", 0)
        challenges.challenge(db, "demo-profile:" + body.phone_number, token)
        return {
            "requires_profile": True,
            "profile_token": token,
            "is_new_user": True,
            "has_pin": False,
            "requires_pin_setup": True,
            "requires_pin_verification": False,
        }
    return create_demo_profile(
        db, body.phone_number, body.display_name, body.username, request
    )


def create_demo_profile(db, phone, name, username, request):
    if db.scalar(
        select(User.id).where(
            or_(User.demo_phone_number == phone, User.phone_number == phone)
        )
    ):
        raise HTTPException(409, "This phone number already has an account.")
    user = User(
        username=username or "demo_" + token_hex(12),
        auth_kind="demo",
        demo_phone_number=phone,
        password_hash="!",
        display_name=name,
        avatar_initials="".join(part[0] for part in name.split())[:2].upper()[:4],
    )
    db.add(user)
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        raise HTTPException(
            409, "The phone number or username is already in use."
        ) from None
    return sessions.issue(db, user, request, is_new_user=True)


@router.post("/demo-device")
def demo_device(
    body: DemoDeviceProof,
    request: Request,
    db: Session = Depends(get_db),
    limits: SlidingWindow = Depends(get_limiter),
):
    if settings.otp_provider != "demo":
        raise HTTPException(404, "Demo sign-in is unavailable")
    limits.check(request, "demo-device", 15)
    claims = decode(body.challenge, "demo-device")
    user = sessions.lock_user(db, claims["sub"])
    bundle = db.get(UserKeyBundle, claims["sub"])
    if (
        user is None
        or user.auth_kind != "demo"
        or user.token_version != claims["tv"]
        or bundle is None
        or digest(bundle.signing_public_key) != claims.get("device_key")
    ):
        raise unauthorized()
    try:
        key = ec.EllipticCurvePublicKey.from_encoded_point(
            ec.SECP256R1(), canonical_base64(bundle.signing_public_key)
        )
        signature = canonical_base64(body.signature)
        der = utils.encode_dss_signature(
            int.from_bytes(signature[:32], "big"), int.from_bytes(signature[32:], "big")
        )
        key.verify(
            der,
            ("signal-clone-demo-device-v1\0" + body.challenge).encode("ascii"),
            ec.ECDSA(hashes.SHA256()),
        )
    except (ValueError, InvalidSignature):
        raise HTTPException(
            401, "Sign in from the browser that holds this account's key."
        ) from None
    challenges.consume(db, "demo-device:" + user.id, body.challenge)
    return challenges.finish_login(db, user, request)


def private_demo_pin(value: str) -> bool:
    return (
        len(value) == 6
        and len(set(value)) > 1
        and value
        not in {
            "123456",
            "654321",
            "012345",
            "987654",
            "123123",
            "121212",
            "112233",
        }
    )


@router.post("/demo-pin")
def demo_pin(
    body: DemoPINProof,
    request: Request,
    db: Session = Depends(get_db),
    limits: SlidingWindow = Depends(get_limiter),
):
    if settings.otp_provider != "demo":
        raise HTTPException(404, "Demo sign-in is unavailable")
    limits.check(request, "demo-pin", 20)
    claims = decode(body.challenge, "demo-pin")
    user = sessions.lock_user(db, claims["sub"])
    if (
        user is None
        or user.auth_kind != "demo"
        or user.token_version != claims["tv"]
        or not user.pin_hash
        or proof("demo-pin-credential:" + user.id, user.pin_hash)
        != claims.get("credential")
    ):
        raise unauthorized()

    identifier = "demo-pin:" + user.id
    challenges.consume(
        db,
        identifier,
        body.challenge,
        user.pin_hash if private_demo_pin(body.pin) else None,
        body.pin,
        lock_until_expiry=True,
    )
    db.execute(delete(OTPChallenge).where(OTPChallenge.identifier == identifier))
    return sessions.issue(db, user, request)


@router.post("/request-otp")
def request_otp(
    body: OTPRequest,
    request: Request,
    db: Session = Depends(get_db),
    limits: SlidingWindow = Depends(get_limiter),
    provider: OTPDeliveryService = Depends(get_otp_delivery),
):
    limits.check(request, "request-otp", 5, body.identifier)
    limits.check(request, "request-otp-ip", 20)
    if body.mode:
        existing = challenges.lookup(db, body.identifier)
        if body.mode == "login" and not existing:
            raise HTTPException(
                404,
                {
                    "code": "ACCOUNT_NOT_FOUND",
                    "message": "No account found. Please register first.",
                },
            )
        if body.mode == "register" and existing:
            raise HTTPException(
                409,
                {
                    "code": "PHONE_ALREADY_EXISTS",
                    "message": "This number or email is already registered. Please sign in instead.",
                },
            )
        if (
            body.mode == "register"
            and body.username
            and challenges.lookup(db, body.username)
        ):
            raise HTTPException(
                409,
                {
                    "code": "USERNAME_ALREADY_EXISTS",
                    "message": "This username is already taken.",
                },
            )
    return challenges.request_code(db, body.identifier, provider)


@router.post("/verify-otp")
def verify_otp(
    body: OTPVerify,
    request: Request,
    db: Session = Depends(get_db),
    limits: SlidingWindow = Depends(get_limiter),
):
    identifier = body.identifier
    limits.check(request, "verify-otp", 10, identifier)
    challenges.consume(db, identifier, body.code)
    user = challenges.lookup(db, identifier)
    if user:
        if user.auth_kind not in {"seed", "otp"}:
            db.commit()
            raise HTTPException(
                400, "Use the original sign-in method for this account."
            )
        return challenges.finish_login(db, user, request)
    return challenges.create_user(db, identifier, body, request)


@router.post("/complete-profile")
def complete(body: ProfileComplete, request: Request, db: Session = Depends(get_db)):
    if settings.otp_provider == "demo":
        try:
            demo = decode(body.profile_token, "demo-profile")
        except HTTPException:
            demo = None
        if demo:
            phone = demo["sub"]
            challenges.consume(db, "demo-profile:" + phone, body.profile_token)
            return create_demo_profile(
                db, phone, body.display_name, body.username, request
            )
    identifier = decode(body.profile_token, "profile")["sub"]
    challenges.consume(db, "profile:" + identifier, body.profile_token)
    if challenges.lookup(db, identifier):
        raise HTTPException(409, "Account already exists")
    return challenges.create_user(db, identifier, body, request)


@router.post("/verify-pin")
def verify_pin(
    body: PINVerify,
    request: Request,
    db: Session = Depends(get_db),
    limits: SlidingWindow = Depends(get_limiter),
):
    claims = decode(body.pin_challenge_token, "pin")
    limits.check(request, "verify-pin", 10, claims["sub"])
    user = db.get(User, claims["sub"])
    if not user or not user.pin_hash or user.token_version != claims["tv"]:
        raise unauthorized()
    challenges.consume(
        db, "pin:" + user.id, body.pin_challenge_token, user.pin_hash, body.pin
    )
    return sessions.issue(db, user, request)


@router.post("/register", status_code=201)
def register(body: Registration, request: Request, db: Session = Depends(get_db)):
    name = body.display_name.strip()
    password = body.password.get_secret_value()
    if len(password.strip()) < 15:
        raise HTTPException(400, "Use at least 15 non-padding characters")
    user = User(
        username=body.username,
        password_hash=encode_secret(password),
        display_name=name,
        avatar_initials="".join(p[0] for p in name.split())[:2].upper()[:4],
    )
    db.add(user)
    db.flush()
    return sessions.issue(db, user, request)


@router.post("/login")
def login(body: Credentials, request: Request, db: Session = Depends(get_db)):
    user = challenges.lookup(db, body.username)
    if not matches(
        user.password_hash if user and user.auth_kind == "password" else None,
        body.password.get_secret_value(),
    ):
        raise HTTPException(401, "Invalid username or password")
    return challenges.finish_login(db, user, request)


@router.get("/me")
def me(user: User = Depends(get_current_user)):
    return sessions.private_user(user)


@router.patch("/me")
def update_me(
    body: ProfileUpdate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    for key, value in body.model_dump(exclude_none=True).items():
        setattr(user, key, value.strip())
    if body.display_name:
        user.avatar_initials = "".join(p[0] for p in user.display_name.split())[
            :2
        ].upper()[:4]
    db.commit()
    return sessions.private_user(user)


def change_pin(db, user, request, limits, current_pin, new_pin):
    limits.check(request, "manage-pin", 10, user.id)
    user = sessions.lock_user(db, user.id)
    if user.pin_hash and (not current_pin or not matches(user.pin_hash, current_pin)):
        raise HTTPException(400, "Incorrect current PIN")
    if user.auth_kind == "demo" and new_pin and not private_demo_pin(new_pin):
        raise HTTPException(
            400,
            "Choose a private six-digit PIN different from the demo code or common sequences.",
        )
    if not new_pin and user.auth_kind in {"demo", "otp"}:
        raise HTTPException(400, "Replace your Signal PIN instead of removing it.")
    user.pin_hash = encode_pin(new_pin) if new_pin else None
    db.commit()
    return sessions.private_user(user)


@router.post("/pin")
def set_pin(
    body: PinChange,
    request: Request,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    limits: SlidingWindow = Depends(get_limiter),
):
    updated = change_pin(db, user, request, limits, body.current_pin, body.pin)
    return {**updated, "user": updated}


@router.delete("/pin")
def remove_pin(
    body: PinRemove,
    request: Request,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    limits: SlidingWindow = Depends(get_limiter),
):
    return change_pin(db, user, request, limits, body.current_pin, None)


@router.post("/refresh")
def refresh(
    body: RefreshRequest,
    request: Request,
    db: Session = Depends(get_db),
    limits: SlidingWindow = Depends(get_limiter),
):
    limits.check(request, "refresh", 20)
    return sessions.rotate(db, request, body.refresh_token)


@router.post("/ws-ticket")
def ticket(
    request: Request,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return sessions.issue_ticket(db, user, request.state.family)


@router.get("/sessions")
def devices(
    request: Request,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    rows = db.scalars(
        select(RefreshSession)
        .where(
            RefreshSession.user_id == user.id,
            RefreshSession.demo.is_(False),
            RefreshSession.revoked_at.is_(None),
            RefreshSession.expires_at > now(),
        )
        .order_by(RefreshSession.last_used_at.desc())
    )
    return [
        {
            "id": r.id,
            "user_agent": r.user_agent,
            "ip_address": r.ip_address,
            "created_at": r.created_at,
            "last_used_at": r.last_used_at,
            "expires_at": r.expires_at,
            "current": r.token_family_id == request.state.family,
        }
        for r in rows
    ]


@router.delete("/sessions/{session_id}")
def revoke_device(
    session_id: str,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    sessions.lock_user(db, user.id)
    row = db.get(RefreshSession, session_id)
    if not row or row.user_id != user.id or row.demo:
        raise HTTPException(404, "Session not found")
    sessions.revoke(db, user.id, row.token_family_id)
    return {"message": "Device revoked"}


@router.post("/logout")
def logout(
    request: Request,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    sessions.lock_user(db, user.id)
    sessions.revoke(db, user.id, request.state.family)
    return {"message": "Logged out"}


@router.post("/logout-all")
def logout_all(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    sessions.lock_user(db, user.id)
    sessions.revoke(db, user.id)
    return {"message": "All devices signed out"}
