from hashlib import sha256
import json
import unittest
from http.client import HTTPConnection
from time import perf_counter_ns
from urllib.parse import urlsplit

import visual_preflight

from active_retained_fixture import ActiveLedger, Hold, Reason, active_mark, active_retained_server

def fields(lab, i, n, **changes):
    return {'page':lab.keys[i],'doc':sha256(str(i).encode()).hexdigest()[:32],
            'n':n,'w':890,'h':615,'dpr':1000,**changes}

def timed():
    now = [100]
    l = ActiveLedger(clock=lambda: now[0])
    for i in range(10):
        l.deliver(i,lambda:True)
        l.mark(i, fields(l,i,1))
    l.advance("pre")
    for i in range(10):
        l.mark(i,fields(l,i,2))
    l.advance("timed")
    return l, now

class ActiveCases(unittest.TestCase):
    def one(self,l,now,i):
        now[0] += 1000
        deadline=now[0]+10
        l.arm_step(i,now[0],deadline)
        l.mark(i%10,fields(l,i%10,3+i//10))
        self.assertEqual(l.finish_step(deadline),now[0])

    def test_two_wraps_and_lifecycle(self):
        l,now=timed()
        for i in range(20):
            self.one(l,now,i)
        l.advance("post")
        for i in range(10):
            l.mark(i,fields(l,i,5))
        l.advance("done")
        self.assertEqual(l.receipt(),{"tabCount":10,"documentIdentityPreserved":True,
                                     "exactOneDeliveryPerTab":True,"activeSwitches":20})

    def test_wrong_document_or_dpr(self):
        for diff,reason in (({'doc':'0'*32},Reason.DOCUMENT_CHANGED),
                            ({'dpr':1100},Reason.CSS_GEOMETRY_CHANGED)):
            l,_=timed()
            l.arm_step(0,90,110)
            with self.assertRaises(Hold) as err:
                l.mark(0,fields(l,0,3,**diff))
            self.assertEqual(err.exception.reason,reason)

    def test_wrong_tab_and_extra_ack(self):
        l,_=timed()
        l.arm_step(0,99,101)
        with self.assertRaises(Hold) as wrong:
            l.mark(1,fields(l,1,3))
        self.assertEqual(wrong.exception.reason,Reason.ACTIVATION_WRONG_PAGE)
        l,_=timed()
        l.arm_step(0,99,101)
        l.mark(0,fields(l,0,3))
        with self.assertRaises(Hold) as extra:
            l.mark(0,fields(l,0,3))
        self.assertEqual(extra.exception.reason,Reason.ACTIVATION_IN_WINDOW)

    def test_early_or_late_or_missing(self):
        for stamp in (99,121):
            l,now=timed()
            l.arm_step(0,100,120)
            now[0]=stamp
            with self.assertRaises(Hold) as err:
                l.mark(0,fields(l,0,3))
            self.assertEqual(err.exception.reason,Reason.ACTIVATION_OUT_OF_ORDER)
        l,now=timed()
        l.arm_step(0,100,120)
        now[0]=121
        with self.assertRaises(Hold) as missing:
            l.finish_step(120)
        self.assertEqual(missing.exception.reason,Reason.ACTIVATION_MISSING)

    def test_unexpected_reload_or_partial_never_admitted(self):
        l,_=timed()
        with self.assertRaises(Hold) as reload:
            l.deliver(0,lambda:True)
        self.assertEqual(reload.exception.reason,Reason.FETCH_IN_WINDOW)
        l,now=timed()
        for i in range(19):
            self.one(l,now,i)
        with self.assertRaises(Hold) as partial:
            l.advance("post")
        self.assertEqual(partial.exception.reason,Reason.ACTIVATION_INCOMPLETE)

    def test_actual_loopback_wire_preserves_csp_and_per_arm_document_identity(self):
        with active_retained_server(visual_preflight.scene_html()) as (lab, urls):
            first=urlsplit(urls[0])
            def request(i, method, marker=None, *, path_extra="", origin=None):
                u = urlsplit(urls[i])
                assert u.netloc == first.netloc and u.hostname == "127.0.0.1"
                c = HTTPConnection(u.hostname,u.port, timeout=2)
                try:
                    headers = {} if method == "GET" else {
                        "Content-Type":"application/json",
                        "Origin":f"http://{u.netloc}" if origin is None else origin}
                    c.request(method,u.path+("/mark" if method=="POST" else "")+path_extra,
                              body=None if marker is None else json.dumps(marker).encode(),headers=headers)
                    response=c.getresponse()
                    return response.status,dict(response.getheaders()),response.read()
                finally:
                    c.close()
            self.assertEqual(request(0,"GET",path_extra="x")[0],404)
            for i in range(10):
                status, headers, body=request(i,"GET")
                self.assertEqual(status,200)
                self.assertIn("connect-src 'self'",headers["Content-Security-Policy"])
                self.assertIn("sha256-",headers["Content-Security-Policy"])
                self.assertTrue(body.startswith(b"<!doctype"))
                if i==0:
                    self.assertEqual(request(0,"POST",fields(lab,0,1),
                                             origin="http://not-fixture.invalid")[0],400)
                self.assertEqual(request(i,"POST",fields(lab,i,1))[0],204)
            lab.advance("pre")
            for i in range(10):
                self.assertEqual(request(i,"POST",fields(lab,i,2))[0],204)
            lab.advance("timed")
            for i in range(20):
                now=perf_counter_ns()
                deadline=now+2_000_000_000
                lab.arm_step(i,now,deadline)
                ix=i%10
                self.assertEqual(request(ix,"POST",fields(lab,ix,3+i//10))[0],204)
                self.assertGreaterEqual(lab.finish_step(deadline),now)
            lab.advance("post")
            for i in range(10):
                self.assertEqual(request(i,"POST",fields(lab,i,5))[0],204)
            lab.advance("done")
            self.assertEqual(lab.receipt()["activeSwitches"],20)

    def test_extended_marker_type_and_duplicate_gate(self):
        l,_=timed()
        canonical=json.dumps(fields(l,0,5)).encode()
        self.assertEqual(active_mark(canonical)['n'],5)
        for bad in (canonical.replace(b'"n": 5',b'"n": true'),
                    canonical.replace(b'"n": 5',b'"n": 6'),
                    canonical.replace(b'"n": 5',b'"n": 2, "n": 5'),
                    canonical+b' '*MARK_LIMIT):
            with self.assertRaises(ValueError):
                active_mark(bad)

MARK_LIMIT=257
if __name__ == '__main__': unittest.main()
