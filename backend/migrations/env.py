from alembic import context

import app.models  # noqa: F401
from app.core.database import Base, engine


def migrate(connection):
    # SQLAlchemy's SQLite reflection omits the action on an inline REFERENCES
    # clause added by ALTER TABLE. Only mask that diff after checking the real FK.
    def include_object(obj, name, type_, reflected, compare_to):
        if not (
            connection.dialect.name == "sqlite"
            and type_ == "foreign_key_constraint"
            and obj.table.name == "messages"
            and tuple(obj.column_keys) == ("reply_to_message_id",)
        ):
            return True
        return not any(
            row[2:5] == ("messages", "reply_to_message_id", "id")
            and row[6] == "SET NULL"
            for row in connection.exec_driver_sql("PRAGMA foreign_key_list(messages)")
        )

    context.configure(
        connection=connection,
        target_metadata=Base.metadata,
        include_object=include_object,
        render_as_batch=connection.dialect.name == "sqlite",
    )
    with context.begin_transaction():
        context.run_migrations()


existing = context.config.attributes.get("connection")
if existing is not None:
    migrate(existing)
else:
    with engine.connect() as connection:
        migrate(connection)
