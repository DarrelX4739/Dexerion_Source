"""Bound exact current S vs signed Edge native W04, CPU/private RAM only.

Not a workflow, staging engine, or standalone entry point. Only the separately
reviewed custody/host wrapper calls run_closed_cohort. A failed attempt never
exports a sub-cohort, stale receipt, or exception text.
"""
from collections.abc import Mapping
from fractions import Fraction
from hashlib import sha256
import json
from math import ceil, floor
import os
from pathlib import Path
from secrets import token_hex
import time

import qualify_retained as q
import retained_exploratory_score as old
import s_w04_test_contract as w

STAGE1_RUN = "48964551697"
STAGE1_JOB = "150601236909"
STAGE1_COMMIT = "87827463063bb915f97bb18a4098d159a431a648"
APPROVED_MANIFEST_SHA = "e154c79fe45631b99a5863a05260603d2eb32ba1d1ad40245c30dcec809868ce"
WORKFLOW_NAME = "dexerion-windows-s-w04-cpu-ram.yml"
WORKFLOW_REF = f"{q.REPOSITORY}/.github/workflows/{WORKFLOW_NAME}@refs/heads/E-dev"
ARM = "reviewed-s-w04-native-cpu-ram-v1"
COOPERATIVE_NS, MIN_TO_START_NS, HARD_NATIVE_NS = (1800 * 10**9, 120 * 10**9, 1980 * 10**9)
ROLE = {w.S: "dexerion", w.E: "edge"}
PORTABLE_MARKS = ("initial_load", "tab_opening", "pre_sweep", "timed", "post_sweep", "cleanup")
PREFIX = "DEX_S_W04_CPU_RAM "
RESULT = "native_cpu_private_ram_diagnostic_only"
HELD = "held_unmeasured"
MAX_LINE = 4096


class Hold(RuntimeError):
    """Fixed safe failure; original exception diagnostics stay private."""


def _need(ok):
    if not ok:
        raise Hold("s_w04_native_cohort_unverified")


def _scope(native, env):
    # No CLI or generic user-provided path; enclosing reviewed workflow
    # separately validates exact current Git commit and public zero-cost host.
    _need(os.name == "nt" and env.get("GITHUB_WORKFLOW_REF") == WORKFLOW_REF and
          env.get("DX_S_W04_ARM") == ARM)
    run = env.get("GITHUB_RUN_ID", "")
    _need(w._run(run) and run != STAGE1_RUN)
    area = Path(env["DX_SCOPE"])
    temp = Path(env["RUNNER_TEMP"]).resolve(strict=True)
    _need(area.is_absolute() and area.resolve(strict=True) == area and area.parent == temp)
    home = area / "harness" / "experiments" / "cloud-triad-windows"
    _need(Path(__file__).resolve(strict=True) == home / "run_s_w04_cpu_ram.py" and
          Path(native.__file__).resolve(strict=True) == home / "win32_native.py")
    q.verified_host(env, {"workPx": q.natural.WORK, "screenPx": q.natural.SCREEN})
    return area, run


def _optics():
    _need(q.LANE == old.QUALIFIED_SHAPE and q.COUNT == 10 and
          q.natural.TARGET == (890, 615) and q.natural.COMPARED == 546774 and
          q.natural.RGB_SHA == old.MASKED_RGB and q.v6.SCENE_SHA == old.SCRIPT_SCENE and
          sha256(q.v6.vis.scene_html()).hexdigest() == old.SCRIPT_SCENE and
          q.ARM_STAGES == PORTABLE_MARKS and q.DRAIN_CONTRACT == "bounded-http-workers-v1")
    width, height = q.natural.TARGET
    expected = b"".join(q.v6.vis.view_clip(width, height, q.v6.vis.scene_rgb(width, height), width, height))
    _need(len(expected) == q.natural.COMPARED * 3 and sha256(expected).hexdigest() == old.MASKED_RGB)


def _verified(custody, role=None):
    # The custody object is made by the reviewed caller only after actual
    # independent Stage1 reproduction. Rechecks full bytes/generations.
    outcome = custody.verify() if role is None else custody.verify(role)
    _need(outcome is None or outcome is True)
    _need(custody.manifest_sha == APPROVED_MANIFEST_SHA and custody.edge_dll_sha == w.EDGE_DLL)


def _spec_bindings(custody, area):
    _verified(custody)
    specs = custody.specs
    _need(isinstance(specs, Mapping) and set(specs) == {w.S, w.E})
    s, e = specs[w.S], specs[w.E]
    _need(isinstance(s, Mapping) and isinstance(e, Mapping))
    a, b = area / "S" / "win-unpacked", area / "EDGE" / "Application"
    exe, asar = s.get("sha256"), s.get("appAsarSha256")
    _need(str(s.get("path")) == str(a / "Dexerion.exe") and
          str(s.get("archive")) == str(a / "resources" / "app.asar") and
          str(e.get("path")) == str(b / "msedge.exe") and
          s.get("version") == "1.0.0" and e.get("version") == w.EDGE_VERSION and
          w._sha(exe) and w._sha(asar) and asar != old.STOCK["dexerion"][2] and
          e.get("sha256") == w.EDGE_EXE)
    # Staged spec includes actual file-generation fingerprint callbacks; do
    # not turn string/name checks into a substitute for custody.
    for spec in (s, e):
        q.v6.ensure_assets(spec)
    return specs, {w.S: ("1.0.0", exe, asar), w.E: (w.EDGE_VERSION, w.EDGE_EXE, w.EDGE_DLL)}


def _public_shell(status):
    return {"format": w.FORMAT, "status": status, "retainedTabs": 10,
            "matchedPairs": None, "sameBuildPairsPerRole": None, "metrics": None,
            "gpu": HELD, "energy": HELD, "score": None}


def _metric(values, scale, bound, minimum):
    low, high = values["edgeMinusSAbsoluteRangeWithGuard"]
    g, direction = values["guard"], values["direction"]
    result = values["lowerBoundReductionBasisPoints"]
    suppressed, target = values["percentageSuppression"], values["target20Percent"]
    # Retain exact arithmetic to the last line. Disallow floats/bools; round
    # guard up and interval bounds out so projection cannot create evidence.
    _need(all(type(x) in (int, Fraction) for x in (low, high, g)))
    _need(-bound <= low <= high <= bound and minimum <= g <= bound and
          direction in {"s_lower_all_four", "s_higher_all_four", "unresolved"} and
          (low > 0) == (direction == "s_lower_all_four") and
          (high < 0) == (direction == "s_higher_all_four") and
          (result is None or (type(result) is int and 0 <= result <= 10000)) and
          (direction == "s_lower_all_four" or result is None) and
          suppressed in {None, "edge_baseline_inside_20percent_noise_resolution"} and
          (suppressed is None or result is None) and
          target == ("supported_for_this_metric" if result is not None and result >= 2000
                     else "not_established"))
    return {"guard": ceil(g * scale), "edgeMinusSAbsoluteRangeWithGuard": [floor(low * scale), ceil(high * scale)],
            "direction": direction, "lowerBoundReductionBasisPoints": result,
            "percentageSuppression": suppressed, "target20Percent": target}


def _closed_projection(result):
    _need(type(result) is dict and result["state"] == "dry-contract-only" and
          result["matchedPairs"] == 4 and result["sameBuildPairsPerRole"] == 2 and
          result["nativeVerified"] is False and result["score"] is None and
          result["gpu"] == result["energy"] == HELD)
    d = result["measurements"]
    values = {
        "cpuOneCoreMilliPercentagePoints": _metric(d["cpuPercentagePointsOfOneCore"], 1000,
                                                 Fraction(3 * old.MAX_CPU), Fraction(1, 5)),
        "privateResidentEndpointBytes": _metric(d["privateResidentBytesAtEndpoint"], 1,
                                              Fraction(3 * old.MAX_RAM_B), Fraction(4 * old.MIB)),
    }
    return {**_public_shell(RESULT), "matchedPairs": 4, "sameBuildPairsPerRole": 2, "metrics": values}


def _canonical(payload):
    line = PREFIX + json.dumps(payload, ensure_ascii=True, sort_keys=True, separators=(",", ":"), allow_nan=False)
    _need(line.isascii() and "\n" not in line and "\r" not in line and len(line) <= MAX_LINE)
    return line


def hold_line():
    return _canonical(_public_shell("hold"))


def _conduct(native, custody, area, run, env, *, clock=time.monotonic_ns, make_token=token_hex):
    # This inner reducer is not an entry point. Native outer code fixes the
    # platform, immutable wrapper/helper bytes, run scope, and user approval.
    start = clock()
    previous = start

    def remaining(limit, at_least):
        nonlocal previous
        current = clock()
        _need(type(start) is int and type(current) is int and start <= previous <= current)
        previous = current
        _need(limit - (current - start) >= at_least)

    # Functional native point owners, no additional measured-window observers.
    _optics()
    specs, pins = _spec_bindings(custody, area)
    host = q.v6.host_controls(native)
    q.verified_host(env, host)
    seal = w.StageSeal(STAGE1_RUN, w.SOURCE, w.TREE, APPROVED_MANIFEST_SHA,
                       pins[w.S][1], pins[w.S][2], w.EDGE_EXE, w.EDGE_DLL, w.EDGE_VERSION, True)
    plan = w.Plan(seal, run, make_token(16), old.HOST, old.WORKLOAD, True, True, True)
    w._check_plan(plan)
    pairs = []
    used = {plan.guest}
    for i, (a, b) in enumerate(w.SCHEDULE):
        rows = []
        for j, role in enumerate((a, b)):
            remaining(COOPERATIVE_NS, MIN_TO_START_NS)
            _verified(custody, role)
            remaining(COOPERATIVE_NS, MIN_TO_START_NS)
            sample, marks = [], []
            out = q.qualify_arm(native, ROLE[role], specs[role], marks.append, private_sink=sample.append)
            _need(out is True and tuple(marks) == PORTABLE_MARKS and len(sample) == 1 and
                  type(sample[0]) is tuple and len(sample[0]) == 4)
            _verified(custody, role)
            remaining(HARD_NATIVE_NS, 1)
            # Tickets bind one admission, not PID/window or synthetic proof;
            # native q.qualify_arm owns freshness and closes Job/profile.
            profile, job = make_token(16), make_token(16)
            ordinal = 2 * i + j
            row = old.Arm(plan.guest, role, pins[role], ordinal, profile, job, old.WORKLOAD,
                          True, True, True, True, True, True, *sample[0])
            wrapped = w.Sample(APPROVED_MANIFEST_SHA, run, row)
            w._sample(wrapped, plan, pins, role, ordinal, used)
            rows.append(wrapped)
        pairs.append(tuple(rows))
    _verified(custody)
    remaining(HARD_NATIVE_NS, 1)
    return w.evaluate(plan, tuple(pairs))


def run_closed_cohort(native, custody):
    # Run only from the reviewed launcher and return one bounded output line
    # in process. No receipt file or trust in caller-reconstructed JSON.
    try:
        area, run = _scope(native, os.environ)
        result = _conduct(native, custody, area, run, os.environ)
        return _canonical(_closed_projection(result))
    except Exception:
        raise Hold("s_w04_native_cohort_unverified") from None
