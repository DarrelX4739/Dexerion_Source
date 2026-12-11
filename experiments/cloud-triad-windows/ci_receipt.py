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

DIAGNOSTIC_LANE = "windows-desktop-external-link-unscored-diagnostic-v1"
DIAGNOSTIC_ORDER = ("dexerion", "edge", "chrome")
DIAGNOSTIC_STAGES = {"hosting", "desktop", "assets", "diagnose"}
DIAGNOSTIC_FIELDS = {
    "status", "stage", "why", "lane", "source", "sourceTree", "fixture", "target",
    "assets", "controls", "hostImageOS", "hostImageVersion", "rows", "gpu"
}
DIAGNOSTIC_ROWS = {
    "role", "stage", "getCompleted", "dom", "outerPx", "clientPx", "nativeDpi", "palette", "viewportPx"
}
DIAGNOSTIC_ROW_STAGES = {
    "fixture_or_profile_unavailable", "owned_window_unavailable", "fixture_get_unavailable",
    "owned_capture_unavailable", "palette_unavailable", "palette_exact",
    "palette_missing_tiles", "palette_rectangle_incompatible", "palette_interior_mismatch", "palette_ambiguous",
    "owned_scope_unverified", "not_attempted_unsafe_scope"
}
DOM_FIELDS = {
    "cssViewport", "dprPermille", "visibility", "expectedCornerColors", "expectedCornerBounds",
    "fixtureTitleExact", "twoAnimationFrames"
}
PALETTE_FIELDS = {"exactCoverage", "nearCoverage", "wholeCornerTiles"}


def int_range(value, low, high):
    return type(value) is int and low <= value <= high


def pair(value, low, high):
    return type(value) is list and len(value) == 2 and all(int_range(v, low, high) for v in value)


def clean_diagnostic_rows(rows):
    need(type(rows) is list and len(rows) <= len(DIAGNOSTIC_ORDER))
    for index, row in enumerate(rows):
        need(type(row) is dict and set(row) == DIAGNOSTIC_ROWS and row["role"] == DIAGNOSTIC_ORDER[index])
        need(row["stage"] in DIAGNOSTIC_ROW_STAGES and type(row["getCompleted"]) is bool)
        for key in ("outerPx", "clientPx", "viewportPx"):
            need(row[key] is None or pair(row[key], 1, 4096))
        need(row["nativeDpi"] is None or int_range(row["nativeDpi"], 48, 768))
        dom, palette = row["dom"], row["palette"]
        if dom is not None:
            need(row["getCompleted"] and type(dom) is dict and set(dom) == DOM_FIELDS and
                 pair(dom["cssViewport"], 0, 4096) and int_range(dom["dprPermille"], 100, 10000) and
                 dom["visibility"] in {"visible", "hidden", "prerender"} and
                 all(int_range(dom[k], 0, 15) for k in ("expectedCornerColors", "expectedCornerBounds")) and
                 all(type(dom[k]) is bool for k in ("fixtureTitleExact", "twoAnimationFrames")))
        if palette is not None:
            need(row["getCompleted"] and type(palette) is dict and set(palette) == PALETTE_FIELDS)
            for key, length, cap in (("exactCoverage", 10, 65535), ("nearCoverage", 10, 65535),
                                     ("wholeCornerTiles", 4, 33)):
                values = palette[key]
                need(type(values) is list and len(values) == length and all(int_range(v, 0, cap) for v in values))
            need(all(x <= n for x, n in zip(palette["exactCoverage"], palette["nearCoverage"], strict=True)))
        if row["viewportPx"] is not None:
            need(row["getCompleted"] and palette is not None)
        if row["stage"] in {"palette_exact", "palette_missing_tiles", "palette_rectangle_incompatible",
                           "palette_interior_mismatch", "palette_ambiguous"}:
            need(palette is not None and row["getCompleted"] and
                 ((row["viewportPx"] is not None) == (row["stage"] == "palette_exact")))
        elif row["stage"] == "fixture_get_unavailable":
            need(not row["getCompleted"] and dom is None and palette is None and row["viewportPx"] is None)
    return rows


def project_diagnose(data, native_status):
    """Terminal unscored branch. Never returns even a partial resource value."""
    need(type(data) is dict and set(data) <= DIAGNOSTIC_FIELDS and data.get("lane") == DIAGNOSTIC_LANE
         and data.get("gpu") is None)
    stage, status, why = data.get("stage"), data.get("status"), data.get("why")
    need(stage in DIAGNOSTIC_STAGES and status in {"HOLD", "DIAGNOSTIC_ONLY"}
         and type(why) is str and CODE.fullmatch(why))
    out = {"status": status, "stage": stage, "why": why, "lane": DIAGNOSTIC_LANE, "gpu": None}
    for key, exact in (("source", SOURCE), ("sourceTree", TREE), ("fixture", FIXTURE), ("target", TARGET)):
        if key in data:
            need(data[key] == exact and (key != "target" or pair(data[key], 1, 4096)))
            out[key] = exact
    for key in ("hostImageOS", "hostImageVersion"):
        if key in data:
            v = data[key]
            need(type(v) is str and HOST.fullmatch(v))
            out[key] = v
    if "controls" in data:
        out["controls"] = clean_controls(data["controls"])
    if "assets" in data:
        out["assets"] = clean_assets(data["assets"])
    if "rows" in data:
        need(stage == "diagnose")
        out["rows"] = clean_diagnostic_rows(data["rows"])
    if status == "HOLD":
        return out, False
    need(native_status == 0 and stage == "diagnose" and why == "native_observations_only")
    need({"source", "sourceTree", "fixture", "target", "controls", "assets", "rows"} <= out.keys())
    need(len(out["rows"]) == len(DIAGNOSTIC_ORDER)
         and not any(row["stage"] in {"owned_scope_unverified", "not_attempted_unsafe_scope"} for row in out["rows"]))
    return out, True


PAINTED_LANE = "windows-desktop-external-link-painted-cpu-private-ram-v4"
PAINTED_IMAGE = ("win25-vs2026", "20261207.335.1")


def project_measure_ready(data, native_status):
    """Reuse strict V2 score admission; add exact host and paint-ready proof."""
    need(type(data) is dict and data.get("lane") == PAINTED_LANE)
    normalized = {**data, "lane": LANE}
    paint = normalized.pop("paintReadyTrue", None)
    need(paint is None or type(paint) is bool)
    output, passed = project(normalized, "triad", native_status)
    output["lane"] = PAINTED_LANE
    if passed:
        need(paint is True)
        need((output.get("hostImageOS"), output.get("hostImageVersion")) == PAINTED_IMAGE)
        controls = output["controls"]
        need(controls["screenPx"] == [1024, 768] and controls["workPx"] == [1024, 720])
        output["paintReadyTrue"] = True
    return output, passed


NATURAL_LANE = "windows-desktop-external-link-natural-890x615-cpu-private-ram-v5"
NATURAL_TARGET = [890, 615]
NATURAL_FINGERPRINT = "24afc73beb8424802e9bb8fe143b8f40ee26168a04dd2d2146ec9dc2e2e30f59"
NATURAL_PIXELS = 546774
NATURAL_OPTICAL_STAGES = {"missing_tiles", "no_exact_scene", "other_size", "target_exact", "capture_refused"}


def clean_natural_optical(value):
    """Emit only coarse optical failure evidence, not screen pixels."""
    need(type(value) is dict and set(value) == {
        "stage", "outerPx", "clientPx", "viewportPx", "wholeCornerTiles"
    })
    need(value["stage"] in NATURAL_OPTICAL_STAGES)
    for key in ("outerPx", "clientPx", "viewportPx"):
        need(value[key] is None or pair(value[key], 1, 4096))
    tiles = value["wholeCornerTiles"]
    need(tiles is None or (type(tiles) is list and len(tiles) == 4 and all(int_range(i, 0, 33) for i in tiles)))
    return value


def project_measure_natural(data, native_status):
    """Apply old measured gates only after independently binding the new geometry."""
    need(type(data) is dict and data.get("lane") == NATURAL_LANE)
    normalized = {**data, "lane": PAINTED_LANE}
    optical = None
    if "opticalOnHold" in normalized:
        need(data.get("status") == "HOLD" and data.get("stage") in {"browser_admission", "measuring"}
             and data.get("arm") in ROLES)
        optical = clean_natural_optical(normalized.pop("opticalOnHold"))
    if "target" in data:
        need(data["target"] == NATURAL_TARGET and pair(data["target"], 1, 4096))
        normalized["target"] = TARGET
    if "fingerprint" in data:
        need(data["fingerprint"] == NATURAL_FINGERPRINT)
        normalized["fingerprint"] = FINGERPRINT
    if "comparedPixels" in data:
        need(type(data["comparedPixels"]) is int and data["comparedPixels"] == NATURAL_PIXELS)
        normalized["comparedPixels"] = 539424
    output, passed = project_measure_ready(normalized, native_status)
    output["lane"] = NATURAL_LANE
    for key, exact in (("target", NATURAL_TARGET), ("fingerprint", NATURAL_FINGERPRINT),
                       ("comparedPixels", NATURAL_PIXELS)):
        if key in output:
            output[key] = exact
    if optical is not None:
        output["opticalOnHold"] = optical
    return output, passed


REPEAT_LANE = "windows-desktop-external-link-natural-890x615-reverse-cpu-private-ram-v6"
REPEAT_ORDERS = [["edge", "chrome", "dexerion"], ["dexerion", "edge", "chrome"], ["chrome", "dexerion", "edge"]]
REPEAT_ASSETS = {
    "dexerion": {
        "version": "1.0.0",
        "sha256": "cfc06c0ce417a2a4111a18ed84e542f2c6059c26e84fd8a8cf4681a509c7feb0",
        "appAsarSha256": "d44893a1c742324b96aa18380f27a9284054ddbd455f483ae5065137c0fadf5c",
    },
    "edge": {
        "version": "158.0.4370.61",
        "sha256": "a650903e4105d1524e5e71aa19a38879699a803e9393bb60be5a5238c5ed85bd",
    },
    "chrome": {
        "version": "158.0.8127.108",
        "sha256": "b0e30c8a3b531dee8f5688da8dac56c8d3beef311d45ad4f304830f47dfc6ce7",
    },
}


def project_measure_repeat(data, native_status):
    """The V5 metric contract plus one explicitly reversed three-arm schedule."""
    need(type(data) is dict and data.get("lane") == REPEAT_LANE)
    normalized = {**data, "lane": NATURAL_LANE}
    reverse = normalized.pop("reverseOrder", None)
    orders = normalized.pop("orders", None)
    need(reverse is None or type(reverse) is bool)
    need(orders is None or orders == REPEAT_ORDERS)
    output, passed = project_measure_natural(normalized, native_status)
    output["lane"] = REPEAT_LANE
    if passed:
        need(reverse is True and orders == REPEAT_ORDERS)
        if output["assets"] != REPEAT_ASSETS:
            # All binaries might still be genuine; a changed identity is not a repeat.
            return {"status": "HOLD", "stage": "assets", "why": "repeat_asset_identity_changed",
                    "lane": REPEAT_LANE, "gpu": None}, False
        output["reverseOrder"] = True
        output["orders"] = REPEAT_ORDERS
    return output, passed


def read_and_project(mode, filename, status):
    with Path(filename).open("rb") as stream:
        raw = stream.read(8193)
    need(len(raw) <= 8192 and raw.isascii())
    data = json.loads(raw, object_pairs_hook=unique_pairs)
    if mode == "diagnose":
        return project_diagnose(data, status)
    if mode == "measure-ready":
        return project_measure_ready(data, status)
    if mode == "measure-natural":
        return project_measure_natural(data, status)
    if mode == "measure-repeat":
        return project_measure_repeat(data, status)
    return project(data, mode, status)

def main():
    if len(sys.argv) != 4 or sys.argv[1] not in {"desktop", "triad", "diagnose", "measure-ready", "measure-natural", "measure-repeat"}:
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
