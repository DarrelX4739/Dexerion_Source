"""Two immutable same-origin loopback pages for one navigation, no browser launcher."""
from __future__ import annotations

from contextlib import contextmanager
from dataclasses import dataclass
from hashlib import sha256
import hmac
import re
from secrets import token_hex
import socketserver
from threading import BoundedSemaphore, Lock, Thread
from time import monotonic, perf_counter_ns

import cloud_reading_fixture as article

FORMAT = "dexerion-owned-plain-navigation-fixture-v1"
PATH = re.compile(rb"/owned-navigation/([a-f0-9]{32})/([01])\Z")
FIELD = re.compile(rb"([A-Za-z0-9-]+):[ \t]*([\x20-\x7e]+|)\Z")
MAX_HEADER = 8192
MAX_SOCKETS = 16
HEADER_SECONDS = 1.0
WRITE_SECONDS = 1.0
CSP = ("default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; "
       "style-src 'unsafe-inline'; img-src data:; object-src 'none'").encode("ascii")
FAVICON = (b'<link rel="icon" type="image/png" href="data:image/png;base64,'
           b'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFklEQVR42mNQMNIkCTGMahjVMHw1AABdFHsBzcNiHwAAAABJRU5ErkJggg==">')
BODY_SHA = ("f47cce6ede3a37f3f34995f7d62e0f3bc8b4b12e8693aa5bef9b64f0d2dae2c8",
            "70c0c5391eb24de3ea1a0e31c3027d02af883e53851ca71ac44fd4e2298c14ae")
BLOCKED_HEADERS = frozenset((b"content-length", b"transfer-encoding", b"range", b"expect", b"upgrade",
                             b"if-match", b"if-none-match", b"if-range", b"if-modified-since",
                             b"if-unmodified-since", b"authorization", b"proxy-authorization",
                             b"cookie", b"referer"))
STATUS = {
    200: b"OK", 400: b"Bad Request", 404: b"Not Found",
    405: b"Method Not Allowed", 409: b"Conflict", 421: b"Misdirected Request",
}


class Hold(ValueError):
    pass


def need(ok, reason="plain_navigation_fixture_unverified"):
    if not ok:
        raise Hold(reason)


def bounded(x):
    return type(x) is int and 0 <= x < 2**63


def pinned_bodies():
    original = tuple(article.body(i) for i in (0, 1))
    need(tuple(sha256(b).hexdigest() for b in original) == article.BODIES_SHA[:2]
         and all(b.count(b"<style>") == 1 for b in original), "plain_navigation_source_pin_changed")
    bodies = tuple(b.replace(b"<style>", FAVICON+b"<style>", 1) for b in original)
    need(tuple(sha256(b).hexdigest() for b in bodies) == BODY_SHA
         and all(0 < len(b) <= 4096 for b in bodies), "plain_navigation_body_pin_changed")
    return bodies


def route(head, host, nonce):
    """Exact HTTP/1.1, one known host, two literal paths. No redirects or revalidation."""
    if type(head) is not bytes or len(head) > MAX_HEADER or not head.endswith(b"\r\n\r\n"):
        return 400, None
    rows = head[:-4].split(b"\r\n")
    if not 2 <= len(rows) <= 64:
        return 400, None
    first = rows[0].split(b" ")
    if len(first) != 3 or first[2] != b"HTTP/1.1":
        return 400, None
    headers = {}
    for line in rows[1:]:
        cell = FIELD.fullmatch(line)
        if not cell:
            return 400, None
        k, v = cell[1].lower(), cell[2].rstrip(b" \t")
        if k in headers or k in BLOCKED_HEADERS:
            return 400, None
        headers[k] = v
    if headers.get(b"host") != host:
        return 421, None
    if first[0] != b"GET":
        return 405, None
    m = PATH.fullmatch(first[1])
    if not m or m[1] != nonce:
        return 404, None
    return 200, int(m[2])


@dataclass(frozen=True)
class Delivery:
    first_read: int
    body_send_begin: int
    body_send_end: int


class Ledger:
    """Private stamps are server observations, not TCP arrival or first paint."""
    def __init__(self, stamps=perf_counter_ns):
        self._lock = Lock()
        self._stamps = stamps
        self._state = "baseline"
        self._bad = False
        self._closed = False
        self._sockets = 0
        self._requests = {}
        self._body = {}
        self._armed = None

    def socket_bounded(self):
        with self._lock:
            self._sockets = min(MAX_SOCKETS+1, self._sockets+1)
            if self._sockets > MAX_SOCKETS:
                self._bad = True
                return False
            return True

    def reject(self):
        with self._lock:
            self._bad = True

    def claim(self, slot, first_read):
        with self._lock:
            phase = "baseline" if slot == 0 else "target"
            if (self._bad or self._closed or type(slot) is not int or slot not in (0, 1)
                    or self._state != phase or slot in self._requests or not bounded(first_read)):
                self._bad = True
                return False
            self._requests[slot] = first_read
            self._state += "-sending"
            return True

    def complete(self, slot, begin, end):
        with self._lock:
            phase = "baseline" if slot == 0 else "target"
            if (self._bad or self._closed or self._state != phase+"-sending"
                    or not bounded(begin) or not bounded(end)
                    or not self._requests[slot] <= begin <= end):
                self._bad = True
                return
            self._body[slot] = Delivery(self._requests[slot], begin, end)
            self._state = "baseline-ready" if slot == 0 else "both-delivered"

    def arm_target(self):
        # Outside the sampling window, after independently observed baseline.
        with self._lock:
            now = self._stamps()
            need(not self._bad and not self._closed and self._state == "baseline-ready"
                 and set(self._body) == {0} and bounded(now) and self._body[0].body_send_end <= now,
                 "plain_navigation_baseline_unverified")
            self._armed = now
            self._state = "target"

    def _drained(self):
        with self._lock:
            self._closed = True

    def finish(self, *, enter_left_ns, enter_right_ns, last_cpu_left_ns):
        # Only after the owned Job and server have both drained, in that order.
        with self._lock:
            need(self._closed and not self._bad and self._state == "both-delivered"
                 and set(self._requests) == set(self._body) == {0, 1},
                 "plain_navigation_transport_unverified")
            need(all(bounded(x) for x in (enter_left_ns, enter_right_ns, last_cpu_left_ns))
                 and self._body[0].body_send_end <= self._armed <= enter_left_ns <= enter_right_ns
                 < last_cpu_left_ns and enter_left_ns <= self._body[1].first_read
                 <= self._body[1].body_send_begin <= self._body[1].body_send_end <= last_cpu_left_ns,
                 "plain_navigation_input_transport_unbound")
            return {"format": FORMAT, "fixtureDeliveries": 2}


def _header(sock):
    # Absolute bound, rather than a sliding timeout an incomplete client can extend.
    end = monotonic()+HEADER_SECONDS
    packet, seen = bytearray(), None
    while len(packet) <= MAX_HEADER:
        left = end-monotonic()
        if left <= 0:
            break
        try:
            sock.settimeout(left)
            part = sock.recv(min(2048, MAX_HEADER+1-len(packet)))
        except OSError:
            break
        if not part:
            break
        if seen is None:
            seen = perf_counter_ns()
        packet.extend(part)
        if b"\r\n\r\n" in packet:
            # No body, pipelining or trailing bytes.
            i = packet.index(b"\r\n\r\n")+4
            return (bytes(packet), seen) if i == len(packet) and i <= MAX_HEADER else (b"", seen)
    # A browser can open and abandon a speculative connection without sending
    # a request. It consumes the socket budget; any partial request is invalid.
    return b"", seen


def _response(status, body=b""):
    extra = (b"Content-Type: text/html; charset=ascii\r\n"
             b"Content-Security-Policy: "+CSP+b"\r\n") if status == 200 else b""
    return (b"HTTP/1.1 "+str(status).encode("ascii")+b" "+STATUS[status]+b"\r\n"
            b"Connection: close\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\n"
            b"X-Content-Type-Options: nosniff\r\nContent-Length: "
            +str(len(body)).encode("ascii")+b"\r\n"+extra+b"\r\n")


@contextmanager
def serve():
    """Start only a fresh 127.0.0.1 socket. The context never drives a browser."""
    bodies = pinned_bodies()
    nonce = token_hex(16).encode("ascii")
    ledger = Ledger()
    workers = BoundedSemaphore(4)

    class Server(socketserver.ThreadingTCPServer):
        daemon_threads = False
        block_on_close = True
        request_queue_size = 4

        def handle_error(self, *_):
            ledger.reject()  # No request headers, paths or errors written to stdout.

        def process_request(self, request, address):
            if not ledger.socket_bounded() or not workers.acquire(blocking=False):
                ledger.reject()
                self.shutdown_request(request)
                return
            try:
                super().process_request(request, address)
            except BaseException:
                workers.release()
                raise

        def process_request_thread(self, request, address):
            try:
                super().process_request_thread(request, address)
            finally:
                workers.release()

    class Handler(socketserver.BaseRequestHandler):
        def handle(self):
            head, seen = _header(self.request)
            if seen is None:
                return
            status, slot = route(head, host, nonce)
            if status == 200 and not ledger.claim(slot, seen):
                status = 409
            if status != 200:
                ledger.reject()
            data = bodies[slot] if status == 200 else b""
            self.request.settimeout(WRITE_SECONDS)
            try:
                self.request.sendall(_response(status, data))
                if status == 200:
                    begin = perf_counter_ns()
                    self.request.sendall(data)
                    ledger.complete(slot, begin, perf_counter_ns())
            except OSError:
                ledger.reject()

    with Server(("127.0.0.1", 0), Handler) as server:
        host = f"127.0.0.1:{server.server_address[1]}".encode("ascii")
        root = "http://"+host.decode("ascii")+"/owned-navigation/"+nonce.decode("ascii")
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield ledger, (root+"/0", root+"/1")
        finally:
            server.shutdown()
            thread.join()
    # server_close has joined non-daemon handlers. No acceptance before drain.
    ledger._drained()


def verify_view(raw, *, slot, reviewed_reference, approved_reference_sha256):
    """Use the existing independently authorized full same-job article reference."""
    need(type(slot) is int and slot in (0, 1), "plain_navigation_reference_unverified")
    try:
        refs = article._reviewed_refs(reviewed_reference, approved_reference_sha256)
    except article.Hold:
        raise Hold("plain_navigation_reference_unverified") from None
    try:
        seen = article.from_native_ppm(raw)
    except article.Hold:
        raise Hold("plain_navigation_presented_output_unverified") from None
    need(seen.slot == slot and seen.offset == seen.section_at_top == 0
         and hmac.compare_digest(seen.content_sha256, refs[(slot, 0)]),
         "plain_navigation_presented_output_unverified")
    return seen


def verify_visible(before_ppm, after_ppm, *, reviewed_reference, approved_reference_sha256):
    """Before/after captures only. Caller owns same-job input and native acquisition."""
    admitted = {"reviewed_reference": reviewed_reference,
                "approved_reference_sha256": approved_reference_sha256}
    before = verify_view(before_ppm, slot=0, **admitted)
    after = verify_view(after_ppm, slot=1, **admitted)
    need(before.page_origin == after.page_origin, "plain_navigation_presented_output_unverified")
    return {"format": FORMAT, "fixedGeometryAndBroadContentMatch": True}
