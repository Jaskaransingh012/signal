"""Initialize or upgrade the configured database for a release."""

import app.models  # noqa: F401
from app.core.database import initialize_sqlite_schema

if __name__ == "__main__":
    initialize_sqlite_schema()
