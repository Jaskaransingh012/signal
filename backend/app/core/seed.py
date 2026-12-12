from datetime import timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import (
    Contact,
    Conversation,
    ConversationMember,
    Message,
    MessageReaction,
    MessageReceipt,
    User,
    now,
    uid,
)

PEOPLE = [
    ("Alice Chen", "+15550101", "alice", "#5B6DDE"),
    ("Bob Rivera", "+15550102", "bob", "#E78B5D"),
    ("Maya Patel", "+15550103", "maya", "#9C6ADE"),
    ("David Kim", "+15550104", "david", "#3AAE9D"),
    ("Elena Brooks", "+15550105", "elena", "#D8739E"),
]


def seed(db: Session) -> None:
    if db.scalar(select(User.id).where(User.auth_kind == "seed").limit(1)):
        return
    reserved = set(
        db.scalars(
            select(User.username).where(User.username.in_([p[2] for p in PEOPLE]))
        )
    )
    users = [
        User(
            display_name=name,
            password_hash="!",
            auth_kind="seed",
            phone_number=phone,
            username=username
            if username not in reserved
            else "demo_" + username + "_" + uid()[:6],
            avatar_color=color,
            avatar_initials="".join(part[0] for part in name.split()),
        )
        for name, phone, username, color in PEOPLE
    ]
    db.add_all(users)
    db.flush()
    for owner in users:
        db.add_all(
            Contact(owner_id=owner.id, contact_user_id=other.id)
            for other in users
            if other.id != owner.id
        )
    specs = [
        ([0, 1], None),
        ([0, 2], None),
        ([0, 4], None),
        ([0, 1, 2, 3], "Engineering Team"),
    ]
    samples = [
        "Hey, how's your morning going?",
        "Good! Just wrapped up the design review.",
        "That sounds great. Any updates for the team?",
        "I'll share the notes in a bit.",
        "Perfect, thanks!",
        "Are we still on for the call later?",
        "Yes, 3 pm works for me.",
        "See you there!",
    ]
    for chat_index, (indices, title) in enumerate(specs):
        chat = Conversation(
            type="group" if title else "direct",
            name=title,
            direct_key=None
            if title
            else ":".join(sorted(users[i].id for i in indices)),
            created_by=users[0].id,
            avatar_color="#6472C2" if title else None,
        )
        db.add(chat)
        db.flush()
        db.add_all(
            ConversationMember(
                conversation_id=chat.id,
                user_id=users[i].id,
                role="admin" if i == 0 else "member",
            )
            for i in indices
        )
        previous = None
        for n in range(8 if title else 6):
            sender = users[indices[n % len(indices)]]
            msg = Message(
                conversation_id=chat.id,
                sender_id=sender.id,
                content=samples[(n + chat_index) % len(samples)],
                created_at=now() - timedelta(hours=(8 - n) * 3 + chat_index),
                reply_to_message_id=previous if chat_index == 0 and n == 3 else None,
                is_reply=chat_index == 0 and n == 3,
            )
            db.add(msg)
            db.flush()
            previous = msg.id
            if chat_index == 0 and n in (2, 3, 4):
                db.add(
                    MessageReaction(
                        message_id=msg.id,
                        user_id=users[indices[(n + 1) % 2]].id,
                        emoji=("👍", "❤️", "😂")[n - 2],
                    )
                )
            db.add_all(
                MessageReceipt(
                    message_id=msg.id,
                    user_id=users[i].id,
                    status="read" if n < 4 else "delivered" if n < 6 else "sent",
                )
                for i in indices
                if users[i].id != sender.id
            )
        chat.updated_at = msg.created_at
    db.commit()


def main():
    import argparse

    from app.core.config import PRODUCTION, UPLOAD_DIR
    from app.core.database import SessionLocal

    parser = argparse.ArgumentParser(
        description="Create sample accounts and content on a disposable database"
    )
    parser.add_argument("--force-seed", action="store_true")
    args = parser.parse_args()
    if PRODUCTION and not args.force_seed:
        parser.error("Refusing to seed a production database without --force-seed")
    with SessionLocal() as db:
        seed(db)
        seed_calls(db)
        seed_media(db, UPLOAD_DIR)


def seed_media(db: Session, upload_dir):
    """Add two examples once and restore their bytes after an ephemeral disk reset."""
    import json
    import math
    import struct
    import zlib
    from pathlib import Path
    from uuid import UUID, uuid5

    from app.models import MessageAttachment

    directory = Path(upload_dir)
    directory.mkdir(parents=True, exist_ok=True)
    width, height = 160, 120
    rows = bytearray()
    for y in range(height):
        rows.append(0)
        for x in range(width):
            dx = (x - width / 2) / (width / 2)
            dy = (y - height / 2) / (height / 2)
            glow = max(0.0, 1.0 - (dx * dx + dy * dy) * 0.65)
            r = int(44 + glow * 52)
            g = int(107 + glow * 64)
            b = int(215 + glow * 35)
            rows.extend((r, g, b))

    def box(kind, payload):
        return (
            struct.pack(">I", len(payload))
            + kind
            + payload
            + struct.pack(">I", zlib.crc32(kind + payload) & 0xFFFFFFFF)
        )

    png = (
        b"\x89PNG\r\n\x1a\n"
        + box(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
        + box(b"IDAT", zlib.compress(bytes(rows)))
        + box(b"IEND", b"")
    )
    audio = b"\x00\x00" * 8000
    wav = (
        b"RIFF"
        + struct.pack("<I", 36 + len(audio))
        + b"WAVEfmt "
        + struct.pack("<IHHIIHH", 16, 1, 1, 8000, 16000, 2, 16)
        + b"data"
        + struct.pack("<I", len(audio))
        + audio
    )
    waveform = [
        round(max(0.08, min(0.92, 0.22 + 0.62 * abs(math.sin(i * 0.45)))), 3)
        for i in range(36)
    ]
    specs = [
        ("seed-photo.png", png, "image/png", "image", None, None),
        ("seed-voice.wav", wav, "audio/wav", "voice", 1000, json.dumps(waveform)),
    ]
    demo = db.scalar(
        select(User).where(User.auth_kind == "seed", User.display_name == "Alice Chen")
    )
    if not demo:
        return
    chat = db.scalar(
        select(Conversation)
        .join(ConversationMember)
        .where(ConversationMember.user_id == demo.id, Conversation.type == "direct")
    )
    if not chat:
        return
    peers = list(
        db.scalars(
            select(ConversationMember.user_id).where(
                ConversationMember.conversation_id == chat.id
            )
        )
    )
    for filename, data, mime, category, duration, waveform in specs:
        key = (
            str(uuid5(UUID("d41d8cd9-8f00-420d-a1df-d3c496ea8e55"), filename))
            + Path(filename).suffix
        )
        destination = directory / key
        if not destination.exists():
            destination.write_bytes(data)
        if db.scalar(
            select(MessageAttachment.id).where(MessageAttachment.storage_key == key)
        ):
            continue
        message = Message(
            conversation_id=chat.id,
            sender_id=demo.id,
            content="",
            message_type=category,
        )
        db.add(message)
        db.flush()
        db.add(
            MessageAttachment(
                message_id=message.id,
                storage_key=key,
                original_filename=filename,
                mime_type=mime,
                attachment_type=category,
                size_bytes=len(data),
                duration_ms=duration,
                waveform_json=waveform,
            )
        )
        db.add_all(
            MessageReceipt(message_id=message.id, user_id=peer, status="sent")
            for peer in peers
            if peer != demo.id
        )
        chat.updated_at = now()
    db.commit()


def seed_calls(db: Session) -> None:
    from uuid import NAMESPACE_URL, uuid5

    from app.models import CallLog
    from app.services.call_manager import timeline_message

    demo = db.scalar(
        select(User).where(User.auth_kind == "seed", User.display_name == "Alice Chen")
    )
    if not demo:
        return
    chats = db.scalars(
        select(Conversation)
        .join(ConversationMember)
        .where(
            ConversationMember.user_id == demo.id,
            Conversation.type == "direct",
        )
        .order_by(Conversation.created_at, Conversation.id)
    ).all()
    for chat, (status, duration) in zip(
        chats, [("completed", 84), ("missed", 0), ("declined", 0)]
    ):
        peer_id = db.scalar(
            select(ConversationMember.user_id)
            .join(User)
            .where(
                ConversationMember.conversation_id == chat.id,
                ConversationMember.user_id != demo.id,
                User.auth_kind == "seed",
            )
        )
        log_id = str(uuid5(NAMESPACE_URL, f"messenger-demo-call:{chat.id}"))
        if not peer_id or db.get(CallLog, log_id):
            continue
        ended = chat.created_at - timedelta(days=2)
        answered = ended - timedelta(seconds=duration) if duration else None
        log = CallLog(
            id=log_id,
            conversation_id=chat.id,
            caller_id=demo.id if duration else peer_id,
            callee_id=peer_id if duration else demo.id,
            started_at=(answered or ended) - timedelta(seconds=12),
            answered_at=answered,
            ended_at=ended,
            status=status,
            duration_seconds=duration,
        )
        db.add(log)
        timeline_message(db, log, receipt_status="read")
    db.commit()


if __name__ == "__main__":
    main()
