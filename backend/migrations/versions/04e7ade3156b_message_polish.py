"""Add reactions, quotes, and message expiration."""

from alembic import op

from app.core.message_schema import upgrade_message_schema

revision = "04e7ade3156b"
down_revision = "ab06cd34ef82"
branch_labels = None
depends_on = None


def upgrade() -> None:
    upgrade_message_schema(op.get_bind())


def downgrade() -> None:
    raise RuntimeError("Downgrading would discard reactions and expiration settings")
