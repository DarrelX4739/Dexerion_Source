"""Measured foreground external-link baseline on the qualified Windows image.

Physical seed sizes are merely hints from the unscored diagnostic. Neither
a DOM viewport nor an OS window size substitutes for exact native proof.
"""
from pathlib import Path
import tempfile
import time

from win_paint_ready import paint_ready_server

SEEDS={"dexerion":(970,665),"edge":(924,692),"chrome":(916,695)}
QUIET_SETTLE_SECONDS=2.25
DELIVERY_BUDGET_SECONDS=12.0
HOST=("win25-vs2026","20261207.335.1")
WORK=(1024,720)
SCREEN=(1024,768)

def valid_ready(item):
    if not isinstance(item,dict) or set(item)!={"cssViewport","dprPermille","visibility",
             "expectedCornerColors","expectedCornerBounds","fixtureTitleExact","twoAnimationFrames"}:
        return False
    v=item["cssViewport"]
    return (type(v) is list and len(v)==2 and all(type(x) is int and 0<x<=4096 for x in v)
            and type(item["dprPermille"]) is int and item["dprPermille"]==1000
            and item["visibility"]=="visible" and item["fixtureTitleExact"] is True
            and item["twoAnimationFrames"] is True
            and all(type(item[k]) is int and item[k]==15
                    for k in ("expectedCornerColors","expectedCornerBounds")))

def native_dpi(q,job,hwnd):
    job.assert_foreground(hwnd)
    q.need(job.api.GetDpiForWindow(hwnd)==96,"native_dpi_unverified")
    job.assert_foreground(hwnd)

def owned_proof(q,job,hwnd,proof):
    native_dpi(q,job,hwnd)
    q.need(q.native_view(job,hwnd)==proof,"quiet_output_changed")

def arm(q,native,role,spec,receipt,*,measure):
    q.ensure_assets(spec)
    with tempfile.TemporaryDirectory(prefix="dexwin-ready-"+role+"-") as d, paint_ready_server() as page:
        profile=Path(d)
        args=q.window_args(role,profile,spec["version"],page["url"],paint_ready=True)
        before=page["successfulGets"]()
        q.need(before==0,"fixture_already_delivered")
        cutoff=time.monotonic()+DELIVERY_BUDGET_SECONDS
        with q.owned_fixture_job(native,spec,args,page,before,receipt) as job:
            hwnd=job.window()
            width,height=SEEDS[role]
            job.activate(hwnd,width=width,height=height)
            native_dpi(q,job,hwnd)
            page["delivery"].wait(max(0,cutoff-time.monotonic()))
            q.exact_one_fixture(page,before,receipt)
            # The DOM witness may be from a valid earlier viewport during
            # cold startup. It proves authenticated paint liveness only.
            auth=page["beacon"]()
            q.need(valid_ready(auth),"fixture_paint_readiness_unverified")
            proof=q.screenshot_gate(job,hwnd,page,before,receipt)
            q.need(proof==(*q.TARGET,q.RGB_SHA),"unexpected_exact_pixels")
            # Handler only sets the beacon after sending its ACK. The
            # page canceled its one-shot watchdog before POST; this quiet
            # settle isolates any setup drains from the resource bracket.
            time.sleep(QUIET_SETTLE_SECONDS)
            owned_proof(q,job,hwnd,proof)
            if not measure:
                a=job.cpu_sample()
                sample=job.memory_sample()
                q.memory_bytes(sample)
                b=job.cpu_sample()
                q.need(a["usage_100ns"]<=b["usage_100ns"] and b["active_processes"]>0 and
                       a["right_ns"]<=sample["before_ns"]<=sample["after_ns"]<=b["left_ns"],
                       "owned_collector_unavailable")
                result=None
            else:
                first=job.cpu_sample()
                end=first["right_ns"]+int(q.SECONDS*1e9)
                while True:
                    left=(end-time.perf_counter_ns())/1e9
                    if left<=0:
                        break
                    time.sleep(min(q.FOCUS_POLL_SECONDS,left))
                    job.assert_foreground(hwnd)
                last=job.cpu_sample()
                cpu=q.cpu_delta(first,last)
                sample=job.memory_sample()
                ram=q.memory_bytes(sample)
                q.need(sample["before_ns"]>=last["right_ns"],"unbound_private_resident_sample")
                result={"role":role,"cpuPct":cpu,"privateMiB":ram/1048576}
            owned_proof(q,job,hwnd,proof)
            q.exact_one_fixture(page,before,receipt)
            q.ensure_assets(spec)
            job.close(hwnd)
            return result  # Existing owned_fixture_job confirms count after all owned children drain.

def conduct_ready(q,native,specs,data):
    from hashlib import sha256
    controls=data["controls"]
    q.need((data.get("hostImageOS"),data.get("hostImageVersion"))==HOST and
           tuple(controls.get("workPx",()))==WORK and tuple(controls.get("screenPx",()))==SCREEN,
           "native_layout_unverified")
    q.need(sha256(q.vis.scene_html()).hexdigest()==q.SCENE_SHA,"fixture_source_changed")
    data["admitted"]=[]
    for role in q.BROWSER:
        data["arm"]=role
        data.pop("fixtureGetCount",None)
        arm(q,native,role,specs[role],data,measure=False)
        data["admitted"].append(role)
    data.update(stage="measuring",fingerprint=q.RGB_SHA,excludedCornerPx=q.vis.CORNERS_INSET,
                comparedPixels=q.TARGET[0]*q.TARGET[1]-4*q.vis.CORNERS_INSET**2)
    results=[]
    for order in q.TRIADS:
        block=[]
        for role in order:
            data["arm"]=role
            data.pop("fixtureGetCount",None)
            block.append(arm(q,native,role,specs[role],data,measure=True))
        results.append(block)
    data.pop("arm",None)
    data.pop("fixtureGetCount",None)
    return results
