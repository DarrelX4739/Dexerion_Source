import ctypes as c
import json
from contextlib import redirect_stdout
from io import StringIO
import unittest
from unittest.mock import patch

import windows_power_preflight as m


class FakeAPI:
    def __init__(self, *, handle=42, found=False, teardown=True):
        self.handle = handle
        self.found = found
        self.teardown = teardown
        self.closed = []
        self.opened = None
        self.enumerated = None

    def SetupDiGetClassDevsW(self, guid, Enumerator, hwnd, flags):
        self.opened = (bytes(guid._obj), Enumerator, hwnd, flags)
        return self.handle

    def SetupDiEnumDeviceInterfaces(self, handle, dev, guid, index, data):
        self.enumerated = (handle, dev, bytes(guid._obj), index, data._obj.cbSize)
        return self.found

    def SetupDiDestroyDeviceInfoList(self, handle):
        self.closed.append(handle)
        return self.teardown


class TestEmiDiscovery(unittest.TestCase):
    def test_present_is_unqualified_and_exact_hardware_interface(self):
        api = FakeAPI(found=True)
        self.assertEqual(m.inspect_emi(api, lambda: self.fail("must not read stale error")), m.DEVICE_PRESENT)
        self.assertEqual(api.opened, (bytes.fromhex("4483bd45d67ecf49a440c276c933b053"), None, None, 0x12))
        self.assertEqual(api.enumerated, (42, None, api.opened[0], 0, c.sizeof(m.DeviceInterfaceData)))
        self.assertEqual(api.closed, [42])

    def test_true_no_devices_is_not_read_failure(self):
        api = FakeAPI()
        self.assertEqual(m.inspect_emi(api, lambda: 259), m.DEVICE_ABSENT)
        self.assertEqual(api.closed, [42])

    def test_access_denied_is_not_absence(self):
        api = FakeAPI()
        self.assertEqual(m.inspect_emi(api, lambda: 5), m.DISCOVERY_ERROR)
        self.assertEqual(api.closed, [42])

    def test_invalid_handle_is_not_absence(self):
        api = FakeAPI(handle=c.c_void_p(-1).value)
        self.assertEqual(m.inspect_emi(api, lambda: 259), m.DISCOVERY_ERROR)
        self.assertIsNone(api.enumerated)
        self.assertEqual(api.closed, [])

    def test_handle_teardown_failure_is_inconclusive(self):
        self.assertEqual(m.inspect_emi(FakeAPI(teardown=False), lambda: 259), m.DISCOVERY_ERROR)

    def test_api_exception_closes_handle(self):
        api = FakeAPI()
        with patch.object(api, "SetupDiEnumDeviceInterfaces", side_effect=OSError), self.assertRaises(OSError):
            m.inspect_emi(api, lambda: 259)
        self.assertEqual(api.closed, [42])

    def test_nothing_is_scored_even_with_device(self):
        for status in (m.DEVICE_PRESENT, m.DEVICE_ABSENT, m.DISCOVERY_UNAVAILABLE, m.DISCOVERY_ERROR):
            with self.subTest(status=status), patch.object(m, "power_preflight", return_value=status), redirect_stdout(StringIO()) as out:
                m.main()
                tag, payload = out.getvalue().strip().split(" ", 1)
                self.assertEqual(tag, "DEX_WINDOWS_EMI_WITNESS")
                self.assertEqual(json.loads(payload), {"status": status, "scored": False, "energyJ": None, "powerW": None})


if __name__ == "__main__":
    unittest.main()
