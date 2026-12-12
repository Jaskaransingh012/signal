from alembic import context

import app.models  # noqa: F401
from app.core.database import Base, engine


def migrate(connection):
    context.configure(connection=connection, target_metadata=Base.metadata)
    with context.begin_transaction():
        context.run_migrations()


existing = context.config.attributes.get("connection")
if existing is not None:
    migrate(existing)
else:
    with engine.connect() as connection:
        migrate(connection)
