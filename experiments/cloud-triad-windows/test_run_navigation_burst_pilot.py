"""Controlled dry checks for the isolated shared Windows pilot entry."""
from contextlib import ExitStack, contextmanager, redirect_stdout
from io import StringIO
import json
import os
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import run_navigation_burst_pilot as n


class Caller(unittest.TestCase):
    def test_addresses_fail_closed(self):
        self.assertEqual(n.check_address("http://127.0.0.1:4096/test/baseline").port,4096)
        for url in ("https://127.0.0.1:4096/a","http://example.invalid:4096/a","http://127.0.0.1:80/a",
                    "http://127.0.0.1:4096/a?token=x","http://a@127.0.0.1:4096/a","http://127.0.0.1:4096/a#frag",
                    "http://127.0.0.1:4096//a","http://127.0.0.1:4096/a%20b"):
            with self.subTest(url=url), self.assertRaises(n.Hold):
                n.check_address(url)

    def test_opt_in_never_reaches_native_scope_when_wrong_or_incomplete(self):
        for env in ({}, {"DX_NAVIGATION_BURST_ADMISSION":n.ADMISSION}, {"DX_NAVIGATION_BURST_ADMISSION":"typo"}):
            with patch.dict(os.environ,env,clear=True),patch.object(n.read,"reviewed_scope") as scope:
                with self.assertRaises(n.Hold):
                    n.run(["fixed-node.exe"],lambda *_:None)
                scope.assert_not_called()

    def test_exact_single_owned_enter_and_teardown_before_receipt_projection(self):
        events=[]
        note=lambda t:events.append(t)
        baseline="http://127.0.0.1:4096/test/base"
        target="http://127.0.0.1:4096/test/next"
        fake=SimpleNamespace(images={"candidate":{"path":Path("/fixture/Dexerion.exe")}},
            ensure=lambda:events.append("ensure"),verify_runtime=lambda:n.EXPECTED_MANIFEST)
        ledger=SimpleNamespace(arm_target=lambda:events.append("arm"),
            finish=lambda **k:(self.assertIn("job_done",events),self.assertIn("server_done",events),
                self.assertEqual(k,{"enter_left_ns":10,"enter_right_ns":11,"last_cpu_left_ns":20}),events.append("ledger")))
        @contextmanager
        def serve():
            events.append("server")
            yield ledger,(baseline,target)
            events.append("server_done")
        class Job:
            def __init__(self,*a):pass
            def __enter__(self):events.append("job");return self
            def __exit__(self,*a):events.append("job_done")
            def window(self,timeout):return 7
            def activate(self,*a,**k):events.append("activate")
            def assert_foreground(self,*a):events.append("foreground")
            def close(self,hwnd):events.append("close")
        fake_trace=SimpleNamespace(press=SimpleNamespace(left=10,right=11),points=[SimpleNamespace(left=20)])
        def sampler(job,hwnd,do_enter,**kw):
            self.assertEqual(hwnd,7)
            events.append("sample");do_enter();return fake_trace
        proof={"reviewed_reference": (("sample",),), "approved_reference_sha256":"a"*64}
        with tempfile.TemporaryDirectory() as scratch, ExitStack() as s:
            for obj,key,value in (
              (n.fixture,"serve",serve),(n.read.win,"OwnedJob",Job),(n.read,"start_args",lambda *a:()),
              (n,"prepare_url",lambda job,hwnd,url:events.append("prepare:"+url)),
              (n,"press_enter",lambda *a:events.append("enter")),
              (n.read,"fit",lambda *a:events.append("fit")),
              (n.time,"sleep",lambda *a:None),(n.read,"raw_capture",lambda *a:events.append("capture") or b"fixed"),
              (n.fixture,"verify_view",lambda b,**kw:events.append("preoptics")),
              (n.fixture,"verify_visible",lambda a,b,**kw:events.append("postoptics")),
              (n.cpu,"collect_owned",sampler),(n.cpu,"summarize",lambda t:events.append("summary") or {"fixed":True}),
            ):
                s.enter_context(patch.object(obj,key,value))
            self.assertEqual(n.arm(fake,Path(scratch),proof,note=note),{"fixed":True})
        self.assertEqual(events.count("enter"),2, "one baseline Enter and one CPU-sampled Enter")
        self.assertLess(events.index("preoptics"),events.index("arm"))
        self.assertLess(events.index("arm"),events.index("sample"))
        self.assertLess(events.index("sample"),events.index("postoptics"))
        self.assertLess(events.index("job_done"),events.index("server_done"))
        self.assertLess(events.index("ledger"),events.index("summary"))

    def test_caller_anchor_runs_the_real_sampler_without_relaxing_the_admission(self):
        t=30_000_000_000
        pressed=[]
        def clock():
            return t
        def sleep(seconds):
            nonlocal t
            t += round(seconds*1e9)
        class Job:
            def assert_foreground(self,hwnd):
                if hwnd != 7:
                    raise AssertionError(hwnd)
            def cpu_sample(self):
                return {"left_ns":clock(), "right_ns":clock(),
                        "usage_100ns":clock()//12_000,"total_processes":5,"active_processes":4}
        job=Job()
        with patch.object(n,"press_enter",lambda *a:pressed.append(clock())):
            new=n.capture_owned(job,7,clock=clock,sleep=sleep)
        self.assertEqual(new.points[0].left,30_125_000_000)
        self.assertEqual(new.press.left-new.points[0].left,2_000_000_000)
        self.assertEqual(pressed,[new.press.left])
        self.assertEqual(len(new.points),57)
        self.assertEqual(new.points[-1].left-new.points[0].left,14_000_000_000)
        t=30_000_000_000
        with self.assertRaisesRegex(n.cpu.core.Hold,"burst_start_invalid"):
            n.cpu.collect_owned(job,7,lambda:None,enter_due=t+2_550_000_000,
                                clock=clock,sleep=sleep)

    def test_failures_only_emit_closed_phase_no_partial_metrics(self):
        def fail(args,note):
            note("target_input_or_sampling")
            raise OSError("private/raw\nsecret coefficient 86")
        out=StringIO()
        with patch.object(n,"run",fail),redirect_stdout(out):
            self.assertEqual(n.main(),1)
        self.assertEqual(out.getvalue(),"DEX_NAVIGATION_BURST_HOLD target_input_or_sampling\n")

    def test_additional_sampler_output_is_closed_vocabulary(self):
        for requested,expected in (("burst_start_invalid","burst_start_invalid"),
                                   ("C:/secret=121.5","runtime_custody")):
            def fail(args,note):
                note(requested)
                raise OSError("raw private content")
            out=StringIO()
            with patch.object(n,"run",fail),redirect_stdout(out):
                self.assertEqual(n.main(),1)
            self.assertEqual(out.getvalue(),"DEX_NAVIGATION_BURST_HOLD "+expected+"\n")

if __name__=="__main__":
    unittest.main()
