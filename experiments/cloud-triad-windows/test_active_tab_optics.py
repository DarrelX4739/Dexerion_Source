import unittest

import active_tab_optics as o
import visual_preflight as vis


def render(slot, *, offset=(20, 51), dims=(960, 690), modify=None):
    w, h = dims
    result = bytearray(b"\x01\x02\x03" * (w * h))
    payload = o.expected_payload(slot)
    x, y = offset
    for row in range(o.HEIGHT):
        address = ((row + y) * w + x) * 3
        result[address:address + o.WIDTH * 3] = payload[row * o.WIDTH * 3:(row + 1) * o.WIDTH * 3]
    if modify is not None:
        mx, my = modify
        at = ((my + y) * w + x + mx) * 3
        result[at:at + 3] = b"\x00\x00\x00"
    return f"P6\n{w} {h}\n255\n".encode() + result


class Optics(unittest.TestCase):
    def test_all_ten_stock_sequences_present_identifiable_full_payloads(self):
        g = o.anchor(render(9))
        self.assertEqual(g, (960, 690, 20, 51))
        for i in range(10):
            with self.subTest(slot=i):
                self.assertTrue(o.exact_step(render(i), g, i))
                self.assertFalse(o.exact_step(render(i), g, (i + 1) % 10))

    def test_same_fiducials_and_tile_but_wrong_page_refused(self):
        g = o.anchor(render(9))
        self.assertFalse(o.exact_step(render(4, modify=(100, 100)), g, 4))

    def test_moved_origin_at_equal_size_refused(self):
        g = o.anchor(render(9))
        self.assertFalse(o.exact_step(render(2, offset=(21, 51)), g, 2))

    def test_changed_client_size_refused(self):
        g = o.anchor(render(9))
        self.assertFalse(o.exact_step(render(2, dims=(961, 690)), g, 2))

    def test_only_fixed_native_corners_ignored(self):
        g = o.anchor(render(9, modify=(0, 0)))
        self.assertTrue(o.exact_step(render(0, modify=(0, 0)), g, 0))
        self.assertFalse(o.exact_step(render(0, modify=(12, 0)), g, 0))

    def test_extra_bytes_and_bad_geometry_refused(self):
        g = o.anchor(render(9))
        with self.assertRaises(ValueError):
            o.exact_step(render(9) + b" ", g, 9)
        with self.assertRaises(ValueError):
            o.exact_step(render(9), (960, 690, False, 51), 9)

    def test_base_payload_byte_identity_and_bounded_html(self):
        html = vis.scene_html()
        self.assertEqual(o.page_payload(html, 9), html)
        for i, c in enumerate(o.COLORS):
            page = o.page_payload(html, i)
            self.assertIn(f"background:#{c}".encode(), page)
            self.assertTrue(page.endswith(b"</main></html>"))
        with self.assertRaises(ValueError):
            o.page_payload(html + b"x", 0)
        with self.assertRaises(ValueError):
            o.page_payload(html, False)

    def test_running_with_wrong_anchor_refused(self):
        with self.assertRaises(ValueError):
            o.anchor(render(8))


if __name__ == "__main__":
    unittest.main()
