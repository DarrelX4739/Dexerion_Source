"""Disposable loopback visual diagnostic. No score, real site, or raw screen output."""
from __future__ import annotations

import base64
import contextlib
import hashlib
import http.server
import json
import re
import secrets
import threading
import time

import visual_preflight as vis

BEACON_BYTES = 512
BEACON_WAIT = 2.4
DELIVERY_WAIT = 8.0
NEAR = 5
COUNT_CAP = 65535
VISIBILITIES = ("visible", "hidden", "prerender")


def _script(post_path):
    colors = json.dumps([f"rgb({', '.join(map(str, rgb))})" for rgb in vis.CORNERS])
    return f'''(() => {{
  let sent = false;
  const expected = {colors};
  const send = async (raf2) => {{
    if (sent) return;
    sent = true;
    const w = window.innerWidth, h = window.innerHeight, s = Math.round(window.devicePixelRatio*1000);
    if (![w,h,s].every(Number.isSafeInteger) || w<0 || w>4096 || h<0 || h>4096 || s<100 || s>10000) return;
    const state = document.visibilityState;
    if (!["visible","hidden","prerender"].includes(state)) return;
    let colors = 0, bounds = 0;
    const tiles = document.querySelectorAll("main > i");
    for (let i = 0; i < 4; i++) {{
      const tile = tiles[i];
      if (!tile) continue;
      if (getComputedStyle(tile).backgroundColor === expected[i]) colors |= 1<<i;
      const r = tile.getBoundingClientRect();
      const x = i & 1 ? w-{vis.CORNERS_INSET + vis.EDGE} : {vis.CORNERS_INSET};
      const y = i & 2 ? h-{vis.CORNERS_INSET + vis.EDGE} : {vis.CORNERS_INSET};
      if (r.x===x && r.y===y && r.width==={vis.EDGE} && r.height==={vis.EDGE}) bounds |= 1<<i;
    }}
    const titleExact = document.title === {json.dumps(vis.FIXTURE_TITLE)};
    try {{
      await fetch({json.dumps(post_path)}, {{method:"POST",headers:{{"Content-Type":"application/json"}},
        credentials:"omit",cache:"no-store",redirect:"error",
        body:JSON.stringify({{w,h,s,state,colors,bounds,titleExact,raf2}})}});
    }} catch {{}}
  }};
  const start = () => {{
    window.setTimeout(() => send(false), 1550);
    requestAnimationFrame(() => requestAnimationFrame(() => send(true)));
  }};
  if (document.readyState === "complete") start();
  else window.addEventListener("load", start, {{once:true}});
}})();'''


def _validated(raw):
    def unique(pairs):
        o = {}
        for k, v in pairs:
            if k in o:
                raise ValueError("duplicate diagnostic field")
            o[k] = v
        return o

    o = json.loads(raw.decode("ascii"), object_pairs_hook=unique)
    numeric = dict(w=(0,4096), h=(0,4096), s=(100,10000), colors=(0,15), bounds=(0,15))
    if (type(o) is not dict or set(o) != set(numeric)|{"state","titleExact","raf2"}
            or any(type(o[k]) is not int or not lo <= o[k] <= hi for k,(lo,hi) in numeric.items())
            or type(o["state"]) is not str or o["state"] not in VISIBILITIES
            or any(type(o[k]) is not bool for k in ("titleExact","raf2"))):
        raise ValueError("unrecognized diagnostic fields")
    return {
        "cssViewport": [o["w"],o["h"]], "dprPermille": o["s"], "visibility": o["state"],
        "expectedCornerColors": o["colors"], "expectedCornerBounds": o["bounds"],
        "fixtureTitleExact": o["titleExact"], "twoAnimationFrames": o["raf2"],
    }


@contextlib.contextmanager
def diagnostic_server():
    """Prove delivery occurred first; page may send one bounded, expiring exact-schema POST."""
    token = secrets.token_hex(16)
    base = "/comparison-diagnostic/" + token
    post_path = base + "/receipt"
    script = _script(post_path).encode("ascii")
    digest = base64.b64encode(hashlib.sha256(script).digest()).decode("ascii")
    body = vis.scene_html() + b"<script>" + script + b"</script>"
    lock, delivery, received = threading.Lock(), threading.Event(), threading.Event()
    delivery_ns, beacon = None, None

    def fresh(start, interval):
        return time.monotonic_ns() - start <= int(interval*1e9)

    class Handler(http.server.BaseHTTPRequestHandler):
        timeout = 2.0
        def log_message(self, fmt, *args):
            pass

        def reply(self, status, payload=None):
            self.send_response(status)
            self.send_header("Content-Length", str(len(payload) if payload else 0))
            self.send_header("Cache-Control","no-store")
            if payload:
                self.send_header("Content-Type","text/html; charset=utf-8")
                self.send_header("X-Content-Type-Options","nosniff")
                self.send_header("Referrer-Policy","no-referrer")
                self.send_header("Content-Security-Policy",
                                 "default-src 'none'; base-uri 'none'; form-action 'none'; "
                                 "frame-ancestors 'none'; style-src 'unsafe-inline'; connect-src 'self'; "
                                 f"script-src 'sha256-{digest}'")
            self.end_headers()
            if payload:
                return self.wfile.write(payload) == len(payload)
            return True

        def do_GET(self):
            nonlocal delivery_ns
            if self.path != base or self.headers.get_all("Host") != [host] or not fresh(created, DELIVERY_WAIT):
                self.reply(404)
                return
            # Hold the lock through the one small write, so a racing POST
            # cannot register before the completed authenticated GET.
            with lock:
                if delivery_ns is not None:
                    self.reply(409)
                    return
                if self.reply(200, body):
                    delivery_ns = time.monotonic_ns()
                    delivery.set()

        def do_POST(self):
            nonlocal beacon
            length = self.headers.get_all("Content-Length", [])
            if (self.path != post_path or self.headers.get_all("Host") != [host]
                    or self.headers.get_all("Origin") != [origin]
                    or self.headers.get_all("Content-Type") != ["application/json"]
                    or self.headers.get_all("Transfer-Encoding") is not None
                    or len(length) != 1 or not re.fullmatch("[1-9][0-9]{0,2}",length[0])
                    or int(length[0]) > BEACON_BYTES):
                self.reply(400)
                return
            with lock:
                if delivery_ns is None or not fresh(delivery_ns, BEACON_WAIT):
                    self.reply(409)
                    return
            try:
                raw = self.rfile.read(int(length[0]))
                if len(raw) != int(length[0]):
                    raise ValueError("incomplete diagnostic record")
                item = _validated(raw)
            except (OSError, ValueError, RecursionError):
                self.reply(400)
                return
            with lock:
                if beacon is not None or not fresh(delivery_ns, BEACON_WAIT):
                    self.reply(409)
                    return
                beacon = item
                received.set()
            self.reply(204)

    class QuietServer(http.server.ThreadingHTTPServer):
        def handle_error(self, *_):
            # An aborted or slow synthetic request should not log a path/trace.
            pass

    def receive():
        with lock:
            start = delivery_ns
        if start is None:
            return None
        remaining = max(0,BEACON_WAIT - (time.monotonic_ns()-start)/1e9)
        received.wait(remaining)
        with lock:
            return beacon

    with QuietServer(("127.0.0.1",0),Handler) as server:
        host = f"127.0.0.1:{server.server_port}"
        origin = "http://" + host
        created = time.monotonic_ns()
        thread = threading.Thread(target=server.serve_forever,daemon=True)
        thread.start()
        try:
            yield {"url":origin + base,"delivery":delivery,"beacon":receive}
        finally:
            server.shutdown()
            thread.join()


def pixel_palette(raw_ppm, bounds):
    """Only fixed synthetic colours within the owned window, clipped to X11 root."""
    w,h,raw = vis.parse_ppm(raw_ppm)
    x,y,width,height = bounds
    if (not all(type(n) is int for n in bounds) or not 1 <= width <= w or not 1 <= height <= h):
        raise ValueError("unrecognized owned window bounds")
    x0,x1,y0,y1 = max(0,x),min(w,x+width),max(0,y),min(h,y+height)
    if x1 <= x0 or y1 <= y0:
        raise ValueError("owned client outside capture")
    colors = (vis.BACKGROUND, *(rgb for _,_,_,_,rgb in vis.SHAPES), *vis.CORNERS)
    # Count each distinct colour once per fixed palette target. No colour,
    # location, title, content hash or raw data is returned.
    from collections import Counter
    counts = Counter()
    for row in range(y0,y1):
        seg = raw[(row*w+x0)*3:(row*w+x1)*3]
        counts.update(zip(seg[0::3],seg[1::3],seg[2::3]))
    exact, nearby = [], []
    for rgb in colors:
        target = tuple(rgb)
        exact.append(min(COUNT_CAP,counts[target]))
        nearby.append(min(COUNT_CAP,sum(n for p,n in counts.items()
                                      if max(abs(a-b) for a,b in zip(p,target)) <= NEAR)))
    crop_width,crop_height = x1-x0,y1-y0
    crop = b"".join(raw[(row*w+x0)*3:(row*w+x1)*3] for row in range(y0,y1))
    tiles = []
    for rgb in vis.CORNERS:
        try:
            tiles.append(len(vis._tile_points(crop_width,crop_height,crop,rgb)))
        except ValueError:
            tiles.append(33)  # Same existing ambiguity cap, no locations.
    return {"exactCoverage":exact,"nearCoverage":nearby,"wholeCornerTiles":tiles}
