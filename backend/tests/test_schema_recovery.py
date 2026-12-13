import sqlite3

import pytest
from sqlalchemy import inspect, select
from sqlalchemy.orm import Session

from app.core.database import Base, database_engine, engine, ensure_database_schema
from app.models import Story, StoryView, User, now


@pytest.mark.parametrize("driver", ["sqlite", "sqlite+libsql"])
def test_recreates_stories_and_removes_only_orphaned_views(tmp_path, driver):
    path = tmp_path / "recovery.db"
    db_engine = database_engine(f"{driver}:///{path}")
    try:
        ensure_database_schema(db_engine)
        with Session(db_engine) as db, db.begin():
            author = User(
                username="author",
                display_name="Author",
                avatar_initials="A",
                password_hash="!",
            )
            viewer = User(
                username="viewer",
                display_name="Viewer",
                avatar_initials="V",
                password_hash="!",
            )
            db.add_all([author, viewer])
            db.flush()
            story = Story(
                author_id=author.id,
                story_type="text",
                text_content="test",
                expires_at=now(),
            )
            db.add(story)
            db.flush()
            db.add(StoryView(story_id=story.id, viewer_id=viewer.id))
        db_engine.dispose()

        # Simulate an administrative drop on a connection with FK checks disabled.
        with sqlite3.connect(path, autocommit=True) as raw:
            raw.execute("PRAGMA foreign_keys=OFF")
            raw.execute("DROP TABLE stories")
            assert raw.execute("SELECT count(*) FROM story_views").fetchone()[0] == 1

        ensure_database_schema(db_engine)
        assert set(Base.metadata.tables) <= set(inspect(db_engine).get_table_names())
        with Session(db_engine) as db:
            assert db.scalars(select(StoryView)).all() == []
            assert len(db.scalars(select(User)).all()) == 2
            assert (
                db.connection().exec_driver_sql("PRAGMA foreign_key_check").first()
                is None
            )
    finally:
        db_engine.dispose()


def test_health_reports_dropped_table_and_recovery(client):
    with engine.begin() as connection:
        connection.exec_driver_sql("DROP TABLE message_reactions")
    try:
        response = client.get("/health")
        assert response.status_code == 503
        assert response.json()["missing_tables"] == ["message_reactions"]
    finally:
        ensure_database_schema(engine)
    response = client.get("/health")
    assert response.status_code == 200
    assert response.json()["missing_tables"] == []


def test_completes_empty_partial_cloud_schema_with_missing_revision(tmp_path):
    db_engine = database_engine(f"sqlite+libsql:///{tmp_path / 'partial.db'}")
    try:
        ensure_database_schema(db_engine)
        with db_engine.begin() as connection:
            connection.exec_driver_sql("DELETE FROM alembic_version")
            connection.exec_driver_sql("DROP TABLE stories")
        ensure_database_schema(db_engine)
        with db_engine.connect() as connection:
            assert (
                len(
                    connection.exec_driver_sql(
                        "SELECT version_num FROM alembic_version"
                    ).all()
                )
                == 1
            )
            assert "stories" in inspect(connection).get_table_names()
    finally:
        db_engine.dispose()
