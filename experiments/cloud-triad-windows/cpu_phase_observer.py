"""Private read-only timing observer for the qualified Windows retained-tab arm.

No CPU inference from render draws and no browser launches from this module.
These samples are a separate A/A diagnostic, never a replacement for the
existing T0-to-T60 baseline or a scored Dexerion versus OEM comparison.
"""
from fractions import Fraction as F
from secrets import compare_digest
import re
import time
from typing import NamedTuple

import qualify_retained as q

LANE = "windows-ten-retained-aa-cpu-phase-diagnostic-v1"
ROLE_ORDER = ("edge","chrome","dexerion","dexerion","chrome","edge")
MID_NS = (15_000_000_000,45_000_000_000)
MAX_READ_NS = 20_000_000
MAX_MID_LATE_NS = 350_000_000  # existing 180ms focus poll plus fixed headroom
MAX_SWEEP_ANCHOR_LAG_NS = 50_000_000
MAX_PREP_NS = 8_000_000_000
PREP_MIN_NS = round(q.natural.QUIET_SETTLE_SECONDS * 1_000_000_000)
FLOOR_PP = F(1,10)  # same absolute full-window floor as prior reducer, not p-value
DOMINANCE = F(7,10)
MAX_LOGICAL_CAP = 6400  # conservative structural sanity cap, not host attribution
KEYS = ("left_ns","right_ns","usage_100ns","total_processes","active_processes")


class Point(NamedTuple):
    left_ns: int
    right_ns: int
    usage_100ns: int
    total_processes: int
    active_processes: int


class Trace(NamedTuple):
    sweep: Point
    start: Point
    t15: Point
    t45: Point
    end: Point


class Arm(NamedTuple):
    role: str
    host: str  # Private in-process receipt from the already verified run.
    job: str
    profile: str
    post_validated_and_drained: bool
    trace: Trace


class Hold(ValueError):
    pass


def need(pred,why):
    if not pred:
        raise Hold(why)


def bounded_integer(value):
    return type(value) is int and 0 <= value < 2**63


def valid_point(p):
    need(type(p) is Point and all(bounded_integer(n) for n in p)
         and 0 <= p.right_ns-p.left_ns <= MAX_READ_NS
         and 0 < p.active_processes <= p.total_processes,
         "cpu_checkpoint_invalid")


def read_owned(job, hwnd):
    # The existing Job Object collector includes CPU already used by descendants
    # which exited. Do not replace it with snapshots of currently live PIDs.
    job.assert_foreground(hwnd)
    raw=job.cpu_sample()
    need(type(raw) is dict and all(k in raw for k in KEYS),"cpu_checkpoint_invalid")
    point=Point(*(raw[k] for k in KEYS))
    valid_point(point)
    return point


def mark_sweep(job, hwnd, sweep_done_ns):
    """Call once immediately after the original qualified pre-sweep returns."""
    need(bounded_integer(sweep_done_ns),"cpu_sweep_anchor_invalid")
    p=read_owned(job,hwnd)
    need(0 <= p.left_ns-sweep_done_ns <= MAX_SWEEP_ANCHOR_LAG_NS,"cpu_sweep_anchor_late")
    return p


def sleep_original_settle(sweep_done_ns, *, clock=time.perf_counter_ns, sleep=time.sleep):
    """Keep the original >=2.25s quiet countdown anchored to sweep completion."""
    need(bounded_integer(sweep_done_ns),"cpu_sweep_anchor_invalid")
    due=sweep_done_ns+PREP_MIN_NS
    now=clock()
    need(now >= sweep_done_ns and now-sweep_done_ns <= MAX_PREP_NS,"cpu_sweep_anchor_late")
    while now < due:
        sleep((due-now)/1e9)
        observed=clock()
        need(observed > now,"cpu_observer_clock_invalid")
        now=observed


def rate_bounds(ticks, low_ns, high_ns):
    return F(10_000*ticks,high_ns),F(10_000*ticks,low_ns)


def cpu_band(a,b):
    return rate_bounds(b.usage_100ns-a.usage_100ns,b.left_ns-a.right_ns,b.right_ns-a.left_ns)


def validate_trace(t):
    need(type(t) is Trace,"cpu_checkpoints_incomplete")
    for p in t:
        valid_point(p)
    for a,b in zip(t,t[1:]):
        need(a.right_ns < b.left_ns and a.usage_100ns <= b.usage_100ns
             and a.total_processes <= b.total_processes,
             "cpu_cumulative_checkpoint_regression")
        # Active count may legitimately decrease as a child exits.
        need(cpu_band(a,b)[1] <= MAX_LOGICAL_CAP,"cpu_checkpoint_physical_bound")
    need(PREP_MIN_NS-MAX_SWEEP_ANCHOR_LAG_NS-MAX_READ_NS <= t.start.left_ns-t.sweep.right_ns
         and t.start.right_ns-t.sweep.left_ns <= MAX_PREP_NS,
         "cpu_post_sweep_envelope_invalid")
    for phase,p in zip(MID_NS,(t.t15,t.t45),strict=True):
        offset=p.left_ns-t.start.right_ns
        need(0 <= offset-phase <= MAX_MID_LATE_NS,"cpu_middle_checkpoint_late")
    need(q.BRACKET_NS <= t.end.left_ns-t.start.right_ns <= t.end.right_ns-t.start.left_ns
         <= q.BRACKET_NS+q.MAX_BRACKET_OVERRUN_NS,"cpu_full_window_invalid")
    return t


def observe_window(job,hwnd,sweep, *, clock=time.perf_counter_ns, sleep=time.sleep):
    """Drop-in *diagnostic* replacement for quiet_bracket at the same call site.

    Returns private state. The caller must discard it unless the entire
    original owned arm, including post-sweep and normal cleanup, later passes.
    No capture, keyboard, renderer query, UI state change, or memory read
    occurs between T0/T60. Extra reads piggyback existing foreground polls.
    """
    valid_point(sweep)
    first=read_owned(job,hwnd)
    deadline=first.right_ns+q.BRACKET_NS
    seen=[]
    while True:
        now=clock()
        if now >= deadline:
            break
        if len(seen) < len(MID_NS):
            due=first.right_ns+MID_NS[len(seen)]
            if now >= due:
                need(now-due <= MAX_MID_LATE_NS,"cpu_middle_checkpoint_late")
                point=read_owned(job,hwnd)
                need(0 <= point.left_ns-due <= MAX_MID_LATE_NS,"cpu_middle_checkpoint_late")
                seen.append(point)
                now=clock()
        if now < deadline:
            sleep(min(q.v6.FOCUS_POLL_SECONDS,(deadline-now)/1e9))
            job.assert_foreground(hwnd)
            need(clock() > now,"cpu_observer_clock_invalid")
    need(len(seen)==len(MID_NS),"cpu_checkpoints_incomplete")
    last=read_owned(job,hwnd)
    # Match the original last sample then immediate EX2, before any further work.
    memory=job.memory_sample()
    q.validate_bracket(first._asdict(),last._asdict(),memory)
    return validate_trace(Trace(sweep,first,*seen,last))


def contribution(t,a,b):
    """Percent-of-one-core contributions normalised to the *whole* reference span."""
    return rate_bounds(b.usage_100ns-a.usage_100ns,t.end.left_ns-t.start.right_ns,
                       t.end.right_ns-t.start.left_ns)


def difference(a,b):
    return a[0]-b[1],a[1]-b[0]


def bound_abs(b):
    return max(abs(b[0]),abs(b[1]))


def pair_diagnosis(left,right):
    whole=lambda t: contribution(t,t.start,t.end)
    if whole(left)[0]-whole(right)[1] < whole(right)[0]-whole(left)[1]:
        left,right=right,left
    a,b=left,right
    total=difference(whole(a),whole(b))
    if total[0] <= FLOOR_PP:
        label="whole_window_disagreement_not_resolved"
    else:
        early=difference(contribution(a,a.start,a.t15),contribution(b,b.start,b.t15))
        middle=difference(contribution(a,a.t15,a.t45),contribution(b,b.t15,b.t45))
        late=difference(contribution(a,a.t45,a.end),contribution(b,b.t45,b.end))
        later=difference(contribution(a,a.t15,a.end),contribution(b,b.t15,b.end))
        if early[0] >= DOMINANCE*total[1] and bound_abs(middle)+bound_abs(late) <= (1-DOMINANCE)*total[0]:
            label="early_window_weighted_disagreement"
        elif later[0] >= DOMINANCE*total[1] and bound_abs(early) <= (1-DOMINANCE)*total[0]:
            mid_rate=difference(cpu_band(a.t15,a.t45),cpu_band(b.t15,b.t45))
            late_rate=difference(cpu_band(a.t45,a.end),cpu_band(b.t45,b.end))
            label=("later_disagreement_present_in_both_slices" if min(mid_rate[0],late_rate[0])>FLOOR_PP
                   else "later_window_weighted_disagreement")
        else:
            label="mixed_or_indeterminate_disagreement"
    return label


def token(v):
    return type(v) is str and re.fullmatch(r"[a-f0-9]{32}",v) is not None


def round_up(value):
    value*=1000
    return float(F(-(-value.numerator//value.denominator),1000))


def project_calibration(host,arms):
    """Release only bounded descriptive A/A disagreements after all six pass."""
    try:
        need(token(host) and type(arms) is tuple and len(arms)==len(ROLE_ORDER),
             "cpu_calibration_cohort_incomplete")
        seen={host}
        grouped={role:[] for role in ("edge","chrome","dexerion")}
        last=None
        for role,arm in zip(ROLE_ORDER,arms,strict=True):
            need(type(arm) is Arm and type(arm.host) is str and arm.post_validated_and_drained is True
                 and compare_digest(arm.host,host) and arm.role==role,
                 "cpu_calibration_arm_unverified")
            need(token(arm.job) and token(arm.profile) and arm.job!=arm.profile
                 and arm.job not in seen and arm.profile not in seen,
                 "cpu_calibration_scope_reused")
            seen.update((arm.job,arm.profile))
            t=validate_trace(arm.trace)
            need(last is None or last < t.sweep.left_ns,"cpu_calibration_scope_not_sequential")
            last=t.end.right_ns
            grouped[role].append(t)
        compact={}
        for role,(a,b) in grouped.items():
            # All numbers are same-role pairwise ceilings, not raw/role performance.
            by_slice={
                "postSweepPrepRate":round_up(bound_abs(difference(cpu_band(a.sweep,a.start),cpu_band(b.sweep,b.start)))),
                "whole60":round_up(bound_abs(difference(contribution(a,a.start,a.end),contribution(b,b.start,b.end)))),
                "earlyContribution":round_up(bound_abs(difference(contribution(a,a.start,a.t15),contribution(b,b.start,b.t15)))),
                "middleContribution":round_up(bound_abs(difference(contribution(a,a.t15,a.t45),contribution(b,b.t15,b.t45)))),
                "lateContribution":round_up(bound_abs(difference(contribution(a,a.t45,a.end),contribution(b,b.t45,b.end)))),
            }
            compact[role]={"phase":pair_diagnosis(a,b),"maxDisagreementCpuPpOneCore":by_slice}
        return {"lane":LANE,"status":"aa_diagnostic_only","pairs":compact,"comparativeScore":None,"gpu":None,"power":None}
    except (Hold,TypeError,UnicodeError) as exc:
        reasons={
            "cpu_calibration_cohort_incomplete","cpu_calibration_arm_unverified","cpu_calibration_scope_reused",
            "cpu_calibration_scope_not_sequential","cpu_checkpoints_incomplete","cpu_checkpoint_invalid",
            "cpu_cumulative_checkpoint_regression","cpu_checkpoint_physical_bound",
            "cpu_post_sweep_envelope_invalid","cpu_middle_checkpoint_late","cpu_full_window_invalid"
        }
        why=exc.args[0] if type(exc) is Hold and len(exc.args)==1 and type(exc.args[0]) is str and exc.args[0] in reasons else "cpu_calibration_invalid"
        return {"lane":LANE,"status":"hold","reason":why,"pairs":None,"comparativeScore":None,"gpu":None,"power":None}
