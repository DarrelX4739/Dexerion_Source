"""Synthetic fixed-time typing tests; no real keyboard, device or browser."""
from dataclasses import replace
import json
from unittest import TestCase

import typed_input_cpu as s

ANCHOR = 8_000_000_000
TEXT = "http://127.0.0.1:4011/typing/draft"
CORE_TICKS = 2_500_000


class Job:
    def __init__(self):
        first = s.lattice(ANCHOR)[0]
        self.now = first - 10_000_000
        self.seen = []
        self.type_calls = []
        self.focus_checks = 0
        self.fail_focus_at = 0
        self.oversleep = 0
        self.width = 2_000_000
        self.key_return = None
        self.key_width = 5_000_000
        self.stuck = False

    def clock(self):
        return self.now

    def sleep(self, sec):
        if not self.stuck:
            self.now += round(sec * 1e9) + self.oversleep

    def assert_foreground(self, hwnd):
        assert hwnd == "only-owned"
        self.focus_checks += 1
        if self.focus_checks == self.fail_focus_at:
            raise s.base.core.Hold("synthetic_focus_lost")
        self.now += 300_000

    def cpu_sample(self):
        left = self.now
        self.seen.append(left)
        self.now += self.width
        return {"left_ns":left, "right_ns":self.now, "usage_100ns":len(self.seen)*15_000,
                "total_processes":10 if len(self.seen) > 14 else 7,
                "active_processes":4 if len(self.seen) > 15 else 6}

    def send_type(self, packets):
        self.type_calls.append((self.now,packets,len(self.seen)))
        self.now += self.key_width
        return self.key_return

    def collect(self, mode, text=TEXT):
        return s.collect_typed(self,"only-owned",self.send_type,mode=mode,anchor=ANCHOR,text=text,
                               clock=self.clock,sleep=self.sleep)


def trace(mode, ticks, *, width=0, pin=None):
    points, tick = [], 0
    for i, due in enumerate(s.lattice(ANCHOR)):
        points.append(s.base.Point(due,due,due+width,due+width,tick,7,4))
        tick += ticks.get(i,0)
    ordinal = s.MODES[mode]
    start=points[ordinal].batch_right
    action=s.TypedBatch(start,start,start+1,start+1)
    return s.TypedTrace(mode,ANCHOR,pin or s.payload_pin(TEXT),action,tuple(points))


class Typed(TestCase):
    def test_only_one_unicode_batch_per_arm_and_identical_payload(self):
        observed = []
        for mode, ordinal in (("early",8),("late",24)):
            j = Job()
            arm = j.collect(mode)
            self.assertEqual(len(arm.points),41)
            self.assertEqual(len(s.buckets(arm)),40)
            self.assertEqual(len(j.type_calls),1)
            stamp,pk,previous=j.type_calls[0]
            self.assertEqual(previous,ordinal+1)
            self.assertEqual(stamp,arm.action.left)
            self.assertEqual(j.focus_checks,41*2+2)
            self.assertEqual(tuple(x-q for x,q in zip(j.seen,s.lattice(ANCHOR))), (300_000,)*41)
            self.assertEqual(pk,tuple(row for ch in TEXT for row in ((0,ord(ch),4),(0,ord(ch),6))))
            self.assertNotIn((13,0,0),pk)
            self.assertEqual(arm.payload_pin,s.payload_pin(TEXT))
            self.assertLessEqual(arm.points[ordinal].batch_right,arm.action.left)
            self.assertLess(arm.action.right,arm.points[ordinal+1].left)
            observed.append(pk)
        self.assertEqual(*observed)

    def test_exact_math_pair_phases_and_private_projection(self):
        a=trace("early",{8:CORE_TICKS,24:CORE_TICKS//10,33:20_000})
        b=trace("late",{8:CORE_TICKS//5,24:CORE_TICKS//2,33:10_000})
        frozen=s.summarize(a)
        self.assertEqual(tuple(x["bins"] for x in frozen["phases"].values()),(8,8,8,8,8,40))
        self.assertEqual(frozen["phases"]["whole"]["cpu100ns"],a.points[-1].ticks)
        self.assertEqual(frozen["phases"]["early"]["binsDefinitelyAtOrAbove10pp"],1)
        out=s.paired_math(a,b)
        self.assertEqual(out["earlyWindowEarlyMinusLate"], {"peakDifferenceMpp":[80_000,80_000],
                                                              "cpuDifference100ns":2_000_000})
        self.assertEqual(out["lateWindowLateMinusEarly"], {"peakDifferenceMpp":[40_000,40_000],
                                                              "cpuDifference100ns":1_000_000})
        for row in (out,frozen):
            text=json.dumps(row)
            self.assertNotIn(TEXT,text)
            self.assertNotIn(a.payload_pin,text)
            self.assertNotIn(str(ANCHOR),text)
            for field in ("roleBreakdown","gpu","power","comparativeScore"):
                self.assertIsNone(row[field])

    def test_bounds_reuse_existing_outward_rounding_not_false_certainty(self):
        a=trace("early",{8:CORE_TICKS},width=10_000_000)
        b=trace("late",{8:CORE_TICKS,24:CORE_TICKS},width=10_000_000)
        self.assertEqual(s.buckets(a)[8],(CORE_TICKS,96153,104167))
        self.assertEqual(s.paired_math(a,b)["earlyWindowEarlyMinusLate"]["peakDifferenceMpp"],
                         [-8_014,8_014])

    def test_invalid_modes_payload_and_anchor_do_not_send(self):
        for mode,text in (("Early",TEXT),(True,TEXT),("early",TEXT+"\r"),("early","\x00"),
                          ("early","é"),("early","x"*161),("early","foo\nbar"),("early"," "+TEXT)):
            j=Job()
            with self.assertRaises(s.base.core.Hold):
                j.collect(mode,text)
            self.assertEqual(j.type_calls,[])
        j=Job()
        j.now -= s.STEP_NS
        with self.assertRaisesRegex(s.base.core.Hold,"burst_start_invalid"):
            j.collect("early")
        self.assertEqual(j.type_calls,[])

    def test_deadline_foreground_and_clock_hold_without_measurement(self):
        for prop,value,reason in (("oversleep",s.base.MAX_LATE_NS+1,"burst_late_or_early"),
                                  ("stuck",True,"burst_clock_invalid"),
                                  ("width",s.base.MAX_BATCH_NS,"burst_batch_invalid"),
                                  ("fail_focus_at",4,"synthetic_focus_lost")):
            j=Job()
            setattr(j,prop,value)
            with self.assertRaisesRegex(s.base.core.Hold,reason):
                j.collect("late")
            self.assertEqual(j.type_calls,[])
        j=Job()
        j.fail_focus_at=55
        with self.assertRaisesRegex(s.base.core.Hold,"synthetic_focus_lost"):
            j.collect("late")
        self.assertEqual(len(j.type_calls),1)

    def test_wrong_timing_label_trimmed_samples_lifetime_regression_hold(self):
        a=trace("early",{})
        broken = list(a.points)
        broken[25]=replace(broken[25],lifetime=1,live=1)
        for wrong in (replace(a,mode="late"),replace(a,points=a.points[1:]),
                      replace(a,points=tuple(broken)),replace(a,action=replace(a.action,batch_right=a.action.batch_left-1))):
            with self.assertRaises(s.base.core.Hold):
                s.summarize(wrong)

    def test_pair_requires_same_payload_correct_arm_order_and_no_promotion(self):
        a,b = trace("early",{}),trace("late",{})
        self.assertFalse(s.paired_math(a,b)["promotionEligible"])
        for l,r in ((b,a),(a,a),(a,replace(b,payload_pin="b"*64))):
            with self.assertRaisesRegex(s.base.core.Hold,"typing_pair_unverified"):
                s.paired_math(l,r)

    def test_invalid_sender_return_or_prolonged_input_holds_no_retries(self):
        for prop,value in (("key_return",True),("key_width",s.base.MAX_BATCH_NS)):
            j=Job()
            setattr(j,prop,value)
            with self.assertRaises(s.base.core.Hold):
                j.collect("early")
            self.assertEqual(len(j.type_calls),1)
