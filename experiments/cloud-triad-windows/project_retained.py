#!/usr/bin/env python3
"""Checked, redacted qualification-only renderer for disposable CI logs."""
import argparse
import json
from pathlib import Path
import re

import qualify_retained as q

MAX_BYTES = 1800
QUOTED_KEYS = {
    "lane", "status", "why", "admittedRoles", "fixture", "source", "sourceTree",
    "target", "tenTabOnly", "scored", "cpu", "privateRam", "gpu", "power",
}


def no_duplicates(pairs):
    obj = {}
    for key, value in pairs:
        if key in obj:
            raise ValueError
        obj[key] = value
    return obj


def malformed():
    return {"lane":q.LANE,"status":"HOLD","why":"invalid_qualification_receipt",
            "scored":False,"cpu":None,"privateRam":None,"gpu":None,"power":None}


def project(path, rc):
    try:
        p = Path(path)
        if p.is_symlink() or not p.is_file():
            raise ValueError
        with p.open("rb") as f:
            data = f.read(MAX_BYTES + 1)
        if not 0 < len(data) <= MAX_BYTES:
            raise ValueError
        x = json.loads(data.decode("ascii"), object_pairs_hook=no_duplicates)
        if (type(x) is not dict or set(x) != QUOTED_KEYS or x["lane"] != q.LANE
                or x["fixture"] != q.v6.SCENE_SHA or x["source"] != q.v6.SOURCE
                or x["sourceTree"] != q.v6.SOURCE_TREE or x["target"] != list(q.natural.TARGET)
                or x["tenTabOnly"] is not True or x["scored"] is not False
                or any(x[key] is not None for key in ("cpu","privateRam","gpu","power"))):
            raise ValueError
        status, why, roles = x["status"], x["why"], x["admittedRoles"]
        permitted = list(q.v6.BROWSER)
        if type(roles) is not list or roles != permitted[:len(roles)]:
            raise ValueError
        if not ((status == "QUALIFIED_UNSCORED" and why == "native_retained_tab_controls_passed"
                and roles == permitted and rc == 0)
                or (status == "HOLD" and type(why) is str and why in q.REASONS
                    and roles != permitted and rc == 1)):
            raise ValueError
        return {
            "lane":q.LANE, "status":status, "why":why,
            "admittedRoles":roles, "source":q.v6.SOURCE, "sourceTree":q.v6.SOURCE_TREE,
            "target":list(q.natural.TARGET),"scored":False,
            "cpu":None,"privateRam":None,"gpu":None,"power":None,
        }
    except (RecursionError, OSError, ValueError):
        return malformed()


def main():
    p = argparse.ArgumentParser()
    p.add_argument("receipt")
    p.add_argument("exit_code", nargs="?")
    a = p.parse_args()
    rc = int(a.exit_code) if re.fullmatch("[01]",a.exit_code or "") else None
    result = project(a.receipt, rc)
    print("DEX_RETAINED_QUALIFICATION " + json.dumps(result,separators=(",",":")))
    return int(result["status"] != "QUALIFIED_UNSCORED")


if __name__ == "__main__":
    raise SystemExit(main())
