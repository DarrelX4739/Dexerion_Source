"""Read-only Windows EMI counter adapter.

No estimated process power, device modification, services, privileges or
profile access. A real EMI reading is device-channel scoped, not wall AC.
"""
from contextlib import contextmanager
import ctypes as c
from fractions import Fraction
import os
import struct
import time
from typing import NamedTuple
import uuid

EMI_GUID=uuid.UUID("45bd8344-7ed6-49cf-a440-c276c933b053")
IO_VERSION,IO_METADATA_SIZE,IO_METADATA,IO_MEASUREMENT=(
    (0x22<<16)|(1<<14)|(f<<2) for f in range(4))
MAX_METADATA=65536
MAX_DEVICES=16
MAX_CHANNELS=64
MIN_SAMPLE_NS=1_000_000_000
MAX_SAMPLE_NS=120_000_000_000
MAX_IO_NS=150_000_000
MAX_DURATION_SKEW_NS=750_000_000


class Hold(ValueError): pass


class Guid(c.Structure):
    _fields_=[("d1",c.c_uint32),("d2",c.c_uint16),("d3",c.c_uint16),("d4",c.c_uint8*8)]


class Interface(c.Structure):
    _fields_=[("size",c.c_uint32),("guid",Guid),("flags",c.c_uint32),("reserved",c.c_void_p)]


class Reading(NamedTuple):
    sequence_ns_left:int
    sequence_ns_right:int
    counter_picowatt_hours:int
    meter_100ns_ticks:int


def need(ok,why):
    if not ok: raise Hold(why)


def _valid_name(raw):
    need(len(raw)>=2 and len(raw)%2==0 and raw.endswith(b"\0\0"),"meter_metadata_invalid")
    try:
        value=raw[:-2].decode("utf-16-le")
    except UnicodeError:
        raise Hold("meter_metadata_invalid") from None
    need(bool(value) and "\0" not in value,"meter_metadata_invalid")


def metadata_count(version,p):
    need(type(version) is int and version in (1,2) and type(p) is bytes and len(p)<=MAX_METADATA,
         "meter_interface_unsupported")
    if version==1:
        need(len(p)>=74,"meter_metadata_invalid")
        unit=struct.unpack_from("<I",p,0)[0]
        size=struct.unpack_from("<H",p,70)[0]
        need(unit==0 and 2<=size<=len(p)-72 and len(p)-72-size<4,"meter_metadata_invalid")
        _valid_name(p[72:72+size])
        return 1
    need(len(p)>=76,"meter_metadata_invalid")
    n=struct.unpack_from("<H",p,66)[0]
    need(1<=n<=MAX_CHANNELS,"meter_metadata_invalid")
    i=68
    for _ in range(n):
        need(i+8<=len(p),"meter_metadata_invalid")
        unit,size=struct.unpack_from("<IH",p,i)
        need(unit==0 and 2<=size<=len(p)-i-6,"meter_metadata_invalid")
        _valid_name(p[i+6:i+6+size])
        i+=6+size
    need(0<=len(p)-i<4,"meter_metadata_invalid")
    return n


def _max_epoch(x):
    return type(x) is int and 0<=x<2**63


def estimate_meter_interval(points):
    need(type(points) is tuple and 3<=len(points)<=64,"need_three_fresh_meter_samples")
    for a in points:
        need(type(a) is Reading and all(type(n) is int and 0<=n<2**64 for n in a)
             and _max_epoch(a.sequence_ns_right) and a.meter_100ns_ticks>0 and
             0<=a.sequence_ns_right-a.sequence_ns_left<=MAX_IO_NS,"meter_sample_unverified")
    for a,b in zip(points,points[1:]):
        need(a.sequence_ns_right<b.sequence_ns_left and
             a.meter_100ns_ticks<b.meter_100ns_ticks and
             a.counter_picowatt_hours<=b.counter_picowatt_hours,"meter_stale_or_reset")
    a,z=points[0],points[-1]
    elapsed=z.meter_100ns_ticks-a.meter_100ns_ticks
    energy=z.counter_picowatt_hours-a.counter_picowatt_hours
    actual_ns=elapsed*100
    bounded_ns=(z.sequence_ns_left-a.sequence_ns_right,z.sequence_ns_right-a.sequence_ns_left)
    need(MIN_SAMPLE_NS<=actual_ns<=MAX_SAMPLE_NS and
         bounded_ns[0]-MAX_DURATION_SKEW_NS<=actual_ns<=bounded_ns[1]+MAX_DURATION_SKEW_NS,
         "meter_window_not_verified")
    need(energy>0,"no_positive_meter_resolution")
    joule=Fraction(energy*36,10_000_000_000)
    watts=joule*Fraction(10_000_000,elapsed)
    need(0<watts<=5_000,"meter_usage_out_of_bounds")
    j,w=round(float(joule),6),round(float(watts),6)
    need(j>0 and w>0,"no_positive_meter_resolution")
    return {"state":"observed_device_channel_only",
            "energyJ":j,"meanPowerW":w,
            "meterIntervalSeconds":round(elapsed/10_000_000,6),
            "cpuAligned":False,
            "scope":"one windows EMI device channel, not per-process or wall power"}


def _api():
    need(os.name=="nt","requires_windows")
    s=c.WinDLL("setupapi",use_last_error=True)
    k=c.WinDLL("kernel32",use_last_error=True)
    p=c.c_void_p; d=c.c_uint32; b=c.c_int32; string=c.c_wchar_p
    for owner, name, result, args in (
        (s,"SetupDiGetClassDevsW",p,[c.POINTER(Guid),string,p,d]),
        (s,"SetupDiEnumDeviceInterfaces",b,[p,p,c.POINTER(Guid),d,c.POINTER(Interface)]),
        (s,"SetupDiGetDeviceInterfaceDetailW",b,[p,c.POINTER(Interface),p,d,c.POINTER(d),p]),
        (s,"SetupDiDestroyDeviceInfoList",b,[p]),
        (k,"CreateFileW",p,[string,d,d,p,d,d,p]),
        (k,"DeviceIoControl",b,[p,d,p,d,p,d,c.POINTER(d),p]),
        (k,"CloseHandle",b,[p]),
    ):
        fn=getattr(owner,name); fn.restype=result; fn.argtypes=args
    return s,k


def _paths(api):
    g=Guid.from_buffer_copy(EMI_GUID.bytes_le)
    invalid=c.c_void_p(-1).value
    handle=api.SetupDiGetClassDevsW(c.byref(g),None,None,0x02|0x10)
    need(handle not in (None,0,invalid),"meter_enumeration_refused")
    try:
        found=[]
        for index in range(MAX_DEVICES+1):
            row=Interface(); row.size=c.sizeof(row)
            if not api.SetupDiEnumDeviceInterfaces(handle,None,c.byref(g),index,c.byref(row)):
                need(c.get_last_error()==259,"meter_enumeration_refused")
                return tuple(found)
            need(index<MAX_DEVICES,"too_many_meter_interfaces")
            size=c.c_uint32()
            rc=api.SetupDiGetDeviceInterfaceDetailW(handle,c.byref(row),None,0,c.byref(size),None)
            need(not rc and c.get_last_error()==122 and 8<=size.value<=8192,"meter_interface_detail_refused")
            detail=c.create_string_buffer(size.value)
            struct.pack_into("<I",detail,0,8 if c.sizeof(c.c_void_p)==8 else 6)
            need(api.SetupDiGetDeviceInterfaceDetailW(handle,c.byref(row),detail,size,None,None),
                 "meter_interface_detail_refused")
            raw=bytes(detail)[4:]
            pieces=[raw[i:i+2] for i in range(0,len(raw)-1,2)]
            need(b"\0\0" in pieces,"meter_interface_detail_refused")
            path=b"".join(pieces[:pieces.index(b"\0\0")]).decode("utf-16-le")
            need(path.startswith("\\\\?\\") and path not in found,"meter_interface_detail_refused")
            found.append(path)
    finally:
        api.SetupDiDestroyDeviceInfoList(handle)


class Device:
    def __init__(self,k,h):
        self._k=k; self._h=h
        self.version=struct.unpack("<H",self._query(IO_VERSION,2))[0]
        need(self.version in (1,2),"meter_interface_unsupported")
        size=struct.unpack("<I",self._query(IO_METADATA_SIZE,4))[0]
        need(72<=size<=MAX_METADATA,"meter_metadata_invalid")
        self._metadata=self._query(IO_METADATA,size)
        self.channels=metadata_count(self.version,self._metadata)

    def _query(self,op,n):
        b=c.create_string_buffer(n); got=c.c_uint32()
        need(self._k.DeviceIoControl(self._h,op,None,0,b,n,c.byref(got),None) and got.value==n,
             "meter_provider_read_refused")
        return bytes(b)

    def read(self,channel):
        need(type(channel) is int and 0<=channel<self.channels,"meter_channel_unverified")
        left=time.perf_counter_ns()
        result=self._query(IO_MEASUREMENT,16*self.channels)
        right=time.perf_counter_ns()
        total,timestamp=struct.unpack_from("<QQ",result,16*channel)
        return Reading(left,right,total,timestamp)


@contextmanager
def open_meter(device=0):
    s,k=_api()
    paths=_paths(s)
    need(paths,"no_present_emi_device")
    need(type(device) is int and 0<=device<len(paths),"meter_device_unverified")
    h=k.CreateFileW(paths[device],0x80000000,3,None,3,0,None)
    need(h not in (None,0,c.c_void_p(-1).value),"meter_provider_open_refused")
    try:
        yield Device(k,h)
    finally:
        k.CloseHandle(h)


def survey():
    try:
        s,_=_api()
        paths=_paths(s)
        if not paths:
            return {"state":"not_measured","reason":"no_present_emi_device","deviceCount":0,"meanPowerW":None}
        return {"state":"present_unqualified","deviceCount":len(paths),
                "reason":"device_channel_and_scope_require_validation","meanPowerW":None}
    except (Hold,OSError,ValueError,AttributeError) as ex:
        reason=ex.args[0] if type(ex) is Hold else "meter_discovery_unavailable"
        return {"state":"not_measured","reason":reason,"deviceCount":None,"meanPowerW":None}
