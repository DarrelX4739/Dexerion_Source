"""Private caller-only synthetic proof; never run a browser."""
from io import StringIO
from contextlib import redirect_stdout
import json
import socket
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import run_typing_time_shift as t


def ppm(w,h,rect=None):
    p=bytearray(w*h*3)
    if rect:
        x,y,x2,y2=rect
        for yy in range(y,y2):
            for xx in range(x,x2):
                off=(yy*w+xx)*3
                p[off:off+3]=b"\xff\xff\xff"
    return f"P6\n{w} {h}\n255\n".encode()+p


class Caller(unittest.TestCase):
    def test_profile_is_new_fixed_and_has_no_external_provider_mode(self):
        with tempfile.TemporaryDirectory() as f:
            profile=Path(f)
            self.assertEqual(t.local_search_profile(profile,"check"),["--user-data-dir="+f])
            cfg=json.loads((profile/"settings.json").read_text())
            self.assertEqual(cfg["searchEngine"],"custom")
            self.assertTrue(cfg["customSearchUrl"].startswith("http://127.0.0.1:65534/"))
            self.assertEqual(cfg["whatsNewSeenVersion"],"check")
            with self.assertRaises(FileExistsError):
                t.local_search_profile(profile,"cannot-overwrite")

    def test_visible_chrome_change_and_caret_only_reject(self):
        w,h=950,720
        baseline=ppm(w,h)
        self.assertTrue(t.changed_toolbar(baseline,ppm(w,h,(180,23,205,39)),(70,70)))
        self.assertFalse(t.changed_toolbar(baseline,ppm(w,h,(190,30,191,49)),(70,70)))
        self.assertFalse(t.changed_toolbar(baseline,ppm(w,h,(190,100,240,140)),(70,70)))

    def test_no_navigation_needs_closed_single_admitted_route(self):
        x=t.fixture.Ledger()
        self.assertTrue(x.claim(0,100))
        x.complete(0,200,300)
        with self.assertRaises(t.prior.Hold):
            t.no_navigation(x)
        x._drained()
        self.assertTrue(t.no_navigation(x))
        other=t.fixture.Ledger()
        self.assertTrue(other.claim(0,100))
        other.complete(0,200,300)
        self.assertFalse(other.claim(1,800))
        other._drained()
        with self.assertRaises(t.prior.Hold):
            t.no_navigation(other)

    def test_project_only_closed_label_on_failure(self):
        def fail(args,note):
            note("address_input_or_sampling")
            raise OSError("raw path contains synthetic fixture secret")
        s=StringIO()
        with patch.object(t,"run",fail),redirect_stdout(s):
            self.assertEqual(t.main(),1)
        self.assertEqual(s.getvalue(),"DEX_ADDRESS_TIME_SHIFT_HOLD address_input_or_sampling\n")

    def test_fixed_destination_is_owned_and_any_connection_is_rejected(self):
        with t.owned_reject_endpoint(0) as (port,attempt):
            self.assertTrue(0<port<=65535)
            self.assertFalse(attempt.is_set())
            with socket.create_connection(("127.0.0.1",port),timeout=1) as client:
                self.assertTrue(attempt.wait(1))
                self.assertEqual(client.recv(1),b"")
        self.assertTrue(attempt.is_set())

    def test_launch_order_and_fixed_noncredential_text(self):
        self.assertEqual(t.SEQUENCE,("early","late","late","early","early","late"))
        self.assertTrue(t.DRAFT.startswith("http://127.0.0.1:65534/"))
        self.assertTrue(t.DRAFT.isascii() and t.DRAFT.isprintable())

if __name__=="__main__":
    unittest.main()
