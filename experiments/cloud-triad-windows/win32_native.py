"""Ordinary disposable Windows desktop, owned process-job, and RGB readback.
Python stdlib only. Importable on other hosts for synthetic fixture tests.
"""
from __future__ import annotations

import contextlib
import ctypes as C
from ctypes import wintypes as W
import os
from pathlib import Path
import re
import subprocess
import sys
import time

H, U, I, S = C.c_void_p, C.c_uint32, C.c_int32, C.c_size_t
DPI_CONTEXT = H(-4)  # PMv2; monitor geometry is physical for this observer only.
MAX_MEMBERS = 256


class Hold(RuntimeError):
    """Fixed diagnostic label; never raw OS or page messages."""


def need(value, stage):
    if not value:
        raise Hold(stage)
    return value


class Startup(C.Structure):
    _fields_ = [("cb",U),("reserved",W.LPWSTR),("desktop",W.LPWSTR),("title",W.LPWSTR)] + [
        (n,U) for n in ("x","y","xsize","ysize","chars_x","chars_y","fill","flags")] + [
        ("show",C.c_uint16),("reserved_size",C.c_uint16),("reserved_bytes",H),
        ("stdin",H),("stdout",H),("stderr",H)]


class ProcInfo(C.Structure):
    _fields_=[("process",H),("thread",H),("pid",U),("tid",U)]


class BasicLimit(C.Structure):
    _fields_=[("per_process",C.c_int64),("per_job",C.c_int64),("flags",U),
              ("min_ws",S),("max_ws",S),("active",U),("affinity",S),("priority",U),("scheduling",U)]


class Limits(C.Structure):
    _fields_=[("basic",BasicLimit),("io",C.c_uint64*6),("process_mem",S),("job_mem",S),
              ("process_peak",S),("job_peak",S)]


class Accounting(C.Structure):
    _fields_=[(n,C.c_int64) for n in ("user","kernel","period_user","period_kernel")]+[
        (n,U) for n in ("faults","total","active","terminated")]


class RamEx2(C.Structure):
    _fields_=[("cb",U),("faults",U)]+[(n,S) for n in (
        "peak_ws","ws","peak_paged","paged","peak_nonpaged","nonpaged",
        "pagefile","peak_pagefile","private_commit","private_ws","shared_commit")]


class BitmapInfo(C.Structure):
    _fields_=[("size",U),("width",I),("height",I),("planes",C.c_uint16),
              ("bits",C.c_uint16),("compression",U),("image_size",U),("xpels",I),
              ("ypels",I),("used",U),("important",U),("palette",U)]


class Mouse(C.Structure):
    _fields_=[("x",I),("y",I),("data",U),("flags",U),("time",U),("extra",S)]


class Key(C.Structure):
    _fields_=[("code",C.c_uint16),("scan",C.c_uint16),("flags",U),("time",U),("extra",S)]


class PacketBody(C.Union):
    _fields_=[("mouse",Mouse),("key",Key)]


class Packet(C.Structure):
    _fields_=[("type",U),("body",PacketBody)]


class Pids(C.Structure):
    _fields_=[("assigned",U),("count",U),("ids",S*MAX_MEMBERS)]


BOOL = I
LP = C.POINTER
class RECT(C.Structure):
    _fields_=[(f,I) for f in ("left","top","right","bottom")]


class POINT(C.Structure):
    _fields_=[("x",I),("y",I)]


class FT(C.Structure):
    _fields_=[("low",U),("high",U)]
_CALLBACK = getattr(C,"WINFUNCTYPE",C.CFUNCTYPE)(BOOL,H,H)


def _fn(lib,name,res,*args):
    func=getattr(lib,name)
    func.restype,func.argtypes=res,args
    return func


class API:
    def __init__(self):
        need(os.name=="nt" and C.sizeof(H)==8,"windows_x64_required")
        k=C.WinDLL("kernel32.dll",use_last_error=True)
        u=C.WinDLL("user32.dll",use_last_error=True)
        g=C.WinDLL("gdi32.dll",use_last_error=True)
        dw=C.WinDLL("dwmapi.dll",use_last_error=True)
        groups=(
        (k,{
          "GetCurrentThreadId":(U,),"GetCurrentProcessId":(U,),"ProcessIdToSessionId":(BOOL,U,LP(U)),
          "CreateJobObjectW":(H,H,W.LPCWSTR),"SetInformationJobObject":(BOOL,H,I,H,U),
          "QueryInformationJobObject":(BOOL,H,I,H,U,LP(U)),
          "CreateProcessW":(BOOL,W.LPCWSTR,W.LPWSTR,H,H,BOOL,U,H,W.LPCWSTR,LP(Startup),LP(ProcInfo)),
          "AssignProcessToJobObject":(BOOL,H,H),"IsProcessInJob":(BOOL,H,H,LP(BOOL)),
          "ResumeThread":(U,H),"WaitForSingleObject":(U,H,U),"CloseHandle":(BOOL,H),
          "TerminateProcess":(BOOL,H,U),"TerminateJobObject":(BOOL,H,U),
          "OpenProcess":(H,U,BOOL,U),
          "QueryFullProcessImageNameW":(BOOL,H,U,W.LPWSTR,LP(U)),
          "GetProcessTimes":(BOOL,H,LP(FT),LP(FT),LP(FT),LP(FT)),
          "K32GetProcessMemoryInfo":(BOOL,H,LP(RamEx2),U),
        }),
        (u,{
          "GetProcessWindowStation":(H,),"GetThreadDesktop":(H,U),
          "OpenInputDesktop":(H,U,BOOL,U),"CloseDesktop":(BOOL,H),
          "GetUserObjectInformationW":(BOOL,H,I,H,U,LP(U)),
          "SetThreadDpiAwarenessContext":(H,H),"GetSystemMetrics":(I,I),
          "SystemParametersInfoW":(BOOL,U,U,H,U),
          "EnumWindows":(BOOL,_CALLBACK,H),"GetWindowThreadProcessId":(U,H,LP(U)),
          "GetClassNameW":(I,H,W.LPWSTR,I),"IsWindowVisible":(BOOL,H),"IsIconic":(BOOL,H),
          "GetWindow":(H,H,U),"GetForegroundWindow":(H,),
          "ShowWindow":(BOOL,H,I),"SetForegroundWindow":(BOOL,H),
          "GetWindowRect":(BOOL,H,LP(RECT)),"GetClientRect":(BOOL,H,LP(RECT)),
          "ClientToScreen":(BOOL,H,LP(POINT)),"GetDpiForWindow":(U,H),
          "SetWindowPos":(BOOL,H,H,I,I,I,I,U),"SendInput":(U,U,LP(Packet),I),
          "PostMessageW":(BOOL,H,U,S,C.c_ssize_t),
          "CreateWindowExW":(H,U,W.LPCWSTR,W.LPCWSTR,U,I,I,I,I,H,H,H,H),
          "UpdateWindow":(BOOL,H),"DestroyWindow":(BOOL,H),"GetDC":(H,H),"ReleaseDC":(I,H,H),
          "FillRect":(I,H,LP(RECT),H),
        }),
        (g,{
          "CreateCompatibleDC":(H,H),"DeleteDC":(BOOL,H),"CreateSolidBrush":(H,U),
          "CreateDIBSection":(H,H,LP(BitmapInfo),U,LP(H),H,U),"DeleteObject":(BOOL,H),
          "SelectObject":(H,H,H),"BitBlt":(BOOL,H,I,I,I,I,H,I,I,U),"GdiFlush":(BOOL,),
        }),
        (dw,{"DwmFlush":(I,),"DwmGetWindowAttribute":(I,H,U,H,U)}),
        )
        for lib, funcs in groups:
            for name,sig in funcs.items():
                setattr(self,name,_fn(lib,name,*sig))


def _name(api,obj):
    size=U()
    label=C.create_unicode_buffer(64)
    need(obj and api.GetUserObjectInformationW(obj,2,label,C.sizeof(label),C.byref(size)),
         "desktop_name_unavailable")
    return label.value.lower()


def rect_fields(r):
    return r.left,r.top,r.right-r.left,r.bottom-r.top


@contextlib.contextmanager
def desktop(api):
    session=U()
    need(api.ProcessIdToSessionId(api.GetCurrentProcessId(),C.byref(session)) and session.value>0,
         "not_interactive_session")
    need(_name(api,api.GetProcessWindowStation())=="winsta0" and
         _name(api,api.GetThreadDesktop(api.GetCurrentThreadId()))=="default","not_default_desktop")
    inp=need(api.OpenInputDesktop(0,False,1),"input_desktop_unavailable")
    try:
        need(_name(api,inp)=="default","not_default_input_desktop")
    finally:
        api.CloseDesktop(inp)
    prev=need(api.SetThreadDpiAwarenessContext(DPI_CONTEXT),"physical_dpi_unavailable")
    try:
        screen=tuple(api.GetSystemMetrics(i) for i in (76,77,78,79))
        need(api.GetSystemMetrics(80)==1 and 1000<=screen[2]<=3840 and 730<=screen[3]<=2160,
             "one_suitable_desktop_required")
        work=RECT()
        need(api.SystemParametersInfoW(48,0,C.byref(work),0),"desktop_work_area_unavailable")
        yield screen,rect_fields(work)
    finally:
        api.SetThreadDpiAwarenessContext(prev)


def norm_rect(area,screen):
    x,y,w,h=area; sx,sy,sw,sh=screen
    need(0<w<=sw and 0<h<=sh and sx<=x and sy<=y and x+w<=sx+sw and y+h<=sy+sh,
         "capture_outside_desktop")
    return x,y,w,h


def rgb_bgra(raw,w,h):
    need(w>0 and h>0 and len(raw)==w*h*4,"wrong_dib_geometry")
    out=bytearray(w*h*3)
    out[0::3],out[1::3],out[2::3]=raw[2::4],raw[1::4],raw[0::4]
    return bytes(out)


def _capture_rgb(api,area,screen):
    x,y,w,h=norm_rect(area,screen)
    src=need(api.GetDC(None),"screen_dc_unavailable")
    try:
        mem=need(api.CreateCompatibleDC(src),"capture_dc_unavailable")
        try:
            info=BitmapInfo(40,w,-h,1,32,0,0,0,0,0,0,0)
            ptr=H()
            bm=need(api.CreateDIBSection(mem,C.byref(info),0,C.byref(ptr),None,0),"capture_buffer_unavailable")
            try:
                need(ptr.value,"capture_buffer_unavailable")
                prior=need(api.SelectObject(mem,bm),"capture_object_unavailable")
                need(prior!=H(-1).value,"capture_object_unavailable")
                try:
                    need(api.BitBlt(mem,0,0,w,h,src,x,y,0x40CC0020) and api.GdiFlush(),
                         "desktop_capture_unavailable")
                    return rgb_bgra(C.string_at(ptr,w*h*4),w,h)
                finally:
                    api.SelectObject(mem,prior)
            finally:
                api.DeleteObject(bm)
        finally:
            api.DeleteDC(mem)
    finally:
        api.ReleaseDC(None,src)


def preflight():
    api=API()
    with desktop(api) as (screen,work):
        x,y,_,_=work
        x,y=x+12,y+12
        w,h=60,36
        patch=norm_rect((x,y,w,h),screen)
        window=need(api.CreateWindowExW(0x08000088,"STATIC","",0x90000000,x,y,w,h,
                                        None,None,None,None),"native_swatch_unavailable")
        try:
            api.UpdateWindow(window)
            dc=need(api.GetDC(window),"native_swatch_dc_unavailable")
            colors=((209,21,74),(12,190,104),(62,74,191))
            try:
                for i,(r,g,b) in enumerate(colors):
                    brush=need(api.CreateSolidBrush(r|(g<<8)|(b<<16)),"native_swatch_brush_unavailable")
                    try:
                        need(api.FillRect(dc,C.byref(RECT(i*20,0,(i+1)*20,h)),brush),
                             "native_swatch_draw_failed")
                    finally:
                        api.DeleteObject(brush)
                need(api.GdiFlush(),"native_swatch_draw_failed")
            finally:
                api.ReleaseDC(window,dc)
            need(api.DwmFlush()==0 and api.IsWindowVisible(window),"native_swatch_not_presented")
            expected=b"".join(bytes(color)*20 for color in colors)*h
            need(_capture_rgb(api,patch,screen)==expected,"native_rgb_reference_mismatch")
        finally:
            api.DestroyWindow(window)
        return {"interactiveDefaultDesktop":True,"nativeRgbWitness":True,
                "screenPx":list(screen[2:]),"workPx":list(work[2:]),"gpu":None}


_FLAGS_TO_REFUSE=re.compile(r"(?i)^--(?:no-sandbox|disable-web-security|disable-site-isolation-trials|"
                           r"disable-gpu|use-gl|use-angle|headless|remote-debugging|force-device-scale-factor|"
                           r"enable-automation|use-fake-device-for-media-stream)(?:[=\-]|$)")
_OS_ENV={"SYSTEMROOT","WINDIR","PATH","PATHEXT","COMSPEC","TEMP","TMP","SYSTEMDRIVE",
         "PROGRAMFILES","PROGRAMFILES(X86)","PROGRAMW6432","PROGRAMDATA","COMMONPROGRAMFILES",
         "USERPROFILE","HOMEDRIVE","HOMEPATH","LOCALAPPDATA","APPDATA",
         "PROCESSOR_ARCHITECTURE","NUMBER_OF_PROCESSORS"}


def child_environment(env=None):
    source=os.environ if env is None else env
    clean={str(k).upper():str(v) for k,v in source.items() if str(k).upper() in _OS_ENV}
    need(clean.get("SYSTEMROOT") and not any("\0" in v for v in clean.values()),"child_environment_invalid")
    return "\0".join(f"{k}={v}" for k,v in sorted(clean.items()))+"\0\0"


def _proc_times(api,handle):
    birth,end,kernel,user=FT(),FT(),FT(),FT()
    need(api.GetProcessTimes(handle,C.byref(birth),C.byref(end),C.byref(kernel),C.byref(user)),
         "process_generation_unavailable")
    n=lambda x:(x.high<<32)|x.low
    return n(birth),n(end),n(kernel)+n(user)


def _image(api,handle):
    buf=C.create_unicode_buffer(32768)
    size=U(len(buf))
    need(api.QueryFullProcessImageNameW(handle,0,buf,C.byref(size)) and size.value,
         "process_image_unavailable")
    return os.path.normcase(os.path.normpath(buf.value))


def _keys(api,sequence):
    items=(Packet*len(sequence))()
    for index,(vk,scan,flags) in enumerate(sequence):
        items[index].type=1
        items[index].body.key=Key(vk,scan,flags,0,0)
    need(api.SendInput(len(items),items,C.sizeof(Packet))==len(items),"native_input_not_delivered")


class OwnedJob:
    def __init__(self,executable,args,cwd,env=None):
        self.exe=Path(executable)
        self.cwd=Path(cwd)
        self.args=tuple(args)
        self.env=env
        need(self.exe.is_absolute() and self.exe.is_file() and self.cwd.is_absolute() and self.cwd.is_dir(),
             "pinned_launch_inputs_unavailable")
        need(not any(not isinstance(x,str) or "\0" in x or _FLAGS_TO_REFUSE.match(x) for x in self.args),
             "unexpected_launch_flag")
        self.api=API()
        self.job=None
        self.process=ProcInfo()
        self.pid=None
        self.birth=None

    def __enter__(self):
        a=self.api
        self.job=need(a.CreateJobObjectW(None,None),"private_job_unavailable")
        contained=False
        try:
            caps=Limits()
            caps.basic.flags=0x2000  # KILL_ON_JOB_CLOSE only. No breakaway/UI restrictions.
            need(a.SetInformationJobObject(self.job,9,C.byref(caps),C.sizeof(caps)),
                 "private_job_limit_unavailable")
            si=Startup()
            si.cb=C.sizeof(si)
            cmd=C.create_unicode_buffer(subprocess.list2cmdline([str(self.exe),*self.args]))
            env=C.create_unicode_buffer(child_environment(self.env))
            need(a.CreateProcessW(str(self.exe),cmd,None,None,False,0x404,C.cast(env,H),str(self.cwd),
                                  C.byref(si),C.byref(self.process)),"suspended_launch_unavailable")
            self.pid=self.process.pid
            need(a.AssignProcessToJobObject(self.job,self.process.process),"sandbox_compatible_owned_job_refused")
            contained=True
            need(self._in_job(self.process.process),"owned_job_membership_refused")
            need(_image(a,self.process.process)==os.path.normcase(os.path.normpath(str(self.exe))),
                 "launched_image_mismatch")
            self.birth=_proc_times(a,self.process.process)[0]
            need(self.birth>0,"process_generation_unavailable")
            need(a.ResumeThread(self.process.thread)==1,"owned_process_resume_refused")
            a.CloseHandle(self.process.thread)
            self.process.thread=None
            return self
        except BaseException:
            if self.process.process and not contained:
                a.TerminateProcess(self.process.process,1)
            self.__exit__(True,None,None)
            raise

    def __exit__(self,error,*_):
        a=self.api
        complete=False
        try:
            if self.job:
                a.TerminateJobObject(self.job,0 if error is None else 1)
                end=time.monotonic()+4
                while time.monotonic()<end:
                    try:
                        if self.cpu_sample()["active_processes"]==0:
                            complete=True
                            break
                    except Hold:
                        break
                    time.sleep(.05)
        finally:
            if self.job:
                a.CloseHandle(self.job)
                self.job=None
            if self.process.process:
                root_gone=(a.WaitForSingleObject(self.process.process,3000)==0)
                a.CloseHandle(self.process.process)
                self.process.process=None
            else:
                root_gone=False
            if self.process.thread:
                a.CloseHandle(self.process.thread)
                self.process.thread=None
        if error is None:
            need(complete and root_gone,"owned_job_cleanup_unverified")

    def _in_job(self,handle):
        member=BOOL()
        need(self.api.IsProcessInJob(handle,self.job,C.byref(member)),"owned_membership_unreadable")
        return member.value!=0

    def _root_live(self):
        a=self.api
        need(self.process.process and a.WaitForSingleObject(self.process.process,0)==258 and
             self._in_job(self.process.process) and _proc_times(a,self.process.process)[0]==self.birth,
             "owned_root_not_live")

    def _owner(self,hwnd):
        a=self.api
        self._root_live()
        pid=U()
        cloaked=U()
        name=C.create_unicode_buffer(64)
        return (bool(a.GetWindowThreadProcessId(hwnd,C.byref(pid))) and pid.value==self.pid
                and not a.GetWindow(hwnd,4) and a.IsWindowVisible(hwnd) and not a.IsIconic(hwnd)
                and a.GetClassNameW(hwnd,name,len(name)) and name.value=="Chrome_WidgetWin_1"
                and a.DwmGetWindowAttribute(hwnd,14,C.byref(cloaked),C.sizeof(cloaked))==0
                and cloaked.value==0)

    def window(self,timeout=45):
        a=self.api
        stop=time.monotonic()+min(45,timeout)
        while time.monotonic()<stop:
            self._root_live()
            found=[]
            err=[]
            @_CALLBACK
            def visit(hwnd,_):
                try:
                    if self._owner(hwnd):
                        r=RECT()
                        if a.GetWindowRect(hwnd,C.byref(r)) and r.right-r.left>=640 and r.bottom-r.top>=440:
                            found.append(hwnd)
                except Hold as exc:
                    err.append(exc)
                    return False
                return True
            ok=a.EnumWindows(visit,None)
            if err:
                raise err[0]
            need(ok,"window_enumeration_unavailable")
            if len(found)==1:
                return found[0]
            time.sleep(.1)
        raise Hold("unique_owned_browser_window_unavailable")

    def assert_foreground(self,hwnd):
        need(self.api.GetForegroundWindow()==hwnd and self._owner(hwnd),"owned_browser_not_foreground")

    def activate(self,hwnd,width=1280,height=900):
        need(self._owner(hwnd),"owned_browser_window_unavailable")
        api=self.api
        api.ShowWindow(hwnd,9)  # Restore only this already-visible owned window.
        api.SetForegroundWindow(hwnd)
        stop=time.monotonic()+2
        while time.monotonic()<stop and api.GetForegroundWindow()!=hwnd:
            time.sleep(.025)
        self.assert_foreground(hwnd)
        with desktop(api) as (_,work):
            self.resize(hwnd,min(width,work[2]),min(height,work[3]))

    def outer(self,hwnd):
        self.assert_foreground(hwnd)
        with desktop(self.api):
            r=RECT()
            need(self.api.GetWindowRect(hwnd,C.byref(r)) and r.right>r.left and r.bottom>r.top,
                 "owned_outer_geometry_unavailable")
            return r.right-r.left,r.bottom-r.top

    def resize(self,hwnd,w,h):
        self.assert_foreground(hwnd)
        with desktop(self.api) as (_,work):
            x,y,ww,hh=work
            need(type(w) is int and type(h) is int and 900<=w<=ww and 600<=h<=hh,
                 "resize_outside_desktop_work_area")
            need(self.api.SetWindowPos(hwnd,None,x,y,w,h,0x0014),"owned_resize_rejected")
        time.sleep(.45)
        self.assert_foreground(hwnd)

    def navigate(self,hwnd,url):
        need(type(url) is str and re.fullmatch(r"http://127\.0\.0\.1:[1-9][0-9]{0,4}/static\.html",url)
             and int(url.split(":")[2].split("/")[0])<=65535,"navigation_not_synthetic_loopback")
        a=self.api
        self.assert_foreground(hwnd)
        _keys(a,((0x11,0,0),(0x4c,0,0),(0x4c,0,2),(0x11,0,2)))
        time.sleep(.25)
        self.assert_foreground(hwnd)
        seq=[]
        for ch in url:
            seq.extend(((0,ord(ch),4),(0,ord(ch),6)))
        _keys(a,seq)
        self.assert_foreground(hwnd)
        _keys(a,((0x0d,0,0),(0x0d,0,2)))

    def capture(self,hwnd):
        a=self.api
        def bounds():
            orig,r=POINT(),RECT()
            need(a.GetClientRect(hwnd,C.byref(r)) and a.ClientToScreen(hwnd,C.byref(orig)),
                 "owned_physical_client_bounds_unavailable")
            need(a.GetDpiForWindow(hwnd)>0,"window_dpi_unavailable")
            return orig.x,orig.y,r.right-r.left,r.bottom-r.top
        with desktop(a) as (screen,_):
            need(a.DwmFlush()==0,"desktop_presented_frame_unavailable")
            self.assert_foreground(hwnd)
            area=bounds()
            _,_,w,h=area
            need(320<=w<=4096 and 220<=h<=4096,"capture_clip_unavailable")
            raw=_capture_rgb(a,area,screen)
            self.assert_foreground(hwnd)
            need(bounds()==area,"owned_client_geometry_changed")
            return f"P6\n{w} {h}\n255\n".encode("ascii")+raw

    def cpu_sample(self):
        a=self.api
        tally=Accounting()
        left=time.perf_counter_ns()
        ok=a.QueryInformationJobObject(self.job,1,C.byref(tally),C.sizeof(tally),None)
        right=time.perf_counter_ns()
        need(ok and tally.user>=0 and tally.kernel>=0 and tally.active<=tally.total,
             "lifetime_cpu_unreadable")
        return {"left_ns":left,"right_ns":right,"usage_100ns":tally.user+tally.kernel,
                "total_processes":tally.total,"active_processes":tally.active}

    def job_pids(self):
        sample=Pids()
        need(self.api.QueryInformationJobObject(self.job,3,C.byref(sample),C.sizeof(sample),None)
             and 0<=sample.count==sample.assigned<=MAX_MEMBERS,"owned_job_inventory_unavailable")
        row=tuple(sorted(sample.ids[:sample.count]))
        need(len(set(row))==len(row) and all(row),"owned_pid_inventory_invalid")
        return row

    def memory_sample(self, *, private_image_sink=None):
        a=self.api
        self._root_live()
        rows={}
        first=self.job_pids()
        need(self.pid in first,"owned_root_missing_from_ram_inventory")
        before=time.perf_counter_ns()
        try:
            for pid in first:
                handle=need(a.OpenProcess(0x101000,False,pid),"private_ram_process_access_refused")
                rows[pid]=(handle,None)
                generation,_,_=_proc_times(a,handle)
                need(generation>0 and a.WaitForSingleObject(handle,0)==258 and self._in_job(handle),
                     "private_ram_generation_changed")
                rows[pid]=(handle,generation)
            total=0
            native_bytes = {} if private_image_sink is not None else None
            for pid,(handle,birth) in rows.items():
                m=RamEx2()
                m.cb=C.sizeof(m)
                need(a.K32GetProcessMemoryInfo(handle,C.byref(m),C.sizeof(m))
                     and m.cb==C.sizeof(m),"private_resident_ex2_unavailable")
                need(m.private_ws <= m.ws,"private_resident_ex2_invalid")
                total+=m.private_ws
                if native_bytes is not None:
                    native_bytes[pid] = (m.private_ws, m.ws)
            need(total>0 and first==self.job_pids(),"private_ram_job_inventory_changed")
            for handle,birth in rows.values():
                now,_,_=_proc_times(a,handle)
                need(now==birth and a.WaitForSingleObject(handle,0)==258 and self._in_job(handle),
                     "private_ram_generation_changed")
            after=time.perf_counter_ns()
            sample = {"before_ns":before,"after_ns":after,"private_working_set_bytes":total,"processes":len(first)}
            if private_image_sink is not None:
                # Existing EX2 result is already fixed. Attribute its exact rows
                # via the same still-open process handles, not a second RAM read.
                expected = os.path.normcase(os.path.normpath(str(self.exe)))
                details = []
                for pid,(handle,birth) in rows.items():
                    try:
                        same_pinned_path = _image(a,handle) == expected
                    except Hold:
                        same_pinned_path = False
                    now,_,_ = _proc_times(a,handle)
                    alive = a.WaitForSingleObject(handle,0)==258 and self._in_job(handle)
                    need(now==birth and alive,"private_ram_attribution_generation_changed")
                    details.append((pid,birth,now,*native_bytes[pid],same_pinned_path))
                last = self.job_pids()
                need(first==last,"private_ram_attribution_inventory_changed")
                self._root_live()
                identity_end = time.perf_counter_ns()
                private_image_sink(self.pid,self.birth,first,last,tuple(details),identity_end,sample)
            return sample
        finally:
            for handle,_ in rows.values():
                a.CloseHandle(handle)

    def close(self,hwnd):
        if not self.process.process or self.api.WaitForSingleObject(self.process.process,0)==0:
            return
        need(self._owner(hwnd),"owned_cleanup_window_unavailable")
        need(self.api.PostMessageW(hwnd,0x0010,0,0),"owned_graceful_close_unavailable")
        need(self.api.WaitForSingleObject(self.process.process,4500)==0,"owned_graceful_close_unverified")


def lifetime_control():
    # A born-and-dead child must add usage to an actual pre-exec assigned job.
    # No output values are retained; all code is local and inert.
    child=("import time; end=time.process_time()+.32\n"
           "while time.process_time()<end: pass")
    parent=("import subprocess,sys,time; time.sleep(.25); "
            f"subprocess.run([sys.executable,'-c',{child!r}],check=True);time.sleep(.35)")
    exe=Path(sys.executable).resolve()
    with OwnedJob(exe,["-I","-c",parent],exe.parent) as job:
        a=job.api
        before=job.cpu_sample()
        need(before["total_processes"]==1,"inert_child_already_started")
        observed=None
        end=time.monotonic()+6
        try:
            while time.monotonic()<end:
                children=[n for n in job.job_pids() if n!=job.pid]
                need(len(children)<=1,"inert_child_identity_ambiguous")
                if children:
                    pid=children[0]
                    observed=a.OpenProcess(0x101000,False,pid)
                    if observed:
                        need(job._in_job(observed) and _image(a,observed)==_image(a,job.process.process),
                             "inert_child_outside_owned_job")
                        break
                time.sleep(.015)
            need(observed and a.WaitForSingleObject(observed,4000)==0,"inert_child_exit_not_observed")
            birth,exit_time,child_cpu=_proc_times(a,observed)
            need(birth>0 and exit_time>=birth and child_cpu>=1500000,"inert_child_cpu_unavailable")
            need(a.WaitForSingleObject(job.process.process,4000)==0 and not job.job_pids(),
                 "inert_job_did_not_drain")
            after=job.cpu_sample()
            need(after["active_processes"]==0 and after["total_processes"]==2 and
                 after["usage_100ns"]-before["usage_100ns"]>=child_cpu,
                 "lifetime_cpu_does_not_credit_exited_child")
        finally:
            if observed:
                a.CloseHandle(observed)
    return {"bornExitedChildCredited":True}
