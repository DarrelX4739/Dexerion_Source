"""Unscored Windows test of 20 ordinary tab switches on disposable profiles."""
from __future__ import annotations

import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
from secrets import token_hex
import sys
import tempfile
import time

import active_switch_contract as contract
import active_tab_optics as optics
from active_retained_fixture import active_retained_server
from active_visual_native import NativeOracle
import qualify_retained as q
import run_retained_exploratory as stock

WORKFLOW = "/.github/workflows/dexerion-windows-retained-active-qualification.yml@refs/heads/E-dev"
ORDER = ("dexerion","edge","chrome")
# One capture at the same predeclared phase, independent of browser/ACK speed.
ACK_OFFSET_NS = 750_000_000
CAPTURE_OFFSET_NS = 850_000_000
CAPTURE_DISPATCH_SLACK_NS = 120_000_000
NATIVE_BUDGET_NS = 500_000_000_000
NO_METRICS = ("comparativeScore","cpu","ram","gpu","power")
CLOSED_REASONS = contract.REASONS | q.REASONS | frozenset({
    "active_observer_not_ready", "active_native_surface_unverified",
    "active_native_geometry_changed","active_native_deadline",
    "native_input_not_delivered","active_qualification_budget","receipt_unverified",
    "native_fixture_not_visible","ambiguous_native_fixture","active_setup_unverified",
})


def exact_payload_pins():
    result=[]
    for i in range(10):
        p=b"".join(optics.vis.view_clip(optics.WIDTH,optics.HEIGHT,
                   optics.expected_payload(i),optics.WIDTH,optics.HEIGHT))
        result.append(sha256(p).hexdigest())
    contract.need(len(set(result))==10,"payload_oracle_unverified")
    return tuple(result)


def wait_until(when, latest, verify, *, clock=time.perf_counter_ns, sleep=time.sleep):
    now=clock()
    while now<when:
        verify()
        current=clock()
        contract.need(current>=now,"dispatch_clock_regressed")
        if current<when:
            sleep(min(contract.FOCUS_POLL_NS,when-current)/1e9)
        after_sleep=clock()
        contract.need(after_sleep>=current and after_sleep>now,"dispatch_clock_regressed")
        now=after_sleep
    verify()
    stamp=clock()
    contract.need(when<=stamp<=latest and stamp>=now,"active_native_deadline")
    return stamp


def switch_bracket(native,job,hwnd,scope,lab,oracle,docs,origin,pins,
                   *, clock=time.perf_counter_ns,sleep=time.sleep):
    def focus():
        job.assert_foreground(hwnd)

    def witness(slot, t0, t1, exact):
        return contract.SceneProof(scope.window_ticket,scope.job_ticket,t0,t1,
                slot,oracle.viewport_binding(),pins[slot],True,exact)

    def scene(slot):
        return witness(slot,*oracle.capture(slot))

    inputs,marks,scenes=[],[],[]
    focus()
    first=job.cpu_sample()
    geometry=oracle.viewport_binding()
    for step in contract.schedule(first["right_ns"]):
        contract.dispatch_ready(step,clock=clock,sleep=sleep,verify_focus=focus)
        capture_due=step.due_ns+CAPTURE_OFFSET_NS
        capture_latest=step.due_ns+CAPTURE_OFFSET_NS+CAPTURE_DISPATCH_SLACK_NS
        ack_cutoff=step.due_ns+ACK_OFFSET_NS
        lab.arm_step(step.ordinal,step.due_ns,ack_cutoff)
        focus()
        dispatch_started=clock()
        contract.need(step.due_ns<=dispatch_started<=step.send_latest_ns,"dispatch_deadline_missed")
        # The pinned primitive returns only after the OS accepted all four events.
        native._keys(job.api,contract.CTRL_TAB)
        dispatch_ended=clock()
        focus()
        contract.need(dispatch_started<=dispatch_ended<=step.send_latest_ns and
                      dispatch_ended-dispatch_started<=contract.SEND_MAX_NS,"dispatch_deadline_missed")
        inputs.append(contract.SendReceipt(step.ordinal,scope.window_ticket,scope.job_ticket,
                     dispatch_started,dispatch_ended,contract.CTRL_TAB,4,True))
        received=lab.finish_step(ack_cutoff)
        contract.need(dispatch_ended<=received<=ack_cutoff,"activation_not_bound_to_input")
        marks.append(contract.Activation(step.ordinal,step.slot,step.mark_number,
                     origin,docs[step.slot],received,contract.CSS,True))
        wait_until(capture_due,capture_latest,focus,clock=clock,sleep=sleep)
        shot=scene(step.slot)
        contract.need(capture_due<=shot.capture_start_ns<=capture_latest and
                      shot.capture_end_ns<=step.witness_deadline_ns,"active_native_deadline")
        contract.scene_ok(shot,scope,step.slot,pins[step.slot],geometry)
        contract.need(received<=shot.capture_start_ns,"activation_not_bound_to_input")
        scenes.append(shot)

    deadline=first["right_ns"]+contract.WINDOW_NS
    wait_until(deadline,deadline+contract.WINDOW_OVERRUN_NS,focus,clock=clock,sleep=sleep)
    last=job.cpu_sample()
    memory=job.memory_sample()
    reference=contract.Reference(first["left_ns"],first["right_ns"],last["left_ns"],
           last["right_ns"],memory["before_ns"],memory["after_ns"],q.validate_bracket(first,last,memory))
    contract.check_reference(reference)
    resources=(last["usage_100ns"]-first["usage_100ns"],memory["private_working_set_bytes"])
    return (reference,tuple(inputs),tuple(marks),tuple(scenes),resources)


def qualify_arm(native,role,spec,host_ticket,pins,*,private_resource_sink=None):
    q.v6.ensure_assets(spec)
    window_ticket,job_ticket,origin= (token_hex(16) for _ in range(3))
    pending=contract.Scope(role,host_ticket,window_ticket,job_ticket,
                           contract.STOCK_SOURCE,contract.STOCK_TREE,True,False,False,False)
    def proof(oracle):
        l,r,match=oracle.capture(9)
        data=contract.SceneProof(window_ticket,job_ticket,l,r,9,oracle.viewport_binding(),
                                 pins[9],True,match)
        contract.scene_ok(data,pending,9,pins[9],None)
        return data
    with tempfile.TemporaryDirectory(prefix="dexwin-active-retained-") as d, active_retained_server(q.v6.vis.scene_html()) as (lab,urls):
        args=q.launch_args(role,Path(d),spec["version"],urls)
        with native.OwnedJob(spec["path"],args,spec["path"].parent) as job:
            hwnd=job.window(timeout=30)
            job.activate(hwnd,width=q.natural.INITIAL[0],height=q.natural.INITIAL[1])
            keys=q.RetainedInput(native,job,hwnd,urls)
            time.sleep(q.INITIAL_WINDOW_SETTLE_SECONDS)
            keys.start_existing()
            lab.wait_count(1,timeout=12)
            for i in range(1,contract.TAB_COUNT):
                keys.open_next(i)
                lab.wait_count(i+1)
            q.native_scene(q.natural.fit,q.v6,native,job,hwnd,role)
            q.sweep(lab,keys,"pre")
            pre_end=time.perf_counter_ns()
            with lab.cv:
                pre_sweep=tuple(lab.marks)
                pre_deliveries=tuple(int(i in lab.delivered) for i in range(contract.TAB_COUNT))
                pre_docs=tuple(lab.docs[i] for i in range(contract.TAB_COUNT))
            time.sleep(q.natural.QUIET_SETTLE_SECONDS)
            q.unique_window(job,hwnd)
            oracle=NativeOracle(native,job,hwnd)
            oracle.pin()
            before=proof(oracle)
            lab.advance("timed")
            reference,inputs,marks,scenes,resources=switch_bracket(native,job,hwnd,pending,lab,oracle,pre_docs,origin,pins)
            proof(oracle)  # Confirm wrap at slot 09 before the separate post input.
            q.sweep(lab,keys,"post")
            post_end=time.perf_counter_ns()
            q.unique_window(job,hwnd)
            after=proof(oracle)
            with lab.cv:
                post_sweep=tuple(lab.marks)
                post_deliveries=tuple(int(i in lab.delivered) for i in range(contract.TAB_COUNT))
                post_docs=tuple(lab.docs[i] for i in range(contract.TAB_COUNT))
            lab.advance("done")
            q.v6.ensure_assets(spec)
            job.close(hwnd)
        wire=lab.receipt()
    q.v6.ensure_assets(spec)
    contract.need(wire=={"tabCount":10,"documentIdentityPreserved":True,
             "exactOneDeliveryPerTab":True,"activeSwitches":20},"original_tab_retention_unverified")
    scope=pending._replace(normal_start_and_before_after_native_checks_verified=True,
                  original_owned_job_drained=True,closed_timed_input_and_capture_observers=True)
    document=contract.Documents(origin,pins,pre_docs,post_docs,pre_sweep,post_sweep,
                  pre_deliveries,post_deliveries,True,True,True,pre_end,post_end,before,after)
    admitted=contract.vet_arm(scope,reference,document,inputs,marks,scenes)
    if private_resource_sink is not None:
        private_resource_sink((reference,*resources))
    return admitted


def failure(reason,stage):
    return {**contract.held(None),"reason":reason if type(reason) is str and reason in CLOSED_REASONS
            else "active_switch_evidence_unverified",
            "stage":stage if stage in {"hosting","assets","cohort",*ORDER} else "cohort"}


def success():
    return {"lane":contract.LANE,"status":"qualified_unscored","roles":list(ORDER),
            "scheduledSwitchesPerArm":contract.STEPS,"wrapsPerArm":2,"retainedDocumentsPerArm":10,
            "continuousPresentationProved":False,"physicalResidencyProved":False,
            **{key:None for key in NO_METRICS}}


def main(argv=None):
    parser=argparse.ArgumentParser(description=__doc__)
    for role in ORDER:
        parser.add_argument("--"+role,required=True)
    parser.add_argument("--source",required=True)
    parser.add_argument("--source-tree",required=True)
    parser.add_argument("--receipt",required=True)
    args=parser.parse_args(argv)
    stage="hosting"
    try:
        e=os.environ
        q.v6.need(os.name=="nt" and e.get("GITHUB_WORKFLOW_REF")==q.REPOSITORY+WORKFLOW,"unsupported_review_host")
        import win32_native as native
        q.verified_host(e,{"workPx":q.natural.WORK,"screenPx":q.natural.SCREEN})
        q.verified_host(e,q.v6.host_controls(native))
        stage="assets"
        specs=stock.stocks_for(args)
        pins=exact_payload_pins()
        host_ticket=token_hex(16)
        end_budget=time.perf_counter_ns()+NATIVE_BUDGET_NS
        for stage in ORDER:
            contract.need(time.perf_counter_ns()+90_000_000_000<end_budget,"active_qualification_budget")
            contract.need(qualify_arm(native,stage,specs[stage],host_ticket,pins) is True,"cohort_incomplete")
        stage="cohort"
        contract.need(time.perf_counter_ns()<end_budget,"active_qualification_budget")
        for spec in specs.values():
            q.v6.ensure_assets(spec)
        result,rc=success(),0
    except Exception as e:
        qualified_type=(type(e) in {contract.Hold, q.FixtureHold, q.v6.Hold, ValueError} or
               type(e).__module__=="win32_native" and type(e).__name__=="Hold")
        tag=e.args[0] if qualified_type and len(e.args)==1 else None
        result,rc=failure(tag,stage),1
    q.v6.private_receipt(Path(args.receipt),result)
    return rc


def project(path, native_rc):
    fallback=failure("receipt_unverified","cohort"),1
    def unique(pairs):
        out={}
        for k,v in pairs:
            if k in out:
                raise ValueError("duplicate_receipt_key")
            out[k]=v
        return out
    try:
        if type(native_rc) is not int or native_rc not in (0,1) or not path.is_file() or path.is_symlink():
            return fallback
        with path.open("rb") as reader:
            payload=reader.read(2049)
        if not 0<len(payload)<=2048:
            return fallback
        raw=json.loads(payload.decode("ascii"),object_pairs_hook=unique)
        if type(raw) is not dict:
            return fallback
        if native_rc==0 and set(raw)==set(success()) and all(type(v) is type(raw[k]) and raw[k]==v
                for k,v in success().items()):
            return success(),0
        if native_rc!=0:
            view=failure(raw.get("reason"),raw.get("stage"))
            if raw==view:
                return view,1
    except (TypeError, ValueError, OSError, RecursionError):
        return fallback
    return fallback


if __name__=="__main__":
    if len(sys.argv)==4 and sys.argv[1]=="--project":
        verdict,rc=project(Path(sys.argv[2]),int(sys.argv[3]))
        print("DEX_RETAINED_ACTIVE_QUALIFICATION "+json.dumps(verdict,separators=(",",":"),allow_nan=False))
        sys.exit(rc)
    sys.exit(main())
