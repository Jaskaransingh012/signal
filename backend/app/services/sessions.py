import secrets
from datetime import timedelta

from anyio import from_thread
from fastapi import Request
from sqlalchemy import delete, select, update
from sqlalchemy.orm import Session

from app.core.rate_limit import client_ip
from app.core.security import active_session, digest, needs_pin, sign, unauthorized
from app.models import RefreshSession, User, WebSocketTicket, now, uid
from app.services.chat import user_dict
from app.services.presence import presence
from app.services.ws_manager import manager


def private_user(user: User):
    return {
        **user_dict(user),
        "pin_enabled": user.pin_hash is not None,
        "has_pin": user.pin_hash is not None,
        "requires_pin_setup": needs_pin(user),
        "can_remove_pin": user.auth_kind not in {"demo", "otp"},
        "demo_phone_number": user.demo_phone_number,
    }


def lock_user(db: Session, user_id: str):
    # Serialize refresh, replay and logout for the account.
    db.execute(
        update(User).where(User.id == user_id).values(token_version=User.token_version)
    )
    return db.get(User, user_id, populate_existing=True)


def issue(
    db: Session,
    user: User,
    request: Request,
    previous: RefreshSession | None = None,
    *,
    is_new_user: bool = False,
):
    raw = secrets.token_urlsafe(48)
    family = previous.token_family_id if previous else uid()
    row = RefreshSession(
        id=uid(),
        demo=False,
        user_id=user.id,
        token_family_id=family,
        token_hash=digest(raw),
        user_agent=request.headers.get("user-agent", "Unknown")[:256],
        ip_address=client_ip(request)[:64],
        expires_at=now() + timedelta(days=7),
    )
    if previous:
        previous.revoked_at = previous.last_used_at = now()
        previous.replaced_by_id = row.id
    db.add(row)
    token = sign(user.id, "access", user.token_version, sid=family)
    db.commit()
    return {
        "access_token": token,
        "refresh_token": raw,
        "token_type": "bearer",
        "expires_in": 900,
        "user": private_user(user),
        "is_new_user": is_new_user,
        "has_pin": user.pin_hash is not None,
        "requires_pin_setup": needs_pin(user),
        "requires_pin_verification": False,
    }


def revoke(db: Session, user_id: str, family: str | None = None):
    stmt = update(RefreshSession).where(
        RefreshSession.user_id == user_id, RefreshSession.revoked_at.is_(None)
    )
    if family:
        stmt = stmt.where(RefreshSession.token_family_id == family)
    else:
        db.execute(
            update(User)
            .where(User.id == user_id)
            .values(token_version=User.token_version + 1)
        )
    db.execute(stmt.values(revoked_at=now()))
    db.commit()
    from_thread.run(disconnect, user_id, family)


async def disconnect(user_id: str, family: str | None):
    if family:
        await manager.revoke(family)
    else:
        await manager.revoke_user(user_id)
    if not manager.connections.get(user_id):
        await presence(user_id, False)


def rotate(db: Session, request: Request, raw: str):
    token_hash = digest(raw)
    user_id = db.scalar(
        select(RefreshSession.user_id).where(
            RefreshSession.token_hash == token_hash, RefreshSession.demo.is_(False)
        )
    )
    if not user_id:
        raise unauthorized()
    user = lock_user(db, user_id)
    row = db.scalar(
        select(RefreshSession).where(RefreshSession.token_hash == token_hash)
    )
    if not row or not user:
        raise unauthorized()
    if row.revoked_at:
        revoke(db, user_id, row.token_family_id)
        raise unauthorized()
    if row.expires_at <= now():
        raise unauthorized()
    return issue(db, user, request, row)


def issue_ticket(db: Session, user: User, family: str):
    raw = secrets.token_urlsafe(32)
    db.execute(delete(WebSocketTicket).where(WebSocketTicket.expires_at <= now()))
    db.add(
        WebSocketTicket(
            ticket_hash=digest(raw),
            user_id=user.id,
            token_family_id=family,
            expires_at=now() + timedelta(seconds=30),
        )
    )
    db.commit()
    return {"ticket": raw, "expires_in": 30}


def consume_ticket(db: Session, raw: str):
    ticket = db.execute(
        update(WebSocketTicket)
        .where(
            WebSocketTicket.ticket_hash == digest(raw),
            WebSocketTicket.expires_at > now(),
            WebSocketTicket.consumed.is_(False),
        )
        .values(consumed=True)
        .returning(WebSocketTicket.user_id, WebSocketTicket.token_family_id)
    ).first()
    if not ticket:
        return None
    db.commit()
    return active_session(db, ticket.token_family_id, ticket.user_id)
