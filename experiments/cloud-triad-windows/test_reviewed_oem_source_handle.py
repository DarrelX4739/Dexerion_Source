"""Synthetic OEM source-handle tests. No file, OS handle, copy or launch."""
from __future__ import annotations

import ctypes as C
import io
import stat
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import reviewed_oem_source_handle as source

PATH = r"C:\Program Files (x86)\Microsoft\Edge\Application\158.0.4370.61\msedge.dll"


class Fn:
    def __init__(self, fn):
        self.fn = fn

    def __call__(self, *args):
        return self.fn(*args)


class Fake:
    HANDLE = 810
    FD = 14
    PAYLOAD = b"binary\r\n"
    C_FLAGS = 0x8080

    def __init__(self):
        self.kernel_closed, self.fd_closed, self.open_calls, self.transfers = [], [], [], []
        self.live = set()
        self.deny = False
        self.path = source.DOS_PREFIX + PATH
        self.basic = {"attributes": 32, "links": 2, "volume": 17,
                      "index_low": 200, "size_low": len(self.PAYLOAD), "birth_low": 12, "write_low": 50}
        self.volume64 = 17
        self.first = 19
        self.high = 77
        self.reopen_high = None
        self.extent = len(self.PAYLOAD)
        self.delete_pending = 0
        self.directory = 0
        self.descriptor_info = 3
        self.fd_stat = SimpleNamespace(st_mode=stat.S_IFREG, st_file_attributes=32, st_ino=200, st_nlink=2,
                                       st_size=len(self.PAYLOAD), st_dev=17, st_mtime_ns=50)
        self.fail_transfer = False
        self.fail_fdopen = False
        self.fail_close = False
        dll = SimpleNamespace(CreateFileW=Fn(self.create), GetFileType=Fn(lambda h: self.descriptor_info),
                              GetFileInformationByHandle=Fn(self.information), GetFileInformationByHandleEx=Fn(self.extended),
                              GetFinalPathNameByHandleW=Fn(self.final_path), CloseHandle=Fn(self.close))
        self.win = source.WinReader(dll)

    def create(self, *args):
        self.open_calls.append(args)
        if self.deny:
            return source.BAD_HANDLE
        h = self.HANDLE + len(self.open_calls) - 1
        self.live.add(h)
        return h

    def information(self, handle, pointer):
        if handle not in self.live:
            raise AssertionError("closed native handle borrowed")
        info = C.cast(pointer, C.POINTER(source.Info)).contents
        for key, value in self.basic.items():
            setattr(info, key, value)
        return 1

    def extended(self, handle, ordinal, pointer, size):
        if handle not in self.live:
            raise AssertionError("closed native handle borrowed")
        if ordinal == source.FILE_ID_INFO_CLASS:
            assert size == C.sizeof(source.IdInfo)
            extra = C.cast(pointer, C.POINTER(source.IdInfo)).contents
            extra.volume = self.volume64
            extra.file_id[0] = self.first
            use_alias = self.reopen_high is not None and handle == self.HANDLE + 2
            extra.file_id[8] = self.reopen_high if use_alias else self.high
        elif ordinal == source.FILE_STANDARD_INFO_CLASS:
            assert size == C.sizeof(source.StandardInfo)
            extra = C.cast(pointer, C.POINTER(source.StandardInfo)).contents
            extra.extent = self.extent
            extra.links = self.basic["links"]
            extra.delete_pending = self.delete_pending
            extra.directory = self.directory
        else:
            raise AssertionError("unexpected info class")
        return 1

    def final_path(self, handle, buf, capacity, flags):
        assert handle in self.live and capacity == source.MAX_PATH_CHARS and flags == 0
        if not isinstance(self.path, str):
            return self.path
        buf.value = self.path
        return len(self.path)

    def close(self, handle):
        assert handle in self.live and self.fd_closed == []
        self.kernel_closed.append(handle)
        self.live.remove(handle)
        return not self.fail_close

    def transfer(self, handle, flags):
        assert handle in self.live and flags == self.C_FLAGS
        self.transfers.append(handle)
        if self.fail_transfer:
            raise OSError("unsafe native error evidence must not escape")
        return self.FD

    def fdopen(self, fd, mode, *, closefd):
        assert fd == self.FD and mode == "rb" and closefd is False
        if self.fail_fdopen:
            raise OSError("fdopen failed")
        data = io.BytesIO(self.PAYLOAD)
        data.fileno = lambda: self.FD
        return io.BufferedReader(data)

    def close_fd(self, fd):
        assert fd == self.FD and self.HANDLE in self.live
        self.fd_closed.append(fd)
        self.live.remove(self.HANDLE)

    def stat_fd(self, fd):
        assert fd == self.FD and self.HANDLE in self.live
        return self.fd_stat


class HeldSourceTests(unittest.TestCase):
    def setUp(self):
        self.fake = f = Fake()
        f.descriptor_info = 1
        pairs = ((source, "_windows", lambda: (f.win, f.transfer, self.fake.C_FLAGS)),
                 (source.os, "fdopen", f.fdopen), (source.os, "close", f.close_fd),
                 (source.os, "fstat", f.stat_fd))
        for obj, key, value in pairs:
            helper = patch.object(obj, key, value)
            helper.start()
            self.addCleanup(helper.stop)

    def hold(self, path=PATH):
        with self.assertRaisesRegex(ValueError, "^" + source.REASON + "$"):
            with source.held_oem_reader(path) as data:
                data.read()

    def test_positive_multilink_same_source_exact_read_only_flags(self):
        f = self.fake
        with source.held_oem_reader(PATH) as stream:
            self.assertEqual(stream.read(), f.PAYLOAD)
            self.assertEqual(stream.fileno(), f.FD)
            with self.assertRaises(io.UnsupportedOperation):
                stream.write(b"never")
            self.assertEqual(f.fd_closed, [])
        self.assertEqual(f.open_calls, [
            (PATH, 0x80000000, 1, None, 3, 0x00200000, None)] * 3)
        self.assertEqual(f.transfers, [f.HANDLE])
        self.assertEqual(f.fd_closed, [f.FD])
        self.assertEqual(f.kernel_closed, [f.HANDLE + 1, f.HANDLE + 2])
        self.assertEqual(f.live, set())

    def test_active_writer_sharing_denial_does_not_fallback(self):
        f = self.fake
        f.deny = True
        self.hold()
        self.assertEqual(len(f.open_calls), 1)
        self.assertEqual(f.transfers, [])
        self.assertEqual(f.kernel_closed, [])

    def test_reparse_directory_delete_pending_and_non_disk_refused(self):
        f = self.fake
        for failures in ({"attributes": 0x400}, {"attributes": 0x10}, {"links": 0}, {"volume": 0}, {"index_low": 0}):
            original = f.basic.copy()
            f.basic.update(failures)
            self.hold()
            f.basic = original
        for name, value in (("delete_pending", 1), ("directory", 1), ("descriptor_info", 3), ("extent", 0)):
            original = getattr(f, name)
            setattr(f, name, value)
            self.hold()
            setattr(f, name, original)
        self.assertEqual(f.transfers, [])
        self.assertEqual(f.live, set())

    def test_zero_128_bit_file_id_and_invalid_volume_refused(self):
        f = self.fake
        f.volume64 = 0
        self.hold()
        f.volume64 = 17
        f.first = f.high = 0
        self.hold()
        self.assertEqual(f.transfers, [])
        self.assertEqual(f.live, set())

    def test_unapproved_input_alias_removed_before_any_native_open(self):
        for value in (PATH.replace("msedge.dll", "msedge.dll:alt"),
                      PATH.replace("158.0.4370.61", "158.0.4370.62"),
                      PATH.replace("msedge.dll", r"..\msedge.exe"),
                      PATH.replace("msedge.dll", r"Installer\msedge.dll"),
                      source.DOS_PREFIX + PATH, r"\\server\share\msedge.dll",
                      PATH.replace("Program Files (x86)", "PROGRA~2")):
            self.hold(value)
        self.assertEqual(self.fake.open_calls, [])

    def test_alternate_final_name_wrong_drive_and_truncation_hold(self):
        for returned in (source.DOS_PREFIX + PATH.replace("msedge.dll", "other.dll"),
                         source.DOS_PREFIX + PATH.replace("C:", "D:"),
                         PATH, 0, source.MAX_PATH_CHARS, 900):
            self.fake.path = returned
            self.hold()
        self.assertEqual(self.fake.transfers, [])

    def test_same_exact_name_replacement_detected_on_reopen_with_high_64_only(self):
        f = self.fake
        f.reopen_high = 42
        self.hold()
        self.assertEqual(f.fd_closed, [f.FD])
        self.assertEqual(f.kernel_closed, [f.HANDLE + 1, f.HANDLE + 2])
        self.assertEqual(f.live, set())

    def test_drift_in_native_nlink_fd_metadata_or_final_name_holds(self):
        for drift in (lambda f: f.basic.update(links=3), lambda f: setattr(f.fd_stat, "st_mtime_ns", 51),
                      lambda f: setattr(f, "path", source.DOS_PREFIX + PATH.replace("msedge.dll", "other.dll"))):
            f = self.fake
            with self.assertRaisesRegex(ValueError, "^" + source.REASON + "$"):
                with source.held_oem_reader(PATH) as data:
                    self.assertEqual(data.read(), f.PAYLOAD)
                    drift(f)
            self.assertEqual(f.live, set())
            f.path = source.DOS_PREFIX + PATH
            f.basic["links"] = 2
            f.fd_stat.st_mtime_ns = 50
            f.fd_closed.clear()
            f.open_calls.clear()

    def test_failed_transfer_closes_untransferred_handle_once(self):
        f = self.fake
        f.fail_transfer = True
        self.hold()
        self.assertEqual(f.kernel_closed, [f.HANDLE + 1, f.HANDLE])
        self.assertEqual(f.fd_closed, [])
        self.assertEqual(f.live, set())

    def test_fdopen_failure_and_caller_failure_keep_single_ownership(self):
        f = self.fake
        f.fail_fdopen = True
        self.hold()
        self.assertEqual(f.kernel_closed, [f.HANDLE + 1])
        self.assertEqual(f.fd_closed, [f.FD])
        f.fail_fdopen = False
        f.open_calls.clear()
        f.fd_closed.clear()
        with self.assertRaisesRegex(RuntimeError, "copy interrupted"):
            with source.held_oem_reader(PATH):
                raise RuntimeError("copy interrupted")
        self.assertEqual(f.kernel_closed, [f.HANDLE + 1, f.HANDLE + 1])
        self.assertEqual(f.fd_closed, [f.FD])
        self.assertEqual(f.live, set())

    def test_documented_win64_layout_sizes_and_offsets(self):
        self.assertEqual(C.sizeof(source.Info), 52)
        self.assertEqual(source.Info.links.offset, 40)
        self.assertEqual(C.sizeof(source.IdInfo), 24)
        self.assertEqual(source.IdInfo.file_id.offset, 8)
        self.assertEqual(C.sizeof(source.StandardInfo), 24)
        self.assertEqual(source.StandardInfo.delete_pending.offset, 20)


if __name__ == "__main__":
    unittest.main()
