#!/usr/bin/env python3
"""Platform-neutral runner contract tests. No desktop, browser, device, or Windows metrics."""
from contextlib import contextmanager
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import sys
import unittest
from unittest.mock import Mock, patch

import run_win_triad as q
import visual_preflight as vis


def ppm(w,h,body):
    return f"P6\n{w} {h}\n255\n".encode()+body


class WindowsTriad(unittest.TestCase):
    def test_exact_fixture_with_only_existing_corner_masks(self):
        w,h=q.TARGET
        rgb=bytearray(vis.scene_rgb(w,h))
        expect=(*q.TARGET,q.RGB_SHA)
        self.assertEqual(q.fixture_viewport(ppm(w,h,rgb),(0,0,w,h)),expect)
        rgb[0]^=255
        self.assertEqual(q.fixture_viewport(ppm(w,h,rgb),(0,0,w,h)),expect)
        rgb[3*(w*30+30)]^=1
        self.assertIsNone(q.fixture_viewport(ppm(w,h,rgb),(0,0,w,h)))
        self.assertEqual(w*h-4*vis.CORNERS_INSET**2,539424)

    def test_detect_inside_owned_crop_never_elsewhere(self):
        w,h=q.TARGET
        rw,rh=1000,680
        x,y=40,25
        background=bytearray(rw*rh*3)
        scene=vis.scene_rgb(w,h)
        for i in range(h):
            a=3*((i+y)*rw+x)
            background[a:a+3*w]=scene[i*3*w:(i+1)*3*w]
        im=ppm(rw,rh,background)
        self.assertEqual(q.fixture_viewport(im,(x,y,x+w,y+h)),(*q.TARGET,q.RGB_SHA))
        self.assertIsNone(q.fixture_viewport(im,(x+20,y,x+w,y+h)))
        with self.assertRaisesRegex(q.Hold,"window_outside_capture"):
            q.fixture_viewport(im,(0,0,rw+1,rh))

    def test_exact_dimensions_are_not_substitutable(self):
        w,h=899,600
        proof=q.fixture_viewport(ppm(w,h,vis.scene_rgb(w,h)),(0,0,w,h))
        self.assertNotEqual(proof[:2],q.TARGET)
        self.assertNotEqual(proof[2],q.RGB_SHA)

    def test_first_calibration_capture_follows_completed_cold_get(self):
        job=Mock(assert_foreground=Mock())
        job.outer.return_value=(950,680)
        static=vis.scene_rgb(*q.TARGET)
        job.capture.return_value=ppm(*q.TARGET,static)
        count=Mock(side_effect=(0,1,1,1))
        result={}
        with patch.object(q.time,"sleep"):
            got=q.screenshot_gate(job,1,{"successfulGets":count},0,result)
        self.assertEqual(got,(*q.TARGET,q.RGB_SHA))
        self.assertEqual(count.call_count,4)
        self.assertEqual(result["fixtureGetCount"],1)
        job.navigate.assert_not_called()
        job.capture.assert_called_once_with(1)

    def test_missing_or_duplicate_get_never_captures(self):
        for delta,reason in ((0,"synthetic_get_missing"),(2,"synthetic_get_multiple"),(12,"synthetic_get_multiple")):
            with self.subTest(delta=delta):
                job=Mock(assert_foreground=Mock())
                result={}
                with patch.object(q.time,"monotonic",side_effect=(0,9)), self.assertRaisesRegex(q.Hold,reason):
                    q.screenshot_gate(job,2,{"successfulGets":lambda:3+delta},3,result)
                self.assertEqual(result["fixtureGetCount"],min(2,delta))
                job.capture.assert_not_called()
                job.navigate.assert_not_called()

    def test_normal_cold_launch_has_one_exact_destination_in_all_roles(self):
        with TemporaryDirectory() as d:
            fixture="http://127.0.0.1:32100/static.html"
            for role in q.BROWSER:
                profile=Path(d)
                outcome=q.window_args(role,profile,"1.0.0",fixture)
                self.assertEqual(outcome[-1],fixture)
                self.assertEqual(outcome.count(fixture),1)
                self.assertNotIn("about:blank",outcome)
                self.assertFalse(any(x.startswith("--remote-debug") for x in outcome))
                with self.assertRaisesRegex(q.Hold,"invalid_fixture_url"):
                    q.window_args(role,profile,"1.0.0","http://127.0.0.1:65536/static.html")
                with self.assertRaisesRegex(q.Hold,"invalid_fixture_url"):
                    q.window_args(role,profile,"1.0.0","http://127.0.0.1:32100/anything")
                with self.assertRaisesRegex(q.Hold,"invalid_fixture_url"):
                    q.window_args(role,profile,"1.0.0","about:blank")

    def test_nonces_confined_to_explicit_unscored_mode(self):
        with TemporaryDirectory() as d:
            path=Path(d)
            score="http://127.0.0.1:43210/static.html"
            nonce="http://127.0.0.1:43210/comparison-diagnostic/"+"a"*32
            self.assertEqual(q.window_args("dexerion",path,"1.0.0",score)[-1],score)
            self.assertEqual(q.window_args("dexerion",path,"1.0.0",nonce,diagnose=True)[-1],nonce)
            for url, mode in ((score,True),(nonce,False),(nonce+"/receipt",True),(nonce.upper(),True),
                              (nonce+"?x",True),(nonce.replace("127.0.0.1","localhost"),True)):
                with self.subTest(url=url,mode=mode),self.assertRaisesRegex(q.Hold,"invalid_fixture_url"):
                    q.window_args("dexerion",path,"1.0.0",url,diagnose=mode)

    def test_ready_nonce_switch_never_aliases_other_paths(self):
        with TemporaryDirectory() as d:
            path=Path(d)
            plain="http://127.0.0.1:43210/static.html"
            diag="http://127.0.0.1:43210/comparison-diagnostic/"+"a"*32
            ready="http://127.0.0.1:43210/paint-ready-benchmark/"+"a"*32
            self.assertEqual(q.window_args("dexerion",path,"1.0.0",ready,paint_ready=True)[-1],ready)
            for url, kwargs in ((ready,{}),(ready,{"diagnose":True}),(plain,{"paint_ready":True}),
                               (diag,{"paint_ready":True}),
                               (ready,{"paint_ready":True,"diagnose":True})):
                with self.subTest(url=url,mode=kwargs),self.assertRaisesRegex(q.Hold,"invalid_fixture_url"):
                    q.window_args("dexerion",path,"1.0.0",url,**kwargs)

    def test_diagnostic_main_can_never_enter_timed_path(self):
        argv=["diagnose","--source",q.SOURCE,"--source-tree",q.SOURCE_TREE,"--receipt","not-written"]
        for role in q.BROWSER:
            argv.extend(("--"+role,role+".exe","--"+role+"-version","1.0.0"))
        modules={"win32_native":SimpleNamespace(Hold=RuntimeError),
                 "win_presentation":SimpleNamespace(observe=Mock(return_value=[{"role":r} for r in q.BROWSER]))}
        scoped_os=SimpleNamespace(name="nt",environ={"GITHUB_ACTIONS":"true","GITHUB_REF":"refs/heads/E-dev"})
        with (patch.dict(sys.modules,modules),
              patch.object(q,"os",scoped_os),
              patch.object(q,"host_controls",return_value={"workPx":[1024,720]}),
              patch.object(q,"stable_binary",return_value={"sha256":"a"*64,"version":"1.0.0"}),
              patch.object(q,"private_receipt") as receipt,
              patch.object(q,"conduct") as score):
            self.assertEqual(q.main(argv),0)
            score.assert_not_called()
            record=receipt.call_args.args[1]
            self.assertEqual(record["status"],"DIAGNOSTIC_ONLY")
            self.assertEqual(record["lane"],q.DIAGNOSTIC_LANE)
            self.assertNotIn("metrics",record)
            self.assertNotIn("seconds",record)
            self.assertNotIn("focusPollMs",record)

    def test_late_duplicate_during_job_drain_invalidates_arm(self):
        n=1
        @contextmanager
        def mock_job(*_):
            nonlocal n
            yield object()
            n+=1
        native=type("Native",(),{"OwnedJob":staticmethod(mock_job)})
        result={}
        with self.assertRaisesRegex(q.Hold,"synthetic_get_multiple"):
            with q.owned_fixture_job(native,{"path":Path("fixture.exe")},[],{"successfulGets":lambda:n},0,result):
                self.assertEqual(n,1)
        self.assertEqual(result["fixtureGetCount"],2)

    def test_lifetime_cpu_numeric_units_and_guard(self):
        a=dict(left_ns=0,right_ns=10,usage_100ns=10,total_processes=2,active_processes=1)
        b=dict(left_ns=8_000_000_010,right_ns=8_000_000_020,usage_100ns=40_000_010,
               total_processes=3,active_processes=1)
        self.assertAlmostEqual(q.cpu_delta(a,b),50,places=6)
        with self.assertRaisesRegex(q.Hold,"incomparable_cpu_bracket"):
            q.cpu_delta(a,{**b,"left_ns":7_999_900_000})
        with self.assertRaisesRegex(q.Hold,"incomparable_cpu_bracket"):
            q.cpu_delta(a,{**b,"total_processes":1})

    def test_missing_or_private_commit_not_substituted(self):
        mem=dict(private_working_set_bytes=2**20,processes=2,before_ns=10,after_ns=11)
        self.assertEqual(q.memory_bytes(mem),2**20)
        with self.assertRaisesRegex(q.Hold,"private_resident_unavailable"):
            q.memory_bytes({"private_commit_bytes":2**20,"processes":2,"before_ns":10,"after_ns":11})

    @staticmethod
    @contextmanager
    def fake_fixture():
        yield None

    def test_all_native_arms_pass_before_any_timed_comparison(self):
        data={"controls":{"workPx":[1024,768]}}
        runs=[]
        def record(native,fixture,role,spec,work,receipt,measure):
            runs.append((role,measure))
            return {"role":role,"cpuPct":2.0,"privateMiB":100.0} if measure else None
        with patch.object(vis,"fixture_server",self.fake_fixture),patch.object(q,"arm",side_effect=record):
            data["metrics"]=q.measured_pairs(q.conduct(None,dict.fromkeys(q.BROWSER),data))
        self.assertEqual(runs[:3],[(x,False) for x in q.BROWSER])
        self.assertEqual(runs[3:],[(x,True) for order in q.TRIADS for x in order])
        self.assertEqual(data["metrics"]["rotations"],3)
        self.assertEqual(data["metrics"]["dexMinusCompetitor"]["edge"]["cpuPct"],0)
        self.assertEqual(data["comparedPixels"],539424)

    def test_hold_if_any_qualification_missing_no_timed_arm(self):
        data={"controls":{"workPx":[1024,768]}}
        def record(native,fixture,role,spec,work,receipt,measure):
            self.assertFalse(measure)
            if role=="chrome":
                raise q.Hold("browser_output_unavailable")
        with patch.object(vis,"fixture_server",self.fake_fixture),patch.object(q,"arm",side_effect=record):
            with self.assertRaisesRegex(q.Hold,"browser_output_unavailable"):
                q.conduct(None,dict.fromkeys(q.BROWSER),data)
        self.assertEqual(data["admitted"],["dexerion","edge"])
        self.assertNotIn("metrics",data)

    def test_exact_windows_app_asset_pair_bound(self):
        with TemporaryDirectory() as d:
            exe=Path(d)/"dexerion.exe"
            exe.write_bytes(b"MZinert-placeholder")
            resources=exe.parent/"resources"
            resources.mkdir()
            archive=resources/"app.asar"
            archive.write_bytes(b"inert-fixture-archive")
            spec=q.stable_binary("dexerion",exe,"1.0.0")
            self.assertEqual(len(spec["appAsarSha256"]),64)
            q.ensure_assets(spec)
            archive.write_bytes(b"changed-inert-fixture-archive")
            with self.assertRaisesRegex(q.Hold,"stock_asar_changed"):
                q.ensure_assets(spec)
            with self.assertRaisesRegex(q.Hold,"bad_version"):
                q.stable_binary("dexerion",exe,"0.0.0")

    def test_no_partial_aggregates(self):
        with self.assertRaisesRegex(q.Hold,"incomplete_triads"):
            q.measured_pairs([[{"role":"dexerion","cpuPct":0,"privateMiB":99}]])

if __name__=="__main__":
    unittest.main()
