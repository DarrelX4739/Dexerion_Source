"""Exact Stage 1 custody replay and private Stage 2 admission; no installation."""
from __future__ import annotations

import hashlib
import hmac
import importlib
import json
import os
from pathlib import Path
import re
import sys

WORKFLOW = "DarrelX4739/Dexerion_Source/.github/workflows/dexerion-windows-s-w04-cpu-ram.yml@refs/heads/E-dev"
STAGE1_RUN = "48964551697"
STAGE1_JOB = 150601236909
MANIFEST = "e154c79fe45631b99a5863a05260603d2eb32ba1d1ad40245c30dcec809868ce"
COUNTS = {"s_source_build": {"files": 72, "dirs": 2}, "signed_edge": {"files": 925, "dirs": 45}}
ROLES = tuple(COUNTS)
SCOPE_TOKEN = "reviewed-s-w04-stage2-custody-v1"
ARM_TOKEN = "reviewed-s-w04-native-cpu-ram-v1"
HOLD = "DEX_S_W04_CUSTODY_HOLD "
SEAL = "DEX_S_W04_STAGE2_REPLAY "
DIAG = "DEX_S_W04_SEAL_DIAG "


class Refuse(ValueError):
    pass


def need(ok):
    if not ok:
        raise Refuse("s_w04_stage2_custody_unverified")


def exact_scope(env, at=lambda _phase: None):
    at("host_environment_unverified")
    fixed = {
        "GITHUB_ACTIONS": "true", "GITHUB_REPOSITORY": "DarrelX4739/Dexerion_Source",
        "GITHUB_REF": "refs/heads/E-dev", "GITHUB_EVENT_NAME": "push",
        "GITHUB_RUN_ATTEMPT": "1", "RUNNER_ENVIRONMENT": "github-hosted",
        "RUNNER_OS": "Windows", "RUNNER_ARCH": "X64", "ImageOS": "win25-vs2026",
        "ImageVersion": "20261207.335.1", "GITHUB_WORKFLOW_REF": WORKFLOW,
        "DX_S_W04_STAGE2": SCOPE_TOKEN,
    }
    need(os.name == "nt" and all(env.get(k) == v for k, v in fixed.items()))
    at("workflow_run_binding_unverified")
    run = env.get("GITHUB_RUN_ID", "")
    head = env.get("GITHUB_SHA", "")
    need(re.fullmatch(r"[1-9][0-9]{0,20}", run) and run != STAGE1_RUN
         and re.fullmatch(r"[0-9a-f]{40}", head) and env.get("GITHUB_WORKFLOW_SHA") == head)
    at("exact_stage_path_unverified")
    temp = Path(env["RUNNER_TEMP"]).resolve(strict=True)
    area = temp / ("dex-article-native-" + run)
    own = area / "harness" / "experiments" / "cloud-triad-windows" / "run_s_w04_custody.py"
    need(str(Path(env["DX_SCOPE"])) == str(area) and area.resolve(strict=True) == area
         and str(Path(__file__).resolve(strict=True)) == str(own))
    return area


def lock_read(area, obs):
    c = obs.c
    path = area / obs.LOCK
    size = c.lab.unlinked(path).st_size
    need(0 < size <= c.lab.MAX_LOCK)
    raw, stamp = c._bounded_read(path, size, raw=True)
    need(hmac.compare_digest(hashlib.sha256(raw).hexdigest(), MANIFEST))
    return raw, stamp


def match_receipt(out, obs):
    need(type(out) is dict and set(out) == {"format", "kind", "browserLaunched", "assetManifestSha256", "roles"}
         and out["format"] == obs.FORMAT and out["kind"] == "source_rebuild_not_installer"
         and out["browserLaunched"] is False and out["assetManifestSha256"] == MANIFEST
         and out["roles"] == COUNTS
         and all(type(n) is int for row in out["roles"].values() for n in row.values()))


def stage1_replay(area, obs):
    """Fresh exclusively written receipt; original Stage 1 bytes must recur."""
    obs.c._chain(area, area)
    out = obs.observe_and_write(area)
    match_receipt(out, obs)
    lock_read(area, obs)
    return out


class Stage2Custody:
    """Recheck stable file generations and every pinned byte outside timing."""
    def __init__(self, area, obs, stable_binary):
        self._area = area
        self._obs = obs
        c = obs.c
        c._chain(area, area)
        self._raw, self._stamp = lock_read(area, obs)
        private = json.loads(self._raw.decode("ascii"), object_pairs_hook=c.lab.unique_keys)
        need(set(private) == {"format", "source", "edge", "roles"}
             and private["format"] == obs.FORMAT and private["edge"] == c.EDGE_VERSION
             and private["source"] == [obs.SOURCE, obs.TREE, "1.0.0", "44.11.6"]
             and set(private["roles"]) == set(ROLES) and obs.ROLES == ROLES)
        self._scans = {}
        self._specs = {}
        roots = obs.ROOTS
        need(roots == {"s_source_build": ("S","win-unpacked"), "signed_edge": ("EDGE","Application")})
        for role in ROLES:
            row, entries, state = obs.snapshot(area, role)
            need(row == private["roles"][role] and COUNTS[role] == {"files": len(row["files"]), "dirs": len(row["dirs"])})
            self._scans[role] = (entries, state)
            root = area.joinpath(*roots[role])
            leaves = state[1]
            entry = "Dexerion.exe" if role == "s_source_build" else "msedge.exe"
            native_role = "dexerion" if role == "s_source_build" else "edge"
            version = "1.0.0" if role == "s_source_build" else c.EDGE_VERSION
            spec = stable_binary(native_role, root / entry, version)
            need(spec["version"] == version and str(spec["path"]) == str(root / entry)
                 and spec["sha256"] == row["files"][entry][1]
                 and spec["identity"] == self._native_stamp(leaves[entry]))
            if role == "s_source_build":
                arc = "resources/app.asar"
                need(str(spec["archive"]) == str(root / "resources" / "app.asar")
                     and spec["appAsarSha256"] == row["files"][arc][1]
                     and spec["archiveIdentity"] == self._native_stamp(leaves[arc]))
            else:
                pins = c.PINS["edge"]
                need(spec["sha256"] == pins[entry] and row["files"][c.ENGINE][1] == pins[c.ENGINE])
                self._edge_dll_sha = pins[c.ENGINE]
            self._specs[role] = dict(spec)
        self.verify()

    @staticmethod
    def _native_stamp(stamp):
        dev, ino, size, mtime = stamp
        return (size, mtime, dev, ino)

    @property
    def manifest_sha(self):
        return MANIFEST

    @property
    def edge_dll_sha(self):
        return self._edge_dll_sha

    @property
    def specs(self):
        return {role: dict(spec) for role, spec in self._specs.items()}

    def verify(self, role=None):
        need(role is None or type(role) is str and role in ROLES)
        need(lock_read(self._area, self._obs) == (self._raw, self._stamp))
        for name in ROLES if role is None else (role,):
            entries, state = self._scans[name]
            root = self._area.joinpath(*self._obs.ROOTS[name])
            need(self._obs.c._observe(self._area, root, entries) == state)
        need(lock_read(self._area, self._obs) == (self._raw, self._stamp))


def validate_native_line(line):
    prefix = "DEX_S_W04_CPU_RAM "
    need(type(line) is str and line.startswith(prefix) and 1 <= len(line) <= 4096
         and line.isascii() and "\r" not in line and "\n" not in line)
    raw = line[len(prefix):]
    obj = json.loads(raw)
    need(type(obj) is dict and set(obj) == {"energy", "format", "gpu", "matchedPairs", "metrics",
                                           "retainedTabs", "sameBuildPairsPerRole", "score", "status"}
         and raw == json.dumps(obj, sort_keys=True, separators=(",", ":"), allow_nan=False)
         and obj["format"] == "dexerion-s-w04-quiet-ten-cpu-private-ram-v1"
         and obj["status"] == "native_cpu_private_ram_diagnostic_only"
         and obj["score"] is None and obj["gpu"] == obj["energy"] == "held_unmeasured"
         and type(obj["retainedTabs"]) is int and obj["retainedTabs"] == 10
         and type(obj["matchedPairs"]) is int and obj["matchedPairs"] == 4
         and type(obj["sameBuildPairsPerRole"]) is int and obj["sameBuildPairsPerRole"] == 2)
    floors = {"cpuOneCoreMilliPercentagePoints": 200, "privateResidentEndpointBytes": 4194304}
    metrics = obj["metrics"]
    need(type(metrics) is dict and set(metrics) == set(floors))
    for name, metric in metrics.items():
        keys = {"direction", "edgeMinusSAbsoluteRangeWithGuard", "guard",
                "lowerBoundReductionBasisPoints", "percentageSuppression", "target20Percent"}
        need(type(metric) is dict and set(metric) == keys)
        absolute = metric["edgeMinusSAbsoluteRangeWithGuard"]
        guard = metric["guard"]
        basis = metric["lowerBoundReductionBasisPoints"]
        suppression = metric["percentageSuppression"]
        need(metric["direction"] in ("s_lower_all_four", "s_higher_all_four", "unresolved")
             and type(absolute) is list and len(absolute) == 2
             and all(type(n) is int and abs(n) <= 2**53 for n in absolute) and absolute[0] <= absolute[1]
             and type(guard) is int and floors[name] <= guard <= 2**53
             and (basis is None or type(basis) is int and 0 <= basis <= 10000)
             and suppression in (None, "edge_baseline_inside_20percent_noise_resolution")
             and ((basis is not None) == (metric["direction"] == "s_lower_all_four" and suppression is None))
             and (metric["direction"] != "s_lower_all_four" or absolute[0] >= 0)
             and (metric["direction"] != "s_higher_all_four" or absolute[1] <= 0)
             and (metric["direction"] != "unresolved" or absolute[0] <= 0 <= absolute[1])
             and metric["target20Percent"] == ("supported_for_this_metric" if basis is not None and basis >= 2000
                                               else "not_established"))
    return line


def diagnostic_replay(area, obs, at):
    """Diagnose the original replay gates, without exporting bytes or authorizing timing."""
    c = obs.c
    lock = area / obs.LOCK
    at("scope_chain_unverified")
    c._chain(area, area)
    at("lock_not_exclusively_fresh")
    try:
        lock.lstat()
    except FileNotFoundError:
        pass
    else:
        need(False)
    scans = {}
    for role in ROLES:
        at("source_runtime_snapshot_unverified" if role == "s_source_build" else "edge_runtime_snapshot_unverified")
        scans[role] = obs.snapshot(area, role)
    for role in ROLES:
        at("runtime_generation_recheck_unverified")
        _, expected, state = scans[role]
        need(c._observe(area, area.joinpath(*obs.ROOTS[role]), expected) == state)
    at("stage1_serialization_unverified")
    rows = {k: x[0] for k, x in scans.items()}
    manifest = {"format": obs.FORMAT, "source": [obs.SOURCE, obs.TREE, "1.0.0", "44.11.6"],
                "edge": c.EDGE_VERSION, "roles": rows}
    raw = (json.dumps(manifest, sort_keys=True, ensure_ascii=True, separators=(",", ":")) + "\n").encode("ascii")
    need(0 < len(raw) <= c.lab.MAX_LOCK)
    at("lock_exclusive_write_unverified")
    c._chain(area, area)
    with lock.open("xb") as f:
        need(f.write(raw) == len(raw))
    at("lock_roundtrip_unverified")
    closed, _ = c._bounded_read(lock, len(raw), raw=True)
    need(raw == closed)
    at("stage1_role_counts_differ")
    need({k: {"files": len(v["files"]), "dirs": len(v["dirs"])} for k,v in rows.items()} == COUNTS)
    at("stage1_complete_digest_differs")
    need(hmac.compare_digest(hashlib.sha256(raw).hexdigest(), MANIFEST))
    at("final_pinned_lock_readback_unverified")
    lock_read(area, obs)
    return "stage1_exact_match_no_browser_launch"


def diagnostic_main():
    phase = "host_environment_unverified"

    def at(label):
        nonlocal phase
        phase = label

    try:
        area = exact_scope(os.environ, at)
        at("unexpected_native_arm_token")
        need("DX_S_W04_ARM" not in os.environ)
        cpy = area / "harness" / "experiments"
        sys.path[:0] = [str(cpy / "cloud-triad-windows")]
        at("fixed_staging_dependencies_unverified")
        obs = importlib.import_module("observe_s_w04_runtime")
        stage = diagnostic_replay(area, obs, at)
    except Exception:
        print(DIAG + phase)
        return 1
    print(DIAG + stage)
    return 0


def main(argv=None):
    args = sys.argv[1:] if argv is None else argv
    if args == ["--diagnose-seal"]:
        return diagnostic_main()
    phase = "exact_scope_unverified"
    try:
        need(args in (["--seal"], ["--native"]))
        area = exact_scope(os.environ)
        if args == ["--native"]:
            need(os.environ.get("DX_S_W04_ARM") == ARM_TOKEN)
        else:
            need("DX_S_W04_ARM" not in os.environ)
        cpy = area / "harness" / "experiments"
        sys.path[:0] = [str(cpy / "cloud-triad-windows"), str(cpy / "cloud-triad")]
        obs = importlib.import_module("observe_s_w04_runtime")
        phase = "stage1_reproduction_unverified"
        if args == ["--seal"]:
            value = stage1_replay(area, obs)
            print(SEAL + json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False))
            return 0
        lock_read(area, obs)
        q = importlib.import_module("qualify_retained")  # no desktop work or launch at import
        custody = Stage2Custody(area, obs, q.v6.stable_binary)
        phase = "native_cohort_unqualified"
        cohort = importlib.import_module("run_s_w04_cpu_ram")
        native = importlib.import_module("win32_native")
        line = validate_native_line(cohort.run_closed_cohort(native, custody))
        custody.verify()
        print(line)
        return 0
    except Exception:
        print(HOLD + phase)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
