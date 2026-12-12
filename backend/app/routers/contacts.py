from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.security import get_current_user
from app.models import Contact, User
from app.schemas import ContactCreate
from app.services.chat import user_dict
from app.services.user_lookup import (
    USER_NOT_FOUND,
    find_user_by_identifier,
    matches_phone,
    normalize_username,
    search_users,
)

router = APIRouter(prefix="/api", tags=["contacts"])
DUPLICATE = "This user is already in your contacts."


@router.get("/users/search")
def search(
    q: Annotated[str, Query(max_length=120)] = "",
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    users = search_users(db, q, {user.id})
    saved = set(
        db.scalars(
            select(Contact.contact_user_id).where(
                Contact.owner_id == user.id,
                Contact.contact_user_id.in_([other.id for other in users]),
            )
        )
    )
    return [
        {
            **user_dict(other),
            "is_online": False,
            "last_seen": None,
            "bio": "",
            "is_contact": other.id in saved,
            "demo_phone_number": other.demo_phone_number,
            "phone_number": other.phone_number
            if (other.id in saved or matches_phone(other.phone_number, q))
            else None,
        }
        for other in users
    ]


@router.get("/contacts")
def contacts(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    rows = db.execute(
        select(Contact, User)
        .join(User, Contact.contact_user_id == User.id)
        .where(Contact.owner_id == user.id)
        .order_by(User.display_name, User.id)
    ).all()
    return [
        {
            **user_dict(other),
            "phone_number": other.phone_number,
            "demo_phone_number": other.demo_phone_number,
            "nickname": contact.nickname,
        }
        for contact, other in rows
    ]


@router.post("/contacts", status_code=201)
def add_contact(
    body: ContactCreate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    identifier = body.identifier or body.phone_number
    if identifier is None and body.username:
        identifier = "@" + normalize_username(body.username)
    if not body.user_id and not identifier:
        raise HTTPException(422, "Enter a phone number or username.")
    other = (
        db.get(User, body.user_id)
        if body.user_id
        else find_user_by_identifier(db, identifier)
    )
    if not other:
        raise HTTPException(404, USER_NOT_FOUND)
    if other.id == user.id:
        raise HTTPException(400, "You cannot add yourself as a contact.")
    existing = select(Contact.id).where(
        Contact.owner_id == user.id, Contact.contact_user_id == other.id
    )
    if db.scalar(existing):
        raise HTTPException(409, DUPLICATE)
    nickname = (body.nickname or "").strip() or None
    db.add(Contact(owner_id=user.id, contact_user_id=other.id, nickname=nickname))
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        if db.scalar(existing):
            raise HTTPException(409, DUPLICATE) from None
        raise
    return {
        **user_dict(other),
        "phone_number": other.phone_number,
        "demo_phone_number": other.demo_phone_number,
        "nickname": nickname,
    }
