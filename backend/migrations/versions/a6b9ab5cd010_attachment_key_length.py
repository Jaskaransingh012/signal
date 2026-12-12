"""Allow conversation-scoped object keys."""

import sqlalchemy as sa
from alembic import op

revision = "a6b9ab5cd010"
down_revision = "e8217e95af42"
branch_labels = None
depends_on = None


def upgrade():
    # SQLite already accepts longer values and rebuilding would cascade attachment bytes.
    if op.get_bind().dialect.name != "sqlite":
        op.alter_column(
            "message_attachments",
            "storage_key",
            existing_type=sa.String(48),
            type_=sa.String(160),
        )


def downgrade():
    if op.get_bind().dialect.name == "sqlite":
        return
    attachments = sa.table("message_attachments", sa.column("storage_key"))
    if op.get_bind().scalar(
        sa.select(1).where(sa.func.length(attachments.c.storage_key) > 48).limit(1)
    ):
        raise RuntimeError("Move long attachment keys before downgrading")
    op.alter_column(
        "message_attachments",
        "storage_key",
        existing_type=sa.String(160),
        type_=sa.String(48),
    )
