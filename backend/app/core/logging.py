import json
import logging
from contextvars import ContextVar
from datetime import UTC, datetime

request_id_context: ContextVar[str | None] = ContextVar("request_id", default=None)


class SafeJSONFormatter(logging.Formatter):
    """Output an allowlisted schema and omit arbitrary messages, URLs and tracebacks."""

    def format(self, record: logging.LogRecord) -> str:
        payload = {
            "timestamp": datetime.fromtimestamp(record.created, UTC).isoformat(),
            "level": record.levelname,
            "logger": record.name,
            "event": "runtime_log",
        }
        if record.name.startswith("app."):
            event = getattr(record, "event_name", None)
            if event in {
                "http_request",
                "http_failure",
                "startup",
                "otp_provider_failure",
                "otp_console_delivery_suppressed",
            }:
                payload["event"] = event
            for field in ("status_code", "duration_ms"):
                value = getattr(record, field, None)
                if type(value) is int:
                    payload[field] = value
        if request_id := request_id_context.get():
            payload["request_id"] = request_id
        if record.exc_info and record.exc_info[0]:
            payload["exception_type"] = record.exc_info[0].__name__
        return json.dumps(payload, separators=(",", ":"))


def configure_logs() -> None:
    handler = logging.StreamHandler()
    handler.setFormatter(SafeJSONFormatter())
    for name in ("app", "uvicorn", "uvicorn.error", "uvicorn.access", "uvicorn.asgi"):
        logger = logging.getLogger(name)
        logger.handlers[:] = [handler]
        logger.setLevel(logging.INFO)
        logger.propagate = False
    for name in ("httpx", "httpcore", "sqlalchemy.engine"):
        logger = logging.getLogger(name)
        logger.handlers[:] = [handler]
        logger.propagate = False
        logger.setLevel(logging.WARNING)
