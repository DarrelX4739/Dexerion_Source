"""Fixture transport uses loopback only; raster frames are synthetic PPMs."""
from hashlib import sha256
from html.parser import HTMLParser
import socket
from time import monotonic, perf_counter_ns, sleep
from unittest import TestCase
from urllib.parse import urlsplit

import navigation_burst_fixture as f
from test_cloud_reading_fixture import approved, mock_ppm, model_view


class Tags(HTMLParser):
    def __init__(self):
        super().__init__()
        self.tags = []

    def handle_starttag(self, name, attrs):
        self.tags.append((name, dict(attrs)))


def wire(url, options=None):
    u = urlsplit(url)
    path = u.path.encode() if options is None else options
    host = u.netloc.encode()
    return b"GET "+path+b" HTTP/1.1\r\nHost: "+host+b"\r\nConnection: close\r\n\r\n"


def get(url, request=None):
    u = urlsplit(url)
    assert u.hostname == "127.0.0.1" and u.port > 0
    raw = bytearray()
    with socket.create_connection((u.hostname, u.port), timeout=2.0) as client:
        client.sendall(wire(url) if request is None else request)
        while True:
            piece = client.recv(4096)
            if not piece:
                break
            raw.extend(piece)
            assert len(raw) <= 8192
    header, body = bytes(raw).split(b"\r\n\r\n", 1)
    return int(header.split(b" ")[1]), header, body


class FixtureTests(TestCase):
    def trip(self, ledger, urls):
        (base, target) = urls
        first = get(base)
        self.assertEqual(first[0], 200)
        ledger.arm_target()
        left = perf_counter_ns()
        seen = get(target)
        self.assertEqual(seen[0], 200)
        right = perf_counter_ns()
        return (first, seen), (left, left, right)

    def finish(self, ledger, stamps):
        left, right, end = stamps
        return ledger.finish(enter_left_ns=left, enter_right_ns=right, last_cpu_left_ns=end)

    def test_only_two_pinned_plain_bodies_and_constant_embedded_icon(self):
        bodies = f.pinned_bodies()
        self.assertEqual(tuple(map(len, bodies)), (3574, 3574))
        self.assertEqual(tuple(sha256(x).hexdigest() for x in bodies), f.BODY_SHA)
        self.assertNotEqual(*f.BODY_SHA)
        for i, html in enumerate(bodies):
            self.assertEqual(html.replace(f.FAVICON, b"", 1), f.article.body(i))
            tags = Tags()
            tags.feed(html.decode("ascii"))
            self.assertNotIn("script", [name for name, _ in tags.tags])
            self.assertEqual([name for name, z in tags.tags if "src" in z], [])
            external = [(tag, z["href"]) for tag, z in tags.tags if "href" in z]
            self.assertEqual(len(external), 1)
            self.assertEqual(external[0][0], "link")
            self.assertTrue(external[0][1].startswith("data:image/png;base64,"))

    def test_actual_local_roundtrip_exact_digest_lifecycle_and_listener_close(self):
        with f.serve() as (ledger, urls):
            baseline, target = map(urlsplit, urls)
            self.assertEqual((baseline.scheme, baseline.hostname), ("http", "127.0.0.1"))
            self.assertEqual((target.scheme, target.netloc), (baseline.scheme, baseline.netloc))
            self.assertRegex(baseline.path, r"^/owned-navigation/[a-f0-9]{32}/0$")
            self.assertEqual(target.path, baseline.path[:-1]+"1")
            bodies, stamps = self.trip(ledger, urls)
            for i, (status, header, body) in enumerate(bodies):
                self.assertEqual(status, 200)
                self.assertEqual(body, f.pinned_bodies()[i])
                self.assertIn(b"Cache-Control: no-store", header)
                self.assertIn(b"Content-Security-Policy: "+f.CSP, header)
                self.assertIn(b"Content-Length: 3574", header)
                self.assertNotIn(b"Location:", header)
            with self.assertRaisesRegex(f.Hold, "transport_unverified"):
                self.finish(ledger, stamps)
        self.assertEqual(self.finish(ledger, stamps), {"format": f.FORMAT, "fixtureDeliveries": 2})
        with self.assertRaises(OSError):
            socket.create_connection((baseline.hostname, baseline.port), timeout=0.4)

    def test_absolute_path_wrong_nonce_extra_socket_path_and_non_get(self):
        base = "/owned-navigation/"+("a"*32)+"/0"
        u = "http://127.0.0.1:8000"+base
        host = b"127.0.0.1:8000"
        token = b"a"*32
        good = wire(u)
        self.assertEqual(f.route(good, host, token), (200, 0))
        for changes, status in (
            (wire(u, u.encode()), 404), (wire(u, b"/favicon.ico"), 404),
            (wire(u, (base+"?dup=1").encode()), 404),
            (wire(u, base.encode().replace(b"a"*32, b"b"*32)), 404),
            (wire(u, base[:-1].encode()+b"2"), 404),
            (good.replace(b"GET ", b"POST "), 405),
            (good.replace(host, b"localhost:8000"), 421),
            (good.replace(b"Connection:", b"Host:"), 400),
            (good.replace(b"Connection: close", b"Range: bytes=0-5"), 400),
            (good.replace(b"Connection: close", b"Content-Length: 0"), 400),
            (good.replace(b"Connection: close", b"Authorization: not-a-credential"), 400),
            (good.replace(b"Connection: close", b"Cookie: test-only=x"), 400),
            (good.replace(b"Connection: close", b"If-None-Match: oem"), 400),
            (good+b"fake", 400),
        ):
            self.assertEqual(f.route(changes, host, token), (status, None))

    def test_unexpected_actual_get_poison_after_two_valid_then_no_result(self):
        with f.serve() as (ledger, urls):
            _, stamps = self.trip(ledger, urls)
            status, hdr, body = get(urls[0], wire(urls[0], b"/favicon.ico"))
            self.assertEqual((status, body), (404, b""))
            self.assertNotIn(b"Location", hdr)
        with self.assertRaisesRegex(f.Hold, "transport_unverified"):
            self.finish(ledger, stamps)

    def test_duplicate_and_unarmed_target_never_succeed(self):
        with f.serve() as (ledger, urls):
            self.assertEqual(get(urls[1])[0], 409)
            self.assertEqual(get(urls[0])[0], 409)
            with self.assertRaisesRegex(f.Hold, "baseline_unverified"):
                ledger.arm_target()
        with f.serve() as (ledger, urls):
            _, stamps = self.trip(ledger, urls)
            self.assertEqual(get(urls[1])[0], 409)
        with self.assertRaises(f.Hold):
            self.finish(ledger, stamps)

    def test_early_target_or_late_body_does_not_fit_native_enter(self):
        with f.serve() as (ledger, urls):
            _, (lo, _, last) = self.trip(ledger, urls)
        with self.assertRaisesRegex(f.Hold, "input_transport_unbound"):
            self.finish(ledger, (last, last, last+1))
        with self.assertRaisesRegex(f.Hold, "input_transport_unbound"):
            self.finish(ledger, (lo, lo, lo+1))

    def test_partial_active_handler_drained_and_blocks_acceptance(self):
        extra = None
        try:
            with f.serve() as (ledger, urls):
                _, stamps = self.trip(ledger, urls)
                u = urlsplit(urls[0])
                extra = socket.create_connection((u.hostname, u.port), timeout=1.5)
                extra.sendall(b"GET /unfinished")
                deadline = monotonic()+0.8
                while ledger._sockets < 3 and monotonic() < deadline:
                    sleep(0.01)
                self.assertEqual(ledger._sockets, 3)
                before_close = monotonic()
            self.assertLess(monotonic()-before_close, 2.5)
            with self.assertRaises(f.Hold):
                self.finish(ledger, stamps)
        finally:
            if extra is not None:
                extra.close()

    def test_whole_reference_required_and_exact_raster_origin_is_paired(self):
        left, right = mock_ppm(0), mock_ppm(1)
        article = f.article
        full = approved([article.from_native_ppm(left), article.from_native_ppm(right),
                         *(model_view(i,0) for i in range(2,5))])
        self.assertEqual(f.verify_view(left, slot=0, **full).slot, 0)
        self.assertTrue(f.verify_visible(left, right, **full)["fixedGeometryAndBroadContentMatch"])
        with self.assertRaisesRegex(f.Hold, "reference_unverified"):
            f.verify_visible(left, right, **{**full, "reviewed_reference":full["reviewed_reference"][:2]})
        with self.assertRaisesRegex(f.Hold, "reference_unverified"):
            f.verify_visible(left, right, **{**full, "approved_reference_sha256":"a"*64})
        for wrong in (left, mock_ppm(1, text="none"), mock_ppm(1, text="wrong"),
                      mock_ppm(1, origins=((35,44),))):
            with self.assertRaisesRegex(f.Hold, "presented_output_unverified"):
                f.verify_visible(left, wrong, **full)
