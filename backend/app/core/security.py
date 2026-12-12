import hashlib
import hmac
import secrets
from datetime import timedelta
from threading import BoundedSemaphore

import jwt
from argon2 import PasswordHasher
from argon2.exceptions import VerifyMismatchError
from fastapi import Depends, HTTPException, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import DEMO_MODE, SECRET_KEY
from app.core.database import get_db
from app.models import RefreshSession, User, now, uid

hasher = PasswordHasher(parallelism=2)
dummy_hash = hasher.hash(secrets.token_urlsafe())
slots = BoundedSemaphore(4)
bearer = HTTPBearer(auto_error=False)


def encode_secret(value: str) -> str:
    with slots:
        return hasher.hash(value)


def matches(encoded: str | None, value: str) -> bool:
    with slots:
        try:
            return hasher.verify(encoded or dummy_hash, value) and bool(encoded)
        except VerifyMismatchError:
            return False


def digest(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


def proof(purpose: str, value: str) -> str:
    return hmac.new(
        SECRET_KEY.encode(), f"{purpose}:{value}".encode(), hashlib.sha256
    ).hexdigest()


def unauthorized():
    return HTTPException(
        401, "Invalid or expired session", headers={"WWW-Authenticate": "Bearer"}
    )


def sign(subject: str, kind: str, version: int, **claims):
    issued = now()
    ttl = timedelta(minutes=15 if kind == "access" else 5)
    return jwt.encode(
        {
            "sub": subject,
            "type": kind,
            "tv": version,
            "iat": issued,
            "exp": issued + ttl,
            "jti": uid(),
            "demo": DEMO_MODE,
            **claims,
        },
        SECRET_KEY,
        algorithm="HS256",
    )


def decode(token: str, kind: str):
    if len(token) > 2048 or not token.isascii():
        raise unauthorized()
    try:
        data = jwt.decode(
            token,
            SECRET_KEY,
            algorithms=["HS256"],
            options={"require": ["sub", "exp", "iat", "jti", "type", "tv", "demo"]},
        )
    except (jwt.PyJWTError, TypeError, ValueError, OverflowError) as exc:
        raise unauthorized() from exc
    if (
        data["type"] != kind
        or type(data["exp"]) is not int
        or type(data["iat"]) is not int
        or data["demo"] is not DEMO_MODE
        or type(data["tv"]) is not int
        or not all(isinstance(data[k], str) and data[k] for k in ("jti", "sub"))
    ):
        raise unauthorized()
    return data


def active_session(db: Session, family: str, user_id: str):
    return db.scalar(
        select(RefreshSession).where(
            RefreshSession.demo == DEMO_MODE,
            RefreshSession.token_family_id == family,
            RefreshSession.user_id == user_id,
            RefreshSession.revoked_at.is_(None),
            RefreshSession.expires_at > now(),
        )
    )


def get_current_user(
    request: Request,
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer),
    db: Session = Depends(get_db),
) -> User:
    if not credentials:
        raise unauthorized()
    claims = decode(credentials.credentials, "access")
    user = db.get(User, claims["sub"])
    family = claims.get("sid")
    if (
        not user
        or claims["tv"] != user.token_version
        or not isinstance(family, str)
        or not active_session(db, family, user.id)
    ):
        raise unauthorized()
    request.state.family = family
    return user
