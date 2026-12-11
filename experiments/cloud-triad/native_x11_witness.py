"""In-memory Xlib witnesses for the explicit, isolated, unscored diagnostic."""
from contextlib import contextmanager
import ctypes as c
import time

from diagnostic_fixture import pixel_palette
import visual_preflight as vis

SWATCH = (320, 240)
_MAX_PIXELS = 4096 * 4096
_P, _I, _U, _L = c.c_void_p, c.c_int, c.c_uint, c.c_ulong


class WitnessError(ValueError):
    pass


class _XImage(c.Structure):
    # Public XImage prefix from X11/Xlib.h; Xlib owns/destroys the allocation.
    _fields_ = [(n,_I) for n in ("width","height","xoffset","format")] + [("data",_P)] + [
        (n,_I) for n in ("byte_order","bitmap_unit","bitmap_bit_order","bitmap_pad","depth",
                         "bytes_per_line","bits_per_pixel")] + [
        (n,_L) for n in ("red_mask","green_mask","blue_mask")]


class _Visual(c.Structure):
    _fields_ = [("ext_data",_P),("visualid",_L),("klass",_I)] + [
        (n,_L) for n in ("red_mask","green_mask","blue_mask")]


def _function(lib, name, result, *arguments):
    fn = getattr(lib,"X"+name)
    fn.restype,fn.argtypes = result,arguments
    return fn


def _channels(masks,bits):
    result=[]
    used=0
    for mask in masks:
        if mask <= 0 or mask >= (1 << bits) or used & mask:
            raise WitnessError("unsupported_visual_masks")
        shift=(mask & -mask).bit_length()-1
        maximum=mask >> shift
        if maximum & (maximum+1):
            raise WitnessError("noncontiguous_visual_mask")
        result.append((mask,shift,maximum))
        used |= mask
    return result


def normalize(raw,w,h,stride,bits,order,masks):
    if (not 1 <= w <= 4096 or not 1 <= h <= 4096 or w*h > _MAX_PIXELS
            or bits not in (24,32) or order not in (0,1)
            or not w * (bits//8) <= stride <= w * (bits//8) + 16
            or len(raw)!=stride*h):
        raise WitnessError("unsupported_ximage_layout")
    red,green,blue=_channels(masks,bits)
    step=bits//8
    # XImage.byte_order is LSBFirst=0 / MSBFirst=1; many 24-depth screens
    # pack 32 bits per pixel. Unused alpha/padding are never compared.
    if (red[2],green[2],blue[2])==(255,255,255) and all(ch[1]%8==0 for ch in (red,green,blue)):
        offsets=[z[1]//8 if order==0 else step-1-z[1]//8 for z in (red,green,blue)]
        rgb=bytearray(w*h*3)
        for y in range(h):
            lo,hi=y*w*3,(y+1)*w*3
            row=raw[y*stride:y*stride+w*step]
            for i,off in enumerate(offsets):
                rgb[lo+i:hi:3]=row[off::step]
        return bytes(rgb)
    byte_order="little" if order==0 else "big"
    out=bytearray()
    for y in range(h):
        for at in range(y*stride,y*stride+w*step,step):
            p=int.from_bytes(raw[at:at+step],byte_order)
            out.extend(((((p & mask) >> shift)*255+maximum//2)//maximum
                        for mask,shift,maximum in (red,green,blue)))
    return bytes(out)


def _ppm(rgb,w,h):
    return f"P6\n{w} {h}\n255\n".encode("ascii")+rgb


def _clip(bounds,root):
    x,y,w,h=bounds
    rw,rh=root
    a,b,d,e=max(x,0),max(y,0),min(x+w,rw),min(y+h,rh)
    if not (1 <= w <= rw and 1 <= h <= rh and d>a and e>b):
        raise WitnessError("client_outside_x11_root")
    return a,b,d-a,e-b


class Display:
    def __init__(self):
        lib=self.lib=c.CDLL("libX11.so.6")
        self.f={}
        args={
            "OpenDisplay":(_P,c.c_char_p),"CloseDisplay":(_I,_P),"DefaultScreen":(_I,_P),
            "RootWindow":(_L,_P,_I),"DisplayWidth":(_I,_P,_I),"DisplayHeight":(_I,_P,_I),
            "DefaultDepth":(_I,_P,_I),"DefaultVisual":(c.POINTER(_Visual),_P,_I),
            "CreateSimpleWindow":(_L,_P,_L,_I,_I,_U,_U,_U,_L,_L),
            "SelectInput":(_I,_P,_L,c.c_long),"MapRaised":(_I,_P,_L),
            "Pending":(_I,_P),"NextEvent":(_I,_P,_P),"Flush":(_I,_P),"Sync":(_I,_P,_I),
            "CreateGC":(_P,_P,_L,_L,_P),"SetForeground":(_I,_P,_P,_L),
            "FillRectangle":(_I,_P,_L,_P,_I,_I,_U,_U),"FreeGC":(_I,_P,_P),
            "DestroyWindow":(_I,_P,_L),"SetErrorHandler":(_P,_P),
            "GetImage":(c.POINTER(_XImage),_P,_L,_I,_I,_U,_U,_L,_I),
            "DestroyImage":(_I,c.POINTER(_XImage)),
        }
        for name,sig in args.items():
            self.f[name]=_function(lib,name,*sig)
        self.d=None
        self.error=False
        self.cb=c.CFUNCTYPE(_I,_P,_P)(self.on_error)

    def on_error(self,*_):
        self.error=True
        return 0

    def __enter__(self):
        self.d=self.f["OpenDisplay"](None)
        if not self.d:
            raise WitnessError("xlib_display_unavailable")
        self.prior=self.f["SetErrorHandler"](c.cast(self.cb,_P))
        self.screen=self.f["DefaultScreen"](self.d)
        self.root=self.f["RootWindow"](self.d,self.screen)
        self.root_size=(self.f["DisplayWidth"](self.d,self.screen),
                        self.f["DisplayHeight"](self.d,self.screen))
        self.depth=self.f["DefaultDepth"](self.d,self.screen)
        return self

    def __exit__(self,*_):
        try:
            self.f["CloseDisplay"](self.d)
        finally:
            self.f["SetErrorHandler"](self.prior)

    def capture(self,bounds,drawable=None):
        x,y,w,h=_clip(bounds,self.root_size)
        if drawable is not None:
            x,y=x-bounds[0],y-bounds[1]
        self.error=False
        p=self.f["GetImage"](self.d,self.root if drawable is None else drawable,
                             x,y,w,h,_L(-1).value,2)  # ZPixmap; all server planes
        if not p:
            raise WitnessError("xgetimage_unavailable")
        try:
            im=p.contents
            if (self.error or im.format!=2 or im.width!=w or im.height!=h
                    or im.xoffset!=0 or im.depth not in (24,30,32)
                    or im.bits_per_pixel not in (24,32) or not im.data
                    or not w*(im.bits_per_pixel//8)<=im.bytes_per_line<=w*(im.bits_per_pixel//8)+16):
                raise WitnessError("ximage_geometry_unavailable")
            masks=(im.red_mask,im.green_mask,im.blue_mask)
            # For a root ZPixmap converted by a server that omits masks, reject
            # rather than synthesize likely RGB. Record native visual format only.
            chan=_channels(masks,im.bits_per_pixel)
            raw=c.string_at(im.data,h*im.bytes_per_line)
            rgb=normalize(raw,w,h,im.bytes_per_line,im.bits_per_pixel,im.byte_order,masks)
            return _ppm(rgb,w,h),{"depth":im.depth,"bitsPerPixel":im.bits_per_pixel,
                "channelBits":[z[2].bit_length() for z in chan],"channelOffsets":[z[1] for z in chan]}
        finally:
            self.f["DestroyImage"](p)

    @contextmanager
    def swatch(self):
        d,x,w,h=self.d,self.f,*SWATCH
        visual=x["DefaultVisual"](d,self.screen).contents
        if visual.klass!=4:  # TrueColor
            raise WitnessError("native_swatch_visual_unavailable")
        chan=_channels((visual.red_mask,visual.green_mask,visual.blue_mask),32)
        def pixel(rgb):
            return sum((((v*maximum+127)//255) << shift) & mask
                       for v,(mask,shift,maximum) in zip(rgb,chan))
        self.error=False
        window=x["CreateSimpleWindow"](d,self.root,80,70,w,h,0,0,pixel(vis.BACKGROUND))
        if not window:
            raise WitnessError("native_window_unavailable")
        gc=None
        try:
            x["SelectInput"](d,window,1<<15)  # ExposureMask
            x["MapRaised"](d,window)
            x["Flush"](d)
            end=time.monotonic()+1.75
            exposed=False
            ev=(c.c_long*24)()  # Public XEvent pad, 24 longs on this x64 lane.
            while not exposed and time.monotonic()<end:
                while not exposed and x["Pending"](d):
                    x["NextEvent"](d,c.byref(ev))
                    exposed=c.cast(c.byref(ev),c.POINTER(_I))[0]==12  # Expose
                if not exposed:
                    time.sleep(.01)
            if self.error or not exposed:
                raise WitnessError("native_expose_unavailable")
            gc=x["CreateGC"](d,window,0,None)
            if not gc:
                raise WitnessError("native_swatch_gc_unavailable")
            a,r,b=vis.CORNERS_INSET,w-vis.EDGE-vis.CORNERS_INSET,h-vis.EDGE-vis.CORNERS_INSET
            corners=((a,a),(r,a),(a,b),(r,b))
            tiles=[(x0,y0,vis.EDGE,vis.EDGE,rgb) for (x0,y0),rgb in zip(corners,vis.CORNERS)]
            for x0,y0,ww,hh,rgb in ((0,0,w,h,vis.BACKGROUND),*tiles,*vis.SHAPES):
                x["SetForeground"](d,gc,pixel(rgb))
                x["FillRectangle"](d,window,gc,x0,y0,ww,hh)
            x["Sync"](d,0)
            if self.error:
                raise WitnessError("native_swatch_draw_failed")
            yield window
        finally:
            if gc:
                x["FreeGC"](d,gc)
            x["DestroyWindow"](d,window)
            x["Sync"](d,0)


def capture_root_import(invoke):
    return invoke(["import","-window","root","-depth","8","ppm:-"],as_bytes=True,deadline=8)


def compare_owned(display,bounds,client_depth,drawable,root_raw,check):
    if vis.parse_ppm(root_raw)[:2] != display.root_size:
        raise WitnessError("reader_geometry_mismatch")
    _,_,w,h=_clip(bounds,display.root_size)
    check()
    native_raw,root_format=display.capture(bounds)
    check()
    result={"importRoot":pixel_palette(root_raw,bounds),
            "xlibRoot":pixel_palette(native_raw,(0,0,w,h)),"rootVisual":root_format,
            "clientDepth":client_depth,"xlibClient":None,"clientVisual":None,
            "clientReadStage":"not_needed_same_depth"}
    if client_depth!=root_format["depth"] and drawable is not None:
        # A different-depth inferior makes root XGetImage pixels undefined.
        # One diagnostic-only direct owned-client read, same on-screen rectangle.
        check()
        try:
            rgba,format_client=display.capture(bounds,drawable)
            check()
            result["clientVisual"]=format_client
            result["xlibClient"]=pixel_palette(rgba,(0,0,w,h))
            result["clientReadStage"]="collected"
        except WitnessError:
            result["clientReadStage"]="unavailable"
    return result


def swatch_reference(display,geometry,invoke):
    with display.swatch() as window:
        def check():
            if geometry(str(window))!=(bounds,depth):
                raise WitnessError("native_swatch_moved")
        bounds,depth=geometry(str(window))
        if _clip(bounds,display.root_size)!=bounds or bounds[2:]!=SWATCH or depth!=display.depth:
            raise WitnessError("native_swatch_geometry_unavailable")
        raw=capture_root_import(invoke)
        receipt=compare_owned(display,bounds,depth,None,raw,check)
        expected=pixel_palette(_ppm(vis.scene_rgb(*SWATCH),*SWATCH),(0,0,*SWATCH))
        receipt["importMatchesKnown"]=receipt["importRoot"]==expected
        receipt["xlibMatchesKnown"]=receipt["xlibRoot"]==expected
        return receipt
