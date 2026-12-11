#!/usr/bin/env python3
"""One repeatable quiet-tab CPU/RAM lane, for qualified private Linux cloud desktops."""
from __future__ import annotations
import argparse
import hashlib
import importlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

from score import Hold, LANE, ROLES

HXR = re.compile(r"[0-9a-f]{64}\Z")
VER = re.compile(r"[0-9]+(?:\.[0-9]+){2,3}\Z")
SOURCE = re.compile(r"[0-9a-f]{40}\Z")
LEAVES = dict(dexerion="dexerion", edge="msedge", chrome="chrome")
DENIED_ENV = ("ELECTRON_DISABLE_SANDBOX", "ELECTRON_RUN_AS_NODE", "LD_PRELOAD", "LD_LIBRARY_PATH",
              "CHROME_DEVEL_SANDBOX", "WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS")
DEPS = ("xdotool", "xdpyinfo", "xprop", "stdbuf", "import")
NOMINAL_SECONDS = 15.0
SETTLE_SECONDS = 13.0
WINDOW = (1280, 900)

def digest(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()

def require(condition, message):
    if not condition:
        raise Hold(message)

def absolute(s, what):
    require(isinstance(s, str) and Path(s).is_absolute(), f"{what} must use an absolute path")
    return Path(s)

def pin(path, sha, what, elf=False):
    require(isinstance(sha, str) and HXR.fullmatch(sha), f"{what}: expected pinned SHA-256")
    require(path.is_file() and not path.is_symlink(), f"{what}: absent or indirect path")
    if elf:
        require(os.access(path,os.X_OK),f"{what}: not executable")
        with path.open("rb") as f:
            head=f.read(20)
        require(len(head)==20 and head[:6]==b"\x7fELF\x02\x01" and head[18:20]==b"\x3e\x00",f"{what}: not a direct Linux x64 ELF")
    require(digest(path)==sha, f"{what}: checksum mismatch")

def config_file(path):
    d=json.loads(path.read_text())
    require(isinstance(d,dict) and set(d)=={"lane","source","display","cgroup_parent","binaries"}
            and d.get("lane")==LANE,"wrong plan format or lane")
    require(type(d["source"]) is str and SOURCE.fullmatch(d["source"]),"pin the exact Dexerion source")
    require(type(d["display"]) is str and re.fullmatch(r":[0-9]+(?:\.0)?",d["display"]),"expected dedicated local X11 display")
    c=absolute(d["cgroup_parent"],"measurement parent")
    require(c != Path("/sys/fs/cgroup") and c.is_relative_to("/sys/fs/cgroup"),"dedicated cgroup v2 parent required")
    require(isinstance(d["binaries"],dict) and set(d["binaries"])==set(ROLES),"exactly three browser roles required")
    for role,spec in d["binaries"].items():
        fields={"path","sha256","version","provenance"}
        if role=="dexerion":
            fields|={"app_asar","app_asar_sha256"}
        require(isinstance(spec,dict) and set(spec)==fields,f"{role}: invalid identity manifest")
        p=absolute(spec["path"],role)
        require(isinstance(spec["sha256"],str) and HXR.fullmatch(spec["sha256"]),f"{role}: exact executable checksum required")
        require(p.name==LEAVES[role],f"{role}: wrong executable name (no Chromium substitutes)")
        require(isinstance(spec["version"],str) and VER.fullmatch(spec["version"]),f"{role}: exact version required")
        require(isinstance(spec["provenance"],str) and 8 < len(spec["provenance"]) < 300,f"{role}: verified source/package provenance required")
        if role=="dexerion":
            require(absolute(spec["app_asar"],"archive")==p.parent/"resources"/"app.asar","Dexerion archive is not beside the target application")
    return d

def import_gate(name):
    try:
        return importlib.import_module(name)
    except ImportError as e:
        raise Hold(f"missing runnable adapter: {name}") from e

def diagnostics(d, live=False):
    problems=[]
    if sys.platform!="linux" or os.geteuid()==0: problems.append("non-root Linux worker required")
    if any(os.environ.get(k) for k in DENIED_ENV) or any(k.startswith("DEX_E_DEV_") and v for k,v in os.environ.items()):
        problems.append("unsupported environment override or experiment flags")
    if os.environ.get("DISPLAY")!=d["display"]: problems.append("matching isolated X11 display is not configured")
    authority=os.environ.get("XAUTHORITY")
    if not authority or not Path(authority).is_absolute() or not Path(authority).is_file(): problems.append("isolated display access receipt is missing")
    if not Path("/sys/fs/cgroup/cgroup.controllers").is_file(): problems.append("cgroup v2 mount is not available")
    c=Path(d["cgroup_parent"])
    if not c.is_dir() or not os.access(c, os.W_OK): problems.append("dedicated writable cgroup delegation is unavailable")
    for cmd in DEPS:
        if not shutil.which(cmd): problems.append(f"missing {cmd} for ordinary visible input/capture")
    seen=set()
    for role,spec in d["binaries"].items():
        p=Path(spec["path"])
        try:
            if (str(p.resolve()) in seen or spec["sha256"] in seen):
                raise Hold(f"{role}: duplicate executable identity")
            pin(p,spec["sha256"],role,True)
            seen.update((str(p.resolve()),spec["sha256"]))
            if role=="dexerion":
                pin(Path(spec["app_asar"]),spec["app_asar_sha256"],"Dexerion app archive")
        except (OSError, Hold) as e: problems.append(str(e))
    if live and not problems:
        for adapter in ("visual_preflight","collectors.linux_owned_cgroup"):
            try: import_gate(adapter)
            except Hold as e: problems.append(str(e))
    return problems

def role_asset(d,role):
    a=d["binaries"][role]
    s=role+"\0"+a["version"]+"\0"+a["sha256"]+"\0"+a.get("app_asar_sha256","")
    return hashlib.sha256(s.encode()).hexdigest()

def invoke(args, *, as_bytes=False, deadline=7):
    try:
        p=subprocess.run(args,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,
                         check=True,timeout=deadline)
        return p.stdout if as_bytes else p.stdout.decode(errors="strict").strip()
    except (subprocess.SubprocessError,OSError,ValueError) as e:
        raise Hold(f"native input/capture failed: {args[0]} {args[1]}") from e

def xt(*args):
    return invoke(["xdotool", *map(str,args)])

def active():
    return xt("getactivewindow")

def win_pid(window):
    result=xt("getwindowpid",window)
    require(result.isdecimal(),"window owner missing")
    return int(result)

def owns(scope, pid):
    scope.group.owned_alive()
    return pid in scope.group.members() and scope.group.generation(pid) > 0

def ready_window(scope, app):
    end=time.monotonic()+45
    while time.monotonic()<end:
        require(app.poll() is None,"browser exited before showing a window")
        try:
            raw=xt("search","--onlyvisible","--pid",app.pid)
            visible=[]
            for w in raw.splitlines():
                if not w.isdecimal() or not owns(scope,win_pid(w)): continue
                g=xt("getwindowgeometry","--shell",w)
                if re.search(r"(?m)^WIDTH=([89]\d\d|[1-9]\d{3,})$",g) and re.search(r"(?m)^HEIGHT=([6-9]\d\d|[1-9]\d{3,})$",g):
                    visible.append(w)
            if len(visible)==1: return visible[0]
        except Hold:
            pass
        time.sleep(.15)
    raise Hold("no unique sufficiently large window owned by monitored browser")

def capture(scope,window):
    require(active()==window and owns(scope,win_pid(window)),"foreground moved away from owned browser")
    image=invoke(["import","-window","root","-depth","8","ppm:-"],as_bytes=True,deadline=8)
    require(3000 < len(image) < 30_000_000,"capture empty or outside fixed lane")
    return image

def browser_args(role, spec, profile):
    args=[spec["path"],f"--user-data-dir={profile}","--ozone-platform=x11"]
    if role=="dexerion":
        (profile/"settings.json").write_text(json.dumps({"welcomeDaily":False,"whatsNewSeenVersion":spec["version"]})+"\n")
    else:
        args.extend(("--no-first-run","--no-default-browser-check","about:blank"))
    return args

def navigate(scope, window, role, url):
    require(url.startswith("http://127.0.0.1:") and active()==window and owns(scope,win_pid(window)),
            "navigation is not scoped to the owned window and local fixture")
    xt("key","--clearmodifiers","ctrl+l")
    if role=="dexerion":
        # The app menu relays focus-url asynchronously to the trusted shell.
        time.sleep(.2)
    require(active()==window and owns(scope,win_pid(window)),"window changed before typing")
    xt("type","--clearmodifiers","--delay",2,url)
    require(active()==window and owns(scope,win_pid(window)),"window changed before navigation")
    xt("key","--clearmodifiers","Return")
    # Keep pointer beyond fixture's centered marker with no chrome hover.
    xt("mousemove","--window",window,1240,845)

def match_identity(d,role):
    a=d["binaries"][role]
    pin(Path(a["path"]),a["sha256"],role)
    if role=="dexerion":
        pin(Path(a["app_asar"]),a["app_asar_sha256"],"Dexerion app archive")

def atomic_json(path,d):
    with tempfile.NamedTemporaryFile(mode="w",encoding="utf-8",dir=path.parent,delete=False) as writer:
        tmp=Path(writer.name)
        json.dump(d,writer,indent=2,allow_nan=False)
        writer.write("\n")
    tmp.replace(path)

def execute(d, out, smoke=False):
    bad=diagnostics(d,live=True)
    require(not bad,"; ".join(bad))
    from runtime_adapter import perform
    return perform(d,out,smoke=smoke)

def main(argv=None):
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("mode",choices=("doctor","smoke","run","diagnose"))
    p.add_argument("--config",required=True,type=Path)
    p.add_argument("--out",type=Path)
    p.add_argument("--confirm-isolated-display",action="store_true")
    args=p.parse_args(argv)
    try:
        d=config_file(args.config)
        if args.mode=="doctor":
            bad=diagnostics(d,live=True)
            print(json.dumps({"lane":LANE,"status":"HOLD" if bad else "READY_TO_PROBE",
                              "reasons":bad,"browser_runs":0,"metrics":None},indent=2))
            return 2 if bad else 0
        require(args.confirm_isolated_display,"run requires the operator to identify a private disposable display")
        require(args.out is not None and args.out.is_absolute(),"choose a fresh absolute output directory")
        if args.mode=="diagnose":
            require(shutil.which("xwininfo"),"xwininfo unavailable")
            require(not diagnostics(d,live=True),"diagnostic host validation refused")
            from runtime_adapter import perform_diagnostic
            return 0 if perform_diagnostic(d,args.out)["status"]=="DIAGNOSTIC_ONLY" else 2
        execute(d,args.out,smoke=args.mode=="smoke")
        return 0
    except (Hold,OSError,ValueError) as e:
        reason = "diagnostic_inputs_or_host_refused" if args.mode=="diagnose" else str(e)
        print(json.dumps({"lane":LANE,"status":"HOLD","reason":reason,"metrics":None},indent=2))
        return 2
if __name__=="__main__": sys.exit(main())
