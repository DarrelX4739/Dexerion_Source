"""Staging-only snapshot; the generated digest does not authorize any benchmark."""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import stat
import sys

import reviewed_runtime_custody as custody


def _absent(path):
    try:
        path.lstat()
    except FileNotFoundError:
        return
    custody.need(False)


def _observe_role(area, role):
    root = area.joinpath(*custody.ROOTS[role])
    chain = custody._chain(area, root)
    dirs, files, identities, names = [], {}, {}, set()
    pending = [("", root)]
    total = 0
    while pending:
        current, folder = pending.pop()
        stamp = custody._dir_key(folder, runtime=True)
        with os.scandir(folder) as children:
            for entry in children:
                path = folder / entry.name
                rel = current + "/" + entry.name if current else entry.name
                custody.lab.relfile(rel)
                name = rel.casefold()
                custody.need(name not in names
                             and len(names) < 2 * custody.lab.MAX_FILES_PER_IMAGE)
                names.add(name)
                info = path.lstat()
                if stat.S_ISDIR(info.st_mode):
                    if role == "edge" and current == "":
                        custody.need(rel == custody.EDGE_VERSION)
                    custody._dir_key(path, runtime=True)
                    custody.need(len(dirs) < custody.lab.MAX_FILES_PER_IMAGE)
                    dirs.append(rel)
                    pending.append((rel, path))
                else:
                    before = custody._file_key(info)
                    size = before[2]
                    total += size
                    custody.need(size >= 0 and total <= custody.lab.MAX_IMAGE_BYTES
                                 and len(files) < custody.lab.MAX_FILES_PER_IMAGE)
                    digest, identity = custody._bounded_read(path, size)
                    custody.need(identity == before)
                    files[rel] = [size, digest]
                    identities[rel] = identity
        custody.need(custody._dir_key(folder, runtime=True) == stamp)
        identities[current] = stamp
    custody.need(custody._chain(area, root) == chain)
    return {"identity": list(custody.IDENTITIES[role]), "dirs": sorted(dirs), "files": files}, (chain, identities)


def observe_and_write(area):
    """Observe fixed roots and create the private file once; no approval."""
    try:
        area = Path(area)
        lock = area / custody.LOCK_FILE
        custody.need(area.is_absolute())
        # Check the full known ancestor chain before opening a file beneath it.
        custody._chain(area, area)
        _absent(lock)
        observed, generations = {}, {}
        for role in custody.ROLES:
            observed[role], generations[role] = _observe_role(area, role)
        obj = {"format": custody.FORMAT, "roles": observed}
        schema = custody._rows(obj)
        for role in custody.ROLES:
            root = area.joinpath(*custody.ROOTS[role])
            custody.need(custody._observe(area, root, schema[role]) == generations[role])
        raw = (json.dumps(obj, ensure_ascii=True, sort_keys=True, separators=(",", ":")) + "\n").encode("ascii")
        custody.need(0 < len(raw) <= custody.lab.MAX_LOCK)
        custody._chain(area, area)
        # Parent must be the approved private single-owner stage. No probe,
        # overwrite, rename, cleanup or CLI switch accepting arbitrary paths.
        with lock.open("xb") as output:
            custody.need(output.write(raw) == len(raw))
        recorded, _ = custody._bounded_read(lock, len(raw), raw=True)
        custody.need(recorded == raw)
        return {
            "assetManifestSha256": hashlib.sha256(raw).hexdigest(),
            "roles": {role: {"files": len(row["files"]), "dirs": len(row["dirs"]),
                             "bytes": sum(value[0] for value in row["files"].values())}
                      for role, row in observed.items()},
        }
    except (custody.core.Hold, OSError, ValueError, TypeError, RecursionError):
        raise custody.core.Hold(custody.REASON) from None


def main(argv=None):
    # The existing reviewed hosted guard owns the stage root, event/image
    # and run-id binding. No browser module is executed.
    if (sys.argv[1:] if argv is None else argv) != []:
        return 1
    try:
        import run_article_cpu_ram as driver
        area = driver.reviewed_scope(os.environ)
        result = observe_and_write(area)
    except Exception:
        return 1
    print("DEX_ARTICLE_RUNTIME_OBSERVATION " + json.dumps(result, sort_keys=True, separators=(",", ":")))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
