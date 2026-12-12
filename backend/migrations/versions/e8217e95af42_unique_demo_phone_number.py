"""Keep at most one demo profile per mobile number."""

import sqlalchemy as sa
from alembic import op

revision = "e8217e95af42"
down_revision = "8da4d8417ce1"
branch_labels = None
depends_on = None


def upgrade():
    users = sa.table(
        "users",
        sa.column("id"),
        sa.column("created_at"),
        sa.column("phone_number"),
        sa.column("demo_phone_number"),
    )
    # Preserve profiles and conversations. Only the oldest profile keeps a duplicate number.
    ranked = (
        sa.select(
            users.c.id,
            sa.func.row_number()
            .over(
                partition_by=users.c.demo_phone_number,
                order_by=(users.c.created_at, users.c.id),
            )
            .label("position"),
        )
        .where(users.c.demo_phone_number.is_not(None))
        .subquery()
    )
    verified = users.alias("verified")
    op.execute(
        users.update()
        .where(
            sa.or_(
                users.c.id.in_(sa.select(ranked.c.id).where(ranked.c.position > 1)),
                sa.exists(
                    sa.select(1).where(
                        verified.c.phone_number == users.c.demo_phone_number
                    )
                ),
            )
        )
        .values(demo_phone_number=None)
    )
    op.drop_index("ix_users_demo_phone_number", table_name="users")
    op.create_index(
        "ix_users_demo_phone_number", "users", ["demo_phone_number"], unique=True
    )


def downgrade():
    op.drop_index("ix_users_demo_phone_number", table_name="users")
    op.create_index("ix_users_demo_phone_number", "users", ["demo_phone_number"])
