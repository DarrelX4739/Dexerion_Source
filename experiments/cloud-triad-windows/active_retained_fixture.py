"""Synthetic loopback-only fixture for the unscored two-wrap active lane.

The old fixture keeps its original timing, source and strict three-mark wire
protocol. This sibling keeps the same loopback restrictions and separates
activity observations from product state.
"""
import base64
from contextlib import contextmanager
from hashlib import sha256
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import re
from secrets import token_hex
from threading import Thread
from time import perf_counter_ns

from active_tab_optics import page_payload
from retained_fixture import Hold, Ledger, MARK_BYTES, Reason, SCENE_SHA, _script, read_mark


def active_mark(raw):
    """Extend only the original marker number; reuse all original field gates."""
    def unique(pairs):
        out = {}
        for k,v in pairs:
            if k in out:
                raise ValueError("duplicate_marker_field")
            out[k] = v
        return out
    if not raw or len(raw) > MARK_BYTES:
        raise ValueError("active_marker_size")
    m = json.loads(raw.decode("ascii"), object_pairs_hook=unique)
    if type(m) is not dict or type(m.get("n")) is not int or not 1 <= m["n"] <= 5:
        raise ValueError("active_marker_sequence")
    n = m["n"]
    m["n"] = min(n, 3)
    parsed = read_mark(json.dumps(m, separators=(",", ":"), ensure_ascii=True).encode("ascii"))
    parsed["n"] = n
    return parsed


class ActiveLedger(Ledger):
    """One expected transition at a time, same ten document nonces throughout."""
    TOTAL_STEPS = 20

    def __init__(self, *, clock=perf_counter_ns):
        super().__init__(10)
        self._now = clock
        self._armed = None
        self._finished = 0
        self._active_end_ns = None

    def arm_step(self, ordinal, earliest_ns, deadline_ns):
        with self.cv:
            self._clean()
            if (self.phase != "timed" or self._armed is not None or type(ordinal) is not int or
                    ordinal != self._finished or ordinal >= self.TOTAL_STEPS or
                    type(earliest_ns) is not int or type(deadline_ns) is not int or
                    not 0 <= earliest_ns < deadline_ns or self._now() > deadline_ns):
                self._hold(Reason.PHASE_OUT_OF_ORDER)
            self._armed = (ordinal, earliest_ns, deadline_ns)
            self._active_end_ns = None

    def mark(self, slot, marker):
        with self.cv:
            self._clean()
            if self.phase != "timed":
                if self.phase == "post":
                    if marker["n"] != 5:
                        self._hold(Reason.ACTIVATION_SEQUENCE)
                    marker = {**marker, "n": 3}
                return super().mark(slot, marker)
            if self._armed is None or self._active_end_ns is not None:
                self._hold(Reason.ACTIVATION_IN_WINDOW)
            ordinal, earliest, deadline = self._armed
            now = self._now()
            if not earliest <= now <= deadline:
                self._hold(Reason.ACTIVATION_OUT_OF_ORDER)
            expected = ordinal % self.count
            if slot != expected or slot not in self.delivered or marker["page"] != self.keys[slot]:
                self._hold(Reason.ACTIVATION_WRONG_PAGE)
            if marker["n"] != 3 + ordinal // self.count:
                self._hold(Reason.ACTIVATION_SEQUENCE)
            if marker["doc"] != self.docs[slot]:
                self._hold(Reason.DOCUMENT_CHANGED)
            if (marker["w"],marker["h"],marker["dpr"]) != (890,615,1000):
                self._hold(Reason.CSS_GEOMETRY_CHANGED)
            self._active_end_ns = now
            self.cv.notify_all()

    def finish_step(self, deadline_ns):
        with self.cv:
            self._clean()
            if self.phase != "timed" or self._armed is None or deadline_ns != self._armed[2]:
                self._hold(Reason.PHASE_OUT_OF_ORDER)
            self.cv.wait_for(lambda:self._active_end_ns is not None or self.failure is not None,
                             max(0,(deadline_ns-self._now())/1e9))
            self._clean()
            if (self._active_end_ns is None or self._active_end_ns > deadline_ns or
                    self._now() > deadline_ns):
                self._hold(Reason.ACTIVATION_MISSING)
            seen = self._active_end_ns
            self._armed = None
            self._finished += 1
            return seen

    def note_rejected_mark(self, slot, reason):
        with self.cv:
            if self.phase == "timed" and self.failure is None:
                try:
                    self._hold(reason)
                except Hold:
                    return  # Server returns its original HTTP 400.
            return super().note_rejected_mark(slot, reason)

    def advance(self, new_phase):
        with self.cv:
            self._clean()
            if self.phase == "timed" and (self._armed is not None or self._finished != self.TOTAL_STEPS):
                self._hold(Reason.ACTIVATION_INCOMPLETE)
            return super().advance(new_phase)

    def receipt(self):
        with self.cv:
            witness = super().receipt()
            if (self._finished != self.TOTAL_STEPS or self._armed is not None or
                    witness.get("documentIdentityPreserved") is not True):
                self._hold(Reason.ACTIVATION_INCOMPLETE)
            return {"tabCount": 10, "documentIdentityPreserved": True,
                    "exactOneDeliveryPerTab": True, "activeSwitches": self.TOTAL_STEPS}


@contextmanager
def active_retained_server(scene):
    count = 10
    if type(scene) is not bytes or sha256(scene).hexdigest() != SCENE_SHA:
        raise ValueError('unexpected source scene')
    lab = ActiveLedger()
    base = '/retained-tabs/' + token_hex(16)
    routes = {f'{base}/{i:02}':i for i in range(count)}
    posts = {f'{route}/mark':slot for route,slot in routes.items()}
    scripts = {slot:_script(f'{route}/mark',lab.keys[slot]) for route,slot in routes.items()}

    scenes = {slot: page_payload(scene, slot) for slot in routes.values()}

    class QuietServer(ThreadingHTTPServer):
        def handle_error(self, *_):
            pass

    class Handler(BaseHTTPRequestHandler):
        timeout = 2
        def log_message(self, fmt, *args):
            pass

        def respond(self, status, body=b'', digest=None):
            self.send_response(status)
            self.send_header('Content-Length', str(len(body)))
            self.send_header('Cache-Control', 'no-store')
            self.send_header('Referrer-Policy', 'no-referrer')
            self.send_header('Connection', 'close')
            if digest is not None:
                self.send_header('Content-Type', 'text/html; charset=utf-8')
                self.send_header('X-Content-Type-Options', 'nosniff')
                self.send_header('Content-Security-Policy',
                    "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; "
                    "style-src 'unsafe-inline'; connect-src 'self'; "
                    f"script-src 'sha256-{digest}'")
            self.end_headers()
            self.close_connection = True
            return (self.wfile.write(body) == len(body)) if body else True

        def do_GET(self):
            slot = routes.get(self.path)
            if slot is None or self.headers.get_all('Host') != [host]:
                self.respond(404)
                return
            script = scripts[slot]
            digest = base64.b64encode(sha256(script).digest()).decode('ascii')
            # Misordered denials occur before a 200 has been emitted; a failed write
            # aborts the connection via QuietServer rather than emitting a second reply.
            def write():
                return self.respond(200, scenes[slot]+b'<script>'+script+b'</script>', digest)
            try:
                lab.deliver(slot, write)
            except Hold as error:
                if error.reason is not Reason.DELIVERY_INCOMPLETE:
                    self.respond(409)

        def do_POST(self):
            slot = posts.get(self.path)
            size = self.headers.get_all('Content-Length', [])
            if slot is None or self.headers.get_all('Host') != [host]:
                self.respond(400)
                return
            if (self.headers.get_all('Origin') != [origin] or
                self.headers.get_all('Content-Type') != ['application/json'] or
                self.headers.get_all('Transfer-Encoding') is not None or
                len(size) != 1 or not re.fullmatch('[1-9][0-9]{0,2}', size[0]) or int(size[0]) > MARK_BYTES):
                lab.note_rejected_mark(slot, Reason.MARK_HEADER_REJECTED)
                self.respond(400)
                return
            try:
                raw = self.rfile.read(int(size[0]))
                if len(raw) != int(size[0]):
                    raise ValueError
                marker = active_mark(raw)
            except (ValueError, OSError, RecursionError):
                lab.note_rejected_mark(slot, Reason.MARK_BODY_REJECTED)
                self.respond(400)
                return
            try:
                lab.mark(slot, marker)
            except Hold:
                self.respond(409)
                return
            self.respond(204)

    with QuietServer(('127.0.0.1', 0), Handler) as server:
        host = f'127.0.0.1:{server.server_port}'
        origin = 'http://' + host
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield lab, tuple(origin + route for route in routes)
        finally:
            server.shutdown()
            thread.join()
