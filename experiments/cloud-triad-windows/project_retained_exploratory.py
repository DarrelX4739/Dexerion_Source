"""A bounded sink for the same-host stock browser pilot; never prints raw samples."""
import argparse
import json
from pathlib import Path

import retained_exploratory_score as stats
import run_retained_exploratory as runner


MAX_BYTES = 2500
DIRECTIONS = {"dexerion_lower_both_every_block","dexerion_higher_both_every_block",
              "joint_direction_unresolved"}


def no_duplicates(rows):
    result = {}
    for key, value in rows:
        if key in result:
            raise ValueError
        result[key] = value
    return result


def number(value, upper):
    return type(value) in (float,int) and 0 <= value <= upper


def project(path, rc):
    try:
        p = Path(path)
        if p.is_symlink() or not p.is_file():
            raise ValueError
        with p.open("rb") as f:
            raw=f.read(MAX_BYTES+1)
        if not 0 < len(raw) <= MAX_BYTES:
            raise ValueError
        x=json.loads(raw.decode("ascii"),object_pairs_hook=no_duplicates)
        if rc == 1 and x == runner.held():
            return runner.held()
        if type(x) is not dict or set(x) != {"lane","status","retainedTabs","matchedBlocks",
              "completeLatinCycle","sameHostAAPairsPerBrowser","median","against","axis","gpu","power"}:
            raise ValueError
        if (rc != 0 or x["lane"] != stats.OUTPUT_LANE or x["status"] != "exploratory_only"
            or type(x["retainedTabs"]) is not int or x["retainedTabs"] != 10
            or type(x["matchedBlocks"]) is not int or x["matchedBlocks"] != runner.EXPECTED_MATCHES
            or type(x["sameHostAAPairsPerBrowser"]) is not int
            or x["sameHostAAPairsPerBrowser"] != runner.EXPECTED_ROUNDS
            or x["completeLatinCycle"] is not (runner.EXPECTED_MATCHES == 3)
            or x["axis"] != runner.AXIS or x["gpu"] is not None or x["power"] is not None):
            raise ValueError
        roles, compared = x["median"], x["against"]
        if type(roles) is not dict or set(roles) != set(stats.STOCK) or (
                type(compared) is not dict or set(compared) != {"edge","chrome"}):
            raise ValueError
        for row in roles.values():
            if type(row) is not dict or set(row) != {"cpuPctOneLogicalCore","privateWorkingSetMiB"}:
                raise ValueError
            if not number(row["cpuPctOneLogicalCore"],stats.MAX_CPU) or not number(
                    row["privateWorkingSetMiB"],stats.MAX_RAM_B//stats.MIB):
                raise ValueError
        for row in compared.values():
            if type(row) is not dict or set(row) != {"jointDirection","cpuGuardPercentagePoints",
                    "privateWorkingSetGuardMiB"}:
                raise ValueError
            if (type(row["jointDirection"]) is not str or row["jointDirection"] not in DIRECTIONS
                or not number(row["cpuGuardPercentagePoints"],2*stats.MAX_CPU)
                or not number(row["privateWorkingSetGuardMiB"],2*stats.MAX_RAM_B//stats.MIB)
                or row["cpuGuardPercentagePoints"] < 0.2 or row["privateWorkingSetGuardMiB"] < 4):
                raise ValueError
        # Values and key sets are validated. No identities beyond role names.
        return x
    except (ValueError, RecursionError, OSError):
        return runner.held()


def main(argv=None):
    p=argparse.ArgumentParser()
    p.add_argument("receipt")
    p.add_argument("exitcode",nargs="?")
    a=p.parse_args(argv)
    rc = int(a.exitcode) if a.exitcode in {"0","1"} else None
    result=project(a.receipt,rc)
    print("DEX_RETAINED_EXPLORATORY " + json.dumps(result,separators=(",",":")))
    return 0 if result["status"] == "exploratory_only" else 1


if __name__ == "__main__":
    raise SystemExit(main())
