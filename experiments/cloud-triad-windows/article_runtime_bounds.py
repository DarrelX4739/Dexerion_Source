"""Pure staging bounds, with no native, measurement, meter or browser imports."""
from __future__ import annotations

import re
import stat

import resource_runner_core as core

HEX = re.compile(r"[0-9a-f]{64}\Z")
RESERVED = re.compile(r"(?i)(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)")
PART = re.compile(r"[A-Za-z0-9_-][A-Za-z0-9_. +()-]{0,126}\Z")
MAX_LOCK = 2**20
MAX_FILES_PER_IMAGE = 5000
MAX_IMAGE_BYTES = 4 * 2**30


def need(ok):
    core.need(ok, "windows_lab_unverified")


def unlinked(path, *, directory=False):
    obj = path.lstat()
    need(not getattr(obj,"st_file_attributes",0) & getattr(stat,"FILE_ATTRIBUTE_REPARSE_POINT",0x400)
         and not stat.S_ISLNK(obj.st_mode))
    if directory:
        need(stat.S_ISDIR(obj.st_mode))
    else:
        need(stat.S_ISREG(obj.st_mode) and obj.st_nlink == 1)
    return obj


def relfile(s):
    need(type(s) is str and 1 <= len(s) <= 240 and not any(c in s for c in "\\:"))
    parts = s.split("/")
    need(all(PART.fullmatch(p) and not p.endswith((".", " ")) and not RESERVED.match(p)
             for p in parts))
    return parts


def unique_keys(pairs):
    out = {}
    for k,v in pairs:
        need(k not in out)
        out[k] = v
    return out
