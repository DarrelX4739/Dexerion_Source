"""All article tests are local structural/P6 fixtures. No native, HTTP or UI run."""
from dataclasses import replace
from hashlib import sha256
from html.parser import HTMLParser
from unittest import TestCase,mock

import cloud_reading_fixture as f


class Structure(HTMLParser):
    def __init__(self):
        super().__init__();self.tags=[];self.attrs=[]
    def handle_starttag(self,tag,attrs):
        self.tags.append(tag);self.attrs.extend(attrs)


def mock_ppm(slot,offset=0,origins=((36,44),),width=960,height=680,bad=False,
             text="correct",sparse=False,obstruct=False):
    raw=bytearray(bytes.fromhex(f.MARGIN)*width*height)
    def rect(x,y,w,h,color):
        rgb=bytes.fromhex(color)
        for y0 in range(max(y,0),min(y+h,height)):
            xa,xb=max(x,0),min(x+w,width)
            if xa>=xb: continue
            p=(y0*width+xa)*3
            raw[p:p+3*(xb-xa)]=rgb*(xb-xa)
    for ox,oy in origins:
        if slot==4:
            for y in range(f.VIEW[1]):
                if (y+offset)//f.STRIDE%2:
                    rect(ox,oy+y,f.VIEW[0],1,f.EVEN_PANEL.hex())
        if text!="none":
            for sec in range(f.N if slot==4 else 1):
                for it, top in enumerate((42,61,103,142,172,204,237,272)):
                    yy=top+sec*f.STRIDE-offset
                    if text=="masked" and it in (1,2,3): continue
                    if yy>=f.VIEW[1] or yy+8<=0: continue
                    change=(slot*2+sec+5) if text=="wrong" else (slot+sec)
                    for j in range(18):
                        rect(ox+96+j*18+change,oy+max(0,yy),5,min(8,f.VIEW[1]-yy),
                             f.EYEBROW_INK.hex() if it==0 else f.PRIMARY_INK.hex())
        if obstruct:
            rect(ox+648,oy+50,12,10,"782067")
        for (x,y),c in zip(((12,12),(870,12),(12,595),(870,595)),f.CORNER):
            rect(ox+x,oy+y,f.EDGE,f.EDGE,c)
        rect(ox+24,oy+24,8,8,f.PANEL)
        for sec in range(f.N if slot==4 else 1):
            y=f.MARK_TOP+sec*f.STRIDE-offset
            if y+3*f.MARK_H<=0 or y>=f.VIEW[1]:
                continue
            streams=(f.code(slot,sec),tuple(1-b for b in f.code(slot,sec)))
            if y>=0:
                if sparse:
                    for x in (0,f.CODE*f.CELL//2,f.CODE*f.CELL-1):
                        for ys in (0,f.MARK_H-1):
                            rect(ox+f.X+x,oy+y+ys,1,1,f.SYNC)
                    rect(ox+f.X,oy+y,1,1,f.SYNC)
                else:
                    rect(ox+f.X,oy+y,f.CODE*f.CELL,min(f.MARK_H,f.VIEW[1]-y),f.SYNC)
            elif y+f.MARK_H>0:
                rect(ox+f.X,oy,f.CODE*f.CELL,y+f.MARK_H,f.SYNC)
            for by,bits in enumerate(streams,1):
                anchor=y+by*f.MARK_H
                for i,v in enumerate(bits):
                    color=f.ONE if v else f.ZERO
                    if bad and by==2 and i==5: color="b00213"
                    a,z=max(anchor,0),min(f.VIEW[1],anchor+f.MARK_H)
                    if a<z:
                        if sparse:
                            rect(ox+f.X+i*f.CELL+f.CELL//2,oy+anchor+f.MARK_H//2,1,1,color)
                        else:
                            rect(ox+f.X+i*f.CELL,oy+a,f.CELL,z-a,color)
    return f"P6\n{width} {height}\n255\n".encode()+raw


def fabricated_digest(page,offset):
    return sha256(f"model-only-{page}-{offset}".encode("ascii")).hexdigest()


def model_view(page,offset,origin=(36,44)):
    return f.Seen(page,offset,offset//f.STRIDE,origin,fabricated_digest(page,offset))


def approved(views):
    a={(s.slot,s.offset):s.content_sha256 for s in views}
    rows=tuple((i,j,v) for (i,j),v in sorted(a.items()))
    return {"reviewed_reference":rows,"approved_reference_sha256":f.reference_sha256(rows)}


def context_for(triple):
    before,events,end=triple
    return approved([*(model_view(i,0) for i in range(4)),before,*[e.output for e in events],end])


def ideal(distance=540):
    origin=(36,44)
    before=model_view(4,0,origin)
    current=0
    rows=[]
    for i,(when,key,probe) in enumerate(f.ACTIONS):
        current+=distance if key==0x22 else -distance
        rows.append(f.Step(i,key,when,probe,model_view(4,current,origin)))
    return before,tuple(rows),rows[-1].output


class Fixture(TestCase):
    def test_five_pinned_uniquely_identified_script_free_exact_pages(self):
        scenes=f.pinned_bodies()
        self.assertEqual(len(scenes),5)
        self.assertEqual(len(set(scenes)),5)
        for i,page in enumerate(scenes):
            parsed=Structure();parsed.feed(page.decode("ascii"))
            self.assertEqual(parsed.tags.count("section"),13 if i==4 else 0)
            self.assertTrue(all(k not in parsed.tags for k in
                                ("script","iframe","link","img","audio","video","form","input","a")))
            self.assertNotIn("scroll-snap",page.decode("ascii"))
            self.assertNotIn("scroll-behavior",page.decode("ascii"))
            self.assertTrue(all(n not in ("src","href") and not n.startswith("on") for n,_ in parsed.attrs))
            self.assertEqual(sha256(page).hexdigest(),f.BODIES_SHA[i])
        with mock.patch.object(f,"BODIES_SHA",("f"*64,)*5),self.assertRaises(f.Hold):
            f.pinned_bodies()

    def test_no_external_origin_query_or_path_substitution(self):
        host="127.0.0.1:32198";nonce="a"*32
        path=f"/owned-reading/{nonce}/04"
        self.assertEqual(f.request_slot(path,[host],host,nonce),(200,4))
        for bad in (path+"?x=1",path+"#fragment",path.replace("04","05"),path+"/..",
                    "http://"+host+path,path.replace(nonce,"b"*32),"%2e"+path):
            self.assertEqual(f.request_slot(bad,[host],host,nonce),(404,None))
        for h in ([host,host],["localhost:32198"],["example.test"],None):
            self.assertEqual(f.request_slot(path,h,host,nonce),(421,None))

    def test_delivery_closed_initial_order_no_implicit_reload_or_identity_claim(self):
        d=f.Delivery()
        for i in range(5):
            self.assertTrue(d.take(i,lambda:True))
        for phase in ("timed","verify","done"):
            d.advance(phase)
        result=d.finish()
        self.assertEqual(result["fixtureDeliveries"],5)
        self.assertFalse(result["sameDocumentInstanceVerified"])
        self.assertFalse(result["continuousBackgroundLivenessVerified"])
        for slot in (0,1):
            d=f.Delivery()
            self.assertTrue(d.take(0,lambda:True))
            if slot==1:
                for j in range(1,5): d.take(j,lambda:True)
                d.advance("timed")
            self.assertFalse(d.take(slot,lambda:self.fail("must not serve repeated/timed body")))
            with self.assertRaises(f.Hold): d.advance("verify")
        d=f.Delivery()
        with self.assertRaises(f.Hold):
            d.take(0,lambda:False)
        self.assertFalse(d.take(0,lambda:True))

    def test_marker_crc_all_17_codes_and_visual_offsets_without_dom(self):
        known=set()
        for doc,indexes in ((i,range(f.N if i==4 else 1)) for i in range(5)):
            for sec in indexes:
                code=f.code(doc,sec)
                known.add(code)
                self.assertEqual(f.read_code(code,tuple(1-b for b in code)),(doc,sec))
        self.assertEqual(len(known),17)
        digests=set()
        for page in range(4):
            rec=f.from_native_ppm(mock_ppm(page))
            self.assertEqual((rec.slot,rec.offset,rec.section_at_top,rec.page_origin),(page,0,0,(36,44)))
            self.assertNotIn(rec.content_sha256,digests)
            digests.add(rec.content_sha256)
        for px in (0,40,45,500,538,615,4304,5400,13*f.STRIDE-f.VIEW[1]):
            rec=f.from_native_ppm(mock_ppm(4,px))
            self.assertEqual((rec.slot,rec.offset,rec.section_at_top,rec.page_origin),(4,px,px//f.STRIDE,(36,44)))
            self.assertNotIn(rec.content_sha256,digests)
            digests.add(rec.content_sha256)
        code=list(f.code(4,1)); code[14]^=1
        with self.assertRaisesRegex(f.Hold,"checksum"):
            f.read_code(tuple(code),tuple(1-b for b in code))

    def test_cropped_altered_and_ambiguous_markers_hold(self):
        for img in (mock_ppm(4,bad=True),mock_ppm(4,origins=((36,44),(960,44)),width=1920),
                    b"P6\n890 615\n255\n"+b"\0"*(890*615*3)):
            with self.assertRaises(f.Hold): f.from_native_ppm(img)

    def test_fixed_schedule_freezes_equal_real_structure_not_guessed_section_index(self):
        self.assertEqual(tuple(x[0] for x in f.ACTIONS),tuple(range(4000,48001,4000)))
        self.assertEqual(tuple(x[1] for x in f.ACTIONS),(0x22,)*8+(0x21,)*4)
        self.assertTrue(all(z-x==750 for x,_,z in f.ACTIONS))
        refs=ideal(538)  # fabricated; intentionally not equal to CSS stride
        frozen=context_for(refs)
        p=f.lock_prequalification({role:refs for role in f.ROLES},**frozen)
        self.assertEqual(tuple(y for _,y in p["expectedTrace"]),(0,1,2,3,4,5,6,7,6,5,4,3))
        self.assertFalse(p["nativeVerified"])
        out=f.check_against_frozen(*refs,p["expectedTraceSha256"],**frozen)
        self.assertEqual(out["finalOffsetPx"],2152)
        self.assertFalse(out["gpuQualified"]);self.assertFalse(out["energyQualified"])
        with self.assertRaisesRegex(f.Hold,"differ"):
            f.lock_prequalification(dict.fromkeys(f.ROLES,refs)|{"edge":ideal(540)},**frozen)
        with self.assertRaisesRegex(f.Hold,"text_raster_differs"):
            f.check_against_frozen(*ideal(540),p["expectedTraceSha256"],**frozen)

    def test_input_repeat_late_probe_and_changed_viewport_fail(self):
        before,events,end=ideal()
        ctx=context_for((before,events,end))
        p=f.lock_prequalification({r:(before,events,end) for r in f.ROLES},**ctx)
        k=p["expectedTraceSha256"]
        for edited in (events[:-1],events+(events[-1],),(replace(events[0],key=0x21),*events[1:]),
                       (replace(events[0],input_ms=4500),*events[1:]),
                       (replace(events[0],probe_ms=4900),*events[1:]),
                       (replace(events[0],output=replace(events[0].output,page_origin=(39,44))),*events[1:]),
                       (replace(events[0],output=before),*events[1:])):
            with self.assertRaises(f.Hold): f.check_against_frozen(before,edited,end,k,**ctx)

    def test_background_revisits_same_visible_distinct_ids_and_article_final_offset(self):
        before,events,last=ideal()
        ctx=context_for((before,events,last))
        dirs=tuple(model_view(i,0) for i in range(4))
        receipts={"fixtureDeliveries":5,"sameDocumentInstanceVerified":False,"continuousBackgroundLivenessVerified":False}
        v=f.retention_visible((*dirs,before),(*dirs,last),receipts,last,**ctx)
        self.assertEqual(v["visibleFixtureDocuments"],5)
        self.assertFalse(v["sameDocumentInstanceVerified"])
        for r in ((*dirs,before),(dirs[1],dirs[0],*dirs[2:],last),(*dirs[:3],last)):
            with self.assertRaises(f.Hold): f.retention_visible((*dirs,before),r,receipts,last,**ctx)

    def test_candidate_beta_edge_are_exact_ordered_roles_with_separate_digest(self):
        refs=ideal()
        cohort=f.REVIEW_COHORT
        review=dict.fromkeys(("candidate","beta","edge"),refs)
        ctx=context_for(refs)
        expected=f.lock_prequalification(review,cohort=cohort,**ctx)
        self.assertEqual(expected["roles"],["candidate","beta","edge"])
        self.assertEqual(expected["cohort"],"candidate-beta-edge")
        legacy=f.lock_prequalification(dict.fromkeys(f.ROLES,refs),**ctx)
        k=expected["expectedTraceSha256"]
        self.assertNotEqual(k,legacy["expectedTraceSha256"])
        self.assertTrue(f.check_against_frozen(*refs,k,cohort=cohort,**ctx)["structuralMatch"])
        with self.assertRaises(f.Hold):
            f.check_against_frozen(*refs,k,**ctx)
        for roles in (("candidate","edge"),("candidate","chrome","edge"),
                      ("dfe4","beta","edge"),("beta","candidate","edge"),f.ROLES):
            with self.subTest(roles=roles),self.assertRaises(f.Hold):
                f.lock_prequalification(dict.fromkeys(roles,refs),cohort=cohort,**ctx)
        with self.assertRaises(f.Hold):
            f.lock_prequalification(review,cohort="dfe4-beta-edge",**ctx)


    def test_marker_only_still_holds_and_sparse_complete_text_proxy_holds(self):
        for slot in (0,4):
            with self.subTest(slot=slot),self.assertRaisesRegex(f.Hold,"text_crop_empty_or_incomplete"):
                f.from_native_ppm(mock_ppm(slot,text="none"))
            with self.subTest(slot=slot),self.assertRaisesRegex(f.Hold,"optical"):
                f.from_native_ppm(mock_ppm(slot,sparse=True))
            with self.subTest(slot=slot),self.assertRaisesRegex(f.Hold,"text_crop_obstructed"):
                f.from_native_ppm(mock_ppm(slot,obstruct=True))

    def test_center_only_tiles_not_valid_when_sync_row_is_genuine(self):
        raw=bytearray(mock_ppm(4))
        header=len(b"P6\n960 680\n255\n")
        # Leave every center point and sync pixel unchanged.
        p=header+((44+f.MARK_TOP+1+f.MARK_H)*960+36+f.X+9)*3
        raw[p:p+3]=b"\xaa\xbb\xcc"
        with self.assertRaisesRegex(f.Hold,"tiles_not_exact"):
            f.from_native_ppm(bytes(raw))

    def test_crop_digest_rejects_identical_wrong_and_partially_masked_text_in_all_roles(self):
        def controlled(style="correct"):
            before,steps,end=ideal()
            start=f.from_native_ppm(mock_ppm(4,text=style))
            trail=tuple(replace(q,output=f.from_native_ppm(mock_ppm(4,q.output.offset,text=style))) for q in steps)
            return start,trail,trail[-1].output
        base=controlled()
        before,steps,end=base
        probes=tuple(f.from_native_ppm(mock_ppm(i)) for i in range(4))
        ctx=approved((*probes,before,*[q.output for q in steps],end))
        match=f.lock_prequalification(dict.fromkeys(f.REVIEW_ROLES,base),cohort=f.REVIEW_COHORT,**ctx)
        for sample in ("wrong","masked"):
            actual=controlled(sample)
            with self.subTest(sample=sample),self.assertRaisesRegex(f.Hold,"text_raster_differs"):
                f.lock_prequalification(dict.fromkeys(f.REVIEW_ROLES,actual),cohort=f.REVIEW_COHORT,**ctx)
            with self.assertRaisesRegex(f.Hold,"text_raster_differs"):
                f.check_against_frozen(*actual,match["expectedTraceSha256"],cohort=f.REVIEW_COHORT,**ctx)
        with self.assertRaisesRegex(f.Hold,"reviewed_text_reference"):
            f.lock_prequalification(dict.fromkeys(f.REVIEW_ROLES,base),cohort=f.REVIEW_COHORT)

    def test_retention_and_post_endpoint_check_entire_passive_and_article_content(self):
        before,steps,end=ideal()
        refs=context_for((before,steps,end))
        notes=tuple(model_view(i,0) for i in range(4))
        receipts={"fixtureDeliveries":5,"sameDocumentInstanceVerified":False,"continuousBackgroundLivenessVerified":False}
        with self.assertRaisesRegex(f.Hold,"text_raster_differs"):
            f.retention_visible((*notes,before),
                (replace(notes[0],content_sha256=fabricated_digest(1,0)),*notes[1:],end),receipts,end,**refs)
        # Even if a caller labels the altered final scene as expected final view,
        # the separate raster review does not change.
        wrong_end=replace(end,content_sha256=fabricated_digest(0,0))
        with self.assertRaisesRegex(f.Hold,"text_raster_differs"):
            f.retention_visible((*notes,before),(*notes,wrong_end),receipts,wrong_end,**refs)
