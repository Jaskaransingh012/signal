from collections import deque
from ipaddress import ip_address
from math import ceil
from threading import Lock
from time import monotonic

from fastapi import HTTPException, Request, WebSocket

from app.core.config import settings


class SlidingWindow:
    def __init__(self, clock=monotonic, window=60, capacity=10000):
        self.clock = clock
        self.window = window
        self.capacity = capacity
        self.lock = Lock()
        self.entries = {}
        self.cleanup_at = 0

    def clear(self):
        with self.lock:
            self.entries.clear()

    def retry_after(self, key, limit):
        with self.lock:
            current = self.clock()
            cutoff = current - self.window
            if current >= self.cleanup_at:
                self.entries = {k: v for k, v in self.entries.items() if v[-1] > cutoff}
                self.cleanup_at = current + 10
            if len(self.entries) >= self.capacity and key not in self.entries:
                return 10
            events = self.entries.setdefault(key, deque())
            while events and events[0] <= cutoff:
                events.popleft()
            if len(events) >= limit:
                return max(1, ceil(events[0] - cutoff))
            events.append(current)
            return 0

    def check(self, request: Request, scope: str, limit: int, identifier: str = ""):
        wait = self.retry_after((scope, client_ip(request), identifier), limit)
        if wait:
            raise HTTPException(
                429,
                f"Too many attempts. Try again in {wait} seconds.",
                headers={"Retry-After": str(wait)},
            )


def client_ip(request: Request | WebSocket) -> str:
    peer = request.client.host if request.client else "unknown"
    if not settings.trusted_proxies:
        return peer

    def normalized(value):
        address = ip_address(value)
        return getattr(address, "ipv4_mapped", None) or address

    def trusted(address):
        return any(address in network for network in settings.trusted_proxies)

    values = request.headers.getlist("x-forwarded-for")
    if not values or sum(map(len, values)) > 2048:
        return peer
    try:
        if not trusted(normalized(peer)):
            return peer
        chain = [
            normalized(part.strip()) for value in values for part in value.split(",")
        ]
    except ValueError:
        return peer
    # Proxies append hops on the right. Stop before reaching caller-controlled entries.
    return next((str(hop) for hop in reversed(chain) if not trusted(hop)), peer)


limiter = SlidingWindow()


def get_limiter():
    return limiter


def allowed(scope, key, limit):
    return not limiter.retry_after((scope, key), limit)
