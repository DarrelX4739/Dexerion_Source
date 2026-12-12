"""Offline-only contract tests. Browser, Windows and writes are not used."""
from __future__ import annotations

from contextlib import ExitStack, nullcontext
import hashlib
import io
import json
import os
from pathlib import Path
import stat
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import reviewed_runtime_custody as c


def sha(data):
    return hashlib.sha256(data).hexdigest()


class FakeFS:
    def __init__(self):
        self.stats, self.data, self.fds = {}, {}, {}
        self.opened, self.scanned = [], []
        self.listed_spellings = {}
        self.serial = 100
        self.read_override = {}
        self.stat_override = {}
        self.fd_override = {}

    def row(self, mode, size=0):
        self.serial += 1
        return SimpleNamespace(st_mode=mode, st_nlink=1, st_ino=self.serial,
                               st_dev=8, st_size=size, st_mtime_ns=1, st_file_attributes=0)

    def folder(self, path):
        for pp in reversed((*path.parents,)):
            if pp not in self.stats:
                self.stats[pp] = self.row(stat.S_IFDIR)
        self.stats[path] = self.row(stat.S_IFDIR)

    def file(self, path, data):
        if path.parent not in self.stats:
            self.folder(path.parent)
        self.stats[path] = self.row(stat.S_IFREG, len(data))
        self.data[path] = data

    def lstat(self, path):
        if path in self.stat_override:
            return self.stat_override[path]()
        if path not in self.stats:
            raise FileNotFoundError
        return self.stats[path]

    def scandir(self, root):
        self.scanned.append(root)
        assert stat.S_ISDIR(self.stats[root].st_mode)
        names = self.listed_spellings.get(root, tuple(
            p.name for p in self.stats if p.parent == root and p != root))
        return nullcontext(iter(SimpleNamespace(name=name) for name in names))

    def fstat(self, fd):
        path = self.fds[fd]
        return self.fd_override[path]() if path in self.fd_override else self.stats[path]

    def open(self, path, mode):
        assert mode == "rb", "the observer must never write"
        self.opened.append(path)
        if path not in self.data:
            raise FileNotFoundError
        fd = len(self.opened) + 9000
        self.fds[fd] = path
        result = io.BytesIO(self.read_override.get(path, self.data[path]))
        result.fileno = lambda: fd
        return result

    def installation(self):
        return (patch.object(Path, "lstat", lambda p: self.lstat(p)),
                patch.object(Path, "open", lambda p, mode: self.open(p, mode)),
                patch.object(os, "scandir", self.scandir), patch.object(os, "fstat", self.fstat))


class CustodyTests(unittest.TestCase):
    def setUp(self):
        self.fs = FakeFS()
        self.area = Path(Path.cwd().anchor) / "private-lab" / "only-this-run"
        self.lock = self.area / c.LOCK_FILE
        self.roots = {role: self.area.joinpath(*c.ROOTS[role]) for role in c.ROLES}
        self.paths = {role: root / c.ENTRY[role] for role, root in self.roots.items()}
        self.edge = self.roots["edge"] / c.ENGINE
        self.obj = {"format": c.FORMAT, "roles": {}}
        self.pins = {}
        for role, root in self.roots.items():
            is_edge = role == "edge"
            fur = c.EDGE_VERSION if is_edge else "resources"
            role_files = ({fur + "/high_scale.pak", fur + "/msedge_elf.dll"} if is_edge
                          else set(c.DEX_RUNTIME) | {"resources/app.asar.unpacked/bin/bridge.node"})
            role_files |= set(c.PINS[role])
            directories = {d for f in role_files for d in self.parents(f)}
            dirs = sorted(directories)
            for d in dirs:
                self.fs.folder(root / d)
            rows = {}
            for f in sorted(role_files):
                data = (role + ":" + f).encode()
                rows[f] = [len(data), sha(data)]
                self.fs.file(root / f, data)
            self.obj["roles"][role] = {"identity": list(c.IDENTITIES[role]), "dirs": dirs, "files": rows}
            self.pins[role] = {f: rows[f][1] for f in c.PINS[role]}
        self.approved = self.write_manifest()
        self.patches = ExitStack()
        self.addCleanup(self.patches.close)
        self.patches.enter_context(patch.object(c, "PINS", self.pins))
        for x in self.fs.installation():
            self.patches.enter_context(x)

    @staticmethod
    def parents(rel):
        pp = rel.split("/")[:-1]
        return ["/".join(pp[:n]) for n in range(1, len(pp) + 1)]

    def write_manifest(self, raw=None):
        raw = raw if raw is not None else json.dumps(self.obj, sort_keys=True).encode()
        self.fs.file(self.lock, raw)
        return sha(raw)

    def start(self, *, digest=None, paths=None, edge=None):
        return c.RuntimeCustody(self.area, self.paths if paths is None else paths,
                                self.edge if edge is None else edge,
                                approved_manifest_sha256=self.approved if digest is None else digest)

    def held(self, fn, *a, **kw):
        with self.assertRaisesRegex(c.core.Hold, "^" + c.REASON + "$"):
            fn(*a, **kw)

    def test_all_roles_valid_and_separate_per_arm_readback(self):
        guard = self.start()
        self.fs.opened.clear()
        self.assertIsNone(guard.verify("beta"))
        self.assertTrue(all(p == self.lock or p.is_relative_to(self.roots["beta"])
                            for p in self.fs.opened))
        self.assertIsNone(guard.verify())
        self.held(guard.verify, "chrome")

    def test_missing_or_current_unapproved_baseline_never_self_mints(self):
        self.held(self.start, digest="")
        self.held(self.start, digest="0" * 64)
        self.fs.stats.pop(self.lock)
        self.held(self.start)

    def test_unapproved_same_existing_external_path_never_read(self):
        paths = dict(self.paths)
        paths["edge"] = Path(Path.cwd().anchor) / "do-not-inspect" / "installed" / "msedge.exe"
        self.held(self.start, paths=paths)
        self.assertFalse(self.fs.opened)
        self.held(self.start, edge=Path(Path.cwd().anchor) / "do-not-inspect" / "installed" / "msedge.dll")
        self.assertFalse(self.fs.opened)

    def test_reparse_or_symbolic_directory_chain_fails_before_scans(self):
        self.fs.stats[self.roots["candidate"].parent].st_file_attributes = 0x400
        self.held(self.start)
        self.assertEqual(self.fs.scanned, [])
        self.fs.stats[self.roots["candidate"].parent].st_file_attributes = 0
        self.fs.stats[self.roots["beta"] / "resources"].st_mode = stat.S_IFLNK
        self.held(self.start)
        self.assertNotIn(self.roots["beta"] / "resources", self.fs.scanned)

    def test_hardlink_companions_and_lock_fails(self):
        p = self.roots["candidate"] / "ffmpeg.dll"
        self.fs.stats[p].st_nlink = 2
        self.held(self.start)
        self.assertNotIn(p, self.fs.opened)
        self.fs.stats[p].st_nlink = 1
        self.fs.stats[self.lock].st_nlink = 2
        self.held(self.start)

    def test_changed_dll_pak_and_unpack_bytes_fail_after_good_start(self):
        guard = self.start()
        for role, rel in (("candidate", "ffmpeg.dll"), ("beta", "resources.pak"),
                          ("candidate", "resources/app.asar.unpacked/bin/bridge.node"),
                          ("edge", c.EDGE_VERSION + "/msedge_elf.dll")):
            with self.subTest(role=role, rel=rel):
                p = self.roots[role] / rel
                good = self.fs.data[p]
                self.fs.data[p] = b"?" * len(good)
                self.held(guard.verify, role)
                self.fs.data[p] = good
                guard.verify(role)

    def test_identical_byte_replacement_and_directory_generation_hold(self):
        guard = self.start()
        p = self.roots["candidate"] / "ffmpeg.dll"
        self.fs.file(p, self.fs.data[p])
        self.held(guard.verify, "candidate")
        self.fs.folder(self.roots["beta"] / "resources")
        self.held(guard.verify, "beta")
        self.write_manifest()
        self.held(guard.verify, "edge")

    def test_case_duplicate_and_same_bytes_rename_are_rejected(self):
        guard = self.start()
        root = self.roots["edge"]
        old, alias = root / c.ENGINE, self.edge.with_name("MSEDGE.dll")
        default = tuple(p.name for p in self.fs.stats if p.parent == old.parent and p != old.parent)
        self.fs.opened.clear()
        self.fs.listed_spellings[old.parent] = default + (alias.name,)
        self.held(guard.verify, "edge")
        self.assertNotIn(alias.name, [p.name for p in self.fs.opened])
        self.fs.opened.clear()
        self.fs.listed_spellings[old.parent] = tuple(alias.name if n == old.name else n for n in default)
        self.held(guard.verify, "edge")
        self.assertNotIn(alias.name, [p.name for p in self.fs.opened])

    def test_extra_dir_is_not_traversed_and_unknown_file_not_hashed(self):
        witness = self.start()
        root = self.roots["beta"]
        extra = root / "unexpected"
        self.fs.file(extra / "arbitrary.any", b"do not read")
        self.held(witness.verify, "beta")
        self.assertNotIn(extra, self.fs.scanned)
        self.assertNotIn(extra / "arbitrary.any", self.fs.opened)
        del self.fs.stats[extra / "arbitrary.any"]
        del self.fs.stats[extra]
        self.fs.file(root / "addon.dll", b"do not read")
        self.held(witness.verify, "beta")
        self.assertNotIn(root / "addon.dll", self.fs.opened)

    def test_duplicate_json_wrong_role_and_incomplete_lists_hold(self):
        raw = json.dumps(self.obj).encode().replace(b'"roles":', b'"roles":{},"roles":', 1)
        self.held(self.start, digest=self.write_manifest(raw))
        self.obj["roles"]["chrome"] = self.obj["roles"].pop("beta")
        self.held(self.start, digest=self.write_manifest())
        self.obj["roles"]["beta"] = self.obj["roles"].pop("chrome")
        self.obj["roles"]["candidate"]["files"].pop("resources.pak")
        self.held(self.start, digest=self.write_manifest())

    def test_case_and_file_directory_collisions_reject_manifest_even_if_approved(self):
        row = self.obj["roles"]["beta"]
        row["dirs"].append("Resources")
        self.held(self.start, digest=self.write_manifest())
        row["dirs"].remove("Resources")
        row["files"]["RESOURCES"] = [1, "1" * 64]
        self.held(self.start, digest=self.write_manifest())

    def test_invalid_relative_path_pinned_id_and_size_are_not_coerced(self):
        row = self.obj["roles"]["candidate"]
        row["files"]["../other.dll"] = [1, "0" * 64]
        self.held(self.start, digest=self.write_manifest())
        del row["files"]["../other.dll"]
        row["files"]["ffmpeg.dll"][0] = True
        self.held(self.start, digest=self.write_manifest())
        row["files"]["ffmpeg.dll"][0] = 2
        row["identity"][0] = "0" * 40
        self.held(self.start, digest=self.write_manifest())

    def test_replaced_open_handle_and_growing_file_reject(self):
        p = self.roots["candidate"] / "ffmpeg.dll"
        self.fs.fd_override[p] = lambda: self.fs.row(stat.S_IFREG, len(self.fs.data[p]))
        self.held(self.start)
        self.fs.fd_override.clear()
        self.fs.read_override[p] = self.fs.data[p] + b"growing"
        self.held(self.start)

    def test_dir_changed_during_read_and_limit_beyond_manifest_hold(self):
        p = self.roots["beta"] / "resources/app.asar"
        def changed():
            self.fs.stats[p.parent].st_mtime_ns += 1
            return self.fs.stats[p]
        self.fs.fd_override[p] = changed
        self.held(self.start)
        self.fs.fd_override.clear()
        row = self.obj["roles"]["edge"]["files"]
        row[c.ENGINE][0] = c.lab.MAX_IMAGE_BYTES
        self.held(self.start, digest=self.write_manifest())


if __name__ == "__main__":
    unittest.main()
