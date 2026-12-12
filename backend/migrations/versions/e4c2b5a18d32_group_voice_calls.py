"""Add group call scope and participant history."""

import sqlalchemy as sa
from alembic import op

from app.core.group_call_schema import upgrade_group_call_schema

revision = "e4c2b5a18d32"
down_revision = "91ca11a8d61f"
branch_labels = None
depends_on = None


def upgrade() -> None:
    upgrade_group_call_schema(op.get_bind())


def downgrade() -> None:
    connection = op.get_bind()
    if connection.execute(
        sa.text("SELECT 1 FROM call_logs WHERE is_group LIMIT 1")
    ).first():
        raise RuntimeError("Downgrade would discard group call history")
    op.drop_table("call_participants")
    table = sa.Table("call_logs", sa.MetaData(), autoload_with=connection)
    with op.batch_alter_table("call_logs", copy_from=table) as batch:
        batch.drop_constraint("ck_call_logs_scope", type_="check")
        batch.drop_column("is_group")
        batch.alter_column("callee_id", existing_type=sa.String(), nullable=False)
