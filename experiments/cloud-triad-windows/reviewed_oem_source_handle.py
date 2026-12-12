"""Held read of an already approved stock OEM Edge leaf; no alias discovery.

The caller owns reviewed host, signed EXE/DLL, exact roots, directory
generations, source pathname/fd equality, copy budget, hashes and target
single-link verification. This helper only owns the source open/read lifetime.
"""
from __future__ import annotations

from contextlib import contextmanager
import ctypes as C
import os
from pathlib import PureWindowsPath
import re
import stat

import article_runtime_bounds as bounds

REASON = "article_exact_signed_edge_source_handle_unverified"
VERSION = "158.0.4370.61"
GENERIC_READ = 0x80000000
FILE_SHARE_READ = 1
OPEN_EXISTING = 3
OPEN_REPARSE_POINT = 0x00200000
FILE_TYPE_DISK = 1
FILE_STANDARD_INFO_CLASS = 1
FILE_ID_INFO_CLASS = 18
MAX_PATH_CHARS = 512
DOS_PREFIX = "\\\\?\\"
BAD_HANDLE = C.c_void_p(-1).value

U32, I32, H = C.c_uint32, C.c_int32, C.c_void_p


class Info(C.Structure):
    _fields_ = [(name, U32) for name in (
        "attributes", "birth_low", "birth_high", "access_low", "access_high",
        "write_low", "write_high", "volume", "size_high", "size_low", "links",
        "index_high", "index_low",
    )]


class StandardInfo(C.Structure):
    _fields_ = [("allocation", C.c_int64), ("extent", C.c_int64), ("links", U32),
                ("delete_pending", C.c_ubyte), ("directory", C.c_ubyte)]


class IdInfo(C.Structure):
    _fields_ = [("volume", C.c_uint64), ("file_id", C.c_ubyte * 16)]


def need(ok):
    if not ok:
        raise ValueError(REASON)


def _canonical(path):
    given = os.fspath(path)
    need(type(given) is str)
    p = PureWindowsPath(given)
    parts = p.parts
    need(p.is_absolute() and re.fullmatch(r"[A-Z]:\\", p.anchor)
         and str(p) == given and len(given) + len(DOS_PREFIX) < MAX_PATH_CHARS
         and parts[1:5] == ("Program Files (x86)", "Microsoft", "Edge", "Application"))
    rel = parts[5:]
    need(rel == ("msedge.exe",) or 2 <= len(rel) <= 16 and rel[0] == VERSION)
    bounds.relfile("/".join(rel))
    need(all(i.casefold() not in ("installer", "update", "edgeupdate", "usermetrics", "userdata")
             for i in rel[1:-1]))
    return given


class WinReader:
    def __init__(self, dll):
        def bind(name, result, *args):
            f = getattr(dll, name)
            f.restype, f.argtypes = result, args
            return f
        self.create = bind("CreateFileW", H, C.c_wchar_p, U32, U32, H, U32, U32, H)
        self.file_type = bind("GetFileType", U32, H)
        self.info = bind("GetFileInformationByHandle", I32, H, C.POINTER(Info))
        self.extra = bind("GetFileInformationByHandleEx", I32, H, I32, H, U32)
        self.final_path = bind("GetFinalPathNameByHandleW", U32, H, C.POINTER(C.c_wchar), U32, U32)
        self.close = bind("CloseHandle", I32, H)

    def open(self, path):
        h = self.create(path, GENERIC_READ, FILE_SHARE_READ, None, OPEN_EXISTING, OPEN_REPARSE_POINT, None)
        need(type(h) is int and 0 < h < BAD_HANDLE)
        return h

    def key(self, h, path):
        basic, ext, status = Info(), IdInfo(), StandardInfo()
        need(self.file_type(h) == FILE_TYPE_DISK
             and self.info(h, C.byref(basic))
             and not basic.attributes & (0x400 | 0x10)
             and basic.links > 0 and basic.volume > 0
             and (basic.index_high or basic.index_low)
             and self.extra(h, FILE_ID_INFO_CLASS, C.byref(ext), C.sizeof(ext))
             and ext.volume > 0 and any(ext.file_id)
             and self.extra(h, FILE_STANDARD_INFO_CLASS, C.byref(status), C.sizeof(status))
             and status.delete_pending == 0 and status.directory == 0
             and status.links == basic.links)
        extent = (basic.size_high << 32) | basic.size_low
        need(extent == status.extent)
        out = C.create_unicode_buffer(MAX_PATH_CHARS)
        size = self.final_path(h, out, len(out), 0)  # FILE_NAME_NORMALIZED | VOLUME_NAME_DOS
        need(0 < size < len(out) and size == len(out.value) and out.value == DOS_PREFIX + path)
        return (ext.volume, bytes(ext.file_id), basic.volume, basic.index_high, basic.index_low,
                basic.attributes, basic.links, extent,
                basic.birth_high, basic.birth_low, basic.write_high, basic.write_low)


def _same_named_generation(win, path, held):
    # Reopen only the exact pathname, while the primary handle denies other
    # write/delete share requests. Metadata-only operations are not assumed
    # impossible; the second handle must resolve to the same 128-bit ID.
    witness = win.open(path)
    try:
        need(win.key(witness, path) == held)
    finally:
        need(win.close(witness))


def _windows():
    need(os.name == "nt")
    import msvcrt
    win = WinReader(C.WinDLL("kernel32.dll", use_last_error=True, winmode=0x800))
    return win, msvcrt.open_osfhandle, (os.O_RDONLY | os.O_BINARY | os.O_NOINHERIT)


def _fd_key(fd, native):
    info = os.fstat(fd)
    need(stat.S_ISREG(info.st_mode) and not getattr(info,"st_file_attributes",0) & 0x400
         and info.st_ino > 0 and info.st_nlink == native[6] and info.st_size == native[7])
    return (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_nlink)


@contextmanager
def held_oem_reader(path):
    """Yield a binary read-only stream of the held checked OEM file object."""
    try:
        canonical = _canonical(path)
        win, transfer, flags = _windows()
        handle = win.open(canonical)
        fd = None
        try:
            generation = win.key(handle, canonical)
            _same_named_generation(win, canonical, generation)
            # On success the CRT owns HANDLE. This stream borrows the fd,
            # which we release once, even if fdopen or the caller fails.
            got = transfer(handle, flags)
            need(type(got) is int and got >= 0)
            fd = got
            fd_generation = _fd_key(fd, generation)
            with os.fdopen(fd, "rb", closefd=False) as stream:
                yield stream
                need(win.key(handle, canonical) == generation and _fd_key(fd, generation) == fd_generation)
                _same_named_generation(win, canonical, generation)
                need(win.key(handle, canonical) == generation)
        finally:
            if fd is None:
                need(win.close(handle))
            else:
                os.close(fd)
    except (AttributeError, OSError, TypeError, ValueError):
        raise ValueError(REASON) from None
