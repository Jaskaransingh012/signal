from collections.abc import Generator

from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, event, inspect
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


def initialize_sqlite_schema() -> None:
    with engine.begin() as connection:
        # Serialize schema initialization across concurrent startup processes.
        connection.exec_driver_sql("BEGIN IMMEDIATE")
        tables = set(inspect(connection).get_table_names())
        config = Config(str(BACKEND / "alembic.ini"))
        config.attributes["connection"] = connection
        if "alembic_version" in tables:
            command.upgrade(config, "head")
        elif tables and engine.dialect.driver == "libsql":
            raise RuntimeError("Cloud database has an unversioned schema")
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
        Base.metadata.create_all(bind=connection)
        if not tables:
            command.stamp(config, "head")


def get_db() -> Generator[Session, None, None]:
    with SessionLocal() as db:
        yield db
