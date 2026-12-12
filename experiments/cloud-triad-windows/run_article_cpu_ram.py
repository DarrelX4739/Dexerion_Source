"""Hosted Windows synthetic article diagnostic. Never GPU, energy, or a parity score."""
from __future__ import annotations

import argparse
import ctypes as C
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import sys
import tempfile
import time
from urllib.parse import urlsplit

import cloud_reading_fixture as f
import qualify_retained as q
import resource_runner_core as core
import run_win_triad as v
import win32_native as win

ROLES=("candidate","beta","edge")
SEQUENCE=ROLES+tuple(reversed(ROLES))
FORMAT="dexerion-hosted-win-article-cpu-ram-v1"
FIXED_NS=60_000_000_000
SETTLE=4.0
TAB_SETTLE=.45
ENV={
    "GITHUB_ACTIONS":"true","GITHUB_REPOSITORY":"DarrelX4739/Dexerion_Source",
    "GITHUB_EVENT_NAME":"push","GITHUB_REF":"refs/heads/E-dev","GITHUB_RUN_ATTEMPT":"1",
    "RUNNER_ENVIRONMENT":"github-hosted","RUNNER_OS":"Windows","RUNNER_ARCH":"X64",
    "ImageOS":"win25-vs2026","ImageVersion":"20261207.335.1",
}
EXE={
    "candidate":"aa06808c875567d733d71f5d2b02824714f4d6085f9cb4a870cab4e4daf3af86",
    "beta":"cfc06c0ce417a2a4111a18ed84e542f2c6059c26e84fd8a8cf4681a509c7feb0",
    "edge":"a650903e4105d1524e5e71aa19a38879699a803e9393bb60be5a5238c5ed85bd",
}
ASAR={
    "candidate":"f7aca2ab9a81e6091772cddadc18c6f17da4d9fa7ddb02a51932de49a37520fa",
    "beta":"d44893a1c742324b96aa18380f27a9284054ddbd455f483ae5065137c0fadf5c",
}
ENGINE="a2ac3aaf0d57e88a493675d1589d36f93c244b2a5dba59849dd7e4b514a0ddf3"
VERSION="158.0.4370.61"
HEX64=re.compile(r"[0-9a-f]{64}\Z")
HOLD={"format":FORMAT,"state":"hold","reason":"article_run_unverified","gpu":None,
      "power":None,"score":None,"measurements":None}
REASONS=frozenset((
    "article_host_unverified","article_assets_unverified","article_route_unverified",
    "article_window_unverified","article_geometry_unverified","article_content_focus_unverified",
    "article_optical_schedule_unverified","article_native_optics_unverified",
    "article_optical_prequalification_held","article_timed_output_held",
    "article_retention_unverified","article_cpu_ram_window_unverified","article_run_deadline",
    "article_optical_reference_unverified",
))
FIELDS=frozenset(("ownedCpuMilliPercentagePointInterval","ownedPrivateResidentBytes","ownedLiveProcessesAtRamSample"))


def need(ok,reason):
    core.need(ok,reason)


def plain(path,*,directory=False):
    here=path.lstat()
    need(not (getattr(here,"st_file_attributes",0)&0x400)
         and (stat.S_ISDIR(here.st_mode) if directory else stat.S_ISREG(here.st_mode) and here.st_nlink==1),
         "article_assets_unverified")
    return here


def digest(path):
    before=plain(path)
    with path.open("rb") as stream:
        value=hashlib.file_digest(stream,"sha256").hexdigest()
    after=plain(path)
    need((before.st_size,before.st_mtime_ns,before.st_dev,before.st_ino)==
         (after.st_size,after.st_mtime_ns,after.st_dev,after.st_ino),"article_assets_unverified")
    return value


def reviewed_scope(env):
    need(os.name=="nt" and all(env.get(k)==value for k,value in ENV.items()),
         "article_host_unverified")
    run_id=env.get("GITHUB_RUN_ID","")
    need(re.fullmatch(r"[1-9][0-9]{0,20}",run_id),"article_host_unverified")
    base=Path(env["RUNNER_TEMP"]).resolve(strict=True)
    event=Path(env["GITHUB_EVENT_PATH"]).resolve(strict=True)
    need(event==base/"_github_workflow"/"event.json","article_host_unverified")
    event_raw=read_private(event,2**20,"article_host_unverified")
    push=json.loads(event_raw,object_pairs_hook=unique_pairs)
    need(type(push) is dict and type(push.get("repository")) is dict and
         push["repository"].get("private") is False and push.get("created") is False and
         push.get("forced") is False and push.get("ref")=="refs/heads/E-dev","article_host_unverified")
    area=base/("dex-article-native-"+run_id)
    need(Path(env["DX_SCOPE"]).resolve(strict=True)==area and area.resolve(strict=True)==area
         and Path(tempfile.gettempdir()).resolve(strict=True)==area,"article_host_unverified")
    plain(area,directory=True)
    return area

def reference_inputs(area,path,expected,env):
    """Read a same-job private optical reference, not produce or self-approve it."""
    reason="article_optical_reference_unverified"
    need(type(expected) is str and HEX64.fullmatch(expected) and
         path==area/"private-article-reference.json" and path.resolve(strict=True)==path,reason)
    raw=read_private(path,2**16,reason)
    record=json.loads(raw,object_pairs_hook=unique_pairs)
    required={"format","cohort","runnerRunId","runnerImage","source","rows","referenceSha256"}
    need(type(record) is dict and set(record)==required and
         record["format"]=="dexerion-article-same-job-optical-reference-v1" and
         record["cohort"]==f.REVIEW_COHORT and record["runnerRunId"]==env["GITHUB_RUN_ID"] and
         record["runnerImage"]==env["ImageVersion"] and
         record["source"]=="independent_native_article_content_control" and
         record["referenceSha256"]==expected,reason)
    rows=record["rows"]
    need(type(rows) is list and 1<=len(rows)<=25 and all(
         type(row) is list and len(row)==3 and type(row[0]) is int and 0<=row[0]<=4 and
         type(row[1]) is int and 0<=row[1]<=6500 and type(row[2]) is str and HEX64.fullmatch(row[2])
         for row in rows),reason)
    ref=tuple(map(tuple,rows))
    try:
        need(f.reference_sha256(ref)==expected,reason)
    except f.Hold:
        raise core.Hold(reason) from None
    return {"reviewed_reference":ref,"approved_reference_sha256":expected}


class Assets:
    def __init__(self,area,paths,edge_engine,env):
        need(type(paths) is dict and set(paths)==set(ROLES),"article_assets_unverified")
        self.images={}
        self.engine=Path(edge_engine)
        self._manifest_sha=env.get("DX_ARTICLE_RUNTIME_MANIFEST_SHA")
        need(type(self._manifest_sha) is str and HEX64.fullmatch(self._manifest_sha),
             "article_assets_unverified")
        for role,label in (("candidate","DFE4"),("beta","BETA"),("edge","EDGE")):
            chosen=Path(paths[role])
            need(chosen.is_absolute() and chosen.resolve(strict=True)==chosen
                 and chosen==Path(env["DX_"+label]),"article_assets_unverified")
            selected="edge" if role=="edge" else "dexerion"
            if role!="edge":
                need(chosen==area/label/"win-unpacked"/"Dexerion.exe","article_assets_unverified")
            else:
                need(chosen==area/"EDGE"/"Application"/"msedge.exe"
                     and self.engine==Path(env["DX_EDGE_ENGINE"])
                     and self.engine==chosen.parent/VERSION/"msedge.dll"
                     and self.engine.resolve(strict=True)==self.engine,"article_assets_unverified")
            spec=v.stable_binary(selected,chosen,VERSION if role=="edge" else "1.0.0")
            need(spec["sha256"]==EXE[role] and
                 (role=="edge" or spec["appAsarSha256"]==ASAR[role]),"article_assets_unverified")
            self.images[role]=spec
        from reviewed_runtime_custody import RuntimeCustody
        self._runtime=RuntimeCustody(area,{role:spec["path"] for role,spec in self.images.items()},
                                     self.engine,approved_manifest_sha256=self._manifest_sha)
        self.ensure()

    def verify_runtime(self,role=None):
        self._runtime.verify(role)
        return self._manifest_sha

    def ensure(self):
        for role,s in self.images.items():
            v.ensure_assets(s)
            need(digest(s["path"])==EXE[role] and (role=="edge" or digest(s["archive"])==ASAR[role]),
                 "article_assets_unverified")
        need(digest(self.engine)==ENGINE,"article_assets_unverified")


def checked_routes(urls):
    need(type(urls) is tuple and len(urls)==5,"article_route_unverified")
    previous=None
    for i,raw in enumerate(urls):
        need(type(raw) is str and len(raw)<110,"article_route_unverified")
        u=urlsplit(raw)
        m=f.PATH_PATTERN.fullmatch(u.path)
        need(u.scheme=="http" and u.hostname=="127.0.0.1" and type(u.port) is int and 0<u.port<=65535
             and u.netloc==f"127.0.0.1:{u.port}" and not(u.query or u.fragment)
             and raw==f"http://{u.netloc}{u.path}" and m and int(m[2])==i,
             "article_route_unverified")
        binding=(u.port,m[1])
        need(previous is None or previous==binding,"article_route_unverified")
        previous=binding
    return urls


def start_args(role,spec,profile):
    need(role in ROLES,"article_assets_unverified")
    # Do not set debug, GPU, extension, authentication or first-party test
    # switches; Windows CI ephemeral user only, no personal profile/install.
    args=[f"--user-data-dir={profile}"]
    if role=="edge":
        args.extend(("--no-first-run","--no-default-browser-check"))
    else:
        with (profile/"settings.json").open("x",encoding="utf-8") as stream:
            json.dump({"welcomeDaily":False,"whatsNewSeenVersion":spec["version"]},stream)
            stream.write("\n")
    return args


def foreground(job,hwnd):
    job.assert_foreground(hwnd)
    need(job.api.GetDpiForWindow(hwnd)==f.PHYSICAL_DPI,"article_window_unverified")


def key(job,hwnd,packets):
    foreground(job,hwnd)
    win._keys(job.api,packets)
    foreground(job,hwnd)


def chord(job,hwnd,code):
    key(job,hwnd,((0x11,0,0),(code,0,0),(code,0,2),(0x11,0,2)))


def navigate(job,hwnd,urls,i):
    checked_routes(urls)
    need(type(i) is int and 0<=i<5,"article_route_unverified")
    if i:
        chord(job,hwnd,0x54)
        time.sleep(.25)
    chord(job,hwnd,0x4c)
    time.sleep(.25)
    text=tuple(row for x in urls[i] for row in ((0,ord(x),4),(0,ord(x),6)))
    key(job,hwnd,text)
    key(job,hwnd,((0x0d,0,0),(0x0d,0,2)))


def raw_capture(job,hwnd):
    foreground(job,hwnd)
    raw=job.capture(hwnd)
    foreground(job,hwnd)
    return raw


def geometry(raw):
    """Find one full rectangular fixture by default physical corner positions."""
    need(type(raw) is bytes and len(raw)<=4096*2160*3+40,"article_geometry_unverified")
    m=re.match(rb"P6\n([1-9][0-9]{2,3}) ([1-9][0-9]{2,3})\n255\n",raw)
    need(m is not None,"article_geometry_unverified")
    w,h=map(int,m.groups())
    need(400<=w<=4096 and 400<=h<=2160 and len(raw)==m.end()+w*h*3,"article_geometry_unverified")
    a,b,c,d=(f._corners(raw,(w,h,m.end()),color) for color in f.CORNER)
    need(all(1<=len(q)<=4 for q in (a,b,c,d)),"article_geometry_unverified")
    choices=set()
    for x,y in a:
        for rx,ty in b:
            for lx,by in c:
                if (x,y)!=(lx,ty) or (rx,by) not in d:
                    continue
                ox,oy=x-f.INSET,y-f.INSET
                vw,vh=rx-x+2*f.INSET+f.EDGE,by-y+2*f.INSET+f.EDGE
                if 400<=vw<=w-ox and 400<=vh<=h-oy and ox>=0 and oy>=0:
                    choices.add((ox,oy,vw,vh))
    need(len(choices)==1,"article_geometry_unverified")
    return next(iter(choices))[2:]


def ready(test,*,timeout=10):
    deadline=time.perf_counter()+timeout
    while time.perf_counter()<deadline:
        try:
            result=test()
            if result is not None:
                return result
        except (core.Hold,f.Hold):
            pass
        time.sleep(.15)
    raise core.Hold("article_native_optics_unverified")


def see(job,hwnd,*,observe=None):
    raw=raw_capture(job,hwnd)
    found=f.from_native_ppm(raw)
    # This driver's first marker-only prototype is intentionally ineligible.
    # Authenticating the actual broad rendered content is an independent gate.
    value=getattr(found,"content_sha256",None)
    need(type(value) is str and HEX64.fullmatch(value),"article_native_optics_unverified")
    if observe is not None:
        observe(raw,found)
    return found


def by_slot(job,hwnd,slot,*,observe=None):
    if observe is not None:
        def matching(raw,result):
            if result.slot==slot:
                observe(raw,result)
        found=see(job,hwnd,observe=matching)
    else:
        found=see(job,hwnd)
    return found if found.slot==slot else None


def fit(job,hwnd,role):
    initial=ready(lambda:geometry(raw_capture(job,hwnd)))
    if initial!=f.VIEW:
        # Both Dexerion source lanes retain their known original placement;
        # only the existing OEM physical-chrome fit may correct its margin.
        need(role=="edge","article_geometry_unverified")
        w,h=job.outer(hwnd)
        actual=(w+f.VIEW[0]-initial[0],h+f.VIEW[1]-initial[1])
        need(900<=actual[0]<=1024 and 615<=actual[1]<=720,"article_geometry_unverified")
        job.resize(hwnd,*actual)
    pin=ready(lambda:by_slot(job,hwnd,0))
    need(pin.offset==0,"article_geometry_unverified")


def focus_content(job,hwnd,witness):
    """Only one inert physical point inside the already witnessed foreground fixture."""
    foreground(job,hwnd)
    need(type(witness) is f.Seen and witness.slot==f.FOREGROUND and witness.offset==0,
         "article_content_focus_unverified")
    need(see(job,hwnd)==witness,"article_content_focus_unverified")
    user=C.WinDLL("user32.dll",winmode=0x800)
    setpos=win._fn(user,"SetCursorPos",win.BOOL,win.I,win.I)
    getpos=win._fn(user,"GetCursorPos",win.BOOL,win.LP(win.POINT))
    window_at=win._fn(user,"WindowFromPoint",win.H,win.POINT)
    root_of=win._fn(user,"GetAncestor",win.H,win.H,win.U)
    api=job.api
    with win.desktop(api) as (screen,work):
        origin=win.POINT()
        need(api.ClientToScreen(hwnd,C.byref(origin)),"article_content_focus_unverified")
        # Fixture is script-free, and the inert point is in blank left
        # margin, away from corner indicators and scrollbars.
        x,y=origin.x+witness.page_origin[0]+64,origin.y+witness.page_origin[1]+112
        need(win.norm_rect((x,y,1,1),screen)==(x,y,1,1) and
             win.norm_rect((x,y,1,1),work)==(x,y,1,1),"article_content_focus_unverified")
        hit=window_at(win.POINT(x,y))
        need(bool(hit) and root_of(hit,2)==hwnd and setpos(x,y),"article_content_focus_unverified")
        foreground(job,hwnd)
        here=win.POINT()
        need(getpos(C.byref(here)) and (here.x,here.y)==(x,y)
             and root_of(window_at(win.POINT(x,y)),2)==hwnd,"article_content_focus_unverified")
        packets=(win.Packet*2)()
        packets[0].body.mouse=win.Mouse(0,0,0,2,0,0)
        packets[1].body.mouse=win.Mouse(0,0,0,4,0,0)
        need(api.SendInput(2,packets,C.sizeof(win.Packet))==2,"article_content_focus_unverified")
    foreground(job,hwnd)


def sweep(job,hwnd,*,observe=None):
    rows=[]
    for i in range(5):
        chord(job,hwnd,0x09)
        if observe is None:
            x=ready(lambda:by_slot(job,hwnd,i))
        else:
            x=ready(lambda:by_slot(job,hwnd,i,observe=observe))
        rows.append(x)
        time.sleep(TAB_SETTLE)
    return tuple(rows)


def wait_for(job,hwnd,due,*,clock,sleep):
    while True:
        now=clock()
        if now>=due:
            return now
        sleep(min(due-now,core.POLL_NS)/1e9)
        need(clock()>now,"article_optical_schedule_unverified")
        foreground(job,hwnd)


def timed(job,hwnd,before,*,measuring,clock=time.perf_counter_ns,sleep=time.sleep,observe=None):
    need(observe is None or measuring is False,"article_optical_reference_unverified")
    foreground(job,hwnd)
    first=job.cpu_sample() if measuring else None
    start=first["right_ns"] if measuring else clock()
    rows=[]
    for i,(key_ms,code,probe_ms) in enumerate(f.ACTIONS):
        target=start+key_ms*1_000_000
        wait_for(job,hwnd,target,clock=clock,sleep=sleep)
        foreground(job,hwnd)
        a=clock()
        need(0<=a-target<=f.INPUT_SLOP_MS*1_000_000,"article_optical_schedule_unverified")
        key(job,hwnd,((code,0,1),(code,0,3)))
        need(a<=clock()<=target+f.INPUT_SLOP_MS*1_000_000,"article_optical_schedule_unverified")
        wanted=start+probe_ms*1_000_000
        wait_for(job,hwnd,wanted,clock=clock,sleep=sleep)
        p=clock()
        need(0<=p-wanted<=f.PROBE_SLOP_MS*1_000_000,"article_optical_schedule_unverified")
        output=see(job,hwnd) if observe is None else see(job,hwnd,observe=observe)
        need(output.slot==f.FOREGROUND and output.page_origin==before.page_origin and
             p<=clock()<=wanted+f.PROBE_SLOP_MS*1_000_000,"article_native_optics_unverified")
        rows.append(f.Step(i,code,(a-start)//1_000_000,(p-start)//1_000_000,output))
    wait_for(job,hwnd,start+FIXED_NS,clock=clock,sleep=sleep)
    foreground(job,hwnd)
    measurement=None
    if measuring:
        last=job.cpu_sample()
        ram=job.memory_sample()  # Immediate owned query, no optical work before RAM.
        try:
            measurement=core.bound(first,last,ram)
        except core.Hold:
            raise core.Hold("article_cpu_ram_window_unverified") from None
    end=see(job,hwnd)
    return (before,tuple(rows),end),measurement


def drive_arm(role,spec,private_area,*,measuring,observe=None):
    need(observe is None or (role=="beta" and measuring is False),"article_optical_reference_unverified")
    with tempfile.TemporaryDirectory(dir=private_area,prefix="article-clean-") as p, f.serve_pinned() as (ledger,urls):
        checked_routes(urls)
        args=start_args(role,spec,Path(p))
        with win.OwnedJob(spec["path"],args,spec["path"].parent) as job:
            hwnd=job.window(timeout=30)
            job.activate(hwnd,width=960,height=680)
            time.sleep(1.25)
            navigate(job,hwnd,urls,0)
            fit(job,hwnd,role)
            for i in range(1,5):
                navigate(job,hwnd,urls,i)
                ready(lambda:by_slot(job,hwnd,i))
            before=sweep(job,hwnd) if observe is None else sweep(job,hwnd,observe=observe)
            focus_content(job,hwnd,before[-1])
            time.sleep(SETTLE)
            q.unique_window(job,hwnd)
            start=see(job,hwnd)
            need(start==before[-1],"article_content_focus_unverified")
            ledger.advance("timed")
            if observe is None:
                trace,raw=timed(job,hwnd,start,measuring=measuring)
            else:
                trace,raw=timed(job,hwnd,start,measuring=False,observe=observe)
            ledger.advance("verify")
            after=sweep(job,hwnd)
            q.unique_window(job,hwnd)
            need(see(job,hwnd)==trace[2],"article_retention_unverified")
            ledger.advance("done")
            job.close(hwnd)
    # Only after Job + HTTP listener/handler drain, never before Browser close.
    return before,after,ledger.finish(),trace,raw


def arm(role,spec,private_area,*,expected_digest,reference):
    before,after,delivered,trace,raw=drive_arm(role,spec,private_area,measuring=expected_digest is not None)
    try:
        f.retention_visible(before,after,delivered,trace[2],**reference)
        if expected_digest is not None:
            f.check_against_frozen(*trace,expected_digest,cohort=f.REVIEW_COHORT,**reference)
    except f.Hold:
        raise core.Hold("article_timed_output_held" if expected_digest else "article_retention_unverified") from None
    return trace,raw


def conduct(assets,private_area,reference,*,run_arm=arm,clock=time.perf_counter_ns):
    need(tuple(f.REVIEW_ROLES)==ROLES,"article_optical_prequalification_held")
    need(type(reference) is dict and set(reference)=={"reviewed_reference","approved_reference_sha256"}
         and type(reference["reviewed_reference"]) is tuple and len(reference["reviewed_reference"])>0
         and type(reference["approved_reference_sha256"]) is str and HEX64.fullmatch(reference["approved_reference_sha256"]),
         "article_optical_reference_unverified")
    try:
        need(f.reference_sha256(reference["reviewed_reference"])==reference["approved_reference_sha256"],
             "article_optical_reference_unverified")
    except f.Hold:
        raise core.Hold("article_optical_reference_unverified") from None
    # Optical-only qualification for each exact browser, not raw timings or
    # values selected after looking at performance. Independent fresh jobs.
    prequal={}
    stop=clock()+900_000_000_000
    if run_arm is arm:
        need(type(assets) is Assets,"article_assets_unverified")
    def run(role,expected):
        need(clock()+95_000_000_000<stop,"article_run_deadline")
        assets.ensure()
        if type(assets) is Assets:
            assets.verify_runtime(role)
        result=run_arm(role,assets.images[role],private_area,expected_digest=expected,reference=reference)
        assets.ensure()
        if type(assets) is Assets:
            assets.verify_runtime(role)
        return result
    for role in ROLES:
        trace,empty=run(role,None)
        need(empty is None,"article_optical_prequalification_held")
        prequal[role]=trace
    try:
        frozen=f.lock_prequalification(prequal,cohort=f.REVIEW_COHORT,**reference)
        stamp=frozen["expectedTraceSha256"]
    except f.Hold:
        raise core.Hold("article_optical_prequalification_held") from None
    data={r:[] for r in ROLES}
    for role in SEQUENCE:
        trace,raw=run(role,stamp)
        # Defense in depth for the exact visible trace in each timed arm.
        try:
            f.check_against_frozen(*trace,stamp,cohort=f.REVIEW_COHORT,**reference)
        except f.Hold:
            raise core.Hold("article_timed_output_held") from None
        data[role].append(raw)
    return receipt(data,stamp,reference["approved_reference_sha256"])


def receipt(data,stamp,reference_stamp):
    need(type(stamp) is str and HEX64.fullmatch(stamp) and
         type(reference_stamp) is str and HEX64.fullmatch(reference_stamp) and
         type(data) is dict and set(data)==set(ROLES)
         and all(type(data[r]) is list and len(data[r])==2 for r in ROLES),"article_run_unverified")
    for role in ROLES:
        for s in data[role]:
            need(type(s) is dict and set(s)==FIELDS,"article_run_unverified")
            span=s["ownedCpuMilliPercentagePointInterval"]
            ram=s["ownedPrivateResidentBytes"]
            count=s["ownedLiveProcessesAtRamSample"]
            need(type(span) is list and len(span)==2 and all(type(x) is int for x in span)
                 and 0<=span[0]<=span[1]<=102_400_000 and type(ram) is int and 0<ram<=2**44
                 and type(count) is int and 0<count<=4096,"article_run_unverified")
    return {"format":FORMAT,"state":"matched_hosted_cpu_ram_diagnostic_only",
            "workload":"one_script_free_article_four_other_visible_fixture_documents",
            "sequence":list(SEQUENCE),"prequalificationMode":"native_optical_only_before_sampling",
            "opticalTraceSha256":stamp,"independentContentReferenceSha256":reference_stamp,
            "sameDocumentInstanceVerified":False,
            "continuousBackgroundLivenessVerified":False,"gpu":None,"power":None,"score":None,
            "cpuUnit":"milli-percentage-points of one logical core","ramUnit":"native private resident bytes",
            "measurements":data}


def unique_pairs(pairs):
    out={}
    for key,val in pairs:
        need(key not in out,"article_run_unverified")
        out[key]=val
    return out


def read_private(path,max_bytes,reason):
    try:
        before=plain(path)
        need(0<before.st_size<=max_bytes,reason)
        with path.open("rb") as stream:
            raw=stream.read(max_bytes+1)
        after=plain(path)
        need(0<len(raw)==before.st_size<=max_bytes and
             (before.st_size,before.st_mtime_ns,before.st_dev,before.st_ino)==
             (after.st_size,after.st_mtime_ns,after.st_dev,after.st_ino),reason)
        return raw
    except (OSError,core.Hold):
        raise core.Hold(reason) from None


def projected(path,code,*,env=None):
    try:
        chosen_env=os.environ if env is None else env
        area=reviewed_scope(chosen_env)
        need(path==area/"private-article-measurement.json" and
             path.resolve(strict=True)==path and type(code) is int and code in (0,1),
             "article_run_unverified")
        raw=read_private(path,8192,"article_run_unverified")
        result=json.loads(raw,object_pairs_hook=unique_pairs)
        if code==1:
            why=result.get("reason")
            safe={**HOLD,"reason":why if type(why) is str and why in REASONS else HOLD["reason"]}
            need(result==safe,"article_run_unverified")
            return safe,1
        exact=receipt(result.get("measurements"),result.get("opticalTraceSha256"),
                      result.get("independentContentReferenceSha256"))
        need(exact["independentContentReferenceSha256"]==chosen_env.get("DX_ARTICLE_REFERENCE_SHA")
             and result==exact and all(result[k] is exact[k] for k in
             ("sameDocumentInstanceVerified","continuousBackgroundLivenessVerified","gpu","power","score")),
             "article_run_unverified")
        return exact,0
    except Exception:
        return dict(HOLD),1


def main(argv=None):
    argv=sys.argv[1:] if argv is None else argv
    if argv and argv[0]=="--project":
        try:
            need(len(argv)==3 and argv[2] in ("0","1"),"article_run_unverified")
            payload,rc=projected(Path(argv[1]),int(argv[2]))
        except Exception:
            payload,rc=dict(HOLD),1
        print("DEX_ARTICLE_CPU_RAM "+json.dumps(payload,separators=(",",":"),allow_nan=False))
        return rc
    class Parser(argparse.ArgumentParser):
        def error(self,_message):
            raise core.Hold("article_run_unverified")
    try:
        p=Parser(allow_abbrev=False)
        for r in (*ROLES,"edge-engine","receipt","optical-reference","approved-reference-sha256"):
            p.add_argument("--"+r,required=True)
        opt=p.parse_args(argv)
        root=reviewed_scope(os.environ)
        out=Path(opt.receipt)
        need(out==root/"private-article-measurement.json" and not out.exists() and not out.is_symlink(),
             "article_host_unverified")
    except Exception:
        return 1
    try:
        # No desktop, owned browser or metric start before a pre-approved
        # independent native content reference for this same run can be cited.
        try:
            need(os.environ.get("DX_ARTICLE_REFERENCE_SHA")==opt.approved_reference_sha256,
                 "article_optical_reference_unverified")
            reference=reference_inputs(root,Path(opt.optical_reference),opt.approved_reference_sha256,os.environ)
        except Exception:
            raise core.Hold("article_optical_reference_unverified") from None
        assets=Assets(root,{r:getattr(opt,r) for r in ROLES},opt.edge_engine,os.environ)
        control=v.host_controls(win)
        need(control["interactiveDefaultDesktop"] is True and control["nativeRgbWitness"] is True and
             control["bornExitedChildCredited"] is True and control["screenPx"]==[1024,768] and
             control["workPx"]==[1024,720],"article_host_unverified")
        payload=conduct(assets,root,reference)
        rc=0
    except Exception as err:
        why=err.args[0] if type(err) is core.Hold and len(err.args)==1 and type(err.args[0]) is str else None
        payload,rc={**HOLD,"reason":why if why in REASONS else HOLD["reason"]},1
    try:
        v.private_receipt(out,payload)
    except Exception:
        return 1
    return rc


if __name__=="__main__":
    raise SystemExit(main())
