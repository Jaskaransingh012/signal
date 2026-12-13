from base64 import b64decode, b64encode
from typing import Annotated, Literal

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, model_validator


def canonical_base64(value: str) -> bytes:
    try:
        raw = b64decode(value, validate=True)
        if b64encode(raw).decode() == value:
            return raw
    except ValueError:
        pass
    raise ValueError("Invalid Base64 encoding")


def fixed_bytes(size: int, prefix: bytes = b""):
    def check(value: str) -> str:
        raw = canonical_base64(value)
        if len(raw) != size or not raw.startswith(prefix):
            raise ValueError("Invalid public key or encryption field")
        return value

    return check


PublicKey = Annotated[
    str, Field(max_length=88), AfterValidator(fixed_bytes(65, b"\x04"))
]
Signature = Annotated[str, Field(max_length=88), AfterValidator(fixed_bytes(64))]
IV = Annotated[str, Field(max_length=16), AfterValidator(fixed_bytes(12))]
UserID = Annotated[str, Field(min_length=1, max_length=36)]
KeyID = Annotated[str, Field(pattern=r"^[a-zA-Z0-9_-]{1,64}$")]


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class PreKey(StrictModel):
    key_id: KeyID
    public_key: PublicKey


class BundleUpload(StrictModel):
    identity_public_key: PublicKey
    signing_public_key: PublicKey
    signed_pre_key: PublicKey
    signed_pre_key_signature: Signature
    one_time_pre_keys: list[PreKey] = Field(default_factory=list, max_length=50)

    @model_validator(mode="after")
    def distinct_keys(self):
        if len({key.key_id for key in self.one_time_pre_keys}) != len(
            self.one_time_pre_keys
        ):
            raise ValueError("Duplicate one-time pre-key identifier")
        return self


class BundleBatch(StrictModel):
    user_ids: list[UserID] = Field(min_length=1, max_length=51)
    claim: bool = True


class WrappedKey(StrictModel):
    wrapped_key: Annotated[str, Field(max_length=64), AfterValidator(fixed_bytes(48))]
    iv: IV
    identity_key: PublicKey
    opk_id: KeyID | None = None


class EncryptionEnvelope(StrictModel):
    version: Literal[1]
    sender_identity_key: PublicKey
    sender_signing_key: PublicKey
    sender_ephemeral_key: PublicKey
    sender_signature: Signature
    message_nonce: Annotated[str, Field(max_length=24), AfterValidator(fixed_bytes(16))]
    iv: IV
    wrapped_keys: dict[UserID, WrappedKey] = Field(min_length=1, max_length=51)


def validate_ciphertext(content: str):
    if not 17 <= len(canonical_base64(content)) <= 18432:
        raise ValueError("Invalid ciphertext length")
