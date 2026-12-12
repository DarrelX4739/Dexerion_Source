"""No browser/native active operations: copy a reviewed system Edge version
into the exclusive disposable hosted staging root, never browser profiles.
The CI shell must check Authenticode and OEM identity before invoking this.
"""
from __future__ import annotations

from hashlib import sha256
import hmac
import os
from pathlib import Path
import re
import stat
import sys

import reviewed_runtime_custody as c

REASON="article_exact_signed_edge_stage_unverified"
CHUNK=1<<20
VERSION=c.EDGE_VERSION
A=("EDGE","Application")
MAX_BYTES=c.lab.MAX_IMAGE_BYTES
MAX_FILES=c.lab.MAX_FILES_PER_IMAGE

def need(ok):
    if not ok: raise ValueError(REASON)

def key(st,directory=False):
    need((stat.S_ISDIR(st.st_mode) if directory else stat.S_ISREG(st.st_mode) and st.st_nlink==1)
         and st.st_ino>0 and not getattr(st,"st_file_attributes",0)&0x400)
    return (st.st_dev,st.st_ino,st.st_size,st.st_mtime_ns)


def source_scope(env,area):
    # Fixed preinstalled, signed stock Edge only. Never inspect %LOCALAPPDATA%,
    # another version, a user path, or arbitrary user-provided sources.
    need(os.name=="nt" and all(env.get(k)==value for k,value in (
        ("GITHUB_ACTIONS","true"),("GITHUB_REPOSITORY","DarrelX4739/Dexerion_Source"),
        ("GITHUB_EVENT_NAME","push"),("GITHUB_REF","refs/heads/E-dev"),
        ("GITHUB_RUN_ATTEMPT","1"),("RUNNER_ENVIRONMENT","github-hosted"),
        ("RUNNER_OS","Windows"),("RUNNER_ARCH","X64"),("ImageOS","win25-vs2026"),
        ("ImageVersion","20261207.335.1"))))
    rid=env.get("GITHUB_RUN_ID","")
    need(re.fullmatch(r"[1-9][0-9]{0,20}",rid) and area==Path(env["DX_SCOPE"])
         and area==Path(env["RUNNER_TEMP"])/("dex-article-native-"+rid)
         and area==area.resolve(strict=True))
    source=Path(env["ProgramFiles(x86)"])/"Microsoft"/"Edge"/"Application"
    need(source.is_absolute() and not source.anchor.startswith("\\\\")
         and source.resolve(strict=True)==source
         and Path(env["DX_EDGE"])==source/"msedge.exe"
         and Path(env["DX_EDGE_ENGINE"])==source/VERSION/"msedge.dll")
    return source


def snapshot(root):
    """Inventory exact runtime selected subtree. Open no unrelated root leaf."""
    observed={}
    casefold=set()
    dirs=[]
    need(root.is_absolute() and root.resolve(strict=True)==root)
    basekeys=tuple((p,key(p.lstat(),True)[:2]) for p in (*reversed(root.parents),root))
    def append(path,is_dir):
        need(len(observed)+len(dirs)<MAX_FILES)
        rel=path.relative_to(root).as_posix()
        c.lab.relfile(rel)
        need(rel.casefold() not in casefold)
        casefold.add(rel.casefold())
        row=key(path.lstat(),is_dir)
        if is_dir:
            dirs.append((rel,row))
        else:
            observed[rel]=row
    append(root/"msedge.exe",False)
    def scan(d,depth):
        need(depth<=14)
        append(d,True)
        with os.scandir(d) as listing:
            for item in listing:
                path=d/item.name
                need(not item.is_symlink())
                if item.is_dir(follow_symlinks=False):
                    if d==root/VERSION:
                        # Do not copy the servicing-only Installer sibling.
                        # The whole reviewed version runtime otherwise stays
                        # intact; no renderer/support DLL/PAK is filtered out.
                        if item.name=="Installer":
                            need(not getattr(path.lstat(),"st_file_attributes",0)&0x400)
                            continue
                        need(item.name.casefold() not in ("installer","update","edgeupdate","usermetrics","userdata"))
                    scan(path,depth+1)
                else:
                    need(item.is_file(follow_symlinks=False))
                    append(path,False)
    scan(root/VERSION,0)
    need((VERSION+"/msedge.dll") in observed and
         sum(r[2] for r in observed.values())<=MAX_BYTES and
         tuple((p,key(p.lstat(),True)[:2]) for p,_ in basekeys)==basekeys)
    return tuple(sorted(dirs)),dict(sorted(observed.items())),basekeys


def copy(src,dst,expected):
    need(key(src.lstat())==expected and expected[2]>=0)
    dig=sha256()
    with src.open("rb") as read,dst.open("xb") as out:
        need(key(os.fstat(read.fileno()))==expected)
        left=expected[2]
        while left:
            data=read.read(min(left,CHUNK))
            need(0<len(data)<=left)
            left-=len(data)
            out.write(data)
            dig.update(data)
        need(read.read(1)==b"" and key(os.fstat(read.fileno()))==expected)
    need(key(src.lstat())==expected)
    return dig.hexdigest()


def stage(source,area):
    target=area.joinpath(*A)
    # The observed VM provided exact signed EXE+DLL. Isolated copy does not
    # mutate or execute them. Reject a pre-existing/alternate stage.
    need(not target.parent.exists() and not target.parent.is_symlink())
    dirs,files,_chain=snapshot(source)
    for rel,hash_pin in c.PINS["edge"].items():
        path=source.joinpath(*rel.split("/"))
        blob,_=c._bounded_read(path,files[rel][2])
        need(hmac.compare_digest(blob,hash_pin))
    target.parent.mkdir()
    target.mkdir()
    for rel,_ in sorted(dirs,key=lambda row:(row[0].count("/"),row[0])):
        target.joinpath(*rel.split("/")).mkdir()
    for rel,row in files.items():
        dst=target.joinpath(*rel.split("/"))
        actual=copy(source.joinpath(*rel.split("/")),dst,row)
        readback,_=c._bounded_read(dst,row[2])
        need(hmac.compare_digest(actual,readback) and
             (rel not in c.PINS["edge"] or hmac.compare_digest(actual,c.PINS["edge"][rel])))
    need(snapshot(source)==(dirs,files,_chain))
    return target


def main():
    try:
        need(len(sys.argv)==1)
        area=Path(os.environ["DX_SCOPE"])
        stage(source_scope(os.environ,area),area)
        return 0
    except Exception: return 1

if __name__=="__main__": raise SystemExit(main())
