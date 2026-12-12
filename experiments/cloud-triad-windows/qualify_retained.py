#!/usr/bin/env python3
"""Unscored, ten-retained-tab admission on the pinned disposable V6 Windows image.

Only synthetic app-owned windows receive normal tab/navigation chords. The V6
workload stays byte-for-byte unchanged. This module emits no CPU/RAM numbers,
never tests one-tab count, and is not a release or scoring entry point.
"""
from __future__ import annotations

import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import tempfile
import time

import run_win_triad as v6
import win_natural_compare as natural
from retained_fixture import DRAIN_CONTRACT, Hold as FixtureHold, Reason as FixtureReason, retained_server

LANE = "windows-desktop-ten-retained-tabs-unscored-v3-normal-start"
INITIAL_WINDOW_SETTLE_SECONDS = 1.25
REPOSITORY = "DarrelX4739/Dexerion_Source"
# Admitted, identical V5 and V6 identities. Updates need independent host
# requalification; caller-supplied pins cannot accept a different executable.
PINNED = {
    "dexerion": ("1.0.0", "cfc06c0ce417a2a4111a18ed84e542f2c6059c26e84fd8a8cf4681a509c7feb0"),
    "edge": ("158.0.4370.61", "a650903e4105d1524e5e71aa19a38879699a803e9393bb60be5a5238c5ed85bd"),
    "chrome": ("158.0.8127.108", "b0e30c8a3b531dee8f5688da8dac56c8d3beef311d45ad4f304830f47dfc6ce7"),
}
STOCK_ASAR = "d44893a1c742324b96aa18380f27a9284054ddbd455f483ae5065137c0fadf5c"
COUNT = 10
SECONDS = 60.0
BRACKET_NS = int(SECONDS * 1e9)
MAX_BRACKET_OVERRUN_NS = 500_000_000
MAX_RAM_START_LAG_NS = 50_000_000
MAX_RAM_BRACKET_NS = 500_000_000
ARM_STAGES = ("initial_load", "tab_opening", "pre_sweep", "timed", "post_sweep", "cleanup")
GLOBAL_STAGES = ("host", "assets", "complete")
TAB_SWITCH_SETTLE_SECONDS = .45  # Exceeds Dexerion's 350 ms shortcut dedupe.
TAB_ROUTE = re.compile(r"http://127\.0\.0\.1:([1-9][0-9]{0,4})/retained-tabs/([0-9a-f]{32})/([0-9]{2})\Z")
HEX64 = re.compile(r"[0-9a-f]{64}\Z")
REASONS = frozenset({
    "unsupported_review_host", "wrong_stock_source", "native_layout_unverified",
    "asset_identity_changed", "fixture_source_changed", "fixture_routes_invalid",
    "owned_window_changed", "retained_fixture_unqualified", "native_scene_unqualified",
    "owned_collector_unavailable", "incomparable_cpu_bracket",
    "unbound_private_resident_sample", "owned_scope_unverified",
    "native_or_setup_unavailable",
}) | frozenset(r.value for r in FixtureReason)


def validate_routes(urls):
    v6.need(type(urls) is tuple and len(urls) == COUNT, "fixture_routes_invalid")
    prefix = None
    for i, url in enumerate(urls):
        m = TAB_ROUTE.fullmatch(url) if type(url) is str else None
        v6.need(m is not None and int(m[1]) <= 65535 and m[3] == f"{i:02}",
                "fixture_routes_invalid")
        if prefix is None:
            prefix = m[1], m[2]
        v6.need(prefix == (m[1], m[2]), "fixture_routes_invalid")
    return urls


def launch_args(role, profile, version, urls):
    # Preserve the existing app flags and vetted disposable profile settings.
    # Open no URL on the command line: Dexerion normally appends an external
    # destination after creating its first New Tab. Using that path here would
    # leave an extra selectable tab outside the ten-document fixture.
    urls = validate_routes(urls)
    m = TAB_ROUTE.fullmatch(urls[0])
    reference = f"http://127.0.0.1:{m[1]}/comparison-diagnostic/{m[2]}"
    args = v6.window_args(role, profile, version, reference, diagnose=True)
    v6.need(args[-1] == reference, "fixture_routes_invalid")
    return args[:-1]


class RetainedInput:
    """Private helper. No caller-specified keyboard sequence or target URL."""
    _CTRL = 0x11
    _TAB = 0x09
    _OPEN = 0x54
    _ADDRESS = 0x4c
    _ENTER = 0x0d

    def __init__(self, native, job, hwnd, urls, *, sleeper=time.sleep):
        self._urls = validate_routes(urls)
        self._next_slot = 0
        self._native, self._job, self._hwnd, self._sleep = native, job, hwnd, sleeper

    def _foreground_packet(self, packet):
        self._job.assert_foreground(self._hwnd)
        self._native._keys(self._job.api, packet)
        self._job.assert_foreground(self._hwnd)

    def _chord(self, key):
        self._foreground_packet(((self._CTRL,0,0),(key,0,0),(key,0,2),(self._CTRL,0,2)))

    def start_existing(self):
        v6.need(self._next_slot == 0, "fixture_routes_invalid")
        self._navigate(0)

    def open_next(self, index):
        v6.need(type(index) is int and index == self._next_slot and 1 <= index < COUNT,
                "fixture_routes_invalid")
        self._chord(self._OPEN)
        self._sleep(.25)
        self._navigate(index)

    def _navigate(self, index):
        url = self._urls[index]
        self._chord(self._ADDRESS)
        self._sleep(.25)
        chars = tuple(item for ch in url for item in ((0,ord(ch),4),(0,ord(ch),6)))
        self._foreground_packet(chars)
        self._foreground_packet(((self._ENTER,0,0),(self._ENTER,0,2)))
        self._next_slot += 1

    def cycle(self):
        v6.need(self._next_slot == COUNT, "fixture_routes_invalid")
        self._chord(self._TAB)


def sweep(lab, keys, stage, *, sleeper=None):
    # From slot 09, each actual cycle must paint and mark the next particular
    # slot, including wrap, before issuing the next chord. A missing marker
    # (e.g. the next selectable tab is an extra/unowned page) aborts the arm.
    sleeper = time.sleep if sleeper is None else sleeper
    lab.advance(stage)
    for completed in range(1, COUNT + 1):
        keys.cycle()
        lab.wait_count(completed)
        if completed < COUNT:
            # The product intentionally deduplicates rapid repeated shortcut
            # events. Do not turn that guard into a false missing tab.
            sleeper(TAB_SWITCH_SETTLE_SECONDS)


def validate_bracket(first, last, memory):
    keys = ("left_ns","right_ns","usage_100ns","total_processes","active_processes")
    for sample in (first, last):
        v6.need(all(type(sample.get(k)) is int and sample[k] >= 0 for k in keys)
                and sample["left_ns"] <= sample["right_ns"]
                and 0 < sample["active_processes"] <= sample["total_processes"],
                "owned_collector_unavailable")
    low = last["left_ns"] - first["right_ns"]
    high = last["right_ns"] - first["left_ns"]
    ticks = last["usage_100ns"] - first["usage_100ns"]
    v6.need(BRACKET_NS <= low <= high <= BRACKET_NS + MAX_BRACKET_OVERRUN_NS
            and last["total_processes"] >= first["total_processes"] and 0 <= ticks <= 2**49,
            "incomparable_cpu_bracket")
    v6.memory_bytes(memory)
    v6.need(0 <= memory["before_ns"] - last["right_ns"] <= MAX_RAM_START_LAG_NS
            and memory["after_ns"] - memory["before_ns"] <= MAX_RAM_BRACKET_NS,
            "unbound_private_resident_sample")
    return True


def quiet_bracket(job, hwnd, *, clock=time.perf_counter_ns, sleeper=time.sleep, private_sink=None):
    job.assert_foreground(hwnd)
    first = job.cpu_sample()
    deadline = first["right_ns"] + BRACKET_NS
    while True:
        left = (deadline - clock()) / 1e9
        if left <= 0:
            break
        sleeper(min(v6.FOCUS_POLL_SECONDS, left))
        job.assert_foreground(hwnd)
    job.assert_foreground(hwnd)
    last = job.cpu_sample()
    memory = job.memory_sample()
    admitted = validate_bracket(first, last, memory)
    if private_sink is not None:
        private_sink((last["left_ns"] - first["right_ns"], last["right_ns"] - first["left_ns"],
                      last["usage_100ns"] - first["usage_100ns"], memory["private_working_set_bytes"]))
    return admitted


def unique_window(job, hwnd):
    v6.need(job.window(timeout=2) == hwnd, "owned_window_changed")
    job.assert_foreground(hwnd)


def native_scene(callback, *args):
    # Do not use a caller-provided/output receipt object. The cached optical
    # notes can include geometry; they aren't part of this projector.
    try:
        return callback(*args, {})
    except (v6.Hold, ValueError):
        raise v6.Hold("native_scene_unqualified") from None


def qualify_arm(native, role, spec, observe_stage=lambda _stage: None, *, private_sink=None, diagnostic=None):
    pending_sample = []
    observe_stage("initial_load")
    v6.ensure_assets(spec)
    with tempfile.TemporaryDirectory(prefix="dexwin-retained-") as d, retained_server(v6.vis.scene_html(), COUNT) as (lab, urls):
        # Context nesting intentionally drains the owned process job before
        # the final fixture receipt is accepted and before the server closes.
        args = launch_args(role, Path(d), spec["version"], urls)
        with native.OwnedJob(spec["path"], args, spec["path"].parent) as job:
            hwnd = job.window(timeout=30)
            job.activate(hwnd, width=natural.INITIAL[0], height=natural.INITIAL[1])
            keys = RetainedInput(native, job, hwnd, urls)
            # Give the existing startup tab time to appear, then use the
            # normal address bar on every browser. No readiness polling or
            # UI interaction from this step overlaps the measured bracket.
            time.sleep(INITIAL_WINDOW_SETTLE_SECONDS)
            keys.start_existing()
            lab.wait_count(1, timeout=12)
            observe_stage("tab_opening")
            for slot in range(1, COUNT):
                keys.open_next(slot)
                lab.wait_count(slot + 1)
            observe_stage("pre_sweep")
            native_scene(natural.fit, v6, native, job, hwnd, role)
            sweep(lab, keys, "pre")
            # Drain marker/UI setup outside the fixed quiet interval.
            if diagnostic is None:
                time.sleep(natural.QUIET_SETTLE_SECONDS)
            else:
                v6.need(private_sink is None, "diagnostic_and_scored_sinks_are_mutually_exclusive")
                diagnostic.after_sweep(job, hwnd)
            unique_window(job, hwnd)
            native_scene(natural.endpoint, v6, native, job, hwnd)
            observe_stage("timed")
            lab.advance("timed")
            if diagnostic is not None:
                diagnostic.capture(job, hwnd)
            elif private_sink is None:
                quiet_bracket(job, hwnd)
            else:
                quiet_bracket(job, hwnd, private_sink=pending_sample.append)
            observe_stage("post_sweep")
            # Take the RAM sample before any post-window input or pixels.
            # A transition/fetch in the fixture's timed phase causes HOLD.
            native_scene(natural.endpoint, v6, native, job, hwnd)
            sweep(lab, keys, "post")
            unique_window(job, hwnd)
            native_scene(natural.endpoint, v6, native, job, hwnd)
            lab.advance("done")
            observe_stage("cleanup")
            v6.ensure_assets(spec)
            job.close(hwnd)
    # Context exit must first stop accepts and close each accepted handler.
    # A valid late duplicate or activation at shutdown can still poison this ledger.
    witness = lab.receipt()
    v6.need(witness == {"tabCount":COUNT, "documentIdentityPreserved":True,
          "noTimedFixtureActivations":True, "exactOneDeliveryPerTab":True},
            "retained_fixture_unqualified")
    v6.ensure_assets(spec)
    if private_sink is not None:
        v6.need(len(pending_sample) == 1, "owned_collector_unavailable")
        private_sink(pending_sample[0])
    return True


def verified_host(env, host):
    # The externally reviewed launcher must still supply immutable checkout,
    # signed OEM binary and source-package identity checks; never run this
    # on a user's device, unknown workspace or other workflow branch.
    v6.need(env.get("GITHUB_ACTIONS") == "true"
            and env.get("GITHUB_EVENT_NAME") == "push"
            and env.get("GITHUB_RUN_ATTEMPT") == "1"
            and env.get("GITHUB_REPOSITORY") == REPOSITORY
            and env.get("GITHUB_REF") == "refs/heads/E-dev"
            and env.get("RUNNER_ENVIRONMENT") == "github-hosted"
            and env.get("RUNNER_OS") == "Windows"
            and env.get("RUNNER_ARCH") == "X64", "unsupported_review_host")
    v6.need((env.get("ImageOS"), env.get("ImageVersion")) == natural.HOST
            and tuple(host.get("workPx",())) == natural.WORK
            and tuple(host.get("screenPx",())) == natural.SCREEN,
            "native_layout_unverified")


def check_asset_pin(role, spec, pin, asar_pin):
    v6.need(HEX64.fullmatch(pin) and (spec.get("version"),pin) == PINNED[role]
            and spec.get("sha256") == pin, "asset_identity_changed")
    if role == "dexerion":
        v6.need(asar_pin == STOCK_ASAR == spec.get("appAsarSha256"), "asset_identity_changed")


def bounded_reason(exc):
    if isinstance(exc, FixtureHold):
        return exc.reason.value if isinstance(exc.reason, FixtureReason) else "retained_fixture_unqualified"
    if type(exc) is v6.Hold and str(exc) in REASONS:
        return str(exc)
    return "native_or_setup_unavailable"


def valid_verdict(status, why, admitted, stage, failed_role, rc):
    roles = list(v6.BROWSER)
    if (type(admitted) is not list or admitted != roles[:len(admitted)]
            or type(stage) is not str or type(why) is not str):
        return False
    if status == "QUALIFIED_UNSCORED":
        return (why == "native_retained_tab_controls_passed" and admitted == roles
                and stage == "complete" and failed_role is None and rc == 0)
    if status != "HOLD" or why not in REASONS or rc != 1 or len(admitted) >= len(roles):
        return False
    if stage in GLOBAL_STAGES[:2]:
        return not admitted and failed_role is None
    return stage in ARM_STAGES and failed_role == roles[len(admitted)]


def write_receipt(path, status, reason, admitted, stage, failed_role):
    v6.need(valid_verdict(status, reason, admitted, stage, failed_role,
             0 if status == "QUALIFIED_UNSCORED" else 1), "native_or_setup_unavailable")
    v6.private_receipt(path, {
        "lane":LANE, "status":status, "why":reason, "admittedRoles":admitted,
        "atStage":stage, "failedRole":failed_role,
        "fixture":v6.SCENE_SHA, "source":v6.SOURCE, "sourceTree":v6.SOURCE_TREE,
        "target":list(natural.TARGET), "tenTabOnly":True, "scored":False,
        "cpu":None, "privateRam":None, "gpu":None, "power":None,
    })


def native_platform():
    return os.name == "nt"


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__)
    for role in v6.BROWSER:
        p.add_argument("--"+role, required=True)
        p.add_argument("--"+role+"-version", required=True)
        p.add_argument("--expected-"+role+"-sha", required=True)
    p.add_argument("--expected-dexerion-asar-sha", required=True)
    p.add_argument("--source", required=True)
    p.add_argument("--source-tree", required=True)
    p.add_argument("--receipt", required=True)
    a = p.parse_args(argv)
    admitted, status, reason, rc = [], "HOLD", "unsupported_review_host", 1
    stage, failed_role = "host", None

    def observe(at):
        nonlocal stage
        stage = at

    try:
        v6.need(native_platform(), "unsupported_review_host")
        import win32_native as native
        # Verify declared job context before even the V6 desktop controls.
        verified_host(os.environ, {"workPx":natural.WORK,"screenPx":natural.SCREEN})
        verified_host(os.environ, v6.host_controls(native))
        stage = "assets"
        v6.need(a.source == v6.SOURCE and a.source_tree == v6.SOURCE_TREE, "wrong_stock_source")
        v6.need(sha256(v6.vis.scene_html()).hexdigest() == v6.SCENE_SHA,
                "fixture_source_changed")
        width, height = natural.TARGET
        expected = b"".join(v6.vis.view_clip(width,height,v6.vis.scene_rgb(width,height),width,height))
        v6.need(len(expected) == natural.COMPARED * 3 and sha256(expected).hexdigest() == natural.RGB_SHA,
                "fixture_source_changed")
        specs = {}
        for role in v6.BROWSER:
            spec = v6.stable_binary(role, getattr(a,role), getattr(a,role+"_version"))
            check_asset_pin(role, spec, getattr(a,"expected_"+role+"_sha"), a.expected_dexerion_asar_sha)
            specs[role] = spec
        for role in v6.BROWSER:
            failed_role = role
            qualify_arm(native, role, specs[role], observe)
            admitted.append(role)
        stage, failed_role = "complete", None
        status, reason, rc = "QUALIFIED_UNSCORED", "native_retained_tab_controls_passed", 0
    except Exception as exc:
        reason = bounded_reason(exc)
    write_receipt(a.receipt, status, reason, admitted, stage, failed_role)
    return rc


if __name__ == "__main__":
    raise SystemExit(main())
