from fastapi import HTTPException
from sqlalchemy import select

from app.core.config import APP_ENV
from app.models import UserKeyBundle
from app.schemas.encryption import EncryptionEnvelope


def validated_envelope(
    db, sender_id: str, recipients: list[str], envelope: EncryptionEnvelope | None
) -> str | None:
    sender = db.get(UserKeyBundle, sender_id)
    if envelope is None:
        if APP_ENV != "test" or sender is not None:
            raise HTTPException(400, "Encrypted messages are required for this account")
        return None
    if (
        sender is None
        or envelope.sender_identity_key != sender.identity_public_key
        or envelope.sender_signing_key != sender.signing_public_key
        or set(envelope.wrapped_keys) != set(recipients)
    ):
        raise HTTPException(409, "Chat encryption keys changed. Try again.")
    bundles = list(
        db.scalars(select(UserKeyBundle).where(UserKeyBundle.user_id.in_(recipients)))
    )
    if len(bundles) != len(recipients) or any(
        bundle.identity_public_key != envelope.wrapped_keys[bundle.user_id].identity_key
        for bundle in bundles
    ):
        raise HTTPException(409, "Chat encryption keys changed. Try again.")
    return envelope.model_dump_json()
