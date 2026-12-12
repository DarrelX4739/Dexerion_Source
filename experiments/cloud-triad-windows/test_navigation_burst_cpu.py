"""Synthetic owned Job/QPC tests; no native host or browser."""
from dataclasses import replace
import json
import unittest

import navigation_burst_cpu as n

ANCHOR = 8_000_000_000
DEFAULT = 25_000


def shape(changes=None, *, width=0):
    now, ticks = 20_000_000_001, 0
    points = []
    for i, due in enumerate(n.lattice(ANCHOR)):
        points.append(n.Point(due, due, due+width, due+width, now+ticks,
                              7 if i < 14 else 9, 4 if i < 14 else 3))
        ticks += (changes or {}).get(i, DEFAULT)
    zero = points[n.PRE].batch_right
    return n.Trace(ANCHOR, n.Press(zero, zero, zero+1, zero+1), tuple(points))


def edit_point(trace, index, **changes):
    points = list(trace.points)
    points[index] = replace(points[index], **changes)
    return replace(trace, points=tuple(points))


class FakeJob:
    def __init__(self):
        self.now = n.lattice(ANCHOR)[0]-4_000_000
        self.sampled = []
        self.assertions = 0
        self.presses = []
        self.sleeps = []
        self.oversleep = 0
        self.width = 2_000_000
        self.clock_stalls = False
        self.lose_at_assertion = 0

    def clock(self):
        return self.now

    def sleep(self, delay):
        self.sleeps.append(delay)
        if not self.clock_stalls:
            self.now += round(delay*1e9) + self.oversleep

    def assert_foreground(self, hwnd):
        assert hwnd == "private-owned-test-handle"
        self.assertions += 1
        if self.assertions == self.lose_at_assertion:
            raise n.core.Hold("fake_foreground_lost")
        self.now += 250_000

    def cpu_sample(self):
        self.sampled.append(self.now)
        a = self.now
        self.now += self.width
        return {"left_ns": a, "right_ns": self.now,
                "usage_100ns": len(self.sampled)*DEFAULT,
                "total_processes": 6, "active_processes": 4}

    def press(self):
        self.presses.append(self.now)
        self.now += 3_000_000

    def collect(self):
        return n.collect_owned(self, "private-owned-test-handle", self.press,
                               enter_due=ANCHOR, clock=self.clock, sleep=self.sleep)


def pilot(mirror=False):
    out = []
    for i, (route, mode) in enumerate(n.MIRROR if mirror else n.SCHEDULE, 1):
        span = shape({8: (3 if mode == n.ON else 1) * 2_500_000})
        out.append(n.PilotArm(route, mode, "A".lower()*32, "b"*64,
                              ("c" if route == n.A else "d")*64,
                              f"{2*i:032x}", f"{2*i+1:032x}", True, span))
    return tuple(out)


class BurstTests(unittest.TestCase):
    def test_absolute_57_endpoints_and_single_enter_bound(self):
        job = FakeJob()
        trace = job.collect()
        self.assertEqual(len(trace.points), 57)
        self.assertEqual(len(job.presses), 1)
        self.assertEqual(len(job.sampled), 57)
        self.assertEqual(job.assertions, 57*2+2)
        offsets = tuple(actual-due for actual, due in zip(job.sampled, n.lattice(ANCHOR), strict=True))
        self.assertEqual(offsets, (250_000,)*57)
        self.assertEqual(trace.press.left, job.presses[0])
        self.assertEqual(trace.press.right-trace.press.left, 3_000_000)
        self.assertLessEqual(trace.points[8].batch_right, trace.press.left)
        self.assertLess(trace.press.right, trace.points[9].left)
        self.assertEqual(len(n.buckets(trace)), 56)

    def test_exact_10pp_and_over_one_core_cpu_work_conversion(self):
        trace = shape({8: 250_000, 9: 5_000_000, 20: 100_000})
        bins = n.buckets(trace)
        self.assertEqual(bins[8], (250_000, 10_000, 10_000))
        self.assertEqual(bins[9], (5_000_000, 200_000, 200_000))
        phases = n.summarize(trace)["phases"]
        early = phases[n.LABELS[1]]
        self.assertEqual(early["peakMilliPercentagePointsOfOneCore"], [200_000, 200_000])
        self.assertEqual(early["binsDefinitelyAtOrAbove10pp"], 2)
        self.assertEqual(early["binsPossiblyAtOrAbove10pp"], 2)
        self.assertEqual(phases["whole"]["cpu100ns"], trace.points[-1].ticks-trace.points[0].ticks)
        self.assertEqual(tuple(v["bins"] for v in phases.values()), (8, 8, 40, 56))

    def test_outward_rounding_keeps_observer_width_uncertain(self):
        trace = shape({8: 250_000}, width=10_000_000)
        calc = n.buckets(trace)[8]
        self.assertEqual(calc, (250_000, 9615, 10417))
        row = n.summarize(trace)["phases"][n.LABELS[1]]
        self.assertEqual(row["binsDefinitelyAtOrAbove10pp"], 0)
        self.assertEqual(row["binsPossiblyAtOrAbove10pp"], 1)

    def test_no_private_qpc_or_role_gpu_power_in_projection(self):
        outcome = n.summarize(shape())
        serialized = json.dumps(outcome)
        self.assertNotIn(str(ANCHOR), serialized)
        self.assertNotIn("lifetime", serialized)
        self.assertNotIn("press", serialized)
        for name in ("roleBreakdown", "gpu", "power", "comparativeScore"):
            self.assertIsNone(outcome[name])

    def test_late_or_stalled_clock_and_excess_batch_stop_before_enter(self):
        for setting, value, why in (
            ("oversleep", n.MAX_LATE_NS+1, "burst_late_or_early"),
            ("clock_stalls", True, "burst_clock_invalid"),
            ("width", n.MAX_BATCH_NS, "burst_batch_invalid"),
        ):
            with self.subTest(setting=setting):
                job = FakeJob()
                setattr(job, setting, value)
                with self.assertRaisesRegex(n.core.Hold, why):
                    job.collect()
                self.assertEqual(job.presses, [])

    def test_navigation_loss_invalidates_entire_run(self):
        job = FakeJob()
        job.lose_at_assertion = 30
        with self.assertRaisesRegex(n.core.Hold, "fake_foreground_lost"):
            job.collect()
        self.assertEqual(len(job.presses), 1)

    def test_early_repeated_or_missing_sample_not_interpolated(self):
        trace = shape()
        p = trace.points[5]
        for wrong in (replace(trace, points=trace.points[:-1]),
                      edit_point(trace, 5, batch_left=p.batch_left-1, left=p.left-1),
                      edit_point(trace, 5, batch_left=p.batch_left+n.STEP_NS,
                                 left=p.left+n.STEP_NS, right=p.right+n.STEP_NS,
                                 batch_right=p.batch_right+n.STEP_NS)):
            with self.assertRaises(n.core.Hold):
                n.buckets(wrong)

    def test_counter_regression_or_bool_holds_but_child_exit_does_not(self):
        trace = shape()
        self.assertLess(trace.points[14].live, trace.points[13].live)
        self.assertEqual(n.buckets(trace)[13][0], DEFAULT)
        for wrong in ({"ticks": trace.points[29].ticks-1}, {"lifetime": 1, "live": 1},
                      {"live": False}, {"ticks": 2**63-1}):
            with self.assertRaises(n.core.Hold):
                n.buckets(edit_point(trace, 30, **wrong))

    def test_wrong_enter_side_wide_input_or_long_idle_gap_refused(self):
        trace = shape()
        valid = trace.press
        for press in (
            n.Press(valid.batch_left-1, valid.left, valid.right, valid.batch_right),
            n.Press(valid.batch_left, valid.left, valid.left+n.MAX_BATCH_NS+1,
                    valid.left+n.MAX_BATCH_NS+1),
            n.Press(valid.batch_left+n.MAX_ENTER_GAP_NS+1, valid.left+n.MAX_ENTER_GAP_NS+1,
                    valid.right+n.MAX_ENTER_GAP_NS+1, valid.batch_right+n.MAX_ENTER_GAP_NS+1),
        ):
            with self.assertRaises(n.core.Hold):
                n.buckets(replace(trace, press=press))

    def test_pilot_descriptive_off_on_off_noise_and_mirror(self):
        result = n.pilot_statistics(pilot())
        self.assertEqual(result, n.pilot_statistics(pilot(True), mirror=True))
        self.assertFalse(result["promotionEligible"])
        self.assertIsNone(result["comparativeScore"])
        metrics = result["noiseByRoute"][n.A][n.LABELS[1]]
        self.assertEqual(metrics["sameBuildOffRepeatPeakGapUpperMpp"], 0)
        self.assertEqual(metrics["observerPeakDeltaVsOffRangeMpp"], [200_000, 200_000])
        self.assertEqual(metrics["observerCpu100nsDeltaVsOffRange"], [5_000_000, 5_000_000])

    def test_censoring_and_mixed_host_build_fixture_or_nonce_hold(self):
        p = pilot()
        for mismatch in (
            p[:-1], (p[1], p[0], *p[2:]), (*p[:-1], replace(p[-1], external_arm_admitted=1)),
            (*p[:-1], replace(p[-1], host="9"*32)), (*p[:-1], replace(p[-1], asset_manifest="0"*64)),
            (*p[:-1], replace(p[-1], fixture="9"*64)),
            (*p[:-1], replace(p[-1], job_nonce=p[0].profile_nonce)),
            tuple(replace(a, fixture="9"*64) for a in p),
        ):
            with self.assertRaises(n.core.Hold):
                n.pilot_statistics(mismatch)


if __name__ == "__main__":
    unittest.main()
