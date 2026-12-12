"""Native foreground optical adapter; no scheduled typing or measurements."""
from ctypes import byref
from time import perf_counter_ns
from typing import NamedTuple

import active_tab_optics as optics


class Seen(NamedTuple):
    left_ns: int
    right_ns: int
    exact_payload: bool


def native_surface(native, job, hwnd):
    job.assert_foreground(hwnd)
    with native.desktop(job.api):
        point = native.POINT()
        rect = native.RECT()
        native.need(job.api.ClientToScreen(hwnd, byref(point)) and
                    job.api.GetClientRect(hwnd, byref(rect)) and
                    job.api.GetDpiForWindow(hwnd) == 96 and
                    rect.left == 0 and rect.top == 0 and
                    optics.WIDTH <= rect.right <= 1024 and
                    optics.HEIGHT <= rect.bottom <= 720,
                    "active_native_surface_unverified")
    job.assert_foreground(hwnd)
    return point.x, point.y, rect.right, rect.bottom, 96


class NativeOracle:
    """Only the exact synthetic HWND and its previously pinned surface qualify."""
    def __init__(self, native, job, hwnd, *, surface=native_surface, clock=perf_counter_ns):
        self._native, self._job, self._hwnd = native,job,hwnd
        self._surface, self._clock = surface,clock
        self._physical = self._geometry = None

    def _read(self):
        surface = self._surface(self._native,self._job,self._hwnd)
        self._native.need(self._physical is None or surface == self._physical,
                          "active_native_geometry_changed")
        start = self._clock()
        raw = self._job.capture(self._hwnd)
        end = self._clock()
        self._native.need(surface == self._surface(self._native,self._job,self._hwnd)
                          and 0 <= start <= end,"active_native_geometry_changed")
        return surface,start,end,raw

    def pin(self):
        self._native.need(self._physical is None,"active_oracle_reused")
        surface,_,_,raw = self._read()
        self._geometry = optics.anchor(raw)
        self._native.need(surface[2:4] == self._geometry[:2],
                          "active_native_surface_unverified")
        self._physical = surface

    def capture(self, slot):
        self._native.need(self._physical is not None,"active_oracle_unpinned")
        _,start,end,raw = self._read()
        try:
            seen = optics.exact_step(raw,self._geometry,slot)
        except ValueError:
            seen = False
        finished = self._clock()
        self._native.need(finished >= end, "active_native_deadline")
        return Seen(start,finished,seen)

    def viewport_binding(self):
        """Return verified physical placement of the target; keep it private."""
        self._native.need(self._physical is not None,"active_oracle_unpinned")
        x, y = self._physical[:2]
        dx, dy = self._geometry[2:]
        return (x+dx,y+dy,optics.WIDTH,optics.HEIGHT,self._physical[-1])
