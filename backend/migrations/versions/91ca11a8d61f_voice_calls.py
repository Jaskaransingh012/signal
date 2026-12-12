"""Persist one-to-one voice call history."""

import sqlalchemy as sa
from alembic import op

revision = "91ca11a8d61f"
down_revision = "2de53df6ecb6"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "call_logs",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column(
            "conversation_id",
            sa.String(),
            sa.ForeignKey("conversations.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("caller_id", sa.String(), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("callee_id", sa.String(), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("call_type", sa.String(10), server_default="voice", nullable=False),
        sa.Column("status", sa.String(10), nullable=False),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("answered_at", sa.DateTime(timezone=True)),
        sa.Column("ended_at", sa.DateTime(timezone=True)),
        sa.Column("duration_seconds", sa.Integer(), server_default="0", nullable=False),
        sa.CheckConstraint("call_type = 'voice'"),
        sa.CheckConstraint(
            "status IN ('ringing','connected','completed','missed','declined','canceled','busy')"
        ),
        sa.CheckConstraint("caller_id != callee_id"),
        sa.CheckConstraint("duration_seconds >= 0"),
    )
    for column in ("conversation_id", "caller_id", "callee_id"):
        op.create_index(f"ix_call_logs_{column}", "call_logs", [column])


def downgrade() -> None:
    op.drop_table("call_logs")
