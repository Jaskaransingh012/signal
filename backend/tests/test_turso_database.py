from unittest.mock import patch

import pytest
from sqlalchemy import create_engine, inspect
from sqlalchemy.engine import make_url

from app.core import database
from app.core.config import Settings
from app.core.database import database_engine


@pytest.mark.parametrize("scheme", ["libsql://", "https://", "sqlite+libsql://"])
def test_turso_url_ahead_of_local_setting(monkeypatch, scheme):
    monkeypatch.setenv("DATABASE_URL", "sqlite:///./signal.db")
    monkeypatch.setenv("TURSO_DATABASE_URL", scheme + "my-db-user.turso.io/")
    monkeypatch.setenv("TURSO_AUTH_TOKEN", "fixture-token")
    settings = Settings.from_env()
    assert settings.database_url == "sqlite+libsql://my-db-user.turso.io?secure=true"
    with patch("app.core.database.create_engine", wraps=create_engine) as create:
        engine = database_engine(settings.database_url, settings.turso_auth_token)
        engine.dispose()
        assert create.call_args.args == (settings.database_url,)
        assert create.call_args.kwargs["connect_args"]["auth_token"] == "fixture-token"


def test_turso_alias_requires_token(monkeypatch):
    monkeypatch.setenv("DATABASE_URL", "libsql://my-db-user.turso.io")
    monkeypatch.setenv("TURSO_DATABASE_URL", "")
    monkeypatch.setenv("TURSO_AUTH_TOKEN", "")
    with pytest.raises(RuntimeError, match="TURSO_AUTH_TOKEN"):
        Settings.from_env()


def test_local_sqlite_without_turso(monkeypatch):
    monkeypatch.setenv("TURSO_DATABASE_URL", "")
    monkeypatch.setenv("TURSO_AUTH_TOKEN", "")
    monkeypatch.setenv("DATABASE_URL", "")
    settings = Settings.from_env()
    assert settings.database_url == "sqlite:///./signal.db"
    assert make_url(settings.database_url).drivername == "sqlite"


def test_libsql_driver_creates_schema_and_reopens_it(monkeypatch, tmp_path):
    engine = database_engine(f"sqlite+libsql:///{tmp_path / 'libsql.db'}")
    monkeypatch.setattr(database, "engine", engine)
    try:
        database.initialize_sqlite_schema()
        database.initialize_sqlite_schema()
        with engine.connect() as connection:
            assert set(inspect(connection).get_table_names()) == {
                "alembic_version",
                *database.Base.metadata.tables,
            }
            assert connection.exec_driver_sql("PRAGMA foreign_keys").scalar() == 1
    finally:
        engine.dispose()
