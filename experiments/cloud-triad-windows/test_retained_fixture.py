from contextlib import closing
from hashlib import sha256
from http.client import HTTPConnection
from urllib.parse import urlsplit
import json
import subprocess
import unittest

from retained_fixture import Hold, Ledger, SCENE_SHA, _script, read_mark, retained_server


def scene_fixture():
    # Standalone offline test copy of the pinned synthetic V6 scene generator.
    # The actual driver must pass its existing visual_preflight.scene_html().
    name = 'Dexerion comparison: static viewport v1'
    backgrounds = ('d91751','37d89a','f1b638','5669ed')
    corners = [('top','left'),('top','right'),('bottom','left'),('bottom','right')]
    blocks = [(f'{a}:12px;{b}:12px;width:8px;height:8px', color)
              for (a,b), color in zip(corners,backgrounds)]
    inner = [(32,32,144,64,'1293be'),(56,112,112,40,'e06c45'),(32,160,16,16,'e4edf0'),
             (56,160,24,16,'ad43c4'),(88,160,40,16,'39aa77')]
    blocks += [(f'left:{x}px;top:{y}px;width:{w}px;height:{h}px',c) for x,y,w,h,c in inner]
    nodes = ''.join(f'<i style="{pos};background:#{c}"></i>' for pos,c in blocks)
    return (f'<!doctype html><html lang="en"><meta charset="utf-8">'
            f'<meta name="viewport" content="width=device-width,initial-scale=1">'
            f'<title>{name}</title>'
            '<style>html,body{margin:0;overflow:hidden;color-scheme:light;background:#172635}'
            'main{position:fixed;inset:0;background:#172635}'
            'i{display:block;position:absolute}</style>'
            f'<main aria-label="{name}">{nodes}</main></html>').encode()


def marker(lab, slot, seq, doc=None):
    return {'page':lab.keys[slot], 'doc':doc or f'{slot + 1:032x}', 'n':seq,
            'w':890,'h':615,'dpr':1000}


def setup(n=10):
    lab = Ledger(n)
    for i in range(n):
        lab.deliver(i, lambda:True)
        lab.mark(i, marker(lab,i,1))
        lab.wait_count(i+1, 0)
    return lab


def pre():
    lab = setup()
    lab.advance('pre')
    for i in range(10):
        lab.mark(i, marker(lab,i,2))
    return lab


class FixtureTest(unittest.TestCase):
    def test_accept_exact_lanes(self):
        lab = pre()
        lab.advance('timed')
        lab.advance('post')
        for i in range(10):
            lab.mark(i, marker(lab,i,3))
        lab.advance('done')
        self.assertEqual(lab.receipt(),dict(tabCount=10,documentIdentityPreserved=True,
                                           noTimedFixtureActivations=True,exactOneDeliveryPerTab=True))
        lab = setup(1)
        lab.advance('timed')
        lab.advance('done')
        self.assertFalse(lab.receipt()['documentIdentityPreserved'])

    def test_missing_activation_and_extra_tab_hold(self):
        lab = setup()
        lab.advance('pre')
        with self.assertRaisesRegex(Hold, 'activation_missing'):
            lab.wait_count(1,0)
        lab = pre()
        with self.assertRaisesRegex(Hold, 'out_of_order'):
            lab.mark(0,marker(lab,0,2))

    def test_reload_or_replaced_document_hold(self):
        lab = setup()
        with self.assertRaisesRegex(Hold, 'reloaded_or_duplicated'):
            lab.deliver(0, lambda:True)
        lab = pre()
        lab.advance('timed')
        lab.advance('post')
        with self.assertRaisesRegex(Hold, 'document_changed'):
            lab.mark(0,marker(lab,0,3,doc='a'*32))

    def test_no_fixture_activity_while_measuring(self):
        for kind in ('fetch','activation'):
            with self.subTest(kind=kind):
                lab = pre()
                lab.advance('timed')
                with self.assertRaisesRegex(Hold, f'{kind}_during_timed_window'):
                    if kind == 'fetch':
                        lab.deliver(0,lambda:True)
                    else:
                        lab.mark(0,marker(lab,0,3))
                with self.assertRaises(Hold):
                    lab.advance('post')

    def test_reject_geometry_order_and_duplicate_docs(self):
        base = setup()
        base.advance('pre')
        with self.assertRaisesRegex(Hold,'geometry_changed'):
            base.mark(0,dict(marker(base,0,2),dpr=1250))
        lab=Ledger(10)
        with self.assertRaisesRegex(Hold,'delivery_out_of_order'):
            lab.deliver(1, lambda:True)
        lab=Ledger(10)
        lab.deliver(0,lambda:True)
        lab.mark(0, marker(lab,0,1))
        lab.deliver(1,lambda:True)
        with self.assertRaisesRegex(Hold,'document_not_distinct'):
            lab.mark(1,marker(lab,1,1,doc=marker(lab,0,1)['doc']))

    def test_ambiguous_marker_and_no_raw_values_in_receipt(self):
        lab = setup(1)
        self.assertEqual(read_mark(json.dumps(marker(lab,0,1)).encode())['n'],1)
        for raw in (b'{}',b'{"n":1,"n":2}',b'x'*257,
                    json.dumps(dict(marker(lab,0,1),n=True)).encode(),
                    json.dumps(dict(marker(lab,0,1),w='890')).encode()):
            with self.assertRaises(ValueError):
                read_mark(raw)
        lab.advance('timed')
        lab.advance('done')
        self.assertNotIn(lab.keys[0], str(lab.receipt()))
        self.assertNotIn(lab.docs[0], str(lab.receipt()))

    def test_http_routes_csp_and_actual_endpoint_binding(self):
        scene=scene_fixture()
        self.assertEqual(sha256(scene).hexdigest(),SCENE_SHA)
        with retained_server(scene,1) as (lab, urls):
            u = urlsplit(urls[0])
            def req(method,path,body=None,headers=None):
                with closing(HTTPConnection(u.hostname,u.port,timeout=1)) as conn:
                    conn.request(method,path,body=body,headers=headers or {})
                    resp=conn.getresponse()
                    return resp.status, dict(resp.getheaders()), resp.read()
            self.assertEqual(req('GET',u.path+'0')[0],404)
            self.assertEqual(req('GET',u.path,headers={'Host':'example.test'})[0],404)
            code, headers, body=req('GET',u.path)
            self.assertEqual(code,200)
            self.assertIn("frame-ancestors 'none'",headers['Content-Security-Policy'])
            self.assertTrue(body.startswith(scene))
            payload=json.dumps(marker(lab,0,1)).encode()
            self.assertEqual(req('POST',u.path+'/mark',payload,{'Content-Type':'application/json'})[0],400)
            self.assertEqual(req('POST',u.path+'/mark',payload,
                {'Content-Type':'application/json','Origin':f'{u.scheme}://{u.netloc}'})[0],204)
            lab.advance('timed')
            lab.advance('done')
            self.assertTrue(lab.receipt()['exactOneDeliveryPerTab'])

    def test_failed_transport_cannot_recover_as_same_arm(self):
        lab = Ledger(10)
        with self.assertRaisesRegex(Hold,'delivery_incomplete'):
            lab.deliver(0,lambda:False)
        with self.assertRaises(Hold):
            lab.deliver(0,lambda:True)

    def test_wrong_scene_and_invalid_representative_count(self):
        with self.assertRaisesRegex(ValueError,'unexpected source scene'):
            with retained_server(b'not the scene',10):
                pass
        with self.assertRaises(ValueError):
            Ledger(9)

    def test_script_parses_without_periodic_or_background_work(self):
        s = _script('/test/mark','a'*32)
        subprocess.run(['node','--check'],input=s,check=True,capture_output=True)
        self.assertNotIn(b'setInterval',s)
        self.assertNotIn(b'setTimeout',s)
        self.assertIn(b'visibilityState !== "visible"',s)
        self.assertIn(b'visibilitychange',s)


    def test_typed_initial_load_distinguishes_delivery_and_activation_timeout(self):
        from retained_fixture import Reason
        for got_body, rejected, expected in (
                (False, None, Reason.DELIVERY_MISSING),
                (True, None, Reason.ACTIVATION_MISSING),
                (True, Reason.MARK_HEADER_REJECTED, Reason.MARK_HEADER_REJECTED),
                (True, Reason.MARK_BODY_REJECTED, Reason.MARK_BODY_REJECTED),
                (True, "arbitrary-sensitive-reason", Reason.ACTIVATION_MISSING)):
            with self.subTest(got_body=got_body,rejected=rejected):
                lane=Ledger(10)
                if got_body:
                    lane.deliver(0,lambda:True)
                if rejected is not None:
                    lane.note_rejected_mark(0,rejected)
                with self.assertRaises(Hold) as x:
                    lane.wait_count(1,timeout=0)
                self.assertIs(x.exception.reason,expected)

    def test_marker_diagnostic_does_not_admit_or_reject_a_later_valid_marker(self):
        from retained_fixture import Reason
        lane=Ledger(10)
        lane.deliver(0,lambda:True)
        lane.note_rejected_mark(0,Reason.MARK_HEADER_REJECTED)
        self.assertEqual(lane.marks,[])
        lane.mark(0,dict(page=lane.keys[0],doc="f"*32,n=1,w=890,h=615,dpr=1000))
        lane.wait_count(1,timeout=0)
        self.assertEqual(lane.marks,[0])

if __name__ == '__main__':
    unittest.main()
