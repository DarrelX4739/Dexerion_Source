"""Private aggregate CPU timing for a navigation burst, not a native verifier.

Caller owns exact build/host custody, staged route, fresh owned Job/window,
focused address and real Enter, visual witness, and cleanup.
"""
from __future__ import annotations

from dataclasses import dataclass
import re
from time import perf_counter_ns, sleep as wait

import resource_runner_core as core

FORMAT = "dexerion-owned-navigation-burst-cpu-v1"
STEP_NS = 250_000_000
PRE, LOAD, TAIL = 8, 8, 40
COUNT = PRE + LOAD + TAIL
MAX_LATE_NS = 25_000_000
MAX_BATCH_NS = 20_000_000
MAX_ENTER_GAP_NS = 10_000_000
MAX_ENTER_END_NS = 50_000_000
THRESHOLD_MPP = 10_000  # absolute 10 percentage points of one logical core
MAX_ONE_CORE_MPP = 102_400_000  # same structural ceiling as resource_runner_core
OFF, ON = "aggregate-only", "extra-observer"
A, B = "minimal", "asset-heavy"
SCHEDULE = ((A, OFF), (B, OFF), (B, ON), (A, ON), (A, OFF), (B, OFF))
MIRROR = ((B, OFF), (A, OFF), (A, ON), (B, ON), (B, OFF), (A, OFF))
LABELS = ("preInputNominal", "inputAndFirst2sNominal", "tail2To12sNominal")
SHA = re.compile(r"[a-f0-9]{64}\Z")
TOKEN = re.compile(r"[a-f0-9]{32}\Z")
JOB_KEYS = frozenset(("left_ns", "right_ns", "usage_100ns", "total_processes", "active_processes"))


@dataclass(frozen=True)
class Point:
    batch_left: int
    left: int
    right: int
    batch_right: int
    ticks: int
    lifetime: int
    live: int


@dataclass(frozen=True)
class Press:
    batch_left: int
    left: int
    right: int
    batch_right: int


@dataclass(frozen=True)
class Trace:
    enter_due: int
    press: Press
    points: tuple[Point, ...]


@dataclass(frozen=True)
class PilotArm:
    route: str
    mode: str
    host: str
    asset_manifest: str
    fixture: str
    job_nonce: str
    profile_nonce: str
    # Trusted handoff after optical/transport/cleanup; not native attestation.
    external_arm_admitted: bool
    trace: Trace


def need(predicate, reason):
    core.need(predicate, reason)


def integer(x):
    return type(x) is int and 0 <= x < 2**63


def lattice(enter_due):
    need(integer(enter_due) and enter_due >= PRE * STEP_NS
         and enter_due + (LOAD + TAIL) * STEP_NS + MAX_LATE_NS + MAX_BATCH_NS < 2**63,
         "burst_anchor_invalid")
    return tuple(enter_due + (i - PRE) * STEP_NS for i in range(COUNT + 1))


def _batch(shape):
    need(all(integer(i) for i in shape)
         and shape[0] <= shape[1] <= shape[2] <= shape[3]
         and shape[3] - shape[0] <= MAX_BATCH_NS, "burst_batch_invalid")


def _bucket(a, b):
    # Job deltas accrue user + kernel CPU across all owned lifetime members.
    # 100 ns CPU ticks -> percentage points times 1000, rounded outward.
    low_ns, high_ns = b.left - a.right, b.right - a.left
    ticks = b.ticks - a.ticks
    need(0 < low_ns <= high_ns and ticks >= 0 and b.lifetime >= a.lifetime,
         "burst_cumulative_invalid")
    raw = ticks * 10_000_000
    low, high = raw // high_ns, (raw + low_ns - 1) // low_ns
    need(0 <= low <= high <= MAX_ONE_CORE_MPP, "burst_cpu_bound_invalid")
    return (ticks, low, high)


def buckets(trace):
    """Private derived (CPU 100ns ticks, lower/upper milli-pp), 56 in order."""
    need(type(trace) is Trace and type(trace.points) is tuple
         and len(trace.points) == COUNT + 1 and type(trace.press) is Press,
         "burst_trace_incomplete")
    due = lattice(trace.enter_due)
    for q, p in zip(due, trace.points, strict=True):
        need(type(p) is Point, "burst_point_invalid")
        _batch((p.batch_left, p.left, p.right, p.batch_right))
        need(0 <= p.left - q <= MAX_LATE_NS and p.batch_left >= q,
             "burst_late_or_early")
        need(all(integer(v) for v in (p.ticks, p.lifetime, p.live))
             and 0 < p.live <= p.lifetime <= 2**32-1, "burst_counter_invalid")
    press = trace.press
    _batch((press.batch_left, press.left, press.right, press.batch_right))
    zero, first_after = trace.points[PRE:PRE+2]
    need(0 <= press.batch_left - zero.batch_right <= MAX_ENTER_GAP_NS
         and press.batch_right <= first_after.batch_left
         and press.right - trace.enter_due <= MAX_ENTER_END_NS,
         "burst_enter_anchor_invalid")
    for a, b in zip(trace.points, trace.points[1:]):
        need(a.batch_right < b.batch_left, "burst_overlapping_endpoints")
    return tuple(_bucket(a, b) for a, b in zip(trace.points, trace.points[1:]))


def _until(due, clock, sleep):
    # No chained deadlines, high-rate polling, or waiting on CPU level.
    now = clock()
    need(integer(now), "burst_clock_invalid")
    for _ in range(8):
        if now >= due:
            need(now - due <= MAX_LATE_NS, "burst_late_or_early")
            return
        sleep((due - now) / 1e9)
        newer = clock()
        need(integer(newer) and newer > now, "burst_clock_invalid")
        now = newer
    raise core.Hold("burst_clock_invalid")


def collect_owned(job, hwnd, send_enter, *, enter_due, clock=perf_counter_ns, sleep=wait):
    """Use exact OwnedJob.cpu_sample and native foreground gates at fixed edges.

    Caller supplies a no-argument adapter for one real Enter with no retries.
    External proof must attest target, presented output, delivery and cleanup.
    This module does not launch a browser or continuously see foreground.
    """
    due = lattice(enter_due)
    need(callable(send_enter), "burst_enter_anchor_invalid")
    now = clock()
    need(integer(now) and 0 <= due[0] - now <= STEP_NS, "burst_start_invalid")
    points, press = [], None
    for i, q in enumerate(due):
        _until(q, clock, sleep)
        batch_left = clock()
        job.assert_foreground(hwnd)
        raw = job.cpu_sample()
        job.assert_foreground(hwnd)
        batch_right = clock()
        need(type(raw) is dict and set(raw) == JOB_KEYS
             and all(integer(v) for v in raw.values())
             and 0 < raw["active_processes"] <= raw["total_processes"] <= 2**32-1,
             "burst_counter_invalid")
        p = Point(batch_left, raw["left_ns"], raw["right_ns"], batch_right,
                  raw["usage_100ns"], raw["total_processes"], raw["active_processes"])
        _batch((p.batch_left, p.left, p.right, p.batch_right))
        need(0 <= p.left - q <= MAX_LATE_NS and p.batch_left >= q,
             "burst_late_or_early")
        if points:
            need(points[-1].batch_right < p.batch_left, "burst_overlapping_endpoints")
            _bucket(points[-1], p)
        points.append(p)
        if i == PRE:
            a = clock()
            job.assert_foreground(hwnd)
            l = clock()
            # Hold rather than sending a knowingly late input and catching up.
            need(integer(a) and integer(l) and p.batch_right <= a <= l
                 and a - p.batch_right <= MAX_ENTER_GAP_NS
                 and l - enter_due <= MAX_ENTER_END_NS, "burst_enter_anchor_invalid")
            need(send_enter() is None, "burst_enter_adapter_invalid")
            r = clock()
            job.assert_foreground(hwnd)
            press = Press(a, l, r, clock())
            _batch((press.batch_left, press.left, press.right, press.batch_right))
            need(r - enter_due <= MAX_ENTER_END_NS, "burst_enter_anchor_invalid")
    trace = Trace(enter_due, press, tuple(points))
    buckets(trace)
    return trace


def _phase(rows):
    return {
        "bins": len(rows),
        "peakMilliPercentagePointsOfOneCore": [max(r[1] for r in rows), max(r[2] for r in rows)],
        "cpu100ns": sum(r[0] for r in rows),
        "binsDefinitelyAtOrAbove10pp": sum(r[1] >= THRESHOLD_MPP for r in rows),
        "binsPossiblyAtOrAbove10pp": sum(r[2] >= THRESHOLD_MPP for r in rows),
    }


def summarize(trace):
    """Aggregate phases without actual QPC data, identifiers or raw samples."""
    rows = buckets(trace)
    phases = (rows[:PRE], rows[PRE:PRE+LOAD], rows[PRE+LOAD:], rows)
    return {
        "format": FORMAT, "diagnosticOnly": True, "binNominalMs": 250,
        "phaseTiming": "fixed_lattice_zero_edge_immediately_precedes_Enter",
        "phases": dict(zip((*LABELS, "whole"), map(_phase, phases), strict=True)),
        "roleBreakdown": None, "gpu": None, "power": None, "comparativeScore": None,
    }


def _span(off1, on, off2):
    p = "peakMilliPercentagePointsOfOneCore"
    a, b, c = off1[p], on[p], off2[p]
    return {
        "sameBuildOffRepeatPeakGapUpperMpp": max(abs(a[0]-c[1]), abs(a[1]-c[0])),
        "observerPeakDeltaVsOffRangeMpp": [b[0]-max(a[1], c[1]), b[1]-min(a[0], c[0])],
        "observerCpu100nsDeltaVsOffRange": [
            on["cpu100ns"]-max(off1["cpu100ns"], off2["cpu100ns"]),
            on["cpu100ns"]-min(off1["cpu100ns"], off2["cpu100ns"]),
        ],
    }


def pilot_statistics(arms, *, mirror=False):
    """Six-slot predeclared same-build, same-host, observer-noise pilot only.

    The ON slots need a future actually deployed authenticated extra observer,
    not a relabeled aggregate trace. This unit implements no extra observer.
    """
    need(type(mirror) is bool and type(arms) is tuple and len(arms) == len(SCHEDULE),
         "burst_pilot_incomplete")
    scope, nonces, fixtures, groups = None, set(), {}, {A: [], B: []}
    for arm, slot in zip(arms, MIRROR if mirror else SCHEDULE, strict=True):
        need(type(arm) is PilotArm and (arm.route, arm.mode) == slot
             and arm.external_arm_admitted is True
             and type(arm.host) is str and TOKEN.fullmatch(arm.host)
             and type(arm.asset_manifest) is str and SHA.fullmatch(arm.asset_manifest)
             and type(arm.fixture) is str and SHA.fullmatch(arm.fixture),
             "burst_pilot_arm_unverified")
        pair = (arm.host, arm.asset_manifest)
        need(scope is None or pair == scope, "burst_pilot_scope_mismatch")
        scope = pair
        for nonce in (arm.job_nonce, arm.profile_nonce):
            need(type(nonce) is str and TOKEN.fullmatch(nonce) and nonce not in nonces,
                 "burst_pilot_freshness_unverified")
            nonces.add(nonce)
        need(arm.fixture == fixtures.setdefault(arm.route, arm.fixture), "burst_pilot_fixture_changed")
        groups[arm.route].append(summarize(arm.trace)["phases"])
    need(fixtures[A] != fixtures[B], "burst_pilot_distinct_routes_unverified")
    return {
        "format": FORMAT, "diagnosticOnly": True, "promotionEligible": False,
        "noiseByRoute": {route: {k: _span(*(x[k] for x in phases))
                                 for k in (*LABELS, "whole")}
                         for route, phases in groups.items()},
        "roleBreakdown": None, "gpu": None, "power": None, "comparativeScore": None,
    }
