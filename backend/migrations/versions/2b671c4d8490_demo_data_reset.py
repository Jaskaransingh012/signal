"""Allow a one-time, explicitly enabled production demo data reset."""

import os

from alembic import op

from app.core.database import Base

revision = "2b671c4d8490"
down_revision = "4f92ca71de03"
branch_labels = None
depends_on = None


def upgrade():
    if os.getenv("SIGNAL_RESET_DEMO_DATA") != revision:
        return

    connection = op.get_bind()
    if os.getenv("VERCEL_ENV") != "production" or connection.dialect.driver != "libsql":
        raise RuntimeError(
            "Demo data reset requires the Vercel production Turso database"
        )

    for table in reversed(Base.metadata.sorted_tables):
        connection.execute(table.delete())


def downgrade():
    pass
