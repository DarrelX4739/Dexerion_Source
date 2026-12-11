#!/usr/bin/env python3
"""Platform-neutral runner contract tests. No desktop, browser, device, or Windows metrics."""
from contextlib import contextmanager
from pathlib import Path
from tempfile import TemporaryDirectory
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

    def test_first_calibration_capture_follows_completed_get(self):
        job=Mock(assert_foreground=Mock())
        job.outer.return_value=(950,680)
        static=vis.scene_rgb(*q.TARGET)
        job.capture.return_value=ppm(*q.TARGET,static)
        calls=[]
        get=Mock(side_effect=(0,0,1,1))
        job.navigate.side_effect=lambda *_:calls.append("navigate")
        job.capture.side_effect=lambda *_:(calls.append("capture"),job.capture.return_value)[1]
        with patch.object(q.time,"sleep"):
            got=q.screenshot_gate(job,1,{"url":"local-synthetic","successfulGets":get})
        self.assertEqual(got,(*q.TARGET,q.RGB_SHA))
        self.assertEqual(get.call_count,4)
        self.assertEqual(calls,["navigate","capture"])

    def test_missing_get_never_captures(self):
        job=Mock(assert_foreground=Mock())
        with patch.object(q.time,"monotonic",side_effect=(0,9)), self.assertRaisesRegex(q.Hold,"synthetic_get_unverified"):
            q.screenshot_gate(job,2,{"url":"local-synthetic","successfulGets":lambda:0})
        job.capture.assert_not_called()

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
        def record(native,fixture,role,spec,work,measure):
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
        def record(native,fixture,role,spec,work,measure):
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
