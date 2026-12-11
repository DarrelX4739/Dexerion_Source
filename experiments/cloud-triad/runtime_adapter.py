"""Own a real single quiet foreground page; never substitute a mock or browser."""
from __future__ import annotations
from dataclasses import asdict
import os, re, select, subprocess, tempfile, threading, time
from pathlib import Path

from collectors import linux_owned_cgroup as cg
from collectors.live_control import live_lifetime_control
import visual_preflight as vis
from run_triad import (NOMINAL_SECONDS, SETTLE_SECONDS, WINDOW, active, atomic_json,
    browser_args, capture, invoke, match_identity, navigate, owns, ready_window, require,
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

class CalibrationHold(Hold):
    def __init__(self, tag):
        super().__init__("physical calibration HOLD: "+tag)
        self.tag, self.diagnostics = tag, None


def calibrate(scope,window,path,trials):
    # Use exact physical bounds and pixels, not a product's chrome/window size.
    # Resize unmeasured via the window manager; no zoom or device-scale flags.
    seen, previous, unchanged, last = set(), None, 0, "attempt_limit"
    for _ in range(8):
        trial = {}
        trials.append(trial)
        try:
            trial["beforeOuter"] = dimensions(window)
        except (Hold, OSError):
            trial["tag"] = "outer_geometry_failed"
            raise CalibrationHold(trial["tag"]) from None
        try:
            path.write_bytes(capture(scope,window))
        except (Hold, cg.Hold, OSError):
            trial["tag"] = "capture_failed"
            raise CalibrationHold(trial["tag"]) from None
        try:
            actual=vis.discover_capture(path)
        except vis.CaptureCalibrationError as exc:
            last = trial["tag"] = exc.tag
            if exc.tile_counts:
                trial["tileCounts"] = exc.tile_counts
            time.sleep(.65)
            continue
        size=(actual["widthPx"],actual["heightPx"])
        trial["clip"] = size
        if size==TARGET:
            try:
                proof=vis.prove_capture(path,*TARGET)
            except (ValueError, OSError):
                trial["tag"] = "target_pixel_proof_failed"
                raise CalibrationHold(trial["tag"]) from None
            trial["tag"] = "proved_target"
            return proof
        shape=trial["beforeOuter"]
        state=(shape,size)
        if state in seen and state != previous:
            trial["tag"] = "resize_oscillation"
            raise CalibrationHold(trial["tag"])
        seen.add(state)
        previous=state
        future=tuple(a+b-c for a,b,c in zip(shape,TARGET,size))
        trial["requestedOuter"] = future
        if not (700 <= future[0] <= 1400 and 650 <= future[1] <= 1000):
            trial["tag"] = "resize_outside_safe_bounds"
            raise CalibrationHold(trial["tag"])
        try:
            owned=active()==window and owns(scope,win_pid(window))
        except (Hold, cg.Hold, OSError):
            owned=False
        if not owned:
            trial["tag"] = "resize_ownership_lost"
            raise CalibrationHold(trial["tag"])
        try:
            xt("windowsize","--sync",window,*future)
        except (Hold, OSError):
            trial["tag"] = "resize_rejected_or_timeout"
            raise CalibrationHold(trial["tag"]) from None
        time.sleep(.7)
        try:
            trial["afterOuter"] = dimensions(window)
        except (Hold, OSError):
            trial["tag"] = "post_resize_geometry_failed"
            raise CalibrationHold(trial["tag"]) from None
        unchanged = unchanged+1 if trial["afterOuter"] == shape else 0
        if unchanged >= 2:
            trial["tag"] = "resize_no_progress"
            raise CalibrationHold(trial["tag"])
        trial["tag"] = "resize_attempted"
        last = "attempt_limit"
    raise CalibrationHold(last)


def navigate_for_calibration(scope,window,role,url,path,successful_gets):
    """Separate fixture delivery, capture, and resize evidence without exposing screen contents."""
    trials, start = [], successful_gets()
    try:
        try:
            navigate(scope,window,role,url)
        except (Hold, cg.Hold, OSError):
            raise CalibrationHold("navigation_input_failed") from None
        return calibrate(scope,window,path,trials)
    except CalibrationHold as exc:
        # Retain bounded data from this failed owned arm only. A completed GET
        # says nothing about rendering, visibility or whose pixels were composed.
        deliveries = max(0, successful_gets()-start)
        exc.diagnostics = {
            "role": role,
            "tag": exc.tag,
            "completedFixtureGets": min(255, deliveries),
            "fixtureGetsCapped": deliveries > 255,
            "trials": trials,
        }
        raise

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


def diagnostic_client_bounds(window, *, detailed=False):
    # xwininfo describes the client in absolute root coordinates, unlike a
    # decorated frame's relative/window-manager geometry.
    line = invoke(["env","LC_ALL=C","xwininfo","-id",window],deadline=3)
    fields={}
    for key, name in (("x","Absolute upper-left X"),("y","Absolute upper-left Y"),
                      ("w","Width"),("h","Height")):
        hits = re.findall(rf"(?m)^\s*{name}:\s*(-?\d{{1,6}})\s*$",line)
        if len(hits)!=1:
            raise Hold("diagnostic_geometry_unavailable")
        fields[key]=int(hits[0])
    bounds=tuple(fields[k] for k in "xywh")
    if not detailed:
        return bounds
    depths=re.findall(r"(?m)^\s*Depth:\s*(24|30|32)\s*$",line)
    require(len(depths)==1,"diagnostic_client_depth_unavailable")
    return bounds,int(depths[0])


def diagnostic_window(scope,window,*,witness_display=None):
    """One authenticated delivery first, one bounded optional beacon, at most one PPM."""
    from diagnostic_fixture import BEACON_WAIT, DELIVERY_WAIT, diagnostic_server, pixel_palette
    from native_x11_witness import WitnessError, compare_owned
    receipt={"role":"dexerion","stage":"no_fixture_delivery","fixtureDelivered":False,
             "domBeacon":None,"palette":None,"captureAfterDelivery":False,
             "captureAfterBeacon":False,"readers":None,"readerStage":"not_run",
             "deliveryWaitLimitMs":int(DELIVERY_WAIT*1000),
             "beaconWaitLimitMs":int(BEACON_WAIT*1000),"metrics":None}
    try:
        with diagnostic_server() as page:
            try:
                navigate(scope,window,"dexerion",page["url"])
            except (Hold,cg.Hold,OSError):
                return {**receipt,"stage":"ordinary_navigation_failed"}
            if not page["delivery"].wait(DELIVERY_WAIT):
                return receipt
            receipt.update(fixtureDelivered=True,domBeacon=page["beacon"]())
            if receipt["domBeacon"] is None:
                return {**receipt,"stage":"dom_beacon_missing"}
            def geometry():
                return (diagnostic_client_bounds(window,detailed=True) if witness_display is not None
                        else diagnostic_client_bounds(window))
            try:
                expected=geometry()
                bounds,depth=expected if witness_display is not None else (expected,None)
            except (Hold,OSError):
                return {**receipt,"stage":"owned_client_geometry_unavailable"}
            def check():
                require(active()==window and owns(scope,win_pid(window)),"capture owner lost")
                require(geometry()==expected,"capture client geometry changed")
            try:
                check()
                image=capture(scope,window)
                check()
            except (Hold,cg.Hold,OSError):
                return {**receipt,"stage":"owned_capture_unavailable"}
            receipt.update(captureAfterDelivery=True,captureAfterBeacon=receipt["domBeacon"] is not None)
            if witness_display is not None:
                try:
                    receipts=compare_owned(witness_display,bounds,depth,int(window),image,check)
                    receipt.update(readers=receipts,palette=receipts["importRoot"],readerStage="dual_read")
                except (Hold,cg.Hold):
                    return {**receipt,"stage":"owned_capture_unavailable"}
                except (WitnessError,OSError,ValueError):
                    receipt["readerStage"]="dual_reader_unavailable"
            if receipt["palette"] is None:
                try:
                    receipt["palette"]=pixel_palette(image,bounds)
                except (ValueError,OSError):
                    return {**receipt,"stage":"palette_unavailable"}
            return {**receipt,"stage":"palette_collected"}
    except OSError:
        return {**receipt,"stage":"diagnostic_loopback_unavailable"}

def arm(d, role, block, slot, fixture_url, fixture_hash, out, *, successful_gets, smoke=False, diagnose=False, witness_display=None):
    require(not diagnose or (role=="dexerion" and not smoke),"Dexerion-only diagnostic")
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
            log_path=Path(os.devnull) if diagnose else arm_dir/"startup-stderr.log"
            with log_path.open("wb") as log:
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
                    if diagnose:
                        # Same owned window/1280x900 outer; never adaptive resize or score.
                        require(dimensions(window)==WINDOW,"initial diagnostic outer differed")
                        return diagnostic_window(scope,window,witness_display=witness_display)
                    navigate_for_calibration(scope,window,role,fixture_url,arm_dir/"calibration.ppm",successful_gets)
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
                    item=arm(d,r,b,j,fixture_url,fixture_hash,out,
                             successful_gets=served["successfulGets"],smoke=smoke)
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
        if isinstance(exc,CalibrationHold):
            record["calibrationFailure"] = exc.diagnostics
        atomic_json(path,record)
        raise Hold(str(exc)) from exc
    atomic_json(path,record)
    print(f"{record['status']}: {path}")
    return record


def perform_diagnostic(d,out):
    """Never call the scoring, timing, or browser resource sample paths."""
    os.mkdir(out,0o700)
    file=out/"receipt.json"
    record={"status":"DIAGNOSTIC_HOLD","lane":LANE,"source":d["source"],"role":"dexerion",
            "asset":role_asset(d,"dexerion"),"metrics":None,"gpu":None,"report":None}
    try:
        require(cg.host_preflight(d["cgroup_parent"])["status"]=="PROBE_OK","diagnostic_scope_refused")
        require(display_ok(vis.probe_display()),"diagnostic_display_refused")
        from native_x11_witness import Display, WitnessError, swatch_reference
        from contextlib import ExitStack
        with ExitStack() as stack:
            witness=None
            try:
                witness=stack.enter_context(Display())
            except (WitnessError,OSError,AttributeError):
                record["nativeReferenceStage"]="xlib_unavailable"
            if witness is not None:
                try:
                    record["nativeReference"]=swatch_reference(
                        witness,lambda win:diagnostic_client_bounds(win,detailed=True),invoke)
                    record["nativeReferenceStage"]="collected"
                except (WitnessError,Hold,OSError,ValueError):
                    record["nativeReferenceStage"]="native_reference_unavailable"
            # The swatch context synchronously destroys its window before launch.
            item=arm(d,"dexerion",0,0,None,None,out,successful_gets=None,
                     diagnose=True,witness_display=witness)
        record["receipt"]=item
        if item["stage"]=="palette_collected":
            record["status"]="DIAGNOSTIC_ONLY"
    except (Hold,cg.Hold,OSError,ValueError,TypeError,RuntimeError,subprocess.SubprocessError):
        record["stage"]="diagnostic_setup_or_cleanup_failed"
    atomic_json(file,record)
    print(record["status"])
    return record
