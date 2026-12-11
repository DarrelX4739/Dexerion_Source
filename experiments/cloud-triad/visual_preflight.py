#!/usr/bin/env python3
"""Private guarded Linux/X11 static-page setup/pixel preflight. No browser launcher or metrics."""

import argparse
import contextlib
import hashlib
import http.server
import json
import os
from pathlib import Path
import re
import shutil
import struct
import subprocess
import threading

LANE = "linux-x11-virtual-display-static-cpu-ram-only"
ROLES = {
    "dexerion": frozenset({"dexerion", "dexerion-bin"}),
    "edge": frozenset({"msedge"}),
    "chrome": frozenset({"chrome"}),
}
EDGE = 8
# Dexerion's ordinary native view has a 10-DIP rounded corner. At this
# lane's effective scale 1, preregister four fixed 12x12 corner masks only.
CORNERS_INSET = 12
BACKGROUND = bytes.fromhex("172635")
CORNERS = tuple(bytes.fromhex(c) for c in ("d91751", "37d89a", "f1b638", "5669ed"))
SHAPES = (
    (32, 32, 144, 64, bytes.fromhex("1293be")),
    (56, 112, 112, 40, bytes.fromhex("e06c45")),
    (32, 160, 16, 16, bytes.fromhex("e4edf0")),
    (56, 160, 24, 16, bytes.fromhex("ad43c4")),
    (88, 160, 40, 16, bytes.fromhex("39aa77")),
)
FIXTURE_TITLE = "Dexerion comparison: static viewport v1"


def probe_display(env=None):
    """Check local X11 display dependencies/geometry; never creates or captures a display."""
    env = os.environ if env is None else env
    display = env.get("DISPLAY", "")
    tools = {n: shutil.which(n, path=env.get("PATH", os.defpath))
             for n in ("xdpyinfo", "xdotool", "xprop", "import")}
    result = {"lane": LANE, "eligibleDisplay": False, "display": display or None,
              "tools": tools, "rootWidthPx": None, "rootHeightPx": None, "rootDepth": None,
              "hasWindowManager": False, "nativeHardwareAdmitted": False, "reasons": []}
    if not re.fullmatch(r":[0-9]{1,5}(?:\.[0-9]{1,3})?", display):
        result["reasons"].append("missing-or-not-local-x11-display")
    result["reasons"].extend(f"missing-tool:{n}" for n, value in tools.items() if not value)
    if result["reasons"]:
        return result

    def read(*args):
        return subprocess.run(args, env={**env, "LC_ALL": "C"}, capture_output=True,
                              timeout=5, text=True, check=True).stdout

    try:
        display_report = read(tools["xdpyinfo"], "-display", display)
        screen = int(display.rsplit(".", 1)[1]) if "." in display else 0
        found = re.search(rf"(?m)^screen #\s*{screen}:\s*\n(.*?)(?=^screen #|\Z)",
                          display_report, re.S)
        details = found.group(1) if found else ""
        size = re.search(r"(?m)^\s*dimensions:\s+(\d+)x(\d+) pixels\b", details)
        depth = re.search(r"(?m)^\s*depth of root window:\s+(\d+) planes\b", details)
        if not size or not depth:
            result["reasons"].append("unrecognized-root-geometry")
        else:
            result["rootWidthPx"], result["rootHeightPx"] = map(int, size.groups())
            result["rootDepth"] = int(depth[1])
            if result["rootDepth"] not in (24, 32):
                result["reasons"].append("unsupported-root-pixel-depth")
        wm = read(tools["xprop"], "-display", display, "-root", "_NET_SUPPORTING_WM_CHECK")
        result["hasWindowManager"] = bool(re.search(r"window id # (?!0x0\b)0x[0-9a-f]+", wm, re.I))
        if not result["hasWindowManager"]:
            result["reasons"].append("missing-activation-window-manager")
    except (OSError, subprocess.SubprocessError):
        result["reasons"].append("cannot-read-local-x11-display-or-window-manager")
    result["eligibleDisplay"] = not result["reasons"]
    return result


def audit_binary(role, path, expected_sha256):
    """Read only the final ELF bytes. Official provenance and launched PID ownership are separate."""
    if role not in ROLES or not isinstance(expected_sha256, str) or not re.fullmatch(r"[0-9a-f]{64}", expected_sha256):
        raise ValueError("known role and explicitly verified full SHA-256 are required")
    p = Path(path).resolve(strict=True)
    if p.name not in ROLES[role] or (role in ("edge", "chrome") and
                                    any("chromium" in part.lower() for part in p.parts)):
        raise ValueError(f"{role}: not the final product executable (no Chromium or wrapper aliases)")
    if not p.is_file() or not os.access(p, os.X_OK):
        raise ValueError(f"{role}: executable file not found")
    with p.open("rb") as f:
        info = os.fstat(f.fileno())
        elf = f.read(64)
        # ELF64, little endian, current, x86-64, ET_EXEC or position-independent ET_DYN.
        if (len(elf) != 64 or elf[:7] != b"\x7fELF\x02\x01\x01" or
                struct.unpack_from("<H", elf, 16)[0] not in (2, 3) or
                struct.unpack_from("<H", elf, 18)[0] != 62):
            raise ValueError(f"{role}: not a Linux x86_64 final ELF executable")
        f.seek(0)
        digest = hashlib.file_digest(f, "sha256").hexdigest()
        after = os.fstat(f.fileno())
        still = p.stat()
    identity = lambda s: (s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns, s.st_ctime_ns)
    if identity(info) != identity(after) or identity(info) != identity(still) or digest != expected_sha256:
        raise ValueError(f"{role}: executable bytes or file identity differ from independent pin")
    return {"role": role, "path": str(p), "sha256": digest, "bytes": info.st_size, "elf": "x86_64",
            "vendorProvenanceAndRunningOwnerRequired": True}


def scene_html():
    little = [("top", "left"), ("top", "right"), ("bottom", "left"), ("bottom", "right")]
    rects = [(f"{a}:{CORNERS_INSET}px;{b}:{CORNERS_INSET}px;width:{EDGE}px;height:{EDGE}px", rgb)
             for (a, b), rgb in zip(little, CORNERS)]
    rects += [(f"left:{x}px;top:{y}px;width:{w}px;height:{h}px", rgb) for x, y, w, h, rgb in SHAPES]
    markup = "".join(f'<i style="{css};background:#{rgb.hex()}"></i>' for css, rgb in rects)
    return (f'<!doctype html><html lang="en"><meta charset="utf-8">'
            f'<meta name="viewport" content="width=device-width,initial-scale=1">'
            f'<title>{FIXTURE_TITLE}</title>'
            f'<style>html,body{{margin:0;overflow:hidden;color-scheme:light;background:#{BACKGROUND.hex()}}}'
            f'main{{position:fixed;inset:0;background:#{BACKGROUND.hex()}}}'
            f'i{{display:block;position:absolute}}</style>'
            f'<main aria-label="{FIXTURE_TITLE}">{markup}</main></html>').encode()


@contextlib.contextmanager
def fixture_server(port=0):
    """Serve the readonly, static HTML on loopback only; no timers/observer/input API."""
    body = scene_html()
    digest = hashlib.sha256(body).hexdigest()
    served_gets = 0
    delivery_lock = threading.Lock()

    def successful_gets():
        with delivery_lock:
            return served_gets

    class Handler(http.server.BaseHTTPRequestHandler):
        def log_message(self, fmt, *args):
            pass

        def response(self, status):
            self.send_response(status)
            self.send_header("Content-Length", str(len(body) if status == 200 else 0))
            self.send_header("Cache-Control", "no-store")
            if status == 200:
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("X-Content-Type-Options", "nosniff")
                self.send_header("Content-Security-Policy",
                                 "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'")
                self.send_header("ETag", '"sha256-' + digest + '"')
            self.end_headers()
            if status == 200 and self.command == "GET":
                # This is successful body delivery only, never rendered-output proof.
                nonlocal served_gets
                if self.wfile.write(body) == len(body):
                    with delivery_lock:
                        served_gets += 1

        def read_only(self):
            host = f"127.0.0.1:{self.server.server_port}"
            status = (421 if self.headers.get_all("Host") != [host]
                      else 200 if self.path == "/static.html" else 404)
            self.response(status)

        do_GET = do_HEAD = read_only

        def do_POST(self):
            self.response(405)

    with http.server.ThreadingHTTPServer(("127.0.0.1", port), Handler) as server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield {"url": f"http://127.0.0.1:{server.server_port}/static.html",
                   "title": FIXTURE_TITLE, "bodySha256": digest, "lane": LANE,
                   "successfulGets": successful_gets}
        finally:
            server.shutdown()
            thread.join()


def check_size(w, h):
    if type(w) is not int or type(h) is not int or not 320 <= w <= 4096 or not 220 <= h <= 4096:
        raise ValueError("content clip must be 320..4096 by 220..4096 physical pixels")


def scene_rgb(w, h):
    check_size(w, h)
    raw = bytearray(BACKGROUND * (w * h))
    a, r, b = CORNERS_INSET, w-EDGE-CORNERS_INSET, h-EDGE-CORNERS_INSET
    corners = ((a, a), (r, a), (a, b), (r, b))
    tiles = tuple((x, y, EDGE, EDGE, color) for (x, y), color in zip(corners, CORNERS))
    for x, y, rw, rh, color in (*tiles, *SHAPES):
        pixels = color * rw
        for row in range(y, y+rh):
            p = (w*row+x)*3
            raw[p:p+len(pixels)] = pixels
    return bytes(raw)


def read_ppm(path):
    """Accept one P6 RGB8 image only. Preserve whitespace-valued pixels."""
    path = Path(path)
    if path.stat().st_size > 60 * 1024 * 1024:
        raise ValueError("PPM exceeds the permitted capture size")
    return parse_ppm(path.read_bytes())


def parse_ppm(raw):
    """In-memory entry for diagnostic pixels that must never be persisted."""
    if len(raw) > 60 * 1024 * 1024:
        raise ValueError("PPM exceeds the permitted capture size")
    if not raw.startswith(b"P6\n") and not re.match(rb"P6[ \t\r]", raw):
        raise ValueError("expected raw P6 RGB8 capture")
    pos, nums = 2, []
    while len(nums) != 3:
        found = re.match(rb"(?:[ \t\r\n]+|#[^\r\n]*(?:\r\n|\n|\r))+(\d{1,5})(?=[ \t\r\n])", raw[pos:pos+2048])
        if not found:
            raise ValueError("malformed P6 dimensions or max color value")
        nums.append(int(found[1]))
        pos += found.end()
    w, h, max_value = nums
    check_size(w, h)
    pos += 2 if raw[pos:pos+2] == b"\r\n" else 1
    if max_value != 255 or len(raw)-pos != 3*w*h:
        raise ValueError("wrong P6 color depth or incomplete/extra capture bytes")
    return w, h, raw[pos:]


def view_clip(w, h, image, width, height, x=0, y=0):
    """Extract only comparable page pixels, excluding the four fixed native corners."""
    for row in range(height):
        mask = CORNERS_INSET if row < CORNERS_INSET or row >= height-CORNERS_INSET else 0
        start = (w*(y+row)+x+mask)*3
        yield image[start:start+3*(width-2*mask)]


def _clip_record(rw, rh, width, height, x, y, expected):
    return {"x": x, "y": y, "widthPx": width, "heightPx": height, "rootWidthPx": rw, "rootHeightPx": rh,
            "viewportRgbSha256": hashlib.sha256(expected).hexdigest(),
            "comparedPixels": len(expected)//3, "excludedCornerSquaresPx": [CORNERS_INSET, CORNERS_INSET]}


def _tile_points(rw, rh, image, color):
    line, origin, points = color*EDGE, 0, set()
    while (off := image.find(line, origin)) != -1:
        origin = off+1
        if off % 3:
            continue
        y, x = divmod(off//3, rw)
        if x+EDGE > rw or y+EDGE > rh:
            continue
        rows = (off+row*rw*3 for row in range(EDGE))
        if all(image[p:p+EDGE*3] == line for p in rows):
            points.add((x, y))
            if len(points) > 32:
                raise ValueError("too many candidate visual tiles: cannot calibrate uniquely")
    return points


class CaptureCalibrationError(ValueError):
    """Fixed calibration tags and counts; no raw screenshot/proc data."""
    MESSAGES = {
        "malformed_capture": "malformed calibration PPM",
        "ambiguous_tiles": "ambiguous calibration: too many candidate visual tiles",
        "missing_fiducials": "no unique exact viewport to calibrate: missing four full fiducials",
        "fiducial_geometry": "no unique exact viewport to calibrate: incompatible fiducial geometry",
        "pixel_mismatch": "no unique exact viewport to calibrate: full content pixels differ",
        "ambiguous_viewport": "ambiguous calibration: multiple exact visible viewports",
    }

    def __init__(self, tag, tile_counts=()):
        self.tag, self.tile_counts = tag, tuple(tile_counts)
        super().__init__(self.MESSAGES[tag])


def discover_capture(path):
    """Find a unique exact viewport geometry, for unscored calibration before fixing the window size."""
    try:
        rw, rh, image = read_ppm(path)
    except ValueError:
        raise CaptureCalibrationError("malformed_capture") from None
    try:
        tl, tr, bl, br = (_tile_points(rw, rh, image, rgb) for rgb in CORNERS)
    except ValueError:
        raise CaptureCalibrationError("ambiguous_tiles") from None
    counts = tuple(len(points) for points in (tl, tr, bl, br))
    if not all(counts):
        raise CaptureCalibrationError("missing_fiducials", counts)
    a, matches, has_geometry = CORNERS_INSET, [], False
    for xl, yt in tl:
        x, y = xl-a, yt-a
        if x < 0 or y < 0:
            continue
        for xr, _ in ((xr, yr) for xr, yr in tr if yr == yt):
            width = xr-xl+2*a+EDGE
            for _, yb in ((xb, yb) for xb, yb in bl if xb == xl):
                height = yb-yt+2*a+EDGE
                if ((xr, yb) not in br or not 320 <= width <= 4096 or not 220 <= height <= 4096
                        or x+width > rw or y+height > rh):
                    continue
                has_geometry = True
                expected = b"".join(view_clip(width, height, scene_rgb(width, height), width, height))
                if b"".join(view_clip(rw, rh, image, width, height, x, y)) == expected:
                    matches.append(_clip_record(rw, rh, width, height, x, y, expected))
                    if len(matches) > 1:
                        raise CaptureCalibrationError("ambiguous_viewport", counts)
    if not matches:
        raise CaptureCalibrationError("pixel_mismatch" if has_geometry else "fiducial_geometry", counts)
    return {**matches[0], "unscoredGeometryCalibrationOnly": True}


def prove_capture(path, width, height, expected=None):
    """Find the exact physical viewport and covered pixels in a composited root capture."""
    expected = (b"".join(view_clip(width, height, scene_rgb(width, height), width, height))
                if expected is None else expected)
    w, h, image = read_ppm(path)
    if w < width or h < height:
        raise ValueError("capture is smaller than the preregistered viewport")
    top_left, top_right, bottom_left, bottom_right = (c*EDGE for c in CORNERS)
    found, offset = [], 0
    while (off := image.find(top_left, offset)) != -1:
        offset = off+1
        if off % 3:
            continue
        y, x = divmod(off//3, w)
        a, r, b = CORNERS_INSET, width-EDGE-CORNERS_INSET, height-EDGE-CORNERS_INSET
        y, x = y-a, x-a
        if x < 0 or y < 0 or x+width > w or y+height > h:
            continue
        def core(line, start):
            pc = (w*(y+line)+x+start)*3
            return image[pc:pc+EDGE*3]
        if core(a, r) != top_right or core(b, a) != bottom_left or core(b, r) != bottom_right:
            continue
        if b"".join(view_clip(w, h, image, width, height, x, y)) == expected:
            found.append((x, y))
        if len(found) > 1:
            raise ValueError("ambiguous capture: multiple exact visible viewports")
    if not found:
        raise ValueError("no unique exact viewport: wrong content, dimensions, scaling or obstruction")
    x, y = found[0]
    return _clip_record(w, h, width, height, x, y, expected)


def prove_equal(captures, width, height):
    """Inputs role:(before_ppm, after_ppm), all one display, one fixed visible scene."""
    if set(captures) != set(ROLES) or any(len(p) != 2 for p in captures.values()):
        raise ValueError("provide the three real-browser roles with pre and post captures")
    paths = [Path(p).resolve(strict=True) for pair in captures.values() for p in pair]
    if len(set(paths)) != 6 or len({(p.stat().st_dev, p.stat().st_ino) for p in paths}) != 6:
        raise ValueError("separate original pre and post captures are required")
    expected = b"".join(view_clip(width, height, scene_rgb(width, height), width, height))
    results = {role: [prove_capture(path, width, height, expected) for path in captures[role]]
               for role in ROLES}
    if len({(r["rootWidthPx"], r["rootHeightPx"]) for rr in results.values() for r in rr}) != 1:
        raise ValueError("captures have mismatched reference display geometry")
    if any((rr[0]["x"], rr[0]["y"]) != (rr[1]["x"], rr[1]["y"]) for rr in results.values()):
        raise ValueError("viewport moved in a browser arm")
    return {"lane": LANE, "equalPhysicalViewportEndpoints": True,
            "endpointEvidenceOnly": True, "ownedForegroundContinuityRequired": True,
            "nativeHardwareAdmitted": False, "arms": results}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="action", required=True)
    sub.add_parser("display")
    discover = sub.add_parser("discover")
    discover.add_argument("capture")
    server = sub.add_parser("serve")
    server.add_argument("--port", type=int, default=0)
    binary = sub.add_parser("binary")
    binary.add_argument("role", choices=ROLES)
    binary.add_argument("path")
    binary.add_argument("sha256")
    equal = sub.add_parser("equal")
    for role in ROLES:
        equal.add_argument(f"--{role}", nargs=2, required=True, metavar=("BEFORE", "AFTER"))
    equal.add_argument("--width", type=int, required=True)
    equal.add_argument("--height", type=int, required=True)
    args = parser.parse_args(argv)
    try:
        if args.action == "serve":
            with fixture_server(args.port) as value:
                print(json.dumps({k: v for k, v in value.items() if k != "successfulGets"}), flush=True)
                try:
                    threading.Event().wait()
                except KeyboardInterrupt:
                    pass
            return 0
        if args.action == "display":
            value = probe_display()
            print(json.dumps(value, indent=2))
            return 0 if value["eligibleDisplay"] else 1
        if args.action == "binary":
            value = audit_binary(args.role, args.path, args.sha256)
        elif args.action == "discover":
            value = discover_capture(args.capture)
        else:
            value = prove_equal({r: getattr(args, r) for r in ROLES}, args.width, args.height)
        print(json.dumps(value, indent=2))
        return 0
    except (OSError, ValueError) as e:
        print(json.dumps({"hold": str(e), "nativeHardwareAdmitted": False}))
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
