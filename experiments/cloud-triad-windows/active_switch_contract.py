"""Pure schedule and unscored admission for the exact owned Windows tab-switch lane.

No launcher, native input, file/raw receipt output, automation, or metric collection.
Trusted driver must build typed records from the native collector, authenticated
fixture, bounded foreground checks, and independently pinned optical matcher.
"""
from __future__ import annotations

import re
import time
from typing import NamedTuple

LANE = "windows-retained-ten-active-switch-qualification-v1"
STOCK_SOURCE = "59e0ff4799d516703fb67afc7e6b6cd7eb4a5c2c"
STOCK_TREE = "68a002f34cd8147739257db3ad81bd23fc3ecb3c"
TAB_COUNT = 10
STEPS = 20
# Identical absolute deadlines across all browsers. No early dispatch, no retry.
INTERVAL_NS = 2_500_000_000
WINDOW_NS = 60_000_000_000
WINDOW_OVERRUN_NS = 500_000_000
DISPATCH_MAX_LATE_NS = 100_000_000
SEND_MAX_NS = 20_000_000
STEP_DEADLINE_NS = 1_500_000_000
CAPTURE_MAX_NS = 200_000_000
FOCUS_POLL_NS = 180_000_000
MAX_RAM_START_LAG_NS = 50_000_000
MAX_RAM_BRACKET_NS = 500_000_000
CSS = (890,615,1000)  # CSS width, height, DPR permille (unchanged v3).
PHYSICAL_WHDPI = (890,615,96)
# Fixed Windows key packet verified by the trusted sender; no driver/API here.
CTRL_TAB = ((0x11,0,0),(0x09,0,0),(0x09,0,2),(0x11,0,2))
ROLES = ("dexerion","edge","chrome")
REASONS = frozenset({
    "active_scope_unverified","native_bracket_unverified","ram_endpoint_unbound",
    "clock_or_schedule_unverified","dispatch_deadline_missed","dispatch_clock_regressed",
    "target_geometry_unverified","fixture_identity_unverified","payload_oracle_unverified",
    "original_tab_retention_unverified","timed_document_replaced","post_document_replaced",
    "unexpected_timed_delivery_or_activation","timed_event_count_changed","timed_input_packet_mismatch",
    "timed_scope_or_focus_changed","activation_out_of_order","activation_not_bound_to_input",
    "witness_outside_deadline","witness_clock_or_timeout","native_fixture_payload_unverified",
    "cohort_incomplete","active_switch_evidence_unverified",
})


class Hold(ValueError):
    """Machine-readable closed refusal, never external error text."""


class PlanStep(NamedTuple):
    ordinal: int  # zero-based
    slot: int     # tab 09 is foreground before step 0
    mark_number: int
    due_ns: int
    send_latest_ns: int
    witness_deadline_ns: int


class Reference(NamedTuple):
    start_left_ns: int
    start_right_ns: int
    end_left_ns: int
    end_right_ns: int
    ram_start_ns: int
    ram_end_ns: int
    original_owned_bracket_validated: bool  # q.validate_bracket and same OwnedJob.


class Scope(NamedTuple):
    role: str
    host_ticket: str
    window_ticket: str
    job_ticket: str
    stock_source: str
    stock_tree: str
    assets_and_host_verified: bool
    normal_start_and_before_after_native_checks_verified: bool
    original_owned_job_drained: bool
    closed_timed_input_and_capture_observers: bool  # no other input or hidden retries.


class SceneProof(NamedTuple):
    window_ticket: str
    job_ticket: str
    capture_start_ns: int
    capture_end_ns: int
    slot: int
    physical_geometry: tuple  # private clip x/y,width,height,native DPI
    oracle_payload_digest: str # only after full exact view comparison, never exported
    owned_foreground_at_both_ends: bool
    unique_full_expected_view: bool


class Documents(NamedTuple):
    fixture_origin_ticket: str
    payload_oracles: tuple     # 10 independent pinned references, not raw screen data
    pre_documents: tuple       # 10 distinct per-load tokens in exact order
    post_documents: tuple      # complete original ordered wrap after the timed bracket
    pre_sweep_slots: tuple
    post_sweep_slots: tuple
    pre_deliveries: tuple
    post_deliveries: tuple
    pre_sweep_admitted: bool
    post_sweep_admitted: bool
    no_timed_fixture_gets_or_unplanned_activity: bool
    pre_sweep_end_ns: int
    post_sweep_end_ns: int
    before_scene: SceneProof
    after_scene: SceneProof    # after RAM/post-sweep, slot 09 remains active


class SendReceipt(NamedTuple):
    ordinal: int
    window_ticket: str
    job_ticket: str
    start_ns: int
    end_ns: int
    packet: tuple
    accepted_event_count: int
    owned_foreground_at_both_ends: bool


class Activation(NamedTuple):
    ordinal: int
    slot: int
    mark_number: int
    origin_ticket: str
    document_ticket: str
    received_ns: int   # first full authenticated marker at admission, scoped local QPC
    css_geometry: tuple
    validated_same_origin_nonce_full_body: bool


def need(ok, why):
    if not ok:
        raise Hold(why)


def timestamp(x):
    return type(x) is int and 0 <= x <= (2**63-1)


def token(x,n=32):
    return type(x) is str and re.fullmatch(r"[0-9a-f]{%d}"%n,x) is not None


def schedule(start_right_ns):
    need(timestamp(start_right_ns) and timestamp(start_right_ns+WINDOW_NS+WINDOW_OVERRUN_NS),
         "clock_or_schedule_unverified")
    steps=[]
    for i in range(STEPS):
        due=start_right_ns+(i+1)*INTERVAL_NS
        steps.append(PlanStep(i,i%TAB_COUNT,3+i//TAB_COUNT,due,
                             due+DISPATCH_MAX_LATE_NS,due+STEP_DEADLINE_NS))
    return tuple(steps)


def dispatch_ready(step, *, clock=time.perf_counter_ns, sleep=time.sleep, verify_focus):
    """Wait for one absolute QPC edge, using fast owner checks only.

    Return immediately before trusted native packet dispatch. It must also
    independently bracket SendInput itself and validate actual 4-event receipt.
    No focus stealing, retries, shifting a missed step or native action here.
    """
    need(type(step) is PlanStep and timestamp(step.due_ns) and timestamp(step.send_latest_ns)
         and step.send_latest_ns-step.due_ns==DISPATCH_MAX_LATE_NS,"clock_or_schedule_unverified")
    now=clock()
    need(timestamp(now) and now<=step.send_latest_ns and now>=step.due_ns-INTERVAL_NS,
         "dispatch_deadline_missed")
    while now < step.due_ns:
        guarded=verify_focus()
        need(guarded is None or guarded is True,"timed_scope_or_focus_changed")
        after=clock()
        need(timestamp(after) and after>=now,"dispatch_clock_regressed")
        need(after<=step.send_latest_ns,"dispatch_deadline_missed")
        if after<step.due_ns:
            sleep(min(FOCUS_POLL_NS,step.due_ns-after)/1e9)
        then=clock()
        need(timestamp(then) and then>=after and then>now,"dispatch_clock_regressed")
        need(then<=step.send_latest_ns,"dispatch_deadline_missed")
        now=then
    guarded=verify_focus()
    need(guarded is None or guarded is True,"timed_scope_or_focus_changed")
    now=clock()
    need(timestamp(now) and step.due_ns<=now<=step.send_latest_ns,"dispatch_deadline_missed")
    return now


def same_scope(w,j,s):
    return type(w) is str and type(j) is str and w==s.window_ticket and j==s.job_ticket


def check_scope(s):
    need(type(s) is Scope and type(s.role) is str and s.role in ROLES
         and all(token(t) for t in s[1:4]) and len(set(s[1:4]))==3
         and s.stock_source==STOCK_SOURCE and s.stock_tree==STOCK_TREE
         and all(x is True for x in s[6:]), "active_scope_unverified")


def check_reference(ref):
    need(type(ref) is Reference and all(timestamp(x) for x in ref[:6])
         and ref.original_owned_bracket_validated is True
         and ref.start_left_ns<=ref.start_right_ns<ref.end_left_ns<=ref.end_right_ns
         and WINDOW_NS<=ref.end_left_ns-ref.start_right_ns<=ref.end_right_ns-ref.start_left_ns
         <=WINDOW_NS+WINDOW_OVERRUN_NS, "native_bracket_unverified")
    need(0<=ref.ram_start_ns-ref.end_right_ns<=MAX_RAM_START_LAG_NS
         and 0<=ref.ram_end_ns-ref.ram_start_ns<=MAX_RAM_BRACKET_NS, "ram_endpoint_unbound")


def scene_ok(c,s,slot,payload,geometry):
    need(type(c) is SceneProof and same_scope(c.window_ticket,c.job_ticket,s)
         and c.owned_foreground_at_both_ends is True,"timed_scope_or_focus_changed")
    need(type(c.slot) is int and c.slot==slot and c.unique_full_expected_view is True
         and token(c.oracle_payload_digest,64) and c.oracle_payload_digest==payload,
         "native_fixture_payload_unverified")
    geom=c.physical_geometry
    need(type(geom) is tuple and len(geom)==5 and all(type(x) is int for x in geom)
         and all(0<=o<=4096 for o in geom[:2]) and geom[2:]==PHYSICAL_WHDPI
         and (geometry is None or geom==geometry), "target_geometry_unverified")
    need(timestamp(c.capture_start_ns) and timestamp(c.capture_end_ns)
         and 0<c.capture_end_ns-c.capture_start_ns<=CAPTURE_MAX_NS, "witness_clock_or_timeout")
    return geom


def check_documents(d,s,ref):
    need(type(d) is Documents and token(d.fixture_origin_ticket)
         and d.fixture_origin_ticket not in s[1:4], "fixture_identity_unverified")
    need(type(d.payload_oracles) is tuple and len(d.payload_oracles)==TAB_COUNT
         and all(token(x,64) for x in d.payload_oracles) and len(set(d.payload_oracles))==TAB_COUNT,
         "payload_oracle_unverified")
    need(type(d.pre_documents) is tuple and len(d.pre_documents)==TAB_COUNT
         and all(token(doc) for doc in d.pre_documents) and len(set(d.pre_documents))==TAB_COUNT
         and not set(d.pre_documents)&{*s[1:4],d.fixture_origin_ticket},
         "fixture_identity_unverified")
    need(type(d.post_documents) is tuple and d.post_documents==d.pre_documents,
         "post_document_replaced")
    order=tuple(range(TAB_COUNT))
    need(d.pre_sweep_admitted is True and d.post_sweep_admitted is True
         and all(type(v) is tuple and all(type(x) is int for x in v)
                 for v in (d.pre_sweep_slots,d.post_sweep_slots,d.pre_deliveries,d.post_deliveries))
         and d.pre_sweep_slots==order and d.post_sweep_slots==order
         and d.pre_deliveries==(1,)*TAB_COUNT and d.post_deliveries==d.pre_deliveries,
         "original_tab_retention_unverified")
    need(d.no_timed_fixture_gets_or_unplanned_activity is True,
         "unexpected_timed_delivery_or_activation")
    geometry=scene_ok(d.before_scene,s,9,d.payload_oracles[9],None)
    scene_ok(d.after_scene,s,9,d.payload_oracles[9],geometry)
    need(timestamp(d.pre_sweep_end_ns) and timestamp(d.post_sweep_end_ns)
         and d.pre_sweep_end_ns<=d.before_scene.capture_start_ns<d.before_scene.capture_end_ns<=ref.start_left_ns
         and ref.ram_end_ns<d.post_sweep_end_ns<=d.after_scene.capture_start_ns,
         "witness_outside_deadline")
    return geometry


def check_step(step, send, mark, witness, s, d, r, geometry):
    need(type(send) is SendReceipt and same_scope(send.window_ticket,send.job_ticket,s)
         and send.owned_foreground_at_both_ends is True,"timed_scope_or_focus_changed")
    need(type(send.ordinal) is int and send.ordinal==step.ordinal
         and type(send.accepted_event_count) is int and send.accepted_event_count==4
         and type(send.packet) is tuple and all(type(e) is tuple and all(type(v) is int for v in e)
                                                 for e in send.packet)
         and send.packet==CTRL_TAB,
         "timed_input_packet_mismatch")
    need(timestamp(send.start_ns) and timestamp(send.end_ns)
         and 0<=send.end_ns-send.start_ns<=SEND_MAX_NS
         and r.start_right_ns<step.due_ns<=send.start_ns<=send.end_ns<=step.send_latest_ns,
         "dispatch_deadline_missed")
    need(type(mark) is Activation and type(mark.ordinal) is int and mark.ordinal==step.ordinal
         and type(mark.slot) is int and mark.slot==step.slot and type(mark.mark_number) is int
         and mark.mark_number==step.mark_number, "activation_out_of_order")
    need(type(mark.origin_ticket) is str and mark.origin_ticket==d.fixture_origin_ticket
         and mark.validated_same_origin_nonce_full_body is True,
         "activation_not_bound_to_input")
    need(type(mark.document_ticket) is str and mark.document_ticket==d.pre_documents[step.slot],
         "timed_document_replaced")
    need(type(mark.css_geometry) is tuple and len(mark.css_geometry)==3
         and all(type(v) is int for v in mark.css_geometry) and mark.css_geometry==CSS,
         "target_geometry_unverified")
    need(timestamp(mark.received_ns) and send.end_ns<=mark.received_ns,
         "activation_not_bound_to_input")
    scene_ok(witness,s,step.slot,d.payload_oracles[step.slot],geometry)
    need(mark.received_ns<=witness.capture_start_ns<witness.capture_end_ns
         <=step.witness_deadline_ns<r.end_left_ns,"witness_outside_deadline")


def vet_arm(scope, reference, documents, timed_inputs, timed_activations, timed_native_captures):
    """Consume complete sealed streams. Raise a fixed Hold on any missing evidence."""
    check_scope(scope)
    check_reference(reference)
    geometry=check_documents(documents,scope,reference)
    # Never project a prefix or substitute a different phase. Captures are
    # exactly one recorded attempt per step; fail quickly upstream on overflow.
    need(all(type(v) is tuple and len(v)==STEPS for v in
             (timed_inputs,timed_activations,timed_native_captures)),"timed_event_count_changed")
    for row in zip(schedule(reference.start_right_ns),timed_inputs,timed_activations,
                   timed_native_captures,strict=True):
        check_step(*row,scope,documents,reference,geometry)
    return True


def held(reason):
    return {"lane":LANE,"status":"hold","reason":reason if type(reason) is str and reason in REASONS
            else "active_switch_evidence_unverified","comparativeScore":None,"cpu":None,"ram":None,
            "gpu":None,"power":None}


def project_arm(*evidence):
    """No raw pixels, timings, keys, identifiers, or performance metrics exit here."""
    try:
        vet_arm(*evidence)
    except (Hold,TypeError,ValueError,AttributeError) as exc:
        return held(exc.args[0] if type(exc) is Hold and len(exc.args)==1 else None)
    return {"lane":LANE,"status":"qualified_unscored","count":STEPS,"wraps":2,"retainedDocuments":TAB_COUNT,
            "continuousPresentationProved":False,"physicalResidencyProved":False,
            "comparativeScore":None,"cpu":None,"ram":None,"gpu":None,"power":None}
