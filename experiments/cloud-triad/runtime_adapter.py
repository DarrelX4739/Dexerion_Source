"""Own a real single quiet foreground page; never substitute a mock or browser."""
from __future__ import annotations
from dataclasses import asdict
import os, re, select, subprocess, tempfile, threading, time
from pathlib import Path

from collectors import linux_owned_cgroup as cg
from collectors.live_control import live_lifetime_control
import visual_preflight as vis
from run_triad import (NOMINAL_SECONDS, SETTLE_SECONDS, WINDOW, active, atomic_json,
    browser_args, capture, match_identity, navigate, owns, ready_window, require,
    role_asset, win_pid, xt)
from score import AA_PAIRS, Hold, LANE, ORDER, ROLES, score

def wait_active(window):
    xt("windowactivate","--sync",window)
    require(active()==window,"window manager did not select the owned browser")

TARGET = (900, 600)
def adapt_fixture(f):
    url, fingerprint = f["url"], f["bodySha256"]
    require(url.startswith("http://127.0.0.1:") and re.fullmatch(r"[0-9a-f]{64}", fingerprint),
            "wrong fixture URL or body digest")
    return url,fingerprint

def display_ok(observation):
    return (observation.get("eligibleDisplay") is True
            and observation.get("rootWidthPx",0)>=1440
            and observation.get("rootHeightPx",0)>=1024)

def prove(scope,window,path):
    path.write_bytes(capture(scope,window))
    return vis.prove_capture(path,*TARGET)

def dimensions(w):
    text=xt("getwindowgeometry","--shell",w)
    g=dict(re.findall(r"(?m)^(WIDTH|HEIGHT)=(\d+)$",text))
    require(set(g)=={"WIDTH","HEIGHT"},"cannot verify outer geometry")
    return int(g["WIDTH"]),int(g["HEIGHT"])

def calibrate(scope,window,path):
    # Use the real four-fiducial content bounds, not a product's chrome/window size.
    # Resize unmeasured via the window manager; no page zoom or device-scale flags.
    for attempt in range(8):
        path.write_bytes(capture(scope,window))
        try:
            actual=vis.discover_capture(path)
        except ValueError:
            time.sleep(.65)
            continue
        size=(actual["widthPx"],actual["heightPx"])
        if size==TARGET:
            return vis.prove_capture(path,*TARGET)
        shape=dimensions(window)
        future=tuple(a+b-c for a,b,c in zip(shape,TARGET,size))
        require(700 <= future[0] <= 1400 and 650 <= future[1] <= 1000,
                "matched physical content clip would exceed safe display bounds")
        xt("windowsize","--sync",window,*future)
        time.sleep(.7)
    raise Hold("could not match the same physical content dimensions via the window manager")

class FocusWatch:
    def __init__(self,window):
        self.window=int(window)
        self.values=[]
        self.process=None
        self.thread=None
    @staticmethod
    def decode(line):
        hit=re.search(rb"(?i)window id # (0x[0-9a-f]+)",line)
        return int(hit[1],16) if hit else 0
    def __enter__(self):
        self.process=subprocess.Popen(["stdbuf","-oL","xprop","-spy","-root","_NET_ACTIVE_WINDOW"],
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        try:
            if not select.select([self.process.stdout],[],[],3)[0]:
                raise Hold("window continuity monitor could not attach")
            self.values.append(self.decode(self.process.stdout.readline()))
            require(self.values==[self.window],"window continuity monitor began outside owned window")
            def read_events():
                for line in self.process.stdout:
                    self.values.append(self.decode(line))
            self.thread=threading.Thread(target=read_events,daemon=True)
            self.thread.start()
        except BaseException:
            self.__exit__(True,None,None)
            raise
        return self
    def check(self):
        require(self.process.poll() is None and self.values and set(self.values)=={self.window},
                "lost focus or continuity witness during measured interval")
    def __exit__(self,err,_,__):
        if self.process and self.process.poll() is None:
            self.process.terminate()
        if self.process:
            self.process.wait(timeout=3)
        if self.thread: self.thread.join(timeout=3)
        if self.process and self.process.stdout: self.process.stdout.close()
        if not err:
            require(self.values and set(self.values)=={self.window},"unexpected focus change")

def smoke_collector_eligibility(scope, role):
    """Check read access on the real sandboxed browser; retain no resource values."""
    try:
        first = scope.cpu_sample()
    except (OSError, cg.Hold) as exc:
        raise Hold(f"{role}: smoke browser CPU collector unavailable: {exc}") from exc
    try:
        ram = scope.memory_sample()
        require(ram["private_clean_plus_dirty_bytes"] > 0,
                "private-resident RAM read returned no positive resident pages")
        require(ram["private_hugetlb_bytes_separate"] == 0,
                "private huge pages are missing or require a separate lane")
    except (OSError, cg.Hold, Hold) as exc:
        raise Hold(f"{role}: smoke browser private-resident RAM collector unavailable: {exc}") from exc
    try:
        cg.delta_cpu(first, scope.cpu_sample())
    except (OSError, cg.Hold) as exc:
        raise Hold(f"{role}: smoke browser CPU collector unavailable: {exc}") from exc
    # These attest capability, not comparison values. A short quiet CPU bracket
    # can legitimately have no increment; the independent inert control proves
    # charging, and the scored lane still samples separately.
    return {"cpuReadable": True, "privateResidentRamReadable": True}

def arm(d, role, block, slot, fixture_url, fixture_hash, out, *, smoke=False):
    spec=d["binaries"][role]
    match_identity(d,role)
    arm_dir=out/f"block-{block:02d}-{slot}-{role}"
    arm_dir.mkdir(mode=0o700)
    with tempfile.TemporaryDirectory(dir=arm_dir,prefix="disposable-profile-") as prof:
        profile=Path(prof)
        env=dict(os.environ)
        private_home=profile/"home"
        private_home.mkdir(mode=0o700)
        env.update(HOME=str(private_home), XDG_CONFIG_HOME=str(private_home/"config"),
                   XDG_CACHE_HOME=str(private_home/"cache"), XDG_DATA_HOME=str(private_home/"data"))
        # No credential-bearing personal home/profile. Keep the explicitly approved
        # isolated display/session transport; the collector leaves it outside browser CPU/RAM.
        with cg.OwnedScope(d["cgroup_parent"]) as scope:
            with (arm_dir/"startup-stderr.log").open("wb") as log:
                app=scope.launch(browser_args(role,spec,profile),cwd=str(Path(spec["path"]).parent),
                                 env=env,stderr=log)
                window=None
                try:
                    window=ready_window(scope,app)
                    xt("windowmove",window,0,0)
                    xt("windowsize","--sync",window,*WINDOW)
                    wait_active(window)
                    # The window itself must correspond to the pinned running browser, not
                    # merely an unrelated existing window or successful localhost request.
                    require(Path(f"/proc/{app.pid}/exe").resolve()==Path(spec["path"]).resolve()
                            and owns(scope,win_pid(window)),"launched image or window owner differs")
                    navigate(scope,window,role,fixture_url)
                    calibrate(scope,window,arm_dir/"calibration.ppm")
                    time.sleep(SETTLE_SECONDS)
                    first_proof=prove(scope,window,arm_dir/"presented-before.ppm")
                    if smoke:
                        last_proof=prove(scope,window,arm_dir/"presented-after.ppm")
                        require(first_proof==last_proof,"static output or viewport moved")
                        collector = smoke_collector_eligibility(scope,role)
                        match_identity(d,role)
                        return {"lane":LANE,"role":role,"asset":role_asset(d,role),
                                "fixture":fixture_hash,"visibleOutput":first_proof,
                                "collectorEligibility":collector,"metrics":None,"gpu":None}
                    # Observer starts after ordinary calibration and runs outside
                    # the measured browser cgroup. Captures are outside the CPU bracket.
                    with FocusWatch(window) as watch:
                        first = scope.cpu_sample()
                        deadline=first.right_ns+int(NOMINAL_SECONDS*1e9)
                        while (left:=deadline-time.monotonic_ns())>0:
                            time.sleep(left/1e9)
                        last=scope.cpu_sample()
                        cpu=cg.delta_cpu(first,last)
                        ram=scope.memory_sample()
                        watch.check()
                    last_proof=prove(scope,window,arm_dir/"presented-after.ppm")
                    require(first_proof==last_proof,"presented content or viewport moved")
                    require(owns(scope,win_pid(window)),"owner lost after capture")
                    require(ram["private_hugetlb_bytes_separate"]==0,"private huge pages are missing or require a separate lane")
                    lo,hi=cpu["minimum_wall_ns"],cpu["maximum_wall_ns"]
                    mid=(lo+hi)/2
                    ticks=cpu["core_usage_usec"]
                    match_identity(d,role)
                    rec={"lane":LANE,"admitted":True,"role":role,"asset":role_asset(d,role),
                         "block":block,"slot":slot,"fixture":fixture_hash,
                         "output_fingerprint":first_proof["viewportRgbSha256"],"visibleOutput":first_proof,"seconds":mid/1e9,
                         "cpu_one_core_pct":ticks*1000*100/mid,
                         "cpu_measurement":cpu,"cpu_counter_brackets":[asdict(first),asdict(last)],
                         "private_resident_mib":ram["private_clean_plus_dirty_bytes"]/1048576,
                         "memory_measurement":ram,"gpu":None}
                finally:
                    if window and app.poll() is None:
                        try:
                            if active()==window and owns(scope,win_pid(window)):
                                xt("key","--clearmodifiers","alt+F4")
                                app.wait(timeout=8)
                        except (Hold,cg.Hold,subprocess.SubprocessError,OSError):
                            pass
    # Scope context failed/retained descendants will have raised HOLD before this line.
    return rec

def perform(d,out,*,smoke=False):
    # Filesystem/daemon/setup policy is unchanged. Only this private output dir
    # and isolated leaf groups (under an already-approved delegation) are created.
    require(cg.host_preflight(d["cgroup_parent"])["status"]=="PROBE_OK","CPU/RAM scope preflight refused")
    display=vis.probe_display()
    require(isinstance(display,dict) and display_ok(display),"native X11/capture preflight refused")
    os.mkdir(out,0o700)
    record={"status":"RUNNING","lane":LANE,"source":d["source"],"browser_inputs":d["binaries"],
            "display_preflight":display,"gpu":None,"arm_rows":[]}
    path=out/"receipt.json"
    atomic_json(path,record)
    try:
        record["inert_collector_control"] = live_lifetime_control(d["cgroup_parent"],out)
        atomic_json(path,record)
        with vis.fixture_server() as served:
            fixture_url,fixture_hash=adapt_fixture(served)
            record["fixture_sha256"]=fixture_hash
            orders=[ROLES] if smoke else [(r,r) for _ in range(AA_PAIRS) for r in ROLES]+list(ORDER)
            for b,order in enumerate(orders):
                for j,r in enumerate(order):
                    item=arm(d,r,b,j,fixture_url,fixture_hash,out,smoke=smoke)
                    record["arm_rows"].append(item)
                    atomic_json(path,record)
            prove_roots={tuple(a["visibleOutput"][k] for k in ("rootWidthPx","rootHeightPx","viewportRgbSha256"))
                         for a in record["arm_rows"]}
            require(len(prove_roots)==1,"presented root geometry or content changed between arms")
            if smoke:
                record.update(status="SMOKE_OUTPUT_AND_COLLECTOR_READY",report=None)
            else:
                report=score(record["arm_rows"],fixture_sha256=fixture_hash,seconds=NOMINAL_SECONDS,
                             identities={r:role_asset(d,r) for r in ROLES})
                record.update(status="MEASURED_ONE_VIRTUAL_DISPLAY_LANE",report=report)
    except (Hold, cg.Hold, OSError, ValueError, TypeError, RuntimeError, subprocess.SubprocessError) as exc:
        record.update(status="HOLD",error=str(exc),report=None)
        atomic_json(path,record)
        raise Hold(str(exc)) from exc
    atomic_json(path,record)
    print(f"{record['status']}: {path}")
    return record
