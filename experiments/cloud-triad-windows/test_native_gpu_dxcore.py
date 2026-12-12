"""No native Windows calls: compare ABI and simulate exact runner custody."""
import ctypes as C
import unittest
import gpu_dxcore_admission as guard
import native_gpu_dxcore as ng

T="a"*32
H=guard.Host(T,(5,25),(5,25),2000,True,True,True,True,True,True,1_000_000,
             (0,10_000,0),0,((0,"3D"),(2,"Copy")))
class API:
    def __init__(self): self.opened=[]; self.closed=[]; self.dead=set()
    def OpenProcess(self,rights,inherit,p):
        assert (rights,inherit)==(0x101000,False)
        self.opened.append(p)
        return 1000+p
    def WaitForSingleObject(self,h,n):
        assert n==0
        return 0 if h in self.dead else 258
    def CloseHandle(self,h): self.closed.append(h)
class Job:
    job=1;pid=17;birth=2
    def __init__(self):
        self.api=API(); self.now=10_000_000; self.pids=(17,18); self.total=2; self.bad={}
    def assert_foreground(self,hwnd): assert hwnd==12
    def job_pids(self): return self.pids
    def _in_job(self,h): return h-1000 in self.pids
    def cpu_sample(self):
        return {"left_ns":self.now,"right_ns":self.now,"active_processes":len(self.pids),
                "total_processes":self.total}
class Native:
    OwnedJob=Job
    @staticmethod
    def _proc_times(api,h): return ({1017:2,1018:3}[h],int(h in api.dead),0)
class Reader:
    def __init__(self,luid): self.closed=0; self.n=0; self.pairs=[]
    def epoch(self,expected): return (2000,75)
    def engine_map(self): return H.engines
    def runtime(self,p,i):
        self.pairs.append((p,i))
        self.n+=1
        return 0 if self.n<=4 else 3_000_000
    def close(self): self.closed+=1

class Test(unittest.TestCase):
    def setUp(self):
        self.j=Job()
        self.g=ng.Gpu(Native,H,75,clock=lambda:self.j.now,reader=Reader)
        self.original_luid=ng.local_luid
        ng.local_luid=lambda:H.luid
    def tearDown(self):
        self.g.close()
        ng.local_luid=self.original_luid
    def test_abi(self):
        ng.check_abi()
    def test_pid_input_and_output_marker(self):
        r=object.__new__(ng.DXCore)
        def query(state,inp,out):
            self.assertEqual((state,inp.index.physical,inp.index.engine,inp.pid),(5,0,2,17))
            self.assertEqual((C.sizeof(inp),C.sizeof(out)),(12,16))
            out.running_us,out.process_succeeded=511,1
        r.state=query
        self.assertEqual(r.runtime(17,2),511)
        r.state=lambda state,inp,out: None
        with self.assertRaisesRegex(guard.Hold,"PROCESS_QUERY_UNAVAILABLE"): r.runtime(17,2)
    def test_genuine_invocation_shape_without_windows(self):
        self.g.start(self.j,12)
        reader=self.g.gpu
        a=self.j.cpu_sample()
        self.j.now+=60_000_000_000
        b=self.j.cpu_sample()
        o=self.g.stop(self.j,12,a,b,None)
        self.assertEqual(reader.pairs,[(17,0),(17,2),(18,0),(18,2)]*2)
        self.assertEqual(o["engines"][0]["engineMilliPercentBounds"],[5000,10000])
        self.assertIsNone(o["gpuTotal"])
        self.assertNotIn("pid",str(o))
        self.g.close()
        self.assertEqual(self.j.api.closed,[1017,1018])
        self.assertEqual(reader.closed,1)
    def test_foreign_job(self):
        class Wrong(Job): pass
        with self.assertRaisesRegex(guard.Hold,"OWNED_JOB_REQUIRED"): self.g.start(Wrong(),12)
        self.assertEqual(self.j.api.opened,[])
    def test_hold_on_exit_and_release_handles(self):
        self.j.api.dead.add(1018)
        with self.assertRaisesRegex(guard.Hold,"GENERATION_UNVERIFIED"): self.g.start(self.j,12)
        self.assertEqual(self.j.api.closed,[1017,1018])
    def test_job_churn_even_with_same_pids(self):
        self.g.start(self.j,12)
        a=self.j.cpu_sample()
        self.j.now+=60_000_000_000
        self.j.total+=1
        b=self.j.cpu_sample()
        with self.assertRaisesRegex(guard.Hold,"GENERATION_CHURN"):
            self.g.stop(self.j,12,a,b,None)
    def test_tampered_adapter_epoch(self):
        class Changed(Reader):
            def epoch(self,_): return 2000,76
        self.g.reader=Changed
        with self.assertRaisesRegex(guard.Hold,"EPOCH_CHANGED"): self.g.start(self.j,12)
        self.assertEqual(self.j.api.opened,[])
    def test_late_finish_is_rejected(self):
        self.g.start(self.j,12)
        a=self.j.cpu_sample()
        self.j.now+=60_000_000_000
        b=self.j.cpu_sample()
        self.j.now+=51_000_000
        with self.assertRaisesRegex(guard.Hold,"MEMBERSHIP_OR_ALIGNMENT"):
            self.g.stop(self.j,12,a,b,None)
if __name__=="__main__": unittest.main()
