from copy import deepcopy
import io
import unittest
from contextlib import redirect_stdout
from unittest.mock import patch

import gpu_dxcore_admission as native
import qualify_gpu_host as qualify
import resource_runner_core as core
import run_standalone_lab as entry
import strict_resource_admission as s

GPU={"state":"observed_owned_per_engine_diagnostic","score":None,"gpuTotal":None,"engines":[
    {"engine":1,"class":"3D","coveredProcesses":5,"activeUsBounds":[12000,19000],
     "engineMilliPercentBounds":[15,31]}]}
ENERGY={"state":"observed_device_channel_only","energyJ":180.0,"meanPowerW":3.0,
        "meterIntervalSeconds":60.0,"cpuAligned":False,
        "scope":"one windows EMI device channel, not per-process or wall power"}


class Strict(unittest.TestCase):
    def test_no_arm_may_manufacture_a_value_for_missing_hardware(self):
        doc={"readings":{r:[{"gpu":deepcopy(GPU),"power":deepcopy(ENERGY)} for _ in range(2)]
                         for r in ("dexerion","edge","chrome")}}
        self.assertEqual(s.require_every_arm(doc),doc)
        for metric in ("gpu","power"):
            bad=deepcopy(doc)
            bad["readings"]["edge"][1][metric]={"state":"not_measured","value":None}
            with self.assertRaises(core.Hold): s.require_every_arm(bad)

    def test_no_shape_or_engine_switch_can_pass(self):
        for key,value in (("activeUsBounds",[0,0]),("coveredProcesses",False),("engineMilliPercentBounds",[0,100001])):
            bad=deepcopy(GPU); bad["engines"][0][key]=value
            with self.assertRaises(core.Hold): s.require_gpu(bad)

    def test_positive_engine_must_exceed_idle_and_warp(self):
        idle=(1_250_000_000,{0:1,1:0}); active=(1_250_000_000,{0:2800,1:90})
        after=(1_250_000_000,{0:4,1:0}); warp=(1_250_000_000,{0:0,1:0})
        self.assertEqual([r[0] for r in qualify.choose(idle,active,after,warp)],[0])
        self.assertEqual(list(qualify.choose(idle,active,after,(1_250_000_000,{0:1,1:0}))),[])

    def test_absent_hardware_is_explicit_and_stops_before_browser_launch(self):
        with patch.object(entry.qualify_gpu_host,"gpu_factory",side_effect=OSError("secret driver file")):
            capture=io.StringIO()
            with redirect_stdout(capture):
                self.assertEqual(entry.main(["--check-hardware"]),1)
            self.assertIn("timed_gpu_or_physical_energy_evidence_missing",capture.getvalue())
            self.assertNotIn("secret",capture.getvalue())

    def test_mocked_preflight_is_not_reported_as_a_benchmark(self):
        capture=io.StringIO()
        with patch.object(entry,"hardware_preflight",return_value=object()), redirect_stdout(capture):
            self.assertEqual(entry.main(["--check-hardware"]),0)
        self.assertIn('"fullBenchmarkPassed":false',capture.getvalue())
