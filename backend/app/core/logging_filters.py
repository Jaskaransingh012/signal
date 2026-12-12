"""Redact query parameters before Uvicorn formats socket handshake logs."""

import logging
import re


class SocketQueryFilter(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        if record.args and isinstance(record.args, tuple):
            record.args = tuple(
                re.sub(r"/ws\?[^\s]*", "/ws?[redacted]", arg)
                if isinstance(arg, str)
                else arg
                for arg in record.args
            )
        if isinstance(record.msg, str) and "/ws?" in record.msg:
            record.msg = re.sub(r"/ws\?[^\s]*", "/ws?[redacted]", record.msg)
        return True


def configure_logs():
    for name in ("uvicorn.error", "uvicorn.access"):
        logger = logging.getLogger(name)
        if not any(isinstance(f, SocketQueryFilter) for f in logger.filters):
            logger.addFilter(SocketQueryFilter())
