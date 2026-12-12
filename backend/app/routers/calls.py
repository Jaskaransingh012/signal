from fastapi import APIRouter, Depends
from sqlalchemy import case, or_, select
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.security import get_current_user
from app.models import CallLog, User
from app.services.chat import user_dict

router = APIRouter(prefix="/api/calls", tags=["calls"])


@router.get("")
def history(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    rows = db.execute(
        select(CallLog, User)
        .join(
            User,
            User.id
            == case(
                (CallLog.caller_id == user.id, CallLog.callee_id),
                else_=CallLog.caller_id,
            ),
        )
        .where(
            or_(CallLog.caller_id == user.id, CallLog.callee_id == user.id),
            CallLog.ended_at.is_not(None),
        )
        .order_by(CallLog.started_at.desc(), CallLog.id.desc())
    )
    return [
        {
            "id": call.id,
            "conversation_id": call.conversation_id,
            "peer": user_dict(peer),
            "direction": "outgoing" if call.caller_id == user.id else "incoming",
            "call_type": call.call_type,
            "status": call.status,
            "started_at": call.started_at,
            "duration_seconds": call.duration_seconds,
        }
        for call, peer in rows
    ]
