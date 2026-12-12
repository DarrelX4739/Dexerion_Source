"""Read-only Windows physical-meter discovery. Every result is unscored."""

import ctypes as c
import json
import os
import uuid
from ctypes import wintypes as w

EMI = uuid.UUID("45bd8344-7ed6-49cf-a440-c276c933b053")
DISCOVERY_UNAVAILABLE = "DISCOVERY_UNAVAILABLE"
DEVICE_PRESENT = "INTERFACE_PRESENT_UNQUALIFIED"
DEVICE_ABSENT = "NO_PRESENT_EMI_INTERFACE"
DISCOVERY_ERROR = "DISCOVERY_ERROR"
ERROR_NO_MORE_ITEMS = 259
DIGCF_PRESENT = 0x02
DIGCF_DEVICEINTERFACE = 0x10


class Guid(c.Structure):
    _fields_ = [
        ("d1", c.c_uint32), ("d2", c.c_uint16), ("d3", c.c_uint16),
        ("d4", c.c_uint8 * 8),
    ]


class DeviceInterfaceData(c.Structure):
    _fields_ = [
        ("cbSize", c.c_uint32), ("interfaceClassGuid", Guid),
        ("flags", c.c_uint32), ("reserved", c.c_void_p),
    ]


def inspect_emi(api, last_error):
    guid = Guid.from_buffer_copy(EMI.bytes_le)
    invalid = c.c_void_p(-1).value
    handle = api.SetupDiGetClassDevsW(c.byref(guid), None, None, DIGCF_PRESENT | DIGCF_DEVICEINTERFACE)
    if handle in (None, 0, invalid):
        return DISCOVERY_ERROR
    data = DeviceInterfaceData()
    data.cbSize = c.sizeof(data)
    try:
        found = api.SetupDiEnumDeviceInterfaces(handle, None, c.byref(guid), 0, c.byref(data))
        err = last_error() if not found else 0
        result = DEVICE_PRESENT if found else DEVICE_ABSENT if err == ERROR_NO_MORE_ITEMS else DISCOVERY_ERROR
    finally:
        destroyed = api.SetupDiDestroyDeviceInfoList(handle)
    return result if destroyed else DISCOVERY_ERROR


def power_preflight():
    if os.name != "nt":
        return DISCOVERY_UNAVAILABLE
    try:
        api = c.WinDLL("setupapi", use_last_error=True)
        api.SetupDiGetClassDevsW.argtypes = [c.POINTER(Guid), w.LPCWSTR, w.HWND, w.DWORD]
        api.SetupDiGetClassDevsW.restype = w.HANDLE
        api.SetupDiEnumDeviceInterfaces.argtypes = [
            w.HANDLE, c.c_void_p, c.POINTER(Guid), w.DWORD, c.POINTER(DeviceInterfaceData)
        ]
        api.SetupDiEnumDeviceInterfaces.restype = w.BOOL
        api.SetupDiDestroyDeviceInfoList.argtypes = [w.HANDLE]
        api.SetupDiDestroyDeviceInfoList.restype = w.BOOL
        return inspect_emi(api, c.get_last_error)
    except (AttributeError, OSError, ValueError):
        return DISCOVERY_ERROR


def main():
    print("DEX_WINDOWS_EMI_WITNESS " + json.dumps({
        "status": power_preflight(), "scored": False, "energyJ": None, "powerW": None,
    }, separators=(",", ":"), allow_nan=False))


if __name__ == "__main__":
    main()
