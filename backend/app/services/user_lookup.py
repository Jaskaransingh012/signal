import re

from sqlalchemy import case, func, or_, select
from sqlalchemy.orm import Session

from app.models import User

PHONE_SEPARATORS = " -().\t\r\n"
USER_NOT_FOUND = "No Signal user found with that phone number or username."


def normalize_phone(raw: str) -> str:
    return re.sub(r"[\s().-]", "", raw)


def normalize_username(raw: str) -> str:
    return raw.strip().removeprefix("@").lower()


def phone_identifier(raw: str) -> str | None:
    phone = normalize_phone(raw)
    return phone if re.fullmatch(r"\+?[0-9]{7,15}", phone) else None


def _phone_equivalents(phone: str) -> set[str]:
    digits = phone.removeprefix("+")
    equivalents = {digits}
    if not phone.startswith("+") and len(digits) in (7, 10):
        # The demo uses seven-digit local numbers under country code 1.
        equivalents.add("1" + digits)
    if digits.startswith("1") and len(digits) in (8, 11):
        equivalents.add(digits[1:])
    return equivalents


def matches_phone(value: str | None, query: str) -> bool:
    phone = phone_identifier(query)
    return bool(
        phone
        and value
        and normalize_phone(value).removeprefix("+") in _phone_equivalents(phone)
    )


def _phone_match(phone: str):
    digits = phone.removeprefix("+")
    stored = User.phone_number
    for separator in "+" + PHONE_SEPARATORS:
        stored = func.replace(stored, separator, "")
    return (
        stored.in_(_phone_equivalents(phone)),
        stored == digits,
        User.phone_number == phone,
    )


def find_user_by_identifier(db: Session, identifier: str) -> User | None:
    phone = phone_identifier(identifier)
    if phone is not None:
        matches, exact_digits, exact_value = _phone_match(phone)
        for condition in (exact_value, exact_digits, matches):
            users = db.scalars(select(User).where(condition).limit(2)).all()
            if users:
                return users[0] if len(users) == 1 else None
    username = normalize_username(identifier)
    if not username:
        return None
    users = db.scalars(
        select(User).where(func.lower(User.username) == username).limit(2)
    ).all()
    return users[0] if len(users) == 1 else None


def search_users(
    db: Session, query: str, exclude_user_ids: set[str], limit: int = 10
) -> list[User]:
    username = normalize_username(query)
    if not username or limit <= 0:
        return []
    if phone_identifier(query) is not None:
        user = find_user_by_identifier(db, query)
        return [user] if user is not None and user.id not in exclude_user_ids else []
    exact = func.lower(User.username) == username
    filters = [func.lower(User.username).contains(username, autoescape=True)]
    if not query.lstrip().startswith("@"):
        filters.append(
            func.lower(User.display_name).contains(
                query.strip().lower(), autoescape=True
            )
        )
    return list(
        db.scalars(
            select(User)
            .where(User.id.not_in(exclude_user_ids), or_(*filters))
            .order_by(case((exact, 0), else_=1), func.lower(User.display_name), User.id)
            .limit(limit)
        )
    )
