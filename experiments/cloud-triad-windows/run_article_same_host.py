"""One-shot hosted CPU/RAM private driver; no stand-alone/browser-only CLI."""
from __future__ import annotations

import os
from pathlib import Path
import re
import sys

import run_article_cpu_ram as measure
import run_article_native_reference as reference
from reviewed_runtime_custody import LOCK_FILE


def execute(argv):
    measure.need(type(argv) is list and len(argv)==1 and type(argv[0]) is str,"article_host_unverified")
    env=os.environ
    area=measure.reviewed_scope(env)
    prior=env.get("DX_ARTICLE_APPROVED_PRIOR_RUN_ID","")
    wanted=env.get("DX_ARTICLE_RUNTIME_MANIFEST_SHA","")
    measure.need(re.fullmatch(r"[1-9][0-9]{0,20}",prior) and prior!=env["GITHUB_RUN_ID"]
                 and measure.HEX64.fullmatch(wanted)
                 and env.get("DX_ARTICLE_NATIVE_REFERENCE_STAGE")==reference.STAGE
                 and not env.get("DX_ARTICLE_REFERENCE_SHA"),
                 "article_assets_unverified")
    lock=area/LOCK_FILE
    # This fresh job regenerated the real package inventory. Authority comes
    # from the previously reviewed stage hash, never from this observer.
    measure.need(lock.resolve(strict=True)==lock and measure.digest(lock)==wanted,
                 "article_assets_unverified")
    assets=measure.Assets(area,{role:env["DX_"+tag] for role,tag in
                          (("candidate","DFE4"),("beta","BETA"),("edge","EDGE"))},
                          env["DX_EDGE_ENGINE"],env)
    node=Path(argv[0])
    worker=area/"harness"/"experiments"/"cloud-triad-windows"/"reviewed_article_ocr.cjs"
    modules=Path(env["GITHUB_WORKSPACE"]).resolve(strict=True)/"exact-beta-src"/"code"/"build"/"node_modules"
    declared_sha=reference.produce_same_job_reference(assets,area,node,worker,modules)
    # Only the successful independent freshly closed Beta ref stage may set
    # this digest. The preflight has not measured any browser resources.
    measure.need(measure.HEX64.fullmatch(declared_sha),"article_optical_reference_unverified")
    manifest=area/"private-article-reference.json"
    trusted=measure.reference_inputs(area,manifest,declared_sha,env)
    measure.need(trusted["approved_reference_sha256"]==declared_sha,"article_optical_reference_unverified")
    os.environ["DX_ARTICLE_REFERENCE_SHA"]=declared_sha
    return measure.main([
        "--candidate",env["DX_DFE4"],"--beta",env["DX_BETA"],"--edge",env["DX_EDGE"],
        "--edge-engine",env["DX_EDGE_ENGINE"],"--receipt",str(area/"private-article-measurement.json"),
        "--optical-reference",str(manifest),"--approved-reference-sha256",declared_sha,
    ])


def main():
    # A provider process cannot set variables in its shell. The *same* trusted
    # Python parent publishes the narrow sanitized projector while it still
    # holds the independently generated digest; no broad new environment file.
    try:
        rc=execute(sys.argv[1:])
        where=measure.reviewed_scope(os.environ)
        return measure.main(["--project",str(where/"private-article-measurement.json"),str(rc)])
    except Exception:
        # No trace, address/paths, native screenshots, PIDs, accounts,
        # settings, buffers, worker text, or profile content in Actions output.
        print("HOLD: independent_stage_or_native_reference_unverified")
        return 1

if __name__=="__main__": raise SystemExit(main())
