"""Private reference diagnostic: no browser, filesystem writes, or native calls."""
from contextlib import ExitStack, redirect_stdout
from io import StringIO
import os
import unittest
from unittest.mock import patch

import run_article_reference_diagnostic as d

SECRET="raw failure \n private printable path must not leave the job"
SHA="a"*64
ARGV=["synthetic-hosted-node"]
EXITPOINT=object()


class BoundedDiagnostic(unittest.TestCase):
    def harness(self,stack,fail=None, *, role="beta", measuring=False):
        calls=[]
        actual_runner=d.runner

        def stage(name):
            calls.append(name)
            if name==fail:
                raise OSError(SECRET)

        def beta(name,spec,area,*,measuring,observe=None):
            stage("private")
            actual_runner.navigate(object(),1,(),0)
            actual_runner.fit(object(),1,name)
            actual_runner.navigate(object(),1,(),1)
            actual_runner.timed(object(),1,None,measuring=False,observe=observe)
            stage("finish")

        def compare(*args,**kw):
            self.fail("A real comparison function ran")
        originals={
            "main":compare,
            "arm":compare,
            "conduct":compare,
            "fit":lambda *_:stage("visible-fit"),
            "navigate":lambda *args:stage("visible-nav" if args[-1]==0 else "later-tabs"),
            "timed":lambda *_a,**_kw:stage("timed"),
            "drive_arm":beta,
        }
        for key,value in originals.items():
            stack.enter_context(patch.object(actual_runner,key,value))
        stack.enter_context(patch.object(d.reference.semantic,"verify_dependency_scope",lambda *_:stage("ocr")))
        stack.enter_context(patch.object(actual_runner.v,"host_controls",lambda *_:stage("desktop")))
        def fake_exact(argv):
            self.assertEqual(argv,ARGV)
            stage("runtime")
            d.reference.semantic.verify_dependency_scope()
            actual_runner.v.host_controls()
            actual_runner.drive_arm(role,None,None,measuring=measuring,observe=lambda *_:None)
            # Model the exact entry's trusted manifest readback. The native
            # diagnostic will stop at runner.main, never forward into it.
            os.environ[d._REFERENCE_KEY]=SHA
            args=[x for key in d._FORWARD_KEYS for x in (key,SHA)]
            return actual_runner.main(args)
        stack.enter_context(patch.object(d.original,"execute",fake_exact))
        return calls,originals

    def test_opt_in_absent_or_stale_reference_stops_before_original(self):
        for env in ({},{d._REFERENCE_KEY:SHA,"DX_ARTICLE_REFERENCE_DIAGNOSTIC":d.OPT_IN}):
            with patch.dict(os.environ,env,clear=True),patch.object(d.original,"execute") as exact:
                self.assertEqual(d.execute_reference_only(ARGV),d.RUNTIME)
                exact.assert_not_called()

    def test_static_failure_phase_never_emits_dynamic_exception_or_skips_restore(self):
        expectations={
            "runtime":d.RUNTIME,
            "ocr":d.OCR,
            "desktop":d.DESKTOP,
            "private":d.PRIVATE,
            "visible-nav":d.VISIBLE,
            "visible-fit":d.VISIBLE,
            "later-tabs":d.PRIVATE,
            "timed":d.TRACE,
            "finish":d.TRACE,
        }
        for failure,reason in expectations.items():
            with self.subTest(failure=failure),ExitStack() as stack:
                stack.enter_context(patch.dict(os.environ,{"DX_ARTICLE_REFERENCE_DIAGNOSTIC":d.OPT_IN},clear=True))
                events, originals=self.harness(stack,failure)
                stack.enter_context(patch.object(d.sys,"argv",["diagnostic.py",*ARGV]))
                stdout=StringIO()
                with redirect_stdout(stdout):
                    self.assertEqual(d.main(),1)
                self.assertEqual(stdout.getvalue(),d.PREFIX+reason+"\n")
                self.assertNotIn(SECRET,stdout.getvalue())
                self.assertEqual(events[-1],failure)
                self.assertNotIn(d._REFERENCE_KEY,os.environ)
                for name,value in originals.items():
                    self.assertIs(getattr(d.runner,name),value)

    def test_success_stops_at_documented_reference_readback_without_comparable_arms(self):
        with ExitStack() as stack:
            stack.enter_context(patch.dict(os.environ,{"DX_ARTICLE_REFERENCE_DIAGNOSTIC":d.OPT_IN},clear=True))
            events,originals=self.harness(stack)
            stack.enter_context(patch.object(d.sys,"argv",["diagnostic.py",*ARGV]))
            out=StringIO()
            with redirect_stdout(out):
                self.assertEqual(d.main(),0)
            self.assertEqual(out.getvalue(),d.PREFIX+d.SUCCESS+"\n")
            self.assertEqual(events,["runtime","ocr","desktop","private","visible-nav",
                                     "visible-fit","later-tabs","timed","finish"])
            self.assertIs(d.runner.main,originals["main"])
            self.assertNotIn(d._REFERENCE_KEY,os.environ)

    def test_comparable_role_or_measured_beta_denied_before_native_adapter(self):
        for role,measuring in (("candidate",False),("edge",False),("beta",True)):
            with ExitStack() as stack:
                stack.enter_context(patch.dict(os.environ,{"DX_ARTICLE_REFERENCE_DIAGNOSTIC":d.OPT_IN},clear=True))
                events,_=self.harness(stack,role=role,measuring=measuring)
                self.assertEqual(d.execute_reference_only(ARGV),d.PRIVATE)
                self.assertEqual(events,["runtime","ocr","desktop"])

    def test_same_process_cannot_directly_reach_comparable_callbacks(self):
        for name in ("arm","conduct"):
            with patch.dict(os.environ,{"DX_ARTICLE_REFERENCE_DIAGNOSTIC":d.OPT_IN},clear=True), \
                    patch.object(d.runner,name,return_value=EXITPOINT) as original_native, \
                    patch.object(d.original,"execute",side_effect=lambda _a:getattr(d.runner,name)()):
                self.assertEqual(d.execute_reference_only(ARGV),d.RUNTIME)
                original_native.assert_not_called()

    def test_stale_or_false_success_return_never_claims_a_reference(self):
        with patch.dict(os.environ,{"DX_ARTICLE_REFERENCE_DIAGNOSTIC":d.OPT_IN},clear=True), \
                patch.object(d.original,"execute",return_value=0):
            self.assertEqual(d.execute_reference_only(ARGV),d.RUNTIME)
        with patch.object(d,"execute_reference_only",return_value=SECRET),redirect_stdout(StringIO()) as out:
            self.assertEqual(d.main(),1)
            self.assertEqual(out.getvalue(),d.PREFIX+d.RUNTIME+"\n")
