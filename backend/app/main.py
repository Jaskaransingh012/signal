import asyncio
from contextlib import asynccontextmanager, suppress

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError, SQLAlchemyError

from app.core.config import ALLOWED_ORIGINS, DEMO_MODE, PRODUCTION, UPLOAD_DIR
from app.core.database import SessionLocal, engine
from app.core.group_call_schema import ensure_sqlite_call_schema
from app.core.logging_filters import configure_logs
from app.core.message_schema import ensure_sqlite_message_schema
from app.core.rate_limit import allowed
from app.core.seed import seed, seed_calls, seed_media
from app.models import User
from app.routers import auth, calls, contacts, conversations, messages, ws
from app.services.call_manager import recover_calls
from app.services.expiration_worker import expiration_worker


@asynccontextmanager
async def lifespan(_: FastAPI):
    configure_logs()
    ensure_sqlite_call_schema(engine)
    ensure_sqlite_message_schema(engine)
    UPLOAD_DIR.mkdir(parents=True, exist_ok=True, mode=0o700)
    with SessionLocal.begin() as db:
        db.execute(update(User).where(User.is_online.is_(True)).values(is_online=False))
    with SessionLocal() as db:
        recover_calls(db)
        seed(db)
        if DEMO_MODE:
            seed_calls(db)
            seed_media(db, UPLOAD_DIR)
    worker = asyncio.create_task(expiration_worker())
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
)


@app.exception_handler(RequestValidationError)
async def invalid_input(request, exc):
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
            11 * 1024 * 1024 if request.url.path.endswith("/messages/media") else 32768
        )
        if (
            "transfer-encoding" in request.headers
            or not length.isdigit()
            or len(length) > 9
            or int(length) > limit
        ):
            return JSONResponse({"detail": "A bounded request body is required"}, 413)
    ip = request.client.host if request.client else "unknown"
    if request.url.path.startswith("/api/") and (
        not allowed("api", ip, 300)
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
    expose_headers=["Retry-After"],
    allow_methods=["GET", "POST", "PATCH", "DELETE"],
    allow_headers=["Content-Type", "Authorization"],
)
for router in (
    auth.router,
    calls.router,
    contacts.router,
    conversations.router,
    messages.router,
    ws.router,
):
    app.include_router(router)
app.include_router(messages.attachments_router)


@app.get("/health")
def health():
    return {"status": "ok"}


@app.get("/ready")
def ready():
    with SessionLocal() as db:
        db.execute(select(User.id).limit(1))
    return {"status": "ready"}


@app.middleware("http")
async def security_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers.setdefault("Cache-Control", "no-store")
    response.headers.update(
        {
            "X-Content-Type-Options": "nosniff",
            "X-Frame-Options": "DENY",
            "Referrer-Policy": "strict-origin-when-cross-origin",
        }
    )
    return response
