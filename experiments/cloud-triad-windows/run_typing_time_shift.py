"""One-build typed input timing, not a browser comparison or production toggle."""
from __future__ import annotations

from contextlib import contextmanager
import json
import os
from pathlib import Path
import re
import socket
import sys
from threading import Event, Thread
import tempfile
import time

import navigation_burst_fixture as fixture
import run_article_cpu_ram as read
import run_article_native_reference as native_reference
import run_navigation_burst_pilot as prior
import typed_input_cpu as typed
from reviewed_runtime_custody import LOCK_FILE

ADMISSION = "reviewed-dfe4-address-time-shift-v1"
PREVIOUS_BASELINE_RUN = "48959818174"
TYPED_PORT = 65534
DRAFT = "http://127.0.0.1:65534/dexerion-synthetic-address-draft"
SEQUENCE = ("early", "late", "late", "early", "early", "late")
FORMAT = "dexerion-hosted-win-address-time-shift-v1"
STATUS = frozenset(("host_custody", "local_reference", "fixed_profile", "baseline_visible",
                    "address_input_or_sampling", "visible_chrome_change",
                    "unchanged_page_and_transport", "typed_endpoint_custody", "output_incomplete"))


def need(v):
    prior.need(v)


@contextmanager
def owned_reject_endpoint(port):
    # Prove positive custody over the fixed localhost port used in all
    # keystroke vectors. Never inspect bytes or accept a connection as
    # success. The real fixture listener uses another run-owned port.
    need(type(port) is int and 0<=port<=65535)
    stop,attempt=Event(),Event()
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as server:
        if os.name=="nt":
            server.setsockopt(socket.SOL_SOCKET,socket.SO_EXCLUSIVEADDRUSE,1)
        server.bind(("127.0.0.1",port))
        server.listen(1)
        server.settimeout(.08)
        chosen=server.getsockname()[1]
        def sink():
            while not stop.is_set():
                try:
                    c,_=server.accept()
                except socket.timeout:
                    continue
                except OSError:
                    if not stop.is_set():
                        attempt.set()
                    return
                attempt.set()
                c.close()
        thread=Thread(target=sink,daemon=True)
        thread.start()
        try:
            yield chosen,attempt
        finally:
            stop.set()
            thread.join(1)
            need(not thread.is_alive())
            # All owned browsers are closed now. Also reject a last pending
            # connection that could have queued while the thread was exiting.
            server.setblocking(False)
            try:
                last,_=server.accept()
            except BlockingIOError:
                pass
            except OSError:
                attempt.set()
            else:
                attempt.set()
                last.close()


def local_search_profile(profile, version):
    # The deployed suggestion code has no external completion endpoint for
    # its supported custom search engine. This affects only this new profile.
    with (profile / "settings.json").open("x", encoding="utf-8") as f:
        json.dump({"welcomeDaily":False,"whatsNewSeenVersion":version,
                   "searchEngine":"custom",
                   "customSearchUrl":"http://127.0.0.1:65534/dexerion-no-navigation?q=%s"}, f)
        f.write("\n")
    return [f"--user-data-dir={profile}"]


def ppm_layout(raw):
    need(type(raw) is bytes and len(raw) < 4096*2160*3+40)
    m = re.match(rb"P6\n([1-9][0-9]{2,3}) ([1-9][0-9]{2,3})\n255\n",raw)
    need(m is not None)
    w,h = map(int,m.groups())
    need(400 <= w <= 4096 and 400 <= h <= 2160 and len(raw) == m.end()+w*h*3)
    return w,h,m.end()


def changed_toolbar(before, after, page_origin):
    result_a,result_b=ppm_layout(before),ppm_layout(after)
    need(result_a == result_b)
    w,h,start=result_a
    x,y=page_origin
    left,top=max(0,x+10),max(0,y-55)
    right,bottom=w-90,y-6
    need(0 <= left < right <= w and 0 <= top < bottom <= h and right-left >= 350 and bottom-top >= 20)
    changed=0
    for line in range(top,bottom):
        a=start+(w*line+left)*3
        b=start+(w*line+right)*3
        pa,pb=before[a:b],after[a:b]
        for i in range(0,len(pa),3):
            if max(abs(pa[i+c]-pb[i+c]) for c in (0,1,2))>=20:
                changed+=1
    # A broad fixed toolbar region changed, beyond a single caret cursor.
    # This intentionally does NOT claim an exact draft string or pixel latency.
    return changed >= 150


def no_navigation(ledger):
    # Same audited loopback ledger as the navigation pilot, used without
    # arming the target. Read only after native Job and server both drained.
    need(type(ledger) is fixture.Ledger)
    with ledger._lock:
        need(ledger._closed and not ledger._bad and ledger._state=="baseline-ready"
             and set(ledger._requests)==set(ledger._body)=={0} and ledger._armed is None)
        a=ledger._body[0]
        need(a.first_read<=a.body_send_begin<=a.body_send_end)
    return True


def arm(assets, area, reference, mode, *, note):
    need(mode in ("early","late"))
    assets.ensure()
    need(assets.verify_runtime()==prior.EXPECTED_MANIFEST)
    spec=assets.images["candidate"]
    with tempfile.TemporaryDirectory(dir=area, prefix="typing-timing-clean-") as temp:
        note("fixed_profile")
        opts=local_search_profile(Path(temp),spec["version"])
        with fixture.serve() as (ledger,(baseline_url,_unused_target)):
            with read.win.OwnedJob(spec["path"],opts,spec["path"].parent) as job:
                note("baseline_visible")
                hwnd=job.window(timeout=30)
                job.activate(hwnd,width=960,height=680)
                time.sleep(1.25)
                prior.prepare_url(job,hwnd,baseline_url)
                prior.press_enter(job,hwnd) # baseline setup only: no Enter in the timed experiment
                read.fit(job,hwnd,"candidate")
                time.sleep(4.0)
                witness=fixture.verify_view(read.raw_capture(job,hwnd),slot=0,**reference)
                read.chord(job,hwnd,0x4c)
                time.sleep(0.50)
                before=read.raw_capture(job,hwnd)
                note("address_input_or_sampling")
                anchor=time.perf_counter_ns()+typed.PRE*typed.STEP_NS+typed.STEP_NS//2
                row=typed.collect_typed(job,hwnd,lambda packets:read.key(job,hwnd,packets),
                                        mode=mode,anchor=anchor,text=DRAFT)
                note("visible_chrome_change")
                observed=read.raw_capture(job,hwnd)
                need(changed_toolbar(before,observed,witness.page_origin))
                note("unchanged_page_and_transport")
                read.key(job,hwnd,((0x1B,0,0),(0x1B,0,2))) # Escape outside all CPU measurement
                time.sleep(0.45)
                after=fixture.verify_view(read.raw_capture(job,hwnd),slot=0,**reference)
                need(after.page_origin==witness.page_origin)
                job.close(hwnd)
        need(no_navigation(ledger))
    assets.ensure()
    need(assets.verify_runtime()==prior.EXPECTED_MANIFEST)
    return typed.summarize(row)


def run(argv,note):
    env=os.environ
    note("host_custody")
    need(type(argv) is list and len(argv)==1 and type(argv[0]) is str and
         env.get("DX_TYPED_CONTROL_ADMISSION")==ADMISSION and
         env.get("DX_ARTICLE_RUNTIME_MANIFEST_SHA")==prior.EXPECTED_MANIFEST and
         env.get("DX_ARTICLE_APPROVED_PRIOR_RUN_ID")==prior.PREVIOUS_CUSTODY and
         env.get("DX_ARTICLE_APPROVED_REFERENCE_RUN_ID")==prior.PREVIOUS_VISIBLE and
         env.get("DX_NAVIGATION_BASELINE_RUN_ID")==PREVIOUS_BASELINE_RUN and
         env.get("GITHUB_RUN_ID") not in (prior.PREVIOUS_CUSTODY,prior.PREVIOUS_VISIBLE,PREVIOUS_BASELINE_RUN) and
         env.get("DX_ARTICLE_NATIVE_REFERENCE_STAGE")==native_reference.STAGE and
         "DX_ARTICLE_REFERENCE_SHA" not in env)
    area=read.reviewed_scope(env)
    manifest=area/LOCK_FILE
    need(manifest.resolve(strict=True)==manifest and read.digest(manifest)==prior.EXPECTED_MANIFEST)
    assets=read.Assets(area,{r:env["DX_"+tag] for r,tag in
                     (("candidate","DFE4"),("beta","BETA"),("edge","EDGE"))},env["DX_EDGE_ENGINE"],env)
    need(assets.verify_runtime()==prior.EXPECTED_MANIFEST)
    note("typed_endpoint_custody")
    with owned_reject_endpoint(TYPED_PORT) as (bound,attempt):
        need(bound==TYPED_PORT and not attempt.is_set())
        note("local_reference")
        worker=area/"harness"/"experiments"/"cloud-triad-windows"/"reviewed_article_ocr.cjs"
        modules=Path(env["GITHUB_WORKSPACE"]).resolve(strict=True)/"exact-beta-src"/"code"/"build"/"node_modules"
        startup=read.start_args
        def local_reference_profile(role,spec,profile):
            need(role=="beta")
            return local_search_profile(profile,spec["version"])
        # The reference uses the same local-only suggestion setting, so neither
        # arm depends on a third-party completion provider. Restore exact logic.
        try:
            read.start_args=local_reference_profile
            digest=native_reference.produce_same_job_reference(assets,area,Path(argv[0]),worker,modules)
        finally:
            read.start_args=startup
        reference=read.reference_inputs(area,area/"private-article-reference.json",digest,env)
        need(reference["approved_reference_sha256"]==digest)
        rows=[]
        for mode in SEQUENCE:
            rows.append(arm(assets,area,reference,mode,note=note))
            note("typed_endpoint_custody")
            need(not attempt.is_set())
    need(not attempt.is_set())
    note("output_incomplete")
    return {"format":FORMAT,"state":"same_build_time_shift_diagnostic_only",
        "sequence":list(SEQUENCE),"sameJobReferenceSha256":digest,"providerCompletionMode":"custom_not_mapped",
        "typedEndpointConnectionsObserved":False,"latencyMeasured":False,"exactDraftReadBack":False,"roleBreakdown":None,
        "gpu":None,"power":None,"score":None,"samples":rows}


def main():
    phase="host_custody"
    def note(x):
        nonlocal phase
        need(type(x) is str and x in STATUS)
        phase=x
    try:
        data=run(sys.argv[1:],note)
        line=json.dumps(data,separators=(",",":"),allow_nan=False)
        need(0<len(line)<=12000)
    except Exception:
        print("DEX_ADDRESS_TIME_SHIFT_HOLD "+phase)
        return 1
    print("DEX_ADDRESS_TIME_SHIFT "+line)
    return 0


if __name__=="__main__":
    raise SystemExit(main())
