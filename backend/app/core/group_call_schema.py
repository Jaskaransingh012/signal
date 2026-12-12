from pathlib import Path

import sqlalchemy as sa
from alembic import command
from alembic.config import Config
from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy.engine import Connection, Engine

SCOPE_CONSTRAINT = (
    "(is_group AND callee_id IS NULL) OR (NOT is_group AND callee_id IS NOT NULL)"
)


def upgrade_group_call_schema(connection: Connection) -> None:
    inspector = sa.inspect(connection)
    columns = {column["name"]: column for column in inspector.get_columns("call_logs")}
    has_scope = any(
        check["name"] == "ck_call_logs_scope"
        for check in inspector.get_check_constraints("call_logs")
    )
    if (
        "is_group" not in columns
        or not columns["callee_id"]["nullable"]
        or not has_scope
    ):
        ops = Operations(MigrationContext.configure(connection))
        # Supplying the reflected table explicitly preserves its existing unnamed checks.
        table = sa.Table("call_logs", sa.MetaData(), autoload_with=connection)
        with ops.batch_alter_table("call_logs", copy_from=table) as batch:
            if "is_group" not in columns:
                batch.add_column(
                    sa.Column(
                        "is_group",
                        sa.Boolean(),
                        server_default=sa.false(),
                        nullable=False,
                    )
                )
            if not columns["callee_id"]["nullable"]:
                batch.alter_column(
                    "callee_id", existing_type=sa.String(), nullable=True
                )
            if not has_scope:
                batch.create_check_constraint("ck_call_logs_scope", SCOPE_CONSTRAINT)
    if not inspector.has_table("call_participants"):
        ops = Operations(MigrationContext.configure(connection))
        ops.create_table(
            "call_participants",
            sa.Column("id", sa.String(36), primary_key=True),
            sa.Column(
                "call_id",
                sa.String(36),
                sa.ForeignKey("call_logs.id", ondelete="CASCADE"),
                nullable=False,
            ),
            sa.Column(
                "user_id", sa.String(), sa.ForeignKey("users.id"), nullable=False
            ),
            sa.Column("joined_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("left_at", sa.DateTime(timezone=True)),
            sa.Column("status", sa.String(10), nullable=False),
            sa.CheckConstraint("status IN ('joined','left','declined')"),
        )
        for column in ("call_id", "user_id"):
            ops.create_index(
                f"ix_call_participants_{column}", "call_participants", [column]
            )


def ensure_sqlite_call_schema(engine: Engine) -> None:
    if engine.dialect.name != "sqlite":
        return
    with engine.begin() as connection:
        inspector = sa.inspect(connection)
        tables = set(inspector.get_table_names())
        if "call_logs" in tables:
            columns = {
                column["name"]: column for column in inspector.get_columns("call_logs")
            }
            if (
                "is_group" in columns
                and columns["callee_id"]["nullable"]
                and "call_participants" in tables
                and any(
                    check["name"] == "ck_call_logs_scope"
                    for check in inspector.get_check_constraints("call_logs")
                )
            ):
                return
            connection.exec_driver_sql("BEGIN IMMEDIATE")
            upgrade_group_call_schema(connection)
        elif not tables or "alembic_version" in tables:
            connection.exec_driver_sql("BEGIN IMMEDIATE")
            config = Config(str(Path(__file__).resolve().parents[2] / "alembic.ini"))
            config.attributes["connection"] = connection
            command.upgrade(config, "head")
