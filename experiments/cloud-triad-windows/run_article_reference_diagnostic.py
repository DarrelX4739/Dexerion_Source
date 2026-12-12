"""Inert adapter: exact private Beta reference path, with all measurement entrypoints denied."""
from __future__ import annotations

from contextlib import ExitStack
import os
import sys

import run_article_same_host as original
import run_article_cpu_ram as runner
import run_article_native_reference as reference

OPT_IN="reviewed-reference-localization-v1"
PREFIX="DEX_ARTICLE_REFERENCE_DIAGNOSTIC "
RUNTIME="runtime_assets_unverified"
OCR="ocr_dependency_unverified"
DESKTOP="desktop_control_unverified"
PRIVATE="private_beta_setup_unverified"
VISIBLE="first_visible_fixture_unverified"
TRACE="reference_trace_or_finish_unverified"
SUCCESS="reference_verified_no_comparable_arms"
_OUTCOMES=frozenset((RUNTIME,OCR,DESKTOP,PRIVATE,VISIBLE,TRACE,SUCCESS))
_STOPPED=object()
_REFERENCE_KEY="DX_ARTICLE_REFERENCE_SHA"
_FORWARD_KEYS=("--candidate","--beta","--edge","--edge-engine","--receipt",
               "--optical-reference","--approved-reference-sha256")


class Invalid(RuntimeError):
    pass


def need(ok):
    if not ok:
        raise Invalid()


def attach(stack,mod,key,replacement):
    old=getattr(mod,key)
    stack.callback(setattr,mod,key,old)
    setattr(mod,key,replacement)
    return old


def execute_reference_only(argv):
    """Use original exact guarded execute and diagnostic-only scoped callbacks.

    No stdout during native controls. No new capture or chronology. Nothing
    modifies process flags, thresholds, reference checks, local fixture,
    foreground conditions or cleanup. Restore every original callback.
    """
    state=RUNTIME
    step=0
    opt=OPT_IN
    prior=os.environ.get(_REFERENCE_KEY)
    if (os.environ.get("DX_ARTICLE_REFERENCE_DIAGNOSTIC")!=opt or prior is not None
            or type(argv) is not list or len(argv)!=1 or type(argv[0]) is not str):
        return RUNTIME

    def next_stage(expected,following,label):
        nonlocal state,step
        need(step==expected)
        step=following
        state=label

    def prelim(*args,**kw):
        next_stage(0,1,OCR)
        return locked["prelim"](*args,**kw)

    def desktop(*args,**kw):
        next_stage(1,2,DESKTOP)
        return locked["desktop"](*args,**kw)

    def beta(role,spec,area,*,measuring,observe=None):
        next_stage(2,3,PRIVATE)
        need(role=="beta" and measuring is False and callable(observe))
        return locked["beta"](role,spec,area,measuring=measuring,observe=observe)

    def navigate(job,hwnd,urls,index):
        if index==0:
            next_stage(3,4,VISIBLE)
        else:
            need(step==5)
        return locked["navigate"](job,hwnd,urls,index)

    def fit(job,hwnd,role):
        need(step==4 and role=="beta")
        out=locked["fit"](job,hwnd,role)
        next_stage(4,5,PRIVATE)
        return out

    def trace(*args,**kw):
        need(kw.get("measuring") is False and callable(kw.get("observe")))
        next_stage(5,6,TRACE)
        return locked["trace"](*args,**kw)

    def never(*_args,**_kw):
        # There is no measurement implementation in the diagnostic route.
        raise Invalid()

    def stop(args):
        need(type(args) is list and len(args)==2*len(_FORWARD_KEYS)
             and tuple(args[::2])==_FORWARD_KEYS)
        digest=os.environ.get(_REFERENCE_KEY,"")
        need(runner.HEX64.fullmatch(digest) and args[-1]==digest)
        next_stage(6,7,TRACE)
        return _STOPPED

    try:
        with ExitStack() as stack:
            need(original.measure is runner and original.reference is reference and reference.runner is runner)
            locked={
                "prelim":attach(stack,reference.semantic,"verify_dependency_scope",prelim),
                "desktop":attach(stack,runner.v,"host_controls",desktop),
                "beta":attach(stack,runner,"drive_arm",beta),
                "navigate":attach(stack,runner,"navigate",navigate),
                "fit":attach(stack,runner,"fit",fit),
                "trace":attach(stack,runner,"timed",trace),
            }
            attach(stack,runner,"arm",never)
            attach(stack,runner,"conduct",never)
            # The exact original entry calls only this after trusted private
            # reference readback. Stop here, before any measurement code.
            attach(stack,runner,"main",stop)
            result=original.execute(argv)
            need(result is _STOPPED and step==7)
        return SUCCESS
    except Exception:
        # Never print exception text, original values, paths or raster data.
        return state if state in _OUTCOMES and state!=SUCCESS else RUNTIME
    finally:
        os.environ.pop(_REFERENCE_KEY,None)


def main():
    try:
        result=execute_reference_only(sys.argv[1:])
    except Exception:
        result=RUNTIME
    result=result if type(result) is str and result in _OUTCOMES else RUNTIME
    print(PREFIX+result)
    return int(result!=SUCCESS)

if __name__=="__main__": raise SystemExit(main())
