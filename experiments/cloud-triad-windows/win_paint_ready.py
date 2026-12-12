"""Authenticated one-time paint readiness for the Windows measurement lane.

Measured work is the unchanged quiet synthetic scene. This one-shot script
must finish and remove its event/timer hooks before an arm may measure.
"""
from contextlib import contextmanager
import base64
import hashlib
import http.server
import re
import secrets
import threading
import time

import visual_preflight as vis
from diagnostic_fixture import BEACON_BYTES, _validated

DELIVERY_WAIT = 11.0
AFTER_GET_WAIT = 11.0


def _script(post):
    from diagnostic_fixture import _script as existing_script
    s=existing_script(post)
    # Share the exact known CSS/DOM interpretation. Stop if any pinned
    # lifecycle anchor changes rather than silently lose one-shot cleanup.
    edits=(
        ("let sent = false;","let sent = false, fallback = null, first = null, second = null;"),
        ("    sent = true;","    sent = true;\n"
         "    if (fallback !== null) window.clearTimeout(fallback);\n"
         "    if (first !== null) cancelAnimationFrame(first);\n"
         "    if (second !== null) cancelAnimationFrame(second);\n"
         "    fallback = first = second = null;"),
        ("    window.setTimeout(() => send(false), 1550);","    fallback = window.setTimeout(() => send(false), 1550);"),
        ("    requestAnimationFrame(() => requestAnimationFrame(() => send(true)));",
         "    first = requestAnimationFrame(() => {\n"
         "      first = null;\n"
         "      if (!sent) second = requestAnimationFrame(() => { second = null; send(true); });\n"
         "    });"),
    )
    for src,dst in edits:
        if s.count(src)!=1:
            raise ValueError("paint readiness script lifecycle anchor unavailable")
        s=s.replace(src,dst,1)
    return s



@contextmanager
def paint_ready_server():
    token=secrets.token_hex(16)
    path="/paint-ready-benchmark/"+token
    post=path+"/receipt"
    script=_script(post).encode("ascii")
    digest=base64.b64encode(hashlib.sha256(script).digest()).decode("ascii")
    # Byte-for-byte original visible scene; a nonce-scoped, CSP-pinned script
    # does not add any nodes with layout, active observer, or repeating work.
    body=vis.scene_html()+b"<script>"+script+b"</script>"
    lock=threading.Lock()
    delivery,received=threading.Event(),threading.Event()
    delivery_at,beacon=None,None

    def fresh(stamp,limit):
        return stamp is not None and time.monotonic_ns()-stamp <= int(limit*1e9)

    def successful_gets():
        with lock:
            return int(delivery_at is not None)

    def wait_beacon():
        with lock:
            start=delivery_at
        if start is None:
            return None
        remaining=max(0,AFTER_GET_WAIT-(time.monotonic_ns()-start)/1e9)
        received.wait(remaining)
        with lock:
            return beacon

    class Handler(http.server.BaseHTTPRequestHandler):
        timeout=2.0

        def log_message(self,*_):
            pass

        def reply(self,status,payload=None):
            self.send_response(status)
            self.send_header("Content-Length",str(len(payload) if payload else 0))
            self.send_header("Cache-Control","no-store")
            if payload is not None:
                self.send_header("Content-Type","text/html; charset=utf-8")
                self.send_header("X-Content-Type-Options","nosniff")
                self.send_header("Referrer-Policy","no-referrer")
                self.send_header("Content-Security-Policy",
                                 "default-src 'none'; base-uri 'none'; form-action 'none'; "
                                 "frame-ancestors 'none'; style-src 'unsafe-inline'; connect-src 'self'; "
                                 f"script-src 'sha256-{digest}'")
            self.end_headers()
            if payload is not None:
                return self.wfile.write(payload)==len(payload)
            return True

        def do_GET(self):
            nonlocal delivery_at
            if self.path!=path or self.headers.get_all("Host")!=[host] or not fresh(created,DELIVERY_WAIT):
                self.reply(404)
                return
            with lock:
                if delivery_at is not None:
                    self.reply(409)
                    return
                if self.reply(200,body):
                    delivery_at=time.monotonic_ns()
                    delivery.set()

        def do_POST(self):
            nonlocal beacon
            size=self.headers.get_all("Content-Length",[])
            if (self.path!=post or self.headers.get_all("Host")!=[host]
                    or self.headers.get_all("Origin")!=[origin]
                    or self.headers.get_all("Content-Type")!=["application/json"]
                    or self.headers.get_all("Transfer-Encoding") is not None
                    or len(size)!=1 or not re.fullmatch(r"[1-9][0-9]{0,2}",size[0])
                    or int(size[0])>BEACON_BYTES):
                self.reply(400)
                return
            with lock:
                if beacon is not None or not fresh(delivery_at,AFTER_GET_WAIT):
                    self.reply(409)
                    return
            try:
                payload=self.rfile.read(int(size[0]))
                if len(payload)!=int(size[0]):
                    raise ValueError("incomplete ready message")
                summary=_validated(payload)
            except (OSError,ValueError,RecursionError):
                self.reply(400)
                return
            with lock:
                if beacon is not None or not fresh(delivery_at,AFTER_GET_WAIT):
                    self.reply(409)
                    return
                # Receipt only becomes available after the loopback response
                # headers have been sent successfully. No request is retried.
                self.reply(204)
                beacon=summary
                received.set()

    class QuietServer(http.server.ThreadingHTTPServer):
        def handle_error(self,*_):
            # A canceled connection must not leak nonce, address or traceback.
            pass

    with QuietServer(("127.0.0.1",0),Handler) as server:
        host=f"127.0.0.1:{server.server_port}"
        origin="http://"+host
        created=time.monotonic_ns()
        worker=threading.Thread(target=server.serve_forever,daemon=True)
        worker.start()
        try:
            yield {"url":origin+path,"successfulGets":successful_gets,
                   "delivery":delivery,"beacon":wait_beacon}
        finally:
            server.shutdown()
            worker.join()
