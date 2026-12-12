import ctypes as c
from contextlib import redirect_stdout
from io import StringIO
import json
import unittest
from unittest.mock import patch

import windows_gpu_preflight as m


class DxgiDiscoveryChecks(unittest.TestCase):
    def test_windows_sdk_layout(self):
        if c.sizeof(c.c_void_p) == 8:
            self.assertEqual(m.AdapterDesc1.luid.offset, 296)
            self.assertEqual(m.AdapterDesc1.flags.offset, 304)
            self.assertEqual(c.sizeof(m.AdapterDesc1), 312)
        self.assertEqual(m.hresult(-2005270526), 0x887A0002)

    def test_empty_or_only_remote_and_software(self):
        for rows in ([], [(0x1414, 2)], [(0x10DE, 1), (0x1002, 3)]):
            self.assertEqual(m.classify(rows), "NO_LOCAL_NONSOFTWARE_DXGI_ADAPTER")

    def test_hypervisor_or_unknown_flags_is_not_known_hardware(self):
        self.assertEqual(m.classify([(0x1414, 0), (0x10DE, 4)]), "OTHER_ADAPTER_UNQUALIFIED")

    def test_known_vendor_is_still_unqualified(self):
        self.assertEqual(m.classify([(0x1414, 2), (0x8086, 0)]), "DESKTOP_VENDOR_CANDIDATE_UNQUALIFIED")

    def test_no_inventory_in_receipt_no_gpu_number(self):
        for status in ("DESKTOP_VENDOR_CANDIDATE_UNQUALIFIED", "DISCOVERY_ERROR"):
            with patch.object(m, "gpu_preflight", return_value=status), redirect_stdout(StringIO()) as out:
                m.main()
                tag, payload = out.getvalue().strip().split(" ", 1)
                self.assertEqual(tag, "DEX_WINDOWS_DXGI_WITNESS")
                self.assertEqual(json.loads(payload), {"status": status, "scored": False, "gpu": None})


if __name__ == "__main__":
    unittest.main()
