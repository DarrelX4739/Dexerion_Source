import unittest

from active_visual_native import NativeOracle
from test_active_tab_optics import render


class FakeNative:
    @staticmethod
    def need(cond, code):
        if not cond:
            raise ValueError(code)


class Job:
    def __init__(self, frame):
        self.frame=frame
        self.calls=0

    def capture(self, hwnd):
        self.calls+=1
        return self.frame


class Tests(unittest.TestCase):
    def setUp(self):
        values = iter(range(10,100))
        self.surface=(10,20,960,690,96)
        self.job=Job(render(9))
        self.o=NativeOracle(FakeNative(),self.job,object(),
                            surface=lambda *args:self.surface,clock=lambda:next(values))

    def test_brackets_native_capture_and_identifies_actual_payload(self):
        self.o.pin()
        self.job.frame=render(0)
        self.assertEqual(self.o.capture(0),(12,14,True))
        self.assertEqual(self.o.capture(1),(15,17,False))
        self.assertEqual(self.job.calls,3)

    def test_rejects_changed_physical_position_before_capture(self):
        self.o.pin()
        self.surface=(11,20,960,690,96)
        with self.assertRaisesRegex(ValueError,"active_native_geometry_changed"):
            self.o.capture(0)
        self.assertEqual(self.job.calls,1)

    def test_missing_pin_and_mismatched_native_client_dimensions(self):
        with self.assertRaisesRegex(ValueError,"active_oracle_unpinned"):
            self.o.capture(0)
        self.surface=(10,20,961,690,96)
        with self.assertRaisesRegex(ValueError,"active_native_surface_unverified"):
            self.o.pin()

    def test_refuses_repin_and_malformed_pixels_not_visible(self):
        self.o.pin()
        with self.assertRaisesRegex(ValueError,"active_oracle_reused"):
            self.o.pin()
        self.job.frame=b"absent"
        self.assertEqual(self.o.capture(0),(12,14,False))
