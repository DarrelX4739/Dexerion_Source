from copy import deepcopy
from types import SimpleNamespace
import unittest

import standalone_resource_v2 as f
import process_snapshot as breakdown
import resource_runner_core as core

GOOD={
    "ownedCpuMilliPercentagePointInterval":[320,321],
    "ownedPrivateResidentBytes":17000000,
    "ownedLiveProcessesAtRamSample":6,
    "gpu":core.no_metric("source_not_selected_or_unavailable"),
    "power":core.no_metric("no_present_emi_device"),
    "processBreakdown":breakdown.missing("disabled"),
}


class Qualified:
    def __init__(self, fail_role=None):
        self.roles=[]
        self.assets=[]
        self.fail_role=fail_role
        self.natural=SimpleNamespace(QUIET_SETTLE_SECONDS=2.25)
        self.v6=SimpleNamespace(ensure_assets=self.assets.append)

    def qualify_arm(self,native,role,spec,*,diagnostic):
        self.roles.append((role,spec))
        diagnostic.after_sweep(native,93)
        diagnostic.capture(native,93)
        return role!=self.fail_role


class Integrated(unittest.TestCase):
    def run_fake(self,q,collect=lambda *_a,**_k:deepcopy(GOOD)):
        def without_snapshot(*args, **kwargs):
            result=collect(*args, **kwargs)
            result.pop("processBreakdown",None)
            return result
        return f.run(q,object(),dict(zip(f.ROLES,range(3))), collect=without_snapshot,make_meter=object,
                     wait=lambda _:None,clock=lambda:0,process_snapshot=None)

    def test_complete_mirrored_roles_require_native_qualification_before_projection(self):
        q=Qualified()
        r=self.run_fake(q)
        self.assertEqual([x for x,_ in q.roles],list(f.SEQUENCE))
        self.assertEqual(q.assets,[0,1,2])
        self.assertEqual([len(r["readings"][role]) for role in f.ROLES],[2,2,2])
        self.assertIsNone(r["comparativeScore"])
        self.assertEqual(r["readings"]["edge"][0]["power"],core.no_metric("no_present_emi_device"))

    def test_no_partial_export_after_native_rejection(self):
        q=Qualified(fail_role="chrome")
        with self.assertRaisesRegex(core.Hold,"post_window_validation_missing"):
            self.run_fake(q)
        self.assertEqual(q.assets,[])

    def test_rejects_approximate_and_missing_device_data(self):
        sample=deepcopy(GOOD)
        for zero in (0.0,False,"0"):
            sample["gpu"]=dict(state="not_measured",reason="source_not_selected_or_unavailable",value=zero)
            with self.assertRaisesRegex(core.Hold,"unsafe_unavailable_metric"):
                f.checked_sample(sample)
        keep=dict(state="observed_device_channel_only",energyJ=20.0,meanPowerW=2.0,
            meterIntervalSeconds=10.0,cpuAligned=False,scope="one windows EMI device channel, not per-process or wall power")
        self.assertEqual(f.checked_power(keep),keep)
        for key,value in (("cpuAligned",True),("scope","total"),("meanPowerW",99.0)):
            with self.assertRaises(core.Hold):
                f.checked_power(dict(keep,**{key:value}))

    def test_foreign_optional_exception_never_prints_its_content(self):
        x=RuntimeError("C:/Users/private")
        self.assertEqual(core._hardware_hold("power",x,"hardware_start_rejected"),
                         core.no_metric("hardware_start_rejected"))

if __name__=="__main__":
    unittest.main()
