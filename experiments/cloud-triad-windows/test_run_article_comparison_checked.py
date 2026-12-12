"""Synthetic controls only; real routines must always own the actual benchmark."""
from contextlib import ExitStack, redirect_stdout
from io import StringIO
import json
import os
from pathlib import Path
import unittest
from unittest.mock import patch

import run_article_comparison_checked as checked

ENV = {
    "DX_ARTICLE_COMPARISON_ADMISSION": checked.OPT_IN,
    "DX_ARTICLE_APPROVED_REFERENCE_RUN_ID": checked.PRIOR_REFERENCE_RUN,
    "GITHUB_RUN_ID": "48961000010",
}
KEY = checked.REFERENCE_KEY
DATA = {
    r: [{"ownedCpuMilliPercentagePointInterval": [i+1, i+2],
         "ownedPrivateResidentBytes": i+1300,
         "ownedLiveProcessesAtRamSample": 5} for i in (2,4)]
    for r in checked.runner.ROLES
}
DIGEST = "a"*64
RESULT = checked.runner.receipt(DATA, "b"*64, DIGEST)
PRIVATE = "arbitrary failure C:\\secret\nshould not be shown"


class ComparisonGate(unittest.TestCase):
    def run_checked(self):
        out = StringIO()
        with patch.object(checked.sys, "argv", ["gate.py","fixture-node.exe"]), redirect_stdout(out):
            code = checked.main()
        return code, out.getvalue()

    def fixtures(self, stack, *, fail=None, early=False, corrupt_projection=False,
                 invalid_sequence=False, fail_code=1, code_after_full=0, stale=False):
        events = []
        def stage(name):
            events.append(name)
            if name == fail:
                raise OSError(PRIVATE)

        def simulated_drive(role, spec, area, *, measuring, observe=None):
            if observe is not None:
                stage("unmeasured_reference")
            else:
                stage(("scored_" if measuring else "optical_") + role)
            return object()

        def simulated_produce():
            stage("reference")
            checked.reference.semantic.verify_dependency_scope()
            checked.runner.v.host_controls()
            checked.runner.drive_arm("beta", {}, object(), measuring=False, observe=lambda:None)
            return DIGEST

        def simulated_comparison(args):
            self.assertEqual(os.environ[KEY],DIGEST)
            self.assertEqual(tuple(args[::2]),checked.FORWARD_KEYS)
            stage("compare")
            if early:
                return 0
            planned=checked.ARM_ORDER if not invalid_sequence else checked.ARM_ORDER[::-1]
            try:
                for role,measuring in planned:
                    checked.runner.drive_arm(role, {}, object(), measuring=measuring)
            except Exception:
                return fail_code
            return code_after_full

        def simulated_project(path, code):
            self.assertEqual(path,Path("/fixture/private-article-measurement.json"))
            self.assertEqual(os.environ[KEY],DIGEST)
            stage("project")
            if corrupt_projection:
                return {"reason":PRIVATE,"measurements":DATA},1
            if code:
                return {**checked.runner.HOLD,"reason":"article_retention_unverified"},1
            return RESULT,0

        def simulated_exact(argv):
            self.assertEqual(argv,["fixture-node.exe"])
            stage("exact")
            digest=checked.reference.produce_same_job_reference()
            stage("seal")
            os.environ[KEY]=digest
            args = [x for key in checked.FORWARD_KEYS for x in (key,digest)]
            args[9] = "/fixture/private-article-measurement.json"
            args[11] = "/fixture/private-article-reference.json"
            if stale:
                with patch.object(Path, "exists", return_value=True):
                    return checked.runner.main(args)
            return checked.runner.main(args)

        rows = {
            "drive_arm":simulated_drive,
            "main":simulated_comparison,
            "reviewed_scope":lambda env:Path("/fixture"),
            "projected":simulated_project,
        }
        for name,value in rows.items():
            stack.enter_context(patch.object(checked.runner,name,value))
        stack.enter_context(patch.object(checked.reference,"produce_same_job_reference",simulated_produce))
        stack.enter_context(patch.object(checked.reference.semantic,"verify_dependency_scope",lambda:stage("deps")))
        stack.enter_context(patch.object(checked.runner.v,"host_controls",lambda:stage("desktop")))
        stack.enter_context(patch.object(checked.original,"execute",simulated_exact))
        return events,rows

    def test_missing_or_stale_admission_has_no_calls(self):
        for changes in ({}, {"GITHUB_RUN_ID":checked.PRIOR_REFERENCE_RUN},
                        {KEY:DIGEST}, {"DX_ARTICLE_APPROVED_REFERENCE_RUN_ID":"1"}):
            env = {**ENV,**changes} if changes else {}
            with patch.dict(os.environ,env,clear=True), patch.object(checked.original,"execute") as native:
                code,line=self.run_checked()
                self.assertEqual((code,line),(1,checked.PREFIX+"source_scope article_run_unverified\n"))
                native.assert_not_called()
                if KEY in env:
                    self.assertEqual(os.environ[KEY],DIGEST)

    def test_native_reference_failures_stop_before_comparison(self):
        for site,phase in (("exact","source_scope"),("reference","reference_setup"),
                           ("deps","reference_ocr_dependency"),("desktop","reference_desktop"),
                           ("unmeasured_reference","reference_beta"),("seal","reference_seal")):
            with self.subTest(site=site), ExitStack() as scope:
                scope.enter_context(patch.dict(os.environ,ENV,clear=True))
                events,orig=self.fixtures(scope,fail=site)
                self.assertEqual(self.run_checked(),(1,checked.PREFIX+phase+" article_run_unverified\n"))
                self.assertEqual(events[-1],site)
                self.assertNotIn("compare",events)
                self.assertNotIn(KEY,os.environ)
                for key,val in orig.items():
                    self.assertIs(getattr(checked.runner,key),val)

    def test_pass_is_exact_projector_and_order_after_fresh_reference(self):
        with ExitStack() as scope:
            scope.enter_context(patch.dict(os.environ,ENV,clear=True))
            events,orig=self.fixtures(scope)
            rc,line=self.run_checked()
            self.assertEqual(rc,0)
            self.assertTrue(line.startswith("DEX_ARTICLE_CPU_RAM "))
            self.assertEqual(json.loads(line.removeprefix("DEX_ARTICLE_CPU_RAM ")),RESULT)
            self.assertEqual(events[:7],["exact","reference","deps","desktop","unmeasured_reference","seal","compare"])
            self.assertEqual(events[7:-1], [("scored_" if measuring else "optical_")+role
                                          for role,measuring in checked.ARM_ORDER])
            self.assertEqual(events[-1],"project")
            self.assertIs(checked.runner.main,orig["main"])
            self.assertIs(checked.runner.drive_arm,orig["drive_arm"])
            self.assertNotIn(KEY,os.environ)

    def test_failed_or_incomplete_comparison_never_exposes_metrics(self):
        cases = (
            ({"fail":"optical_edge"}, "comparison_optical_precheck article_retention_unverified"),
            ({"fail":"scored_beta"}, "comparison_timed_arm article_retention_unverified"),
            ({"fail":"scored_beta","corrupt_projection":True}, "comparison_timed_arm article_run_unverified"),
            ({"invalid_sequence":True},"comparison_setup article_retention_unverified"),
            ({"stale":True},"comparison_setup article_run_unverified"),
            ({"early":True},"receipt_projection article_run_unverified"),
            ({"code_after_full":1}, "comparison_timed_arm article_retention_unverified"),
            ({"fail":"project"},"receipt_projection article_run_unverified"),
        )
        for kw,phase in cases:
            with self.subTest(case=kw),ExitStack() as scope:
                scope.enter_context(patch.dict(os.environ,ENV,clear=True))
                self.fixtures(scope,**kw)
                rc,line=self.run_checked()
                self.assertEqual((rc,line),(1,checked.PREFIX + phase + "\n"))
                self.assertNotIn("ownedPrivateResidentBytes",line)
                self.assertNotIn(PRIVATE,line)
                self.assertNotIn(KEY,os.environ)

    def test_only_an_original_handoff_can_create_a_comparable_result(self):
        with patch.dict(os.environ,ENV,clear=True),                 patch.object(checked.original,"execute",return_value=0),                 patch.object(checked.runner,"projected") as projector:
            self.assertEqual(self.run_checked(),(1,checked.PREFIX+"source_scope article_run_unverified\n"))
            projector.assert_not_called()

if __name__=="__main__":
    unittest.main()
