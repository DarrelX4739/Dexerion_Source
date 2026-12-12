"""Six exact normal-start Windows arms; phase and resident-family diagnosis only."""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
from secrets import token_hex
import sys
import time

import cpu_phase_observer as cpu
import qualify_retained as q
import ram_attribution as ram
import run_retained_exploratory as stock

LANE = "windows-ten-retained-attribution-aa-v1"
SUFFIX = '/.github/workflows/dexerion-windows-retained-attribution.yml@refs/heads/E-dev'
ARM_ORDER = cpu.ROLE_ORDER
FAMILY_KEYS = ("root","pinnedImageChildren","pinnedHelpers","unverifiedImages")
PAIR_GAP_LIMIT_NS = 900_000_000_000
MAX_PUBLIC_OUTPUT = 10000


class SingleMemoryObservation:
    def __init__(self, job, callback):
        self.job = job
        self.callback = callback

    def __getattr__(self, name):
        return getattr(self.job, name)

    def memory_sample(self):
        return self.job.memory_sample(private_image_sink=self.callback)


class Diagnostic:
    def __init__(self, role, *, meter=cpu, clock=time.perf_counter_ns):
        self.role, self.meter, self.clock = role, meter, clock
        self.sweep = self.trace = self.mem = None

    def after_sweep(self, job, hwnd):
        q.v6.need(self.sweep is None and self.trace is None and self.mem is None, "arm_observer_reused")
        stamp = self.clock()
        self.sweep = self.meter.mark_sweep(job,hwnd,stamp)
        self.meter.sleep_original_settle(stamp)

    def capture(self, job, hwnd):
        q.v6.need(self.sweep is not None and self.trace is None and self.mem is None,"arm_observer_reused")
        self.trace = self.meter.observe_window(SingleMemoryObservation(job,self._memory),hwnd,self.sweep)

    def _memory(self, root, birth, first, last, rows, identity_end, original):
        q.v6.need(self.mem is None, "more_than_one_memory_endpoint")
        self.mem = root,birth,first,last,rows,identity_end,original

    def complete(self, original_arm_admitted):
        # Trusted call site only: q.qualify_arm has returned after post-sweep,
        # marker checks, exact stock assets and native process cleanup.
        q.v6.need(original_arm_admitted is True and self.trace is not None and self.mem is not None,
                  "original_arm_or_observer_unverified")
        root,birth,before,after,raw,identity_end,original = self.mem
        rows = tuple(ram.Row(pid, gen0, gen1, True, True, private_b, ws_b,
                         ram.ImageFamily.PINNED_BROWSER if same else ram.ImageFamily.UNVERIFIED_IMAGE)
                     for pid,gen0,gen1,private_b,ws_b,same in raw)
        snap = ram.Snapshot(self.role,root,birth,True,self.trace.end.right_ns,
                    original["before_ns"],original["after_ns"],identity_end,before,after,
                    rows,original["private_working_set_bytes"],original["processes"])
        return self.trace, ram.project(snap)


def ram_view(total_only):
    # Fixed bounded aggregates only, not raw process metadata. Int bytes are
    # retained here so family totals reconcile exactly, without rounding.
    groups = total_only["imageFamilies"]
    q.v6.need(len(groups)==len(FAMILY_KEYS) and set(groups)==set(FAMILY_KEYS), "image_family_invalid")
    total = total_only["privateWorkingSetBytes"]
    rows = {}
    for name in FAMILY_KEYS:
        x = groups[name]
        a,b = x["processCount"], x["privateWorkingSetBytes"]
        q.v6.need(type(a) is int and 0<=a<=ram.MAX_PROCESSES
                  and type(b) is int and 0<=b<=ram.MAX_MEMBER_BYTES
                  and (a>0 or b==0),"image_family_invalid")
        rows[name] = [a,b]
    q.v6.need(type(total) is int and total>0 and sum(v[1] for v in rows.values())==total
              and sum(v[0] for v in rows.values())==total_only["processCount"],"resident_total_unreconciled")
    return {"processCount":total_only["processCount"],"privateWorkingSetBytes":total,"imageFamilies":rows}


def calibrate(native, specs, *, make_token=token_hex, clock=time.perf_counter_ns):
    host_token = make_token(16)
    stop_before = clock() + PAIR_GAP_LIMIT_NS
    arms=[]
    views=[]
    for role in ARM_ORDER:
        q.v6.need(clock()+90_000_000_000 < stop_before,"diagnostic_native_budget")
        d = Diagnostic(role)
        complete = q.qualify_arm(native,role,specs[role],diagnostic=d)
        trace, residential = d.complete(complete)
        arms.append(cpu.Arm(role,host_token,make_token(16),make_token(16),True,trace))
        views.append((role,ram_view(residential)))
    q.v6.need(clock() < stop_before,"diagnostic_native_budget")
    for spec in specs.values():
        q.v6.ensure_assets(spec)
    timing=cpu.project_calibration(host_token,tuple(arms))
    q.v6.need(timing["status"]=="aa_diagnostic_only","cpu_observer_projection_unverified")
    by_role={role:[data for r,data in views if r==role] for role in ("dexerion","edge","chrome")}
    q.v6.need(all(len(pair)==2 for pair in by_role.values()),"raw_diagnostic_pair_incomplete")
    return {"lane":LANE,"status":"diagnostic_only","sameBrowserPairs":3,
            "cpuAARanges":timing["pairs"],"residentImageFamilies":by_role,
            "comparativeScore":None,"gpu":None,"power":None}


ALLOWED_REASONS={
    "private_ram_attribution_generation_changed", "private_ram_attribution_inventory_changed",
    "private_ram_job_inventory_changed", "private_ram_generation_changed",
    "image_family_invalid", "resident_total_unreconciled", "root_unverified",
    "sample_bracket_invalid", "cpu_middle_checkpoint_late", "cpu_checkpoints_incomplete",
    "cpu_post_sweep_envelope_invalid", "cpu_observer_projection_unverified",
    "diagnostic_native_budget", "original_arm_or_observer_unverified",
    "retained_fixture_unqualified", "native_scene_unqualified", "owned_collector_unavailable",
    "unsupported_review_host", "incomparable_cpu_bracket", "unbound_private_resident_sample",
    "memory_control_scope", "memory_control_inventory", "memory_control_not_verified",
}


def held(exc):
    native_hold = type(exc).__module__ == "win32_native" and type(exc).__name__ == "Hold"
    code = exc.args[0] if (native_hold or type(exc) in {q.v6.Hold,ram.Hold,cpu.Hold}) and len(exc.args)==1 else None
    reason = code if isinstance(code,str) and code in ALLOWED_REASONS else "arm_setup_or_diagnostic_unverified"
    return {"lane":LANE,"status":"hold","reason":reason,"comparativeScore":None,"gpu":None,"power":None}


def measured_memory_control(native):
    """Owned positive RAM witness and out-of-job same-image negative control."""
    exe=Path(sys.executable).resolve()
    child=("import time; b=bytearray(8*1024*1024); "
           "b[::4096]=bytes([1])*len(b[::4096]); time.sleep(7)")
    parent=("import subprocess,sys; "
            f"subprocess.run([sys.executable,'-I','-c',{child!r}],check=True)")
    idle=["-I","-c","import time; time.sleep(10)"]
    with native.OwnedJob(exe,idle,exe.parent) as outside:
        with native.OwnedJob(exe,["-I","-c",parent],exe.parent) as owned:
            q.v6.need(not owned._in_job(outside.process.process),"memory_control_scope")
            due=time.monotonic()+4
            while time.monotonic()<due and len(owned.job_pids())!=2:
                time.sleep(.05)
            time.sleep(.4)  # Allow the inert child to touch its pages, outside every browser bracket.
            records=[]
            m=owned.memory_sample(private_image_sink=lambda *parts:records.append(parts))
            q.v6.need(len(records)==1 and m["processes"]==2,"memory_control_inventory")
            root,birth,before,after,rows,_,same=records[0]
            q.v6.need(root==owned.pid and birth==owned.birth and outside.pid not in before and
                      before==after and m is same and len(rows)==2 and
                      all(r[1]==r[2] and r[-1] is True for r in rows) and
                      sum(r[3] for r in rows)==m["private_working_set_bytes"] and
                      all(r[3]>=4*1024*1024 for r in rows if r[0]!=root),"memory_control_not_verified")


def main(argv=None):
    p=argparse.ArgumentParser(description=__doc__)
    for role in stock.stats.STOCK:
        p.add_argument("--"+role,required=True)
    p.add_argument("--source",required=True)
    p.add_argument("--source-tree",required=True)
    p.add_argument("--receipt",required=True)
    a=p.parse_args(argv)
    try:
        e=os.environ
        q.v6.need(os.name=="nt" and e.get("GITHUB_WORKFLOW_REF")==q.REPOSITORY+SUFFIX,"unsupported_review_host")
        import win32_native as native
        q.verified_host(e,{"workPx":q.natural.WORK,"screenPx":q.natural.SCREEN})
        q.verified_host(e,q.v6.host_controls(native))
        specs = stock.stocks_for(a)
        measured_memory_control(native)
        result=calibrate(native, specs)
        rc=0
    except Exception as exc:
        result,rc=held(exc),1
    q.v6.private_receipt(Path(a.receipt),result)
    return rc


def project_file(path,native_rc):
    try:
        need=q.v6.need
        need(path.is_file() and not path.is_symlink() and path.stat().st_size <= MAX_PUBLIC_OUTPUT,"unsafe_diagnostic_receipt")
        d=json.loads(path.read_text(encoding="utf-8"))
        need(type(d) is dict and d.get("lane")==LANE and all(d[k] is None for k in ("comparativeScore","gpu","power")),
             "diagnostic_scope_changed")
        if native_rc!=0:
            need(set(d)=={"lane","status","reason","comparativeScore","gpu","power"} and d["status"]=="hold"
                 and d["reason"] in ALLOWED_REASONS | {"arm_setup_or_diagnostic_unverified"},"diagnostic_scope_changed")
            return d,1
        need(set(d)=={"lane","status","sameBrowserPairs","cpuAARanges","residentImageFamilies","comparativeScore","gpu","power"}
             and d["status"]=="diagnostic_only" and type(d["sameBrowserPairs"]) is int
             and d["sameBrowserPairs"]==3,"diagnostic_scope_changed")
        roles={"dexerion","edge","chrome"}
        need(set(d["residentImageFamilies"])==roles==set(d["cpuAARanges"]),"diagnostic_scope_changed")
        keys={"postSweepPrepRate","whole60","earlyContribution","middleContribution","lateContribution"}
        labels={"whole_window_disagreement_not_resolved","early_window_weighted_disagreement",
                "later_disagreement_present_in_both_slices","later_window_weighted_disagreement",
                "mixed_or_indeterminate_disagreement"}
        for role in roles:
            s=d["cpuAARanges"][role]
            need(set(s)=={"phase","maxDisagreementCpuPpOneCore"} and s["phase"] in labels
                 and set(s["maxDisagreementCpuPpOneCore"])==keys,"diagnostic_scope_changed")
            need(all(type(x) in (int,float) and 0<=x<=cpu.MAX_LOGICAL_CAP
                     for x in s["maxDisagreementCpuPpOneCore"].values()),"diagnostic_scope_changed")
            pair=d["residentImageFamilies"][role]
            need(type(pair) is list and len(pair)==2,"diagnostic_scope_changed")
            for a in pair:
                need(set(a)=={"processCount","privateWorkingSetBytes","imageFamilies"} and
                     type(a["processCount"]) is int and type(a["privateWorkingSetBytes"]) is int and
                     set(a["imageFamilies"])==set(FAMILY_KEYS),"diagnostic_scope_changed")
                need(all(type(z) is list and len(z)==2 for z in a["imageFamilies"].values()),"diagnostic_scope_changed")
                need(a["imageFamilies"]["root"][0]==1,"diagnostic_scope_changed")
                ram_view({"processCount":a["processCount"],"privateWorkingSetBytes":a["privateWorkingSetBytes"],
                          "imageFamilies":{k:{"processCount":v[0],"privateWorkingSetBytes":v[1]} for k,v in a["imageFamilies"].items()}})
        return d,0
    except Exception:
        return {"lane":LANE,"status":"projection_hold","reason":"receipt_unverified",
                "comparativeScore":None,"gpu":None,"power":None},1


if __name__=="__main__":
    if len(sys.argv)==4 and sys.argv[1]=="--project":
        receipt, code = project_file(Path(sys.argv[2]),int(sys.argv[3]))
        print("DEX_RETAINED_ATTRIBUTION "+json.dumps(receipt,separators=(",",":"),allow_nan=False))
        raise SystemExit(code)
    raise SystemExit(main())
