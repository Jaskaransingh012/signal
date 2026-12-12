"""Allow voice and video call history."""

from alembic import op

from app.core.group_call_schema import upgrade_call_type

revision = "ab06cd34ef82"
down_revision = "e4c2b5a18d32"
branch_labels = None
depends_on = None


def upgrade() -> None:
    upgrade_call_type(op.get_bind())


def downgrade() -> None:
    raise RuntimeError("Downgrading the call type can lose video call history")
