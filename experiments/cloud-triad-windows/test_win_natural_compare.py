"""Fixed native-fit rules tested offline; never fabricate browser metrics."""
from contextlib import contextmanager
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch
import unittest

import run_win_triad as q
import win_natural_compare as fit
from test_win_ready_compare import good_beacon

def host():
    return {"hostImageOS":fit.HOST[0],"hostImageVersion":fit.HOST[1],
            "controls":{"screenPx":list(fit.SCREEN),"workPx":list(fit.WORK)}}

def opt(size, outer=(960,680)):
    return {"viewportPx":list(size),"outerPx":list(outer),"clientPx":[944,672],
            "nativeDpi":96,"palette":{"wholeCornerTiles":[1,1,1,1]}}

class NaturalWindowFit(unittest.TestCase):
    def test_fixed_preregistered_scenes_and_target_hash(self):
        from hashlib import sha256
        w,h=fit.TARGET
        b=b"".join(q.vis.view_clip(w,h,q.vis.scene_rgb(w,h),w,h))
        self.assertEqual(len(b)//3,546774)
        self.assertEqual(sha256(b).hexdigest(),fit.RGB_SHA)
        self.assertEqual(fit.TARGET,(890,615))
        self.assertEqual(q.TARGET,(900,600))

    def test_resize_is_based_only_on_this_owned_arms_exact_overlay_proof(self):
        for role,observed,outer in (("edge",(936,588),(914,707)),("chrome",(944,585),(906,710))):
            j=Mock()
            with self.subTest(role=role),patch.object(fit,"exact_observation",side_effect=(opt(observed),opt(fit.TARGET))) as render:
                fit.fit(q,None,j,4,role,{})
                j.resize.assert_called_once_with(4,*outer)
                self.assertEqual(render.call_args.kwargs,{"target":True})

    def test_preserve_dexerions_verified_original_placement(self):
        j=Mock()
        with patch.object(fit,"exact_observation",return_value=opt(fit.TARGET)):
            fit.fit(q,None,j,4,"dexerion",{})
            j.resize.assert_not_called()
        with patch.object(fit,"exact_observation",return_value=opt((889,615))),              self.assertRaisesRegex(q.Hold,"natural_dex_viewport_changed"):
            fit.fit(q,None,j,4,"dexerion",{})
        j.resize.assert_not_called()

    def test_optical_on_hold_record_is_exact_bounded_witness_only(self):
        def observer(*a):
            out=a[3]
            out.update(opt((890,615)))
            return "palette_exact"
        data={}
        with patch.object(fit,"capture",side_effect=observer):
            _, s=fit.optical(None,None,0,data)
        self.assertEqual(s,"target_exact")
        self.assertEqual(set(data["opticalOnHold"]),
                         {"stage","outerPx","clientPx","viewportPx","wholeCornerTiles"})
        with patch.object(fit,"capture",return_value="palette_missing_tiles"):
            _, s=fit.optical(None,None,0,data)
        self.assertEqual(s,"missing_tiles")

    def test_holds_for_wrong_host_before_launch_and_never_publishes_partial_stats(self):
        x=host()
        x["hostImageOS"]="different"
        with patch.object(fit,"arm") as start,self.assertRaisesRegex(q.Hold,"native_layout_unverified"):
            fit.conduct_natural(q,None,{},x)
        start.assert_not_called()
        n=[0]
        def simulated(*args,measure):
            if n[0]==11:
                raise q.Hold("natural_output_changed")
            n[0]+=1
            return {"role":args[2],"cpuPct":0.0,"privateMiB":77} if measure else None
        x=host()
        with patch.object(fit,"arm",side_effect=simulated),self.assertRaisesRegex(q.Hold,"natural_output_changed"):
            fit.conduct_natural(q,None,dict.fromkeys(q.BROWSER),x)
        self.assertEqual(x["admitted"],list(q.BROWSER))
        self.assertNotIn("metrics",x)

    def test_every_visual_target_smoke_precedes_same_three_full_rotations(self):
        order=[]
        def simulated(*args,measure):
            order.append((args[2],measure))
            return {"role":args[2],"cpuPct":1,"privateMiB":80} if measure else None
        x=host()
        with patch.object(fit,"arm",side_effect=simulated):
            results=fit.conduct_natural(q,None,dict.fromkeys(q.BROWSER),x)
        self.assertEqual(order,[(r,False) for r in q.BROWSER]+[(r,True) for triple in q.TRIADS for r in triple])
        self.assertEqual(len(results),3)
        self.assertEqual(x["fingerprint"],fit.RGB_SHA)
        self.assertEqual(x["comparedPixels"],546774)
        self.assertNotIn("opticalOnHold",x)

    def test_true_beacon_fit_and_quiet_settle_precede_counter(self):
        seen=[]
        job=Mock()
        job.window.return_value=42
        a=dict(usage_100ns=100,right_ns=10)
        b=dict(usage_100ns=101,left_ns=20,active_processes=1)
        job.cpu_sample.side_effect=(a,b)
        job.memory_sample.return_value=dict(before_ns=12,after_ns=13,processes=2,private_working_set_bytes=2048)
        reached=[False]
        @contextmanager
        def page():
            yield {"url":"http://127.0.0.1:45100/comparison-diagnostic/"+"a"*32,
                   "delivery":SimpleNamespace(wait=lambda _:True,is_set=lambda:reached[0]),
                   "beacon":lambda:(seen.append("paint"),good_beacon())[1]}
        @contextmanager
        def scoped(native,spec,args,fixture,before,receipt):
            self.assertEqual(before,0)
            self.assertIn("/comparison-diagnostic/",args[-1])
            reached[0]=True
            yield job
        def wrapped_cpu():
            seen.append("cpu")
            return next(samples)
        samples=iter((a,b))
        job.cpu_sample.side_effect=wrapped_cpu
        times=SimpleNamespace(monotonic=lambda:0,sleep=lambda a:seen.append(f"quiet-{a}"))
        spec={"path":Path("app.exe"),"version":"1.0.0"}
        with (patch.object(fit,"diagnostic_server",page),patch.object(q,"owned_fixture_job",scoped),
             patch.object(q,"ensure_assets"),patch.object(fit,"time",times),
             patch.object(fit,"fit",side_effect=lambda *x:seen.append("fit")),
             patch.object(fit,"endpoint",side_effect=lambda *x:seen.append("endpoint"))):
            self.assertIsNone(fit.arm(q,None,"dexerion",spec,{},measure=False))
        job.activate.assert_called_once_with(42,width=960,height=680)
        self.assertEqual(seen,["paint","fit","quiet-2.25","endpoint","cpu","cpu","endpoint"])


class ReverseRepeat(unittest.TestCase):
    def test_exact_reverse_latin_orders_only_after_unchanged_smoke(self):
        self.assertEqual(fit.REVERSE_TRIADS,
          (("edge","chrome","dexerion"),("dexerion","edge","chrome"),("chrome","dexerion","edge")))
        self.assertEqual(fit.REVERSE_TRIADS,tuple(tuple(reversed(t)) for t in q.TRIADS))
        seen=[]
        def mock_arm(*args,measure):
            role=args[2]
            seen.append((role,measure))
            return {"role":role,"cpuPct":0,"privateMiB":75} if measure else None
        d=host()
        with patch.object(fit,"arm",side_effect=mock_arm):
            got=fit.conduct_natural(q,None,dict.fromkeys(q.BROWSER),d,reverse=True)
        self.assertEqual(seen,[(r,False) for r in q.BROWSER]+[(r,True) for t in fit.REVERSE_TRIADS for r in t])
        self.assertEqual(tuple(tuple(v["role"] for v in t) for t in got),fit.REVERSE_TRIADS)
        self.assertEqual(d["admitted"],list(q.BROWSER))
        self.assertNotIn("reverseOrder",d)
        self.assertNotIn("orders",d)

    def _entry(self,stage,repeat):
        argv=[stage,"--source",q.SOURCE,"--source-tree",q.SOURCE_TREE,"--receipt","ignored"]
        for role in q.BROWSER:
            argv.extend(("--"+role,role,"--"+role+"-version","1.0.0"))
        faux_os=SimpleNamespace(name="nt",environ={"GITHUB_ACTIONS":"true","GITHUB_REF":"refs/heads/E-dev",
                  "ImageOS":fit.HOST[0],"ImageVersion":fit.HOST[1]})
        orders=fit.REVERSE_TRIADS if repeat else q.TRIADS
        rows=[[{"role":r,"cpuPct":float(i),"privateMiB":100.0+float(i)} for i,r in enumerate(b)]
              for b in orders]
        return argv,faux_os,rows

    def test_receipt_extension_is_success_only_for_separate_repeat_cli(self):
        for stage,reverse in (("measure-natural",False),("measure-repeat",True)):
            argv,os_mock,rows=self._entry(stage,reverse)
            good={"sha256":"a"*64,"version":"1.0.0","appAsarSha256":"b"*64}
            with (patch.object(q,"os",os_mock),patch.object(q,"host_controls",return_value=host()["controls"]),
                  patch.object(q,"stable_binary",return_value=good),
                  patch.object(q,"private_receipt") as receipt,
                  patch.object(fit,"conduct_natural",return_value=rows) as measure):
                self.assertEqual(q.main(argv),0)
                self.assertEqual(measure.call_args.kwargs,{"reverse":reverse})
                result=receipt.call_args.args[1]
                self.assertEqual(result["status"],"MEASURED")
                self.assertEqual(result["target"],[890,615])
                self.assertEqual(result["metrics"]["rotations"],3)
                self.assertEqual(result["seconds"],q.SECONDS)
                self.assertIs(result["paintReadyTrue"],True)
                self.assertIsNone(result["gpu"])
                if reverse:
                    self.assertEqual(result["lane"],q.REPEAT_LANE)
                    self.assertIs(result["reverseOrder"],True)
                    self.assertEqual(result["orders"],[list(t) for t in fit.REVERSE_TRIADS])
                else:
                    self.assertEqual(result["lane"],q.NATURAL_LANE)
                    self.assertNotIn("reverseOrder",result)
                    self.assertNotIn("orders",result)

    def test_repeat_hold_does_not_publish_orders_or_partial_measurements(self):
        argv,os_mock,_=self._entry("measure-repeat",True)
        good={"sha256":"a"*64,"version":"1.0.0","appAsarSha256":"b"*64}
        with (patch.object(q,"os",os_mock),patch.object(q,"host_controls",return_value=host()["controls"]),
              patch.object(q,"stable_binary",return_value=good),patch.object(q,"private_receipt") as receipt,
              patch.object(fit,"conduct_natural",side_effect=q.Hold("natural_output_changed"))):
            self.assertEqual(q.main(argv),1)
            result=receipt.call_args.args[1]
        self.assertEqual(result["status"],"HOLD")
        self.assertEqual(result["lane"],q.REPEAT_LANE)
        self.assertNotIn("reverseOrder",result)
        self.assertNotIn("orders",result)
        self.assertNotIn("metrics",result)

if __name__=="__main__":
    unittest.main()
