"""Offline receipt/teardown tests for qualify_winjob_cpu; no native call."""
import json
from types import SimpleNamespace as NS
import unittest
from unittest.mock import patch
import qualify_winjob_cpu as q

def fixture_result():
    return [{"job_100ns":5_800_000,"independent_100ns":5_800_000,"residual_100ns":0,
             "allowed_100ns":200_000,"outside_100ns":ms*10_000} for ms in q.OUTSIDE_MS]

class Receipt(unittest.TestCase):
    def run_main(self, run, args=()):
        window=[]
        code=q.main(args,run=run,sink=lambda text: window.append(json.loads(text)))
        self.assertEqual(len(window),1)
        return code,window[0]
    def hold(self, run, args=()):
        code,out=self.run_main(run,args)
        self.assertEqual(code,1)
        self.assertEqual(out,{"status":"HOLD","workload":"inert-windows-job-fixture","qualified":False})
    def test_complete_matrix_is_synthetic_only(self):
        code,out=self.run_main(fixture_result)
        self.assertEqual(code,0)
        self.assertEqual(out["status"],"QUALIFIED_SYNTHETIC")
        self.assertIs(out["productBenchmark"],False)
        self.assertEqual(len(out["cases"]),6)
    def test_partial_matrix_cannot_qualify_even_if_all_completed_rows_passed(self):
        self.hold(lambda:fixture_result()[:-1])
    def test_late_exception_never_prints_partial_pass_or_exception_text(self):
        def late():
            result=fixture_result()[:-1]
            raise q.Hold("sensitive-fixture-path")
        self.hold(late)
    def test_alternation_missing_or_wrong_outside_floor_holds(self):
        def wrong():
            rows=fixture_result()
            rows[1]["outside_100ns"]=1_300_000
            return rows
        self.hold(wrong)
    def test_suspicious_values_and_extra_product_field_hold(self):
        for k,v in [("allowed_100ns",False),("job_100ns",1),("residual_100ns",200_001),
                    ("outside_100ns",float("inf")),("productBenchmark",True)]:
            def wrong():
                rows=fixture_result()
                rows[-1][k]=v
                return rows
            self.hold(wrong)
    def test_extra_arguments_cannot_select_a_fallback_path(self):
        self.hold(lambda:self.fail("unsupported arguments started fixture"),["--force"])
    def test_non_windows_path_holds_without_loading_verified_modules(self):
        with patch.object(q,"os",NS(name="posix")), patch.object(q,"checked_module") as build:
            self.hold(q.qualify_native)
            build.assert_not_called()
    def test_matrix_after_real_runner_stub_fails_midstream_has_no_receipt(self):
        seen=[]
        def fake_module(name,filename,identity,git=False): return filename
        def fake_fixture(native,oracle,ms):
            seen.append(ms)
            if len(seen)==4: raise q.Hold("fixture_exit_unconfirmed")
            return fixture_result()[len(seen)-1]
        with patch.object(q,"require_native_amd64"), patch.object(q,"checked_module",fake_module), \
             patch.object(q,"fixture",fake_fixture):
            self.hold(q.qualify_native)
        self.assertEqual(seen,list(q.OUTSIDE_MS[:4]))

class Teardown(unittest.TestCase):
    def job(self,close):
        return NS(job=771,job_pids=lambda:(),api=NS(CloseHandle=close))
    def test_changed_or_uncertain_drain_blocks_job_release(self):
        seen=[]
        job=self.job(lambda h:seen.append(h) or True)
        good=NS(total=2,active=0,user=1000,kernel=2)
        for tail in [NS(total=3,active=0,user=1000,kernel=2),NS(total=2,active=0,user=1001,kernel=2),
                     NS(total=2,active=1,user=1000,kernel=2)]:
            with patch.object(q,"accounting",side_effect=[good,tail]), patch.object(q.time,"sleep"):
                with self.assertRaises(q.Hold): q.drain(None,None,job,2)
        self.assertEqual(seen,[])
        self.assertEqual(job.job,771)
    def test_handle_failure_cannot_convert_to_success(self):
        job=self.job(lambda _:False)
        stable=NS(total=2,active=0,user=1000,kernel=2)
        with patch.object(q,"accounting",return_value=stable), patch.object(q.time,"sleep"):
            with self.assertRaisesRegex(q.Hold,"fixture_job_release_failed"): q.drain(None,None,job,2)
        self.assertEqual(job.job,771)
    def test_stable_drain_close_exact_owned_leaf_once(self):
        seen=[]
        job=self.job(lambda h:seen.append(h) or True)
        stable=NS(total=2,active=0,user=1000,kernel=2)
        with patch.object(q,"accounting",return_value=stable), patch.object(q.time,"sleep"):
            self.assertIs(q.drain(None,None,job,2),stable)
        self.assertEqual(seen,[771])
        self.assertIsNone(job.job)


class EntryEvidence(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.native=q.checked_module("_dex_winjob_native_for_entry_test","win32_native.py",
                                    q.NATIVE_BLOB,git=True)

    def replay(self, first):
        import os, sys
        from pathlib import Path
        exe=Path(sys.executable).resolve()
        api=NS()
        closes=[]
        def proc(*args):
            proc_info=args[-1]._obj
            proc_info.process=11
            proc_info.thread=22
            proc_info.pid=33
            return 1
        def member(_proc,_job,result):
            result._obj.value=1
            return 1
        def close(handle):
            closes.append(handle)
            if handle==22 and closes.count(22)==1:
                if isinstance(first,Exception): raise first
                return first
            return 1
        api.CreateJobObjectW=lambda *args:44
        api.SetInformationJobObject=lambda *args:1
        api.CreateProcessW=proc
        api.AssignProcessToJobObject=lambda *args:1
        api.IsProcessInJob=member
        api.ResumeThread=lambda *args:1
        api.WaitForSingleObject=lambda *args:0
        api.CloseHandle=close
        api.TerminateJobObject=lambda *args:1
        api.TerminateProcess=lambda *args:1
        with patch.object(self.native,'API',return_value=api), \
             patch.object(self.native,'_image',return_value=os.path.normcase(os.path.normpath(str(exe)))), \
             patch.object(self.native,'_proc_times',return_value=(77,0,0)):
            job=self.native.OwnedJob(exe,[],exe.parent,{"SYSTEMROOT":"fixture"})
            job.cpu_sample=lambda:{"active_processes":0}
            try:
                return q.enter_checked(job),None,api,closes,close
            except Exception as err:
                return job,err,api,closes,close

    def test_exact_entry_return_requires_observed_owned_thread_release(self):
        job,err,api,closes,original=self.replay(1)
        try:
            self.assertIsNone(err)
            self.assertEqual(closes,[22])
            self.assertIs(api.CloseHandle,original)
            self.assertIsNone(job.process.thread)
        finally: q.cleanup_job(job)

    def test_exact_inherited_cleanup_retry_never_converts_failed_first_close(self):
        for first in (0,OSError("private path")):
            job,err,api,closes,original=self.replay(first)
            self.assertIsNotNone(err)
            self.assertEqual(closes.count(22),2)
            self.assertIs(api.CloseHandle,original)
            self.assertIsNone(job.job)
            out=[]
            code=q.main([],run=lambda:(_ for _ in ()).throw(err),sink=out.append)
            self.assertEqual(code,1)
            self.assertEqual(json.loads(out[0])["status"],"HOLD")
            self.assertNotIn("private path",out[0])

    def test_handle_field_being_cleared_without_observation_is_not_proof(self):
        api=NS(ResumeThread=lambda h:1,CloseHandle=lambda h:1)
        fake=NS(api=api,process=NS(thread=5))
        def pretend():
            fake.process.thread=None
            return fake
        fake.__enter__=pretend
        with patch.object(q,"cleanup_job") as cleanup:
            with self.assertRaisesRegex(q.Hold,"fixture_primary_thread_release_unverified"):
                q.enter_checked(fake)
            cleanup.assert_called_once_with(fake)

class LiveEvidence(unittest.TestCase):
    def test_live_exit_bits_ignored_after_two_real_liveness_evidences(self):
        api=NS(WaitForSingleObject=lambda h,n:258)
        with patch.object(q,"read_cpu",return_value=(19,999999,31,37)):
            self.assertEqual(q.read_live_cpu(None,api,123),(19,31,37))

    def test_signaled_and_failed_waits_cannot_look_live(self):
        for code in (0,0xffffffff):
            api=NS(WaitForSingleObject=lambda h,n:code)
            with patch.object(q,"read_cpu") as read:
                with self.assertRaisesRegex(q.Hold,"fixture_liveness_unverified"):
                    q.read_live_cpu(None,api,123)
                read.assert_not_called()

    def test_exit_during_time_read_cannot_look_live(self):
        states=iter((258,0))
        api=NS(WaitForSingleObject=lambda h,n:next(states))
        with patch.object(q,"read_cpu",return_value=(19,0,31,37)):
            with self.assertRaisesRegex(q.Hold,"fixture_liveness_unverified"):
                q.read_live_cpu(None,api,123)

    def test_amd64_kernel_and_process_machine_required_not_pointer_size_alone(self):
        for process,native,ok in [(0,0x8664,True),(0,0xaa64,False),
                                  (0x8664,0xaa64,False),(0x014c,0x8664,False)]:
            def arch(_handle,p,n):
                p._obj.value=process
                n._obj.value=native
                return 1
            k=NS(GetCurrentProcess=lambda:123,IsWow64Process2=arch)
            with patch.object(q,"os",NS(name="nt")), patch.object(q.C,"WinDLL",lambda *a,**kw:k,create=True):
                if ok: q.require_native_amd64()
                else:
                    with self.assertRaisesRegex(q.Hold,"windows_native_amd64_unverified"):
                        q.require_native_amd64()

if __name__=="__main__":
    unittest.main(verbosity=2)
