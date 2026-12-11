"""Project only fixed, synthetic evidence into the public Actions log."""
import json
import math
import re
import statistics
import sys
from pathlib import Path

ROLES = {"chrome", "dexerion", "edge"}
SOURCE = "59e0ff4799d516703fb67afc7e6b6cd7eb4a5c2c"
TREE = "68a002f34cd8147739257db3ad81bd23fc3ecb3c"
FIXTURE = "2cf3f602d50d5ca8527db2df5da20d2d0925d1f2ce4e3d51aa79250090bcf887"
FINGERPRINT = "52281b1dffdb43f60b73c6d4f5806f913be5fd746ec8dca7d0a0e5b735092995"
LANE = "windows-desktop-external-link-cpu-private-ram-v2"
TARGET = [900, 600]
STAGES = {"hosting", "desktop", "assets", "browser_admission", "measuring", "complete"}
FIELDS = {
    "status", "stage", "why", "lane", "source", "sourceTree", "fixture", "target", "assets",
    "controls", "admitted", "arm", "fingerprint", "excludedCornerPx",
    "comparedPixels", "metrics", "seconds", "gpu", "hostImageOS", "hostImageVersion", "focusPollMs", "fixtureGetCount"
}
CONTROLS = {"interactiveDefaultDesktop", "nativeRgbWitness", "bornExitedChildCredited"}
VERSION = re.compile(r"[1-9]\d{0,5}(?:\.\d{1,6}){2,3}", re.ASCII)
HASH = re.compile(r"[a-f0-9]{64}", re.ASCII)
HOST = re.compile(r"[A-Za-z0-9_.-]{1,64}", re.ASCII)
CODE = re.compile(r"[a-z0-9_]{1,60}", re.ASCII)

def need(condition):
    if not condition:
        raise ValueError("receipt rejected")

def unique_pairs(pairs):
    obj = {}
    for k, v in pairs:
        need(k not in obj)
        obj[k] = v
    return obj

def numeric(v, lo, hi):
    return type(v) in {float, int} and lo <= v <= hi and math.isfinite(v)

def clean_controls(controls):
    need(type(controls) is dict and set(controls) == CONTROLS | {"screenPx", "workPx"})
    need(all(controls[k] is True for k in CONTROLS))
    for key in ("screenPx", "workPx"):
        v = controls[key]
        need(type(v) is list and len(v) == 2 and all(type(x) is int and 0 < x <= 4096 for x in v))
    need(all(w <= s for w, s in zip(controls["workPx"], controls["screenPx"])))
    return controls

def clean_assets(assets):
    need(type(assets) is dict and set(assets) == ROLES)
    for role, record in assets.items():
        need(type(record) is dict and set(record) == ({"version", "sha256", "appAsarSha256"} if role == "dexerion" else {"version", "sha256"}))
        if role == "dexerion":
            need(type(record["appAsarSha256"]) is str and HASH.fullmatch(record["appAsarSha256"]))
        need(type(record["version"]) is str and VERSION.fullmatch(record["version"]))
        need(type(record["sha256"]) is str and HASH.fullmatch(record["sha256"]))
    need(len({r["sha256"] for r in assets.values()}) == len(ROLES))
    return assets

def clean_metrics(value):
    need(type(value) is dict and set(value) == {"roles", "dexMinusCompetitor", "rotations"})
    rows, deltas = value["roles"], value["dexMinusCompetitor"]
    need(value["rotations"] == 3 and type(value["rotations"]) is int)
    need(type(rows) is dict and set(rows) == ROLES)
    for record in rows.values():
        need(type(record) is dict and set(record) == {
            "cpuPct", "privateMiB", "medianCpuPct", "medianPrivateMiB"
        })
        for key, median, lo, hi in (
            ("cpuPct", "medianCpuPct", 0, 10000),
            ("privateMiB", "medianPrivateMiB", 0.00001, 2**24),
        ):
            series, reported = record[key], record[median]
            need(type(series) is list and len(series) == 3 and all(numeric(x, lo, hi) for x in series))
            need(numeric(reported, lo, hi) and abs(reported - statistics.median(series)) <= 0.000015)
    need(type(deltas) is dict and set(deltas) == {"chrome", "edge"})
    for role, record in deltas.items():
        need(type(record) is dict and set(record) == {"cpuPct", "privateMiB"})
        for key in ("cpuPct", "privateMiB"):
            differences = [d - c for d, c in zip(rows["dexerion"][key], rows[role][key], strict=True)]
            need(numeric(record[key], -2**24, 2**24) and abs(record[key] - statistics.median(differences)) <= 0.000025)
    return value

def project(data, mode, native_status):
    need(type(data) is dict and set(data) <= FIELDS and data.get("lane") == LANE and data.get("gpu") is None)
    stage, status, why = data.get("stage"), data.get("status"), data.get("why")
    need(stage in STAGES and type(why) is str and CODE.fullmatch(why))
    out = {"status": status, "stage": stage, "why": why, "lane": LANE, "gpu": None}
    for field, exact in (
        ("source", SOURCE), ("sourceTree", TREE), ("fixture", FIXTURE), ("target", TARGET), ("fingerprint", FINGERPRINT),
        ("excludedCornerPx", 12), ("comparedPixels", 539424), ("focusPollMs", 180),
    ):
        if field in data:
            need(data[field] == exact)
            out[field] = exact
    for key in ("hostImageOS", "hostImageVersion"):
        if key in data:
            v = data[key]
            need(type(v) is str and HOST.fullmatch(v))
            out[key] = v
    if "controls" in data:
        out["controls"] = clean_controls(data["controls"])
    if "assets" in data:
        out["assets"] = clean_assets(data["assets"])
    if "arm" in data:
        need(data["arm"] in ROLES)
        out["arm"] = data["arm"]
    if "admitted" in data:
        ad = data["admitted"]
        need(type(ad) is list and len(ad) <= 3 and len(set(ad)) == len(ad) and set(ad) <= ROLES)
        out["admitted"] = ad
    if "fixtureGetCount" in data:
        need(type(data["fixtureGetCount"]) is int and 0<=data["fixtureGetCount"]<=2
             and "arm" in out and status == "HOLD")
        out["fixtureGetCount"]=data["fixtureGetCount"]
    if status == "HOLD":
        return out, False
    need(native_status == 0)
    if mode == "desktop":
        need(status == "READY" and stage == "desktop" and "controls" in out and "metrics" not in data)
        return out, True
    need(mode == "triad" and status == "MEASURED" and stage == "complete" and "arm" not in out)
    need({
        "source", "sourceTree", "fixture", "target", "assets", "controls", "admitted",
        "fingerprint", "excludedCornerPx", "comparedPixels", "focusPollMs"
    } <= set(out))
    need(set(out["admitted"]) == ROLES and numeric(data.get("seconds"), 8, 8))
    out["seconds"] = 8
    out["metrics"] = clean_metrics(data.get("metrics"))
    return out, True

def read_and_project(mode, filename, status):
    with Path(filename).open("rb") as stream:
        raw = stream.read(8193)
    need(len(raw) <= 8192 and raw.isascii())
    return project(json.loads(raw, object_pairs_hook=unique_pairs), mode, status)

def main():
    if len(sys.argv) != 4 or sys.argv[1] not in {"desktop", "triad"}:
        return 2
    mode = sys.argv[1]
    try:
        out, passed = read_and_project(mode, sys.argv[2], int(sys.argv[3]))
    except (OSError, ValueError, TypeError, OverflowError, RecursionError):
        out, passed = {"status": "HOLD", "stage": mode, "why": "receipt_missing_or_rejected", "gpu": None}, False
    print("DEX_WIN_RECEIPT " + json.dumps(out, separators=(",", ":"), allow_nan=False, ensure_ascii=True))
    return 0 if passed else 1

if __name__ == "__main__":
    raise SystemExit(main())
