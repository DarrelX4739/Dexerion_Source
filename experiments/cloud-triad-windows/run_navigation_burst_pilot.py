"""Fixed 3-arm owned CPU attribution pilot for one exact synthetic navigation."""
from __future__ import annotations

import json
import os
from pathlib import Path
import re
import sys
import tempfile
import time
from urllib.parse import urlsplit

import navigation_burst_cpu as cpu
import navigation_burst_fixture as fixture
import run_article_cpu_ram as read
import run_article_native_reference as native_reference
from reviewed_runtime_custody import LOCK_FILE

ADMISSION = "reviewed-dfe4-foreground-navigation-pilot-v1"
PREVIOUS_CUSTODY = "48951499415"
PREVIOUS_VISIBLE = "48954146482"
EXPECTED_MANIFEST = "23d21642a2785ee1e069d1626f826c2f4fd031eca7f9a5785d6ffb20588cc890"
FORMAT = "dexerion-hosted-win-foreground-navigation-pilot-v1"
SAMPLER_REASONS = frozenset((
    "burst_anchor_invalid", "burst_batch_invalid", "burst_counter_invalid",
    "burst_start_invalid", "burst_clock_invalid", "burst_late_or_early",
    "burst_enter_anchor_invalid", "burst_enter_adapter_invalid", "burst_overlapping_endpoints",
    "burst_point_invalid", "burst_trace_incomplete", "burst_cumulative_invalid",
    "burst_cpu_bound_invalid", "owned_browser_not_foreground", "lifetime_cpu_unreadable",
    "native_input_not_delivered", "article_window_unverified",
))
STATUS = SAMPLER_REASONS | frozenset(("runtime_custody", "reference_assets", "same_job_visible_reference",
                    "fixture_setup", "baseline_visible", "target_input_or_sampling",
                    "target_visible", "transport_finish", "receipt_unverified"))


class Hold(RuntimeError):
    pass


def need(ok):
    if not ok:
        raise Hold()


def check_address(url):
    need(type(url) is str and url.isascii() and 15 < len(url) < 190)
    u = urlsplit(url)
    need(u.scheme == "http" and u.hostname == "127.0.0.1" and
         type(u.port) is int and 1024 <= u.port < 65536 and not u.username and
         not u.password and not u.fragment and not u.query and
         re.fullmatch(r"/[A-Za-z0-9_/-]+", u.path) and "//" not in u.path)
    return u


def prepare_url(job, hwnd, url):
    check_address(url)
    read.chord(job, hwnd, 0x4C)
    time.sleep(0.25)
    pairs = tuple(row for x in url for row in ((0, ord(x), 4), (0, ord(x), 6)))
    read.key(job, hwnd, pairs)


def press_enter(job, hwnd):
    read.key(job, hwnd, ((0x0D,0,0),(0x0D,0,2)))


def capture_owned(job, hwnd, *, clock=time.perf_counter_ns, sleep=time.sleep):
    # The collector's very first edge must be no more than one bucket ahead.
    # Center it in that admission range, while retaining all two seconds of
    # measured pre-Enter history. Do not widen the existing late or focus limits.
    enter = clock() + cpu.PRE * cpu.STEP_NS + cpu.STEP_NS // 2
    return cpu.collect_owned(job, hwnd, lambda: press_enter(job, hwnd), enter_due=enter,
                             clock=clock, sleep=sleep)


def arm(assets, area, reference, *, note):
    assets.ensure()
    need(assets.verify_runtime() == EXPECTED_MANIFEST)
    spec = assets.images["candidate"]
    with tempfile.TemporaryDirectory(dir=area, prefix="foreground-nav-clean-") as path:
        note("fixture_setup")
        with fixture.serve() as (ledger, (baseline_url, target_url)):
            a, b = check_address(baseline_url), check_address(target_url)
            need(a.netloc == b.netloc and a.path != b.path)
            opts = read.start_args("candidate", spec, Path(path))
            with read.win.OwnedJob(spec["path"], opts, spec["path"].parent) as job:
                note("baseline_visible")
                hwnd = job.window(timeout=30)
                job.activate(hwnd, width=960, height=680)
                time.sleep(1.25)
                prepare_url(job, hwnd, baseline_url)
                press_enter(job, hwnd)
                # Old vetted physical fixture geometry and baseline slot, before any CPU bins.
                read.fit(job, hwnd, "candidate")
                job.assert_foreground(hwnd)
                time.sleep(4.0)
                before = read.raw_capture(job, hwnd)
                fixture.verify_view(before, slot=0, **reference)
                prepare_url(job, hwnd, target_url)
                ledger.arm_target()
                note("target_input_or_sampling")
                try:
                    trace = capture_owned(job, hwnd)
                except Exception as err:
                    # Keep a closed source-backed diagnosis rather than echoing
                    # arbitrary details, operation strings, timestamps or paths.
                    if type(err) in (cpu.core.Hold, read.win.Hold) and len(err.args) == 1:
                        reason = err.args[0]
                        if type(reason) is str and reason in SAMPLER_REASONS:
                            note(reason)
                    raise
                note("target_visible")
                # One witness after the last bin, not after an arbitrary retry or poll.
                after = read.raw_capture(job, hwnd)
                fixture.verify_visible(before, after, **reference)
                job.close(hwnd)
        note("transport_finish")
        ledger.finish(enter_left_ns=trace.press.left, enter_right_ns=trace.press.right,
                      last_cpu_left_ns=trace.points[-1].left)
    assets.ensure()
    need(assets.verify_runtime() == EXPECTED_MANIFEST)
    return cpu.summarize(trace)


def run(argv, note):
    env = os.environ
    note("runtime_custody")
    need(type(argv) is list and len(argv) == 1 and type(argv[0]) is str and
         env.get("DX_NAVIGATION_BURST_ADMISSION") == ADMISSION and
         env.get("DX_ARTICLE_RUNTIME_MANIFEST_SHA") == EXPECTED_MANIFEST and
         env.get("DX_ARTICLE_APPROVED_PRIOR_RUN_ID") == PREVIOUS_CUSTODY and
         env.get("DX_ARTICLE_APPROVED_REFERENCE_RUN_ID") == PREVIOUS_VISIBLE and
         env.get("GITHUB_RUN_ID") not in (PREVIOUS_CUSTODY, PREVIOUS_VISIBLE) and
         env.get("DX_ARTICLE_NATIVE_REFERENCE_STAGE") == native_reference.STAGE and
         "DX_ARTICLE_REFERENCE_SHA" not in env)
    area = read.reviewed_scope(env)
    manifest = area / LOCK_FILE
    need(manifest.resolve(strict=True) == manifest and read.digest(manifest) == EXPECTED_MANIFEST)
    images = {role:env["DX_"+tag] for role,tag in (
        ("candidate","DFE4"),("beta","BETA"),("edge","EDGE"))}
    assets = read.Assets(area, images, env["DX_EDGE_ENGINE"], env)
    need(assets.verify_runtime() == EXPECTED_MANIFEST)
    note("reference_assets")
    node = Path(argv[0])
    worker = area / "harness" / "experiments" / "cloud-triad-windows" / "reviewed_article_ocr.cjs"
    modules = Path(env["GITHUB_WORKSPACE"]).resolve(strict=True) / "exact-beta-src" / "code" / "build" / "node_modules"
    note("same_job_visible_reference")
    # The earlier job is an admission check, not a source of interchangeable
    # pixels. Existing independent OCR validates the same-job baseline/target bodies.
    digest = native_reference.produce_same_job_reference(assets,area,node,worker,modules)
    reference = read.reference_inputs(area,area/"private-article-reference.json",digest,env)
    need(reference["approved_reference_sha256"] == digest)
    samples = [arm(assets, area, reference, note=note) for _ in range(3)]
    note("receipt_unverified")
    return {"format":FORMAT, "state":"one_build_one_plain_navigation_diagnostic_only",
            "assetManifestSha256":EXPECTED_MANIFEST,"referenceSha256":digest,
            "binsMeasureOwnedCpuOnly":True, "comparisonValid":False, "roleBreakdown":None,
            "gpu":None,"power":None,"score":None, "samples":samples}


def main():
    phase = "runtime_custody"
    def note(next_phase):
        nonlocal phase
        need(next_phase in STATUS)
        phase = next_phase
    try:
        data = run(sys.argv[1:],note)
        line = json.dumps(data,separators=(",",":"),allow_nan=False)
        need(0 < len(line) <= 8192)
    except Exception:
        print("DEX_NAVIGATION_BURST_HOLD " + phase)
        return 1
    print("DEX_NAVIGATION_BURST_PILOT " + line)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
