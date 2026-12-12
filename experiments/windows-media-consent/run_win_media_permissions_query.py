"""Three normal, owned browser launches; passive permissions only, no control protocol."""
from __future__ import annotations

import argparse
import base64
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import socket
import struct
import threading
import tempfile
import time
import types

NATIVE_BLOB="f7d7692bc0e1b425817a7d5bcecfb0c32ff4a43b"
NATIVE_SHA="1614d85e0b31cb27d4092cf4311a6bc8160667e69598747419936eb4e5ee6753"
ROLES=("beta","edge","chrome")
PINS={
    "beta":"f85deacab8fbe16c0d23c535b7f8117f840c658065c30585bc47b2b840b14f03",
    "edge":"a650903e4105d1524e5e71aa19a38879699a803e9393bb60be5a5238c5ed85bd",
    "chrome":"b0e30c8a3b531dee8f5688da8dac56c8d3beef311d45ad4f304830f47dfc6ce7",
}
STATES=frozenset(("denied","prompt","granted","unsupported","failed"))
STAGES=frozenset(("unsupported_host","runtime_identity_unverified","desktop_unverified","fixture_unverified",
                 "fixture_delivery_unverified","fixture_ready_unverified","owned_foreground_unverified",
                 "document_unverified","cleanup_unverified"))
PAGE="/permissions"
GATE="/permissions-ready"
SUBMIT="/permissions-observed"
SCRIPT=br"""'use strict';
(async () => {
  const arm=location.hash.slice(1);
  if(!/^[0-9a-f]{32}$/.test(arm))return;
  const stamp=Math.round(performance.timeOrigin*1000);
  const fixedHref=location.href;
  const current=()=>Number.isSafeInteger(stamp)&&stamp>0&&Math.round(performance.timeOrigin*1000)===stamp&&
    location.href===fixedHref&&location.pathname==='/permissions'&&location.protocol==='http:'&&
    location.hostname==='127.0.0.1'&&self===top&&isSecureContext&&document.hasFocus()&&
    document.visibilityState==='visible'&&document.readyState==='complete'&&
    navigator.userActivation?.isActive===false&&navigator.userActivation?.hasBeenActive===false;
  const policy=()=>{
    const active=document.permissionsPolicy||document.featurePolicy;
    return typeof active?.allowsFeature==='function'&&active.allowsFeature('microphone')&&active.allowsFeature('camera');
  };
  // Let the document finish its normal load. Never focus it or create a gesture.
  if(document.readyState!=='complete'){
    await new Promise(resolve=>addEventListener('load',resolve,{once:true}));
    await Promise.resolve();
  }
  const deadline=performance.now()+1300;
  while(!current()&&performance.now()<deadline)await new Promise(resolve=>setTimeout(resolve,35));
  if(!current()||!policy())return;
  const headers={'X-Dex-Arm':arm,'X-Dex-Doc':String(stamp)};
  const gate=await fetch('/permissions-ready',{method:'GET',mode:'same-origin',credentials:'omit',cache:'no-store',headers});
  if(gate.status!==204||!current()||!policy())return;
  async function query(name){
    if(typeof navigator.permissions?.query!=='function')return 'unsupported';
    try{
      const result=await navigator.permissions.query({name});
      const value=result?.state;
      return ['denied','prompt','granted'].includes(value)?value:'failed';
    }catch(e){return ['TypeError','NotSupportedError'].includes(e?.name)?'unsupported':'failed';}
  }
  const [microphone,camera]=await Promise.all([query('microphone'),query('camera')]);
  if(!current()||!policy())return;
  await fetch('/permissions-observed',{method:'POST',mode:'same-origin',credentials:'omit',cache:'no-store',
    headers:{...headers,'Content-Type':'text/plain'},body:microphone+'\n'+camera});
})().catch(()=>{});
"""
DOC=b"<!doctype html><html lang=en><meta charset=utf-8><title>Passive permission observation</title><h1>Passive permission observation</h1><script>"+SCRIPT+b"</script></html>"
CSP="default-src 'none'; script-src 'sha256-"+base64.b64encode(hashlib.sha256(SCRIPT).digest()).decode("ascii") +     "'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
DOC_SHA="14b83eb9ddb203fa885525578d195061c44c490754a609fa279693b443b22740"
MAX_BODY=32


class Hold(Exception):
    pass


def need(x,stage):
    if not x:
        raise Hold(stage)
    return x


def reason(error,fallback):
    return error.args[0] if isinstance(error,Hold) and error.args and error.args[0] in STAGES else fallback


def blank():
    return {"microphone":"not_checked","camera":"not_checked"}


def case(role,stage="not_attempted"):
    return {"role":role,"stage":stage,"owned":False,"document":False,"cleanup":False,"permissions":blank()}


def result(rows,stage=None):
    unsuccessful=next((r for r in rows if r["stage"]=="cleanup_unverified"),None)
    if unsuccessful is None:
        unsuccessful=next((r for r in rows if r["stage"] not in ("complete","not_attempted")),None)
    if stage is None and unsuccessful is None and len(rows)==3 and all(r["stage"]=="complete" for r in rows):
        return {"status":"OBSERVED","stage":"complete","cases":rows}
    return {"status":"HOLD","stage":stage or (unsuccessful["stage"] if unsuccessful else "unsupported_host"),"cases":rows}


def load_native():
    here=Path(__file__).with_name("win32_native.py")
    with here.open("rb") as src:
        raw=src.read(65537)
    need(len(raw)<=65536 and hashlib.sha256(raw).hexdigest()==NATIVE_SHA and
         hashlib.sha1(b"blob "+str(len(raw)).encode("ascii")+b"\0"+raw,
                      usedforsecurity=False).hexdigest()==NATIVE_BLOB,"runtime_identity_unverified")
    mod=types.ModuleType("_pinned_dex_owned_job")
    mod.__file__=str(here)
    exec(compile(raw,mod.__file__,"exec"),mod.__dict__)
    return mod


def identity(path):
    st=path.stat()
    return st.st_dev,st.st_ino,st.st_size,st.st_mtime_ns


def binary(path,role):
    before=identity(path)
    need(path.is_file() and 0<before[2]<400*1024*1024,"runtime_identity_unverified")
    with path.open("rb") as file:
        sha=hashlib.file_digest(file,"sha256").hexdigest()
    need(sha==PINS[role] and before==identity(path),"runtime_identity_unverified")
    return before


def host():
    return os.name=="nt" and struct.calcsize("P")==8 and os.environ.get("PROCESSOR_ARCHITECTURE")=="AMD64" and            os.environ.get("GITHUB_ACTIONS")=="true" and os.environ.get("GITHUB_REF")=="refs/heads/E-dev" and            os.environ.get("ImageOS")=="win25-vs2026" and os.environ.get("ImageVersion")=="20261207.335.1"


def token_ok(value):
    return type(value) is str and re.fullmatch(r"[0-9a-f]{32}",value) is not None


def stamp_ok(value):
    return type(value) is str and re.fullmatch(r"[1-9][0-9]{0,15}",value) is not None and int(value)<=9007199254740991


def parse(raw):
    if not raw or len(raw)>MAX_BODY:
        return None
    try:
        parts=raw.decode("ascii").split("\n")
    except UnicodeError:
        return None
    if len(parts)!=2 or any(state not in STATES for state in parts):
        return None
    return {"microphone":parts[0],"camera":parts[1]}


class Arm:
    def __init__(self,nonce):
        self.nonce=nonce
        self.lock=threading.Lock()
        self.changed=threading.Event()
        self.delivery=threading.Event()
        self.gate=threading.Event()
        self.closed=False
        self.started=self.delivered=self.tainted=self.released=False
        self.doc=None
        self.pair=None

    def page_begin(self):
        with self.lock:
            if self.closed or self.started:
                if not self.closed:
                    self.tainted=True
                    self.changed.set()
                return False
            self.started=True
            return True

    def page_end(self):
        with self.lock:
            if not self.closed:
                self.delivered=True
                self.delivery.set()
                self.changed.set()

    def authenticate(self,nonce,doc):
        return token_ok(nonce) and secrets.compare_digest(nonce,self.nonce) and stamp_ok(doc)

    def ready(self,nonce,doc):
        with self.lock:
            if self.closed or self.tainted or not self.delivered or not self.authenticate(nonce,doc):
                return False
            if self.doc is not None:
                self.tainted=True
                self.changed.set()
                return False
            self.doc=doc
            self.changed.set()
            return True

    def await_delivery(self,nonce,doc):
        # A legitimate one-shot page may fetch immediately after body flush,
        # before that request thread publishes its matching completed GET.
        # Never wait on any unadmitted source, nonce, stamp or path.
        with self.lock:
            if self.closed or self.tainted or not self.started or not self.authenticate(nonce,doc):
                return False
            if self.delivered:
                return True
        if not self.delivery.wait(.35):
            return False
        with self.lock:
            return self.delivered and not self.closed and not self.tainted

    def release(self):
        with self.lock:
            if self.closed or self.tainted or not self.delivered or self.doc is None or self.released:
                return False
            self.released=True
            self.gate.set()
            return True

    def gate_released(self):
        with self.lock:
            return self.released and not self.closed and not self.tainted

    def submit(self,nonce,doc,pair):
        with self.lock:
            if self.closed or not self.released or self.tainted or not pair or                not self.authenticate(nonce,doc) or self.doc!=doc:
                return False
            if self.pair is not None:
                self.tainted=True
                self.changed.set()
                return False
            self.pair=dict(pair)
            self.changed.set()
            return True

    def state(self):
        with self.lock:
            return self.delivered,self.doc is not None,self.tainted,None if self.pair is None else dict(self.pair)

    def shut(self):
        with self.lock:
            self.closed=True
            self.delivery.set()
            self.gate.set()
            self.changed.set()


class Fixture:
    def __init__(self):
        need(hashlib.sha256(DOC).hexdigest()==DOC_SHA,"fixture_unverified")
        self.scope_lock=threading.Lock()
        self.conns=set()
        self.active=None
        state=self
        class Handler(BaseHTTPRequestHandler):
            def log_message(self,*_): pass
            def setup(self):
                self.request.settimeout(2)
                super().setup()
                with state.scope_lock:
                    state.conns.add(self.connection)
            def finish(self):
                try:
                    super().finish()
                finally:
                    with state.scope_lock:
                        state.conns.discard(self.connection)
            def send_state(self,code,data=None):
                self.send_response(code)
                self.send_header("Cache-Control","no-store")
                self.send_header("Content-Length",str(len(data) if data else 0))
                self.send_header("X-Content-Type-Options","nosniff")
                if data is not None:
                    self.send_header("Content-Type","text/html; charset=utf-8")
                    self.send_header("Content-Security-Policy",CSP)
                self.end_headers()
                if data is not None:
                    self.wfile.write(data)
                self.wfile.flush()
            def scope(self):
                if self.headers.get_all("Host")!=[state.host] or self.client_address[0]!="127.0.0.1":
                    return None
                with state.scope_lock:
                    return state.active
            def auth(self,post=False):
                h=self.headers
                if h.get_all("Sec-Fetch-Site")!=["same-origin"] or h.get_all("Sec-Fetch-Mode")!=["same-origin"]:
                    return None
                origin=h.get_all("Origin")
                if origin!=[state.origin] and (post or origin is not None):
                    return None
                arms=h.get_all("X-Dex-Arm") or []
                docs=h.get_all("X-Dex-Doc") or []
                return (arms[0],docs[0]) if len(arms)==len(docs)==1 else None
            def do_GET(self):
                arm=self.scope()
                if arm is None:
                    return self.send_state(404)
                if self.path==PAGE and self.headers.get_all("Sec-Fetch-Mode")==["navigate"] and                    self.headers.get_all("Sec-Fetch-Dest")==["document"] and arm.page_begin():
                    self.send_state(200,DOC)
                    arm.page_end()
                    return
                if self.path==GATE:
                    auth=self.auth()
                    if auth and arm.await_delivery(*auth) and arm.ready(*auth):
                        if arm.gate.wait(10) and arm.gate_released():
                            return self.send_state(204)
                        return self.send_state(408)
                return self.send_state(404)
            def do_POST(self):
                arm=self.scope()
                auth=self.auth(post=True) if self.path==SUBMIT else None
                if arm is None or not auth or not arm.authenticate(*auth) or                    self.headers.get_all("Content-Type")!=["text/plain"] or self.headers.get_all("Transfer-Encoding") is not None:
                    return self.send_state(404)
                sizes=self.headers.get_all("Content-Length") or []
                if len(sizes)!=1 or not re.fullmatch(r"[1-9][0-9]?",sizes[0]) or int(sizes[0])>MAX_BODY:
                    return self.send_state(400)
                raw=self.rfile.read(int(sizes[0]))
                pair=parse(raw) if len(raw)==int(sizes[0]) else None
                if not pair or not arm.submit(*auth,pair):
                    return self.send_state(400)
                return self.send_state(204)
        class QuietServer(ThreadingHTTPServer):
            daemon_threads=True
            def handle_error(self,*_): pass
        self.server=QuietServer(("127.0.0.1",0),Handler)
        self.host=f"127.0.0.1:{self.server.server_address[1]}"
        self.origin="http://"+self.host
        self.thread=threading.Thread(target=self.server.serve_forever,kwargs={"poll_interval":.05},daemon=True)
        self.thread.start()

    def next_arm(self):
        with self.scope_lock:
            need(self.active is None and not self.conns,"fixture_unverified")
            arm=Arm(secrets.token_hex(16))
            self.active=arm
        return arm,self.origin+PAGE+"#"+arm.nonce

    def drop(self,arm):
        with self.scope_lock:
            need(self.active is arm,"cleanup_unverified")
            self.active=None
            conns=list(self.conns)
        arm.shut()
        for c in conns:
            try:
                c.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
        end=time.monotonic()+2
        while time.monotonic()<end:
            with self.scope_lock:
                if not self.conns:
                    return
            time.sleep(.02)
        raise Hold("cleanup_unverified")

    def close(self):
        try:
            if self.active is not None:
                self.drop(self.active)
        finally:
            self.server.shutdown()
            self.server.server_close()
            self.thread.join(2)
            need(not self.thread.is_alive(),"cleanup_unverified")


def browser_args(role,profile,url):
    need(re.fullmatch(r"http://127\.0\.0\.1:[1-9][0-9]{0,4}/permissions#[0-9a-f]{32}",url),
         "fixture_unverified")
    local=[f"--user-data-dir={profile}"]
    if role=="beta":
        return [".",*local,url]
    return [*local,"--no-first-run","--no-default-browser-check",url]


def admission_failure(arm):
    delivered,ready,bad,_=arm.state()
    if bad:
        return "fixture_unverified"
    if not delivered:
        return "fixture_delivery_unverified"
    if not ready:
        return "fixture_ready_unverified"
    return "owned_foreground_unverified"


def ready_window(job,arm):
    try:
        hwnd=job.window(timeout=8)
    except Exception:
        raise Hold("desktop_unverified") from None
    limit=time.monotonic()+6
    while time.monotonic()<limit:
        delivered,ready,bad,_=arm.state()
        need(not bad,"fixture_unverified")
        try:
            job.assert_foreground(hwnd)
        except Exception:
            pass
        else:
            if delivered and ready:
                return hwnd
        arm.changed.wait(.07)
        arm.changed.clear()
    raise Hold(admission_failure(arm))


def read_pair(job,arm,hwnd):
    # Presence is read-only; never activate or refocus the browser.
    try:
        job.assert_foreground(hwnd)
    except Exception:
        raise Hold("document_unverified") from None
    need(arm.release(),"fixture_unverified")
    end=time.monotonic()+6
    while time.monotonic()<end:
        try:
            job.assert_foreground(hwnd)
        except Exception:
            raise Hold("document_unverified") from None
        delivered,ready,bad,pair=arm.state()
        need(delivered and ready and not bad,"document_unverified")
        if pair is not None:
            job.assert_foreground(hwnd)
            return pair
        arm.changed.wait(.055)
        arm.changed.clear()
    raise Hold("document_unverified")


def run_arm(role,exe,cwd,seal,native,fixture):
    row=case(role,"runtime_identity_unverified")
    profile=arm=pair=None
    possibly_launched=False
    try:
        need(identity(exe)==seal,"runtime_identity_unverified")
        profile=Path(tempfile.mkdtemp(prefix="dex-passive-permission-"))
        arm,url=fixture.next_arm()
        args=browser_args(role,profile,url)
        run=native.OwnedJob(exe,args,cwd)
        possibly_launched=True
        with run as job:
            # Never let a probe exception exit this context: its normal __exit__
            # branch requires a proven zero-active owned job and signaled root.
            try:
                hwnd=ready_window(job,arm)
                row["owned"]=True
                pair=read_pair(job,arm,hwnd)
                row["stage"]="complete"
            except Exception as exc:
                row["stage"]=reason(exc,"document_unverified")
        possibly_launched=False
        need(identity(exe)==seal,"runtime_identity_unverified")
    except Exception as exc:
        row["stage"]=reason(exc,"runtime_identity_unverified")
    if possibly_launched:
        row["stage"]="cleanup_unverified"
    try:
        if arm is not None:
            fixture.drop(arm)
            delivered,ready,bad,final=arm.state()
            if row["stage"]=="complete":
                need(delivered and ready and not bad and final==pair,"document_unverified")
    except Exception as exc:
        row["stage"]=reason(exc,"cleanup_unverified")
    if row["stage"]!="cleanup_unverified":
        try:
            if profile is not None:
                shutil.rmtree(profile)
            row["cleanup"]=True
        except Exception:
            row["stage"]="cleanup_unverified"
    if row["stage"]=="complete":
        row["document"]=True
        row["permissions"]=pair
    return row


def check_all(options):
    rows=[]
    fixture=None
    try:
        need(host(),"unsupported_host")
        native=load_native()
        raw={key:Path(getattr(options,key)) for key in ("beta","electron","edge","chrome")}
        need(all(p.is_absolute() for p in raw.values()),"runtime_identity_unverified")
        named={k:v.resolve(strict=True) for k,v in raw.items()}
        build=named["beta"]/"code"/"build"
        need((build/"package-lock.json").is_file() and (build/"package.json").is_file() and
             named["electron"]==(build/"node_modules"/"electron"/"dist"/"electron.exe").resolve(strict=True) and
             named["edge"].name.casefold()=="msedge.exe" and named["chrome"].name.casefold()=="chrome.exe",
             "runtime_identity_unverified")
        paths=(named["electron"],named["edge"],named["chrome"])
        specs=tuple((role,exe,binary(exe,role)) for role,exe in zip(ROLES,paths))
        try:
            fixture=Fixture()
        except Exception:
            raise Hold("fixture_unverified") from None
        try:
            with native.desktop(native.API()):
                for role,exe,seal in specs:
                    if any(not r["cleanup"] for r in rows):
                        rows.append(case(role))
                    else:
                        rows.append(run_arm(role,exe,build if role=="beta" else exe.parent,seal,native,fixture))
        except Exception:
            if not rows:
                raise Hold("desktop_unverified") from None
            while len(rows)<3:
                rows.append(case(ROLES[len(rows)]))
            last=next((r for r in reversed(rows) if r["stage"]!="not_attempted"),None)
            if last:
                last.update(stage="cleanup_unverified",document=False,cleanup=False,permissions=blank())
    except Exception as exc:
        if fixture is not None:
            try:
                fixture.close()
            except Exception:
                pass
        return result(rows,reason(exc,"runtime_identity_unverified"))
    try:
        fixture.close()
    except Exception:
        last=next((r for r in reversed(rows) if r["stage"]!="not_attempted"),None)
        if last:
            last.update(stage="cleanup_unverified",document=False,cleanup=False,permissions=blank())
        else:
            return result(rows,"fixture_unverified")
    return result(rows)


def self_test():
    assert load_native().OwnedJob
    assert CSP.split("'")[3]=="sha256-"+base64.b64encode(hashlib.sha256(SCRIPT).digest()).decode("ascii")
    assert hashlib.sha256(DOC).hexdigest()==DOC_SHA
    assert DOC.count(b"<script>")==1 and b"<button" not in DOC and b"getUserMedia" not in SCRIPT
    assert b"navigator.permissions.query" in SCRIPT and b"document.hasFocus" in SCRIPT
    key="f"*32
    doc="1766521050000000"
    pair={"microphone":"prompt","camera":"denied"}
    arm=Arm(key)
    assert not arm.ready(key,doc)
    assert arm.page_begin()
    assert not arm.ready(key,doc)
    arm.page_end()
    assert arm.await_delivery(key,doc)
    assert not arm.await_delivery("e"*32,doc)
    assert not arm.ready("e"*32,doc) and not arm.ready(key,"NaN")
    assert arm.ready(key,doc) and not arm.submit(key,doc,pair)
    assert arm.release() and arm.gate_released() and not arm.release()
    assert not arm.submit(key,doc+"2",pair)
    assert arm.submit(key,doc,pair)
    assert arm.state()==(True,True,False,pair)
    assert not arm.submit(key,doc,pair) and arm.state()[2]
    assert not arm.gate_released()
    repeat=Arm(key)
    assert repeat.page_begin() and not repeat.page_begin() and repeat.state()[2]
    assert not repeat.release()
    immediate=Arm(key)
    assert immediate.page_begin() and not immediate.await_delivery("e"*32,doc)
    completion=threading.Timer(.02,immediate.page_end)
    completion.start()
    try:
        assert immediate.await_delivery(key,doc) and immediate.ready(key,doc)
    finally:
        completion.join(.1)
    assert parse(b"unsupported\nfailed")=={"microphone":"unsupported","camera":"failed"}
    assert parse(b"granted\nprompt")=={"microphone":"granted","camera":"prompt"}
    for bad in (b"",b"denied\nprompt\n",b"not_checked\nprompt",b"hidden\nfailed",b"\xff",b"Z"*40):
        assert parse(bad) is None
    assert browser_args("beta",Path("scratch"),"http://127.0.0.1:4311/permissions#"+key)==[
        ".","--user-data-dir=scratch","http://127.0.0.1:4311/permissions#"+key]
    for role in ("edge","chrome"):
        assert browser_args(role,Path("scratch"),"http://127.0.0.1:4311/permissions#"+key)==[
            "--user-data-dir=scratch","--no-first-run","--no-default-browser-check","http://127.0.0.1:4311/permissions#"+key]
    pending=Arm(key)
    assert admission_failure(pending)=="fixture_delivery_unverified"
    assert pending.page_begin()
    assert admission_failure(pending)=="fixture_delivery_unverified"
    pending.page_end()
    assert admission_failure(pending)=="fixture_ready_unverified"
    assert pending.ready(key,doc)
    assert admission_failure(pending)=="owned_foreground_unverified"
    assert not pending.ready(key,doc)
    assert admission_failure(pending)=="fixture_unverified"
    class MissingWindow:
        def window(self,timeout):
            assert timeout==8
            raise OSError("unpublished failure")
    try:
        ready_window(MissingWindow(),pending)
    except Hold as error:
        assert reason(error,"unexpected")=="desktop_unverified"
    else:
        raise AssertionError("unverified native window")
    test=[case(role,"complete") for role in ROLES]
    for r in test:r.update(owned=True,document=True,cleanup=True,permissions=pair)
    assert result(test)["status"]=="OBSERVED"
    test[0].update(stage="document_unverified",document=False,permissions=blank())
    test[1].update(stage="cleanup_unverified",cleanup=False,document=False,permissions=blank())
    test[2]=case("chrome")
    assert result(test)["stage"]=="cleanup_unverified"
    print("Offline passive-query checks passed: fixed fixture/authentication, typed states, exact peers and containment gates.")
    return 0


def cli():
    class QuietParser(argparse.ArgumentParser):
        def error(self,*_):
            raise Hold("unsupported_host")
    p=QuietParser(add_help=False)
    for k in ("beta","electron","edge","chrome","receipt"):
        p.add_argument("--"+k)
    p.add_argument("--self-test",action="store_true")
    opts=p.parse_args()
    if opts.self_test and not any(getattr(opts,k) for k in ("beta","electron","edge","chrome","receipt")):
        return self_test()
    if opts.self_test or not all(getattr(opts,k) for k in ("beta","electron","edge","chrome","receipt")) or        not Path(opts.receipt).is_absolute():
        return 2
    out=check_all(opts)
    with Path(opts.receipt).open("x",encoding="ascii",newline="\n") as file:
        file.write(json.dumps(out,separators=(",",":"),ensure_ascii=True)+"\n")
    return 0 if out["status"]=="OBSERVED" else 2


if __name__=="__main__":
    try:
        raise SystemExit(cli())
    except Exception:
        raise SystemExit(2) from None
