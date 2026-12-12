from copy import deepcopy
import json
from pathlib import Path
from types import SimpleNamespace
import tempfile
import unittest

import standalone_resource_v2 as f
import resource_runner_core as core
import standalone_receipt_v2 as r
from test_standalone_resource_v2 import GOOD


def matched():
    return {"format":f.FORMAT,"state":"matched_raw_diagnostics",
            "workload":"ten_retained_local_documents","sequence":list(f.SEQUENCE),
            "cpuUnit":"milli-percentage-points of one logical core",
            "ramUnit":"native private resident bytes","sameBrowserPairs":3,"comparativeScore":None,
            "readings":{role:[deepcopy(GOOD),deepcopy(GOOD)] for role in f.ROLES}}


class Report(unittest.TestCase):
    def test_mirrored_pairs_and_unavailable_explanations(self):
        ok=matched()
        self.assertEqual(r.inspect_receipt(ok,0),(ok,0))

    def test_preflight_reports_no_runtime_value_even_for_real_candidate(self):
        expected={"OTHER_ADAPTER_UNQUALIFIED":"gpu_adapter_requires_hardware_validation",
                  "DESKTOP_VENDOR_CANDIDATE_UNQUALIFIED":"gpu_driver_control_not_qualified"}
        for status,reason in expected.items():
            row=r.GPU_PREFIX+json.dumps({"status":status,"scored":False,"gpu":None})
            fake=lambda *_a, **_k:SimpleNamespace(returncode=0,stdout=row)
            self.assertEqual(r.gpu_preflight(read=fake),reason)
            self.assertEqual(f.UnavailableGpu(reason).stop(None,None,None,None,None),core.no_metric(reason))
        fake=lambda *_a, **_k:SimpleNamespace(returncode=0,stdout=row.replace("null","0"))
        self.assertEqual(r.gpu_preflight(read=fake),"gpu_read_only_discovery_unavailable")

    def test_native_failure_never_emits_partial_runs_or_raw_paths(self):
        self.assertEqual(r.inspect_receipt(r.HOLD,1),(r.HOLD,1))
        x=matched()
        with self.assertRaises(core.Hold):
            r.inspect_receipt(x,1)
        x["readings"]["chrome"][0]["power"]["reason"]="private-sensor-path"
        with self.assertRaises(core.Hold):
            r.inspect_receipt(x,0)
        x=matched()
        x["readings"]["edge"].pop()
        with self.assertRaises(core.Hold):
            r.inspect_receipt(x,0)

    def test_disk_gate_drops_oversized_or_corrupt_reports(self):
        with tempfile.TemporaryDirectory() as d:
            p=Path(d)/"trace.json"
            for s in ("no", " "*(r.MAX_RECEIPT_BYTES+1),json.dumps({"path":"private"})):
                p.write_text(s)
                self.assertEqual(r.project(p,0),(r.HOLD,1))
            p.write_text(json.dumps(matched()))
            self.assertEqual(r.project(p,0),(matched(),0))


if __name__=="__main__":
    unittest.main()
