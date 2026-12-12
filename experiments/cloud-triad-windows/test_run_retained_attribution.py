import ctypes as c
import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import Mock, patch

import run_retained_attribution as d
import win32_native as n
from test_cpu_phase_observer import make_trace


class Seam(unittest.TestCase):
    def native_job(self):
        j=object.__new__(n.OwnedJob)
        j.api=Mock()
        j.api.WaitForSingleObject.return_value=258
        j.job=99
        j.pid=14
        j.birth=1010
        j.exe=Path("/pinned/browser.exe")
        j.job_pids=Mock(return_value=(14,15))
        j._root_live=Mock()
        j._in_job=Mock(return_value=True)
        j.api.OpenProcess.side_effect=(10,20)
        def read(h,out,cb):
            self.assertEqual(cb,c.sizeof(n.RamEx2))
            x=c.cast(out,c.POINTER(n.RamEx2))[0]
            x.ws,x.private_ws,x.private_commit=1024,h,65536
            return True
        j.api.K32GetProcessMemoryInfo.side_effect=read
        return j

    def test_native_observer_carries_the_same_bytes_without_resampling(self):
        j=self.native_job()
        o=Mock()
        with patch.object(n,"_proc_times",side_effect=lambda _a,h:(1000+h,0,0)), \
             patch.object(n,"_image",side_effect=lambda _,h:str(j.exe) if h==10 else "/not/pinned"):
            result=j.memory_sample(private_image_sink=o)
        self.assertEqual(j.api.K32GetProcessMemoryInfo.call_count,2)
        self.assertEqual(j.api.CloseHandle.call_count,2)
        pid,birth,initial,last,rows,end,ret=o.call_args.args
        self.assertEqual((pid,birth,initial,last),(14,1010,(14,15),(14,15)))
        self.assertEqual(rows,((14,1010,1010,10,1024,True),(15,1020,1020,20,1024,False)))
        self.assertIs(ret,result)
        self.assertEqual(result["private_working_set_bytes"],30)
        self.assertGreaterEqual(end,result["after_ns"])

    def test_scope_churn_after_accumulating_values_never_calls_observer(self):
        j=self.native_job()
        j.job_pids.side_effect=((14,15),(14,15),(14,16))
        with patch.object(n,"_proc_times",side_effect=lambda _a,h:(1000+h,0,0)), \
             patch.object(n,"_image",return_value=str(j.exe)), self.assertRaisesRegex(n.Hold,"attribution_inventory_changed"):
            out=Mock()
            j.memory_sample(private_image_sink=out)
        out.assert_not_called()
        self.assertEqual(j.api.CloseHandle.call_count,2)

    def test_existing_score_does_not_query_images_and_stays_identical(self):
        j=self.native_job()
        with patch.object(n,"_proc_times",side_effect=lambda _a,h:(1000+h,0,0)), patch.object(n,"_image") as image:
            result=j.memory_sample()
        image.assert_not_called()
        self.assertEqual(set(result),{"before_ns","after_ns","private_working_set_bytes","processes"})
        self.assertEqual(result["private_working_set_bytes"],30)

    def test_fresh_cohort_gates_entire_diagnostic_and_keeps_unknown(self):
        def qualify(_,role,spec,*,diagnostic):
            i=len(calls)
            calls.append(role)
            diagnostic.trace=make_trace(i,(100000,600000,1200000,600000))
            end=diagnostic.trace.end.right_ns
            diagnostic.mem=(14,1010,(14,15),(14,15),((14,1010,1010,10,500,True),(15,1020,1020,20,550,False)),
                            end+4000,{"before_ns":end,"after_ns":end+3000,"private_working_set_bytes":30,"processes":2})
            return True
        spec={r:None for r in d.ARM_ORDER}
        calls=[]
        ids=iter(f"{i:032x}" for i in range(1,50))
        with patch.object(d.q,"qualify_arm",side_effect=qualify),patch.object(d.q.v6,"ensure_assets"):
            report=d.calibrate(None,spec,make_token=lambda _:next(ids))
        self.assertEqual(tuple(calls),d.ARM_ORDER)
        self.assertIsNone(report["comparativeScore"])
        self.assertEqual(report["residentImageFamilies"]["edge"][0]["imageFamilies"]["unverifiedImages"],[1,20])
        with TemporaryDirectory() as folder:
            p=Path(folder)/"safe.json"
            p.write_text(json.dumps(report),encoding="utf-8")
            checked,rc=d.project_file(p,0)
            self.assertEqual((checked,rc),(report,0))
            report["residentImageFamilies"]["edge"][0]["processPaths"]=["no"]
            p.write_text(json.dumps(report),encoding="utf-8")
            checked,rc=d.project_file(p,0)
            self.assertEqual((checked["status"],rc),("projection_hold",1))
        obs=d.Diagnostic("edge")
        with self.assertRaises(d.q.v6.Hold):
            obs.complete(False)


if __name__=="__main__":
    unittest.main()
