from datetime import UTC, datetime
from uuid import uuid4

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Float,
    Integer,
    Index,
    LargeBinary,
    String,
    Text,
    UniqueConstraint,
    false,
)
from sqlalchemy.orm import Mapped, mapped_column
from sqlalchemy.types import TypeDecorator

from app.core.database import Base


def uid() -> str:
    return str(uuid4())


def now() -> datetime:
    return datetime.now(UTC)


class UTCDateTime(TypeDecorator):
    """SQLite strips offsets from UTC timestamps. Restore them before JSON encoding."""

    impl = DateTime(timezone=True)
    cache_ok = True

    def process_result_value(self, value, dialect):
        if value is not None and value.tzinfo is None:
            return value.replace(tzinfo=UTC)
        return value


class User(Base):
    __tablename__ = "users"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=uid)
    phone_number: Mapped[str | None] = mapped_column(
        String(16), index=True, unique=True
    )
    demo_phone_number: Mapped[str | None] = mapped_column(
        String(16), index=True, unique=True
    )
    verified_email: Mapped[str | None] = mapped_column(
        String(100), index=True, unique=True
    )
    auth_kind: Mapped[str] = mapped_column(
        String(10), default="password", server_default="password"
    )
    pin_hash: Mapped[str | None] = mapped_column(String(256))
    token_version: Mapped[int] = mapped_column(default=1, server_default="1")
    password_hash: Mapped[str] = mapped_column(String(256))
    username: Mapped[str] = mapped_column(String(60), unique=True, index=True)
    display_name: Mapped[str] = mapped_column(String(60))
    avatar_color: Mapped[str] = mapped_column(String(7), default="#2C6BED")
    avatar_initials: Mapped[str] = mapped_column(String(4))
    bio: Mapped[str] = mapped_column(String(200), default="")
    is_online: Mapped[bool] = mapped_column(Boolean, default=False)
    last_seen: Mapped[datetime | None] = mapped_column(UTCDateTime())
    created_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=now)


class Contact(Base):
    __tablename__ = "contacts"
    __table_args__ = (UniqueConstraint("owner_id", "contact_user_id"),)
    id: Mapped[str] = mapped_column(String, primary_key=True, default=uid)
    owner_id: Mapped[str] = mapped_column(ForeignKey("users.id"), index=True)
    contact_user_id: Mapped[str] = mapped_column(ForeignKey("users.id"))
    nickname: Mapped[str | None] = mapped_column(String(60))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=now)


class Conversation(Base):
    __tablename__ = "conversations"
    __table_args__ = (CheckConstraint("type IN ('direct', 'group')"),)
    id: Mapped[str] = mapped_column(String, primary_key=True, default=uid)
    direct_key: Mapped[str | None] = mapped_column(String(73), unique=True)
    type: Mapped[str] = mapped_column(String(10))
    name: Mapped[str | None] = mapped_column(String(80))
    avatar_color: Mapped[str | None] = mapped_column(String(7))
    created_by: Mapped[str] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=now)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=now, index=True)
    disappearing_timer_seconds: Mapped[int | None] = mapped_column()


class ConversationMember(Base):
    __tablename__ = "conversation_members"
    __table_args__ = (
        UniqueConstraint("conversation_id", "user_id"),
        CheckConstraint("role IN ('admin', 'member')"),
    )
    id: Mapped[str] = mapped_column(String, primary_key=True, default=uid)
    conversation_id: Mapped[str] = mapped_column(
        ForeignKey("conversations.id"), index=True
    )
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id"), index=True)
    role: Mapped[str] = mapped_column(String(10), default="member")
    joined_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=now)


class Message(Base):
    __tablename__ = "messages"
    __table_args__ = (
        UniqueConstraint("sender_id", "conversation_id", "client_temp_id"),
        Index("ix_messages_conversation_created", "conversation_id", "created_at"),
    )
    id: Mapped[str] = mapped_column(String, primary_key=True, default=uid)
    conversation_id: Mapped[str] = mapped_column(
        ForeignKey("conversations.id"), index=True
    )
    sender_id: Mapped[str] = mapped_column(ForeignKey("users.id"))
    content: Mapped[str] = mapped_column(Text)
    is_encrypted: Mapped[bool] = mapped_column(default=False, server_default=false())
    encryption_metadata: Mapped[str | None] = mapped_column(Text)
    story_reply_preview: Mapped[str | None] = mapped_column(Text)
    message_type: Mapped[str] = mapped_column(String(10), default="text")
    client_temp_id: Mapped[str | None] = mapped_column(String(100))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=now, index=True)
    reply_to_message_id: Mapped[str | None] = mapped_column(
        ForeignKey("messages.id", ondelete="SET NULL"), index=True
    )
    is_reply: Mapped[bool] = mapped_column(default=False, server_default=false())
    expires_at: Mapped[datetime | None] = mapped_column(UTCDateTime(), index=True)


class MessageReaction(Base):
    __tablename__ = "message_reactions"
    __table_args__ = (
        UniqueConstraint("message_id", "user_id"),
        CheckConstraint("length(emoji) BETWEEN 1 AND 16"),
    )
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=uid)
    message_id: Mapped[str] = mapped_column(
        ForeignKey("messages.id", ondelete="CASCADE"), index=True
    )
    user_id: Mapped[str] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    emoji: Mapped[str] = mapped_column(String(16))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=now)


class MessageReceipt(Base):
    __tablename__ = "message_receipts"
    __table_args__ = (
        UniqueConstraint("message_id", "user_id"),
        CheckConstraint("status IN ('sent', 'delivered', 'read')"),
    )
    id: Mapped[str] = mapped_column(String, primary_key=True, default=uid)
    message_id: Mapped[str] = mapped_column(
        ForeignKey("messages.id", ondelete="CASCADE"), index=True
    )
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id"), index=True)
    status: Mapped[str] = mapped_column(String(10), default="sent")
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=now)


class OTPChallenge(Base):
    __tablename__ = "otp_challenges"
    __table_args__ = (CheckConstraint("attempts BETWEEN 0 AND 5"),)
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=uid)
    identifier: Mapped[str] = mapped_column(String(100), index=True, unique=True)
    otp_hash: Mapped[str] = mapped_column(String(64))
    expires_at: Mapped[datetime] = mapped_column(UTCDateTime(), index=True)
    attempts: Mapped[int] = mapped_column(default=0)
    consumed: Mapped[bool] = mapped_column(default=False)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=now)


class RefreshSession(Base):
    __tablename__ = "refresh_sessions"
    demo: Mapped[bool] = mapped_column()
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=uid)
    user_id: Mapped[str] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    token_family_id: Mapped[str] = mapped_column(String(36), index=True)
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    user_agent: Mapped[str] = mapped_column(String(256))
    ip_address: Mapped[str] = mapped_column(String(64))
    expires_at: Mapped[datetime] = mapped_column(UTCDateTime(), index=True)
    revoked_at: Mapped[datetime | None] = mapped_column(UTCDateTime())
    replaced_by_id: Mapped[str | None] = mapped_column(String(36))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=now)
    last_used_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=now)


class WebSocketTicket(Base):
    __tablename__ = "websocket_tickets"
    ticket_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[str] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    token_family_id: Mapped[str] = mapped_column(String(36))
    expires_at: Mapped[datetime] = mapped_column(UTCDateTime(), index=True)
    consumed: Mapped[bool] = mapped_column(default=False)


class MessageAttachment(Base):
    __tablename__ = "message_attachments"
    __table_args__ = (
        CheckConstraint("attachment_type IN ('image','file','voice')"),
        CheckConstraint("size_bytes > 0"),
    )
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=uid)
    message_id: Mapped[str] = mapped_column(
        ForeignKey("messages.id", ondelete="CASCADE"), index=True
    )
    storage_key: Mapped[str] = mapped_column(
        String(160).with_variant(String(48), "sqlite"), unique=True
    )
    original_filename: Mapped[str] = mapped_column(String(120))
    mime_type: Mapped[str] = mapped_column(String(100))
    attachment_type: Mapped[str] = mapped_column(String(10))
    size_bytes: Mapped[int] = mapped_column()
    duration_ms: Mapped[int | None] = mapped_column()
    waveform_json: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=now)


class MessageAttachmentContent(Base):
    __tablename__ = "message_attachment_content"

    attachment_id: Mapped[str] = mapped_column(
        ForeignKey("message_attachments.id", ondelete="CASCADE"), primary_key=True
    )
    data: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)


class CallLog(Base):
    __tablename__ = "call_logs"
    __table_args__ = (
        CheckConstraint("call_type IN ('voice','video')", name="ck_call_logs_type"),
        CheckConstraint(
            "status IN ('ringing','connected','completed','missed','declined','canceled','busy')"
        ),
        CheckConstraint("caller_id != callee_id"),
        CheckConstraint(
            "(is_group AND callee_id IS NULL) OR (NOT is_group AND callee_id IS NOT NULL)",
            name="ck_call_logs_scope",
        ),
        CheckConstraint("duration_seconds >= 0"),
    )
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=uid)
    conversation_id: Mapped[str] = mapped_column(
        ForeignKey("conversations.id", ondelete="CASCADE"), index=True
    )
    caller_id: Mapped[str] = mapped_column(ForeignKey("users.id"), index=True)
    callee_id: Mapped[str | None] = mapped_column(ForeignKey("users.id"), index=True)
    is_group: Mapped[bool] = mapped_column(
        Boolean, default=False, server_default=false()
    )
    call_type: Mapped[str] = mapped_column(
        String(10), default="voice", server_default="voice"
    )
    status: Mapped[str] = mapped_column(String(10))
    started_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=now)
    answered_at: Mapped[datetime | None] = mapped_column(UTCDateTime())
    ended_at: Mapped[datetime | None] = mapped_column(UTCDateTime())
    duration_seconds: Mapped[int] = mapped_column(default=0, server_default="0")


class CallParticipant(Base):
    __tablename__ = "call_participants"
    __table_args__ = (CheckConstraint("status IN ('joined','left','declined')"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=uid)
    call_id: Mapped[str] = mapped_column(
        ForeignKey("call_logs.id", ondelete="CASCADE"), index=True
    )
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id"), index=True)
    joined_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=now)
    left_at: Mapped[datetime | None] = mapped_column(UTCDateTime())
    status: Mapped[str] = mapped_column(String(10))


class UserKeyBundle(Base):
    __tablename__ = "user_key_bundles"

    user_id: Mapped[str] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    identity_public_key: Mapped[str] = mapped_column(Text)
    signing_public_key: Mapped[str] = mapped_column(Text)
    signed_pre_key: Mapped[str] = mapped_column(Text)
    signed_pre_key_signature: Mapped[str] = mapped_column(Text)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=now)


class OneTimePreKey(Base):
    __tablename__ = "one_time_pre_keys"
    __table_args__ = (UniqueConstraint("user_id", "key_id"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=uid)
    user_id: Mapped[str] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    key_id: Mapped[str] = mapped_column(String(64))
    public_key: Mapped[str] = mapped_column(Text)
    consumed: Mapped[bool] = mapped_column(default=False, server_default=false())
    created_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=now)


class Story(Base):
    __tablename__ = "stories"
    __table_args__ = (
        CheckConstraint("story_type IN ('text', 'image', 'video')"),
        CheckConstraint("privacy_mode IN ('contacts', 'except', 'only')"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=uid)
    author_id: Mapped[str] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    story_type: Mapped[str] = mapped_column(String(10))
    text_content: Mapped[str | None] = mapped_column(Text)
    background_style: Mapped[str | None] = mapped_column(String(64))
    font_style: Mapped[str] = mapped_column(String(32), default="sans")
    storage_key: Mapped[str | None] = mapped_column(String(255))
    mime_type: Mapped[str | None] = mapped_column(String(100))
    privacy_mode: Mapped[str] = mapped_column(String(20), default="contacts")
    target_user_ids_json: Mapped[str] = mapped_column(Text, default="[]")
    created_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=now, index=True)
    expires_at: Mapped[datetime] = mapped_column(UTCDateTime(), index=True)


class StoryView(Base):
    __tablename__ = "story_views"
    __table_args__ = (UniqueConstraint("story_id", "viewer_id"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=uid)
    story_id: Mapped[str] = mapped_column(
        ForeignKey("stories.id", ondelete="CASCADE"), index=True
    )
    viewer_id: Mapped[str] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    viewed_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=now)


class RealtimeClient(Base):
    __tablename__ = "realtime_clients"
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=uid)
    user_id: Mapped[str] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    family: Mapped[str] = mapped_column(String(36), index=True)
    heartbeat_at: Mapped[datetime] = mapped_column(UTCDateTime(), index=True)
    initial_cursor: Mapped[int] = mapped_column(Integer)


class RealtimeEvent(Base):
    __tablename__ = "realtime_events"
    __table_args__ = (
        Index("ix_realtime_events_user_cursor", "user_id", "id"),
        {"sqlite_autoincrement": True},
    )
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    client_id: Mapped[str | None] = mapped_column(String(36))
    payload: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=now, index=True)


class RealtimeCall(Base):
    __tablename__ = "realtime_calls"
    id: Mapped[str] = mapped_column(
        ForeignKey("call_logs.id", ondelete="CASCADE"), primary_key=True
    )
    conversation_id: Mapped[str] = mapped_column(
        ForeignKey("conversations.id", ondelete="CASCADE"), index=True
    )
    is_group: Mapped[bool] = mapped_column(Boolean)
    payload: Mapped[str] = mapped_column(Text)
    deadline: Mapped[float | None] = mapped_column(Float, index=True)
