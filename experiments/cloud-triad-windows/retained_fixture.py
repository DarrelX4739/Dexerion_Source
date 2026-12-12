"""Prototype admission fixture: loopback synthetic HTML and bounded passive markers only."""
from __future__ import annotations

import base64
from contextlib import contextmanager
from hashlib import sha256
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import re
from secrets import token_hex
from threading import Condition, Thread

SCENE_SHA = '2cf3f602d50d5ca8527db2df5da20d2d0925d1f2ce4e3d51aa79250090bcf887'
MARK_BYTES = 256
HEX32 = re.compile(r'[0-9a-f]{32}\Z')


class Hold(ValueError):
    """Unscorable fixture state; use bounded reason text only."""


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
        self.phase = 'setup'
        self.failure = None
        self.cv = Condition()

    def _hold(self, cause):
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
                self._hold('fixture_fetch_during_timed_window')
            if slot in self.delivered:
                self._hold('fixture_reloaded_or_duplicated')
            if self.phase != 'setup' or slot != len(self.delivered) or len(self.marks) != slot:
                self._hold('fixture_delivery_out_of_order')
            try:
                completed = write()
            except OSError:
                self._hold('fixture_delivery_incomplete')
            if completed is not True:
                self._hold('fixture_delivery_incomplete')
            self.delivered.add(slot)
            self.cv.notify_all()

    def mark(self, slot, marker):
        with self.cv:
            self._clean()
            if self.phase == 'timed':
                self._hold('fixture_activation_during_timed_window')
            if self.phase not in ('setup', 'pre', 'post') or slot != len(self.marks):
                self._hold('fixture_activation_out_of_order')
            if slot not in self.delivered or marker['page'] != self.keys[slot]:
                self._hold('fixture_activation_wrong_page')
            expected = {'setup':1, 'pre':2, 'post':3}[self.phase]
            if marker['n'] != expected:
                self._hold('fixture_activation_sequence_changed')
            if self.phase == 'setup':
                if marker['doc'] in self.docs.values():
                    self._hold('fixture_document_not_distinct')
                self.docs[slot] = marker['doc']
            elif marker['doc'] != self.docs[slot]:
                self._hold('fixture_document_changed')
            if self.phase != 'setup' and (marker['w'], marker['h'], marker['dpr']) != (890,615,1000):
                self._hold('fixture_css_geometry_changed')
            self.active_geometry[slot] = (marker['w'], marker['h'], marker['dpr'])
            self.marks.append(slot)
            self.cv.notify_all()

    def wait_count(self, count, timeout=5):
        if type(count) is not int or not 0 <= count <= self.count or not 0 <= timeout <= 15:
            raise ValueError('invalid fixture wait')
        with self.cv:
            self.cv.wait_for(lambda: len(self.marks) >= count or self.failure is not None, timeout)
            self._clean()
            if len(self.marks) < count:
                self._hold('fixture_activation_missing')

    def advance(self, new_phase):
        with self.cv:
            self._clean()
            one = self.count == 1
            expected = ({'setup':'timed', 'timed':'done'} if one else
                        {'setup':'pre', 'pre':'timed', 'timed':'post', 'post':'done'})
            if expected.get(self.phase) != new_phase:
                self._hold('fixture_phase_out_of_order')
            if self.phase != 'timed' and len(self.marks) != self.count:
                self._hold('fixture_activation_incomplete')
            if len(self.delivered) != self.count or len(self.docs) != self.count:
                self._hold('fixture_delivery_incomplete')
            self.phase = new_phase
            self.marks.clear()
            self.cv.notify_all()

    def receipt(self):
        with self.cv:
            self._clean()
            if self.phase != 'done':
                self._hold('fixture_not_finished')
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
                return self.respond(200, scene+b'<script>'+script+b'</script>', digest)
            try:
                lab.deliver(slot, write)
            except Hold as error:
                if str(error) != 'fixture_delivery_incomplete':
                    self.respond(409)

        def do_POST(self):
            slot = posts.get(self.path)
            size = self.headers.get_all('Content-Length', [])
            if (slot is None or self.headers.get_all('Host') != [host] or
                self.headers.get_all('Origin') != [origin] or
                self.headers.get_all('Content-Type') != ['application/json'] or
                self.headers.get_all('Transfer-Encoding') is not None or
                len(size) != 1 or not re.fullmatch('[1-9][0-9]{0,2}', size[0]) or int(size[0]) > MARK_BYTES):
                self.respond(400)
                return
            try:
                raw = self.rfile.read(int(size[0]))
                if len(raw) != int(size[0]):
                    raise ValueError
                marker = read_mark(raw)
            except (ValueError, OSError, RecursionError):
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
