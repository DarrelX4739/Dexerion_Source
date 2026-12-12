"""Private owned Job timing for typing (not Enter or navigation).

Only a fixed printable synthetic input is supplied to the caller's owned
native sender. The caller owns fresh-profile, output, exact focus, no
navigation, package/host custody and teardown proof.
"""
from __future__ import annotations

from dataclasses import dataclass
from hashlib import sha256
from time import perf_counter_ns, sleep as wait

import navigation_burst_cpu as base

FORMAT = "dexerion-owned-typed-input-shift-v1"
STEP_NS = base.STEP_NS
PRE = base.PRE
COUNT = 40
MODES = {"early": PRE, "late": PRE + 16}
PHASES = (("pre", 0, 8), ("early", 8, 16), ("earlyTail", 16, 24),
          ("late", 24, 32), ("lateTail", 32, 40), ("whole", 0, 40))


@dataclass(frozen=True)
class TypedBatch:
    batch_left: int
    left: int
    right: int
    batch_right: int


@dataclass(frozen=True)
class TypedTrace:
    mode: str
    anchor: int
    payload_pin: str
    action: TypedBatch
    points: tuple[base.Point, ...]


def lattice(anchor):
    # Same quarter-second spacing and start bound as the admitted Enter lane,
    # with a distinct shorter endpoint. No changes to that lane.
    return base.lattice(anchor)[:COUNT+1]


def _slot(mode):
    base.need(type(mode) is str and mode in MODES, "typing_mode_invalid")
    return MODES[mode]


def _payload(text):
    base.need(type(text) is str and 1 <= len(text) <= 160
              and all(32 <= ord(c) <= 126 for c in text)
              and text.strip() == text, "typing_payload_invalid")
    pin = sha256(b"dexerion-typing-private-v1\0"+text.encode("ascii")).hexdigest()
    # INPUT_KEYBOARD with KEYEVENTF_UNICODE, not VK_RETURN, Ctrl, or paste.
    packets = tuple(row for ch in text for row in ((0, ord(ch), 4), (0, ord(ch), 6)))
    return pin, packets


def payload_pin(text):
    """Private caller identity, never public receipt content."""
    return _payload(text)[0]


def _point(p, due):
    base.need(type(p) is base.Point, "typing_point_invalid")
    base._batch((p.batch_left, p.left, p.right, p.batch_right))
    base.need(0 <= p.left-due <= base.MAX_LATE_NS and p.batch_left >= due,
              "burst_late_or_early")
    base.need(all(base.integer(v) for v in (p.ticks, p.lifetime, p.live))
              and 0 < p.live <= p.lifetime <= 2**32-1, "burst_counter_invalid")


def buckets(trace):
    base.need(type(trace) is TypedTrace and type(trace.points) is tuple
              and len(trace.points) == COUNT+1 and type(trace.action) is TypedBatch
              and type(trace.payload_pin) is str and base.SHA.fullmatch(trace.payload_pin),
              "typing_trace_incomplete")
    anchor, action, points = trace.anchor, trace.action, trace.points
    i = _slot(trace.mode)
    due = lattice(anchor)
    for q, p in zip(due, points, strict=True):
        _point(p, q)
    previous, next_ = points[i:i+2]
    base._batch((action.batch_left, action.left, action.right, action.batch_right))
    base.need(0 <= action.batch_left - previous.batch_right <= base.MAX_ENTER_GAP_NS
              and action.batch_right <= next_.batch_left
              and action.right-due[i] <= base.MAX_ENTER_END_NS, "typing_action_anchor_invalid")
    for a, b in zip(points, points[1:]):
        base.need(a.batch_right < b.batch_left, "burst_overlapping_endpoints")
    return tuple(base._bucket(a,b) for a,b in zip(points, points[1:]))


def collect_typed(job, hwnd, send_type, *, mode, anchor, text, clock=perf_counter_ns, sleep=wait):
    """Call send_type(packets) exactly once; native callback returns None."""
    i = _slot(mode)
    pin, packets = _payload(text)
    due = lattice(anchor)
    now = clock()
    base.need(callable(send_type) and base.integer(now) and 0 <= due[0]-now <= STEP_NS,
              "burst_start_invalid")
    action, points = None, []
    for j, q in enumerate(due):
        base._until(q, clock, sleep)
        start = clock()
        job.assert_foreground(hwnd)
        raw = job.cpu_sample()
        job.assert_foreground(hwnd)
        stop = clock()
        base.need(type(raw) is dict and set(raw) == base.JOB_KEYS, "burst_counter_invalid")
        p = base.Point(start, raw["left_ns"], raw["right_ns"], stop, raw["usage_100ns"],
                       raw["total_processes"], raw["active_processes"])
        _point(p, q)
        if points:
            base.need(points[-1].batch_right < p.batch_left, "burst_overlapping_endpoints")
            base._bucket(points[-1],p)
        points.append(p)
        if j == i:
            begin = clock()
            job.assert_foreground(hwnd)
            left = clock()
            base.need(base.integer(begin) and base.integer(left)
                      and p.batch_right <= begin <= left
                      and begin-p.batch_right <= base.MAX_ENTER_GAP_NS
                      and left-q <= base.MAX_ENTER_END_NS
                      and left-begin <= base.MAX_BATCH_NS, "typing_action_anchor_invalid")
            base.need(send_type(packets) is None, "typing_adapter_invalid")
            right = clock()
            job.assert_foreground(hwnd)
            action = TypedBatch(begin, left, right, clock())
            base._batch((action.batch_left, action.left, action.right, action.batch_right))
            base.need(right-q <= base.MAX_ENTER_END_NS, "typing_action_anchor_invalid")
    trace = TypedTrace(mode, anchor, pin, action, tuple(points))
    buckets(trace)
    return trace


def summarize(trace):
    rows = buckets(trace)
    return {"format": FORMAT, "mode": trace.mode, "binNominalMs": 250, "diagnosticOnly": True,
            "phases": {name:base._phase(rows[a:b]) for name,a,b in PHASES},
            "roleBreakdown": None, "gpu": None, "power": None, "comparativeScore": None}


def _delta(subject, control):
    field = "peakMilliPercentagePointsOfOneCore"
    p, q = subject[field], control[field]
    return {"peakDifferenceMpp": [p[0]-q[1],p[1]-q[0]],
            "cpuDifference100ns":subject["cpu100ns"]-control["cpu100ns"]}


def paired_math(early, late):
    # No host/cohort/native attestation here; external paired admission is
    # mandatory. This descriptive contrast cannot certify an optimization.
    a, b = (summarize(t)["phases"] for t in (early,late))
    base.need(early.mode == "early" and late.mode == "late"
              and early.payload_pin == late.payload_pin, "typing_pair_unverified")
    return {"format": FORMAT, "diagnosticOnly": True, "promotionEligible": False,
            "earlyWindowEarlyMinusLate": _delta(a["early"],b["early"]),
            "lateWindowLateMinusEarly": _delta(b["late"],a["late"]),
            "wholeEarlyMinusLate": _delta(a["whole"],b["whole"]),
            "roleBreakdown": None, "gpu": None, "power": None, "comparativeScore": None}
