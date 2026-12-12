"""Private hosted OEM-source-only copy; all destination/runtime locks remain strict."""
from __future__ import annotations

from contextlib import contextmanager
from dataclasses import dataclass
from hashlib import sha256
import hmac
import os
from pathlib import Path
import stat
import sys

import stage_reviewed_oem_edge as strict
from reviewed_oem_source_handle import held_oem_reader

EDGE=strict.VERSION
RULE="reviewed_oem_source_copy_unverified"
REVIEW_SWITCH="reviewed-oem-source-readhold-v1"
CHUNK=strict.CHUNK
PINS=strict.c.PINS["edge"]


def need(ok):
    if not ok:
        raise ValueError(RULE)


def leaf_stamp(st):
    """This source-only type can encode a stable OEM hardlink, never a stage path."""
    need(stat.S_ISREG(st.st_mode) and st.st_ino>0 and st.st_nlink>=1 and st.st_size>=0
         and not getattr(st,"st_file_attributes",0)&0x400)
    return (st.st_dev,st.st_ino,st.st_size,st.st_mtime_ns,st.st_nlink)


def dir_chain(p):
    need(p.is_absolute() and p.resolve(strict=True)==p)
    return tuple((part,strict.key(part.lstat(),True)[:2]) for part in (*reversed(p.parents),p))


@dataclass(frozen=True)
class Inventory:
    dirs:tuple
    leaves:tuple
    ancestors:tuple


def source_inventory(source):
    """Only the already reviewed OEM exe + exact stable version directory."""
    base=dir_chain(source)
    names=set()
    directories={}
    leaves={}
    total=0
    def add(p, directory):
        nonlocal total
        rel=p.relative_to(source).as_posix()
        strict.c.lab.relfile(rel)
        need(len(names)<strict.MAX_FILES and rel.casefold() not in names)
        names.add(rel.casefold())
        if directory:
            directories[rel]=strict.key(p.lstat(),True)
        else:
            row=leaf_stamp(p.lstat())
            total+=row[2]
            need(total<=strict.MAX_BYTES)
            leaves[rel]=row
    def scan(folder,depth):
        need(depth<=14)
        add(folder,True)
        with os.scandir(folder) as listing:
            for e in listing:
                need(not e.is_symlink())
                target=folder/e.name
                if e.is_dir(follow_symlinks=False):
                    if folder==source/EDGE:
                        if e.name=="Installer":
                            strict.key(target.lstat(),True)
                            continue
                        need(e.name.casefold() not in ("installer","update","edgeupdate","usermetrics","userdata"))
                    scan(target,depth+1)
                else:
                    need(e.is_file(follow_symlinks=False))
                    add(target,False)
    add(source/"msedge.exe",False)
    scan(source/EDGE,0)
    need(all(p in leaves and leaves[p][2]>0 for p in PINS) and dir_chain(source)==base)
    return Inventory(tuple(sorted(directories.items())),tuple(sorted(leaves.items())),base)


def exact_name(proof, source, rel, expected):
    path=source.joinpath(*strict.c.lab.relfile(rel))
    need(path.is_relative_to(source) and path.resolve(strict=True)==path)
    need(leaf_stamp(path.lstat())==expected)
    ancestors=dir_chain(path.parent)
    head=proof.ancestors
    known=dict(proof.dirs)
    need(ancestors[:len(head)]==head)
    for p,key in ancestors[len(head):]:
        index=p.relative_to(source).as_posix()
        need(index in known and known[index][:2]==key and strict.key(p.lstat(),True)==known[index])
    return path,ancestors


@contextmanager
def held_source(proof,source,rel,expected):
    path,before=exact_name(proof,source,rel,expected)
    deferred=None
    try:
        with held_oem_reader(path) as read:
            need(leaf_stamp(os.fstat(read.fileno()))==expected and
                 exact_name(proof,source,rel,expected)==(path,before))
            try:
                yield read
            except StageFailure as error:
                # The native adapter sanitizes exceptions. Let it perform
                # its own close/revalidation before restoring the earlier
                # already-redacted destination phase, without more writes.
                deferred=error
            if deferred is None:
                need(leaf_stamp(os.fstat(read.fileno()))==expected)
                # Verify the exact name still opens to that same generation,
                # while first read handle stays held. Never inspect aliases.
                with held_oem_reader(path) as named:
                    need(leaf_stamp(os.fstat(named.fileno()))==expected and
                         exact_name(proof,source,rel,expected)==(path,before))
                need(leaf_stamp(os.fstat(read.fileno()))==expected and
                     exact_name(proof,source,rel,expected)==(path,before))
    except Exception:
        if deferred is None:
            raise
    if deferred is not None:
        raise deferred from None


def transfer(read, size, out=None):
    left=size
    digest=sha256()
    while left:
        block=read.read(min(left,CHUNK))
        need(type(block) is bytes and 0<len(block)<=left)
        digest.update(block)
        left-=len(block)
        if out is not None:
            need(out.write(block)==len(block))
    need(read.read(1)==b"")
    if out is not None:
        out.flush()
    return digest.hexdigest()


def writing_target_stamp(dst,out_fd,expected):
    # Both observations satisfy the original strict single-link file guard.
    # Our own open writer can delay its last-write timestamp; compare volume,
    # object identity and extent here, then seal mtime after closing it.
    held=strict.c._file_key(os.fstat(out_fd))
    named=strict.c._file_key(dst.lstat())
    need(held[:3]==named[:3] and held[2]==expected[2] and held[:2]!=expected[:2])
    return held


def final_targets_unchanged(target,owned,closed):
    for rel,(expected_sha,expected_stamp) in closed.items():
        path=target.joinpath(*rel.split("/"))
        trusted=owned[rel.rpartition("/")[0]]
        need(dir_chain(path.parent)==trusted)
        current_sha,current_stamp=strict.c._bounded_read(path,expected_stamp[2])
        need(current_stamp==expected_stamp and hmac.compare_digest(current_sha,expected_sha)
             and dir_chain(path.parent)==trusted)


PREFIX="DEX_ARTICLE_HELD_OEM_STAGE "
SCOPE="source_scope_unverified"
INVENTORY="source_inventory_unverified"
HELD="source_held_read_unverified"
COPY="private_copy_unverified"
VERIFY="closed_copy_readback_unverified"
SOURCE_END="source_final_drift"
PASS="copy_verified_no_browser_launch"
MODES=frozenset((SCOPE,INVENTORY,HELD,COPY,VERIFY,SOURCE_END,PASS))


class StageFailure(ValueError):
    pass


@contextmanager
def phase(status):
    need(status in MODES and status!=PASS)
    try:
        yield
    except StageFailure:
        raise
    except Exception:
        raise StageFailure(status) from None


def stage_reviewed_oem_source(env,area):
    # Only this path admits source links, with the original verified fixed
    # hosted/signed caller. Legacy copy/stage/snapshot and independent
    # candidate, Beta and staged Edge custody still require exactly one link.
    with phase(SCOPE):
        need(env.get("DX_ARTICLE_OEM_SOURCE_HARDLINK_STAGE")==REVIEW_SWITCH)
        source=strict.source_scope(env,area)
        target=area.joinpath(*strict.A)
        need(not target.parent.exists() and not target.parent.is_symlink())
        need(target.is_relative_to(area) and not source.is_relative_to(area))
    with phase(INVENTORY):
        proof=source_inventory(source)
    with phase(HELD):
        for rel,expected in proof.leaves:
            if rel not in PINS:
                continue
            with held_source(proof,source,rel,expected) as reader:
                seen=transfer(reader,expected[2])
                need(hmac.compare_digest(seen,PINS[rel]))
        need(source_inventory(source)==proof)
    with phase(COPY):
        target.parent.mkdir()
        target.mkdir()
        owned={"":dir_chain(target)}
        for rel,_ in sorted(proof.dirs,key=lambda row:(row[0].count("/"),row[0])):
            path=target.joinpath(*rel.split("/"))
            parent=rel.rpartition("/")[0]
            need(dir_chain(path.parent)==owned[parent])
            path.mkdir()
            owned[rel]=dir_chain(path)
    closed={}
    for rel,expected in proof.leaves:
        dst=target.joinpath(*rel.split("/"))
        parent=rel.rpartition("/")[0]
        with phase(COPY):
            need(dir_chain(dst.parent)==owned[parent])
        with phase(HELD), held_source(proof,source,rel,expected) as reader:
            # Creation is exclusive; source is a separate live and stable
            # handle. Neither conflated destination nor source fallback.
            with phase(COPY), dst.open("xb") as out:
                observed=transfer(reader,expected[2],out)
                fresh=writing_target_stamp(dst,out.fileno(),expected)
                need(dir_chain(dst.parent)==owned[parent])
            if rel in PINS:
                need(hmac.compare_digest(observed,PINS[rel]))
            with phase(VERIFY):
                readback,verified=strict.c._bounded_read(dst,expected[2])
                # Our own closed writer can finalize mtime; _bounded_read
                # now verifies the named identity/time across content read.
                need(verified[:3]==fresh[:3] and hmac.compare_digest(readback,observed)
                     and dir_chain(dst.parent)==owned[parent])
                closed[rel]=(observed,verified)
    with phase(VERIFY):
        need(len(closed)==len(proof.leaves))
        final_targets_unchanged(target,owned,closed)
        need(all(dir_chain(target if rel=="" else target.joinpath(*rel.split("/")))==chain
                 for rel,chain in owned.items()))
    with phase(SOURCE_END):
        need(source_inventory(source)==proof)
    return target


def main():
    code=PASS
    try:
        with phase(SCOPE):
            need(len(sys.argv)==1 and os.name=="nt")
            area=Path(os.environ["DX_SCOPE"])
        stage_reviewed_oem_source(os.environ,area)
    except Exception as e:
        code=e.args[0] if type(e) is StageFailure and len(e.args)==1 else SCOPE
        if type(code) is not str or code not in MODES or code==PASS:code=SCOPE
    print(PREFIX+code)
    return int(code!=PASS)

if __name__=="__main__": raise SystemExit(main())
