import base64
import hashlib
import hmac
from collections import defaultdict
from time import time

from fastapi import APIRouter, Depends
from fastapi.responses import JSONResponse
from sqlalchemy import case, or_, select
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.database import get_db
from app.core.security import get_current_user
from app.models import CallLog, CallParticipant, Conversation, ConversationMember, User
from app.services.chat import user_dict

router = APIRouter(prefix="/api/calls", tags=["calls"])


@router.get("/ice-servers")
def ice_servers(user: User = Depends(get_current_user)):
    servers = [
        {"urls": ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"]}
    ]
    if settings.turn_urls:
        username, credential = settings.turn_username, settings.turn_credential
        if settings.turn_shared_secret:
            username = f"{int(time()) + 3600}:{user.id}"
            digest = hmac.digest(
                settings.turn_shared_secret.encode(), username.encode(), hashlib.sha1
            )
            credential = base64.b64encode(digest).decode()
        servers.append(
            {
                "urls": list(settings.turn_urls),
                "username": username,
                "credential": credential,
            }
        )
    return JSONResponse(
        {"iceServers": servers}, headers={"Cache-Control": "private, no-store"}
    )


@router.get("")
def history(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    membership = select(ConversationMember.conversation_id).where(
        ConversationMember.user_id == user.id
    )
    participation = select(CallParticipant.call_id).where(
        CallParticipant.user_id == user.id
    )
    rows = db.execute(
        select(CallLog, User, Conversation.name)
        .join(Conversation, Conversation.id == CallLog.conversation_id)
        .outerjoin(
            User,
            User.id
            == case(
                (CallLog.caller_id == user.id, CallLog.callee_id),
                else_=CallLog.caller_id,
            ),
        )
        .where(
            or_(
                CallLog.caller_id == user.id,
                CallLog.callee_id == user.id,
                CallLog.is_group
                & or_(
                    (CallLog.call_type == "voice")
                    & CallLog.conversation_id.in_(membership),
                    CallLog.id.in_(participation),
                ),
            ),
            CallLog.ended_at.is_not(None),
        )
        .order_by(CallLog.started_at.desc(), CallLog.id.desc())
    ).all()
    by_call: dict[str, list[dict]] = defaultdict(list)
    group_ids = [call.id for call, _, _ in rows if call.is_group]
    if group_ids:
        participants = db.execute(
            select(CallParticipant.call_id, User)
            .join(User, User.id == CallParticipant.user_id)
            .where(
                CallParticipant.call_id.in_(group_ids),
                CallParticipant.status != "declined",
            )
            .distinct()
            .order_by(CallParticipant.call_id, User.display_name, User.id)
        )
        for call_id, participant in participants:
            by_call[call_id].append(
                {
                    "user_id": participant.id,
                    "display_name": participant.display_name,
                    "avatar_initials": participant.avatar_initials,
                    "avatar_color": participant.avatar_color,
                }
            )
    return [
        {
            "id": call.id,
            "conversation_id": call.conversation_id,
            "peer": user_dict(peer) if peer and not call.is_group else None,
            "direction": "outgoing" if call.caller_id == user.id else "incoming",
            "call_type": call.call_type,
            "status": call.status,
            "started_at": call.started_at,
            "duration_seconds": call.duration_seconds,
            "is_group": call.is_group,
            "conversation_name": name if call.is_group else None,
            "participant_count": len(by_call[call.id]) if call.is_group else 2,
            "participants": by_call[call.id],
        }
        for call, peer, name in rows
    ]
