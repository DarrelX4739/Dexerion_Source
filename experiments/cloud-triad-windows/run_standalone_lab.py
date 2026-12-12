"""Run a pinned exact-browser comparison in a disposable local Windows lab."""
from __future__ import annotations

import argparse
import ctypes as C
import hashlib
import json
import os
from pathlib import Path, PureWindowsPath
import re
import stat
import sys
import tempfile

import qualify_retained as q
import resource_runner_core as core
import process_snapshot
import taskmgr_gpu_snapshot as wddm
import qualify_gpu_host
import strict_resource_admission as strict
from meter_worker import Meter
import standalone_resource_v2 as runner
import standalone_receipt_v2 as entry
import win32_native as native
from run_retained_attribution import measured_memory_control

LAB = "DexerionResourceLab"
FORMAT = "dexerion-disposable-windows-reviewed-lab-lock-v2"
DEXERION_REVIEWS = {
    "stock": (q.v6.SOURCE, q.v6.SOURCE_TREE, q.PINNED["dexerion"][1], q.STOCK_ASAR),
    "adaptive-restart-review": (
        "dfe4cfb2fd3cd221372dc762a743015e975eb783", "0ab6187745dadb4ee34015295d0fa5390be0d0b1",
        "aa06808c875567d733d71f5d2b02824714f4d6085f9cb4a870cab4e4daf3af86",
        "f7aca2ab9a81e6091772cddadc18c6f17da4d9fa7ddb02a51932de49a37520fa",
    ),
}
ACKNOWLEDGE = "disposable-offline-lab"
ROLE_PATHS = {"dexerion": "dexerion.exe", "edge": "msedge.exe", "chrome": "chrome.exe"}
ENGINE_FILES = {"edge": "msedge.dll", "chrome": "chrome.dll"}
HEX = re.compile(r"[0-9a-f]{64}\Z")
RESERVED = re.compile(r"(?i)(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)")
PART = re.compile(r"[A-Za-z0-9_-][A-Za-z0-9_. +()-]{0,126}\Z")
MAX_LOCK = 2**20
MAX_FILES_PER_IMAGE = 5000
MAX_IMAGE_BYTES = 4 * 2**30
HOLD = {
    "lab": "standalone_windows_stock",
    "state": "hold",
    "reason": "disposable_host_or_pinned_assets_unverified",
    "readings": None,
    "comparativeScore": None,
}

def need(ok):
    core.need(ok, "windows_lab_unverified")


def root_argument(value):
    # One local drive root pattern, no arbitrary profile/install directories,
    # UNC paths, drive-relative paths, decimal ADS names or root redirection.
    need(type(value) is str and re.fullmatch(r"[A-Za-z]:\\DexerionResourceLab\\?", value) is not None)
    p = PureWindowsPath(value)
    need(len(p.parts) == 2 and p.name == LAB)
    return p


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


def reviewed_dexerion(source,tree):
    pins=[row for row in DEXERION_REVIEWS.values() if row[:2]==(source,tree)]
    need(len(pins)==1)
    return pins[0]


def decode_lock(raw, required_digest):
    need(type(required_digest) is str and HEX.fullmatch(required_digest)
         and 0 < len(raw) <= MAX_LOCK and hashlib.sha256(raw).hexdigest() == required_digest)
    obj = json.loads(raw.decode("utf-8","strict"),object_pairs_hook=unique_keys)
    need(type(obj) is dict and set(obj)=={"format","source","sourceTree","assets"}
         and obj["format"]==FORMAT)
    reviewed=reviewed_dexerion(obj["source"],obj["sourceTree"])
    assets=obj["assets"]
    need(type(assets) is dict and set(assets)==set(ROLE_PATHS))
    for role, rows in assets.items():
        need(type(rows) is dict and 0 < len(rows) <= MAX_FILES_PER_IMAGE)
        need(len({p.casefold() for p in rows}) == len(rows))
        for name,digest in rows.items():
            relfile(name)
            need(type(digest) is str and HEX.fullmatch(digest))
        exe=ROLE_PATHS[role]
        need(rows.get(exe)==(reviewed[2] if role=="dexerion" else q.PINNED[role][1]))
        if role=="dexerion":
            need(rows.get("resources/app.asar")==reviewed[3])
        else:
            canonical=ENGINE_FILES[role]
            need(sum(name in (canonical, q.PINNED[role][0]+"/"+canonical) for name in rows)==1)
    return obj


def read_lock(path, required_digest):
    file_info=unlinked(path)
    need(0<file_info.st_size<=MAX_LOCK)
    with path.open("rb") as stream:
        raw=stream.read(MAX_LOCK+1)
    return decode_lock(raw, required_digest)


def tree_manifest(root):
    unlinked(root,directory=True)
    rows,total={},0
    def bad_walk(_):
        need(False)
    for current, dirs, files in os.walk(root,followlinks=False,onerror=bad_walk):
        here=Path(current)
        for d in dirs:
            relfile((here/d).relative_to(root).as_posix())
            unlinked(here/d,directory=True)
        for f in files:
            path=here/f
            rel=path.relative_to(root).as_posix()
            relfile(rel)
            before=unlinked(path)
            total+=before.st_size
            need(total<=MAX_IMAGE_BYTES and len(rows)<MAX_FILES_PER_IMAGE)
            with path.open("rb") as data:
                digest=hashlib.file_digest(data,"sha256").hexdigest()
            after=unlinked(path)
            need((before.st_size,before.st_mtime_ns,before.st_dev,before.st_ino)==
                 (after.st_size,after.st_mtime_ns,after.st_dev,after.st_ino))
            rows[rel]=digest
    need(len({p.casefold() for p in rows})==len(rows))
    return rows


def verify_payload(root, lock):
    area=root/"assets"
    unlinked(area,directory=True)
    need({p.name for p in area.iterdir()}==set(ROLE_PATHS))
    for role in ROLE_PATHS:
        need(tree_manifest(area/role)==lock["assets"][role])


def verify_desktop(controls):
    need(type(controls) is dict and controls.get("interactiveDefaultDesktop") is True
         and controls.get("nativeRgbWitness") is True and controls.get("bornExitedChildCredited") is True)
    work, screen = controls.get("workPx"), controls.get("screenPx")
    need(all(type(dim) in (list,tuple) and len(dim)==2 and all(type(n) is int for n in dim)
             for dim in (work,screen)))
    need(all(size<=usable<=full<=maximum for size,usable,full,maximum in
             zip(q.natural.INITIAL,work,screen,(3840,2160))))
    # The shared native qualifier still checks actual 96 DPI and exact
    # 890x615 output on each arm, including any adjustment of OEM windows.


def fixed_drive(root):
    try:
        kernel=C.WinDLL("kernel32.dll",use_last_error=True)
        call=native._fn(kernel,"GetDriveTypeW",C.c_uint32,C.c_wchar_p)
        return call(root.anchor)==3  # DRIVE_FIXED, never an SMB-mapped drive
    except (AttributeError,OSError):
        return False


def stage_browser_specs(root, lock):
    dest={}
    review=reviewed_dexerion(lock["source"],lock["sourceTree"])
    for role,filename in ROLE_PATHS.items():
        version= q.PINNED[role][0]
        exe=review[2] if role=="dexerion" else q.PINNED[role][1]
        data=q.v6.stable_binary(role,root/"assets"/role/filename,version)
        need(data["sha256"]==exe and (role!="dexerion" or data["appAsarSha256"]==review[3]))
        dest[role]=data
    return dest


def hardware_preflight(host=native):
    try:
        make_gpu=qualify_gpu_host.gpu_factory(host)
        energy=Meter()
        try: energy.start(None,None)
        finally: energy.close()
        return make_gpu
    except Exception:
        raise core.Hold("timed_gpu_or_physical_energy_evidence_missing") from None


def run(root, lock_digest, *, host=native):
    # Caller attests this is already isolated, fresh, and uses no personal
    # account or browser data. User-space software cannot attest VM custody.
    need(os.name=="nt" and fixed_drive(root))
    need(root.resolve(strict=True)==root)
    unlinked(root,directory=True)
    unlinked(root/"assets",directory=True)
    need(not (root/"receipt.json").exists() and not (root/"receipt.json").is_symlink())
    gpu_file=root/"gpu-after-window.json"
    need(not gpu_file.exists() and not gpu_file.is_symlink())
    lock_path=root/"asset-lock.json"
    lock=read_lock(lock_path,lock_digest)
    verify_payload(root,lock)
    specs=stage_browser_specs(root,lock)
    verify_desktop(q.v6.host_controls(host))
    measured_memory_control(host)
    scratch=root/"scratch"
    # Require a fresh dedicated subtree; no lock path is a temp directory.
    scratch.mkdir(mode=0o700,exist_ok=False)
    outer=tempfile.tempdir
    try:
        tempfile.tempdir=str(scratch)
        # Hardware is required: there is no command-line switch to downgrade
        # a full benchmark to CPU/RAM. Locks are private and calibration fresh.
        make_gpu=hardware_preflight(host)
        gpu_rows=[]
        def after_window(job,hwnd):
            base=process_snapshot.capture(job,hwnd)
            # Re-run real owned native generation and adapter validation
            # for each Windows performance provider sample.
            gpu_rows.append(wddm.optional_wddm_snapshot(job,hwnd,host))
            return base
        try:
            payload,status=entry.inspect_receipt(runner.run(
                q,host,specs,make_gpu=make_gpu,gpu_project=strict.require_gpu,process_snapshot=after_window),
                0,gpu_project=strict.require_gpu)
            need(status==0)
            payload=strict.require_every_arm(payload)
            payload={**payload,"dexerionSource":lock["source"],"dexerionSourceTree":lock["sourceTree"]}
        except core.Hold as e:
            if "gpu" in str(e) or "energy" in str(e):
                raise core.Hold("timed_gpu_or_physical_energy_evidence_missing") from None
            raise
        need(read_lock(lock_path,lock_digest)==lock)
        verify_payload(root,lock)
        # Exclusive create and 8192-byte check inherited from original runner.
        q.v6.private_receipt(root/"receipt.json",payload)
        if gpu_rows:
            # The additional WDDM table has a separate, bounded output. A hold in
            # it must not discard otherwise valid timing and native RAM data.
            event={"format":"dexerion-windows-wddm-post-window-v1","comparativeScore":None,
                   "rows":gpu_rows if len(gpu_rows)==len(runner.SEQUENCE) else [],
                   "sequence":list(runner.SEQUENCE) if len(gpu_rows)==len(runner.SEQUENCE) else []}
            raw=json.dumps(event,separators=(",",":"),ensure_ascii=True,allow_nan=False)
            if len(raw)>512*1024:
                raw='{"format":"dexerion-windows-wddm-post-window-v1","state":"not_measured","reason":"output_limit"}'
            try:
                with gpu_file.open("x",encoding="ascii",newline="\n") as file:
                    file.write(raw+"\n")
            except OSError:
                # The canonical result is already durable. Do not convert
                # a denied optional export into a failed benchmark.
                pass
        return payload
    finally:
        tempfile.tempdir=outer
        try:
            scratch.rmdir() # never remove unknown files or other directories
        except OSError:
            pass


class Parser(argparse.ArgumentParser):
    def error(self,_message):
        raise core.Hold("windows_lab_unverified")


def main(argv=None):
    args=sys.argv[1:] if argv is None else argv
    if args==["--check-hardware"]:
        try:
            hardware_preflight()
        except core.Hold:
            print("DEX_STANDALONE_HARDWARE "+json.dumps(strict.HARDWARE_HOLD,separators=(",",":")))
            return 1
        print('DEX_STANDALONE_HARDWARE {"state":"qualified_preflight_only","fullBenchmarkPassed":false}')
        return 0
    parser=Parser(description=__doc__,allow_abbrev=False,
                  epilog="Run with --check-hardware alone to preflight the mandatory GPU and energy counters.")
    parser.add_argument("--lab-root",required=True)
    parser.add_argument("--reviewed-lock-sha256",required=True)
    parser.add_argument("--confirm-disposable-lab",required=True)

    try:
        a=parser.parse_args(args)
        need(a.confirm_disposable_lab==ACKNOWLEDGE)
        root_argument(a.lab_root)
        payload=run(Path(a.lab_root),a.reviewed_lock_sha256)
        rc=0
    except core.Hold as error:
        payload,rc=(dict(strict.HARDWARE_HOLD) if str(error)=="timed_gpu_or_physical_energy_evidence_missing" else dict(HOLD)),1
    except Exception:
        payload,rc=dict(HOLD),1
    print("DEX_STANDALONE_WINDOWS_LAB "+json.dumps(payload,separators=(",",":"),allow_nan=False))
    return rc


if __name__=="__main__":
    raise SystemExit(main())
