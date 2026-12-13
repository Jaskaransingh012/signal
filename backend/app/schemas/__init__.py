from typing import Annotated, Literal

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    SecretStr,
    StringConstraints,
    field_validator,
    model_validator,
)

from app.schemas.encryption import EncryptionEnvelope, Signature, validate_ciphertext


class Credentials(BaseModel):
    username: str = Field(pattern=r"^[a-z0-9_]{3,32}$")
    password: SecretStr = Field(min_length=15, max_length=128)

    @field_validator("username", mode="before")
    @classmethod
    def normalize(cls, value):
        return value.strip().lower() if isinstance(value, str) else value


class Registration(Credentials):
    display_name: str = Field(min_length=1, max_length=60, pattern=r"\S")


class ProfileUpdate(BaseModel):
    @field_validator("display_name", mode="before")
    @classmethod
    def nonempty_name(cls, value: str | None) -> str | None:
        if value is not None and (not isinstance(value, str) or not value.strip()):
            raise ValueError("Display name cannot be empty")
        return value.strip() if value is not None else None

    display_name: str | None = Field(default=None, min_length=1, max_length=60)
    bio: str | None = Field(default=None, max_length=200)
    avatar_color: str | None = Field(default=None, pattern=r"^#[0-9A-Fa-f]{6}$")


LookupText = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)
]
UserId = Annotated[str, StringConstraints(min_length=1, max_length=100)]


class ContactCreate(BaseModel):
    user_id: UserId | None = None
    identifier: LookupText | None = None
    phone_number: LookupText | None = None
    username: LookupText | None = None
    nickname: str | None = Field(default=None, max_length=60)


class DirectCreate(BaseModel):
    user_id: str


class GroupCreate(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    member_ids: list[str] = Field(min_length=1, max_length=50)


class MemberCreate(BaseModel):
    user_id: UserId | None = None
    identifier: LookupText | None = None
    user_ids: list[UserId] = Field(default_factory=list, max_length=50)
    identifiers: list[LookupText] = Field(default_factory=list, max_length=50)
    save_to_contacts: bool = False


class MemberRoleUpdate(BaseModel):
    role: Literal["admin", "member"]


class MessageSend(BaseModel):
    conversation_id: str
    content: str = Field(min_length=1, max_length=24576)
    is_encrypted: bool = False
    encryption_metadata: EncryptionEnvelope | None = None
    client_temp_id: str | None = Field(default=None, min_length=1, max_length=100)
    reply_to_message_id: str | None = Field(default=None, min_length=1, max_length=36)

    @field_validator("content", "conversation_id", mode="before")
    @classmethod
    def strip_text(cls, value: str) -> str:
        return value.strip() if isinstance(value, str) else value

    @model_validator(mode="after")
    def check_encryption(self):
        if self.is_encrypted != (self.encryption_metadata is not None):
            raise ValueError("Invalid encryption metadata")
        if self.is_encrypted:
            validate_ciphertext(self.content)
        elif len(self.content) > 4000:
            raise ValueError("Message is too long")
        return self


class ReactionUpdate(BaseModel):
    emoji: str


class TimerUpdate(BaseModel):
    timer_seconds: int | None = Field(strict=True)


Pin = Annotated[str, StringConstraints(pattern=r"^[0-9]{4,6}$")]
Name = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True, min_length=1, max_length=60, pattern=r"^[^\x00]+$"
    ),
]
Color = Annotated[str, StringConstraints(pattern=r"^#[0-9a-fA-F]{6}$")]


class OTPRequest(BaseModel):
    identifier: str = Field(
        max_length=92,
        pattern=r"^(\+[1-9][0-9]{7,14}|[a-z0-9_+'-]+(?:\.[a-z0-9_+'-]+)*@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,})$",
    )
    mode: Literal["login", "register"] | None = None
    username: str | None = Field(default=None, pattern=r"^[a-z0-9_]{3,32}$")

    @field_validator("identifier", mode="before")
    @classmethod
    def normalize(cls, value):
        if not isinstance(value, str):
            return value
        value = value.strip().lower()
        return (
            value.translate(str.maketrans("", "", " -().\t\r\n"))
            if value.startswith("+")
            else value
        )

    @field_validator("username", mode="before")
    @classmethod
    def normalize_username(cls, value):
        return (
            value.strip().removeprefix("@").lower() if isinstance(value, str) else value
        )


class OTPVerify(OTPRequest):
    code: str = Field(pattern=r"^[0-9]{6}$")
    display_name: Name | None = None
    avatar_color: Color = "#2C6BED"
    pin: Pin | None = None


class DemoPhone(BaseModel):
    model_config = ConfigDict(extra="forbid")

    phone_number: str = Field(pattern=r"^\+[1-9][0-9]{7,14}$")


class DemoOTP(DemoPhone):
    username: str | None = Field(default=None, pattern=r"^[a-z0-9_]{3,32}$")
    display_name: Name | None = None
    use_pin: bool | None = None
    code: str = Field(pattern=r"^[0-9]{6}$")


class DemoDeviceProof(BaseModel):
    model_config = ConfigDict(extra="forbid")

    challenge: str = Field(max_length=2048)
    signature: Signature


class DemoPINProof(BaseModel):
    model_config = ConfigDict(extra="forbid")

    challenge: str = Field(max_length=2048)
    pin: str = Field(pattern=r"^[0-9]{6}$")


class ProfileComplete(BaseModel):
    username: str | None = Field(default=None, pattern=r"^[a-z0-9_]{3,32}$")
    profile_token: str = Field(max_length=2048)
    display_name: Name
    avatar_color: Color = "#2C6BED"
    pin: Pin | None = None


class PINVerify(BaseModel):
    pin_challenge_token: str = Field(max_length=2048)
    pin: Pin


class PinChange(BaseModel):
    pin: Pin
    current_pin: Pin | None = None


class PinRemove(BaseModel):
    current_pin: Pin


class RefreshRequest(BaseModel):
    refresh_token: str = Field(min_length=1, max_length=256)
