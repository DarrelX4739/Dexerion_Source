import hashlib
import unittest
from pathlib import Path
import struct
from types import SimpleNamespace
from unittest.mock import patch

import cloud_reading_fixture as f
import reviewed_article_reference as o
import run_article_native_reference as stage
import run_article_cpu_ram as r


def capture(slot=4,offset=0,value=0):
    raster=bytes([value])*o.W*3
    s=f.Seen(slot,offset,offset//f.STRIDE,(0,0),hashlib.sha256(raster*o.H).hexdigest())
    return b"P6\n890 615\n255\n"+bytes([value])*890*615*3,s


class PreReference(unittest.TestCase):
    def test_raw_key_immutable_and_values_not_exported(self):
        src,seen=capture()
        box=stage.RawReference()
        box.capture(src,seen)
        box.capture(src,seen)
        self.assertEqual(len(box._items),1)
        with self.assertRaises(f.Hold): box.capture(*capture(value=5))
        with self.assertRaises(f.Hold): box.take((),(None,(),None))
        result=box.take((seen,),(None,(),None))
        self.assertEqual(result[0].seen,seen)
        self.assertEqual(box._bytes,0)
        self.assertFalse(box._items)
        band=o.anchor_strips(4,0)[0]
        bitmap=o.bmp_strip(result[0],band,(75,100,150))
        self.assertEqual(struct.unpack_from("<ii",bitmap,18),(1164,92))
        self.assertEqual(len(bitmap),54+1164*3*92)

    def test_reference_duplicate_cannot_replace_owned_content(self):
        rows=tuple((i,0,hashlib.sha256(str(i).encode()).hexdigest()) for i in range(5))
        got,stamp=o.freeze(rows+(rows[-1],))
        self.assertEqual(got,rows)
        self.assertEqual(stamp,f.reference_sha256(rows))
        with self.assertRaises(f.Hold):o.freeze(rows+((4,0,"f"*64),))

    def test_raw_raster_or_counter_cannot_be_acquired_during_metric_arm(self):
        with patch.object(r,"foreground") as launch:
            with self.assertRaisesRegex(r.core.Hold,"reference_unverified"):
                r.timed(object(),2,None,measuring=True,observe=lambda *a:None)
            launch.assert_not_called()
        with patch.object(f,"serve_pinned") as fixture:
            for role,measuring in (("candidate",False),("edge",False),("beta",True)):
                with self.assertRaisesRegex(r.core.Hold,"reference_unverified"):
                    r.drive_arm(role,object(),Path("/synthetic"),measuring=measuring,observe=lambda *a:None)
            fixture.assert_not_called()

    def test_missing_trust_never_launches_anything(self):
        tmp=Path("/already-sealed")
        with patch.object(r,"reviewed_scope",return_value=tmp),patch.object(r,"drive_arm") as arm:
            with self.assertRaises(f.Hold):
                stage.produce_same_job_reference(object(),tmp,None,None,None)
            arm.assert_not_called()

    def test_all_legal_offsets_have_adjacent_safe_bands(self):
        distribution={}
        for off in range(f.N*f.STRIDE-f.VIEW[1]+1):
            strips=o.anchor_strips(4,off)
            self.assertEqual({p.kind for p in strips},{"heading","first_body"})
            distribution[len(strips)]=distribution.get(len(strips),0)+1
            self.assertTrue(all(p.top>=8 and p.last<=607 for p in strips))
        self.assertEqual(distribution,{2:6010,3:396})
        self.assertEqual(len(o.anchor_strips(0,0)),2)
        with self.assertRaises(f.Hold):o.anchor_strips(0,1)

    def test_trailing_low_confidence_can_agree_but_modified_body_fails(self):
        band=o.anchor_strips(4,0)[1]
        words="The western harbour has a short public path above the old landing".split()
        parts=[{"text":x,"conf":33 if i>=7 else 95,"box":[28+42*i,20,57+42*i,48]}
                for i,x in enumerate(words)]
        base={"text":" ".join(words),"conf":89,"box":[28,20,530,48],"words":parts}
        o.verify_strip(band,(123,140,100),[base])
        p=[dict(x) for x in parts];p[-1]["text"]="swimming"
        invalid=[dict(base,words=p)]
        with self.assertRaises(f.Hold):o.verify_strip(band,(123,140,100),invalid)
        p=[dict(x) for x in parts];p[0]["conf"]=True
        with self.assertRaises(f.Hold):o.verify_strip(band,(123,140,100),[dict(base,words=p)])

    def test_origin_rejects_bare_pixel_marks_without_forming_ANchor(self):
        src,seen=capture()
        crop=o.from_owned_capture(src,seen)
        with self.assertRaises(f.Hold):o.build_strip(crop)

    def test_exact_production_asset_absence_holds_before_read(self):
        root=Path("/isolated")
        with patch.object(r,"stable_binary",create=True) as verify:
            with self.assertRaises(r.core.Hold):
                r.Assets(root,{role: root/"placeholder" for role in r.ROLES},
                         root/"engine",{"DX_ARTICLE_RUNTIME_MANIFEST_SHA":"not-pinned"})
        verify.assert_not_called()

    def test_bmp_no_changed_roi_and_private_authority(self):
        src,seen=capture()
        obj=o.from_owned_capture(src,seen)
        altered=o.Crop(seen,obj.rows[:-1]+(b"\x01"*o.W*3,))
        band=o.anchor_strips(4,0)[0]
        with self.assertRaises(f.Hold):o.bmp_strip(altered,band,(75,100,150))
        with self.assertRaises((f.Hold,OSError)):
            o.worker_scope(Path("/usr/bin/node"),Path("/private/untrusted.cjs"),
                           Path("/private/another/node_modules"),Path("/private"))

if __name__=="__main__":unittest.main()
