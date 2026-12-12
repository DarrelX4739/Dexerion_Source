"""Pure, stock-only Windows ten-retained-tabs exploratory reducer.

The existing owned Windows driver must establish every admission fact. This
module never queries host/browser data or reads/spools raw samples. It is not
a certificate or a substitute for native qualification.
"""
from fractions import Fraction
import re
from statistics import median
from typing import NamedTuple


SOURCE = "59e0ff4799d516703fb67afc7e6b6cd7eb4a5c2c"
SOURCE_TREE = "68a002f34cd8147739257db3ad81bd23fc3ecb3c"
QUALIFIED_SHAPE = "windows-desktop-ten-retained-tabs-unscored-v3-normal-start"
STOCK = {
    "dexerion": ("1.0.0", "cfc06c0ce417a2a4111a18ed84e542f2c6059c26e84fd8a8cf4681a509c7feb0",
                 "d44893a1c742324b96aa18380f27a9284054ddbd455f483ae5065137c0fadf5c"),
    "edge": ("158.0.4370.61", "a650903e4105d1524e5e71aa19a38879699a803e9393bb60be5a5238c5ed85bd", None),
    "chrome": ("158.0.8127.108", "b0e30c8a3b531dee8f5688da8dac56c8d3beef311d45ad4f304830f47dfc6ce7", None),
}
HOST = ("win25-vs2026", "20261207.335.1", (1024,720), (1024,768), 96)
SCRIPT_SCENE = "2cf3f602d50d5ca8527db2df5da20d2d0925d1f2ce4e3d51aa79250090bcf887"
MASKED_RGB = "24afc73beb8424802e9bb8fe143b8f40ee26168a04dd2d2146ec9dc2e2e30f59"
WORKLOAD = (QUALIFIED_SHAPE, 10, (890,615), 546774, SCRIPT_SCENE, MASKED_RGB)
LATIN = {
    "forward": (("dexerion","chrome","edge"), ("chrome","edge","dexerion"), ("edge","dexerion","chrome")),
    "reverse": (("edge","chrome","dexerion"), ("dexerion","edge","chrome"), ("chrome","dexerion","edge")),
}
MIN_NS = 60_000_000_000
MAX_NS = 60_500_000_000
# Conservative, preregistered role-level floors, not measured noise:
# 0.10 percentage point of one logical core and 2 MiB private resident RAM.
CPU_FLOOR_PP = Fraction(1, 10)
MIB = 1024**2
RAM_FLOOR_B = 2 * MIB
MAX_CPU = 6400
MAX_RAM_B = 64 * 1024**3
OUTPUT_LANE = "windows-ten-retained-quiet-exploratory-v1"


class Hold(ValueError):
    """Enumerated result; original driver exception text is never propagated."""


class Plan(NamedTuple):
    runner: str  # random in-memory ticket for this one owning job
    image: tuple
    source: str
    tree: str
    shape: tuple
    axis: str
    calibrationRounds: int
    matchedBlocks: int
    qualificationMatched: bool
    verifiedOwnedWindowsHost: bool
    pinnedStockAndOrdinarySettings: bool
    declaredBeforeMeasurement: bool


class Arm(NamedTuple):
    runner: str
    role: str
    binary: tuple
    ordinal: int  # globally monotonic within the fixed plan
    freshProfile: str  # random lifetime ticket, not a path
    ownedJob: str  # random lifetime ticket, not a PID or HWND
    shape: tuple
    identityAndOwnership: bool
    exactTenDocumentsAndOrder: bool
    exactNativeFixtureBeforeAfter: bool
    noInputAndNoFixtureEventsTimed: bool
    completeLinearJobCleanup: bool
    cpuAndRamGatePassed: bool
    lower_ns: int
    upper_ns: int
    ticks_100ns: int
    private_ws_bytes: int


def need(ok, reason):
    if not ok:
        raise Hold(reason)


def hex_token(s):
    return type(s) is str and re.fullmatch(r"[0-9a-f]{32}", s) is not None


def valid_plan(plan):
    need(type(plan) is Plan and hex_token(plan.runner) and
         type(plan.image) is tuple and plan.image == HOST and plan.source == SOURCE and
         plan.tree == SOURCE_TREE and type(plan.shape) is tuple and plan.shape == WORKLOAD and
         type(plan.axis) is str and plan.axis in LATIN and
         type(plan.calibrationRounds) is int and 1 <= plan.calibrationRounds <= 3 and
         type(plan.matchedBlocks) is int and 1 <= plan.matchedBlocks <= 3 and
         all(x is True for x in plan[8:]), "same_host_plan_unverified")


def sequence(plan):
    """Fixed order: one A/A round before A/B, additional A/A rounds after it."""
    valid_plan(plan)
    orders = LATIN[plan.axis]
    def calibration(round_index):
        return tuple((f"aa{round_index}", role) for role in orders[round_index] for _ in range(2))
    rows = calibration(0)
    rows += tuple((f"match{i}",role) for i in range(plan.matchedBlocks) for role in orders[i])
    for i in range(1, plan.calibrationRounds):
        rows += calibration(i)
    return rows


def valid_arm(arm, plan, index, role, used):
    need(type(arm) is Arm and arm.runner == plan.runner and arm.role == role and
         type(arm.binary) is tuple and arm.binary == STOCK[role] and
         type(arm.ordinal) is int and arm.ordinal == index and
         type(arm.shape) is tuple and arm.shape == plan.shape and
         all(x is True for x in arm[7:13]), "arm_identity_or_admission_unverified")
    need(hex_token(arm.freshProfile) and hex_token(arm.ownedJob) and
         arm.freshProfile != arm.ownedJob and arm.freshProfile not in used and arm.ownedJob not in used,
         "arm_profile_or_job_scope_reused")
    used.update((arm.freshProfile,arm.ownedJob))
    need(all(type(x) is int for x in arm[13:]) and
         MIN_NS <= arm.lower_ns <= arm.upper_ns <= MAX_NS and arm.ticks_100ns >= 0 and
         Fraction(arm.ticks_100ns * 10_000, arm.lower_ns) <= MAX_CPU and
         0 < arm.private_ws_bytes <= MAX_RAM_B, "arm_metrics_outside_bounds")
    return arm


def cpu_limits(arm):
    v = arm.ticks_100ns * 10_000
    return Fraction(v, arm.upper_ns), Fraction(v * 2, arm.lower_ns + arm.upper_ns), Fraction(v, arm.lower_ns)


def aa_noise(arms):
    # Include the full within-browser pre/post calibration range. Adjacent
    # same-browser pairs alone can miss a persistent time trend.
    points = [arm for pair in arms for arm in pair]
    limits = [cpu_limits(arm) for arm in points]
    cpu = max(CPU_FLOOR_PP, max(t[2] for t in limits) - min(t[0] for t in limits))
    ram = max(RAM_FLOOR_B,
              max(a.private_ws_bytes for a in points) - min(a.private_ws_bytes for a in points))
    return cpu, ram


def compare_pairs(pairs, guard):
    def lower(a, b):
        return (cpu_limits(b)[0] - cpu_limits(a)[2] > guard[0] and
                b.private_ws_bytes - a.private_ws_bytes > guard[1])
    if all(lower(a,b) for a,b in pairs):
        return "dexerion_lower_both_every_block"
    if all(lower(b,a) for a,b in pairs):
        return "dexerion_higher_both_every_block"
    return "joint_direction_unresolved"


def bounded_number(number, places):
    # Output only aggregate metric values, no arm precision/raw timestamps.
    return float(round(Fraction(number), places))


def upward_guard(number, places):
    # Round thresholds upwards so displayed precision cannot weaken the band.
    value = Fraction(number) * (10 ** places)
    ceil = -(-value.numerator // value.denominator)
    return float(Fraction(ceil, 10 ** places))


def project_exploratory(plan, arms):
    expected = sequence(plan)
    need(type(arms) is tuple and len(arms) == len(expected), "matched_plan_incomplete")
    used, roles = {plan.runner}, {role:[] for role in STOCK}
    calibration = [{role:[] for role in STOCK} for _ in range(plan.calibrationRounds)]
    matches = [{} for _ in range(plan.matchedBlocks)]
    for i, ((phase, role), raw) in enumerate(zip(expected, arms, strict=True)):
        arm = valid_arm(raw, plan, i, role, used)
        if phase.startswith("aa"):
            calibration[int(phase[2:])][role].append(arm)
        else:
            matches[int(phase[5:])][role] = arm
            roles[role].append(arm)
    noise = {role:aa_noise([round_rows[role] for round_rows in calibration]) for role in STOCK}
    against = {}
    for other in ("edge", "chrome"):
        guard = (noise["dexerion"][0] + noise[other][0], noise["dexerion"][1] + noise[other][1])
        against[other] = {
            "jointDirection":compare_pairs([(b["dexerion"], b[other]) for b in matches], guard),
            "cpuGuardPercentagePoints":upward_guard(guard[0], 3),
            "privateWorkingSetGuardMiB":upward_guard(Fraction(guard[1], MIB), 1),
        }
    result = {
        "lane":OUTPUT_LANE, "status":"exploratory_only", "retainedTabs":10,
        "matchedBlocks":len(matches), "completeLatinCycle":len(matches)==3, "axis":plan.axis,
        "sameHostAAPairsPerBrowser":len(calibration),
        "median": {
            role:{
                "cpuPctOneLogicalCore":bounded_number(median(cpu_limits(a)[1] for a in rows), 3),
                "privateWorkingSetMiB":bounded_number(median(Fraction(a.private_ws_bytes, MIB) for a in rows), 1),
            } for role,rows in roles.items()
        },
        "against":against,
        "gpu":None, "power":None,
    }
    return result
