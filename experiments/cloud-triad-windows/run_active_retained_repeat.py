"""Predeclared same-browser stock repeatability pilot; never a comparison score."""
from __future__ import annotations

import argparse
from fractions import Fraction
import json
import os
from pathlib import Path
from secrets import token_hex
import sys
import time
from typing import NamedTuple

import qualify_retained as q
import run_active_retained as activity
import run_retained_exploratory as stock
import active_switch_contract as contract

LANE="windows-retained-ten-active-stock-repeat-v1"
WORKFLOW="/.github/workflows/dexerion-windows-retained-active-repeat.yml@refs/heads/E-dev"
ORDER=("dexerion","edge","chrome","chrome","edge","dexerion")
BUDGET_NS=960_000_000_000
REASONS=activity.CLOSED_REASONS|{"stock_repeat_bracket_unverified","stock_repeat_identity_unverified",
                     "stock_repeat_pair_incomplete","stock_repeat_projection_unverified"}


class Arm(NamedTuple):
    role: str
    ordinal: int
    ticket: str
    reference: contract.Reference
    cpu_ticks_100ns: int
    resident_bytes: int


def need(test,reason):
    contract.need(test,reason)


def validated(arm,i):
    need(type(arm) is Arm and type(arm.ordinal) is int and arm.ordinal==i
         and arm.role==ORDER[i] and contract.token(arm.ticket),"stock_repeat_identity_unverified")
    contract.check_reference(arm.reference)
    need(type(arm.cpu_ticks_100ns) is int and 0<=arm.cpu_ticks_100ns<=2**49
         and type(arm.resident_bytes) is int and 0<arm.resident_bytes<=2**44,
         "stock_repeat_bracket_unverified")
    t=arm.reference
    # 100 ns to ns, then fractional one logical core -> percentage points.
    low=Fraction(arm.cpu_ticks_100ns*10_000,t.end_right_ns-t.start_left_ns)
    high=Fraction(arm.cpu_ticks_100ns*10_000,t.end_left_ns-t.start_right_ns)
    need(0<=low<=high<=100*1024,"stock_repeat_bracket_unverified")
    return (low,high,arm.resident_bytes)


def bound_milli(x,upper=False):
    scaled=x*1000
    return ((scaled.numerator+scaled.denominator-1)//scaled.denominator if upper
            else scaled.numerator//scaled.denominator)


def admitted_view(arms):
    need(type(arms) is tuple and len(arms)==len(ORDER),"stock_repeat_pair_incomplete")
    enclosed=[validated(a,i) for i,a in enumerate(arms)]
    need(len({a.ticket for a in arms})==len(ORDER),"stock_repeat_identity_unverified")
    need(all(l.reference.ram_end_ns<r.reference.start_left_ns for l,r in zip(arms,arms[1:])),
         "stock_repeat_bracket_unverified")
    pairs={}
    for role in contract.ROLES:
        x,y=(v for r,v in zip(ORDER,enclosed) if r==role)
        cpus=[[bound_milli(v[0]),bound_milli(v[1],upper=True)] for v in (x,y)]
        # Conservative upper bound on absolute disagreement, computed from rounded
        # outward preview intervals, not a significance result or cross-arm ranking.
        pairs[role]={"ownedCpuMilliPercentagePointIntervals":cpus,
                     "maxCpuDisagreementMilliPercentagePoints":max(cpus[0][1]-cpus[1][0],
                                                                    cpus[1][1]-cpus[0][0]),
                     "privateResidentBytes":[x[2],y[2]],
                     "privateResidentDisagreementBytes":abs(x[2]-y[2])}
    return {"lane":LANE,"status":"stock_repeatability_pilot_only","sameBrowserPairs":3,
            "switchesPerArm":contract.STEPS,"pairs":pairs,"comparativeScore":None,
            "observerOverheadMeasured":False,"gpu":None,"power":None}


def run(native,specs,*,clock=time.perf_counter_ns,make_ticket=token_hex,qualify=activity.qualify_arm):
    host=make_ticket(16)
    end=clock()+BUDGET_NS
    pins=activity.exact_payload_pins()
    arms=[]
    for i,role in enumerate(ORDER):
        need(clock()+90_000_000_000<end,"active_qualification_budget")
        evidence=[]
        admitted=qualify(native,role,specs[role],host,pins,private_resource_sink=evidence.append)
        need(admitted is True and len(evidence)==1,"stock_repeat_pair_incomplete")
        arms.append(Arm(role,i,make_ticket(16),*evidence[0]))
    need(clock()<end,"active_qualification_budget")
    for spec in specs.values():
        q.v6.ensure_assets(spec)
    return admitted_view(tuple(arms))


def held(reason):
    return {"lane":LANE,"status":"hold","reason":reason if type(reason) is str and reason in REASONS
            else "stock_repeat_projection_unverified","comparativeScore":None,"gpu":None,"power":None}


def validate_projection(data):
    keys={"lane","status","sameBrowserPairs","switchesPerArm","pairs",
          "comparativeScore","observerOverheadMeasured","gpu","power"}
    need(type(data) is dict and set(data)==keys and data["lane"]==LANE
         and data["status"]=="stock_repeatability_pilot_only" and data["observerOverheadMeasured"] is False
         and type(data["sameBrowserPairs"]) is int and data["sameBrowserPairs"]==3
         and type(data["switchesPerArm"]) is int and data["switchesPerArm"]==contract.STEPS
         and data["comparativeScore"] is data["gpu"] is data["power"] is None,
         "stock_repeat_projection_unverified")
    r=data["pairs"]
    need(type(r) is dict and set(r)==set(contract.ROLES),"stock_repeat_projection_unverified")
    for pair in r.values():
        need(type(pair) is dict and set(pair)=={"ownedCpuMilliPercentagePointIntervals",
             "maxCpuDisagreementMilliPercentagePoints","privateResidentBytes","privateResidentDisagreementBytes"},
             "stock_repeat_projection_unverified")
        intervals=pair["ownedCpuMilliPercentagePointIntervals"]
        resident=pair["privateResidentBytes"]
        dc=pair["maxCpuDisagreementMilliPercentagePoints"]
        dr=pair["privateResidentDisagreementBytes"]
        need(type(intervals) is list and len(intervals)==2 and all(type(a) is list and len(a)==2
             and all(type(z) is int for z in a) and 0<=a[0]<=a[1]<=102400000 for a in intervals)
             and type(resident) is list and len(resident)==2 and all(type(x) is int and 0<x<=2**44 for x in resident)
             and type(dc) is int and type(dr) is int
             and dc==max(intervals[0][1]-intervals[1][0],intervals[1][1]-intervals[0][0])
             and dr==abs(resident[0]-resident[1]),"stock_repeat_projection_unverified")
    return data


def project(path,rc):
    def unique(pairs):
        out={}
        for k,v in pairs:
            if k in out:
                raise ValueError
            out[k]=v
        return out
    try:
        need(type(rc) is int and rc in (0,1) and path.is_file() and not path.is_symlink(),
             "stock_repeat_projection_unverified")
        with path.open("rb") as f:
            b=f.read(8193)
        need(0<len(b)<=8192,"stock_repeat_projection_unverified")
        row=json.loads(b.decode("ascii"),object_pairs_hook=unique)
        if rc==0:
            return validate_projection(row),0
        expect=held(row.get("reason")) if type(row) is dict else held(None)
        if row==expect:
            return expect,1
    except (ValueError, OSError, TypeError, RecursionError):
        pass
    return held(None),1


def main(argv=None):
    p=argparse.ArgumentParser(description=__doc__)
    for role in contract.ROLES:
        p.add_argument("--"+role,required=True)
    for opt in ("source","source-tree","receipt"):
        p.add_argument("--"+opt,required=True)
    a=p.parse_args(argv)
    try:
        env=os.environ
        need(os.name=="nt" and env.get("GITHUB_WORKFLOW_REF")==q.REPOSITORY+WORKFLOW,"unsupported_review_host")
        import win32_native as native
        q.verified_host(env,{"workPx":q.natural.WORK,"screenPx":q.natural.SCREEN})
        q.verified_host(env,q.v6.host_controls(native))
        specs=stock.stocks_for(a)
        result,rc=run(native,specs),0
    except Exception as e:
        typed=(type(e) in {contract.Hold,q.FixtureHold,q.v6.Hold,ValueError} or
               type(e).__module__=="win32_native" and type(e).__name__=="Hold")
        result,rc=held(e.args[0] if typed and len(e.args)==1 else None),1
    q.v6.private_receipt(Path(a.receipt),result)
    return rc


if __name__=="__main__":
    if len(sys.argv)==4 and sys.argv[1]=="--project":
        data,code=project(Path(sys.argv[2]),int(sys.argv[3]))
        print("DEX_RETAINED_ACTIVE_STOCK_REPEAT "+json.dumps(data,separators=(",",":"),allow_nan=False))
        sys.exit(code)
    sys.exit(main())
