"""Read-only DXGI adapter discovery; never a calibration or a GPU measurement."""

import ctypes as c
import json
import os
import uuid

from windows_power_preflight import Guid

IID_DXGI_FACTORY1 = uuid.UUID("770aae78-f26f-4dba-a829-253c83d1b387")
DXGI_ERROR_NOT_FOUND = 0x887A0002
DXGI_ADAPTER_FLAG_REMOTE = 1
DXGI_ADAPTER_FLAG_SOFTWARE = 2
KNOWN_DESKTOP_GPU_VENDORS = frozenset((0x1002, 0x10DE, 0x8086))


class Luid(c.Structure):
    _fields_ = [("low", c.c_uint32), ("high", c.c_int32)]


class AdapterDesc1(c.Structure):
    _fields_ = [
        ("description", c.c_uint16 * 128),
        ("vendor", c.c_uint32), ("device", c.c_uint32), ("subsystem", c.c_uint32),
        ("revision", c.c_uint32), ("video_memory", c.c_size_t), ("system_memory", c.c_size_t),
        ("shared_memory", c.c_size_t), ("luid", Luid), ("flags", c.c_uint32),
    ]


def hresult(value):
    return value & 0xFFFFFFFF


def com_method(obj, index, result, *arguments):
    table = c.cast(obj, c.POINTER(c.POINTER(c.c_void_p)))[0]
    return c.WINFUNCTYPE(result, c.c_void_p, *arguments)(table[index])


def classify(rows):
    desktop_candidate = False
    other_nonsoftware = False
    for vendor, flags in rows:
        if flags & (DXGI_ADAPTER_FLAG_REMOTE | DXGI_ADAPTER_FLAG_SOFTWARE):
            continue
        if flags != 0:  # On unknown flags, do not bless an adapter.
            other_nonsoftware = True
        elif vendor in KNOWN_DESKTOP_GPU_VENDORS:
            desktop_candidate = True
        else:
            other_nonsoftware = True
    if desktop_candidate:
        return "DESKTOP_VENDOR_CANDIDATE_UNQUALIFIED"
    if other_nonsoftware:
        return "OTHER_ADAPTER_UNQUALIFIED"
    return "NO_LOCAL_NONSOFTWARE_DXGI_ADAPTER"


def query_dxgi():
    factory = c.c_void_p()
    guid = Guid.from_buffer_copy(IID_DXGI_FACTORY1.bytes_le)
    dxgi = c.WinDLL("dxgi")
    create = dxgi.CreateDXGIFactory1
    create.argtypes = [c.POINTER(Guid), c.POINTER(c.c_void_p)]
    create.restype = c.c_int32
    if hresult(create(c.byref(guid), c.byref(factory))) != 0 or not factory:
        raise OSError("factory")
    release = c.c_uint32
    ptr = c.c_void_p
    rows = []
    try:
        enum = com_method(factory, 12, c.c_int32, c.c_uint32, c.POINTER(ptr))
        for index in range(32):
            adapter = ptr()
            result = hresult(enum(factory, index, c.byref(adapter)))
            if result == DXGI_ERROR_NOT_FOUND:
                return classify(rows)
            if result != 0 or not adapter:
                raise OSError("enumeration")
            try:
                desc = AdapterDesc1()
                get_desc = com_method(adapter, 10, c.c_int32, c.POINTER(AdapterDesc1))
                if hresult(get_desc(adapter, c.byref(desc))) != 0:
                    raise OSError("description")
                rows.append((desc.vendor, desc.flags))
            finally:
                com_method(adapter, 2, release)(adapter)
        raise OSError("inventory bound")
    finally:
        com_method(factory, 2, release)(factory)


def gpu_preflight():
    if os.name != "nt":
        return "DISCOVERY_UNAVAILABLE"
    try:
        return query_dxgi()
    except (AttributeError, OSError, ValueError):
        return "DISCOVERY_ERROR"


def main():
    print("DEX_WINDOWS_DXGI_WITNESS " + json.dumps({
        "status": gpu_preflight(), "scored": False, "gpu": None,
    }, separators=(",", ":"), allow_nan=False))


if __name__ == "__main__":
    main()
