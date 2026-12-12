"""Stock-only Windows pilot with bounded aggregates. No product, GPU or power claims."""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
from secrets import token_hex

import qualify_retained as q
import retained_exploratory_score as stats


WORKFLOW_SUFFIX = '/.github/workflows/dexerion-windows-retained-tabs-exploratory.yml@refs/heads/E-dev'
EXPECTED_ROUNDS = 2
EXPECTED_MATCHES = 3
AXIS = "forward"


def fixed_scope(native, env):
    q.v6.need(env.get("GITHUB_WORKFLOW_REF") == q.REPOSITORY + WORKFLOW_SUFFIX,
              "unsupported_review_host")
    # Same native owned lifetime and physical viewport preflight as qualification.
    q.verified_host(env, {"workPx":q.natural.WORK,"screenPx":q.natural.SCREEN})
    q.verified_host(env, q.v6.host_controls(native))


def stocks_for(a):
    q.v6.need(a.source == q.v6.SOURCE == stats.SOURCE
              and a.source_tree == q.v6.SOURCE_TREE == stats.SOURCE_TREE and
              q.LANE == stats.QUALIFIED_SHAPE and q.natural.RGB_SHA == stats.MASKED_RGB and
              q.v6.SCENE_SHA == stats.SCRIPT_SCENE, "fixture_source_changed")
    from hashlib import sha256
    q.v6.need(sha256(q.v6.vis.scene_html()).hexdigest() == stats.SCRIPT_SCENE,
              "fixture_source_changed")
    width, height = q.natural.TARGET
    expected = b"".join(q.v6.vis.view_clip(width,height,q.v6.vis.scene_rgb(width,height),width,height))
    q.v6.need(len(expected) == q.natural.COMPARED * 3 and sha256(expected).hexdigest() == q.natural.RGB_SHA,
              "fixture_source_changed")
    specs = {}
    for role, (version, digest, _) in stats.STOCK.items():
        spec = q.v6.stable_binary(role, getattr(a,role), version)
        q.check_asset_pin(role,spec,digest,stats.STOCK["dexerion"][2])
        specs[role] = spec
    return specs


def pilot(native, specs, *, make_token=token_hex):
    plan = stats.Plan(make_token(16), stats.HOST, stats.SOURCE, stats.SOURCE_TREE,
        stats.WORKLOAD, AXIS, EXPECTED_ROUNDS, EXPECTED_MATCHES, True, True, True, True)
    arms = []
    for ordinal, (_phase,role) in enumerate(stats.sequence(plan)):
        samples = []
        # The call returns only after exact post-sweep/owned job cleanup,
        # and it is the only writer of the private scalar sample record.
        admitted = q.qualify_arm(native,role,specs[role],private_sink=samples.append)
        q.v6.need(admitted is True and len(samples)==1, "owned_collector_unavailable")
        arm = stats.Arm(plan.runner,role,stats.STOCK[role],ordinal,make_token(16),make_token(16),
            stats.WORKLOAD,True,True,True,True,True,True,*samples[0])
        arms.append(arm)
    for spec in specs.values():
        q.v6.ensure_assets(spec)
    return stats.project_exploratory(plan,tuple(arms))


def held():
    # A failure exports no partial results: setup/order/limits are
    # part of the jointly predeclared pilot, not choices after observing data.
    return {"lane":stats.OUTPUT_LANE,"status":"hold","why":"scope_or_complete_matched_pilot_unverified",
            "gpu":None,"power":None}


def main(argv=None):
    p=argparse.ArgumentParser(description=__doc__)
    for role in stats.STOCK:
        p.add_argument("--"+role,required=True)
    p.add_argument("--source",required=True)
    p.add_argument("--source-tree",required=True)
    p.add_argument("--receipt",required=True)
    a=p.parse_args(argv)
    try:
        q.v6.need(os.name=="nt", "unsupported_review_host")
        import win32_native as native
        fixed_scope(native,os.environ)
        result=pilot(native,stocks_for(a))
        rc=0
    except Exception:
        result,rc=held(),1
    q.v6.private_receipt(Path(a.receipt),result)
    return rc


if __name__=="__main__":
    raise SystemExit(main())
