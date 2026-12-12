from types import SimpleNamespace
import unittest
import taskmgr_gpu_snapshot as m

P=71
LUID=(0,0x5a)
ID="pid_71_luid_0x00000000_0x0000005a_phys_0"
def document():
    return {"engine":[{"name":ID+"_eng_0_engtype_3D","percent":17},
                      {"name":ID+"_eng_1_engtype_VideoDecode","percent":31}],
            "memory":[{"name":ID,"dedicated":0,"shared":1048576}]}


class Projection(unittest.TestCase):
    def test_scope_and_not_aggregate(self):
        out=m.project_snapshot(document(),(P,83),LUID)
        self.assertIsNone(out["gpuTotal"])
        self.assertIsNone(out["score"])
        self.assertFalse(out["benchmarkIntervalAligned"])
        self.assertEqual(out["ownedProcesses"][0]["engines"][1]["busyPercent"],31)
        self.assertEqual(out["ownedProcesses"][0]["gpuMemory"]["dedicatedBytes"],0)
        self.assertIsNone(out["ownedProcesses"][1]["gpuMemory"])
        self.assertNotIn(ID,str(out))

    def test_no_counter_is_not_measured(self):
        self.assertEqual(m.project_snapshot({"engine":[],"memory":[]},(P,),LUID),m.NOT_MEASURED)

    def test_wrong_engine_out_of_scope_or_duplicate(self):
        for mutate in [
            lambda x:x["engine"][0].update(name=ID.replace("71","72")+"_eng_1_engtype_3D"),
            lambda x:x["engine"][0].update(percent=True),
            lambda x:x["engine"][0].update(percent=101),
            lambda x:x["memory"].append(x["memory"][0]),
            lambda x:x["memory"][0].update(name=ID.replace("5a","5b")),
            lambda x:x["engine"][0].update(path="untrusted"),
            lambda x:x["engine"].extend(x["engine"]),
        ]:
            d=document();mutate(d)
            with self.assertRaises(ValueError):
                m.project_snapshot(d,(P,),LUID)

    def test_checker_rejects_missing_and_unstable_qualification(self):
        class Job:
            pid=71
            birth=9
            api=SimpleNamespace(OpenProcess=lambda *a:71,CloseHandle=lambda *a:None,
                                WaitForSingleObject=lambda *a:258)
            def _in_job(self,h): return True
            def assert_foreground(self,h): assert h==5
            def job_pids(self): return (71,)
        native=SimpleNamespace(OwnedJob=Job,_proc_times=lambda *a:(9,0,2))
        ticket={"luid":[0,90],"wddm":3000,"driver":41}
        got=m.optional_wddm_snapshot(Job(),5,native,device=lambda:ticket,query=lambda _:document())
        self.assertEqual(got["state"],"observed_wddm_post_window_diagnostic")
        epochs=iter([ticket,{**ticket,"driver":42}])
        held=m.optional_wddm_snapshot(Job(),5,native,device=lambda:next(epochs),query=lambda _:document())
        self.assertEqual(held,m.NOT_MEASURED)
        def refuse(): raise OSError("sensitive details")
        self.assertEqual(m.optional_wddm_snapshot(Job(),5,native,device=refuse),m.NOT_MEASURED)
