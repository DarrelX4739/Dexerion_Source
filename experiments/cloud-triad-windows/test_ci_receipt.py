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


if __name__ == "__main__":
    unittest.main()
