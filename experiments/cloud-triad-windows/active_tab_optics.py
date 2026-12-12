"""In-memory native oracle for a stock, unscored tab-switch qualification.

It recognizes a complete synthetic client scene, never infers a frame rate,
and does not store or export images, hashes, input routes or coordinates.
"""
from functools import lru_cache
from hashlib import sha256

import visual_preflight as vis

WIDTH, HEIGHT = (890, 615)
SCENE_SHA = "2cf3f602d50d5ca8527db2df5da20d2d0925d1f2ce4e3d51aa79250090bcf887"
COLORS = ("ff002a", "ff7100", "fcef10", "3fe623", "1ae4fb",
          "181aff", "d415f8", "9f3e00", "054618")
X, Y, SIZE = (240, 48, 16)
INSET = vis.CORNERS_INSET
SCENE_SUFFIX = b"</main></html>"


def check_slot(slot):
    if type(slot) is not int or not 0 <= slot <= 9:
        raise ValueError("unknown_synthetic_tab")


def page_payload(scene, slot):
    check_slot(slot)
    if type(scene) is not bytes or sha256(scene).hexdigest() != SCENE_SHA:
        raise ValueError("input_fixture_changed")
    if slot == 9:
        return scene
    if not scene.endswith(SCENE_SUFFIX) or scene.count(SCENE_SUFFIX) != 1:
        raise ValueError("input_fixture_changed")
    tile = f'<i style="left:{X}px;top:{Y}px;width:{SIZE}px;height:{SIZE}px;background:#{COLORS[slot]}"></i>'
    return scene[:-len(SCENE_SUFFIX)] + tile.encode("ascii") + SCENE_SUFFIX


@lru_cache(maxsize=10)
def expected_payload(slot):
    check_slot(slot)
    content = vis.scene_rgb(WIDTH, HEIGHT)
    if slot == 9:
        return content
    result = bytearray(content)
    rgb = bytes.fromhex(COLORS[slot])
    for y in range(Y, Y + SIZE):
        start = (y * WIDTH + X) * 3
        result[start:start + 3 * SIZE] = rgb * SIZE
    return bytes(result)


def _frames_match(w, h, pixels, x, y, expected):
    if not (0 <= x <= w - WIDTH and 0 <= y <= h - HEIGHT):
        return False
    return all(a == b for a, b in zip(
        vis.view_clip(w, h, pixels, WIDTH, HEIGHT, x, y),
        vis.view_clip(WIDTH, HEIGHT, expected, WIDTH, HEIGHT), strict=True))


def anchor(raw):
    """Return private client dimensions and origin for the unchanged slot 09."""
    w, h, pixels = vis.parse_ppm(raw)
    if not (WIDTH <= w <= 1024 and HEIGHT <= h <= 720):
        raise ValueError("invalid_native_client_geometry")
    nw = WIDTH - 2 * INSET - vis.EDGE
    nh = HEIGHT - 2 * INSET - vis.EDGE
    tl, tr, bl, br = (vis._tile_points(w, h, pixels, c) for c in vis.CORNERS)
    found = None
    for left, top in tl:
        if ((left + nw, top) in tr and (left, top + nh) in bl and
                (left + nw, top + nh) in br and
                _frames_match(w, h, pixels, left - INSET, top - INSET, expected_payload(9))):
            if found is not None:
                raise ValueError("ambiguous_native_fixture")
            found = (w, h, left - INSET, top - INSET)
    if found is None:
        raise ValueError("native_fixture_not_visible")
    return found


def exact_step(raw, geometry, slot):
    """Refuse a moved/clipped view, wrong tab or corrupted visible payload."""
    check_slot(slot)
    if type(geometry) is not tuple or len(geometry) != 4 or any(type(n) is not int for n in geometry):
        raise ValueError("invalid_native_client_geometry")
    anchor_w, anchor_h, x, y = geometry
    if not (WIDTH <= anchor_w <= 1024 and HEIGHT <= anchor_h <= 720):
        raise ValueError("invalid_native_client_geometry")
    w, h, pixels = vis.parse_ppm(raw)
    return (w, h) == (anchor_w, anchor_h) and _frames_match(
        w, h, pixels, x, y, expected_payload(slot))
