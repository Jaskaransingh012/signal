"""Store unverified phone numbers for demo contact discovery."""

import sqlalchemy as sa
from alembic import op

revision = "8da4d8417ce1"
down_revision = "6fc64c11b828"
branch_labels = None
depends_on = None


def upgrade():
    if "demo_phone_number" not in {
        column["name"] for column in sa.inspect(op.get_bind()).get_columns("users")
    }:
        op.add_column("users", sa.Column("demo_phone_number", sa.String(16)))
    op.create_index("ix_users_demo_phone_number", "users", ["demo_phone_number"])


def downgrade():
    op.drop_index("ix_users_demo_phone_number", table_name="users")
    op.drop_column("users", "demo_phone_number")
