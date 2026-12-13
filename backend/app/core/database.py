import logging
from collections.abc import Generator

from alembic import command
from alembic.config import Config
from alembic.migration import MigrationContext
from sqlalchemy import create_engine, event, inspect, select
from sqlalchemy.engine import Connection, Engine
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from app.core.config import BACKEND, DATABASE_URL, settings


def database_engine(url: str, token: str | None = None):
    remote = token is not None
    engine = create_engine(
        url,
        pool_pre_ping=True,
        hide_parameters=True,
        connect_args={"auth_token": token, "check_same_thread": False}
        if remote
        else {"check_same_thread": False},
    )

    @event.listens_for(engine, "connect")
    def configure_sqlite(connection, _record):
        cursor = connection.cursor()
        try:
            cursor.execute("PRAGMA foreign_keys=ON")
            if not remote:
                cursor.execute("PRAGMA busy_timeout=5000")
                cursor.execute("PRAGMA journal_mode=WAL")
                cursor.execute("PRAGMA synchronous=NORMAL")
        finally:
            cursor.close()

    return engine


engine = database_engine(DATABASE_URL, settings.turso_auth_token)


SessionLocal = sessionmaker(bind=engine, expire_on_commit=False)


class Base(DeclarativeBase):
    pass


logger = logging.getLogger(__name__)


def missing_database_tables(connection: Connection) -> list[str]:
    from app import models  # noqa: F401 - register all model metadata

    return sorted(
        set(Base.metadata.tables) - set(inspect(connection).get_table_names())
    )


def repair_orphans(connection: Connection) -> None:
    # Dropping a parent with foreign-key enforcement disabled can strand
    # descendants. Defer checks until the entire graph has been repaired.
    connection.exec_driver_sql("PRAGMA defer_foreign_keys=ON")
    for _ in range(len(Base.metadata.tables)):
        if connection.exec_driver_sql("PRAGMA foreign_key_check").first() is None:
            return
        for child in reversed(Base.metadata.sorted_tables):
            for foreign in child.foreign_key_constraints:
                parent = foreign.referred_table.alias()
                missing_parent = ~(
                    select(1)
                    .select_from(parent)
                    .where(
                        *(
                            parent.c[item.column.key] == item.parent
                            for item in foreign.elements
                        )
                    )
                    .correlate(child)
                    .exists()
                )
                orphan = [item.parent.is_not(None) for item in foreign.elements]
                if (foreign.ondelete or "").upper() == "SET NULL":
                    statement = child.update().values(
                        {item.parent: None for item in foreign.elements}
                    )
                else:
                    statement = child.delete()
                connection.execute(statement.where(*orphan, missing_parent))
    if connection.exec_driver_sql("PRAGMA foreign_key_check").first() is not None:
        raise RuntimeError("Database recovery could not reconcile foreign keys")


def ensure_database_schema(target: Engine) -> None:
    from app import models  # noqa: F401 - register all model metadata

    with target.begin() as connection:
        connection.exec_driver_sql("BEGIN IMMEDIATE")
        tables = set(inspect(connection).get_table_names())
        config = Config(str(BACKEND / "alembic.ini"))
        config.attributes["connection"] = connection
        versioned = "alembic_version" in tables and bool(
            MigrationContext.configure(connection).get_current_heads()
        )
        bootstrap = not tables
        if versioned:
            command.upgrade(config, "head")
        elif tables and (
            target.dialect.driver == "libsql" or "alembic_version" in tables
        ):
            # An empty or partially created cloud schema can be completed after
            # confirming it contains no app rows and matches the current model.
            inspector = inspect(connection)
            for name in sorted(tables - {"alembic_version"}):
                table = Base.metadata.tables.get(name)
                if table is None or {
                    column["name"] for column in inspector.get_columns(name)
                } != set(table.c.keys()):
                    raise RuntimeError("Unversioned database has an incompatible table")
                if connection.scalar(select(1).select_from(table).limit(1)) is not None:
                    raise RuntimeError(
                        "Unversioned database contains data; schema adoption requires verification"
                    )
            bootstrap = True
        elif "messages" in tables:
            columns = {
                item["name"] for item in inspect(connection).get_columns("messages")
            }
            for column, declaration in (
                ("is_encrypted", "BOOLEAN DEFAULT 0 NOT NULL"),
                ("encryption_metadata", "TEXT"),
                ("story_reply_preview", "TEXT"),
            ):
                if column not in columns:
                    connection.exec_driver_sql(
                        f"ALTER TABLE messages ADD COLUMN {column} {declaration}"
                    )
        missing = missing_database_tables(connection)
        if missing and tables:
            logger.warning("Recreating missing database tables: %s", ", ".join(missing))
        Base.metadata.create_all(bind=connection)
        remaining = missing_database_tables(connection)
        if remaining:
            raise RuntimeError(
                "Database schema is missing tables: " + ", ".join(remaining)
            )
        if (
            tables
            and connection.exec_driver_sql("PRAGMA foreign_key_check").first()
            is not None
        ):
            logger.warning("Repairing orphaned database references")
            repair_orphans(connection)
        if bootstrap:
            command.stamp(config, "head")


def initialize_sqlite_schema() -> None:
    ensure_database_schema(engine)


def get_db() -> Generator[Session, None, None]:
    with SessionLocal() as db:
        yield db
