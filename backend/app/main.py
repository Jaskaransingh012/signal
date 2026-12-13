import asyncio
import logging
from contextlib import asynccontextmanager, suppress
from tempfile import TemporaryFile
from time import perf_counter
from uuid import uuid4

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy import inspect, text
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from starlette.concurrency import run_in_threadpool

from app.core.config import (
    ALLOWED_ORIGINS,
    MAX_VOICE_BYTES,
    PRODUCTION,
    UPLOAD_DIR,
    settings,
)
from app.core.database import (
    engine,
    ensure_database_schema,
    missing_database_tables,
)
from app.core.group_call_schema import ensure_sqlite_call_schema
from app.core.logging import configure_logs, request_id_context
from app.core.message_schema import ensure_sqlite_message_schema
from app.core.rate_limit import allowed, client_ip
from app.routers import (
    auth,
    calls,
    contacts,
    conversations,
    keys,
    messages,
    stories,
    ws,
)
from app.services.expiration_worker import expiration_worker
from app.routers.ws import MAX_FRAME_SIZE
from app.services.storage_service import get_s3_storage


@asynccontextmanager
async def lifespan(_: FastAPI):
    configure_logs()
    if not PRODUCTION and engine.dialect.driver == "pysqlite":
        versioned = await run_in_threadpool(
            inspect(engine).has_table, "alembic_version"
        )
        if not versioned:
            await run_in_threadpool(ensure_sqlite_call_schema, engine)
            await run_in_threadpool(ensure_sqlite_message_schema, engine)
    await run_in_threadpool(ensure_database_schema, engine)
    if not PRODUCTION or settings.media_storage in {"database", "s3"}:
        UPLOAD_DIR.mkdir(parents=True, exist_ok=True, mode=0o700)
    if not storage_ready():
        raise RuntimeError("UPLOAD_DIR must exist and be writable")
    worker = asyncio.create_task(expiration_worker())
    logger.info("Application ready", extra={"event_name": "startup"})
    try:
        yield
    finally:
        worker.cancel()
        with suppress(asyncio.CancelledError):
            await worker
        engine.dispose()


app = FastAPI(
    title="Messenger",
    lifespan=lifespan,
    openapi_url=None if PRODUCTION else "/openapi.json",
    docs_url=None if PRODUCTION else "/docs",
    redoc_url=None if PRODUCTION else "/redoc",
)
logger = logging.getLogger(__name__)


@app.exception_handler(RequestValidationError)
async def invalid_input(request, exc):
    if request.url.path.endswith("/demo-otp/request"):
        return JSONResponse(
            {"detail": "Enter an international phone number with its country code."},
            400,
        )
    if request.url.path.endswith(
        (
            "/request-otp",
            "/verify-otp",
            "/verify-pin",
            "/pin",
            "/complete-profile",
            "/refresh",
        )
    ):
        return JSONResponse(
            {"detail": "Invalid input. Check the identifier, code or PIN."}, 400
        )
    return JSONResponse(
        {"detail": "Invalid request. Check the fields and try again."}, 422
    )


@app.exception_handler(IntegrityError)
async def conflict(request, exc):
    return JSONResponse(
        {"detail": "Record already exists or conflicts with another change."}, 409
    )


@app.exception_handler(SQLAlchemyError)
async def database_error(request, exc):
    return JSONResponse({"detail": "Service temporarily unavailable"}, 503)


@app.middleware("http")
async def guard(request: Request, call_next):
    if request.method in {"POST", "PATCH", "DELETE", "PUT"}:
        if (
            "origin" in request.headers
            and request.headers["origin"] not in ALLOWED_ORIGINS
        ):
            return JSONResponse({"detail": "Untrusted origin"}, 403)
        length = request.headers.get("content-length", "0")
        limit = (
            max(settings.max_file_size_mb * 1024 * 1024, MAX_VOICE_BYTES) + 1024 * 1024
            if request.url.path.endswith("/messages/media")
            or request.url.path == "/api/stories"
            else MAX_FRAME_SIZE
            if request.url.path.startswith("/api/realtime/connections/")
            else 32768
        )
        if (
            "transfer-encoding" in request.headers
            or not length.isdigit()
            or len(length) > 9
            or int(length) > limit
        ):
            return JSONResponse({"detail": "A bounded request body is required"}, 413)
    ip = client_ip(request)
    if request.url.path.startswith("/api/") and (
        not allowed(
            "realtime-api" if request.url.path.startswith("/api/realtime/") else "api",
            ip,
            1800 if request.url.path.startswith("/api/realtime/") else 300,
        )
        or (
            request.url.path.rstrip("/") in {"/api/auth/register", "/api/auth/login"}
            and not allowed("auth", ip, 12)
        )
    ):
        return JSONResponse(
            {"detail": "Too many requests. Try again in a minute."},
            429,
            headers={"Retry-After": "60"},
        )
    response = await call_next(request)
    return response


app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=False,
    expose_headers=["Retry-After", "X-Request-ID"],
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
    allow_headers=["Content-Type", "Authorization"],
)
for router in (
    auth.router,
    calls.router,
    contacts.router,
    conversations.router,
    messages.router,
    keys.router,
    stories.router,
    ws.router,
):
    app.include_router(router)
app.include_router(messages.attachments_router)


def storage_ready() -> bool:
    try:
        with TemporaryFile(dir=UPLOAD_DIR) as probe:
            probe.write(b"ok")
            probe.flush()
        return True
    except OSError:
        return False


@app.get("/health")
@app.get("/ready")
def health():
    missing = None
    try:
        with engine.connect() as connection:
            connection.execute(text("SELECT 1"))
            missing = missing_database_tables(connection)
        db = "missing_tables" if missing else "ok"
    except SQLAlchemyError:
        db = "unavailable"
    disk_ready = storage_ready()
    remote_ready = settings.media_storage != "s3" or get_s3_storage().check_health()
    storage = "ok" if disk_ready and remote_ready else "unavailable"
    ready = db == storage == "ok"
    return JSONResponse(
        {
            "status": "ok" if ready else "degraded",
            "db": db,
            "storage": storage,
            "missing_tables": missing,
        },
        status_code=200 if ready else 503,
    )


@app.middleware("http")
async def security_headers(request: Request, call_next):
    request_id = uuid4().hex
    token = request_id_context.set(request_id)
    start = perf_counter()
    try:
        try:
            response = await call_next(request)
        except Exception:
            logger.exception(
                "HTTP request failed", extra={"event_name": "http_failure"}
            )
            response = JSONResponse(
                {"detail": "Internal server error", "request_id": request_id},
                status_code=500,
            )
            origin = request.headers.get("origin")
            if origin in ALLOWED_ORIGINS:
                response.headers["Access-Control-Allow-Origin"] = origin
                response.headers["Access-Control-Expose-Headers"] = "X-Request-ID"
                response.headers["Vary"] = "Origin"
        logger.info(
            "HTTP request",
            extra={
                "event_name": "http_request",
                "status_code": response.status_code,
                "duration_ms": round((perf_counter() - start) * 1000),
            },
        )
    finally:
        request_id_context.reset(token)
    response.headers.setdefault("Cache-Control", "no-store")
    response.headers.update(
        {
            "X-Content-Type-Options": "nosniff",
            "X-Frame-Options": "DENY",
            "Referrer-Policy": "strict-origin-when-cross-origin",
            "Permissions-Policy": "camera=(self), microphone=(self), geolocation=()",
            "X-Request-ID": request_id,
        }
    )
    if PRODUCTION:
        response.headers["Strict-Transport-Security"] = (
            "max-age=31536000; includeSubDomains"
        )
    return response
