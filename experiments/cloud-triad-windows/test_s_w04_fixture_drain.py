"""Real loopback worker drain with inert HTTP only; no Windows/browser."""
from http.client import HTTPConnection, RemoteDisconnected
from threading import Event, Thread
from time import monotonic
from urllib.parse import urlsplit
from unittest import TestCase, mock

import qualify_retained as q
import retained_fixture as rf


def get(url):
    path = urlsplit(url)
    c = HTTPConnection(path.hostname, path.port, timeout=3.5)
    try:
        c.request("GET", path.path)
        res = c.getresponse()
        res.read()
        return res.status
    finally:
        c.close()


class W04FixtureDrainTest(TestCase):
    def test_drain_cannot_publish_before_recognized_late_get_updates_ledger(self):
        entered, release, finished, exiting = (Event() for _ in range(4))
        responses = []
        scene = q.v6.vis.scene_html()
        with rf.retained_server(scene,1) as (lab,urls):
            self.assertEqual(get(urls[0]), 200)
            lab.mark(0,dict(page=lab.keys[0],doc="0"*32,n=1,w=890,h=615,dpr=1000))
            lab.advance("timed")
            lab.advance("done")
            # This is what the old qualify_arm admitted too early.
            self.assertEqual(lab.receipt()["tabCount"],1)
            actual = lab.deliver
            def delayed(*args):
                entered.set()
                if not release.wait(1.5):
                    raise AssertionError("test did not release late worker")
                try:
                    return actual(*args)
                finally:
                    finished.set()
            # Hold the real accepted GET worker until server_close begins
            # so it can only mutate the ledger during fixture teardown.
            lab.deliver = delayed
            original_close = rf.ThreadingHTTPServer.server_close
            def kick_close(server):
                if exiting.is_set():
                    release.set()
                return original_close(server)
            late = Thread(target=lambda:responses.append(get(urls[0])), daemon=True)
            late.start()
            self.assertTrue(entered.wait(1.0))
            exiting.set()
            # Patch persists after yield until server actually exits below.
            patch = mock.patch.object(rf.ThreadingHTTPServer, "server_close", kick_close)
            patch.start()
            self.addCleanup(patch.stop)
        self.assertTrue(finished.is_set())
        late.join(1)
        self.assertEqual(responses,[409])
        with self.assertRaises(rf.Hold) as err:
            lab.receipt()
        self.assertIs(err.exception.reason,rf.Reason.RELOAD_OR_DUPLICATE)

    def test_worker_timeout_never_claims_complete_drain(self):
        started, release, worker_done = Event(),Event(),Event()
        original = rf.BaseHTTPRequestHandler.handle_one_request
        def stuck(self):
            started.set()
            release.wait(2)
            try:
                return original(self)
            finally:
                worker_done.set()
        # Force an already accepted worker to outlive a small test budget
        # without sleeping for the production timeout. Timeout must HOLD.
        with mock.patch.object(rf.BaseHTTPRequestHandler,"handle_one_request",stuck),              mock.patch.object(rf,"DRAIN_SECONDS",.7),              self.assertRaises(rf.Hold) as err:
            try:
                with rf.retained_server(q.v6.vis.scene_html(),1) as (_lab,urls):
                    from socket import create_connection
                    u=urlsplit(urls[0])
                    conn=create_connection((u.hostname,u.port),timeout=1)
                    self.assertTrue(started.wait(1))
                    start=monotonic()
            finally:
                release.set()
                conn.close()
        self.assertIs(err.exception.reason,rf.Reason.HTTP_DRAIN_UNVERIFIED)
        self.assertLess(monotonic()-start,1.6)
        self.assertTrue(worker_done.wait(1))

    def test_drain_variant_is_explicit_and_not_optional_for_stage2(self):
        self.assertEqual(q.DRAIN_CONTRACT,"bounded-http-workers-v1")

    def test_real_loopback_request_cap_never_claims_complete_drain(self):
        with mock.patch.object(rf, "MAX_REQUESTS", 1), self.assertRaises(rf.Hold) as err:
            with rf.retained_server(q.v6.vis.scene_html(),1) as (_lab,urls):
                self.assertEqual(get(urls[0]),200)
                with self.assertRaises((RemoteDisconnected, ConnectionResetError)):
                    get(urls[0])
        self.assertIs(err.exception.reason,rf.Reason.HTTP_DRAIN_UNVERIFIED)

    def test_pending_unaccepted_listener_queue_holds_without_ledger_readout(self):
        with mock.patch.object(rf, "select", return_value=([object()],[],[])), \
             self.assertRaises(rf.Hold) as err:
            with rf.retained_server(q.v6.vis.scene_html(),1) as (_lab,urls):
                self.assertEqual(get(urls[0]),200)
        self.assertIs(err.exception.reason,rf.Reason.HTTP_DRAIN_UNVERIFIED)
