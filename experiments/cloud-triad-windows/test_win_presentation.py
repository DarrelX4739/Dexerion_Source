"""Synthetic .ppm, launch-order, and fail-closed cleanup tests (no Win32)."""

import contextlib
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

import visual_preflight as vis
import win_presentation as presenter


DOM = {"cssViewport":[320,240],"dprPermille":1000,"visibility":"visible",
       "expectedCornerColors":15,"expectedCornerBounds":15,
       "fixtureTitleExact":True,"twoAnimationFrames":True}


class WinHold(RuntimeError):
    pass


def ppm(rgb, w=320, h=240):
    return f"P6\n{w} {h}\n255\n".encode("ascii")+rgb


class Presentation(unittest.TestCase):
    @contextlib.contextmanager
    def fake(self,*,get=(True,True,True),beacon=True,unowned=-1,moved=-1,cleanup=-1):
        events=[]
        created=[]
        job_count=0
        specs={r:{"path":Path("/suite")/(r+".exe"),"version":"1.0.0"} for r in presenter.ROLES}
        @contextlib.contextmanager
        def server():
            i=len(created)
            created.append(i)
            events.append((i,"server"))
            def delivery(remain):
                self.assertLessEqual(0,remain)
                self.assertLessEqual(remain,8)
                events.append((i,"get"))
                return get[i]
            def ready():
                events.append((i,"beacon"))
                return DOM if beacon else None
            yield {"url":f"http://127.0.0.1:60421/comparison-diagnostic/{i:032d}",
                   "delivery":SimpleNamespace(wait=delivery,is_set=lambda: get[i]),"beacon":ready}
        @contextlib.contextmanager
        def owned(exe,args,candidate_dir):
            nonlocal job_count
            i=job_count
            job_count+=1
            self.assertEqual(Path(exe).stem,presenter.ROLES[i])
            self.assertEqual(candidate_dir,Path("/suite"))
            self.assertTrue(args[-1].endswith(f"/{i:032d}"))
            events.append((i,"owned_start"))
            def owned_window(timeout):
                self.assertEqual(timeout,30)
                events.append((i,"owned_window"))
                if unowned==i:
                    raise WinHold("protected window details")
                return 42
            def activate(hwnd,width,height):
                self.assertEqual((hwnd,width,height),(42,960,680))
                events.append((i,"activate"))
            job=SimpleNamespace(
                window=owned_window,
                activate=activate,
                assert_foreground=lambda hwnd:events.append((i,"focused")),
                outer=Mock(side_effect=[(960,680),(961 if moved==i else 960,680)]),
                api=SimpleNamespace(GetDpiForWindow=lambda hwnd:120),
                capture=lambda hwnd:events.append((i,"capture")) or ppm(vis.scene_rgb(320,240)),
                close=lambda hwnd:events.append((i,"close")),
            )
            yield job
            events.append((i,"drain"))
            if i==cleanup:
                raise WinHold("uncertain private log item")
        def argv(role,profile,version,url,*,diagnose):
            self.assertTrue(profile.is_dir())
            self.assertEqual(version,"1.0.0")
            self.assertTrue(diagnose)
            return [role,url]
        native=SimpleNamespace(Hold=WinHold,OwnedJob=owned)
        with patch.object(presenter,"diagnostic_server",server):
            yield events,lambda:presenter.observe(native,specs,(1440,1000),argv,lambda spec:None),created

    def test_exact_three_in_order_and_one_capture_after_get_and_beacon(self):
        with self.fake() as (events,run,created):
            rows=run()
        self.assertEqual(created,[0,1,2])
        self.assertEqual([r["role"] for r in rows],list(presenter.ROLES))
        for i,r in enumerate(rows):
            self.assertEqual(set(r),{"role","stage","getCompleted","dom","outerPx","clientPx",
                                    "nativeDpi","palette","viewportPx"})
            self.assertTrue(r["getCompleted"])
            self.assertEqual(r["stage"],"palette_exact")
            self.assertEqual(r["dom"],DOM)
            self.assertEqual((r["outerPx"],r["clientPx"],r["nativeDpi"],r["viewportPx"]),
                             ([960,680],[320,240],120,[320,240]))
            self.assertEqual(r["palette"]["wholeCornerTiles"],[1,1,1,1])
            order=[tag for idx,tag in events if idx==i]
            self.assertEqual(order.count("capture"),1)
            self.assertLess(order.index("get"),order.index("beacon"))
            self.assertLess(order.index("beacon"),order.index("capture"))
            self.assertLess(order.index("capture"),order.index("drain"))
        self.assertNotRegex(str(rows),r"http|static\.html|private log|P6")

    def test_no_get_no_capture_but_other_safe_roles_continue(self):
        with self.fake(get=(False,True,True)) as (events,run,_):
            first,second,third=run()
        self.assertFalse(first["getCompleted"])
        self.assertEqual(first["stage"],"fixture_get_unavailable")
        self.assertIsNone(first["palette"])
        self.assertNotIn((0,"beacon"),events)
        self.assertNotIn((0,"capture"),events)
        self.assertEqual(second["stage"],"palette_exact")
        self.assertEqual(third["stage"],"palette_exact")

    def test_bounded_missing_dom_keeps_separately_labeled_pixel_evidence(self):
        with self.fake(beacon=False) as (events,run,_):
            rows=run()
        for i,r in enumerate(rows):
            self.assertTrue(r["getCompleted"])
            self.assertIsNone(r["dom"])
            self.assertEqual(r["stage"],"palette_exact")
            self.assertLess(events.index((i,"beacon")),events.index((i,"capture")))
        self.assertIsNone(presenter.sanitized_dom({**DOM,"rawTitle":"private"}))

    def test_moved_window_or_no_owner_prevents_palette(self):
        with self.fake(moved=0,unowned=1) as (events,run,_):
            a,b,c=run()
        self.assertEqual(a["stage"],"owned_capture_unavailable")
        self.assertIsNone(a["palette"])
        self.assertEqual(b["stage"],"owned_window_unavailable")
        self.assertIsNone(b["palette"])
        self.assertNotIn((1,"capture"),events)
        self.assertEqual(c["stage"],"palette_exact")

    def test_cleanup_uncertainty_discards_row_and_stops_remaining_launches(self):
        with self.fake(cleanup=0) as (events,run,created):
            a,b,c=run()
        self.assertEqual(created,[0])
        self.assertEqual(a["stage"],"owned_scope_unverified")
        self.assertIsNone(a["dom"])
        self.assertIsNone(a["palette"])
        self.assertEqual(b["stage"],"not_attempted_unsafe_scope")
        self.assertEqual(c["stage"],"not_attempted_unsafe_scope")
        self.assertIn((0,"drain"),events)

    def test_marker_hits_without_all_interior_pixels_never_prove_viewport(self):
        w,h=320,240
        image=vis.scene_rgb(w,h)
        self.assertEqual(presenter.classify_viewport(image,w,h),("palette_exact",[w,h]))
        damaged=bytearray(image)
        k=(92*w+122)*3
        damaged[k:k+3]=b"\0\0\0"
        self.assertEqual(presenter.classify_viewport(bytes(damaged),w,h),("palette_interior_mismatch",None))
        self.assertEqual(vis._tile_points(w,h,bytes(damaged),vis.CORNERS[0]),{(12,12)})

    def test_missing_or_displaced_full_tiles_report_distinct_fixed_tags(self):
        w,h=320,240
        normal=vis.scene_rgb(w,h)
        missing=normal.replace(vis.CORNERS[1],vis.BACKGROUND)
        self.assertEqual(presenter.classify_viewport(missing,w,h),("palette_missing_tiles",None))
        displaced=bytearray(missing)
        x,y=w-vis.CORNERS_INSET-vis.EDGE,vis.CORNERS_INSET+11
        for row in range(y,y+vis.EDGE):
            at=(row*w+x)*3
            displaced[at:at+vis.EDGE*3]=vis.CORNERS[1]*vis.EDGE
        self.assertEqual(presenter.classify_viewport(bytes(displaced),w,h),
                         ("palette_rectangle_incompatible",None))


if __name__=="__main__":
    unittest.main()
