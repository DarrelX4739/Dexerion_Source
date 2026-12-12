from fractions import Fraction as F
import json
import unittest

import cpu_phase_observer as p


def token(i):
    return f'{i:032x}'


class Clock:
    def __init__(self): self.now=1
    def clock(self): return self.now
    def sleep(self,seconds): self.now+=round(seconds*1_000_000_000)


class Job:
    def __init__(self,c):
        self.c=c
        self.calls=[]
        self.changer=lambda x,n:x
        self.active=lambda i:2 if i<2 else 1
    def assert_foreground(self,hwnd):
        if hwnd!=11: raise AssertionError
    def cpu_sample(self):
        i=len([x for x in self.calls if x=="cpu"])
        self.calls.append("cpu")
        t=self.c.now
        self.c.now+=5000
        row=dict(left_ns=t,right_ns=self.c.now,usage_100ns=t//10_000,
                 total_processes=3,active_processes=self.active(i))
        return self.changer(row,i)
    def memory_sample(self):
        self.calls.append("ram")
        return dict(before_ns=self.c.now,after_ns=self.c.now+1_000_000,
                    private_working_set_bytes=1024,processes=1)


def make_trace(k, bins):
    c=1_000_000_000+k*100_000_000_000
    time=(c,c+2_300_000_000,c+17_300_010_000,c+47_300_010_000,c+62_300_010_000)
    cpu=[0]
    for segment in bins: cpu.append(cpu[-1]+segment)
    return p.Trace(*(p.Point(ts,ts+10_000,ticks,2,1) for ts,ticks in zip(time,cpu,strict=True)))


class AcquiredObserver(unittest.TestCase):
    def make_setup(self):
        c=Clock()
        j=Job(c)
        sweep=p.mark_sweep(j,11,c.clock())
        p.sleep_original_settle(1,clock=c.clock,sleep=c.sleep)
        return c,j,sweep

    def test_original_full_timer_3_additional_reads_immediate_ex2_child_exit(self):
        c,j,s=self.make_setup()
        t=p.observe_window(j,11,s,clock=c.clock,sleep=c.sleep)
        self.assertEqual(j.calls,["cpu"]*5+["ram"])
        self.assertEqual(t.start.left_ns,1+p.PREP_MIN_NS)
        self.assertEqual(t.end.left_ns-t.start.right_ns,p.q.BRACKET_NS)
        self.assertEqual((t.start.active_processes,t.end.active_processes),(2,1))
        self.assertTrue(all(0<=mid.left_ns-t.start.right_ns-cut<=p.MAX_MID_LATE_NS
                            for mid,cut in zip((t.t15,t.t45),p.MID_NS,strict=True)))
        self.assertTrue(all(p.cpu_band(a,b)[0]>0 for a,b in zip(t,t[1:])))

    def test_late_or_two_missed_checkpoints_never_reach_a_partial_score(self):
        for jump,kind in ((16,"late"),(61,"incomplete")):
            c,j,s=self.make_setup()
            counter=[0]
            def sleeper(seconds):
                counter[0]+=1
                c.sleep(jump if counter[0]==1 else seconds)
            with self.subTest(jump=jump),self.assertRaisesRegex(p.Hold,kind):
                p.observe_window(j,11,s,clock=c.clock,sleep=sleeper)
            self.assertNotIn("ram",j.calls)

    def test_negative_malformed_or_dropped_checkpoint(self):
        for invalid in (None,False,{"usage_100ns":1},-1):
            c,j,s=self.make_setup()
            def change(row,i):
                if i!=2: return row
                if invalid==-1: return {**row,"usage_100ns":-1}
                return invalid
            j.changer=change
            with self.subTest(invalid=invalid),self.assertRaisesRegex(p.Hold,"invalid"):
                p.observe_window(j,11,s,clock=c.clock,sleep=c.sleep)

    def test_bad_ex2_gate_keeps_original_hold(self):
        c,j,s=self.make_setup()
        old=j.memory_sample
        def mem():
            a=old()
            return {**a,"before_ns":a["before_ns"]+60_000_000,"after_ns":a["after_ns"]+60_000_000}
        j.memory_sample=mem
        with self.assertRaisesRegex(p.q.v6.Hold,"unbound_private_resident_sample"):
            p.observe_window(j,11,s,clock=c.clock,sleep=c.sleep)

    def test_foreground_loss_and_stalled_clock_do_not_retry_input_or_metrics(self):
        c,j,s=self.make_setup()
        with self.assertRaisesRegex(p.Hold,"clock_invalid"):
            p.observe_window(j,11,s,clock=c.clock,sleep=lambda s:None)
        c,j,s=self.make_setup()
        def lost(_): raise RuntimeError("lost foreground")
        j.assert_foreground=lost
        with self.assertRaisesRegex(RuntimeError,"lost"):
            p.observe_window(j,11,s,clock=c.clock,sleep=c.sleep)
        self.assertEqual(j.calls,["cpu"])

    def test_sweep_anchor_stays_close_without_extending_original_settle(self):
        c=Clock(); j=Job(c)
        c.now+=100_000_000
        with self.assertRaisesRegex(p.Hold,"anchor_late"):
            p.mark_sweep(j,11,1)
        c=Clock(); j=Job(c)
        p.mark_sweep(j,11,1)
        p.sleep_original_settle(1,clock=c.clock,sleep=c.sleep)
        self.assertEqual(c.now,1+p.PREP_MIN_NS)


class Projection(unittest.TestCase):
    def test_descriptive_focused_early_and_later_status_when_full_is_meaningful(self):
        reference=(100_000,600_000,1_200_000,600_000)
        a=make_trace(0,reference)
        b=make_trace(1,(200_000,2_100_000,1_200_000,600_000))
        steady=make_trace(2,(100_000,600_000,2_200_000,1_500_000))
        late=make_trace(3,(100_000,600_000,1_200_000,1_900_000))
        mixed=make_trace(4,(100_000,1_400_000,2_200_000,600_000))
        self.assertEqual(p.pair_diagnosis(a,b),"early_window_weighted_disagreement")
        self.assertEqual(p.pair_diagnosis(a,steady),"later_disagreement_present_in_both_slices")
        self.assertEqual(p.pair_diagnosis(a,late),"later_window_weighted_disagreement")
        self.assertEqual(p.pair_diagnosis(a,mixed),"mixed_or_indeterminate_disagreement")
        self.assertEqual(p.pair_diagnosis(a,make_trace(5,reference)),"whole_window_disagreement_not_resolved")
        self.assertEqual(p.pair_diagnosis(b,a),p.pair_diagnosis(a,b))

    def test_exact_sum_of_side_contributions_without_same_duration_assumption(self):
        t=p.validate_trace(make_trace(0,(100_000,600_000,1_200_000,600_000)))
        spans=tuple(p.contribution(t,a,b) for a,b in zip(t[1:],t[2:]))
        self.assertEqual(tuple(sum(x[i] for x in spans) for i in range(2)),
                         p.contribution(t,t.start,t.end))
        self.assertNotEqual(p.cpu_band(t.start,t.t15),spans[0])
        self.assertIsInstance(spans[0][0],F)

    def test_clock_count_and_used_process_total_regression(self):
        a=p.validate_trace(make_trace(0,(100_000,600_000,1_200_000,600_000)))
        for corrupt,reason in (
            (a._replace(t45=a.t45._replace(usage_100ns=a.t15.usage_100ns-1)),"regression"),
            (a._replace(t45=a.t45._replace(total_processes=1)),"regression"),
            (a._replace(t45=a.t45._replace(left_ns=a.t15.right_ns)),"invalid"),
            (a._replace(t45=a.t45._replace(left_ns=a.t45.left_ns+500_000_000,
                                           right_ns=a.t45.right_ns+500_000_000)),"late"),
            (a._replace(end=a.end._replace(left_ns=a.end.left_ns+600_000_000,
                                           right_ns=a.end.right_ns+600_000_000)),"full_window"),
        ):
            with self.subTest(reason=reason),self.assertRaisesRegex(p.Hold,reason):
                p.validate_trace(corrupt)

    def test_every_arm_pinned_same_job_full_postvalidation_order_and_scope(self):
        host=token(1)
        arms=tuple(p.Arm(role,host,token(10+i),token(20+i),True,
                        make_trace(i,(100_000,600_000,1_200_000,600_000))) for i,role in enumerate(p.ROLE_ORDER))
        r=p.project_calibration(host,arms)
        self.assertEqual(r["status"],"aa_diagnostic_only")
        self.assertEqual(set(r["pairs"]),set(p.ROLE_ORDER))
        self.assertIsNone(r["comparativeScore"])
        self.assertIsNone(r["gpu"])
        self.assertIsNone(r["power"])
        for private in (host,arms[0].job,arms[0].profile,"left_ns","usage_100ns","raw id"):
            self.assertNotIn(private,json.dumps(r))
        tests=(arms[1:],arms[::-1],(arms[0]._replace(job=arms[0].profile),*arms[1:]),
            (arms[0]._replace(host=token(800)),*arms[1:]),(arms[0]._replace(post_validated_and_drained=False),*arms[1:]),
            (arms[0]._replace(trace=arms[1].trace),*arms[1:]))
        for reject in tests:
            actual=p.project_calibration(host,reject)
            self.assertEqual(actual["status"],"hold")
            self.assertIsNone(actual["pairs"])


if __name__=="__main__":
    unittest.main()
