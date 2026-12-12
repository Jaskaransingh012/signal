"""Browser fixture with a private filesystem inbox. Never imported by the deployed app."""

import hashlib
import os
from pathlib import Path

from app.core.config import APP_ENV, UPLOAD_DIR
from app.core.database import SessionLocal
from app.core.seed import seed, seed_calls, seed_media
from app.main import app
from app.services.otp_delivery import get_otp_delivery

from .otp_fixture import InMemoryTestOTPProvider

if APP_ENV != "test":
    raise RuntimeError("Browser fixture requires APP_ENV=test")
inbox = Path(os.environ["BROWSER_OTP_INBOX"])
inbox.mkdir(mode=0o700, exist_ok=True)


class FileOTPProvider(InMemoryTestOTPProvider):
    def send(self, identifier: str, code: str) -> None:
        key = hashlib.sha256(identifier.encode()).hexdigest()
        (inbox / key).write_text(code)


app.dependency_overrides[get_otp_delivery] = FileOTPProvider
with SessionLocal() as db:
    seed(db)
    seed_calls(db)
    seed_media(db, UPLOAD_DIR)
