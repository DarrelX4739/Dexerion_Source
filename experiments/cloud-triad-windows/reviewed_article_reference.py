"""Pre-measurement-only semantic gate over already-owned pinned fixture RGB crops."""
from __future__ import annotations
from dataclasses import dataclass
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import struct
import subprocess

import cloud_reading_fixture as f

HOLD="article_independent_reference_unverified"
W,H=f.TEXT_RECT[2:]
HEAD=54
HEAD_BAND=(65,111)
BODY_BAND=(114,155)
MARGIN=8
MAX_STRIPS=47
MAX=24
PRIMARY=f.PRIMARY_INK
EYEBROW=f.EYEBROW_INK
PASSIVE=(
    "This continuation stays open while the main article is read.",
    "Compare the shape of the lower landing at the next visit.",
)

def require(condition):
    if not condition: raise f.Hold(HOLD)

@dataclass(frozen=True, slots=True)
class Crop:
    seen:f.Seen
    rows:tuple[bytes,...]


def from_owned_capture(native_ppm,seen):
    """Use exactly the same raw capture, never recompute/mint from another arm."""
    require(type(seen) is f.Seen)
    w,_,base=f._layout(native_ppm)
    ox,oy=seen.page_origin
    rx,ry,_,_=f.TEXT_RECT
    rows=tuple(native_ppm[p:p+W*3] for y in range(ry,ry+H)
               for p in (base+((oy+y)*w+ox+rx)*3,))
    crop=Crop(seen,rows)
    validate(crop)
    return crop


def validate(c):
    require(type(c) is Crop and type(c.seen) is f.Seen and len(c.rows)==H and
            all(type(row) is bytes and len(row)==W*3 for row in c.rows) and
            sha256(b"".join(c.rows)).hexdigest()==c.seen.content_sha256)
    require(0<=c.seen.slot<=f.FOREGROUND and
            0<=c.seen.offset<=(f.N*f.STRIDE-H if c.seen.slot==f.FOREGROUND else 0))


def ink_bands(c,color):
    # Align on actual RGB triplets, never a color hit across two pixel boundaries.
    hot=[]
    for y,row in enumerate(c.rows):
        count=row.count(color)
        if count>=2:
            aligned=sum(1 for m in re.finditer(re.escape(color),row) if m.start()%3==0)
            if aligned>=2:
                hot.append((y,aligned))
    if not hot: return ()
    groups=[]
    y0=last=hot[0][0]
    width=hot[0][1]
    for y,n in hot[1:]:
        if y-last>4:
            groups.append((y0,last+1,width))
            y0,width=y,0
        last=y
        width+=n
    groups.append((y0,last+1,width))
    # Off-band/clipped incidental marks are not OCR anchors.
    return tuple((a,b,w) for a,b,w in groups if b-a>=3 and w>=9 and b-a<=40)


def words(text):
    require(type(text) is str and 0<len(text)<=240 and
            re.fullmatch(r"[A-Za-z0-9 .,:;!?()'\"\n\-]+",text))
    tokens=tuple(re.findall(r"[a-z0-9]+",text.lower()))
    require(tokens)
    return tokens


@dataclass(frozen=True, slots=True)
class Strip:
    kind:str
    section:int
    top:int
    last:int
    expected:tuple[str,...]


def anchor_strips(slot,offset):
    require(type(slot) is int and 0<=slot<=f.FOREGROUND and type(offset) is int and
            0<=offset<=(f.N*f.STRIDE-H if slot==f.FOREGROUND else 0))
    out=[]
    for sec in range(f.N if slot==f.FOREGROUND else 1):
        heading,first=(f.NOTES[sec][0:2] if slot==f.FOREGROUND else (f.SIDE[slot],PASSIVE[0]))
        origin=sec*f.STRIDE-offset
        for kind,bounds,text in (("heading",HEAD_BAND,heading),("first_body",BODY_BAND,first)):
            lo,hi=bounds
            if MARGIN<=origin+lo<origin+hi<=H-MARGIN:
                out.append(Strip(kind,sec,origin+lo,origin+hi,words(text)))
    require(2<=len(out)<=3 and {x.kind for x in out}=={"heading","first_body"})
    return tuple(out)


def ink_for_band(bands,strip):
    # The windows are predeclared, not scanned to tune OCR. A second word row
    # beginning near the lower edge of a first-body window is clipped by
    # design and never becomes evidence of the first body anchor.
    candidates=[]
    for a,b,n in bands:
        aa=a-strip.top; bb=b-strip.top
        if strip.kind=="heading":
            hit=5<=aa<=27 and aa+9<=bb<=strip.last-strip.top-1
        else:
            hit=2<=aa<=21 and aa+7<=bb<=strip.last-strip.top-2
        if hit:
            candidates.append((a,b,n))
    require(len(candidates)==1)
    return candidates[0]


def bmp_strip(c,strip,ink):
    validate(c)
    a,b,_=ink
    w=W*2
    h=(strip.last-strip.top)*2
    stride=w*3
    out=bytearray(HEAD+stride*h)
    out[:14]=struct.pack("<2sIHHI",b"BM",len(out),0,0,HEAD)
    out[14:54]=struct.pack("<IiiHHIIiiII",40,w,h,1,24,0,stride*h,3780,3780,0,0)
    for i,y in enumerate(reversed(range(strip.top,strip.last))):
        rgba=c.rows[y]
        if y<a-2 or y>b+1:
            # Outside the bound complete independent ink line, keep background;
            # this avoids a residual partial line influencing PSM single line.
            rgba=rgba[:3]*W
        twinned=bytearray(stride)
        for ix in (0,1):
            twinned[ix*3:stride:6]=rgba[2::3]
            twinned[ix*3+1:stride:6]=rgba[1::3]
            twinned[ix*3+2:stride:6]=rgba[0::3]
        pos=HEAD+2*i*stride
        out[pos:pos+2*stride]=twinned*2
    return out


def verify_strip(strip,ink,external):
    require(type(external) is list and len(external)==1)
    line=external[0]
    require(type(line) is dict and set(line)=={"text","conf","box","words"})
    require(type(line["conf"]) is int and 76<=line["conf"]<=100)
    observations=line["words"]
    require(type(observations) is list and 1<=len(observations)<=24)
    a,b,_=ink
    oy=(a-strip.top)*2
    last=(b-strip.top)*2
    parsed=[]
    for r in observations:
        require(type(r) is dict and set(r)=={"text","conf","box"})
        box=r["box"];q=r["conf"]
        require(type(box) is list and len(box)==4 and all(type(x) is int for x in box)
                and type(q) is int and 0<=q<=100)
        x,y,xe,ye=box
        require(0<x<xe<=W*2 and 0<=y<ye<=(strip.last-strip.top)*2)
        parsed.append((x,y,xe,ye,q,r["text"]))
    require(18<=parsed[0][0]<=58 and all(u[2]<=v[0]+10 for u,v in zip(parsed,parsed[1:])))
    expected=strip.expected
    if strip.kind=="first_body":
        require(len(expected)>=7)
        target="".join(expected[:7])
    else:
        target="".join(expected)
    # The entire isolated first line must agree with a literal prefix of the
    # pinned paragraph. Only anchor words carry a hard confidence minimum;
    # low-confidence but unchanged trailing words don't block valid content.
    if strip.kind=="first_body":
        all_line="".join("".join(words(r[5])) for r in parsed)
        require("".join(expected).startswith(all_line) and all_line.startswith(target))
    letters=""
    qc=[]
    for x,y,xe,ye,q,text in parsed:
        term="".join(words(text))
        if strip.kind=="first_body" and letters==target:
            break
        require(y<=last-3 and ye>=oy+3 and 65<=q<=100)
        letters+=term
        qc.extend([q]*len(term))
        require(target.startswith(letters) or letters.startswith(target))
        if strip.kind=="first_body" and letters.startswith(target):
            # First prefix cannot spill into a fractional OCR token; exact
            # spelling must end on an observed token (merges inside allowed).
            require(letters==target)
            break
    require(letters==target and bool(qc) and sum(qc)>=84*len(qc))


def build_strip(c):
    validate(c)
    ink=ink_bands(c,PRIMARY)
    req=anchor_strips(c.seen.slot,c.seen.offset)
    result=[]
    for spec in req:
        bounded=ink_for_band(ink,spec)
        result.append((spec,bounded,bmp_strip(c,spec,bounded)))
    return tuple(result)

def worker_scope(node,source,modules,private):
    require(all(type(p) is type(private) and p.is_absolute() and p.resolve(strict=True)==p
                for p in (node,source,modules,private)))
    require(source.name=="reviewed_article_ocr.cjs" and source.is_file()
            and modules.name=="node_modules" and modules.is_dir()
            and (node.name.lower()=="node.exe" if os.name=="nt" else node.name=="node"))
    env={k:v for k,v in os.environ.items() if k.upper() in ("SYSTEMROOT","WINDIR")}
    env.update(TMP=str(private),TEMP=str(private),DX_ARTICLE_OCR_MODULES=str(modules))
    return env


def verify_dependency_scope(node,source,modules,private):
    env=worker_scope(node,source,modules,private)
    try:
        proof=subprocess.run([str(node),str(source),"--preflight"],env=env,cwd=private,
                             stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,
                             check=True,timeout=20)
        require(proof.stdout==b"")
    except (OSError,ValueError,subprocess.SubprocessError):
        raise f.Hold(HOLD) from None


def worker(node,source,modules,private,crops):
    """Run after the independent browser Job closes; all raw crops only in RAM."""
    require(type(crops) is tuple and 5<=len(crops)<=MAX and all(type(c) is Crop for c in crops))
    env=worker_scope(node,source,modules,private)
    groups=tuple(build_strip(c) for c in crops)
    images=tuple(image for group in groups for _,_,image in group)
    require(10<=len(images)<=MAX_STRIPS)
    payload=struct.pack("<I",len(images))+b"".join(struct.pack("<I",len(im))+im for im in images)
    try:
        out=subprocess.run([str(node),str(source)],input=payload,env=env,cwd=private,
                           stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,check=True,timeout=90)
        require(0<len(out.stdout)<=150_000)
        points=json.loads(out.stdout)
    except (OSError,ValueError,subprocess.SubprocessError):
        raise f.Hold(HOLD) from None
    require(type(points) is list and len(points)==len(images))
    idx=0
    for group in groups:
        for spec,ink,_ in group:
            verify_strip(spec,ink,points[idx]); idx+=1
    return freeze(tuple((c.seen.slot,c.seen.offset,c.seen.content_sha256) for c in crops))


def freeze(rows):
    require(type(rows) is tuple and 5<=len(rows)<=MAX)
    index={}
    for slot,offset,digest in rows:
        if (slot,offset) in index:
            require(index[(slot,offset)]==digest)
        index[(slot,offset)]=digest
    sorted_rows=tuple((*k,v) for k,v in sorted(index.items()))
    return sorted_rows,f.reference_sha256(sorted_rows)
