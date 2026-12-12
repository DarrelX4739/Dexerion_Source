"""Exact 890x615 cold external-link workload, using the proved V3 paint path."""
from hashlib import sha256
from pathlib import Path
import tempfile
import time

from diagnostic_fixture import DELIVERY_WAIT, diagnostic_server
from win_presentation import capture, sanitized_dom
from win_ready_compare import HOST, SCREEN, WORK, valid_ready

TARGET=(890,615)
RGB_SHA="24afc73beb8424802e9bb8fe143b8f40ee26168a04dd2d2146ec9dc2e2e30f59"
COMPARED=546774
QUIET_SETTLE_SECONDS=2.25
INITIAL=(960,680)
OBSERVATION_ATTEMPTS=4
# Mirror the V5 Latin rotations; scope remains its exact arm and workload.
REVERSE_TRIADS=(("edge","chrome","dexerion"),("dexerion","edge","chrome"),("chrome","dexerion","edge"))


def optical(native,job,hwnd,receipt):
    # Reuse the exact Win V3 owned GDI capture/full scene oracle, not a new
    # approximate detector. Publish a single latest bounded optical note only
    # when the enclosing arm holds; do not include even a digest of raw pixels.
    row={}
    stage=capture(native,job,hwnd,row)
    dims=row.get("viewportPx")
    if stage=="palette_exact":
        state="target_exact" if dims==list(TARGET) else "other_size"
    elif stage=="palette_missing_tiles":
        state="missing_tiles"
    elif stage in {"palette_ambiguous","palette_rectangle_incompatible","palette_interior_mismatch"}:
        state="no_exact_scene"
    else:
        state="capture_refused"
    receipt["opticalOnHold"]={"stage":state,
        "outerPx":row.get("outerPx"),"clientPx":row.get("clientPx"),"viewportPx":dims,
        "wholeCornerTiles":(row.get("palette") or {}).get("wholeCornerTiles")}
    return row, state

def exact_observation(q,native,job,hwnd,receipt,*,target=False):
    for n in range(OBSERVATION_ATTEMPTS):
        row, state=optical(native,job,hwnd,receipt)
        if state in {"target_exact","other_size"}:
            q.need(row.get("nativeDpi")==96,"native_dpi_unverified")
            if not target or state=="target_exact":
                return row
        if n+1<OBSERVATION_ATTEMPTS:
            time.sleep(.45)
    raise q.Hold("exact_natural_fixture_unavailable" if target else "initial_exact_fixture_unavailable")

def fit(q,native,job,hwnd,role,receipt):
    first=exact_observation(q,native,job,hwnd,receipt)
    w,h=first["viewportPx"]
    if (w,h)==TARGET:
        return
    # Dexerion must retain the actual already-proven native placement.
    # OEM roles get one correction derived from this very arm's exact pixels.
    q.need(role in {"edge","chrome"},"natural_dex_viewport_changed")
    width,height=first["outerPx"]
    nw,nh=width+TARGET[0]-w,height+TARGET[1]-h
    q.need(890<=nw<=WORK[0] and 615<=nh<=WORK[1],"natural_resize_out_of_bounds")
    job.resize(hwnd,nw,nh)
    exact_observation(q,native,job,hwnd,receipt,target=True)

def endpoint(q,native,job,hwnd,receipt):
    row,state=optical(native,job,hwnd,receipt)
    q.need(row.get("nativeDpi")==96 and state=="target_exact","natural_output_changed")
    return tuple(row["viewportPx"])

def arm(q,native,role,spec,receipt,*,measure):
    q.ensure_assets(spec)
    with tempfile.TemporaryDirectory(prefix="dexwin-natural-"+role+"-") as d, diagnostic_server() as item:
        profile=Path(d)
        # The unchanged V3 handler releases one successful complete body;
        # all later requests to its nonce path are refused without the scene.
        fixture={**item,"successfulGets":lambda:int(item["delivery"].is_set())}
        cutoff=time.monotonic()+DELIVERY_WAIT
        args=q.window_args(role,profile,spec["version"],fixture["url"],diagnose=True)
        before=fixture["successfulGets"]()
        q.need(before==0,"fixture_already_delivered")
        with q.owned_fixture_job(native,spec,args,fixture,before,receipt) as job:
            hwnd=job.window(timeout=30)
            job.activate(hwnd,width=INITIAL[0],height=INITIAL[1])
            fixture["delivery"].wait(max(0,cutoff-time.monotonic()))
            q.exact_one_fixture(fixture,before,receipt)
            q.need(valid_ready(sanitized_dom(fixture["beacon"]())),"fixture_paint_readiness_unverified")
            fit(q,native,job,hwnd,role,receipt)
            # The original V3 ready script schedules one 1.55s watchdog
            # which is a no-op after its true double-rAF beacon. Wait beyond
            # that entire deadline before acquiring any timed counter.
            time.sleep(QUIET_SETTLE_SECONDS)
            endpoint(q,native,job,hwnd,receipt)
            if not measure:
                a=job.cpu_sample()
                m=job.memory_sample()
                q.memory_bytes(m)
                b=job.cpu_sample()
                q.need(a["usage_100ns"]<=b["usage_100ns"] and b["active_processes"]>0 and
                       a["right_ns"]<=m["before_ns"]<=m["after_ns"]<=b["left_ns"],
                       "owned_collector_unavailable")
                result=None
            else:
                first=job.cpu_sample()
                finish=first["right_ns"]+int(q.SECONDS*1e9)
                while True:
                    left=(finish-time.perf_counter_ns())/1e9
                    if left<=0:
                        break
                    time.sleep(min(q.FOCUS_POLL_SECONDS,left))
                    job.assert_foreground(hwnd)
                last=job.cpu_sample()
                load=q.cpu_delta(first,last)
                m=job.memory_sample()
                ram=q.memory_bytes(m)
                q.need(m["before_ns"]>=last["right_ns"],"unbound_private_resident_sample")
                result={"role":role,"cpuPct":load,"privateMiB":ram/1048576}
            endpoint(q,native,job,hwnd,receipt)
            q.exact_one_fixture(fixture,before,receipt)
            q.ensure_assets(spec)
            job.close(hwnd)
            return result

def conduct_natural(q,native,specs,data,*,reverse=False):
    controls=data["controls"]
    q.need((data.get("hostImageOS"),data.get("hostImageVersion"))==HOST and
           tuple(controls.get("workPx",()))==WORK and tuple(controls.get("screenPx",()))==SCREEN,
           "native_layout_unverified")
    w,h=TARGET
    scene=b"".join(q.vis.view_clip(w,h,q.vis.scene_rgb(w,h),w,h))
    q.need(sha256(q.vis.scene_html()).hexdigest()==q.SCENE_SHA and len(scene)==COMPARED*3
           and sha256(scene).hexdigest()==RGB_SHA,"fixture_source_changed")
    data["admitted"]=[]
    def run(role,measure):
        data["arm"]=role
        data.pop("fixtureGetCount",None)
        data.pop("opticalOnHold",None)
        return arm(q,native,role,specs[role],data,measure=measure)
    for role in q.BROWSER:
        run(role,False)
        data["admitted"].append(role)
    data.update(stage="measuring",fingerprint=RGB_SHA,excludedCornerPx=q.vis.CORNERS_INSET,
                comparedPixels=COMPARED)
    orders=REVERSE_TRIADS if reverse else q.TRIADS
    results=[[run(role,True) for role in order] for order in orders]
    for field in ("arm","fixtureGetCount","opticalOnHold"):
        data.pop(field,None)
    return results
