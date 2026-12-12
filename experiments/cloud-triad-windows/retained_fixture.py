"""Prototype admission fixture: loopback synthetic HTML and bounded passive markers only."""
from __future__ import annotations

import base64
from contextlib import contextmanager
from enum import Enum
from hashlib import sha256
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import re
from secrets import token_hex
from select import select
from socket import SHUT_RDWR
from threading import Condition, Event, Thread
from time import monotonic

SCENE_SHA = '2cf3f602d50d5ca8527db2df5da20d2d0925d1f2ce4e3d51aa79250090bcf887'
MARK_BYTES = 256
DRAIN_CONTRACT = "bounded-http-workers-v1"
DRAIN_SECONDS = 3.0
MAX_REQUESTS = 192
HEX32 = re.compile(r'[0-9a-f]{32}\Z')


class Reason(str, Enum):
    FETCH_IN_WINDOW = 'fixture_fetch_during_timed_window'
    RELOAD_OR_DUPLICATE = 'fixture_reloaded_or_duplicated'
    DELIVERY_OUT_OF_ORDER = 'fixture_delivery_out_of_order'
    DELIVERY_INCOMPLETE = 'fixture_delivery_incomplete'
    ACTIVATION_IN_WINDOW = 'fixture_activation_during_timed_window'
    ACTIVATION_OUT_OF_ORDER = 'fixture_activation_out_of_order'
    ACTIVATION_WRONG_PAGE = 'fixture_activation_wrong_page'
    ACTIVATION_SEQUENCE = 'fixture_activation_sequence_changed'
    DOCUMENT_NOT_DISTINCT = 'fixture_document_not_distinct'
    DOCUMENT_CHANGED = 'fixture_document_changed'
    CSS_GEOMETRY_CHANGED = 'fixture_css_geometry_changed'
    ACTIVATION_MISSING = 'fixture_activation_missing'
    DELIVERY_MISSING = 'fixture_delivery_missing'
    MARK_HEADER_REJECTED = 'fixture_marker_headers_rejected'
    MARK_BODY_REJECTED = 'fixture_marker_body_rejected'
    PHASE_OUT_OF_ORDER = 'fixture_phase_out_of_order'
    ACTIVATION_INCOMPLETE = 'fixture_activation_incomplete'
    NOT_FINISHED = 'fixture_not_finished'
    HTTP_DRAIN_UNVERIFIED = 'fixture_http_drain_unverified'


class Hold(ValueError):
    """Unscorable fixture state. Arbitrary exception text cannot be exposed."""
    def __init__(self, reason):
        self.reason = reason if isinstance(reason, Reason) else None
        super().__init__(self.reason.value if self.reason else 'retained_fixture_unqualified')


def read_mark(raw):
    def unique(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                raise ValueError
            result[key] = value
        return result

    if not raw or len(raw) > MARK_BYTES:
        raise ValueError
    mark = json.loads(raw.decode('ascii'), object_pairs_hook=unique)
    if (type(mark) is not dict or set(mark) != {'page', 'doc', 'n', 'w', 'h', 'dpr'} or
            any(type(mark[k]) is not str or not HEX32.fullmatch(mark[k]) for k in ('page', 'doc')) or
            type(mark['n']) is not int or not 1 <= mark['n'] <= 3 or
            any(type(mark[k]) is not int or not 1 <= mark[k] <= 4096 for k in ('w', 'h')) or
            type(mark['dpr']) is not int or not 100 <= mark['dpr'] <= 10000):
        raise ValueError
    return mark


class Ledger:
    def __init__(self, count):
        if type(count) is not int or count not in (1, 10):
            raise ValueError('invalid fixture tab count')
        self.count = count
        self.keys = [token_hex(16) for _ in range(count)]
        self.docs = {}
        self.delivered = set()
        self.marks = []
        self.active_geometry = {}
        self.rejected_marks = {}
        self.phase = 'setup'
        self.failure = None
        self.cv = Condition()

    def _hold(self, cause):
        if not isinstance(cause, Reason):
            raise Hold(None)
        if self.failure is None:
            self.failure = cause
            self.cv.notify_all()
        raise Hold(self.failure)

    def _clean(self):
        if self.failure is not None:
            raise Hold(self.failure)

    def deliver(self, slot, write):
        # Complete body delivery is recorded before any associated POST can be admitted.
        with self.cv:
            self._clean()
            if self.phase == 'timed':
                self._hold(Reason.FETCH_IN_WINDOW)
            if slot in self.delivered:
                self._hold(Reason.RELOAD_OR_DUPLICATE)
            if self.phase != 'setup' or slot != len(self.delivered) or len(self.marks) != slot:
                self._hold(Reason.DELIVERY_OUT_OF_ORDER)
            try:
                completed = write()
            except OSError:
                self._hold(Reason.DELIVERY_INCOMPLETE)
            if completed is not True:
                self._hold(Reason.DELIVERY_INCOMPLETE)
            self.delivered.add(slot)
            self.cv.notify_all()

    def mark(self, slot, marker):
        with self.cv:
            self._clean()
            if self.phase == 'timed':
                self._hold(Reason.ACTIVATION_IN_WINDOW)
            if self.phase not in ('setup', 'pre', 'post') or slot != len(self.marks):
                self._hold(Reason.ACTIVATION_OUT_OF_ORDER)
            if slot not in self.delivered or marker['page'] != self.keys[slot]:
                self._hold(Reason.ACTIVATION_WRONG_PAGE)
            expected = {'setup':1, 'pre':2, 'post':3}[self.phase]
            if marker['n'] != expected:
                self._hold(Reason.ACTIVATION_SEQUENCE)
            if self.phase == 'setup':
                if marker['doc'] in self.docs.values():
                    self._hold(Reason.DOCUMENT_NOT_DISTINCT)
                self.docs[slot] = marker['doc']
            elif marker['doc'] != self.docs[slot]:
                self._hold(Reason.DOCUMENT_CHANGED)
            if self.phase != 'setup' and (marker['w'], marker['h'], marker['dpr']) != (890,615,1000):
                self._hold(Reason.CSS_GEOMETRY_CHANGED)
            self.active_geometry[slot] = (marker['w'], marker['h'], marker['dpr'])
            self.marks.append(slot)
            self.cv.notify_all()

    def note_rejected_mark(self, slot, reason):
        # Diagnostics do not grant or make a request admissible. Retain only
        # the fixed enum for the expected slot, never a request field or body.
        if reason not in (Reason.MARK_HEADER_REJECTED, Reason.MARK_BODY_REJECTED):
            return
        with self.cv:
            if self.phase in ('setup', 'pre', 'post') and slot == len(self.marks) and slot in self.delivered:
                self.rejected_marks.setdefault(slot, reason)

    def wait_count(self, count, timeout=5):
        if type(count) is not int or not 0 <= count <= self.count or not 0 <= timeout <= 15:
            raise ValueError('invalid fixture wait')
        with self.cv:
            self.cv.wait_for(lambda: len(self.marks) >= count or self.failure is not None, timeout)
            self._clean()
            if len(self.marks) < count:
                slot = len(self.marks)
                self._hold(Reason.DELIVERY_MISSING if slot not in self.delivered else
                           self.rejected_marks.get(slot, Reason.ACTIVATION_MISSING))

    def advance(self, new_phase):
        with self.cv:
            self._clean()
            one = self.count == 1
            expected = ({'setup':'timed', 'timed':'done'} if one else
                        {'setup':'pre', 'pre':'timed', 'timed':'post', 'post':'done'})
            if expected.get(self.phase) != new_phase:
                self._hold(Reason.PHASE_OUT_OF_ORDER)
            if self.phase != 'timed' and len(self.marks) != self.count:
                self._hold(Reason.ACTIVATION_INCOMPLETE)
            if len(self.delivered) != self.count or len(self.docs) != self.count:
                self._hold(Reason.DELIVERY_INCOMPLETE)
            self.phase = new_phase
            self.marks.clear()
            self.rejected_marks.clear()
            self.cv.notify_all()

    def receipt(self):
        with self.cv:
            self._clean()
            if self.phase != 'done':
                self._hold(Reason.NOT_FINISHED)
            return {'tabCount':self.count, 'documentIdentityPreserved':self.count == 10,
                    'noTimedFixtureActivations':True, 'exactOneDeliveryPerTab':True}


def _script(post_path, page_key):
    # No background intervals, fetch of other resources, or listeners that
    # prevent BFCache. Visibility edges only; the driver drains their ACKs
    # before measurement. Exact visible pixels are checked outside the page.
    return f'''(() => {{
      const doc = Array.from(crypto.getRandomValues(new Uint8Array(16)),
        x => x.toString(16).padStart(2, "0")).join("");
      let n=0, armed=false, generation=0;
      const visible = () => {{
        if (document.visibilityState !== "visible") return;
        const current = ++generation;
        requestAnimationFrame(() => requestAnimationFrame(() => {{
          if (current !== generation || document.visibilityState !== "visible") return;
          try {{
            fetch({json.dumps(post_path)}, {{method:"POST", headers:{{"Content-Type":"application/json"}},
              credentials:"omit", cache:"no-store", redirect:"error",
              body: JSON.stringify({{page:{json.dumps(page_key)}, doc,n:++n,
                w:innerWidth,h:innerHeight,dpr:Math.round(devicePixelRatio*1000)}})}}).catch(()=>{{}});
          }} catch {{}}
        }}));
      }};
      const start = () => {{
        if (armed) return;
        armed=true;
        document.addEventListener("visibilitychange", () => {{
          if (document.visibilityState === "visible") visible();
          else ++generation;
        }});
        visible();
      }};
      if (document.readyState === "complete") start();
      else window.addEventListener("load",start,{{once:true}});
    }})();'''.encode('ascii')


@contextmanager
def retained_server(scene, count):
    if type(scene) is not bytes or sha256(scene).hexdigest() != SCENE_SHA:
        raise ValueError('unexpected source scene')
    lab = Ledger(count)
    base = '/retained-tabs/' + token_hex(16)
    routes = {f'{base}/{i:02}':i for i in range(count)}
    posts = {f'{route}/mark':slot for route,slot in routes.items()}
    scripts = {slot:_script(f'{route}/mark',lab.keys[slot]) for route,slot in routes.items()}

    class QuietServer(ThreadingHTTPServer):
        # The standard class does not join daemon handlers; track each
        # accepted connection before start and explicitly drain all of them.
        # Bounded fail-close must not hang interpreter or reuse this server.
        block_on_close = False

        def handle_error(self, *_):
            pass

        def process_request(self, request, address):
            if len(workers) >= MAX_REQUESTS:
                refused.set()
                self.shutdown_request(request)
                return
            worker = Thread(target=self.process_request_thread, args=(request, address), daemon=True)
            try:
                worker.start()
            except (OSError, RuntimeError):
                refused.set()
                self.shutdown_request(request)
                return
            # Only the listener mutates workers; consumer accesses it after join.
            workers.append((worker, request))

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
                return self.respond(200, scene+b'<script>'+script+b'</script>', digest)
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
                marker = read_mark(raw)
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

    workers = []
    refused = Event()
    with QuietServer(('127.0.0.1', 0), Handler) as server:
        host = f'127.0.0.1:{server.server_port}'
        origin = 'http://' + host

        def listen():
            try:
                # Keep the historical serve_forever accept polling exactly.
                server.serve_forever()
            except Exception:
                refused.set()

        thread = Thread(target=listen, daemon=True)
        thread.start()
        try:
            yield lab, tuple(origin + route for route in routes)
        finally:
            # Cut off new accepts, reject observed pending connections, close
            # listener, then join *every* accepted worker before the caller
            # can inspect its final ledger. No probe overlaps the bracket.
            deadline = monotonic() + DRAIN_SECONDS

            def stop():
                try:
                    server.shutdown()
                except Exception:
                    refused.set()

            # shutdown() waits internally; call it outside our joining thread
            # so a damaged acceptor cannot exceed the absolute drain deadline.
            stopper = Thread(target=stop, daemon=True)
            stopper.start()
            stopper.join(max(0, deadline - monotonic()))
            thread.join(max(0, deadline - monotonic()))
            if stopper.is_alive() or thread.is_alive():
                raise Hold(Reason.HTTP_DRAIN_UNVERIFIED)
            try:
                pending, _, failed = select([server.socket], [], [server.socket], 0)
            except (OSError, ValueError):
                raise Hold(Reason.HTTP_DRAIN_UNVERIFIED) from None
            finally:
                server.server_close()
            timed_out = False
            for worker, _ in workers:
                worker.join(max(0, deadline - monotonic()))
                timed_out |= worker.is_alive()
            if timed_out:
                # Bounded best effort releases stuck request sockets. Never
                # admit this fixture if a worker's completion is unverified.
                for worker, request in workers:
                    if worker.is_alive():
                        try:
                            request.shutdown(SHUT_RDWR)
                        except OSError:
                            pass
            if pending or failed or refused.is_set() or timed_out:
                raise Hold(Reason.HTTP_DRAIN_UNVERIFIED)
