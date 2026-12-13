"""Upgrade a production database, including the original unversioned schema."""

from alembic import command
from alembic.autogenerate import compare_metadata
from alembic.config import Config
from alembic.migration import MigrationContext
from sqlalchemy import inspect

import app.models  # noqa: F401
from app.core.config import BACKEND
from app.core.database import Base, engine

LEGACY_REVISION = "6fc64c11b828"
NEW_TABLES = {"user_key_bundles", "one_time_pre_keys", "stories", "story_views"}
NEW_MESSAGE_COLUMNS = {"is_encrypted", "encryption_metadata", "story_reply_preview"}


def legacy_schema_matches(connection):
    inspector = inspect(connection)
    if set(inspector.get_table_names()) - {"alembic_version"} != (
        set(Base.metadata.tables) - NEW_TABLES
    ):
        return False
    if any(
        column["name"] == "demo_phone_number"
        for column in inspector.get_columns("users")
    ):
        return False

    def include_object(obj, name, type_, reflected, compare_to):
        if type_ == "table" and name in NEW_TABLES:
            return False
        if (
            type_ == "column"
            and obj.table.name == "messages"
            and name in NEW_MESSAGE_COLUMNS
        ):
            return False
        if type_ not in ("column", "index") or obj.table.name != "users":
            return True
        return name not in {"demo_phone_number", "ix_users_demo_phone_number"}

    def compare_type(context, reflected, model, reflected_type, model_type):
        if model.table.name == "message_attachments" and model.name == "storage_key":
            return getattr(reflected_type, "length", None) != 48
        return None

    context = MigrationContext.configure(
        connection,
        opts={"include_object": include_object, "compare_type": compare_type},
    )
    return not compare_metadata(context, Base.metadata)


def upgrade():
    config = Config(str(BACKEND / "alembic.ini"))
    with engine.begin() as connection:
        if connection.dialect.name == "postgresql":
            connection.exec_driver_sql(
                "SELECT pg_advisory_xact_lock(hashtext('signal-schema-migrations'))"
            )
        config.attributes["connection"] = connection
        tables = set(inspect(connection).get_table_names()) - {"alembic_version"}
        current = MigrationContext.configure(connection).get_current_heads()
        if tables and not current:
            if not legacy_schema_matches(connection):
                raise RuntimeError(
                    "The unversioned database does not match the original Signal schema"
                )
            command.stamp(config, LEGACY_REVISION)
        command.upgrade(config, "head")


if __name__ == "__main__":
    upgrade()
