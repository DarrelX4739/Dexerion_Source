import copy
import tempfile
from pathlib import Path
import unittest

import ci_receipt as r


class ReceiptGate(unittest.TestCase):
    def setUp(self):
        self.raw = {
            "status": "MEASURED", "stage": "complete", "why": "three_native_rotations", "gpu": None,
            "lane": r.LANE, "source": r.SOURCE, "sourceTree": r.TREE, "target": r.TARGET, "fingerprint": r.FINGERPRINT, "focusPollMs": 180,
            "fixture": r.FIXTURE, "excludedCornerPx": 12, "comparedPixels": 539424, "seconds": 8.0,
            "assets": {role: {"sha256": x*64, "version": "1.0.0"} for role, x in
                       zip(sorted(r.ROLES), "abc", strict=True)},
            "admitted": sorted(r.ROLES),
            "controls": {**dict.fromkeys(r.CONTROLS, True), "screenPx": [1280, 900], "workPx": [1280, 860]},
            "metrics": {"rotations": 3,
                "roles": {role: {"cpuPct": [n, n + 0.2, n + 0.3], "privateMiB": [140,150,160],
                                "medianCpuPct": n + 0.2, "medianPrivateMiB": 150}
                          for role, n in (("dexerion", 5), ("edge", 4), ("chrome", 6))},
                "dexMinusCompetitor": {"edge": {"cpuPct": 1, "privateMiB": 0},
                                       "chrome": {"cpuPct": -1, "privateMiB": 0}}}
        }

        self.raw["assets"]["dexerion"]["appAsarSha256"] = "d"*64

    def test_real_receipt_shape(self):
        projected, passed = r.project(self.raw, "triad", 0)
        self.assertTrue(passed)
        self.assertEqual(projected["metrics"], self.raw["metrics"])

    def test_ready_desktop_is_unscored(self):
        subset = {k: self.raw[k] for k in ("gpu", "lane", "controls")}
        self.assertTrue(r.project({**subset, "stage": "desktop", "status": "READY", "why": "desktop_control_passed"}, "desktop", 0)[1])

    def test_failed_native_cannot_be_scored(self):
        with self.assertRaises(ValueError):
            r.project(self.raw, "triad", 1)

    def test_partial_arm_and_stale_pixel_proof_rejected(self):
        for field, value in (("admitted", ["dexerion", "edge"]), ("fingerprint", "0"*64), ("source", "1"*40)):
            with self.subTest(field=field), self.assertRaises(ValueError):
                r.project({**self.raw, field: value}, "triad", 0)

    def test_unexpected_path_rejected_even_if_hold(self):
        src = {"status": "HOLD", "stage": "hosting", "lane": r.LANE, "gpu": None, "why": "C:\\PRIVATE\\profile"}
        with self.assertRaises(ValueError):
            r.project(src, "triad", 1)
        with self.assertRaises(ValueError):
            r.project({**self.raw, "stdout": "secret"}, "triad", 0)

    def test_hold_does_not_emit_partial_metrics(self):
        result, passed = r.project({**self.raw, "status": "HOLD", "stage": "measuring", "arm": "edge"}, "triad", 1)
        self.assertFalse(passed)
        self.assertNotIn("metrics", result)

    def test_bounded_completed_get_count_only_for_held_arm(self):
        for n in (0,1,2):
            result, ok = r.project({**self.raw, "status": "HOLD", "stage": "browser_admission",
                                    "arm":"dexerion","fixtureGetCount":n}, "triad", 1)
            self.assertFalse(ok)
            self.assertEqual(result["fixtureGetCount"],n)
            self.assertNotIn("metrics",result)
        for invalid in (True,3,-1,"0"):
            with self.assertRaises(ValueError):
                r.project({**self.raw,"status":"HOLD","arm":"dexerion","fixtureGetCount":invalid},"triad",1)
        with self.assertRaises(ValueError):
            r.project({**self.raw,"fixtureGetCount":1},"triad",0)

    def test_host_metadata_and_packaged_identity(self):
        out, ok = r.project({**self.raw, "hostImageOS": "win25", "hostImageVersion": "20261208.12.1"}, "triad", 0)
        self.assertTrue(ok)
        self.assertEqual(out["hostImageOS"], "win25")
        bad = copy.deepcopy(self.raw)
        bad["assets"]["dexerion"].pop("appAsarSha256")
        with self.assertRaises(ValueError):
            r.project(bad, "triad", 0)
        with self.assertRaises(ValueError):
            r.project({**self.raw, "hostImageOS": "https://example.test/a"}, "triad", 0)

    def test_no_unmatched_or_bogus_median(self):
        bad = copy.deepcopy(self.raw)
        bad["metrics"]["roles"]["chrome"]["cpuPct"].pop()
        with self.assertRaises(ValueError):
            r.project(bad, "triad", 0)
        bad = copy.deepcopy(self.raw)
        bad["metrics"]["dexMinusCompetitor"]["edge"]["cpuPct"] = 0
        with self.assertRaises(ValueError):
            r.project(bad, "triad", 0)

    def test_receipt_stream_bounds_and_duplicate_keys(self):
        with tempfile.TemporaryDirectory() as t:
            p = Path(t) / "private.json"
            for payload in (b" "*8193, b"\xff", b'{"status":"HOLD","status":"MEASURED"}'):
                p.write_bytes(payload)
                with self.assertRaises(ValueError):
                    r.read_and_project("triad", str(p), 1)


class DiagnosticReceiptGate(unittest.TestCase):
    def setUp(self):
        prior = ReceiptGate()
        prior.setUp()
        self.measured = prior.raw
        dom = {
            "cssViewport": [958, 652], "dprPermille": 1000, "visibility": "visible",
            "expectedCornerColors": 15, "expectedCornerBounds": 15, "fixtureTitleExact": True,
            "twoAnimationFrames": False,
        }
        palette = {"exactCoverage": [0] * 10, "nearCoverage": [7] * 10, "wholeCornerTiles": [0] * 4}
        self.rows = [
            {"role": role, "stage": "palette_missing_tiles", "getCompleted": True, "dom": copy.deepcopy(dom),
             "outerPx": [960, 680], "clientPx": [958, 660], "nativeDpi": 96, "palette": copy.deepcopy(palette),
             "viewportPx": None} for role in r.DIAGNOSTIC_ORDER
        ]
        self.diag = {
            **{k: prior.raw[k] for k in ("gpu", "source", "sourceTree", "fixture", "target", "controls", "assets")},
            "status": "DIAGNOSTIC_ONLY", "stage": "diagnose", "why": "native_observations_only",
            "lane": r.DIAGNOSTIC_LANE, "rows": self.rows,
        }

    def test_one_observation_per_role_is_unscored_even_if_all_pixels_match(self):
        for row in self.rows:
            row["stage"] = "palette_exact"
            row["viewportPx"] = [900, 600]
        out, passed = r.project_diagnose(self.diag, 0)
        self.assertTrue(passed)
        self.assertEqual(out["status"], "DIAGNOSTIC_ONLY")
        self.assertEqual(out["rows"], self.rows)
        self.assertNotIn("metrics", out)

    def test_native_failure_and_truncated_success_refused(self):
        with self.assertRaises(ValueError):
            r.project_diagnose(self.diag, 1)
        with self.assertRaises(ValueError):
            r.project_diagnose({**self.diag, "rows": self.rows[:2]}, 0)

    def test_duplicate_reorder_and_unknown_row_stage_refused(self):
        for rows in ([self.rows[0], self.rows[0], self.rows[2]],
                     [self.rows[1], self.rows[0], self.rows[2]],
                     [{**self.rows[0], "stage": "unreviewed"}, *self.rows[1:]]):
            with self.assertRaises(ValueError):
                r.project_diagnose({**self.diag, "rows": rows}, 0)

    def test_presence_and_resource_payload_rejected_including_hold(self):
        for payload in (
            {**self.diag, "metrics": {"cpuPct": 1.2}},
            {**self.diag, "status": "HOLD", "metrics": {}},
            {**self.diag, "status": "MEASURED"},
            {**self.diag, "target": [900, 600.0]},
            {**self.diag, "gpu": 0},
        ):
            with self.assertRaises(ValueError):
                r.project_diagnose(payload, 0)
        with self.assertRaises(ValueError):
            r.project(self.diag, "triad", 0)

    def test_raw_and_unknown_nested_fields_never_echo(self):
        for extra in (
            {"url": "http://127.0.0.1:10000/static.html"},
            {"dom": {**self.rows[0]["dom"], "title": "Unexpected title"}},
            {"palette": {**self.rows[0]["palette"], "pixels": [1, 2, 3]}},
            {"palette": {**self.rows[0]["palette"], "wholeCornerTiles": [34] * 4}},
            {"palette": {**self.rows[0]["palette"], "exactCoverage": [8] * 10}},
            {"nativeDpi": True},
        ):
            with self.assertRaises(ValueError):
                r.project_diagnose({**self.diag, "rows": [{**self.rows[0], **extra}, *self.rows[1:]]}, 0)

    def test_hold_has_ordered_partial_rows_but_no_resource_figures(self):
        out, passed = r.project_diagnose({**self.diag, "status": "HOLD", "rows": self.rows[:1],
            "why": "diagnostic_scope_incomplete"}, 1)
        self.assertFalse(passed)
        self.assertEqual(len(out["rows"]), 1)
        self.assertNotIn("metrics", out)

    def test_missing_dom_is_distinct_from_missing_get(self):
        self.rows[0]["dom"] = None
        self.rows[1].update(stage="fixture_get_unavailable", getCompleted=False, dom=None, palette=None)
        out, passed = r.project_diagnose(self.diag, 0)
        self.assertTrue(passed)
        self.assertIsNotNone(out["rows"][0]["palette"])
        self.assertFalse(out["rows"][1]["getCompleted"])

    def test_unowned_scope_cannot_finish_as_completed_diagnosis(self):
        self.rows[2]["stage"] = "owned_scope_unverified"
        with self.assertRaises(ValueError):
            r.project_diagnose(self.diag, 0)


class PaintedReceiptGate(unittest.TestCase):
    def setUp(self):
        prior = ReceiptGate()
        prior.setUp()
        self.raw = {
            **prior.raw, "lane": r.PAINTED_LANE, "paintReadyTrue": True,
            "hostImageOS": r.PAINTED_IMAGE[0], "hostImageVersion": r.PAINTED_IMAGE[1],
            "controls": {**prior.raw["controls"], "screenPx": [1024, 768], "workPx": [1024, 720]},
        }

    def test_admits_exact_host_paint_native_mask_and_three_rotations(self):
        receipt, passed = r.project_measure_ready(self.raw, 0)
        self.assertTrue(passed)
        self.assertTrue(receipt["paintReadyTrue"])
        self.assertEqual(receipt["metrics"], self.raw["metrics"])
        self.assertEqual(receipt["lane"], r.PAINTED_LANE)

    def test_wrong_host_geometry_missing_paint_and_output_prevent_score(self):
        for change in ({"hostImageOS": "win25"}, {"hostImageVersion": "another_image"},
                       {"controls": {**self.raw["controls"], "workPx": [1024, 728]}},
                       {"paintReadyTrue": False}, {"paintReadyTrue": 1},
                       {"fingerprint": "0" * 64}, {"excludedCornerPx": 13}):
            with self.subTest(change=change), self.assertRaises(ValueError):
                r.project_measure_ready({**self.raw, **change}, 0)
        missing = {k: v for k, v in self.raw.items() if k != "paintReadyTrue"}
        with self.assertRaises(ValueError):
            r.project_measure_ready(missing, 0)

    def test_does_not_convert_native_failure_hold_or_another_lane_into_score(self):
        with self.assertRaises(ValueError):
            r.project_measure_ready(self.raw, 1)
        with self.assertRaises(ValueError):
            r.project_measure_ready({**self.raw, "lane": r.LANE}, 0)
        with self.assertRaises(ValueError):
            r.project(self.raw, "triad", 0)
        result, passed = r.project_measure_ready({**self.raw, "status": "HOLD"}, 1)
        self.assertFalse(passed)
        self.assertNotIn("metrics", result)
        self.assertNotIn("paintReadyTrue", result)

    def test_raw_diagnostic_not_projected_into_measurement(self):
        with self.assertRaises(ValueError):
            r.project_measure_ready({**self.raw, "rows": []}, 0)


class NaturalReceiptGate(unittest.TestCase):
    def setUp(self):
        prior = PaintedReceiptGate()
        prior.setUp()
        self.raw = {
            **prior.raw, "lane": r.NATURAL_LANE, "target": [890, 615],
            "fingerprint": r.NATURAL_FINGERPRINT, "comparedPixels": 546774,
        }
        self.optical = {
            "stage": "missing_tiles", "outerPx": [960, 680], "clientPx": [944, 641],
            "viewportPx": None, "wholeCornerTiles": [1, 2, 0, 33],
        }

    def test_admits_exact_natural_geometry_and_mask_without_v4_leak(self):
        out, ok = r.project_measure_natural(self.raw, 0)
        self.assertTrue(ok)
        self.assertEqual(out["target"], [890, 615])
        self.assertEqual(out["fingerprint"], r.NATURAL_FINGERPRINT)
        self.assertEqual(out["comparedPixels"], 546774)
        self.assertEqual(out["lane"], r.NATURAL_LANE)
        self.assertNotIn("opticalOnHold", out)

    def test_never_substitutes_v4_or_unverified_rect_into_natural_score(self):
        for change in (
            {"target": [900, 600]}, {"target": [890.0, 615]},
            {"fingerprint": r.FINGERPRINT}, {"comparedPixels": 539424},
            {"comparedPixels": 546774.0}, {"excludedCornerPx": 13},
            {"paintReadyTrue": False}, {"hostImageVersion": "20261207.335.2"},
            {"opticalOnHold": self.optical}, {"lane": r.PAINTED_LANE},
        ):
            with self.subTest(change=change), self.assertRaises(ValueError):
                r.project_measure_natural({**self.raw, **change}, 0)
        with self.assertRaises(ValueError):
            r.project_measure_ready(self.raw, 0)

    def test_holds_may_record_owned_bounded_optical_evidence_not_metrics(self):
        out, ok = r.project_measure_natural({
            **self.raw, "status": "HOLD", "stage": "browser_admission",
            "arm": "dexerion", "opticalOnHold": self.optical
        }, 1)
        self.assertFalse(ok)
        self.assertEqual(out["opticalOnHold"], self.optical)
        self.assertNotIn("metrics", out)
        self.assertNotIn("paintReadyTrue", out)

    def test_rejects_raw_unknown_or_unbounded_optical_data(self):
        base = {**self.raw, "status": "HOLD", "stage": "measuring", "arm": "edge"}
        for extra in ({"outerPx": [4097, 600]}, {"stage": "unreviewed"}, {"viewportPx": [890, True]},
                      {"wholeCornerTiles": [0, 0, 0, 34]}, {"url": "http://127.0.0.1/"},
                      {"pixels": [0, 1, 2]}):
            with self.subTest(extra=extra), self.assertRaises(ValueError):
                r.project_measure_natural({**base, "opticalOnHold": {**self.optical, **extra}}, 1)


class RepeatReceiptGate(unittest.TestCase):
    def setUp(self):
        prior = NaturalReceiptGate()
        prior.setUp()
        self.raw = {**prior.raw, "lane": r.REPEAT_LANE, "reverseOrder": True,
                    "orders": copy.deepcopy(r.REPEAT_ORDERS), "assets": copy.deepcopy(r.REPEAT_ASSETS)}
        self.optical = prior.optical

    def test_exact_reversed_schedule_preserves_v5_artifact_and_metrics(self):
        out, passed = r.project_measure_repeat(self.raw, 0)
        self.assertTrue(passed)
        self.assertEqual(out["orders"], r.REPEAT_ORDERS)
        self.assertIs(out["reverseOrder"], True)
        for key in ("target", "comparedPixels", "fingerprint", "metrics"):
            self.assertEqual(out[key], self.raw[key])
        self.assertEqual(out["lane"], r.REPEAT_LANE)

    def test_no_route_without_exact_order_and_desktop_proof(self):
        for change in (
            {"reverseOrder": False}, {"reverseOrder": 1}, {"orders": None}, {"orders": []},
            {"orders": [list(reversed(o)) for o in r.REPEAT_ORDERS]},
            {"orders": [r.REPEAT_ORDERS[0], r.REPEAT_ORDERS[1], r.REPEAT_ORDERS[1]]},
            {"lane": r.NATURAL_LANE}, {"hostImageVersion": "another_image"}, {"target": [900, 600]},
        ):
            with self.subTest(change=change), self.assertRaises(ValueError):
                r.project_measure_repeat({**self.raw, **change}, 0)
        with self.assertRaises(ValueError):
            r.project_measure_repeat(self.raw, 1)
        with self.assertRaises(ValueError):
            r.project_measure_natural(self.raw, 0)

    def test_same_host_but_changed_exact_stock_or_oem_is_not_a_repeat(self):
        for role, key, value in (
            ("edge", "version", "158.0.4370.62"),
            ("chrome", "sha256", "1" * 64),
            ("dexerion", "sha256", "2" * 64),
            ("dexerion", "appAsarSha256", "3" * 64),
        ):
            with self.subTest(role=role, key=key):
                data = copy.deepcopy(self.raw)
                data["assets"][role][key] = value
                out, passed = r.project_measure_repeat(data, 0)
                self.assertFalse(passed)
                self.assertEqual(out["why"], "repeat_asset_identity_changed")
                self.assertNotIn("metrics", out)
                self.assertNotIn("orders", out)

    def test_hold_never_exposes_metrics_order_markers_or_paint(self):
        held = {**self.raw, "status": "HOLD", "stage": "browser_admission",
                "arm": "edge", "opticalOnHold": self.optical}
        out, passed = r.project_measure_repeat(held, 1)
        self.assertFalse(passed)
        self.assertEqual(out["opticalOnHold"], self.optical)
        self.assertTrue({"metrics", "reverseOrder", "orders", "paintReadyTrue"}.isdisjoint(out))
        held.pop("reverseOrder")
        held.pop("orders")
        self.assertFalse(r.project_measure_repeat(held, 1)[1])


if __name__ == "__main__":
    unittest.main()
