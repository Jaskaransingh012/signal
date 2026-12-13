"""Add public key bundles, encrypted envelopes and stories."""

import sqlalchemy as sa
from alembic import op

from app.models import OneTimePreKey, Story, StoryView, UserKeyBundle

revision = "c802f44a691c"
down_revision = "a6b9ab5cd010"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column(
        "messages",
        sa.Column(
            "is_encrypted", sa.Boolean(), nullable=False, server_default=sa.false()
        ),
    )
    op.add_column("messages", sa.Column("encryption_metadata", sa.Text()))
    op.add_column("messages", sa.Column("story_reply_preview", sa.Text()))
    for model in (UserKeyBundle, OneTimePreKey, Story, StoryView):
        model.__table__.create(op.get_bind())


def downgrade():
    for model in (StoryView, Story, OneTimePreKey, UserKeyBundle):
        model.__table__.drop(op.get_bind())
    op.drop_column("messages", "story_reply_preview")
    op.drop_column("messages", "encryption_metadata")
    op.drop_column("messages", "is_encrypted")
