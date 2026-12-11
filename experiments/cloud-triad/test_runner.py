import copy, json, tempfile, unittest
from contextlib import ExitStack, contextmanager, nullcontext
from pathlib import Path
from unittest.mock import Mock, call, patch

import run_triad as driver
import runtime_adapter as runner

def cfg():
    binaries={
       "dexerion":{"path":"/opt/dex/dexerion","sha256":"1"*64,"version":"1.0.0","provenance":"verified project installer",
                   "app_asar":"/opt/dex/resources/app.asar","app_asar_sha256":"4"*64},
       "edge":{"path":"/opt/edge/msedge","sha256":"2"*64,"version":"9.0.0","provenance":"vendor distribution"},
       "chrome":{"path":"/opt/chrome/chrome","sha256":"3"*64,"version":"9.0.1","provenance":"vendor distribution"},
    }
    return {"lane":driver.LANE,"source":"6"*40,"display":":319","cgroup_parent":"/sys/fs/cgroup/dedicated-clean-lane","binaries":binaries}
class RunnerTests(unittest.TestCase):
    def test_detector(self):
        self.assertTrue(runner.display_ok({"eligibleDisplay":True,"rootWidthPx":1440,"rootHeightPx":1024}))
        self.assertFalse(runner.display_ok({"eligibleDisplay":True,"rootWidthPx":1024,"rootHeightPx":768}))
        self.assertFalse(runner.display_ok({"eligibleDisplay":False,"rootWidthPx":1440,"rootHeightPx":1024}))
        self.assertEqual(runner.FocusWatch.decode(b"_NET_ACTIVE_WINDOW(WINDOW): window id # 0x36003a\n"),0x36003a)
        self.assertEqual(runner.FocusWatch.decode(b"_NET_ACTIVE_WINDOW: not found."),0)
    def test_configs_reject_wrong_browser_and_scope(self):
        with tempfile.TemporaryDirectory() as t:
            p=Path(t)/"manifest.json"
            valid=cfg()
            p.write_text(json.dumps(valid))
            self.assertEqual(driver.config_file(p),valid)
            for who, key, value in [("binaries","path","/usr/bin/chromium"),("binaries","sha256","fake"),
                                     ("binaries","app_asar","/elsewhere/app.asar"),
                                     ("d","cgroup_parent","/sys/fs/cgroup"),("d","display","remote:0")]:
                specimen=copy.deepcopy(valid)
                if who=="binaries":
                    specimen["binaries"]["dexerion" if key=="app_asar" else "chrome"][key]=value
                else: specimen[key]=value
                p.write_text(json.dumps(specimen))
                with self.assertRaises(driver.Hold): driver.config_file(p)
    def test_hold_has_no_output_folder_and_no_browser(self):
        with tempfile.TemporaryDirectory() as t:
            p=Path(t)/"new"
            with patch("run_triad.diagnostics",return_value=["missing display"]), patch("run_triad.import_gate") as fake:
                with self.assertRaises(driver.Hold): driver.execute(cfg(),p)
                self.assertFalse(p.exists())
                fake.assert_not_called()
    def test_normal_arguments_never_disable_sandbox(self):
        with tempfile.TemporaryDirectory() as t:
            p=Path(t)
            for r,x in cfg()["binaries"].items():
                argv=driver.browser_args(r,x,p)
                self.assertIn("--user-data-dir="+str(p),argv)
                self.assertNotIn("--no-sandbox",argv)
                self.assertNotIn("--disable-gpu",argv)
            self.assertEqual(json.loads((p/"settings.json").read_text())["whatsNewSeenVersion"],"1.0.0")
    def test_unadmitted_scope_starts_nothing(self):
        with tempfile.TemporaryDirectory() as t:
            p=Path(t)/"fresh"
            with patch("runtime_adapter.cg.host_preflight",return_value={"status":"HOLD"}), patch("runtime_adapter.arm") as native:
                with self.assertRaises(driver.Hold): runner.perform(cfg(),p)
                self.assertFalse(p.exists())
                native.assert_not_called()
    def test_smoke_checks_browser_collectors_without_exposing_values(self):
        scope = Mock()
        scope.cpu_sample.side_effect = [
            runner.cg.CPU((1, 2), (3, 4), 50, 55, 1000),
            runner.cg.CPU((1, 2), (3, 4), 500, 550, 1000),
        ]
        scope.memory_sample.return_value = {
            "private_clean_plus_dirty_bytes": 3456789,
            "private_hugetlb_bytes_separate": 0,
        }
        self.assertEqual(runner.smoke_collector_eligibility(scope,"dexerion"),
                         {"cpuReadable": True, "privateResidentRamReadable": True})
        self.assertEqual(scope.mock_calls,[call.cpu_sample(),call.memory_sample(),call.cpu_sample()])

    def test_smoke_does_not_ignore_private_ram_permission_failure(self):
        scope = Mock()
        scope.memory_sample.side_effect = PermissionError("browser sandbox bars smaps_rollup")
        with self.assertRaisesRegex(driver.Hold,r"edge: smoke browser private-resident RAM"):
            runner.smoke_collector_eligibility(scope,"edge")
        self.assertEqual(scope.mock_calls,[call.cpu_sample(),call.memory_sample()])

    def test_smoke_rejects_cpu_identity_change(self):
        scope = Mock()
        scope.cpu_sample.side_effect = [
            runner.cg.CPU((1, 2), (3, 4), 50, 55, 1000),
            runner.cg.CPU((1, 2), (3, 5), 500, 550, 1100),
        ]
        scope.memory_sample.return_value = {
            "private_clean_plus_dirty_bytes": 3456789,
            "private_hugetlb_bytes_separate": 0,
        }
        with self.assertRaisesRegex(driver.Hold,r"chrome: smoke browser CPU collector unavailable"):
            runner.smoke_collector_eligibility(scope,"chrome")


    def test_real_address_shortcut_no_coordinate_or_wrong_owner_fallback(self):
        target="http://127.0.0.1:5678/static.html"
        for role in driver.ROLES:
            with patch("run_triad.active",return_value="123"),patch("run_triad.win_pid",return_value=42), \
                    patch("run_triad.owns",return_value=True) as ownership,patch("run_triad.xt") as xt, \
                    patch("run_triad.time.sleep") as sleep:
                driver.navigate(Mock(),"123",role,target)
                self.assertEqual(xt.call_args_list[:3],[
                    call("key","--clearmodifiers","ctrl+l"),
                    call("type","--clearmodifiers","--delay",2,target),
                    call("key","--clearmodifiers","Return"),
                ])
                self.assertEqual(ownership.call_count,3)
                if role=="dexerion":
                    sleep.assert_called_once_with(.2)
                else:
                    sleep.assert_not_called()
        for changes,writes in [([False],0),([True,False],1),([True,True,False],2)]:
            with patch("run_triad.active",return_value="123"),patch("run_triad.win_pid",return_value=42), \
                    patch("run_triad.owns",side_effect=changes),patch("run_triad.xt") as xt, \
                    patch("run_triad.time.sleep"),self.assertRaises(driver.Hold):
                try:
                    driver.navigate(Mock(),"123","dexerion",target)
                finally:
                    self.assertEqual(xt.call_count,writes)

    @contextmanager
    def calibrated(self, views, geometry, *, xt=None, proof=None):
        with ExitStack() as stack, tempfile.TemporaryDirectory() as t:
            stack.enter_context(patch("runtime_adapter.dimensions",side_effect=geometry))
            stack.enter_context(patch("runtime_adapter.capture",return_value=b"fixture-only"))
            stack.enter_context(patch("runtime_adapter.vis.discover_capture",side_effect=views))
            tested_proof=stack.enter_context(patch("runtime_adapter.vis.prove_capture",side_effect=proof,
                                                  return_value={"viewportRgbSha256":"a"*64}))
            tested_xt=stack.enter_context(patch("runtime_adapter.xt",side_effect=xt))
            stack.enter_context(patch("runtime_adapter.active",return_value="123"))
            stack.enter_context(patch("runtime_adapter.win_pid",return_value=42))
            stack.enter_context(patch("runtime_adapter.owns",return_value=True))
            stack.enter_context(patch("runtime_adapter.time.sleep"))
            yield Path(t)/"trial.ppm",tested_proof,tested_xt

    def test_calibration_only_converges_to_exact_visible_target(self):
        views=[{"widthPx":1000,"heightPx":700},{"widthPx":900,"heightPx":600}]
        geometry=[(1280,900),(1180,800),(1180,800)]
        with self.calibrated(views,geometry) as (p,proof,xt):
            trials=[]
            self.assertEqual(runner.calibrate(Mock(),"123",p,trials),{"viewportRgbSha256":"a"*64})
            proof.assert_called_once_with(p,900,600)
            xt.assert_called_once_with("windowsize","--sync","123",1180,800)
            self.assertEqual(trials,[
                {"beforeOuter":(1280,900),"clip":(1000,700),"requestedOuter":(1180,800),
                 "afterOuter":(1180,800),"tag":"resize_attempted"},
                {"beforeOuter":(1180,800),"clip":(900,600),"tag":"proved_target"},
            ])
        with self.calibrated([views[1]],[(1280,900)],proof=ValueError("private simulated mismatch")) as (p,proof,xt):
            with self.assertRaisesRegex(runner.CalibrationHold,"target_pixel_proof_failed") as caught:
                runner.calibrate(Mock(),"123",p,[])
            self.assertNotIn("private simulated mismatch",str(caught.exception))
            xt.assert_not_called()

    def test_calibration_resize_no_movement_cycle_or_timeout_never_admits(self):
        a=(1280,900); b=(1180,800); clip_a={"widthPx":1000,"heightPx":700}; clip_b={"widthPx":800,"heightPx":500}
        for tag,views,geometry,failure,writes in [
            ("resize_no_progress",[clip_a,clip_a],[a,a,a,a],None,2),
            ("resize_oscillation",[clip_a,clip_b,clip_a],[a,b,b,a,a],None,2),
            ("resize_rejected_or_timeout",[clip_a],[a],driver.Hold("private command output"),1),
        ]:
            with self.subTest(tag=tag), self.calibrated(views,geometry,xt=failure) as (p,proof,xt):
                trials=[]
                with self.assertRaisesRegex(runner.CalibrationHold,tag) as caught:
                    runner.calibrate(Mock(),"123",p,trials)
                self.assertNotIn("private command output",str(caught.exception))
                self.assertEqual(trials[-1]["tag"],tag)
                self.assertEqual(xt.call_count,writes)
                proof.assert_not_called()

    def test_navigation_and_capture_receipts_distinguish_delivery_without_loosening_proof(self):
        for tag, counts, case, navigation in [
            ("navigation_input_failed", [7,7], None,driver.Hold("private key event")),
            ("pixel_mismatch", [7,8], runner.vis.CaptureCalibrationError("pixel_mismatch",(1,1,1,1)),None),
            ("malformed_capture", [7,8], runner.vis.CaptureCalibrationError("malformed_capture"),None),
            ("missing_fiducials", [7,7], runner.vis.CaptureCalibrationError("missing_fiducials",(0,0,0,0)),None),
        ]:
            with self.subTest(tag=tag),self.calibrated([case]*8,[(1280,900)]*8) as (p,proof,xt),                         patch("runtime_adapter.navigate",side_effect=navigation) as nav:
                with self.assertRaisesRegex(runner.CalibrationHold,tag) as caught:
                    runner.navigate_for_calibration(Mock(),"123","dexerion","http://127.0.0.1:5678/static.html",
                                                    p,Mock(side_effect=counts))
                self.assertEqual(caught.exception.diagnostics["completedFixtureGets"],counts[1]-counts[0])
                self.assertEqual(len(caught.exception.diagnostics["trials"]),0 if navigation else 8)
                self.assertNotIn("private key event",str(caught.exception))
                self.assertNotIn("http://",json.dumps(caught.exception.diagnostics))
                nav.assert_called_once()
                proof.assert_not_called()
                xt.assert_not_called()

    def test_smoke_receipt_preserves_safe_failure_and_never_awards_metrics(self):
        reason=runner.CalibrationHold("missing_fiducials")
        reason.diagnostics={"role":"dexerion","tag":"missing_fiducials",
                            "completedFixtureGets":1,"fixtureGetsCapped":False,"trials":[]}
        with tempfile.TemporaryDirectory() as t:
            directory=Path(t)/"output"
            fixture={"url":"http://127.0.0.1:5678/static.html","bodySha256":"a"*64,"successfulGets":lambda:0}
            facts={"eligibleDisplay":True,"rootWidthPx":1440,"rootHeightPx":1024}
            with patch("runtime_adapter.cg.host_preflight",return_value={"status":"PROBE_OK"}), \
                    patch("runtime_adapter.vis.probe_display",return_value=facts), \
                    patch("runtime_adapter.live_lifetime_control",return_value={}), \
                    patch("runtime_adapter.vis.fixture_server",return_value=nullcontext(fixture)), \
                    patch("runtime_adapter.arm",side_effect=reason) as act:
                with self.assertRaisesRegex(driver.Hold,"missing_fiducials"):
                    runner.perform(cfg(),directory,smoke=True)
            result=json.loads((directory/"receipt.json").read_text())
            self.assertEqual(result["status"],"HOLD")
            self.assertIsNone(result["report"])
            self.assertEqual(result["calibrationFailure"],reason.diagnostics)
            self.assertEqual(result["arm_rows"],[])
            self.assertEqual(act.call_count,1)

if __name__=="__main__": unittest.main()
