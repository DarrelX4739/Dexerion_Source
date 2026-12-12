"""One pinned comparison; only the original all-or-nothing projector can score it."""
from __future__ import annotations

from contextlib import ExitStack
import json
import os
from pathlib import Path
import re
import sys

import run_article_same_host as original
import run_article_cpu_ram as runner
import run_article_native_reference as reference

OPT_IN = "reviewed-comparison-after-reference-v1"
PRIOR_REFERENCE_RUN = "48954146482"
REFERENCE_KEY = "DX_ARTICLE_REFERENCE_SHA"
PREFIX = "DEX_ARTICLE_COMPARISON_HOLD "
FORWARD_KEYS = ("--candidate", "--beta", "--edge", "--edge-engine", "--receipt",
                "--optical-reference", "--approved-reference-sha256")
ARM_ORDER = tuple((role, False) for role in runner.ROLES) + tuple(
    (role, True) for role in runner.SEQUENCE)
PHASES = frozenset((
    "source_scope", "reference_setup", "reference_ocr_dependency", "reference_desktop",
    "reference_beta", "reference_seal", "comparison_setup",
    "comparison_optical_precheck", "comparison_timed_arm", "receipt_projection",
))
HOLD_REASONS = runner.REASONS | {"article_run_unverified"}


class Hold(RuntimeError):
    pass


def need(value):
    if not value:
        raise Hold()


def attach(stack, obj, key, fn):
    current = getattr(obj, key)
    stack.callback(setattr, obj, key, current)
    setattr(obj, key, fn)
    return current


def execute_checked(args):
    env = os.environ
    phase = "source_scope"
    ordinal = 0
    handoff = False
    if (env.get("DX_ARTICLE_COMPARISON_ADMISSION") != OPT_IN
            or env.get("DX_ARTICLE_APPROVED_REFERENCE_RUN_ID") != PRIOR_REFERENCE_RUN
            or not re.fullmatch(r"[1-9][0-9]{0,20}", env.get("GITHUB_RUN_ID", ""))
            or env["GITHUB_RUN_ID"] == PRIOR_REFERENCE_RUN
            or REFERENCE_KEY in env or type(args) is not list or len(args) != 1
            or type(args[0]) is not str):
        return None, phase, "article_run_unverified"

    def produce(*a, **k):
        nonlocal phase
        need(phase == "source_scope")
        phase = "reference_setup"
        # Only while preparing the fresh reference; all these callbacks are restored
        # before the original main receives authority to begin the three plus six arms.
        with ExitStack() as scoped:
            def dependency(*pa, **kw):
                nonlocal phase
                need(phase == "reference_setup")
                phase = "reference_ocr_dependency"
                return real_dependency(*pa, **kw)

            def desktop(*pa, **kw):
                nonlocal phase
                need(phase == "reference_ocr_dependency")
                phase = "reference_desktop"
                return real_desktop(*pa, **kw)

            def beta(role, spec, area, *, measuring, observe=None):
                nonlocal phase
                need(phase == "reference_desktop" and role == "beta" and
                     measuring is False and callable(observe))
                phase = "reference_beta"
                return real_reference_drive(role, spec, area, measuring=measuring,
                                            observe=observe)

            real_dependency = attach(scoped, reference.semantic, "verify_dependency_scope", dependency)
            real_desktop = attach(scoped, runner.v, "host_controls", desktop)
            real_reference_drive = attach(scoped, runner, "drive_arm", beta)
            digest = original_produce(*a, **k)
        need(phase == "reference_beta" and type(digest) is str and runner.HEX64.fullmatch(digest))
        phase = "reference_seal"
        return digest

    def compare(argv):
        nonlocal phase, handoff
        digest = env.get(REFERENCE_KEY, "")
        need(phase == "reference_seal" and not handoff and type(argv) is list
             and len(argv) == 2 * len(FORWARD_KEYS) and tuple(argv[::2]) == FORWARD_KEYS
             and runner.HEX64.fullmatch(digest) and argv[-1] == digest)
        phase = "comparison_setup"
        root = runner.reviewed_scope(env)
        expected_receipt = root / "private-article-measurement.json"
        need(Path(argv[9]) == expected_receipt and
             Path(argv[11]) == root / "private-article-reference.json" and
             not expected_receipt.exists() and not expected_receipt.is_symlink())
        handoff = True
        with ExitStack() as scoped:
            def drive(role, spec, area, *, measuring, observe=None):
                nonlocal phase, ordinal
                need(observe is None and ordinal < len(ARM_ORDER) and
                     role == ARM_ORDER[ordinal][0] and measuring is ARM_ORDER[ordinal][1])
                phase = "comparison_timed_arm" if measuring else "comparison_optical_precheck"
                result = real_drive(role, spec, area, measuring=measuring, observe=observe)
                ordinal += 1
                return result

            # Do not replace arm, conduct, default arguments, or any qualification
            # check: the original owns every metric, optical check, and receipt.
            real_drive = attach(scoped, runner, "drive_arm", drive)
            return original_main(argv)

    try:
        with ExitStack() as scoped:
            need(original.measure is runner and original.reference is reference and reference.runner is runner)
            original_produce = attach(scoped, reference, "produce_same_job_reference", produce)
            original_main = attach(scoped, runner, "main", compare)
            code = original.execute(args)
        need(handoff and type(code) is int and code in (0, 1))
        before_projection = phase
        phase = "receipt_projection"
        root = runner.reviewed_scope(env)
        checked, checked_code = runner.projected(root / "private-article-measurement.json", code)
        if code == 1:
            reason = checked.get("reason") if type(checked) is dict else None
            if checked_code != 1 or type(reason) is not str or reason not in HOLD_REASONS:
                reason = "article_run_unverified"
            return None, before_projection, reason
        need(ordinal == len(ARM_ORDER) and checked_code == 0 and type(checked) is dict
             and checked.get("state") == "matched_hosted_cpu_ram_diagnostic_only")
        return checked, None, None  # exact canonical success receipt, not raw native input or output
    except Exception:
        return None, phase, "article_run_unverified"
    finally:
        env.pop(REFERENCE_KEY, None)


def main():
    try:
        payload, phase, reason = execute_checked(sys.argv[1:])
        if payload is not None:
            print("DEX_ARTICLE_CPU_RAM " + json.dumps(payload, separators=(",", ":"), allow_nan=False))
            return 0
        need(type(phase) is str and phase in PHASES and type(reason) is str and reason in HOLD_REASONS)
    except Exception:
        phase, reason = "receipt_projection", "article_run_unverified"
    print(PREFIX + phase + " " + reason)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
