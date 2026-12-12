"""Add private database-backed attachment storage."""

import sqlalchemy as sa
from alembic import op

revision = "6fc64c11b828"
down_revision = "397ec5bb744a"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "message_attachment_content",
        sa.Column(
            "attachment_id",
            sa.String(36),
            sa.ForeignKey("message_attachments.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column("data", sa.LargeBinary(), nullable=False),
    )


def downgrade() -> None:
    table = sa.table("message_attachment_content", sa.column("attachment_id"))
    if op.get_bind().scalar(sa.select(table.c.attachment_id).limit(1)) is not None:
        raise RuntimeError("Downgrading would discard stored attachment content")
    op.drop_table("message_attachment_content")
