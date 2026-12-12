"""Offline provider/reader and no-overwrite tests for the private snapshot."""
from contextlib import nullcontext, redirect_stdout
import io
import json
import os
from pathlib import Path
import types
import unittest
from unittest.mock import patch

import observe_runtime_manifest as producer
import reviewed_runtime_custody as custody
import test_reviewed_runtime_custody as base


class SnapshotTests(unittest.TestCase):
    def setUp(self):
        self.fixture = f = base.CustodyTests()
        self.addCleanup(f.doCleanups)
        f.setUp()
        self.fs, self.area, self.lock = f.fs, f.area, f.lock
        self.reset_lock()
        self.writes = []
        input_open = self.fs.open
        fs, writes = self.fs, self.writes

        def exact_open(path, mode):
            if mode != "xb":
                return input_open(path, mode)
            if path in fs.stats:
                raise FileExistsError
            self.assertEqual(path, self.lock)
            writes.append(path)

            class Once(io.BytesIO):
                def close(self):
                    if not self.closed:
                        fs.file(path, self.getvalue())
                    super().close()

            return Once()

        p = patch.object(Path, "open", lambda path, mode: exact_open(path, mode))
        p.start()
        self.addCleanup(p.stop)

    def reset_lock(self):
        self.fs.stats.pop(self.lock, None)
        self.fs.data.pop(self.lock, None)

    def create(self):
        return producer.observe_and_write(self.area)

    def test_round_trip_shape_reader_and_only_aggregate_summary(self):
        result = self.create()
        raw = self.fs.data[self.lock]
        self.assertEqual(set(result), {"assetManifestSha256", "roles"})
        self.assertEqual(result["assetManifestSha256"], base.sha(raw))
        self.assertEqual(list(result["roles"]), list(custody.ROLES))
        for role, counts in result["roles"].items():
            exact = self.fixture.obj["roles"][role]
            self.assertEqual(counts, {"dirs": len(exact["dirs"]), "files": len(exact["files"]),
                                      "bytes": sum(values[0] for values in exact["files"].values())})
        self.assertFalse(any(str(self.area) in item for item in (raw.decode(), json.dumps(result))))
        guard = self.fixture.start(digest=result["assetManifestSha256"])
        guard.verify()
        self.assertEqual(self.writes, [self.lock])

    def test_enumeration_order_and_parent_layout_are_deterministic(self):
        first = self.create()
        raw = self.fs.data[self.lock]
        self.reset_lock()
        scan = os.scandir

        def reverse(path):
            with scan(path) as children:
                return nullcontext(iter(reversed(list(children))))

        with patch.object(os, "scandir", reverse):
            self.assertEqual(self.create(), first)
        self.assertEqual(self.fs.data[self.lock], raw)
        dirs = json.loads(raw)["roles"]["candidate"]["dirs"]
        self.assertEqual(dirs, sorted(dirs))
        self.assertLess(dirs.index("resources/app.asar.unpacked"), dirs.index("resources/app.asar.unpacked/bin"))

    def test_no_overwrite_including_existing_bad_manifest(self):
        self.fs.file(self.lock, b"untrusted existing file")
        self.fixture.held(self.create)
        self.assertEqual(self.fs.data[self.lock], b"untrusted existing file")
        self.assertEqual(self.writes, [])

    def test_reparse_hardlink_and_case_collision_rejected(self):
        p = self.fixture.roots["candidate"] / "ffmpeg.dll"
        self.fs.stats[p].st_nlink = 2
        self.fixture.held(self.create)
        self.fs.stats[p].st_nlink = 1
        self.fs.stats[p.parent].st_file_attributes = 0x400
        self.fixture.held(self.create)
        self.fs.stats[p.parent].st_file_attributes = 0
        self.fs.opened.clear()
        self.fs.listed_spellings[p.parent] = tuple(k.name for k in self.fs.stats if k.parent == p.parent and
                                                   k != p.parent) + ("FFMPEG.DLL",)
        self.fixture.held(self.create)
        self.assertNotIn("FFMPEG.DLL", [k.name for k in self.fs.opened])
        self.assertEqual(self.writes, [])

    def test_other_edge_version_is_never_entered(self):
        extra = self.fixture.roots["edge"] / "158.0.4370.62"
        self.fs.file(extra / "msedge.dll", b"not requested")
        self.fixture.held(self.create)
        self.assertNotIn(extra, self.fs.scanned)
        self.assertNotIn(extra / "msedge.dll", self.fs.opened)
        self.assertEqual(self.writes, [])

    def test_changed_pinned_exe_and_between_pass_drift_fail_without_output(self):
        path = self.fixture.paths["candidate"]
        valid = self.fs.data[path]
        self.fs.data[path] = b"." * len(valid)
        self.fixture.held(self.create)
        self.fs.data[path] = valid
        support = self.fixture.roots["beta"] / "resources.pak"
        before = custody._observe

        def changed(area, root, row):
            if root == self.fixture.roots["beta"]:
                self.fs.data[support] = b"?" * len(self.fs.data[support])
            return before(area, root, row)

        with patch.object(custody, "_observe", changed):
            self.fixture.held(self.create)
        self.assertEqual(self.writes, [])

    def test_replacement_companion_needs_separate_approval(self):
        reviewed = self.create()["assetManifestSha256"]
        self.reset_lock()
        p = self.fixture.roots["beta"] / "resources.pak"
        self.fs.data[p] = b"!" * len(self.fs.data[p])
        other = self.create()["assetManifestSha256"]
        self.assertNotEqual(other, reviewed)
        self.fixture.held(self.fixture.start, digest=reviewed)

    def test_main_uses_only_existing_host_guard_and_no_args(self):
        stage = types.SimpleNamespace(reviewed_scope=lambda env: self.area)
        with patch.dict("sys.modules", {"run_article_cpu_ram": stage}), redirect_stdout(io.StringIO()) as out:
            self.assertEqual(producer.main(["--root", "/not-approved"]), 1)
            self.assertEqual(out.getvalue(), "")
            self.assertEqual(producer.main([]), 0)
            line = out.getvalue().splitlines()
            self.assertEqual(len(line), 1)
            key, json_text = line[0].split(" ", 1)
            self.assertEqual(key, "DEX_ARTICLE_RUNTIME_OBSERVATION")
            self.assertEqual(set(json.loads(json_text)), {"assetManifestSha256", "roles"})
            self.assertNotIn(str(self.area), json_text)


if __name__ == "__main__":
    unittest.main()
