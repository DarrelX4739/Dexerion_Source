"""Real loopback + synthetic PPM/ELF tests only; never opens a display or launches a browser."""

import hashlib
import http.client
from pathlib import Path
import socket
import struct
import time
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from urllib.parse import urlsplit

from visual_preflight import (
    CaptureCalibrationError, FIXTURE_TITLE, LANE, ROLES, audit_binary, discover_capture, fixture_server, probe_display,
    prove_capture, prove_equal, read_ppm, scene_rgb,
)


class Display(unittest.TestCase):
    def test_no_display_or_tcp_display_is_not_opened(self):
        with patch("visual_preflight.shutil.which", return_value="/test/tool"), \
                patch("visual_preflight.subprocess.run") as run:
            for display in ("", "public.example:1", "localhost:4", "unix/:1"):
                result = probe_display({"DISPLAY": display})
                self.assertFalse(result["eligibleDisplay"])
                self.assertFalse(result["nativeHardwareAdmitted"])
                self.assertIn("missing-or-not-local-x11-display", result["reasons"])
            run.assert_not_called()

    def test_display_checks_root_geometry_and_activation_manager(self):
        def which(name, path=None):
            return f"/test/{name}"
        def fake_run(args, **kwargs):
            value = unittest.mock.Mock()
            value.stdout = ("name of display: :99.0\nscreen #0:\n  dimensions:    1440x1024 pixels "
                            "(381x271 millimeters)\n  depth of root window:    24 planes\n"
                            "screen #1:\n  dimensions:    1280x900 pixels\n"
                            if args[0].endswith("xdpyinfo")
                            else "_NET_SUPPORTING_WM_CHECK(WINDOW): window id # 0x200207\n")
            return value
        with patch("visual_preflight.shutil.which", side_effect=which), \
                patch("visual_preflight.subprocess.run", side_effect=fake_run):
            result = probe_display({"DISPLAY": ":99.0"})
            self.assertTrue(result["eligibleDisplay"])
            self.assertEqual((result["rootWidthPx"], result["rootHeightPx"], result["rootDepth"]), (1440, 1024, 24))
            self.assertFalse(result["nativeHardwareAdmitted"])
            self.assertFalse(probe_display({"DISPLAY": ":99.1"})["eligibleDisplay"])
        with patch("visual_preflight.shutil.which", side_effect=which), \
                patch("visual_preflight.subprocess.run", side_effect=OSError("display unavailable")):
            self.assertIn("cannot-read-local-x11-display-or-window-manager",
                          probe_display({"DISPLAY": ":99"})["reasons"])

    def test_no_manager_is_hold_not_software_pass(self):
        with patch("visual_preflight.shutil.which", return_value="/test/tool"), \
                patch("visual_preflight.subprocess.run") as run:
            run.side_effect = [
                unittest.mock.Mock(stdout="screen #0:\n  dimensions:    1440x1024 pixels\n"
                                          "  depth of root window:    24 planes\n"),
                unittest.mock.Mock(stdout="_NET_SUPPORTING_WM_CHECK:  no such atom on any window.\n"),
            ]
            self.assertIn("missing-activation-window-manager", probe_display({"DISPLAY": ":99"})["reasons"])


class Binary(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name)

    def elf(self, folder, name, arch=62):
        path = self.base / folder / name
        path.parent.mkdir(parents=True, exist_ok=True)
        blob = bytearray(64)
        blob[:7] = b"\x7fELF\x02\x01\x01"
        struct.pack_into("<HH", blob, 16, 3, arch)
        path.write_bytes(blob + name.encode())
        path.chmod(0o700)
        return path, hashlib.sha256(path.read_bytes()).hexdigest()

    def test_pin_validates_role_elf_architecture_and_full_digest(self):
        for role, leaf in (("dexerion", "dexerion-bin"), ("chrome", "chrome"), ("edge", "msedge")):
            p, h = self.elf(role, leaf)
            proof = audit_binary(role, p, h)
            self.assertEqual(proof["sha256"], h)
            self.assertTrue(proof["vendorProvenanceAndRunningOwnerRequired"])
            with self.assertRaisesRegex(ValueError, "independent pin"):
                audit_binary(role, p, "a"*64)
        wrong, h = self.elf("arm64", "chrome", 183)
        with self.assertRaisesRegex(ValueError, "x86_64 final ELF"):
            audit_binary("chrome", wrong, h)

    def test_chromium_paths_and_launcher_aliases_are_rejected(self):
        path, h = self.elf("chromium", "chrome")
        alias = self.base / "chrome"
        alias.symlink_to(path)
        with self.assertRaisesRegex(ValueError, "Chromium or wrapper"):
            audit_binary("chrome", alias, h)
        wrapper = self.base / "msedge"
        wrapper.write_bytes(b"#!/bin/sh\nexit 0\n")
        wrapper.chmod(0o700)
        with self.assertRaisesRegex(ValueError, "x86_64 final ELF"):
            audit_binary("edge", wrapper, hashlib.sha256(wrapper.read_bytes()).hexdigest())


class Fixture(unittest.TestCase):
    def test_real_loopback_serves_read_only_static_page_with_exact_pin(self):
        with fixture_server() as fixture:
            info = urlsplit(fixture["url"])
            self.assertEqual(info.hostname, "127.0.0.1")
            self.assertEqual(fixture["lane"], LANE)

            def fetch(path, verb="GET", headers=None):
                c = http.client.HTTPConnection(info.hostname, info.port, timeout=2)
                try:
                    c.request(verb, path, headers=headers or {})
                    r = c.getresponse()
                    return (r.status, dict(r.getheaders()), r.read())
                finally:
                    c.close()

            self.assertEqual(fixture["successfulGets"](), 0)
            code, hdr, body = fetch("/static.html")
            # Body send completes before the lock-protected delivery counter guard.
            until = time.monotonic() + .5
            while not fixture["successfulGets"]() and time.monotonic() < until:
                time.sleep(.01)
            self.assertEqual(fixture["successfulGets"](), 1)
            self.assertEqual(code, 200)
            self.assertEqual(hashlib.sha256(body).hexdigest(), fixture["bodySha256"])
            self.assertEqual(hdr["Content-Length"], str(len(body)))
            self.assertIn(FIXTURE_TITLE.encode(), body)
            self.assertNotRegex(body.decode(), r"<script|https?://|setInterval|setTimeout|<iframe|<form|<img")
            self.assertEqual(hdr["Content-Security-Policy"].split(";")[0], "default-src 'none'")
            self.assertEqual(fetch("/static.html", "HEAD")[2], b"")
            self.assertEqual(fetch("/static.html", "POST")[0], 405)
            self.assertEqual(fetch("/static.html?wrong=true")[0], 404)
            self.assertEqual(fetch("http://127.0.0.1:" + str(info.port) + "/static.html")[0], 404)
            self.assertEqual(fetch("/static.html", headers={"Host": "localhost:" + str(info.port)})[0], 421)
            with socket.create_connection((info.hostname, info.port), timeout=2) as c:
                host = f"Host: 127.0.0.1:{info.port}\r\n".encode()
                c.sendall(b"GET /static.html HTTP/1.1\r\n" + host + host + b"\r\n")
                self.assertRegex(c.makefile("rb").readline(), rb"HTTP/1\.0 421")
            self.assertEqual(fixture["successfulGets"](), 1)


class Pixels(unittest.TestCase):
    w, h = 320, 240

    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name)

    def image(self, leaf, viewport=(320, 240), placements=((24, 34),), root=(820, 500),
              damage=False, partial=False, special_header=False, native_corners=False):
        rw, rh = root
        canvas = bytearray(b" \t\n"*(rw*rh))
        w, h = viewport
        picture = scene_rgb(w, h)
        for x, y in placements:
            for j in range(h):
                at = ((y+j)*rw+x)*3
                canvas[at:at+w*3] = picture[j*w*3:(j+1)*w*3]
            if damage or partial:
                at = ((y+(30 if damage else 12))*rw+x+(50 if damage else 12))*3
                canvas[at:at+3] = b"\0\0\0"
            if native_corners:
                for cx, cy in ((x, y), (x+w-12, y), (x, y+h-12), (x+w-12, y+h-12)):
                    for row in range(cy, cy+12):
                        at = (row*rw+cx)*3
                        canvas[at:at+36] = b"\0"*36
        path = self.base / leaf
        header = (f"P6\r\n# deliberate header comment\r\n{rw} {rh}\r\n255\r\n"
                  if special_header else f"P6\n{rw} {rh}\n255\n")
        path.write_bytes(header.encode() + canvas)
        return path

    def pair(self):
        return {r: (self.image(r+"_before", placements=((24+i, 34+i),)),
                    self.image(r+"_after", placements=((24+i, 34+i),))) for i, r in enumerate(ROLES)}

    def test_equal_exact_work_is_independent_of_chrome_offset_per_product(self):
        results = prove_equal(self.pair(), self.w, self.h)
        self.assertTrue(results["equalPhysicalViewportEndpoints"])
        self.assertTrue(results["ownedForegroundContinuityRequired"])
        self.assertFalse(results["nativeHardwareAdmitted"])
        self.assertEqual(len({p["viewportRgbSha256"] for pair in results["arms"].values() for p in pair}), 1)
        self.assertEqual([pair[0]["x"] for pair in results["arms"].values()], [24, 25, 26])

    def test_content_error_scaling_and_clipping_are_not_equal(self):
        for item in (self.image("damage", damage=True),
                     self.image("boundary", partial=True),
                     self.image("differentExtent", viewport=(321, 241))):
            with self.assertRaisesRegex(ValueError, "no unique exact viewport"):
                prove_capture(item, self.w, self.h)

    def test_fixed_corner_masks_admit_real_view_shape_not_displaced_pixels(self):
        with_corners = prove_capture(self.image("rounded", native_corners=True), self.w, self.h)
        normal = prove_capture(self.image("square"), self.w, self.h)
        self.assertEqual(with_corners, normal)
        self.assertEqual(with_corners["comparedPixels"], self.w*self.h-4*12*12)
        self.assertEqual(with_corners["excludedCornerSquaresPx"], [12, 12])

    def test_discovery_calibrates_full_viewport_not_just_markers(self):
        ready = self.image("calibration", viewport=(377, 281), placements=((71, 89),), native_corners=True)
        observation = discover_capture(ready)
        self.assertTrue(observation.pop("unscoredGeometryCalibrationOnly"))
        self.assertEqual(observation, prove_capture(ready, 377, 281))
        self.assertEqual((observation["x"], observation["y"]), (71, 89))
        with self.assertRaisesRegex(ValueError, "no unique exact viewport"):
            discover_capture(self.image("hidden-calibration", damage=True))

    def test_discovery_failure_tags_do_not_include_raw_pixels(self):
        unknown = self.base / "not-an-image"
        unknown.write_bytes(b"private bytes, not ppms")
        misplaced = self.image("shifted")
        data = bytearray(misplaced.read_bytes())
        # Relocate the full top-right marker downward, keeping all
        # four exact color tiles in the root but no rectangular geometry.
        offset = len(b"P6\n820 500\n255\n")
        right = 24 + 320 - 12 - 8
        start = 34 + 12
        for row in range(8):
            at = offset + ((start + row) * 820 + right) * 3
            data[at:at + 24] = bytes.fromhex("172635") * 8
        for row in range(8):
            at = offset + ((start + 12 + row) * 820 + right) * 3
            data[at:at + 24] = bytes.fromhex("37d89a") * 8
        misplaced.write_bytes(data)
        cases = [
            (unknown, "malformed_capture", ()),
            (self.image("missing", partial=True), "missing_fiducials", (0, 1, 1, 1)),
            (self.image("different", damage=True), "pixel_mismatch", (1, 1, 1, 1)),
            (misplaced, "fiducial_geometry", (1, 1, 1, 1)),
        ]
        for path, tag, counts in cases:
            with self.assertRaises(CaptureCalibrationError) as caught:
                discover_capture(path)
            self.assertEqual((caught.exception.tag,caught.exception.tile_counts),(tag,counts))
            self.assertNotIn("private bytes",str(caught.exception))

    def test_duplicate_viewports_ambiguous(self):
        twice = self.image("twice", placements=((22, 18), (360, 18)))
        with self.assertRaisesRegex(ValueError, "multiple exact visible viewports"):
            prove_capture(twice, self.w, self.h)
        with self.assertRaisesRegex(ValueError, "ambiguous calibration"):
            discover_capture(twice)

    def test_same_file_moving_viewport_or_altered_display_do_not_join(self):
        p = self.pair()
        p["edge"] = (p["edge"][0], p["edge"][0])
        with self.assertRaisesRegex(ValueError, "separate original"):
            prove_equal(p, self.w, self.h)
        p["edge"] = (p["edge"][0], self.image("edge_moved", placements=((27, 41),)))
        with self.assertRaisesRegex(ValueError, "moved"):
            prove_equal(p, self.w, self.h)
        p["edge"] = (p["edge"][0], self.image("otherdisplay", root=(830, 501)))
        with self.assertRaisesRegex(ValueError, "display geometry"):
            prove_equal(p, self.w, self.h)

    def test_ppm_comments_and_whitespace_pixels_preserved_bad_sizes_rejected(self):
        good = self.image("comment", special_header=True)
        self.assertEqual(read_ppm(good)[2][:3], b" \t\n")
        self.assertEqual(prove_capture(good, self.w, self.h)["x"], 24)
        unknown = self.base / "bad"
        for image in (b"P3\n1 1\n255\n0 0 0", good.read_bytes()[:-1], good.read_bytes() + b"\n"):
            unknown.write_bytes(image)
            with self.assertRaises(ValueError):
                read_ppm(unknown)


if __name__ == "__main__":
    unittest.main()
