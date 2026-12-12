"""One fixed read-only OEM source diagnostic. Never build, launch, copy or write."""
from __future__ import annotations

import os
from pathlib import Path
import stat
import sys

import stage_reviewed_oem_edge as frozen

PREFIX="DEX_ARTICLE_EDGE_SOURCE_DIAGNOSTIC "
HOST="host_scope_unverified"
ROOT="approved_oem_root_unverified"
LAYOUT="source_layout_unverified"
REPARSE="source_reparse"
HARDLINK="source_hardlink"
NO_ID="source_identity_unavailable"
DRIFT="source_path_drift"
FD="source_fd_path_identity_mismatch"
PASS="source_checks_pass_full_copy_unresolved"
ALLOWED=frozenset((HOST,ROOT,LAYOUT,REPARSE,HARDLINK,NO_ID,DRIFT,FD,PASS))


def frames(error):
    current=error.__traceback__
    while current is not None:
        yield current
        current=current.tb_next


def file_status(info, directory):
    keys=(getattr(info,"st_mode",0),getattr(info,"st_file_attributes",0),
          getattr(info,"st_ino",0),getattr(info,"st_nlink",0))
    mode,attributes,index,links=keys
    if attributes&0x400 or stat.S_ISLNK(mode):
        return REPARSE
    if not directory and links>1:
        return HARDLINK
    if index<=0 or (not directory and links<=0):
        return NO_ID
    return LAYOUT


def snapshot_failure(error):
    for stack in frames(error):
        frame=stack.tb_frame
        if frame.f_code is frozen.key.__code__:
            return file_status(frame.f_locals["st"],frame.f_locals["directory"])
        # Special cases in the exact immutable f86d86c… source. No line
        # number or captured locals are ever printed, and the workflow locks
        # that inherited blob before running this diagnostic.
        if frame.f_globals is frozen.__dict__ and frame.f_code.co_name=="scan" and stack.tb_lineno in (79,86):
            return REPARSE
    return LAYOUT


def qualified_source(env):
    try:
        return frozen.source_scope(env,Path(env["DX_SCOPE"])),None
    except Exception as error:
        inside=[item.tb_lineno for item in frames(error)
                if item.tb_frame.f_code is frozen.source_scope.__code__]
        # 46–50 is the hardcoded OEM x86 root, not any user path/fallback.
        return None,ROOT if inside and 46<=inside[-1]<=50 else HOST


def anchored_identity(source,files):
    # Hold only the two already signed exact EXE/DLL paths, without reading
    # bytes. The tree observation separately checks each approved relative
    # entry and catches inadequate path metadata before any file handle.
    for rel in sorted(frozen.c.PINS["edge"]):
        path=source.joinpath(*rel.split("/"))
        try:
            expected=files[rel]
            if frozen.key(path.lstat())!=expected:
                return DRIFT
        except OSError:
            return DRIFT
        except (AttributeError,KeyError,ValueError) as e:
            return snapshot_failure(e)
        try:
            with path.open("rb") as src:
                opened=os.fstat(src.fileno())
                if frozen.key(opened)!=expected:
                    return FD
        except (OSError,AttributeError,ValueError):
            return FD
        try:
            if frozen.key(path.lstat())!=expected:
                return DRIFT
        except (OSError,AttributeError,ValueError):
            return DRIFT
    return PASS


def diagnose(env):
    source,why=qualified_source(env)
    if why:
        return why
    try:
        _,files,_=frozen.snapshot(source)
    except Exception as e:
        return snapshot_failure(e)
    return anchored_identity(source,files)


def main():
    try:
        code=diagnose(os.environ) if len(sys.argv)==1 else HOST
    except Exception:
        code=LAYOUT
    if code not in ALLOWED:code=LAYOUT
    print(PREFIX+code)
    # Any diagnostic enum is useful and scoped; nothing passes the runtime
    # admission or measures a browser. A finding isn't a crashing workflow.
    return 0

if __name__=="__main__": raise SystemExit(main())
