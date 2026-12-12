"""Store verified email identities."""

import sqlalchemy as sa
from alembic import op

revision = "397ec5bb744a"
down_revision = "04e7ade3156b"
branch_labels = None
depends_on = None


def upgrade():
    if "verified_email" not in {
        col["name"] for col in sa.inspect(op.get_bind()).get_columns("users")
    }:
        op.add_column("users", sa.Column("verified_email", sa.String(100)))
    op.create_index("ix_users_verified_email", "users", ["verified_email"], unique=True)


def downgrade():
    raise RuntimeError("Downgrading would discard verified sign-in addresses")
