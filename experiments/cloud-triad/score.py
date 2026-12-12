"""Conservative interpretation of a fixed one-tab triad, not a release score."""
from __future__ import annotations
import math
import statistics
from itertools import permutations

ROLES = ("dexerion", "edge", "chrome")
ORDER = tuple(permutations(ROLES))
AA_PAIRS = 3
METRICS = {"cpu_one_core_pct": 0.25, "private_resident_mib": 1.0}
LANE = "linux-x11-quiet-one-tab-cpu-ram-only-v1"

class Hold(RuntimeError):
    pass

def finite(n, *, positive=False):
    return type(n) in (int, float) and math.isfinite(n) and (n > 0 if positive else n >= 0)

def score(arms, *, fixture_sha256, seconds, identities):
    # The runner supplies arms through validated, measured process and display
    # acquisition. This arithmetic verifier cannot turn user-authored data
    # into a native test or prove acquisition independently.
    if not isinstance(arms, list) or not finite(seconds, positive=True):
        raise Hold("missing run data")
    by_key = {}
    image_keys = set()
    for a in arms:
        if not isinstance(a, dict) or not isinstance(a.get("role"), str) or type(a.get("block")) != int or type(a.get("slot")) != int:
            raise Hold("bad arm identity")
        k = (a["block"], a["slot"])
        if k in by_key:
            raise Hold("duplicate arm")
        if a["role"] not in ROLES or a.get("asset") != identities.get(a["role"]) or a.get("fixture") != fixture_sha256:
            raise Hold("wrong deployed binary or fixture")
        if (a.get("lane") != LANE or a.get("admitted") is not True
            or not finite(a.get("seconds"), positive=True)
            or not seconds <= a["seconds"] <= seconds + max(0.15, seconds*0.015)
            or not all(finite(a.get(x), positive=(x != "cpu_one_core_pct")) for x in METRICS)
            or a.get("gpu") is not None):
            raise Hold("bad resource value, boundary, or collector admission")
        rgb = a.get("output_fingerprint")
        if not isinstance(rgb, str) or len(rgb) != 64 or any(c not in "0123456789abcdef" for c in rgb):
            raise Hold("missing independently equal presented content")
        image_keys.add(rgb)
        by_key[k] = a
    if len(image_keys) != 1:
        raise Hold("presented pixels differ between arms")

    controls = {r: [] for r in ROLES}
    paired = {r: [] for r in ROLES[1:]}
    required = set()
    b = 0
    def block(roles):
        nonlocal b
        this = []
        for s, r in enumerate(roles):
            key = (b, s)
            required.add(key)
            a = by_key.get(key)
            if not a or a["role"] != r:
                raise Hold(f"missing or out-of-order block {b} slot {s}")
            this.append(a)
        b += 1
        return this
    for _ in range(AA_PAIRS):
        for r in ROLES:
            x, y = block((r,r))
            controls[r].append({m: abs(y[m]-x[m]) for m in METRICS})
    for order in ORDER:
        group = {a["role"]:a for a in block(order)}
        for q in ROLES[1:]:
            paired[q].append({m: group["dexerion"][m] - group[q][m] for m in METRICS})
    if set(by_key) != required:
        raise Hold("unexpected extra rows")
    def compare(q, m):
        a, c = [x[m] for x in controls["dexerion"]], [x[m] for x in controls[q]]
        # Add worst observed one-build drift in both populations rather than
        # absorb sensitive results into a post hoc cutoff.
        floor = max(METRICS[m], max(a)+max(c))
        vals = [v[m] for v in paired[q]]
        direction = ("lower-beyond-observed-aa" if all(x < -floor for x in vals)
                     else "higher-beyond-observed-aa" if all(x > floor for x in vals)
                     else "not-resolved")
        return {"paired_dex_minus_competitor":vals,"median_delta":statistics.median(vals),
                "predeclared_minimum":METRICS[m],"aa_envelope":floor,"comparison":direction}
    return {"lane":LANE,"comparisons":{q:{m:compare(q,m) for m in METRICS} for q in ROLES[1:]},
            "gpu":None,"joint_cpu_gpu_ram":None,"valid_triad_blocks":len(ORDER),
            "aa_pairs_per_build":AA_PAIRS,"qualifier":"one synthetic quiet tab; descriptive, not a population significance or release/Windows claim"}
