"""Win32 ABI and owned-collector fixtures. Does not open a desktop or process."""
import ctypes as C
import unittest
from unittest.mock import Mock, patch

import win32_native as n


class Format(unittest.TestCase):
    def test_windows_x64_abi_structural_sizes(self):
        for typ,expected in [(n.Startup,104),(n.ProcInfo,24),(n.BasicLimit,64),(n.Limits,144),
                              (n.Accounting,48),(n.RamEx2,96),(n.BitmapInfo,44),
                              (n.Packet,40),(n.RECT,16),(n.POINT,8),(n.FT,8)]:
            self.assertEqual(C.sizeof(typ),expected,typ.__name__)

    def test_opaque_dib_bgr_order_top_down_and_opaque_padding(self):
        self.assertEqual(n.rgb_bgra(bytes((3,2,1,14,6,5,4,251)),1,2),bytes(range(1,7)))
        with self.assertRaises(n.Hold):
            n.rgb_bgra(b"\0"*6,2,1)

    def test_require_exact_onscreen_geometry_and_no_scoring_substitution(self):
        self.assertEqual(n.norm_rect((-30,25,960,730),(-30,0,1024,768)),(-30,25,960,730))
        for r in [(-31,25,960,730),(-30,40,960,730),(-30,25,1100,730),(-30,25,0,0)]:
            with self.assertRaises(n.Hold):
                n.norm_rect(r,(-30,0,1024,768))

    def test_scrub_launch_env(self):
        result=n.child_environment({"SystemRoot":"C:\\Windows","Tmp":"C:\\Private Temp","my_secret":"omit",
                                    "GITHUB_TOKEN":"omit","ELECTRON_DISABLE_SANDBOX":"1","Path":"C:\\Windows"})
        self.assertEqual(result,"PATH=C:\\Windows\0SYSTEMROOT=C:\\Windows\0TMP=C:\\Private Temp\0\0")
        with self.assertRaises(n.Hold):
            n.child_environment({"SYSTEMROOT":"C:\\bad\0more"})


class Collectors(unittest.TestCase):
    def job(self):
        j=object.__new__(n.OwnedJob)
        j.api=Mock()
        j.api.WaitForSingleObject.return_value=258
        j.job=99
        j.pid=14
        return j

    def test_lifetime_cpu_uses_job_total_not_process_endpoint_count(self):
        j=self.job()
        rows=iter([(20,30,3,2),(120,130,4,1)])
        def account(job,index,target,cb,_):
            self.assertEqual((job,index,cb),(99,1,C.sizeof(n.Accounting)))
            out=C.cast(target,C.POINTER(n.Accounting))[0]
            out.user,out.kernel,out.total,out.active=next(rows)
            return True
        j.api.QueryInformationJobObject.side_effect=account
        low,high=j.cpu_sample(),j.cpu_sample()
        self.assertEqual(high["usage_100ns"]-low["usage_100ns"],200)
        self.assertEqual(high["active_processes"],1)
        self.assertLessEqual(high["left_ns"],high["right_ns"])

    def test_exact_private_resident_ex2_does_not_substitute_commit(self):
        j=self.job()
        j._root_live=Mock()
        j._in_job=Mock(return_value=True)
        j.job_pids=Mock(return_value=(14,15))
        j.api.OpenProcess.side_effect=(20,30)
        def mem(h,out,cb):
            self.assertEqual(cb,C.sizeof(n.RamEx2))
            row=C.cast(out,C.POINTER(n.RamEx2))[0]
            row.ws,row.private_ws,row.private_commit=1024,h,50000
            return True
        j.api.K32GetProcessMemoryInfo.side_effect=mem
        with patch.object(n,"_proc_times",side_effect=lambda _a,h:(h+888,777,0)):
            m=j.memory_sample()
        self.assertEqual((m["private_working_set_bytes"],m["processes"]),(50,2))
        self.assertEqual(j.api.CloseHandle.call_count,2)

    def test_rejects_ram_lost_generation_inventory_and_permission(self):
        for failure in ("generation","membership_change","read_denied","exited_before","exited_after"):
            j=self.job()
            j._root_live=Mock()
            j._in_job=Mock(return_value=True)
            j.job_pids=Mock(side_effect=((14,),(14,15) if failure=="membership_change" else (14,)))
            j.api.OpenProcess.return_value=20
            if failure in ("exited_before","exited_after"):
                j.api.WaitForSingleObject.side_effect=(0,) if failure=="exited_before" else (258,0)
            def mem(_,out,sz):
                row=C.cast(out,C.POINTER(n.RamEx2))[0]
                row.ws,row.private_ws=1024,41
                return failure!="read_denied"
            j.api.K32GetProcessMemoryInfo.side_effect=mem
            with patch.object(n,"_proc_times",side_effect=((1,0,0),(2 if failure=="generation" else 1,0,0))):
                with self.assertRaises(n.Hold):
                    j.memory_sample()
            j.api.CloseHandle.assert_called_once_with(20)

    def test_safe_input_scoped_loopback_checks_owner_at_each_stage(self):
        j=self.job()
        j.assert_foreground=Mock()
        target="http://127.0.0.1:8020/static.html"
        with patch.object(n,"_keys") as keys,patch.object(n.time,"sleep"):
            j.navigate(21,target)
            self.assertEqual(j.assert_foreground.call_count,3)
            self.assertEqual(keys.call_args_list[0].args[1][0],(0x11,0,0))
            self.assertEqual("".join(chr(k[1]) for k in keys.call_args_list[1].args[1][::2]),target)
            self.assertEqual(keys.call_args_list[2].args[1][0],(0x0d,0,0))
        for wrong in ("https://other.test/foo","http://127.0.0.1:40000/static.html?x=1",
                      "http://127.0.0.1:99999/static.html"):
            with self.subTest(wrong=wrong),patch.object(n,"_keys") as out,self.assertRaises(n.Hold):
                j.navigate(21,wrong)
            out.assert_not_called()

    def test_existing_small_foreground_window_can_calibrate_to_exact_target(self):
        from contextlib import nullcontext
        j=self.job()
        j._root_live=Mock()
        j._owner=Mock(return_value=True)
        j.assert_foreground=Mock()
        def enum(callback, _):
            return bool(callback(77,None))
        def rectangle(_,ptr):
            r=C.cast(ptr,C.POINTER(n.RECT))[0]
            r.left,r.top,r.right,r.bottom=0,0,800,600
            return True
        j.api.EnumWindows.side_effect=enum
        j.api.GetWindowRect.side_effect=rectangle
        self.assertEqual(j.window(.05),77)
        with patch.object(n,"desktop",return_value=nullcontext(((0,0,1024,768),(0,0,1024,736)))), \
             patch.object(n.time,"sleep"):
            j.resize(77,950,657)
            self.assertEqual(j.api.SetWindowPos.call_args.args[2:6],(0,0,950,657))
            with self.assertRaises(n.Hold):
                j.resize(77,950,599)

    def test_assignment_precedes_resume_and_failure_never_resumes(self):
        j=self.job()
        j.exe=n.Path("/suite/Dexerion.exe")
        j.cwd=n.Path("/suite")
        j.process=n.ProcInfo()
        j.env={"SYSTEMROOT":"C:\\Windows"}
        j.args=("--user-data-dir=/disposable",)
        order=[]
        a=j.api
        a.CreateJobObjectW.return_value=99
        a.SetInformationJobObject.return_value=True
        def create(exe,cmd,pa,ta,inherit,flags,env,cwd,si,target):
            self.assertEqual(flags,0x404)
            self.assertFalse(inherit)
            p=C.cast(target,C.POINTER(n.ProcInfo))[0]
            p.process,p.thread,p.pid=56,77,42
            order.append("create-suspended")
            return True
        a.CreateProcessW.side_effect=create
        def assign(job,p):
            order.append("assign")
            return len(order)==2
        a.AssignProcessToJobObject.side_effect=assign
        a.ResumeThread.side_effect=lambda h:order.append("resume") or 1
        j._in_job=Mock(return_value=True)
        # QueryFullProcessImageNameW is normalised by the actual collector.
        # Model that contract on both POSIX and Windows, not a POSIX literal.
        normalized=n.os.path.normcase(n.os.path.normpath(str(j.exe)))
        with patch.object(n,"_image",return_value=normalized) as image,patch.object(n,"_proc_times",return_value=(99,0,0)):
            self.assertIs(j.__enter__(),j)
            self.assertEqual(order,["create-suspended","assign","resume"])
            a.AssignProcessToJobObject.side_effect=None
            a.AssignProcessToJobObject.return_value=False
            a.QueryInformationJobObject.return_value=True
            a.WaitForSingleObject.return_value=0
            a.ResumeThread.reset_mock()
            with self.assertRaisesRegex(n.Hold,"sandbox_compatible_owned_job_refused"):
                j.__enter__()
            a.ResumeThread.assert_not_called()
            a.TerminateProcess.assert_called_once_with(56,1)
            # An incorrect native image must still be stopped before resume,
            # even if the synthetic job assignment itself succeeded.
            a.AssignProcessToJobObject.return_value=True
            image.return_value=normalized+".different"
            with self.assertRaisesRegex(n.Hold,"launched_image_mismatch"):
                j.__enter__()
            a.ResumeThread.assert_not_called()


if __name__=="__main__":
    unittest.main()
