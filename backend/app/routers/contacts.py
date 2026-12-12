from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.security import get_current_user
from app.models import Contact, User
from app.schemas import ContactCreate
from app.services.chat import user_dict

router = APIRouter(prefix="/api", tags=["contacts"])


@router.get("/users/search")
def search(
    q: str = "", user: User = Depends(get_current_user), db: Session = Depends(get_db)
):
    if not q.strip():
        return []
    term = q.strip().lower()
    return [
        {**user_dict(u), "is_online": False, "last_seen": None, "bio": ""}
        for u in db.scalars(
            select(User)
            .where(
                User.id != user.id,
                User.username == term,
            )
            .limit(20)
        ).all()
    ]


@router.get("/contacts")
def contacts(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    rows = db.execute(
        select(Contact, User)
        .join(User, Contact.contact_user_id == User.id)
        .where(Contact.owner_id == user.id)
    ).all()
    return [
        {**user_dict(other), "nickname": contact.nickname} for contact, other in rows
    ]


@router.post("/contacts", status_code=201)
def add_contact(
    body: ContactCreate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    other = db.get(User, body.user_id)
    if not other or other.id == user.id:
        raise HTTPException(400, "Invalid contact")
    if db.scalar(
        select(Contact).where(
            Contact.owner_id == user.id, Contact.contact_user_id == other.id
        )
    ):
        raise HTTPException(400, "Contact already exists")
    db.add(Contact(owner_id=user.id, contact_user_id=other.id, nickname=body.nickname))
    db.commit()
    return user_dict(other)
