"""No CLI. Pre-metrics independent Beta verifier, pending an approved host gate.

The caller must be an immutable, separately reviewed same-job workflow. The
older inert workflow never imports this helper and remains intentionally held.
"""
from __future__ import annotations

import os
from pathlib import Path

import cloud_reading_fixture as f
import reviewed_article_reference as semantic
import run_article_cpu_ram as runner

STAGE="reviewed-same-job-reference-v1"
MAX_KEYS=17
MAX_BYTES=36_000_000

class RawReference:
    """Collect the exact native captures in memory with no OCR in native timing."""
    def __init__(self):
        self._items={}
        self._bytes=0

    def capture(self,raw,seen):
        semantic.require(type(raw) is bytes and type(seen) is f.Seen and
                         type(seen.slot) is int and type(seen.offset) is int)
        k=(seen.slot,seen.offset)
        if k in self._items:
            # The later reference tail will re-compare the whole exact region.
            semantic.require(self._items[k][1].content_sha256==seen.content_sha256)
            return
        size=self._bytes+len(raw)
        semantic.require(len(self._items)<MAX_KEYS and size<=MAX_BYTES)
        self._items[k]=(raw,seen)
        self._bytes=size

    def take(self,before,trace):
        expected={(r.slot,r.offset):r for r in before}
        expected.update({(e.output.slot,e.output.offset):e.output for e in trace[1]})
        semantic.require(set(expected)==set(self._items))
        out=[]
        for k in sorted(self._items):
            raw,seen=self._items[k]
            semantic.require(seen==expected[k])
            out.append(semantic.from_owned_capture(raw,seen))
        self._items.clear()
        self._bytes=0
        return tuple(out)


def produce_same_job_reference(assets,area,node,worker,modules):
    """Staging API, not delegated or self-authorizing.

    Assets verifies the independently pinned immutable runtime-custody
    across candidate/Beta/Edge before AND after this reference, never
    accepting any first-seen bytes as a baseline. No guard or approval
    digest -> no native action. Node comes from the exact hosted tool path.
    """
    env=os.environ
    priv=runner.reviewed_scope(env)
    semantic.require(area==priv and type(assets) is runner.Assets
                     and type(assets.images) is dict and tuple(assets.images)==runner.ROLES
                     and env.get("DX_ARTICLE_NATIVE_REFERENCE_STAGE")==STAGE
                     and env.get("DX_ARTICLE_REFERENCE_SHA",None) is None)
    install_root=Path(env["GITHUB_WORKSPACE"]).resolve(strict=True)
    promised=env.get("DX_ARTICLE_RUNTIME_MANIFEST_SHA","")
    node_sha=env.get("DX_ARTICLE_OCR_NODE_SHA","")
    worker_sha=env.get("DX_ARTICLE_OCR_WORKER_SHA","")
    target=priv/"private-article-reference.json"
    forbidden=priv/"private-article-measurement.json"
    semantic.require(runner.HEX64.fullmatch(promised) and runner.HEX64.fullmatch(node_sha) and runner.HEX64.fullmatch(worker_sha)
                     and type(node) is type(priv) and node.is_absolute() and node.resolve(strict=True)==node
                     and node.name.lower()=="node.exe" and runner.digest(node)==node_sha
                     and worker==priv/"harness"/"experiments"/"cloud-triad-windows"/"reviewed_article_ocr.cjs"
                     and runner.digest(worker)==worker_sha
                     and modules==install_root/"exact-beta-src"/"code"/"build"/"node_modules"
                     and not target.exists() and not target.is_symlink()
                     and not forbidden.exists() and not forbidden.is_symlink())
    assets.ensure()
    semantic.require(assets.verify_runtime()==promised)
    semantic.verify_dependency_scope(node,worker,modules,priv)
    control=runner.v.host_controls(runner.win)
    semantic.require(control=={
        "interactiveDefaultDesktop":True,"nativeRgbWitness":True,
        "bornExitedChildCredited":True,"screenPx":[1024,768],"workPx":[1024,720],
    })
    # A single independent fresh Beta job, no CPU/RAM queries. All runtime
    # binaries/fixtures remain independent of the later 3+6 browser jobs.
    collection=RawReference()
    before,after,delivered,trace,metrics=runner.drive_arm(
        "beta",assets.images["beta"],priv,measuring=False,observe=collection.capture)
    semantic.require(metrics is None and delivered=={
        "fixtureDeliveries":5,"sameDocumentInstanceVerified":False,
        "continuousBackgroundLivenessVerified":False,
    })
    # Native Job + server completely closed before worker, parsing or digest minting.
    crops=collection.take(before,trace)
    rows,digest=semantic.worker(node,worker,modules,priv,crops)
    del crops
    f.retention_visible(before,after,delivered,trace[2],reviewed_reference=rows,
                        approved_reference_sha256=digest)
    # This validates the reference captured native scroll direction, input timing,
    # complete route and exact set of expected offsets on this independent arm.
    f._trace(*trace,f._reviewed_refs(rows,digest))
    assets.ensure()
    semantic.require(assets.verify_runtime()==promised and runner.digest(node)==node_sha and runner.digest(worker)==worker_sha
                     and not forbidden.exists() and not forbidden.is_symlink())
    payload={
        "format":"dexerion-article-same-job-optical-reference-v1",
        "cohort":f.REVIEW_COHORT,"runnerRunId":env["GITHUB_RUN_ID"],"runnerImage":env["ImageVersion"],
        "source":"independent_native_article_content_control","rows":rows,"referenceSha256":digest,
    }
    runner.v.private_receipt(target,payload)
    # Read back and verify the canonical private file before returning its digest.
    runner.reference_inputs(priv,target,digest,env)
    return digest
