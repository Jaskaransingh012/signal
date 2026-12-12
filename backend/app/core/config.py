import os
import secrets
from pathlib import Path
from urllib.parse import urlsplit

from dotenv import load_dotenv

load_dotenv(Path(__file__).resolve().parents[2] / ".env", override=False)

ENVIRONMENT = os.getenv("ENVIRONMENT", "development")
if ENVIRONMENT not in {"development", "production", "test"}:
    raise RuntimeError("Invalid ENVIRONMENT")
PRODUCTION = ENVIRONMENT == "production"
DATABASE_URL = os.getenv("DATABASE_URL", "sqlite:///./messenger.db")
ALLOWED_ORIGINS = [
    s.strip()
    for s in os.getenv("ALLOWED_ORIGINS", "http://localhost:3000").split(",")
    if s.strip()
]
if not ALLOWED_ORIGINS:
    raise RuntimeError("Configure at least one allowed origin")
for origin in ALLOWED_ORIGINS:
    parsed = urlsplit(origin)
    if (
        not parsed.hostname
        or parsed.username
        or "*" in origin
        or parsed.scheme not in ("http", "https")
        or origin != f"{parsed.scheme}://{parsed.netloc}"
        or (PRODUCTION and parsed.scheme != "https")
    ):
        raise RuntimeError("Configure explicit frontend origins (HTTPS in production)")
if PRODUCTION and not DATABASE_URL.startswith("postgresql+psycopg://"):
    raise RuntimeError("Production requires a PostgreSQL DATABASE_URL using psycopg")


mode = os.getenv("DEMO_MODE", "true").lower()
if mode not in {"true", "false"}:
    raise RuntimeError("DEMO_MODE must be true or false")
DEMO_MODE = mode == "true"
SECRET_KEY = os.getenv("SECRET_KEY") or ""
if not SECRET_KEY and not PRODUCTION and DEMO_MODE:
    SECRET_KEY = secrets.token_urlsafe(48)
if len(SECRET_KEY.encode()) < 32:
    raise RuntimeError("Supply a random SECRET_KEY of at least 32 bytes")
OTP_DELIVERY_URL = os.getenv("OTP_DELIVERY_URL", "")
OTP_DELIVERY_TOKEN = os.getenv("OTP_DELIVERY_TOKEN", "")

UPLOAD_DIR = Path(
    os.getenv("UPLOAD_DIR", str(Path(__file__).resolve().parents[2] / "uploads"))
).resolve()


MAX_GROUP_CALL_PARTICIPANTS = int(os.getenv("MAX_GROUP_CALL_PARTICIPANTS", "6"))
if not 1 <= MAX_GROUP_CALL_PARTICIPANTS <= 51:
    raise RuntimeError("MAX_GROUP_CALL_PARTICIPANTS must be between 1 and 51")
