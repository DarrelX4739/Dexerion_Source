#!/usr/bin/env python3
"""Ordinary cold external-link CPU/RAM baseline on a native Windows VM."""
from __future__ import annotations

import argparse
from contextlib import contextmanager
import hashlib
import json
import math
import os
from pathlib import Path
import re
import statistics
import sys
import tempfile
import time

# Reuse the unchanged, platform-independent synthetic fixture oracle.
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "cloud-triad"))
import visual_preflight as vis

LANE = "windows-desktop-external-link-cpu-private-ram-v2"
DIAGNOSTIC_LANE = "windows-desktop-external-link-unscored-diagnostic-v1"
PAINT_READY_LANE = "windows-desktop-external-link-painted-cpu-private-ram-v4"
NATURAL_LANE = "windows-desktop-external-link-natural-890x615-cpu-private-ram-v5"
REPEAT_LANE = "windows-desktop-external-link-natural-890x615-reverse-cpu-private-ram-v6"
SOURCE = "59e0ff4799d516703fb67afc7e6b6cd7eb4a5c2c"
SOURCE_TREE = "68a002f34cd8147739257db3ad81bd23fc3ecb3c"
TARGET = (900, 600)
NATIVE_SIZE = (960, 680)
BROWSER = {"dexerion": "dexerion.exe", "edge": "msedge.exe", "chrome": "chrome.exe"}
TRIADS = (("dexerion","chrome","edge"),("chrome","edge","dexerion"),("edge","dexerion","chrome"))
SECONDS = 8.0
SETTLE_SECONDS = 2.0
FOCUS_POLL_SECONDS = .18
MAX_CANDIDATES = 48
SCENE_SHA = "2cf3f602d50d5ca8527db2df5da20d2d0925d1f2ce4e3d51aa79250090bcf887"
RGB_SHA = "52281b1dffdb43f60b73c6d4f5806f913be5fd746ec8dca7d0a0e5b735092995"


class Hold(RuntimeError):
    """Fixed, non-sensitive receipt stage and cause."""


def need(check, tag):
    if not check:
        raise Hold(tag)


def fixture_viewport(root_ppm, bounds):
    """Find exact physical fixture pixels inside the verified foreground window only."""
    rw, rh, pixels = vis.parse_ppm(root_ppm)
    left, top, right, bottom = bounds
    need(0 <= left < right <= rw and 0 <= top < bottom <= rh, "window_outside_capture")
    cw, ch = right-left, bottom-top
    crop = b"".join(pixels[3*(y*rw+left):3*(y*rw+right)] for y in range(top,bottom))
    try:
        tl,tr,bl,br = (vis._tile_points(cw,ch,crop,c) for c in vis.CORNERS)
    except ValueError:
        return None
    if not all((tl,tr,bl,br)):
        return None
    found = None
    candidates = 0
    inset = vis.CORNERS_INSET
    for x0,y0 in tl:
        for x1,_ in ((x,y) for x,y in tr if y==y0):
            for _,y1 in ((x,y) for x,y in bl if x==x0):
                if (x1,y1) not in br:
                    continue
                candidates += 1
                need(candidates<=MAX_CANDIDATES, "ambiguous_fixture")
                x,y=x0-inset,y0-inset
                w,h=x1-x0+2*inset+vis.EDGE,y1-y0+2*inset+vis.EDGE
                if not (x>=0 and y>=0 and 320<=w<=cw-x and 220<=h<=ch-y):
                    continue
                expected=b"".join(vis.view_clip(w,h,vis.scene_rgb(w,h),w,h))
                seen=b"".join(vis.view_clip(cw,ch,crop,w,h,x,y))
                if seen!=expected:
                    continue
                need(found is None,"ambiguous_fixture")
                found=(w,h,hashlib.sha256(seen).hexdigest())
    return found


def stable_binary(role, supplied, version):
    need(re.fullmatch(r"[0-9]{1,6}(?:\.[0-9]{1,6}){2,3}",version) is not None and
         int(version.split(".")[0])>0,"bad_version")
    path=Path(supplied).resolve(strict=True)
    need(path.is_file() and path.suffix.lower()==".exe" and path.name.lower()==BROWSER[role],
         "wrong_executable")
    def fingerprint(p):
        s=p.stat()
        return (s.st_size,s.st_mtime_ns,s.st_dev,s.st_ino)
    before=fingerprint(path)
    with path.open("rb") as f:
        need(f.read(2)==b"MZ","not_windows_image")
        f.seek(0)
        sha=hashlib.file_digest(f,"sha256").hexdigest()
    need(before==fingerprint(path),"binary_changed")
    out={"path":path,"sha256":sha,"version":version,"identity":before,"fingerprint":fingerprint}
    if role=="dexerion":
        archive=path.parent/"resources"/"app.asar"
        need(not archive.is_symlink() and archive.is_file(),"missing_stock_asar")
        asar_before=fingerprint(archive)
        with archive.open("rb") as f:
            asar_sha=hashlib.file_digest(f,"sha256").hexdigest()
        need(asar_before==fingerprint(archive),"stock_asar_changed")
        out.update(archive=archive,archiveIdentity=asar_before,appAsarSha256=asar_sha)
    return out


def ensure_assets(spec):
    need(spec["fingerprint"](spec["path"])==spec["identity"],"binary_changed")
    if "archive" in spec:
        need(not spec["archive"].is_symlink() and
             spec["fingerprint"](spec["archive"])==spec["archiveIdentity"],"stock_asar_changed")


def window_args(role, profile, version, url, *, diagnose=False, paint_ready=False):
    # Each explicit lane has its own bounded route. The normal V2 route
    # always stays exactly /static.html; neither nonce route aliases it.
    need(type(diagnose) is bool and type(paint_ready) is bool and not (diagnose and paint_ready),
         "invalid_fixture_url")
    endpoint=(r"/comparison-diagnostic/[0-9a-f]{32}" if diagnose else
              r"/paint-ready-benchmark/[0-9a-f]{32}" if paint_ready else r"/static\.html")
    need(type(url) is str and re.fullmatch(r"http://127\.0\.0\.1:[1-9][0-9]{0,4}"+endpoint,url)
         and int(url.split(":")[2].split("/")[0])<=65535,"invalid_fixture_url")
    args=[f"--user-data-dir={profile}"]
    if role=="dexerion":
        (profile/"settings.json").write_text(json.dumps({"welcomeDaily":False,"whatsNewSeenVersion":version})+"\n",encoding="utf-8")
    else:
        args.extend(("--no-first-run","--no-default-browser-check"))
    return [*args,url]



def host_controls(native):
    desk=native.preflight()
    life=native.lifetime_control()
    need(desk.get("interactiveDefaultDesktop") is True and desk.get("nativeRgbWitness") is True,
         "desktop_not_qualified")
    need(life.get("bornExitedChildCredited") is True,"lifetime_control_failed")
    for key in ("screenPx","workPx"):
        v=desk.get(key)
        need(isinstance(v,(tuple,list)) and len(v)==2 and all(type(x) is int and 0<x<=4096 for x in v),
             "desktop_dimensions_unavailable")
    return {"interactiveDefaultDesktop":True,"nativeRgbWitness":True,"bornExitedChildCredited":True,
            "screenPx":list(desk["screenPx"]),"workPx":list(desk["workPx"])}


def native_view(job, hwnd):
    job.assert_foreground(hwnd)
    ppm=job.capture(hwnd)
    job.assert_foreground(hwnd)
    width,height,_=vis.parse_ppm(ppm)
    return fixture_viewport(ppm,(0,0,width,height))


def check_fixture_count(fixture, before, receipt):
    count=fixture["successfulGets"]()-before
    need(type(count) is int and count>=0,"invalid_fixture_count")
    receipt["fixtureGetCount"]=min(2,count)  # 2 means two or more completed responses.
    return count


def exact_one_fixture(fixture, before, receipt):
    count=check_fixture_count(fixture,before,receipt)
    need(count==1,"synthetic_get_multiple" if count>1 else "synthetic_get_missing")


def screenshot_gate(job, hwnd, fixture, before, receipt):
    deadline=time.monotonic()+8.0
    while check_fixture_count(fixture,before,receipt)==0 and time.monotonic()<deadline:
        job.assert_foreground(hwnd)
        time.sleep(.10)
    exact_one_fixture(fixture,before,receipt)
    previous=None
    for _ in range(8):
        exact_one_fixture(fixture,before,receipt)
        result=native_view(job,hwnd)
        if result is None:
            time.sleep(.55)
            continue
        if result[:2]==TARGET:
            need(result[2]==RGB_SHA,"unexpected_exact_pixels")
            return result
        outer=job.outer(hwnd)
        mark=(outer,result[:2])
        need(mark!=previous,"window_resize_no_progress")
        previous=mark
        new=tuple(a+b-c for a,b,c in zip(outer,TARGET,result[:2]))
        need(900<=new[0]<=4096 and 600<=new[1]<=4096,"window_resize_out_of_bounds")
        job.resize(hwnd,*new)
        time.sleep(.45)
    raise Hold("exact_owned_fixture_unavailable")


def memory_bytes(s):
    value=s.get("private_working_set_bytes")
    processes=s.get("processes")
    begin=s.get("before_ns")
    end=s.get("after_ns")
    need(type(value) is int and 0<value<=2**44 and type(processes) is int and processes>=1 and
         type(begin) is int and type(end) is int and 0<=begin<=end,
         "private_resident_unavailable")
    return value


def cpu_delta(sample0,sample1):
    for sample in (sample0,sample1):
        need(all(type(sample.get(k)) is int and sample[k]>=0
                 for k in ("left_ns","right_ns","usage_100ns","total_processes","active_processes"))
             and sample["left_ns"]<=sample["right_ns"] and
             0<sample["active_processes"]<=sample["total_processes"],"job_cpu_unavailable")
    minimum=sample1["left_ns"]-sample0["right_ns"]
    maximum=sample1["right_ns"]-sample0["left_ns"]
    start=sample0["left_ns"]+sample0["right_ns"]
    end=sample1["left_ns"]+sample1["right_ns"]
    wanted=int(SECONDS*1e9)
    ticks=sample1["usage_100ns"]-sample0["usage_100ns"]
    need(wanted<=minimum<=maximum<=wanted+500_000_000 and sample1["total_processes"]>=sample0["total_processes"]
         and 0<=ticks<=2**49,"incomparable_cpu_bracket")
    value=ticks*20_000/(end-start)
    need(math.isfinite(value) and value>=0,"bad_cpu_value")
    return value


@contextmanager
def owned_fixture_job(native, spec, args, fixture, before, receipt):
    with native.OwnedJob(spec["path"],args,spec["path"].parent) as job:
        yield job
    # The actual root has closed and every owned child has drained. This
    # catches a late duplicate before crediting this arm or starting another.
    exact_one_fixture(fixture,before,receipt)


def arm(native,fixture,role, spec,work,receipt,*,measure):
    ensure_assets(spec)
    with tempfile.TemporaryDirectory(prefix="dexwin-"+role+"-") as d:
        profile=Path(d)
        args=window_args(role,profile,spec["version"],fixture["url"])
        # The page can load during app startup, before the first owned HWND
        # becomes ready. Record the transport baseline before the cold launch.
        before=fixture["successfulGets"]()
        with owned_fixture_job(native,spec,args,fixture,before,receipt) as job:
            hwnd=job.window()
            need(work[0]>=TARGET[0]+30 and work[1]>=TARGET[1]+40,"work_area_too_small")
            width,height=(min(v,w-4) for v,w in zip(NATIVE_SIZE,work))
            job.activate(hwnd,width=width,height=height)
            proof=screenshot_gate(job,hwnd,fixture,before,receipt)
            time.sleep(SETTLE_SECONDS)
            need(native_view(job,hwnd)==proof,"before_output_changed")
            if not measure:
                cpu_a=job.cpu_sample()
                sample=job.memory_sample()
                memory_bytes(sample)
                cpu_b=job.cpu_sample()
                need(cpu_a["right_ns"]<=sample["before_ns"]<=sample["after_ns"]<=cpu_b["left_ns"],
                     "unbound_private_resident_sample")
                need(cpu_b["usage_100ns"]>=cpu_a["usage_100ns"] and
                     cpu_b["active_processes"]>0,"owned_collector_unavailable")
                need(native_view(job,hwnd)==proof,"smoke_output_changed")
                exact_one_fixture(fixture,before,receipt)
                ensure_assets(spec)
                job.close(hwnd)
                exact_one_fixture(fixture,before,receipt)
                return None
            first=job.cpu_sample()
            finish=first["right_ns"]+int(SECONDS*1e9)
            while True:
                left=(finish-time.perf_counter_ns())/1e9
                if left<=0:
                    break
                time.sleep(min(FOCUS_POLL_SECONDS,left))
                job.assert_foreground(hwnd)
            last=job.cpu_sample()
            load=cpu_delta(first,last)
            sample=job.memory_sample()
            ram=memory_bytes(sample)
            need(sample["before_ns"]>=last["right_ns"],"unbound_private_resident_sample")
            need(native_view(job,hwnd)==proof,"after_output_changed")
            exact_one_fixture(fixture,before,receipt)
            ensure_assets(spec)
            job.close(hwnd)
            exact_one_fixture(fixture,before,receipt)
            return {"role":role,"cpuPct":load,"privateMiB":ram/1048576}


def conduct(native,specs,data):
    work=data["controls"]["workPx"]
    data["admitted"]=[]
    need(hashlib.sha256(vis.scene_html()).hexdigest()==SCENE_SHA,"fixture_source_changed")
    with vis.fixture_server() as fixture:
        for role in BROWSER:
            data["arm"]=role
            data.pop("fixtureGetCount",None)
            arm(native,fixture,role,specs[role],work,data,measure=False)
            data["admitted"].append(role)
        data.update(stage="measuring",fingerprint=RGB_SHA,excludedCornerPx=vis.CORNERS_INSET,
                    comparedPixels=TARGET[0]*TARGET[1]-4*vis.CORNERS_INSET**2)
        results=[]
        for order in TRIADS:
            block=[]
            for role in order:
                data["arm"]=role
                data.pop("fixtureGetCount",None)
                block.append(arm(native,fixture,role,specs[role],work,data,measure=True))
            results.append(block)
    data.pop("arm",None)
    data.pop("fixtureGetCount",None)
    return results


def measured_pairs(rows):
    """Three preregistered fixed rotations; report raw scoped values, not superiority."""
    role_values={}
    for role in BROWSER:
        xs=[r for t in rows for r in t if r["role"]==role]
        need(len(xs)==len(TRIADS),"incomplete_triads")
        role_values[role]={
            "cpuPct":[round(r["cpuPct"],5) for r in xs],
            "privateMiB":[round(r["privateMiB"],5) for r in xs],
            "medianCpuPct":round(statistics.median(r["cpuPct"] for r in xs),5),
            "medianPrivateMiB":round(statistics.median(r["privateMiB"] for r in xs),5)}
    medians={}
    for role in ("edge","chrome"):
        pairs=[]
        for t in rows:
            by={a["role"]:a for a in t}
            pairs.append((by["dexerion"]["cpuPct"]-by[role]["cpuPct"],
                          by["dexerion"]["privateMiB"]-by[role]["privateMiB"]))
        medians[role]={"cpuPct":round(statistics.median(p[0] for p in pairs),5),
                       "privateMiB":round(statistics.median(p[1] for p in pairs),5)}
    return {"roles":role_values,"dexMinusCompetitor":medians,"rotations":len(rows)}


def private_receipt(path, data):
    msg=json.dumps(data,separators=(",",":"),ensure_ascii=True,allow_nan=False)
    need(len(msg)<=8192,"receipt_too_large")
    if path:
        with open(path,"x",encoding="ascii",newline="\n") as f:
            f.write(msg+"\n")
    else:
        print(msg,flush=True)


def main(argv=None):
    p=argparse.ArgumentParser()
    commands=p.add_subparsers(dest="stage",required=True)
    desk=commands.add_parser("desktop")
    desk.add_argument("--receipt")
    for command in ("triad","diagnose","measure-ready","measure-natural","measure-repeat"):
        sub=commands.add_parser(command)
        for role in BROWSER:
            sub.add_argument("--"+role,required=True)
            sub.add_argument("--"+role+"-version",required=True)
        sub.add_argument("--source",required=True)
        sub.add_argument("--source-tree",required=True)
        sub.add_argument("--receipt",required=True)
    a=p.parse_args(argv)
    lane={"diagnose":DIAGNOSTIC_LANE,"measure-ready":PAINT_READY_LANE,"measure-natural":NATURAL_LANE,"measure-repeat":REPEAT_LANE}.get(a.stage,LANE)
    data={"status":"HOLD","stage":"hosting","why":"unsupported_host","lane":lane,"gpu":None}
    rc=1
    try:
        need(os.name=="nt" and os.environ.get("GITHUB_ACTIONS")=="true" and
             os.environ.get("GITHUB_REF")=="refs/heads/E-dev","unsupported_host")
        import win32_native as native
        data["stage"]="desktop"
        for env_key,receipt_key in (("ImageOS","hostImageOS"),("ImageVersion","hostImageVersion")):
            observed=os.environ.get(env_key,"")
            if re.fullmatch(r"[A-Za-z0-9_.-]{1,80}",observed):
                data[receipt_key]=observed
        controls=host_controls(native)
        data["controls"]=controls
        if a.stage=="desktop":
            data.update(status="READY",why="desktop_control_passed")
        else:
            target=TARGET
            if a.stage in {"measure-natural","measure-repeat"}:
                from win_natural_compare import TARGET as natural_target
                target=natural_target
            data.update(stage="assets",source=SOURCE,sourceTree=SOURCE_TREE,fixture=SCENE_SHA,target=list(target))
            need(a.source==SOURCE and a.source_tree==SOURCE_TREE,"wrong_source")
            specs={r:stable_binary(r,getattr(a,r),getattr(a,r+"_version")) for r in BROWSER}
            data["assets"]={r:{k:specs[r][k] for k in ("sha256","version","appAsarSha256")
                                if k in specs[r]} for r in BROWSER}
            if a.stage=="diagnose":
                from win_presentation import observe
                data["stage"]="diagnose"
                need(hashlib.sha256(vis.scene_html()).hexdigest()==SCENE_SHA,"fixture_source_changed")
                rows=observe(native,specs,controls["workPx"],window_args,ensure_assets)
                need(type(rows) is list and 1<=len(rows)<=3,"diagnostic_observation_missing")
                data["rows"]=rows
                need(tuple(row.get("role") for row in rows)==tuple(BROWSER) and
                     not any(row.get("stage") in {"owned_scope_unverified","not_attempted_unsafe_scope"}
                             for row in rows),"diagnostic_scope_incomplete")
                data.update(status="DIAGNOSTIC_ONLY",why="native_observations_only")
            else:
                data.update(stage="browser_admission",focusPollMs=int(FOCUS_POLL_SECONDS*1000))
                if a.stage=="measure-ready":
                    from win_ready_compare import conduct_ready
                    rows=conduct_ready(sys.modules[__name__],native,specs,data)
                elif a.stage in {"measure-natural","measure-repeat"}:
                    from win_natural_compare import conduct_natural
                    rows=conduct_natural(sys.modules[__name__],native,specs,data,
                                         reverse=a.stage=="measure-repeat")
                else:
                    rows=conduct(native,specs,data)
                data.update(status="MEASURED",stage="complete",why="three_native_rotations",
                            metrics=measured_pairs(rows),seconds=SECONDS)
                if a.stage in {"measure-ready","measure-natural","measure-repeat"}:
                    data["paintReadyTrue"]=True
                if a.stage=="measure-repeat":
                    from win_natural_compare import REVERSE_TRIADS
                    data.update(reverseOrder=True,orders=[list(t) for t in REVERSE_TRIADS])
        rc=0
    except Hold as exc:
        data["why"]=str(exc) if re.fullmatch(r"[a-z0-9_]{1,60}",str(exc)) else "gate_failed"
    except Exception as exc:
        # Native adapter exposes fixed internal HOLD tags, never caller input.
        if ("native" in locals() and isinstance(exc,native.Hold) and
                re.fullmatch(r"[a-z0-9_]{1,60}",str(exc))):
            data["why"]=str(exc)
        else:
            data["why"]="native_or_setup_unavailable"
    private_receipt(a.receipt,data)
    return rc


if __name__=="__main__":
    raise SystemExit(main())
