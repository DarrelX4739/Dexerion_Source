import copy, json, tempfile, unittest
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

if __name__=="__main__": unittest.main()
