import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy.engine import Connection, Engine

from app.models import MessageReaction


def upgrade_message_schema(connection: Connection) -> None:
    inspector = sa.inspect(connection)
    ops = Operations(MigrationContext.configure(connection))
    if "disappearing_timer_seconds" not in {
        col["name"] for col in inspector.get_columns("conversations")
    }:
        ops.add_column(
            "conversations", sa.Column("disappearing_timer_seconds", sa.Integer)
        )
    columns = {col["name"] for col in inspector.get_columns("messages")}
    if "reply_to_message_id" not in columns:
        if connection.dialect.name == "sqlite":
            connection.exec_driver_sql(
                "ALTER TABLE messages ADD COLUMN reply_to_message_id VARCHAR "
                "REFERENCES messages(id) ON DELETE SET NULL"
            )
        else:
            ops.add_column("messages", sa.Column("reply_to_message_id", sa.String()))
            ops.create_foreign_key(
                "fk_messages_reply_to",
                "messages",
                "messages",
                ["reply_to_message_id"],
                ["id"],
                ondelete="SET NULL",
            )
        ops.create_index(
            "ix_messages_reply_to_message_id", "messages", ["reply_to_message_id"]
        )
    if "is_reply" not in columns:
        ops.add_column(
            "messages",
            sa.Column(
                "is_reply", sa.Boolean, nullable=False, server_default=sa.false()
            ),
        )
    if "expires_at" not in columns:
        ops.add_column("messages", sa.Column("expires_at", sa.DateTime(timezone=True)))
        ops.create_index("ix_messages_expires_at", "messages", ["expires_at"])
    receipt_fk = next(
        fk
        for fk in inspector.get_foreign_keys("message_receipts")
        if fk["constrained_columns"] == ["message_id"]
    )
    if receipt_fk["options"].get("ondelete") != "CASCADE":
        naming = {"fk": "fk_%(table_name)s_%(column_0_name)s_%(referred_table_name)s"}
        table = sa.Table(
            "message_receipts",
            sa.MetaData(naming_convention=naming),
            autoload_with=connection,
        )
        with ops.batch_alter_table("message_receipts", copy_from=table) as batch:
            batch.drop_constraint(
                receipt_fk["name"] or "fk_message_receipts_message_id_messages",
                type_="foreignkey",
            )
            batch.create_foreign_key(
                "fk_message_receipts_message_id_messages",
                "messages",
                ["message_id"],
                ["id"],
                ondelete="CASCADE",
            )
    MessageReaction.__table__.create(connection, checkfirst=True)


def ensure_sqlite_message_schema(engine: Engine) -> None:
    if engine.dialect.name != "sqlite":
        return
    with engine.begin() as connection:
        if sa.inspect(connection).has_table("message_reactions"):
            return
        connection.exec_driver_sql("BEGIN IMMEDIATE")
        upgrade_message_schema(connection)
