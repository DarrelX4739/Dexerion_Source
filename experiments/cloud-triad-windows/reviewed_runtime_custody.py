"""Private complete runtime custody for one exact candidate/Beta/Edge cohort.

Not a manifest producer, download, signer, installer or native host check. The
caller supplies an already-authorized isolated Windows stage and an independently
reviewed byte pin. No process or filesystem discovery outside fixed subtrees.
"""
from __future__ import annotations

import hashlib
import hmac
import json
import os
from pathlib import Path
import stat

import resource_runner_core as core
import article_runtime_bounds as lab

FORMAT = "dexerion-reviewed-windows-runtime-assets-v1"
LOCK_FILE = "private-article-runtime-lock.json"
REASON = "article_assets_unverified"
ROLES = ("candidate", "beta", "edge")
EDGE_VERSION = "158.0.4370.61"
ROOTS = {"candidate": ("DFE4", "win-unpacked"), "beta": ("BETA", "win-unpacked"),
         "edge": ("EDGE", "Application")}
ENTRY = {"candidate": "Dexerion.exe", "beta": "Dexerion.exe", "edge": "msedge.exe"}
ENGINE = EDGE_VERSION + "/msedge.dll"
APP = "resources/app.asar"
IDENTITIES = {
    "candidate": ("dfe4cfb2fd3cd221372dc762a743015e975eb783",
                  "0ab6187745dadb4ee34015295d0fa5390be0d0b1", "1.0.0", "44.11.6"),
    "beta": ("59e0ff4799d516703fb67afc7e6b6cd7eb4a5c2c",
             "68a002f34cd8147739257db3ad81bd23fc3ecb3c", "1.0.0", "44.11.6"),
    "edge": (EDGE_VERSION,),
}
PINS = {
    "candidate": {ENTRY["candidate"]: "aa06808c875567d733d71f5d2b02824714f4d6085f9cb4a870cab4e4daf3af86",
                  APP: "f7aca2ab9a81e6091772cddadc18c6f17da4d9fa7ddb02a51932de49a37520fa"},
    "beta": {ENTRY["beta"]: "cfc06c0ce417a2a4111a18ed84e542f2c6059c26e84fd8a8cf4681a509c7feb0",
             APP: "d44893a1c742324b96aa18380f27a9284054ddbd455f483ae5065137c0fadf5c"},
    "edge": {ENTRY["edge"]: "a650903e4105d1524e5e71aa19a38879699a803e9393bb60be5a5238c5ed85bd",
             ENGINE: "a2ac3aaf0d57e88a493675d1589d36f93c244b2a5dba59849dd7e4b514a0ddf3"},
}
DEX_RUNTIME = frozenset(("ffmpeg.dll", "resources.pak", "chrome_100_percent.pak",
                         "chrome_200_percent.pak", "icudtl.dat", "v8_context_snapshot.bin"))


def need(ok):
    core.need(ok, REASON)


def _file_key(s):
    need(stat.S_ISREG(s.st_mode) and s.st_nlink == 1 and s.st_ino > 0
         and not getattr(s, "st_file_attributes", 0) & 0x400)
    return (s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns)


def _dir_key(path, *, runtime=False):
    s = lab.unlinked(path, directory=True)
    need(s.st_ino > 0)
    key = (s.st_dev, s.st_ino)
    return (*key, s.st_mtime_ns) if runtime else key


def _bounded_read(path, size, *, raw=False):
    before = _file_key(lab.unlinked(path))
    need(before[2] == size)
    digest = hashlib.sha256()
    result = bytearray()
    with path.open("rb") as src:
        need(_file_key(os.fstat(src.fileno())) == before)
        left = size
        while left:
            data = src.read(min(left, 2**20))
            need(0 < len(data) <= left)
            left -= len(data)
            if raw:
                result.extend(data)
            else:
                digest.update(data)
        need(src.read(1) == b"" and _file_key(os.fstat(src.fileno())) == before)
    need(_file_key(lab.unlinked(path)) == before)
    return (bytes(result) if raw else digest.hexdigest()), before


def _decode(raw, approved):
    need(type(approved) is str and lab.HEX.fullmatch(approved)
         and 0 < len(raw) <= lab.MAX_LOCK
         and hmac.compare_digest(hashlib.sha256(raw).hexdigest(), approved))
    obj = json.loads(raw.decode("utf-8", "strict"), object_pairs_hook=lab.unique_keys)
    return _rows(obj)


def _rows(obj):
    """Validate static layout/identity claims only, not provenance or approval."""
    need(type(obj) is dict and set(obj) == {"format", "roles"} and obj["format"] == FORMAT)
    need(type(obj["roles"]) is dict and set(obj["roles"]) == set(ROLES))
    out = {}
    for role in ROLES:
        row = obj["roles"][role]
        need(type(row) is dict and set(row) == {"identity", "dirs", "files"}
             and row["identity"] == list(IDENTITIES[role]))
        dirs, files = row["dirs"], row["files"]
        need(type(dirs) is list and type(files) is dict
             and 0 < len(files) <= lab.MAX_FILES_PER_IMAGE
             and len(dirs) <= lab.MAX_FILES_PER_IMAGE)
        names, children = set(), {"": {}}
        for rel in dirs:
            lab.relfile(rel)
            parent, _, name = rel.rpartition("/")
            need(parent in children and rel.casefold() not in names)
            children[parent][name] = True
            children[rel] = {}
            names.add(rel.casefold())
        total = 0
        for rel, values in files.items():
            lab.relfile(rel)
            parent, _, name = rel.rpartition("/")
            need(parent in children and rel.casefold() not in names
                 and type(values) is list and len(values) == 2
                 and type(values[0]) is int and 0 <= values[0] <= lab.MAX_IMAGE_BYTES
                 and type(values[1]) is str and lab.HEX.fullmatch(values[1]))
            total += values[0]
            need(total <= lab.MAX_IMAGE_BYTES)
            children[parent][name] = False
            names.add(rel.casefold())
        need(all(rel in files and files[rel][0] > 0 and files[rel][1] == digest
                 for rel, digest in PINS[role].items()))
        if role == "edge":
            # No claim to know every support path without the independent tree.
            prefix = EDGE_VERSION + "/"
            need({d for d in dirs if "/" not in d} == {EDGE_VERSION}
                 and any(rel.startswith(prefix) and rel.endswith(".pak") and values[0]
                     for rel, values in files.items())
                 and any(rel.startswith(prefix) and rel.endswith(".dll")
                         and rel != ENGINE and values[0] for rel, values in files.items()))
        else:
            need(all(rel in files and files[rel][0] > 0 for rel in DEX_RUNTIME))
        out[role] = (children, files)
    return out


def _chain(area, root):
    need(root.is_absolute() and root.anchor and not root.anchor.startswith("\\\\")
         and root.is_relative_to(area)
         and all(part not in ("", ".", "..") and ":" not in part for part in root.parts[1:]))
    chain = (*reversed(root.parents), root)
    return tuple(_dir_key(path) for path in chain)


def _observe(area, root, row):
    children, files = row
    chain = _chain(area, root)
    observed = {}
    # Iterate bounded reviewed directories only. Unexpected leaves are never
    # opened and unexpected directories are never entered.
    for rel, required in children.items():
        path = root if rel == "" else root.joinpath(*rel.split("/"))
        key = _dir_key(path, runtime=True)
        found = set()
        with os.scandir(path) as entries:
            for ent in entries:
                name = ent.name
                need(name in required and name not in found)
                found.add(name)
        need(found == set(required) and _dir_key(path, runtime=True) == key)
        observed[rel] = key
    for rel, (size, expected) in files.items():
        path = root.joinpath(*rel.split("/"))
        parent = rel.rpartition("/")[0]
        need(_dir_key(path.parent, runtime=True) == observed[parent])
        actual, identity = _bounded_read(path, size)
        need(hmac.compare_digest(actual, expected) and _dir_key(path.parent, runtime=True) == observed[parent])
        observed[rel] = identity
    need(_chain(area, root) == chain)
    for rel in children:
        path = root if rel == "" else root.joinpath(*rel.split("/"))
        need(_dir_key(path, runtime=True) == observed[rel])
    return chain, observed


class RuntimeCustody:
    """Call verify(role) outside the timed bracket, before and after each arm.

    This is endpoint custody, not a claim about every loaded OS library or
    malicious writes restored between observations. Keep a single-owner stage
    read-only to the browser. No paths, hashes or identities are emitted.
    """
    def __init__(self, area, paths, edge_engine, *, approved_manifest_sha256):
        try:
            self._area = Path(area)
            self._roots = {role: self._area.joinpath(*ROOTS[role]) for role in ROLES}
            need(self._area.is_absolute() and type(paths) is dict and set(paths) == set(ROLES))
            for role, root in self._roots.items():
                expected = root / ENTRY[role]
                # Windows Path equality itself is case-insensitive.
                need(str(paths[role]) == str(expected))
                _chain(self._area, root)
            need(str(edge_engine) == str(self._roots["edge"].joinpath(*ENGINE.split("/"))))
            lock = self._area / LOCK_FILE
            size = lab.unlinked(lock).st_size
            need(0 < size <= lab.MAX_LOCK)
            raw, identity = _bounded_read(lock, size, raw=True)
            self._rows = _decode(raw, approved_manifest_sha256)
            self._lock = (lock, identity, approved_manifest_sha256)
            self._state = {role: _observe(self._area, self._roots[role], self._rows[role])
                           for role in ROLES}
        except (core.Hold, OSError, ValueError, TypeError, RecursionError):
            raise core.Hold(REASON) from None

    def verify(self, role=None):
        try:
            need(role is None or type(role) is str and role in ROLES)
            lock, identity, approved = self._lock
            raw, current = _bounded_read(lock, identity[2], raw=True)
            need(current == identity and hmac.compare_digest(hashlib.sha256(raw).hexdigest(), approved))
            for name in ROLES if role is None else (role,):
                need(_observe(self._area, self._roots[name], self._rows[name]) == self._state[name])
        except (core.Hold, OSError, ValueError, TypeError, RecursionError):
            raise core.Hold(REASON) from None
