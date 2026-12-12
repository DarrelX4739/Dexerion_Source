"""S c5958fe / signed Edge W04 stage-only runtime custody, not executable proof."""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import re
import stat
import sys

import reviewed_runtime_custody as c

FORMAT = "dexerion-s-w04-hosted-runtime-staging-v1"
LOCK = "private-s-w04-runtime-lock.json"
SOURCE = "c5958fef8a1417ae2038472bba5a4f04bf28b844"
TREE = "d4f8cefcaac5f62f79435f6e97707ef0f3fb6ac4"
ROLES = ("s_source_build", "signed_edge")
ROOTS = {"s_source_build": ("S", "win-unpacked"), "signed_edge": ("EDGE", "Application")}
STAGE = "reviewed-inert-s-w04-runtime-staging-v1"
NATIVE_LEAVES = frozenset({"Dexerion.exe", "resources/app.asar", *c.DEX_RUNTIME})


def exact_scope(env):
    fixed = {
        "GITHUB_ACTIONS": "true", "GITHUB_REPOSITORY": "DarrelX4739/Dexerion_Source",
        "GITHUB_REF": "refs/heads/E-dev", "GITHUB_EVENT_NAME": "push",
        "GITHUB_RUN_ATTEMPT": "1", "RUNNER_ENVIRONMENT": "github-hosted",
        "RUNNER_OS": "Windows", "RUNNER_ARCH": "X64", "ImageOS": "win25-vs2026",
        "ImageVersion": "20261207.335.1", "DX_S_W04_STAGE": STAGE,
        "GITHUB_WORKFLOW_REF": (
            "DarrelX4739/Dexerion_Source/.github/workflows/dexerion-windows-s-w04-stage.yml@refs/heads/E-dev"
        ),
    }
    c.need(os.name == "nt" and all(env.get(k) == v for k, v in fixed.items()))
    run = env.get("GITHUB_RUN_ID", "")
    c.need(re.fullmatch(r"[1-9][0-9]{0,20}", run))
    temp = Path(env["RUNNER_TEMP"]).resolve(strict=True)
    area = temp / ("dex-article-native-" + run)
    c.need(Path(env["DX_SCOPE"]) == area and area.resolve(strict=True) == area
           and Path(__file__).resolve(strict=True) == area / "harness" / "experiments" /
           "cloud-triad-windows" / "observe_s_w04_runtime.py")
    c._chain(area, area)
    return area


def snapshot(area, role):
    root = area.joinpath(*ROOTS[role])
    chain = c._chain(area, root)
    names, file_keys, roots, pending, files, children, total = set(), {}, {}, [("", root)], {}, {}, 0
    while pending:
        folder, parent = pending.pop()
        stamp = c._dir_key(parent, runtime=True)
        entries = children[folder] = {}
        with os.scandir(parent) as ds:
            for entry in ds:
                rel = folder + "/" + entry.name if folder else entry.name
                c.lab.relfile(rel)
                folded = rel.casefold()
                c.need(folded not in names and len(names) < c.lab.MAX_FILES_PER_IMAGE)
                names.add(folded)
                p = parent / entry.name
                st = p.lstat()
                if stat.S_ISDIR(st.st_mode):
                    c.need(role != "signed_edge" or bool(folder) or rel == c.EDGE_VERSION)
                    c._dir_key(p, runtime=True)
                    entries[entry.name] = True
                    pending.append((rel, p))
                else:
                    k = c._file_key(st)
                    total += k[2]
                    c.need(0 <= k[2] and total <= c.lab.MAX_IMAGE_BYTES)
                    h, read = c._bounded_read(p, k[2])
                    c.need(k == read)
                    entries[entry.name] = False
                    files[rel] = [k[2], h]
                    file_keys[rel] = k
        c.need(c._dir_key(parent, runtime=True) == stamp)
        roots[folder] = stamp
    if role == "s_source_build":
        c.need(all(p in files and files[p][0] > 0 for p in NATIVE_LEAVES))
    else:
        c.need({name for name, isdir in children[""].items() if isdir} == {c.EDGE_VERSION}
               and all(p in files and files[p][0] > 0 and files[p][1] == h
                       for p, h in c.PINS["edge"].items())
               and any(p.startswith(c.EDGE_VERSION + "/") and p.endswith(".pak") and f[0]
                       for p, f in files.items())
               and any(p.startswith(c.EDGE_VERSION + "/") and p.endswith(".dll") and p != c.ENGINE and f[0]
                       for p, f in files.items()))
    # Independently reread all sealed names while requiring the same file IDs
    # and directory generations, not merely the original size/mtime.
    return {"dirs": sorted(k for k in roots if k), "files": files}, (children, files), (chain, {**roots, **file_keys})


def observe_and_write(area):
    c._chain(area, area)
    lock = area / LOCK
    try:
        lock.lstat()
    except FileNotFoundError:
        pass
    else:
        c.need(False)
    scans = {role: snapshot(area, role) for role in ROLES}
    for role in ROLES:
        _, expected, generations = scans[role]
        c.need(c._observe(area, area.joinpath(*ROOTS[role]), expected) == generations)
    rows = {k: x[0] for k, x in scans.items()}
    private = {"format": FORMAT, "source": [SOURCE, TREE, "1.0.0", "44.11.6"],
               "edge": c.EDGE_VERSION, "roles": rows}
    raw = (json.dumps(private, sort_keys=True, ensure_ascii=True, separators=(",", ":")) + "\n").encode("ascii")
    c.need(0 < len(raw) <= c.lab.MAX_LOCK)
    c._chain(area, area)
    with lock.open("xb") as f:
        c.need(f.write(raw) == len(raw))
    b, _ = c._bounded_read(lock, len(raw), raw=True)
    c.need(raw == b)
    return {"format": FORMAT, "kind": "source_rebuild_not_installer", "browserLaunched": False,
            "assetManifestSha256": hashlib.sha256(raw).hexdigest(),
            "roles": {k: {"files": len(v["files"]), "dirs": len(v["dirs"])} for k, v in rows.items()}}


def main():
    try:
        c.need(len(sys.argv) == 1)
        out = observe_and_write(exact_scope(os.environ))
    except Exception:
        print("DEX_S_W04_STAGE_HOLD custody_unverified")
        return 1
    print("DEX_S_W04_STAGE " + json.dumps(out, sort_keys=True, separators=(",", ":"), allow_nan=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
