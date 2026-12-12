from fastapi import APIRouter, Depends, HTTPException, Request
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import DEMO_MODE
from app.core.database import get_db
from app.core.rate_limit import SlidingWindow, get_limiter
from app.core.security import (
    decode,
    encode_secret,
    get_current_user,
    matches,
    unauthorized,
)
from app.models import RefreshSession, User, now
from app.schemas import (
    Credentials,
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
from app.services import challenges, sessions

router = APIRouter(prefix="/api/auth", tags=["auth"])


@router.get("/demo-users")
def demos(db: Session = Depends(get_db)):
    if not DEMO_MODE:
        return []
    return [
        {
            "username": u.username,
            "display_name": u.display_name,
            "avatar_color": u.avatar_color,
            "avatar_initials": u.avatar_initials,
        }
        for u in db.scalars(
            select(User).where(User.auth_kind == "seed").order_by(User.display_name)
        )
    ]


@router.post("/request-otp")
def request_otp(
    body: OTPRequest,
    request: Request,
    db: Session = Depends(get_db),
    limits: SlidingWindow = Depends(get_limiter),
):
    limits.check(request, "request-otp", 5, body.identifier)
    return challenges.request_code(db, body.identifier)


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
        if user.auth_kind not in ({"seed", "demo"} if DEMO_MODE else {"otp"}) or (
            not DEMO_MODE and user.phone_number and user.phone_number != identifier
        ):
            db.commit()
            raise HTTPException(
                400, "Use the original sign-in method for this account."
            )
        return challenges.finish_login(db, user, request)
    return challenges.create_user(db, identifier, body, request)


@router.post("/complete-profile")
def complete(body: ProfileComplete, request: Request, db: Session = Depends(get_db)):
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
    user.pin_hash = encode_secret(new_pin) if new_pin else None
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
    return change_pin(db, user, request, limits, body.current_pin, body.pin)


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
            RefreshSession.demo == DEMO_MODE,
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
    if not row or row.user_id != user.id or row.demo != DEMO_MODE:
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
