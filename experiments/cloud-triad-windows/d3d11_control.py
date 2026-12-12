"""Bounded local Direct3D 11 calibration primitive. No app or device changes.

Uses official Microsoft WinSDK d3d11.h vtable order. Clear distinct colours
into a hardware render target, copy to a CPU-read staging texture and
validate actual bytes. A WARP-only control may exercise the same operation,
but is never admitted as hardware evidence. Call in a bounded child process.
"""
from __future__ import annotations

import ctypes as C
import os
from time import perf_counter_ns

import native_gpu_dxcore as d
from gpu_dxcore_admission import need

H,U,I=C.c_void_p,C.c_uint32,C.c_int32
DXGI_DEVICE="54ec77fa-1377-44e6-8c32-88fd5f44c84c"
DXGI_ADAPTER1="29038f61-3839-4626-91fd-086879011a05"
SYSTEM32=0x800


class Texture(C.Structure):
    _fields_=[("width",U),("height",U),("mipLevels",U),("arraySize",U),
              ("format",U),("sampleCount",U),("sampleQuality",U),("usage",U),
              ("bindFlags",U),("cpuAccessFlags",U),("miscFlags",U)]


class Mapped(C.Structure):
    _fields_=[("buffer",H),("rowPitch",U),("depthPitch",U)]


def checked(status):
    need(status==0,"direct3d_reference_control_failed")


def qi(obj,guid):
    p=H()
    g=d.guid(guid)
    checked(d.dxgi.com_method(obj,0,I,C.POINTER(d.GUID),C.POINTER(H))(obj,C.byref(g),C.byref(p)))
    need(bool(p),"direct3d_reference_control_failed")
    return p


def desc1(adapter):
    out=d.dxgi.AdapterDesc1()
    checked(d.dxgi.com_method(adapter,10,I,C.POINTER(d.dxgi.AdapterDesc1))(adapter,C.byref(out)))
    return out


def device_adapter(device):
    dev=qi(device,DXGI_DEVICE)
    out=H()
    a1=None
    try:
        checked(d.dxgi.com_method(dev,7,I,C.POINTER(H))(dev,C.byref(out)))
        a1=qi(out,DXGI_ADAPTER1)
        desc=desc1(a1)
        return d.luid(desc.luid),desc.flags
    finally:
        d.release(a1)
        d.release(out)
        d.release(dev)


def open_adapter(wanted):
    factory=H()
    dll=C.WinDLL("dxgi.dll",winmode=SYSTEM32)
    create=dll.CreateDXGIFactory1
    create.argtypes=[C.POINTER(d.GUID),C.POINTER(H)]
    create.restype=I
    iid=d.guid(d.dxgi.IID_DXGI_FACTORY1)
    try:
        checked(create(C.byref(iid),C.byref(factory)))
        need(bool(factory),"direct3d_reference_control_failed")
        enum=d.dxgi.com_method(factory,12,I,U,C.POINTER(H))
        for idx in range(32):
            adapter=H()
            code=enum(factory,idx,C.byref(adapter))
            if code & 0xFFFFFFFF==d.dxgi.DXGI_ERROR_NOT_FOUND:
                break
            keep=False
            try:
                checked(code)
                need(bool(adapter),"direct3d_reference_control_failed")
                desc=desc1(adapter)
                if d.luid(desc.luid)==wanted:
                    need(desc.flags==0 and desc.vendor in d.dxgi.KNOWN_DESKTOP_GPU_VENDORS,
                         "direct3d_hardware_adapter_unverified")
                    keep=True
                    return adapter
            finally:
                if not keep:
                    d.release(adapter)
    finally:
        d.release(factory)
    raise ValueError("direct3d_hardware_adapter_unverified")


class Control:
    SIDE=1024
    def __init__(self,wanted,warp=False):
        need(os.name=="nt" and C.sizeof(H)==8 and C.sizeof(Texture)==44 and C.sizeof(Mapped)==16,
             "direct3d_reference_control_abi")
        self.device=H()
        self.ctx=H()
        self.target=H()
        self.stage=H()
        self.view=H()
        self.dll=C.WinDLL("d3d11.dll",winmode=SYSTEM32)
        a=H()
        try:
            a=H() if warp else open_adapter(wanted)
            create=self.dll.D3D11CreateDevice
            create.argtypes=[H,U,H,U,C.POINTER(U),U,U,C.POINTER(H),C.POINTER(U),C.POINTER(H)]
            create.restype=I
            api=U()
            checked(create(a,5 if warp else 0,None,0,None,0,7,C.byref(self.device),C.byref(api),C.byref(self.ctx)))
            need(bool(self.device) and bool(self.ctx),"direct3d_reference_control_failed")
            self.luid,flags=device_adapter(self.device)
            if warp:
                need(bool(flags & d.dxgi.DXGI_ADAPTER_FLAG_SOFTWARE) and self.luid!=wanted,
                     "direct3d_warp_not_negative_control")
            else:
                need(flags==0 and self.luid==wanted,"direct3d_wrong_hardware_adapter")
            tex=d.dxgi.com_method(self.device,5,I,C.POINTER(Texture),H,C.POINTER(H))
            n=self.SIDE
            render=Texture(n,n,1,1,28,1,0,0,0x20,0,0)  # R8G8B8A8_UNORM, DEFAULT, RENDER_TARGET
            staging=Texture(n,n,1,1,28,1,0,3,0,0x20000,0)  # STAGING, CPU_ACCESS_READ
            checked(tex(self.device,C.byref(render),None,C.byref(self.target)))
            checked(tex(self.device,C.byref(staging),None,C.byref(self.stage)))
            view=d.dxgi.com_method(self.device,9,I,H,H,C.POINTER(H))
            checked(view(self.device,self.target,None,C.byref(self.view)))
            need(bool(self.target) and bool(self.stage) and bool(self.view),"direct3d_reference_control_failed")
            self.draw=d.dxgi.com_method(self.ctx,50,None,H,C.POINTER(C.c_float))
            self.copy=d.dxgi.com_method(self.ctx,47,None,H,H)
            self.map=d.dxgi.com_method(self.ctx,14,I,H,U,U,U,C.POINTER(Mapped))
            self.unmap=d.dxgi.com_method(self.ctx,15,None,H,U)
            self.serial=0
        except BaseException:
            self.close()
            raise
        finally:
            d.release(a)

    def render(self):
        self.serial+=1
        colors=((1.,0.,0.,1.),(0.,1.,0.,1.))
        rgba=colors[self.serial % len(colors)]
        expected=bytes(int(v*255) for v in rgba)
        self.draw(self.ctx,self.view,(C.c_float*4)(*rgba))
        self.copy(self.ctx,self.stage,self.target)
        mapped=Mapped()
        checked(self.map(self.ctx,self.stage,0,1,0,C.byref(mapped)))
        try:
            need(mapped.buffer and self.SIDE*4<=mapped.rowPitch<=2**18,
                 "direct3d_reference_readback_unverified")
            for off in (0,(self.SIDE//2)*mapped.rowPitch+(self.SIDE//2)*4,
                        (self.SIDE-1)*mapped.rowPitch+(self.SIDE-1)*4):
                need(C.string_at(mapped.buffer+off,4)==expected,"direct3d_reference_readback_unverified")
        finally:
            self.unmap(self.ctx,self.stage,0)
        return perf_counter_ns()

    def close(self):
        for attr in ("view","stage","target","ctx","device"):
            p=getattr(self,attr,None)
            if p:
                d.release(p)
                setattr(self,attr,H())
