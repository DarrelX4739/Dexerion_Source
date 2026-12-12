"""Private, pure Stage-2 W04 contract; no native calls, staging or parser.

The reviewed native caller owns every provenance/admission assertion. Neither
this unconnected proof reducer nor any synthetic example creates that evidence.
"""
from dataclasses import dataclass
from fractions import Fraction
import re

import retained_exploratory_score as retained

FORMAT = "dexerion-s-w04-quiet-ten-cpu-private-ram-v1"
SOURCE = "c5958fef8a1417ae2038472bba5a4f04bf28b844"
TREE = "d4f8cefcaac5f62f79435f6e97707ef0f3fb6ac4"
EDGE_EXE = retained.STOCK["edge"][1]
EDGE_DLL = "a2ac3aaf0d57e88a493675d1589d36f93c244b2a5dba59849dd7e4b514a0ddf3"
EDGE_VERSION = retained.STOCK["edge"][0]
SHA = re.compile(r"[0-9a-f]{64}\Z")
RUN = re.compile(r"[1-9][0-9]{0,20}\Z")
OLD_STOCK_RUN = "48935017474"
S,E = "s_source_build","signed_edge"
AB = ((S,E),(E,S),(E,S),(S,E))
SCHEDULE = ((S,S),(E,E)) + AB + ((E,E),(S,S))
TARGET = Fraction(1, 5)


@dataclass(frozen=True)
class StageSeal:
    stage_run: str
    source: str
    tree: str
    runtime_sha: str
    s_exe: str
    s_asar: str
    edge_exe: str
    edge_dll: str
    edge_version: str
    old_stage_reviewed_no_launch: bool


@dataclass(frozen=True)
class Plan:
    seal: StageSeal
    run: str
    guest: str
    host_image: tuple
    workload: tuple
    independent_runtime_reproduced: bool
    native_host_and_workload_prequalified: bool
    complete_order_registered_before_measurement: bool


@dataclass(frozen=True)
class Sample:
    # Already admitted by the only private sink of qualify_retained.qualify_arm,
    # after the output, lifetime, cleanup and full staged-runtime rechecks.
    runtime_sha: str
    run: str
    raw: retained.Arm


def _sha(v):
    return type(v) is str and SHA.fullmatch(v) is not None


def _run(v):
    return type(v) is str and RUN.fullmatch(v) is not None and v != OLD_STOCK_RUN


def _check_plan(p):
    retained.need(type(p) is Plan and type(p.seal) is StageSeal,"fresh_stage1_authority_missing")
    u = p.seal
    retained.need(_run(u.stage_run) and _run(p.run) and p.run != u.stage_run
                  and (u.source,u.tree) == (SOURCE,TREE)
                  and (u.edge_exe,u.edge_dll,u.edge_version) == (EDGE_EXE,EDGE_DLL,EDGE_VERSION)
                  and all(_sha(i) for i in (u.runtime_sha,u.s_exe,u.s_asar))
                  and u.s_asar != retained.STOCK["dexerion"][2]
                  and u.old_stage_reviewed_no_launch is True and p.independent_runtime_reproduced is True,
                  "fresh_stage1_authority_missing")
    retained.need(retained.hex_token(p.guest) and p.host_image == retained.HOST
                  and p.workload == retained.WORKLOAD and p.native_host_and_workload_prequalified is True
                  and p.complete_order_registered_before_measurement is True,
                  "current_cohort_unverified")
    return {S:("1.0.0",u.s_exe,u.s_asar), E:(EDGE_VERSION,EDGE_EXE,EDGE_DLL)}


def _sample(value,p,expected,role,ordinal,used):
    retained.need(type(value) is Sample and value.runtime_sha==p.seal.runtime_sha and
                  value.run==p.run and type(value.raw) is retained.Arm,"fresh_arm_custody_missing")
    a=value.raw
    retained.need(a.runner==p.guest and a.role==role and a.binary==expected[role]
                  and type(a.ordinal) is int and a.ordinal==ordinal and a.shape==p.workload
                  and all(x is True for x in a[7:13]),"fresh_arm_not_admitted")
    retained.need(retained.hex_token(a.freshProfile) and retained.hex_token(a.ownedJob)
                  and a.freshProfile!=a.ownedJob and a.freshProfile not in used and a.ownedJob not in used,
                  "fresh_profile_or_job_reused")
    retained.need(all(type(x) is int for x in a[13:])
                  and retained.MIN_NS<=a.lower_ns<=a.upper_ns<=retained.MAX_NS
                  and 0<=a.ticks_100ns and 0<a.private_ws_bytes<=retained.MAX_RAM_B
                  and retained.cpu_limits(a)[2]<=retained.MAX_CPU,"fresh_arm_bounds_unverified")
    used.update((a.freshProfile,a.ownedJob))
    return a


def _metric(pairs, guard, read):
    # Each pair is normalized to (S, Edge), never pooled across roles.
    delta=[]
    for s,e in pairs:
        sl,sh=read(s)
        el,eh=read(e)
        delta.append((el-sh-guard,eh-sl+guard,el))
    lower=all(x[0]>0 for x in delta)
    higher=all(x[1]<0 for x in delta)
    # Do not publish fragile ratios: even the requested 20% of every Edge
    # lower bound must lie strictly above the full combined same-guest guard.
    supported=all(TARGET*x[2] > guard for x in delta)
    conservative = min((x[0]/x[2] for x in delta)) if lower and supported else None
    return {
        "guard":guard,
        "direction":"s_lower_all_four" if lower else "s_higher_all_four" if higher else "unresolved",
        "edgeMinusSAbsoluteRangeWithGuard":(min(x[0] for x in delta),max(x[1] for x in delta)),
        "lowerBoundReductionBasisPoints":int(10_000*conservative) if conservative is not None else None,
        "target20Percent":"supported_for_this_metric" if conservative is not None and conservative >= TARGET
                          else "not_established",
        "percentageSuppression":"edge_baseline_inside_20percent_noise_resolution"
                                if not supported else None,
    }


def evaluate(plan, pairs):
    held={"format":FORMAT,"state":"hold","measurements":None,"gpu":"held_unmeasured",
          "energy":"held_unmeasured","score":None,"nativeVerified":False}
    try:
        expected=_check_plan(plan)
        retained.need(type(pairs) is tuple and len(pairs)==len(SCHEDULE),"incomplete_cohort")
        used={plan.guest}
        seen=[]
        for j, ((a,b), pair) in enumerate(zip(SCHEDULE,pairs,strict=True)):
            retained.need(type(pair) is tuple and len(pair)==2,"incomplete_cohort")
            x=_sample(pair[0],plan,expected,a,2*j,used)
            y=_sample(pair[1],plan,expected,b,2*j+1,used)
            seen.append((x,y))
    except retained.Hold as exc:
        return {**held,"reason":str(exc)}
    # Two same-build pairs per role: one before and one after. Use the full
    # min/max outward span from the historical pure guard, not only the two
    # adjacent differences, and never borrow the historical Edge noise values.
    sn=retained.aa_noise((seen[0],seen[7]))
    en=retained.aa_noise((seen[1],seen[6]))
    matched=tuple(pair if pair[0].role==S else pair[::-1] for pair in seen[2:6])
    cpu=_metric(matched,sn[0]+en[0],
                lambda a: (retained.cpu_limits(a)[0],retained.cpu_limits(a)[2]))
    ram=_metric(matched,sn[1]+en[1],
                lambda a: (Fraction(a.private_ws_bytes),Fraction(a.private_ws_bytes)))
    return {**held,"state":"dry-contract-only","futureReceiptClass":"same_guest_cpu_private_ram_diagnostic_only",
            "matchedPairs":4,"sameBuildPairsPerRole":2,
            "measurements":{"cpuPercentagePointsOfOneCore":cpu,"privateResidentBytesAtEndpoint":ram}}
