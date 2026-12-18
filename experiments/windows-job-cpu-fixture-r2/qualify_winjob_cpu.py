"""Isolated synthetic Windows Job lifetime preflight; no app or workflow entry."""
from __future__ import annotations

import contextlib
import ctypes as C
from dataclasses import dataclass
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import sys
import tempfile
import time

NATIVE_BLOB = "4c668f86c49f6941d4fb1ae19ea68f506156f67a"
ORACLE_SHA256 = "a4b0635b7fa4abb821e214364b648f0092474cf88f1f5ad1c1c943386a82b2cf"
OUTSIDE_MS = (130, 340, 340, 130, 130, 340)
WAIT_S = 10

# Inert fixture only: root optionally creates one child, no real app, without
# special process flags or inherited handles. All coordination is temporary.
_COMMON = r"""
import os, sys, time
from pathlib import Path
root=Path(sys.argv[1])
def mark(name):
    (root/name).touch(exist_ok=False)
def wait(name):
    end=time.monotonic()+30
    while not (root/name).is_file():
        if time.monotonic()>=end: raise SystemExit(41)
        time.sleep(.015)
def burn(ms):
    end=time.process_time_ns()+int(ms)*1000000
    while time.process_time_ns()<end: pass
"""
_WORKER = _COMMON + r"""
mark(sys.argv[2])
wait('go')
burn(sys.argv[3])
"""
_PARENT = _COMMON + r"""
import subprocess
mark('root-ready')
wait('start-child')
with subprocess.Popen([sys.executable,'-I','-B','-c',sys.argv[2],str(root),'child-ready','220'],
                      stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL) as child:
    wait('go')
    burn(360)
    if child.wait(timeout=20): raise SystemExit(42)
wait('outside-done')
"""


class Hold(RuntimeError):
    """Static machine receipt labels only."""


def need(ok, reason):
    if not ok:
        raise Hold(reason)


def checked_module(name, filename, identity, git=False):
    p = Path(__file__).resolve().with_name(filename)
    data = p.read_bytes()
    if git:
        digest = hashlib.sha1(b"blob "+str(len(data)).encode()+b"\0"+data).hexdigest()
    else:
        digest = hashlib.sha256(data).hexdigest()
    need(digest==identity, "fixture_dependency_identity")
    # Execute the same verified bytes; no resource/loader reread or cache.
    spec = importlib.util.spec_from_file_location(name,p)
    need(spec is not None,"fixture_dependency_import")
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    exec(compile(data, str(p), "exec"), mod.__dict__)
    return mod


def until(test, label):
    deadline = time.monotonic()+WAIT_S
    while time.monotonic()<deadline:
        result=test()
        if result: return result
        time.sleep(.015)
    raise Hold(label)


def read_cpu(native, api, handle):
    rows=[native.FT() for _ in range(4)]
    need(api.GetProcessTimes(handle, *(C.byref(row) for row in rows)),
         "process_times_unreadable")
    born, ended, kernel, user = [(row.high<<32)|row.low for row in rows]
    return born, ended, user, kernel


def read_live_cpu(native, api, handle):
    # GetProcessTimes' exit field is undefined while this process is live.
    # A bounded zero-time wait before and after brackets the live CPU sample.
    need(api.WaitForSingleObject(handle,0)==258,"fixture_liveness_unverified")
    born,_undefined_exit,user,kernel=read_cpu(native,api,handle)
    need(born>0 and api.WaitForSingleObject(handle,0)==258,"fixture_liveness_unverified")
    return born,user,kernel


def accounting(native, oracle, job):
    row=native.Accounting()
    need(job.api.QueryInformationJobObject(job.job,1,C.byref(row),C.sizeof(row),None),
         "job_accounting_unreadable")
    return oracle.Accounting(row.user,row.kernel,row.total,row.active)


def exit_code_fn(native):
    get=C.WinDLL("kernel32.dll",use_last_error=True).GetExitCodeProcess
    get.argtypes=[native.H,C.POINTER(native.U)]
    get.restype=native.BOOL
    return get


@dataclass
class Lease:
    api: object
    handle: object

    def close(self):
        if self.handle:
            need(self.api.CloseHandle(self.handle), "child_handle_release_failed")
            self.handle=None


def finished(native, oracle, api, handle, get_exit, pid, birth, before, in_job):
    need(api.WaitForSingleObject(handle, WAIT_S*1000)==0, "fixture_exit_unconfirmed")
    code=native.U()
    need(get_exit(handle,C.byref(code)), "fixture_exit_code_unreadable")
    b,e,u,k=read_cpu(native,api,handle)
    need(b==birth and 0<b<e and code.value==0,"fixture_identity_or_exit")
    return oracle.Life(pid,b,e,before[0],before[1],u,k,in_job,int(code.value))


def clean_root(job):
    # Call only after the process's actual completion was independently read.
    need(job.process.process and not job.process.thread,
         "unexpected_fixture_root_handles")
    need(job.api.CloseHandle(job.process.process),"root_handle_release_failed")
    job.process.process=None


def drain(native, oracle, job, expected):
    def read():
        value=accounting(native,oracle,job)
        need(value.total==expected and value.active<=expected,
             "fixture_unexpected_lifetime_inventory")
        if value.active or job.job_pids(): return None
        return value
    first=until(read,"fixture_leaf_not_drained")
    time.sleep(.030)
    need(read()==first,"unstable_drained_job_accounting")
    need(job.api.CloseHandle(job.job),"fixture_job_release_failed")
    job.job=None
    return first


def enter_checked(job):
    # Instrument only this adapter-owned API instance during inherited entry.
    # Raising before the helper clears the handle permits its existing cleanup.
    api=job.api
    resume,close=api.ResumeThread,api.CloseHandle
    resumed_thread=None
    first_release=None

    def observe_resume(handle):
        nonlocal resumed_thread
        result=resume(handle)
        if result==1 and handle and handle==job.process.thread:
            resumed_thread=handle
        return result

    def checked_close(handle):
        nonlocal first_release
        if handle and handle==resumed_thread and first_release is None:
            # A throwing CloseHandle also irrevocably fails this entry; do not
            # let an inherited cleanup retry later be counted as the first one.
            first_release=False
            result=close(handle)
            need(bool(result),"fixture_primary_thread_release_failed")
            first_release=True
            return result
        return close(handle)

    api.ResumeThread=observe_resume
    api.CloseHandle=checked_close
    try:
        entered=job.__enter__()
    finally:
        api.ResumeThread=resume
        api.CloseHandle=close
    if entered is not job or first_release is not True or job.process.thread:
        cleanup_job(job)
        raise Hold("fixture_primary_thread_release_unverified")
    return entered


def cleanup_job(job):
    # Error paths only. The underlying helper terminates only its own private
    # leaf (or its own unassigned suspended root inside __enter__), never the
    # runner's Job. Successful qualification closes a proven-empty leaf.
    if job.job or job.process.process or job.process.thread:
        job.__exit__(True,None,None)


def fixture(native, oracle, outside_ms):
    exe=Path(sys.executable).resolve(strict=True)
    get_exit=exit_code_fn(native)
    with tempfile.TemporaryDirectory(prefix="dex-job-fixture-") as tmp, contextlib.ExitStack() as stack:
        d=Path(tmp)
        tg=native.OwnedJob(exe,["-I","-B","-c",_PARENT,str(d),_WORKER],d)
        enter_checked(tg)
        stack.callback(cleanup_job,tg)
        a=tg.api
        until((d/"root-ready").is_file,"root_barrier_missing")
        need(tg.job_pids()==(tg.pid,) and tg._in_job(tg.process.process),"root_membership_unverified")
        b0,u0,k0=read_live_cpu(native,a,tg.process.process)
        before=accounting(native,oracle,tg)
        b1,u1,k1=read_live_cpu(native,a,tg.process.process)
        need(b0==b1==tg.birth and u1>=u0 and k1>=k0
             and (before.total,before.active)==(1,1),"root_baseline_identity")
        bracket=u1-u0+k1-k0
        need(bracket<=20_000,"job_process_baselines_misaligned")

        # Both workers are born after the Job/root baseline. A fresh separate
        # private Job only scopes the outsider fixture; it is not breakaway.
        other=native.OwnedJob(exe,["-I","-B","-c",_WORKER,str(d),"outside-ready",str(outside_ms)],d)
        enter_checked(other)
        stack.callback(cleanup_job,other)
        (d/"start-child").touch(exist_ok=False)
        until((d/"child-ready").is_file,"child_barrier_missing")
        until((d/"outside-ready").is_file,"outside_barrier_missing")
        members=tg.job_pids()
        need(len(members)==2 and tg.pid in members and other.pid not in members
             and other.job_pids()==(other.pid,),"fixture_live_inventory")
        pid=next(p for p in members if p!=tg.pid)
        h=a.OpenProcess(0x101000,False,pid)
        need(h,"child_handle_missing")
        child=Lease(a,h)
        stack.callback(child.close)
        argv_image=native._image(a,tg.process.process)
        need(tg._in_job(h) and not other._in_job(h)
             and tg._in_job(tg.process.process) and not other._in_job(tg.process.process)
             and other._in_job(other.process.process) and not tg._in_job(other.process.process)
             and native._image(a,h)==argv_image==native._image(a,other.process.process),
             "owned_and_outside_membership_unverified")
        birth,_,_=read_live_cpu(native,a,h)
        xbirth,_,_=read_live_cpu(native,a,other.process.process)
        current_root_birth,_,_=read_live_cpu(native,a,tg.process.process)
        need(xbirth==other.birth and current_root_birth==b1,"worker_generation_unverified")
        (d/"go").touch(exist_ok=False)

        independent_child=finished(native,oracle,a,h,get_exit,pid,birth,(0,0),True)
        independent_outside=finished(native,oracle,a,other.process.process,get_exit,
                                     other.pid,xbirth,(0,0),False)
        (d/"outside-done").touch(exist_ok=False)
        independent_root=finished(native,oracle,a,tg.process.process,get_exit,
                                  tg.pid,b1,(u0,k0),True)
        child.close()
        clean_root(other)
        clean_root(tg)
        drain(native,oracle,other,1)
        after=drain(native,oracle,tg,2)
        return oracle.qualify(before,after,independent_root,independent_child,
                              independent_outside,bracket)


def require_native_amd64():
    # Pointer size alone would let native ARM64 advertise an x64 test receipt.
    need(os.name=="nt" and C.sizeof(C.c_void_p)==8,"windows_x64_required")
    k=C.WinDLL("kernel32.dll",use_last_error=True)
    current=k.GetCurrentProcess
    current.argtypes=[]
    current.restype=C.c_void_p
    architecture=k.IsWow64Process2
    architecture.argtypes=[C.c_void_p,C.POINTER(C.c_uint16),C.POINTER(C.c_uint16)]
    architecture.restype=C.c_int32
    process_machine,native_machine=C.c_uint16(),C.c_uint16()
    process=current()
    need(process and architecture(process,C.byref(process_machine),C.byref(native_machine))
         and process_machine.value==0 and native_machine.value==0x8664,
         "windows_native_amd64_unverified")
    # GetCurrentProcess is a pseudo-handle, not an owned handle to close.


def qualify_native():
    require_native_amd64()
    native=checked_module("_dex_winjob_native","win32_native.py",NATIVE_BLOB,git=True)
    oracle=checked_module("_dex_winjob_oracle","winjob_cpu_oracle.py",ORACLE_SHA256)
    return [fixture(native,oracle,ms) for ms in OUTSIDE_MS]


def main(argv, *, run=qualify_native, sink=print):
    try:
        need(not argv,"unexpected_arguments")
        cases=run()
        need(type(cases) is list and len(cases)==len(OUTSIDE_MS),"fixture_matrix_incomplete")
        for ms,case in zip(OUTSIDE_MS,cases):
            fields=("job_100ns","independent_100ns","residual_100ns","allowed_100ns","outside_100ns")
            need(type(case) is dict and set(case)==set(fields) and
                 all(type(case[k]) is int for k in fields),"fixture_result_invalid")
            j,i,r,t,x=(case[k] for k in fields)
            outside_range=(1_200_000,1_900_000) if ms==130 else (3_100_000,4_500_000)
            need(i>=3_600_001 and outside_range[0]<=x<=outside_range[1]
                 and 0<t<=max(200_000,i*3//100) and t<=x//5 and j-i==r
                 and abs(r)<=t,"fixture_matrix_unqualified")
        output={"status":"QUALIFIED_SYNTHETIC","workload":"inert-windows-job-fixture",
                "productBenchmark":False,"cases":cases}
        wire=json.dumps(output,separators=(",",":"),allow_nan=False)
    except Exception:
        # Fixed public classification; errors, process identity and paths stay private.
        sink('{"status":"HOLD","workload":"inert-windows-job-fixture","qualified":false}')
        return 1
    sink(wire)
    return 0


if __name__=="__main__":
    raise SystemExit(main(sys.argv[1:]))
