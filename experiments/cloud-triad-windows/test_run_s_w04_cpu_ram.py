"""Dry orchestration tests. Never call the Windows native entry or launcher."""
from pathlib import Path
import json
from unittest import TestCase, mock

import qualify_retained as q
import retained_exploratory_score as old
import run_s_w04_cpu_ram as r
import s_w04_test_contract as w


AREA = Path.cwd() / "owned-root-not-created"
RUN = "48964551698"
ENV = {
    "GITHUB_ACTIONS": "true",
    "GITHUB_EVENT_NAME": "push",
    "GITHUB_RUN_ATTEMPT": "1",
    "GITHUB_REPOSITORY": q.REPOSITORY,
    "GITHUB_REF": "refs/heads/E-dev",
    "RUNNER_ENVIRONMENT": "github-hosted",
    "RUNNER_OS": "Windows",
    "RUNNER_ARCH": "X64",
    "ImageOS": old.HOST[0],
    "ImageVersion": old.HOST[1],
}
HOST = {"workPx": q.natural.WORK, "screenPx": q.natural.SCREEN}


class Custody:
    manifest_sha = r.APPROVED_MANIFEST_SHA
    edge_dll_sha = w.EDGE_DLL

    def __init__(self, log):
        self.log, self.verify_rule = log, lambda _role: None
        self.specs = {
            w.S: {"path": AREA / "S/win-unpacked/Dexerion.exe",
                  "archive": AREA / "S/win-unpacked/resources/app.asar",
                  "version": "1.0.0", "sha256": "b" * 64, "appAsarSha256": "c" * 64},
            w.E: {"path": AREA / "EDGE/Application/msedge.exe",
                  "version": w.EDGE_VERSION, "sha256": w.EDGE_EXE},
        }

    def verify(self, role=None):
        self.log.append(("custody", role))
        return self.verify_rule(role)


class W04IntegrationDryTest(TestCase):
    def setUp(self):
        self.log = []
        self.c = Custody(self.log)
        self.clock_ns = 10
        self.token_int = 0
        self.lane = object()
        self.env, self.run_id = dict(ENV), RUN
        self.mock_out = None
        self.addCleanup(mock.patch.stopall)
        self.host = mock.patch.object(q.v6, "host_controls", return_value=HOST).start()
        mock.patch.object(q.v6, "ensure_assets", side_effect=lambda spec: self.log.append(
            ("file", spec["path"].name))).start()
        self.arm = mock.patch.object(q, "qualify_arm", side_effect=self.arm_receipt).start()

    def token(self, n):
        self.assertEqual(n, 16)
        self.token_int += 1
        return f"{self.token_int:032x}"

    def arm_receipt(self, native, role, spec, stages, *, private_sink):
        self.assertIs(native, self.lane)
        self.assertEqual(set(spec), set(self.c.specs[w.S if role == "dexerion" else w.E]))
        self.log.append(("start", role))
        for stage in r.PORTABLE_MARKS:
            stages(stage)
        self.clock_ns += 61 * 10**9
        self.log.append(("closed", role))
        private_sink(self.mock_out or (60_000_000_000,60_000_000_000,
                                      6_000_000 if role == "dexerion" else 24_000_000,
                                      old.MIB * (140 if role == "dexerion" else 900)))
        return True

    def conduct(self):
        return r._conduct(self.lane, self.c, AREA, self.run_id, self.env,
                          clock=lambda: self.clock_ns, make_token=self.token)

    def test_full_closed_serial_schedule_and_single_integer_redacted_projection(self):
        dry = self.conduct()
        self.assertIs(dry["nativeVerified"], False)
        expected = ["dexerion","dexerion","edge","edge","dexerion","edge","edge","dexerion",
                    "edge","dexerion","dexerion","edge","edge","edge","dexerion","dexerion"]
        serial_events = [("custody", None), ("file", "Dexerion.exe"), ("file", "msedge.exe")]
        for role in expected:
            label = w.S if role == "dexerion" else w.E
            serial_events.extend((("custody", label), ("start", role), ("closed", role), ("custody", label)))
        self.assertEqual(self.log, serial_events + [("custody", None)])
        self.assertEqual(self.arm.call_count, 16)
        self.host.assert_called_once_with(self.lane)
        line = r._canonical(r._closed_projection(dry))
        body = json.loads(line.removeprefix(r.PREFIX))
        self.assertEqual(body["status"], r.RESULT)
        self.assertEqual((body["matchedPairs"],body["sameBuildPairsPerRole"]),(4,2))
        self.assertEqual((body["gpu"],body["energy"],body["score"]),(r.HELD,r.HELD,None))
        self.assertEqual(body["metrics"]["cpuOneCoreMilliPercentagePoints"], {
            "guard":200,"edgeMinusSAbsoluteRangeWithGuard":[2800,3200],"direction":"s_lower_all_four",
            "lowerBoundReductionBasisPoints":7000,"percentageSuppression":None,
            "target20Percent":"supported_for_this_metric"})
        self.assertEqual(body["metrics"]["privateResidentEndpointBytes"]["guard"], 4 * old.MIB)
        self.assertFalse(any(v in line for v in (str(AREA),RUN,r.STAGE1_RUN,r.APPROVED_MANIFEST_SHA,w.EDGE_DLL,"Dexerion.exe")))
        self.assertEqual(line, r.PREFIX + json.dumps(body, ensure_ascii=True, sort_keys=True, separators=(",", ":")))

    def test_stage_digest_edge_engine_foreign_or_stage1_run_hold_before_any_launch(self):
        for case in ("wrong_runtime","wrong_edge_engine","stage1","historic"):
            with self.subTest(case=case):
                self.c = Custody(self.log)
                self.run_id = RUN
                if case == "wrong_runtime": self.c.manifest_sha = "d" * 64
                if case == "wrong_edge_engine": self.c.edge_dll_sha = "d" * 64
                if case == "stage1": self.run_id = r.STAGE1_RUN
                if case == "historic": self.run_id = w.OLD_STOCK_RUN
                with self.assertRaises((r.Hold, old.Hold)):
                    self.conduct()
        self.arm.assert_not_called()

    def test_exact_package_custody_not_exe_inequality_or_product_name(self):
        s = self.c.specs[w.S]
        s["sha256"] = old.STOCK["dexerion"][1]
        self.assertEqual(self.conduct()["state"], "dry-contract-only")
        self.arm.reset_mock()
        s["appAsarSha256"] = old.STOCK["dexerion"][2]
        with self.assertRaises(r.Hold):
            self.conduct()
        self.arm.assert_not_called()
        s["appAsarSha256"] = "c" * 64
        self.c.specs[w.S]["path"] = AREA / "other/Dexerion.exe"
        with self.assertRaises(r.Hold):
            self.conduct()
        self.arm.assert_not_called()

    def test_host_layout_or_event_and_exact_optics_failure_abort_before_launch(self):
        self.host.return_value = {"workPx": [1020,720], "screenPx": q.natural.SCREEN}
        with self.assertRaises(q.v6.Hold):
            self.conduct()
        self.host.return_value = HOST
        self.env["ImageVersion"] = "different"
        with self.assertRaises(q.v6.Hold):
            self.conduct()
        self.env["ImageVersion"] = old.HOST[1]
        with mock.patch.object(q.natural,"RGB_SHA","f" * 64):
            with self.assertRaises(r.Hold):
                self.conduct()
        self.arm.assert_not_called()

    def test_tampered_post_close_custody_stops_no_fallback_or_partial_output(self):
        self.c.verify_rule = lambda role: False if role and self.arm.call_count == 1 else None
        with self.assertRaises(r.Hold):
            self.conduct()
        self.assertEqual(self.arm.call_count, 1)

    def test_bad_native_receipt_missing_duplicate_or_wrong_order_never_retries(self):
        def bad(outcome, seq, count):
            def callback(_n, _role, _spec, stages, *, private_sink):
                for marker in seq:
                    stages(marker)
                for _ in range(count):
                    private_sink((60_000_000_000,60_000_000_000,0,1000))
                return outcome
            return callback
        for x in ((False,r.PORTABLE_MARKS,1),(True,(),1),(True,r.PORTABLE_MARKS[::-1],1),
                  (True,r.PORTABLE_MARKS,0),(True,r.PORTABLE_MARKS,2)):
            with self.subTest(x=x):
                self.arm.side_effect = bad(*x)
                self.arm.reset_mock()
                with self.assertRaises(r.Hold):
                    self.conduct()
                self.assertEqual(self.arm.call_count, 1)

    def test_violation_inside_measured_interval_held_by_pinned_caller(self):
        self.arm.side_effect = q.v6.Hold("native output unqualified with internal values")
        with self.assertRaises(q.v6.Hold):
            self.conduct()
        self.assertEqual(self.arm.call_count, 1)

    def test_bad_counter_or_replayed_tokens_fail_whole_cohort(self):
        self.mock_out = (60_000_000_000,60_000_000_001,-1,1000)
        with self.assertRaises(old.Hold):
            self.conduct()
        self.assertEqual(self.arm.call_count, 1)
        self.mock_out = None
        with self.assertRaises(old.Hold):
            r._conduct(self.lane,self.c,AREA,RUN,self.env,clock=lambda:self.clock_ns,
                       make_token=lambda _n:"a" * 32)
        self.assertEqual(self.arm.call_count, 2)

    def test_overrun_blocks_next_arm_and_33_minute_cleanup_wall_holds_current_arm(self):
        def slow_first(*args, **kwargs):
            result = self.arm_receipt(*args, **kwargs)
            self.clock_ns = r.COOPERATIVE_NS - r.MIN_TO_START_NS + 99
            return result
        self.arm.side_effect = slow_first
        with self.assertRaises(r.Hold):
            self.conduct()
        self.assertEqual(self.arm.call_count, 1)
        self.arm.reset_mock()
        self.clock_ns = 10
        def deadline(*args, **kwargs):
            result = self.arm_receipt(*args, **kwargs)
            self.clock_ns = r.HARD_NATIVE_NS + 10
            return result
        self.arm.side_effect = deadline
        with self.assertRaises(r.Hold):
            self.conduct()
        self.assertEqual(self.arm.call_count, 1)

    def test_near_zero_ratio_has_absolute_only_cpu_and_retains_independent_ram(self):
        def low(*args, **kwargs):
            self.mock_out = (60_000_000_000,60_000_000_000,0 if args[1] == "dexerion" else 1_800_000,
                           (140 if args[1] == "dexerion" else 900) * old.MIB)
            return self.arm_receipt(*args, **kwargs)
        self.arm.side_effect = low
        body = r._closed_projection(self.conduct())["metrics"]
        cpu = body["cpuOneCoreMilliPercentagePoints"]
        self.assertEqual(cpu["edgeMinusSAbsoluteRangeWithGuard"], [100,500])
        self.assertIsNone(cpu["lowerBoundReductionBasisPoints"])
        self.assertTrue(cpu["percentageSuppression"])
        self.assertEqual(body["privateResidentEndpointBytes"]["target20Percent"], "supported_for_this_metric")

    def test_export_hold_canonical_nulls_not_old_report_or_exception_text(self):
        line = r.hold_line()
        body = json.loads(line.removeprefix(r.PREFIX))
        self.assertEqual(body["status"],"hold")
        self.assertIsNone(body["metrics"])
        self.assertIsNone(body["matchedPairs"])
        self.assertIsNone(body["score"])
        self.assertNotIn(old.OUTPUT_LANE, line)
        with self.assertRaises(r.Hold):
            r._closed_projection({"state":"exploratory_only"})
        with mock.patch.object(r,"_scope",side_effect=ValueError("private path")):
            with self.assertRaisesRegex(r.Hold,"^s_w04_native_cohort_unverified$"):
                r.run_closed_cohort(self.lane,self.c)
        self.arm.assert_not_called()


if __name__ == "__main__":
    import unittest
    unittest.main()
