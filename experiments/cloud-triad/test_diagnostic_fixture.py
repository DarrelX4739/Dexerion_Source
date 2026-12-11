"""Synthetic payload, pixel and owned-capture ordering tests. No real browser launch."""
import base64
import hashlib
import http.client
import json
import unittest
from contextlib import contextmanager
from unittest.mock import Mock, patch
from urllib.parse import urlsplit

import diagnostic_fixture as diag
import runtime_adapter as runner
import visual_preflight as vis

SCORED_FIXTURE_LOCK = "2cf3f602d50d5ca8527db2df5da20d2d0925d1f2ce4e3d51aa79250090bcf887"
BASE = {"w":900,"h":600,"s":1000,"state":"visible","colors":15,"bounds":15,
        "titleExact":True,"raf2":True}


class Protocol(unittest.TestCase):
    def test_payload_shape_rejects_strings_bools_unknowns_and_duplicates(self):
        bad=[{**BASE,"w":True},{**BASE,"h":4097},{**BASE,"s":0},{**BASE,"state":"capture-text"},
             {**BASE,"bounds":16},{**BASE,"titleExact":1},{**BASE,"extra":"/private"},
             {**BASE,"colors":"15"}]
        for value in bad:
            with self.subTest(value=value), self.assertRaises(ValueError):
                diag._validated(json.dumps(value).encode())
        with self.assertRaises(ValueError):
            diag._validated(json.dumps(BASE).encode()[:-1]+b',"w":900}')
        self.assertEqual(diag._validated(json.dumps(BASE).encode()),{"cssViewport":[900,600],
            "dprPermille":1000,"visibility":"visible","expectedCornerColors":15,
            "expectedCornerBounds":15,"fixtureTitleExact":True,"twoAnimationFrames":True})

    def test_loopback_auth_order_csp_schema_and_one_shot(self):
        with diag.diagnostic_server() as server:
            u = urlsplit(server["url"])
            origin = f"http://{u.netloc}"
            post = u.path+"/receipt"
            headers={"Origin":origin,"Content-Type":"application/json"}
            body=json.dumps(BASE).encode()
            def request(method, path, data=None, custom=None):
                c=http.client.HTTPConnection(u.hostname,u.port,timeout=3)
                try:
                    c.request(method,path,data,custom or {})
                    r=c.getresponse()
                    return r.status, r.getheader("Content-Security-Policy"), r.read()
                finally:
                    c.close()
            self.assertEqual(u.hostname,"127.0.0.1")
            self.assertEqual(request("POST",post,body,headers)[0],409)
            self.assertEqual(request("GET",u.path,custom={"Host":"example.test"})[0],404)
            self.assertEqual(request("GET",u.path+"/bad")[0],404)
            self.assertFalse(server["delivery"].is_set())
            status,csp,page=request("GET",u.path)
            self.assertTrue(server["delivery"].wait(.5))
            self.assertEqual(status,200)
            self.assertEqual(page.split(b"<script>")[0],vis.scene_html())
            script=page.split(b"<script>")[1].split(b"</script>")[0]
            signed=base64.b64encode(hashlib.sha256(script).digest()).decode()
            self.assertIn(f"script-src 'sha256-{signed}'",csp)
            self.assertIn("connect-src 'self'",csp)
            self.assertEqual(request("POST",post,body,{**headers,"Origin":"http://example.test"})[0],400)
            self.assertEqual(request("POST","/receipt",body,headers)[0],400)
            self.assertEqual(request("POST",post,b"?"*513,headers)[0],400)
            self.assertEqual(request("POST",post,b"{}",headers)[0],400)
            self.assertEqual(request("POST",post,body,headers)[0],204)
            self.assertEqual(server["beacon"](),diag._validated(body))
            self.assertEqual(request("POST",post,body,headers)[0],409)
            self.assertEqual(request("GET",u.path)[0],409)

    def test_expired_payload_cannot_register_after_completed_get(self):
        with patch("diagnostic_fixture.BEACON_WAIT",0),diag.diagnostic_server() as server:
            u=urlsplit(server["url"])
            c=http.client.HTTPConnection(u.hostname,u.port,timeout=3)
            try:
                c.request("GET",u.path)
                self.assertEqual(c.getresponse().read().split(b"<script>")[0],vis.scene_html())
                self.assertTrue(server["delivery"].wait(.5))
                c.request("POST",u.path+"/receipt",json.dumps(BASE),{"Origin":"http://"+u.netloc,
                          "Content-Type":"application/json"})
                self.assertEqual(c.getresponse().status,409)
                self.assertIsNone(server["beacon"]())
            finally:
                c.close()


class Palette(unittest.TestCase):
    def test_expected_exact_near_absent_and_owned_crop_only(self):
        w,h=320,240
        exact=vis.scene_rgb(w,h)
        header=b"P6\n320 240\n255\n"
        p=diag.pixel_palette(header+exact,(0,0,w,h))
        self.assertEqual(p["wholeCornerTiles"],[1,1,1,1])
        self.assertEqual(p["exactCoverage"][1:6],[9216,4480,256,384,640])
        self.assertEqual(p["exactCoverage"],p["nearCoverage"])
        near=exact.replace(vis.CORNERS[0],bytes((vis.CORNERS[0][0]+2,*vis.CORNERS[0][1:])))
        p=diag.pixel_palette(header+near,(0,0,w,h))
        self.assertEqual(p["exactCoverage"][6],0)
        self.assertEqual(p["nearCoverage"][6],64)
        self.assertEqual(p["wholeCornerTiles"],[0,1,1,1])
        cropped=diag.pixel_palette(header+exact,(40,0,w-40,h))
        self.assertEqual(cropped["wholeCornerTiles"],[0,1,0,1])
        zero=diag.pixel_palette(header+b"\0"*(w*h*3),(0,0,w,h))
        self.assertEqual(zero,{"exactCoverage":[0]*10,"nearCoverage":[0]*10,"wholeCornerTiles":[0]*4})
        with self.assertRaises(ValueError):
            diag.pixel_palette(header+exact,(400,0,10,h))

    def test_static_capture_parser_exact_existing_signature(self):
        self.assertRaises(ValueError,vis.parse_ppm,b"unrelated bytes")
        self.assertEqual(hashlib.sha256(vis.scene_html()).hexdigest(),SCORED_FIXTURE_LOCK)


class LaunchOrdering(unittest.TestCase):
    @contextmanager
    def case(self,delivery,beacon=None,owned=True,moved=False):
        events=[]
        @contextmanager
        def server():
            yield {"url":"http://127.0.0.1:45000/opaque-diagnostic",
                   "delivery":Mock(wait=lambda _:events.append("completed-delivery") or delivery),
                   "beacon":lambda:events.append("bounded-beacon") or beacon}
        before=(0,0,1280,900)
        after=(1,0,1280,900) if moved else before
        with patch("diagnostic_fixture.diagnostic_server",server), \
             patch("runtime_adapter.navigate",side_effect=lambda *_:events.append("navigate")), \
             patch("runtime_adapter.capture",side_effect=lambda *_:events.append("owned-ppm") or b"unprinted pixels") as cap, \
             patch("runtime_adapter.diagnostic_client_bounds",side_effect=(before,after)), \
             patch("runtime_adapter.active",return_value="103" if owned else "104"), \
             patch("runtime_adapter.win_pid",return_value=42), \
             patch("runtime_adapter.owns",return_value=True), \
             patch("diagnostic_fixture.pixel_palette",return_value={"synthetic":True}) as pixels:
            yield events,cap,pixels

    def test_no_completed_fixture_never_captures_or_waits_for_beacon(self):
        with self.case(False) as (events, cap, pixels):
            got=runner.diagnostic_window(Mock(),"103")
            self.assertEqual(got["stage"],"no_fixture_delivery")
            self.assertEqual(events,["navigate","completed-delivery"])
            cap.assert_not_called()
            pixels.assert_not_called()
            self.assertIsNone(got["metrics"])

    def test_one_capture_after_delivery_and_beacon_or_full_timeout(self):
        for beacon in (None,{"fixtureTitleExact":True}):
            with self.case(True,beacon) as (events,cap,pixels):
                got=runner.diagnostic_window(Mock(),"103")
                self.assertEqual(events,["navigate","completed-delivery","bounded-beacon","owned-ppm"])
                cap.assert_called_once()
                pixels.assert_called_once()
                self.assertTrue(got["captureAfterDelivery"])
                self.assertEqual(got["captureAfterBeacon"],beacon is not None)
                self.assertIsNone(got["metrics"])
                self.assertNotIn("opaque-diagnostic",str(got))
                self.assertNotIn("unprinted pixels",str(got))

    def test_wrong_owner_or_moved_geometry_never_analyzes_pixels(self):
        for owned,moved in ((False,False),(True,True)):
            with self.case(True,BASE,owned,moved) as (_,cap,pixels):
                got=runner.diagnostic_window(Mock(),"103")
                cap.assert_called_once()
                pixels.assert_not_called()
                self.assertIsNone(got["palette"])
                self.assertEqual(got["stage"],"owned_capture_unavailable")

    def test_xwininfo_requires_absolute_numeric_geometry(self):
        good="Absolute upper-left X: -4\nAbsolute upper-left Y: 0\nWidth: 1280\nHeight: 900\n"
        with patch("runtime_adapter.invoke",return_value=good):
            self.assertEqual(runner.diagnostic_client_bounds("123"),(-4,0,1280,900))
        with patch("runtime_adapter.invoke",return_value=good+"Width: 1240"),self.assertRaises(runner.Hold):
            runner.diagnostic_client_bounds("123")


if __name__=="__main__":
    unittest.main()
