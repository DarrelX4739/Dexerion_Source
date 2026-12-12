"""One unscored Windows readback of each cold browser's synthetic fixture.

The DOM tuple describes delivery-time CSS; other dimensions describe the
later owned native capture. Do not equate different timestamps or score them.
"""
from __future__ import annotations

from pathlib import Path
import tempfile
import time

import visual_preflight as vis
from diagnostic_fixture import DELIVERY_WAIT, diagnostic_server, pixel_palette

ROLES = ("dexerion", "edge", "chrome")
DOM_KEYS = {"cssViewport", "dprPermille", "visibility", "expectedCornerColors",
            "expectedCornerBounds", "fixtureTitleExact", "twoAnimationFrames"}
MAX_CANDIDATES = 48


def row(role):
    return {"role":role,"stage":"fixture_or_profile_unavailable","getCompleted":False,"dom":None,
            "outerPx":None,"clientPx":None,"nativeDpi":None,"palette":None,"viewportPx":None}


def css_pair(value,minimum=0):
    return (isinstance(value,(tuple,list)) and len(value)==2
            and all(type(n) is int and minimum<=n<=4096 for n in value))


def sanitized_dom(item):
    if (not isinstance(item,dict) or set(item)!=DOM_KEYS or not css_pair(item["cssViewport"])
            or type(item["dprPermille"]) is not int or not 100<=item["dprPermille"]<=10000
            or type(item["visibility"]) is not str or item["visibility"] not in ("visible","hidden","prerender")
            or any(type(item[k]) is not int or not 0<=item[k]<=15
                   for k in ("expectedCornerColors","expectedCornerBounds"))
            or any(type(item[k]) is not bool for k in ("fixtureTitleExact","twoAnimationFrames"))):
        return None
    # Clone the two scalars in CSS dimensions as well as the known primitive fields.
    return {**item,"cssViewport":list(item["cssViewport"])}


def classify_viewport(pixels,w,h):
    """Geometry only, from the same full-pixel proof as the scored lane."""
    try:
        tl,tr,bl,br=(vis._tile_points(w,h,pixels,col) for col in vis.CORNERS)
    except ValueError:
        return "palette_ambiguous",None
    if not all((tl,tr,bl,br)):
        return "palette_missing_tiles",None
    candidates=0
    compatible=False
    found=None
    inset=vis.CORNERS_INSET
    for x0,y0 in tl:
        for x1,_ in ((x,y) for x,y in tr if y==y0):
            for _,y1 in ((x,y) for x,y in bl if x==x0):
                if (x1,y1) not in br:
                    continue
                candidates+=1
                if candidates>MAX_CANDIDATES:
                    return "palette_ambiguous",None
                x,y=x0-inset,y0-inset
                ww,hh=x1-x0+2*inset+vis.EDGE,y1-y0+2*inset+vis.EDGE
                if not (x>=0 and y>=0 and 320<=ww<=w-x and 220<=hh<=h-y):
                    continue
                compatible=True
                expected=b"".join(vis.view_clip(ww,hh,vis.scene_rgb(ww,hh),ww,hh))
                actual=b"".join(vis.view_clip(w,h,pixels,ww,hh,x,y))
                if expected==actual:
                    if found is not None:
                        return "palette_ambiguous",None
                    found=[ww,hh]
    if found is not None:
        return "palette_exact",found
    return ("palette_interior_mismatch" if compatible else "palette_rectangle_incompatible"),None


def capture(native,job,hwnd,record):
    try:
        job.assert_foreground(hwnd)
        bounds=job.outer(hwnd)
        dpi=job.api.GetDpiForWindow(hwnd)
        if not css_pair(bounds,1) or type(dpi) is not int or not 48<=dpi<=768:
            return "owned_capture_unavailable"
        raw=job.capture(hwnd)  # One native owned physical client capture, memory only.
        job.assert_foreground(hwnd)
        if job.outer(hwnd)!=bounds or job.api.GetDpiForWindow(hwnd)!=dpi:
            return "owned_capture_unavailable"
    except (native.Hold,OSError):
        return "owned_capture_unavailable"
    record.update(outerPx=list(bounds),nativeDpi=dpi)
    try:
        w,h,pix=vis.parse_ppm(raw)
        record["clientPx"]=[w,h]
        record["palette"]=pixel_palette(raw,(0,0,w,h))
        stage,record["viewportPx"]=classify_viewport(pix,w,h)
    except (ValueError,OSError):
        return "palette_unavailable"
    return stage


def _live(native,job,fixture,cutoff,work,record):
    hwnd=None
    try:
        try:
            hwnd=job.window(timeout=30)
            # Only one activation/placement and no correction attempts. The
            # beacon may already describe the page before this placement.
            job.activate(hwnd,width=min(960,work[0]-4),height=min(680,work[1]-4))
        except (native.Hold,OSError):
            record.update(stage="owned_window_unavailable",getCompleted=fixture["delivery"].is_set())
            return
        delivered=fixture["delivery"].wait(max(0,cutoff-time.monotonic()))
        record["getCompleted"]=bool(delivered)
        if not delivered:
            record["stage"]="fixture_get_unavailable"
            return
        record["dom"]=sanitized_dom(fixture["beacon"]())  # Authenticated and bounded by the helper.
        record["stage"]=capture(native,job,hwnd,record)
    except (native.Hold,OSError,ValueError,TypeError,RuntimeError):
        record["stage"]="owned_capture_unavailable"
    finally:
        if hwnd is not None:
            try:
                job.close(hwnd)
            except (native.Hold,OSError):
                # The enclosing normal exit must independently prove this
                # exact private job drained after its owned-only cleanup.
                pass


def observe(native,specs,work,window_args,ensure_assets):
    """One exact fresh cold launch per pinned product, no resource sampling."""
    records=[]
    unsafe=False
    for role in ROLES:
        info=row(role)
        if unsafe:
            info["stage"]="not_attempted_unsafe_scope"
            records.append(info)
            continue
        spec=specs[role]
        try:
            ensure_assets(spec)
            with tempfile.TemporaryDirectory(prefix="dexwin-diagnostic-"+role+"-") as tmp:
                profile=Path(tmp)
                with diagnostic_server() as fixture:
                    cutoff=time.monotonic()+DELIVERY_WAIT
                    args=window_args(role,profile,spec["version"],fixture["url"],diagnose=True)
                    try:
                        with native.OwnedJob(spec["path"],args,spec["path"].parent) as job:
                            _live(native,job,fixture,cutoff,work,info)
                        # Only a normal owned-job context exit brings us here.
                    except (native.Hold,OSError,RuntimeError,ValueError,TypeError):
                        # Entry/cleanup failed or was not independently proven.
                        # Never carry a partial observation into another launch.
                        info=row(role)
                        info["stage"]="owned_scope_unverified"
                        unsafe=True
                    else:
                        ensure_assets(spec)
        except (native.Hold,OSError,RuntimeError,ValueError,TypeError):
            if not unsafe:
                info=row(role)
        records.append(info)
    return records
