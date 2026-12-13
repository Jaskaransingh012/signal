import os
import re
from dataclasses import dataclass
from email.utils import parseaddr
from ipaddress import ip_network
from pathlib import Path
from tempfile import gettempdir
from urllib.parse import urlsplit

from dotenv import load_dotenv
from sqlalchemy.engine import make_url
from sqlalchemy.exc import ArgumentError

BACKEND = Path(__file__).resolve().parents[2]
DEFAULT_DATABASE_URL = "sqlite:///./signal.db"
load_dotenv(BACKEND / ".env", override=False)


def required(name: str) -> str:
    value = os.getenv(name, "").strip()
    if not value:
        raise RuntimeError(f"{name} is required")
    return value


def csv(name: str, default: str = "") -> tuple[str, ...]:
    return tuple(
        part.strip() for part in os.getenv(name, default).split(",") if part.strip()
    )


def turso_engine_url(value: str) -> str:
    candidate = value if "://" in value else "libsql://" + value
    try:
        url = urlsplit(candidate)
        valid = (
            url.scheme in {"libsql", "https", "sqlite+libsql"}
            and url.hostname
            and not url.username
            and not url.password
            and url.port is None
            and not url.query
            and not url.fragment
            and not url.path.strip("/")
            and re.fullmatch(r"[a-zA-Z0-9.-]+", url.hostname)
        )
    except ValueError:
        valid = False
    if not valid:
        raise RuntimeError("TURSO_DATABASE_URL must contain a libSQL host")
    return f"sqlite+libsql://{url.hostname}?secure=true"


@dataclass(frozen=True, repr=False)
class Settings:
    app_env: str
    secret_key: str
    allowed_origins: tuple[str, ...]
    database_url: str
    turso_database_url: str | None
    turso_auth_token: str | None
    upload_dir: Path
    media_storage: str
    max_file_size_mb: int
    aws_s3_bucket: str
    aws_region: str
    aws_access_key_id: str
    aws_secret_access_key: str
    otp_provider: str
    otp_credentials: dict[str, str]
    turn_urls: tuple[str, ...]
    turn_username: str
    turn_credential: str
    turn_shared_secret: str
    trusted_proxies: tuple

    @classmethod
    def from_env(cls):
        env = os.getenv("APP_ENV", "production")
        if env not in {"production", "development", "test"}:
            raise RuntimeError("APP_ENV must be production, development or test")
        production = env == "production"
        key = required("SECRET_KEY")
        if (
            len(key) < 32
            or len(set(key)) < 12
            or any(key[period:] == key[:-period] for period in range(1, 17))
            or re.search(
                r"change.?me|placeholder|dev.secret|your.secret|example.secret",
                key,
                re.IGNORECASE,
            )
        ):
            raise RuntimeError(
                "SECRET_KEY must be randomly generated (openssl rand -hex 32)"
            )
        origins = csv("ALLOWED_ORIGINS", "" if production else "http://127.0.0.1:3000")
        if not origins:
            raise RuntimeError("ALLOWED_ORIGINS requires explicit frontend origins")
        deployment_host = os.getenv("VERCEL_URL", "")
        if os.getenv("VERCEL") == "1" and re.fullmatch(
            r"[a-z0-9-]+\.vercel\.app", deployment_host
        ):
            origins = (*origins, f"https://{deployment_host}")
        for origin in origins:
            try:
                url = urlsplit(origin)
                valid_port = url.port is None or url.port > 0
            except ValueError as exc:
                raise RuntimeError("Invalid ALLOWED_ORIGINS entry") from exc
            if (
                not url.hostname
                or not valid_port
                or url.username is not None
                or "*" in origin
                or url.scheme not in {"http", "https"}
                or origin != f"{url.scheme}://{url.netloc}"
                or any(char.isspace() for char in origin)
                or (production and url.scheme != "https")
            ):
                raise RuntimeError(
                    "ALLOWED_ORIGINS requires explicit HTTPS origins in production"
                )
        explicit_database = os.getenv("DATABASE_URL", "").strip()
        turso = os.getenv("TURSO_DATABASE_URL", "").strip() or None
        if not turso and explicit_database.startswith(
            ("libsql://", "sqlite+libsql://", "https://")
        ):
            turso = explicit_database
        auth_token = os.getenv("TURSO_AUTH_TOKEN", "").strip() or None
        on_vercel = os.getenv("VERCEL") == "1"
        if turso:
            if not auth_token:
                raise RuntimeError("TURSO_AUTH_TOKEN is required for Turso Cloud")
            database = turso_engine_url(turso)
        else:
            if production and (on_vercel or not explicit_database):
                raise RuntimeError(
                    "Configure Turso Cloud or an explicit persistent SQLite database"
                )
            database = explicit_database or DEFAULT_DATABASE_URL
            try:
                parsed = make_url(database)
            except ArgumentError:
                raise RuntimeError("Invalid DATABASE_URL") from None
            if parsed.drivername != "sqlite" or (
                production
                and (
                    not parsed.database
                    or parsed.database == ":memory:"
                    or parsed.query.get("mode") == "memory"
                )
            ):
                raise RuntimeError("DATABASE_URL must use SQLite or Turso Cloud")
        media_storage = os.getenv("MEDIA_STORAGE", "filesystem")
        if media_storage not in {"filesystem", "database", "s3"}:
            raise RuntimeError("MEDIA_STORAGE must be filesystem, database or s3")
        max_file_size_mb = int(os.getenv("MAX_FILE_SIZE_MB", "25"))
        if not 1 <= max_file_size_mb <= 100:
            raise RuntimeError("MAX_FILE_SIZE_MB must be between 1 and 100")
        bucket, region, access, secret = (
            required(f"SIGNAL_{name}" if on_vercel else name)
            if media_storage == "s3"
            else ""
            for name in (
                "AWS_S3_BUCKET",
                "AWS_REGION",
                "AWS_ACCESS_KEY_ID",
                "AWS_SECRET_ACCESS_KEY",
            )
        )
        upload = (
            required("UPLOAD_DIR")
            if production and media_storage == "filesystem"
            else os.getenv(
                "UPLOAD_DIR",
                str(Path(gettempdir()) / "signal-media")
                if media_storage in {"database", "s3"}
                else str(BACKEND / "uploads"),
            )
        )
        if production and not Path(upload).is_absolute():
            raise RuntimeError("UPLOAD_DIR must be absolute in production")
        provider = os.getenv("OTP_PROVIDER", "" if production else "console")
        fields = {
            "console": (),
            "demo": (),
            "resend": ("RESEND_API_KEY", "EMAIL_FROM"),
            "smtp": ("SMTP_HOST", "SMTP_USERNAME", "SMTP_PASSWORD", "EMAIL_FROM"),
        }
        if provider not in fields or (production and provider == "console"):
            raise RuntimeError(
                "OTP_PROVIDER must be demo, resend or smtp in production"
            )
        credentials = {name: required(name) for name in fields[provider]}
        if provider in {"resend", "smtp"}:
            sender = credentials["EMAIL_FROM"]
            if (
                any(char in sender for char in "\r\n")
                or "@" not in parseaddr(sender)[1]
            ):
                raise RuntimeError("EMAIL_FROM requires a valid sender address")
        if provider == "resend" and not re.fullmatch(
            r"re_[A-Za-z0-9_-]{12,}", credentials["RESEND_API_KEY"]
        ):
            raise RuntimeError("RESEND_API_KEY is invalid")
        if provider == "smtp":
            port = os.getenv("SMTP_PORT", "587")
            if not port.isdecimal() or not 1 <= int(port) <= 65535:
                raise RuntimeError("SMTP_PORT is invalid")
            credentials["SMTP_PORT"] = port
        urls = csv("TURN_URLS")
        username, credential, shared = (
            os.getenv(name, "")
            for name in ("TURN_USERNAME", "TURN_CREDENTIAL", "TURN_SHARED_SECRET")
        )
        if any(
            not re.fullmatch(r"turns?:[^\s/@?#]+(?:\?transport=(?:udp|tcp))?", url)
            for url in urls
        ):
            raise RuntimeError("TURN_URLS must contain credential-free TURN URIs")
        if (
            (urls and bool(shared) == bool(username and credential))
            or (not urls and (username or credential or shared))
            or bool(username) != bool(credential)
            or (shared and len(shared) < 32)
        ):
            raise RuntimeError(
                "Configure TURN_URLS with either a strong TURN_SHARED_SECRET or both static credentials"
            )
        trust = os.getenv("TRUST_PROXY_HEADERS", "false").lower()
        if trust not in {"true", "false"}:
            raise RuntimeError("TRUST_PROXY_HEADERS must be true or false")
        proxy_ranges = ()
        if trust == "true":
            try:
                proxy_ranges = tuple(
                    ip_network(value) for value in csv("TRUSTED_PROXY_CIDRS")
                )
            except ValueError:
                raise RuntimeError("Invalid TRUSTED_PROXY_CIDRS") from None
            if not proxy_ranges or any(not net.prefixlen for net in proxy_ranges):
                raise RuntimeError(
                    "Specify only trusted peer ranges in TRUSTED_PROXY_CIDRS"
                )
        return cls(
            env,
            key,
            origins,
            database,
            turso,
            auth_token,
            Path(upload).resolve(),
            media_storage,
            max_file_size_mb,
            bucket,
            region,
            access,
            secret,
            provider,
            credentials,
            urls,
            username,
            credential,
            shared,
            proxy_ranges,
        )


settings = Settings.from_env()
APP_ENV = settings.app_env
PRODUCTION = APP_ENV == "production"
SECRET_KEY = settings.secret_key
ALLOWED_ORIGINS = settings.allowed_origins
DATABASE_URL = settings.database_url
UPLOAD_DIR = settings.upload_dir
MAX_VOICE_BYTES = 10 * 1024 * 1024

MAX_GROUP_CALL_PARTICIPANTS = int(os.getenv("MAX_GROUP_CALL_PARTICIPANTS", "6"))
if not 1 <= MAX_GROUP_CALL_PARTICIPANTS <= 6:
    raise RuntimeError("MAX_GROUP_CALL_PARTICIPANTS must be between 1 and 6")

STORY_S3_PREFIX = os.getenv("STORY_S3_PREFIX", "stories")
if STORY_S3_PREFIX not in {"stories", "attachments/stories"}:
    raise RuntimeError("Invalid STORY_S3_PREFIX")
