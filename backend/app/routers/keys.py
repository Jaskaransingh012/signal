from fastapi import APIRouter, Depends, HTTPException, Request
from sqlalchemy import delete, func, or_, select, update
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.rate_limit import get_limiter
from app.core.security import get_current_user
from app.models import (
    Contact,
    ConversationMember,
    OneTimePreKey,
    User,
    UserKeyBundle,
    now,
)
from app.schemas.encryption import BundleBatch, BundleUpload
from app.services.ws_manager import manager

router = APIRouter(prefix="/api/keys", tags=["keys"])


def remaining(db, user_id):
    return db.scalar(
        select(func.count())
        .select_from(OneTimePreKey)
        .where(OneTimePreKey.user_id == user_id, OneTimePreKey.consumed.is_(False))
    )


def peers(db, user_id):
    contact_ids = db.execute(
        select(Contact.owner_id, Contact.contact_user_id).where(
            or_(Contact.owner_id == user_id, Contact.contact_user_id == user_id)
        )
    )
    ids = {peer for pair in contact_ids for peer in pair}
    chats = select(ConversationMember.conversation_id).where(
        ConversationMember.user_id == user_id
    )
    ids.update(
        db.scalars(
            select(ConversationMember.user_id).where(
                ConversationMember.conversation_id.in_(chats)
            )
        )
    )
    return ids | {user_id}


@router.put("/bundle")
async def put_bundle(
    body: BundleUpload,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    db.execute(update(User).where(User.id == user.id).values(id=User.id))
    bundle = db.get(UserKeyBundle, user.id)
    fields = body.model_dump(exclude={"one_time_pre_keys"})
    changed = bundle is None or any(
        getattr(bundle, key) != value for key, value in fields.items()
    )
    if bundle is None:
        bundle = UserKeyBundle(user_id=user.id, **fields)
        db.add(bundle)
    elif changed:
        db.execute(delete(OneTimePreKey).where(OneTimePreKey.user_id == user.id))
        for key, value in fields.items():
            setattr(bundle, key, value)
        bundle.updated_at = now()
    known = set(
        db.scalars(
            select(OneTimePreKey.key_id).where(
                OneTimePreKey.user_id == user.id,
                OneTimePreKey.key_id.in_(
                    [key.key_id for key in body.one_time_pre_keys]
                ),
            )
        )
    )
    fresh = [key for key in body.one_time_pre_keys if key.key_id not in known]
    if remaining(db, user.id) + len(fresh) > 60:
        raise HTTPException(400, "Too many unused pre-keys")
    db.add_all(OneTimePreKey(user_id=user.id, **key.model_dump()) for key in fresh)
    db.flush()
    count = remaining(db, user.id)
    audience = list(peers(db, user.id)) if changed else []
    db.commit()
    if changed:
        await manager.broadcast(
            audience,
            {
                "type": "keys:updated",
                "user_id": user.id,
                "identity_public_key": body.identity_public_key,
                "signing_public_key": body.signing_public_key,
            },
        )
    return {"count": count}


def public_bundle(db, target_id, claim):
    bundle = db.get(UserKeyBundle, target_id)
    if bundle is None:
        return None
    result = {
        key: getattr(bundle, key)
        for key in (
            "user_id",
            "identity_public_key",
            "signing_public_key",
            "signed_pre_key",
            "signed_pre_key_signature",
            "updated_at",
        )
    }
    prekey = None
    if claim:
        unused = (
            select(OneTimePreKey.id)
            .where(
                OneTimePreKey.user_id == target_id, OneTimePreKey.consumed.is_(False)
            )
            .order_by(OneTimePreKey.created_at, OneTimePreKey.id)
            .limit(1)
            .scalar_subquery()
        )
        # The recipient row is locked by callers before selecting the current bundle.
        row = db.execute(
            update(OneTimePreKey)
            .where(OneTimePreKey.id == unused, OneTimePreKey.consumed.is_(False))
            .values(consumed=True)
            .returning(OneTimePreKey.key_id, OneTimePreKey.public_key)
        ).one_or_none()
        if row:
            prekey = dict(row._mapping)
    return {**result, "one_time_pre_key": prekey}


def lock_recipient(db, target_id):
    db.execute(update(User).where(User.id == target_id).values(id=User.id))


@router.get("/prekey-count")
def prekey_count(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return {"count": remaining(db, user.id)}


@router.get("/bundle/{target_id}")
def get_bundle(
    target_id: str,
    request: Request,
    claim: bool = True,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    get_limiter().check(request, "key_bundle", 120, user.id)
    if target_id not in peers(db, user.id):
        raise HTTPException(404, "Key bundle unavailable")
    if claim and target_id != user.id:
        lock_recipient(db, target_id)
    result = public_bundle(db, target_id, claim and target_id != user.id)
    if result is None:
        raise HTTPException(404, "Key bundle unavailable")
    db.commit()
    return result


@router.post("/bundles/batch")
def batch(
    body: BundleBatch,
    request: Request,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    get_limiter().check(request, "key_bundle", 120, user.id)
    allowed = peers(db, user.id)
    ids = sorted(set(body.user_ids))
    if not set(ids) <= allowed:
        raise HTTPException(404, "Key bundle unavailable")
    if body.claim:
        for target_id in ids:
            if target_id != user.id:
                lock_recipient(db, target_id)
    result = {
        target_id: public_bundle(db, target_id, body.claim and target_id != user.id)
        for target_id in ids
    }
    db.commit()
    return result
