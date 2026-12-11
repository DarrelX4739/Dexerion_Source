"""Mocked gates only. These are not Win32 acquisitions or benchmark values."""
from contextlib import contextmanager
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import run_win_triad as q
import win_ready_compare as ready

def good_beacon():
    return {"cssViewport":[890,615],"dprPermille":1000,"visibility":"visible",
            "expectedCornerColors":15,"expectedCornerBounds":15,"fixtureTitleExact":True,
            "twoAnimationFrames":True}

def matching_host():
    return {"hostImageOS":ready.HOST[0],"hostImageVersion":ready.HOST[1],
            "controls":{"screenPx":list(ready.SCREEN),"workPx":list(ready.WORK)}}

class MeasuresOnlyReady(unittest.TestCase):
    def test_ready_witness_may_predate_final_size_but_checks_all_liveness(self):
        signed=good_beacon()
        self.assertTrue(ready.valid_ready(signed))
        for key,val in (("twoAnimationFrames",False),("visibility","hidden"),("expectedCornerColors",14),
                        ("expectedCornerBounds",0),("fixtureTitleExact",False),("dprPermille",1125),
                        ("cssViewport",[0,615])):
            with self.subTest(key=key):
                self.assertFalse(ready.valid_ready({**signed,key:val}))
        self.assertFalse(ready.valid_ready({**signed,"other":True}))

    def test_image_screen_and_work_checked_before_any_arm(self):
        b=matching_host()
        for changed in ({**b,"hostImageVersion":"different"},
                        {**b,"controls":{**b["controls"],"workPx":[1024,700]}},
                        {**b,"controls":{**b["controls"],"screenPx":[1024,800]}}):
            with self.subTest(changed=changed),patch.object(ready,"arm") as arm:
                with self.assertRaisesRegex(q.Hold,"native_layout_unverified"):
                    ready.conduct_ready(q,None,None,changed)
                arm.assert_not_called()

    def test_all_three_smoke_precede_any_bracket_and_rotations_equal_v2(self):
        steps=[]
        def fake_arm(q_, native, role, spec, receipt, measure):
            steps.append((role,measure))
            return {"role":role,"cpuPct":1,"privateMiB":100} if measure else None
        data=matching_host()
        with patch.object(ready,"arm",side_effect=fake_arm):
            out=ready.conduct_ready(q,None,dict.fromkeys(ready.SEEDS),data)
        self.assertEqual(steps[:3],[(r,False) for r in q.BROWSER])
        self.assertEqual(steps[3:],[(r,True) for row in q.TRIADS for r in row])
        self.assertEqual(len(out),3)
        self.assertEqual(data["fingerprint"],q.RGB_SHA)
        self.assertEqual(data["comparedPixels"],539424)
        self.assertNotIn("metrics",data)

    def test_failure_in_last_timed_arm_does_not_publish_partial_result(self):
        def fake_arm(*a,measure):
            if a[2]=="chrome" and ordinal[0]==11:
                raise q.Hold("late_full_pixels_refused")
            ordinal[0]+=1
            return {"role":a[2],"cpuPct":1,"privateMiB":100} if measure else None
        ordinal=[0]
        data=matching_host()
        with patch.object(ready,"arm",side_effect=fake_arm), self.assertRaisesRegex(q.Hold,"late_full_pixels_refused"):
            ready.conduct_ready(q,None,dict.fromkeys(ready.SEEDS),data)
        self.assertEqual(ordinal[0],11)
        self.assertNotIn("metrics",data)

    def actual_arm_mock(self, item, target):
        calls=[]
        job=Mock(assert_foreground=Mock())
        job.window.return_value=7
        job.api.GetDpiForWindow.return_value=96
        sample={"private_working_set_bytes":1048576,"processes":2,"before_ns":50,"after_ns":55}
        job.memory_sample.side_effect=lambda:(calls.append("memory"),sample)[1]
        samples=iter((
            dict(left_ns=0,right_ns=10,usage_100ns=100,active_processes=2,total_processes=2),
            dict(left_ns=60,right_ns=80,usage_100ns=100,active_processes=2,total_processes=2)))
        job.cpu_sample.side_effect=lambda:(calls.append("cpu"),next(samples))[1]
        count=[0]
        @contextmanager
        def server():
            yield {"url":"http://127.0.0.1:54300/paint-ready-benchmark/"+"a"*32,
                   "successfulGets":lambda:count[0],"delivery":SimpleNamespace(wait=lambda _:True),
                   "beacon":lambda:(calls.append("auth"),item)[1]}
        @contextmanager
        def native_job(native,spec,args,fixture,before,receipt):
            self.assertEqual(before,0)
            self.assertIn("/paint-ready-benchmark/",args[-1])
            count[0]=1
            yield job
        proof=lambda *a:(calls.append("proof"),target)[1]
        sample_clock=SimpleNamespace(sleep=lambda _:calls.append("quiet"),monotonic=lambda:0)
        spec={"path":Path("sample.exe"),"version":"1.0.0"}
        with (patch.object(ready,"paint_ready_server",server),patch.object(ready,"time",sample_clock),
              patch.object(q,"owned_fixture_job",native_job), patch.object(q,"ensure_assets"),
              patch.object(q,"screenshot_gate",side_effect=proof),
              patch.object(q,"native_view",return_value=target)):
            try:
                outcome=ready.arm(q,None,"dexerion",spec,{},measure=False)
            except q.Hold as exc:
                outcome=str(exc)
        return job,calls,outcome

    def test_one_shot_liveness_native_full_proof_and_settle_precede_cpu(self):
        j,calls,outcome=self.actual_arm_mock(good_beacon(),(*q.TARGET,q.RGB_SHA))
        self.assertIsNone(outcome)
        self.assertEqual(calls,["auth","proof","quiet","cpu","memory","cpu"])
        j.activate.assert_called_once_with(7,width=970,height=665)
        j.close.assert_called_once_with(7)

    def test_fallback_or_wrong_physical_size_does_not_touch_cpu(self):
        j,calls,outcome=self.actual_arm_mock({**good_beacon(),"twoAnimationFrames":False},(*q.TARGET,q.RGB_SHA))
        self.assertEqual(outcome,"fixture_paint_readiness_unverified")
        self.assertEqual(calls,["auth"])
        j.cpu_sample.assert_not_called()
        j,calls,outcome=self.actual_arm_mock(good_beacon(),(899,600,q.RGB_SHA))
        self.assertEqual(outcome,"unexpected_exact_pixels")
        self.assertEqual(calls,["auth","proof"])
        j.cpu_sample.assert_not_called()

if __name__=="__main__":
    unittest.main()
