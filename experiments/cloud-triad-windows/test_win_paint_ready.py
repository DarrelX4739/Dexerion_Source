"""Exact loopback and JS event-lifetime fixtures; no desktop or browser."""
import base64
import hashlib
import http.client
import json
import shutil
import subprocess
import unittest
from unittest.mock import patch
from urllib.parse import urlsplit

import visual_preflight
import win_paint_ready as ready

RAW={"w":1100,"h":700,"s":1000,"state":"visible","colors":15,"bounds":15,
     "titleExact":True,"raf2":True}


class Gate(unittest.TestCase):
    def test_only_one_completed_nonce_get_and_one_exact_csp_bound_beacon(self):
        with ready.paint_ready_server() as server:
            self.assertEqual(set(server),{"url","successfulGets","delivery","beacon"})
            address=urlsplit(server["url"])
            self.assertEqual(address.hostname,"127.0.0.1")
            self.assertRegex(address.path,r"^/paint-ready-benchmark/[0-9a-f]{32}$")
            post=address.path+"/receipt"
            origin="http://"+address.netloc
            headers={"Origin":origin,"Content-Type":"application/json"}
            def req(method,path,data=None,h=None):
                conn=http.client.HTTPConnection(address.hostname,address.port,timeout=3)
                try:
                    conn.request(method,path,data,h or {})
                    r=conn.getresponse()
                    return r.status,r.getheader("Content-Security-Policy"),r.read()
                finally:
                    conn.close()
            payload=json.dumps(RAW).encode("ascii")
            self.assertIsNone(server["beacon"]())
            self.assertEqual(req("POST",post,payload,headers)[0],409)
            self.assertEqual(req("GET",address.path+"1")[0],404)
            self.assertEqual(req("GET",address.path,h={"Host":"localhost"})[0],404)
            self.assertEqual(server["successfulGets"](),0)
            self.assertFalse(server["delivery"].is_set())
            status,policy,data=req("GET",address.path)
            self.assertTrue(server["delivery"].wait(.5))
            self.assertEqual(status,200)
            scene,tail=data.split(b"<script>")
            self.assertEqual(scene,visual_preflight.scene_html())
            self.assertEqual(hashlib.sha256(scene).hexdigest(),
                             "2cf3f602d50d5ca8527db2df5da20d2d0925d1f2ce4e3d51aa79250090bcf887")
            script=tail.split(b"</script>")[0]
            signed=base64.b64encode(hashlib.sha256(script).digest()).decode()
            self.assertIn(f"script-src 'sha256-{signed}'",policy)
            self.assertEqual(server["successfulGets"](),1)
            self.assertEqual(req("GET",address.path)[0],409)
            self.assertEqual(req("POST",post,payload,{**headers,"Origin":"http://example.test"})[0],400)
            self.assertEqual(req("POST",post,b"x"*513,headers)[0],400)
            self.assertEqual(req("POST",post,b'{"w":42}',headers)[0],400)
            self.assertEqual(req("POST",post,payload,headers)[0],204)
            self.assertEqual(server["beacon"]()["cssViewport"],[1100,700])
            self.assertIs(server["beacon"]()["twoAnimationFrames"],True)
            self.assertEqual(req("POST",post,payload,headers)[0],409)
            self.assertEqual(server["successfulGets"](),1)

    def test_prelaunch_epoch_expires_before_get(self):
        with patch.object(ready,"DELIVERY_WAIT",0),ready.paint_ready_server() as server:
            address=urlsplit(server["url"])
            conn=http.client.HTTPConnection(address.hostname,address.port,timeout=3)
            try:
                conn.request("GET",address.path)
                self.assertEqual(conn.getresponse().status,404)
                self.assertEqual(server["successfulGets"](),0)
                self.assertIsNone(server["beacon"]())
            finally:
                conn.close()

    def test_upstream_script_anchor_changes_fail_closed(self):
        with patch("diagnostic_fixture._script",return_value="bad lifecycle"):
            with self.assertRaisesRegex(ValueError,"lifecycle anchor unavailable"):
                ready._script("/test")

    @unittest.skipUnless(shutil.which("node"),"Node unavailable; JS lifetime simulation not run")
    def test_exact_generated_js_cancels_all_pending_hooks_before_one_post(self):
        js=r'''
const fs=require('node:fs'), vm=require('node:vm'), assert=require('node:assert/strict');
const payload=fs.readFileSync(0,'utf8');
const colors=['rgb(217, 23, 81)','rgb(55, 216, 154)','rgb(241, 182, 56)','rgb(86, 105, 237)'];
for (const real of [true,false]) {
  const timers=new Map(), raf=new Map(), posts=[];
  const tiles=colors.map((color,i)=>({color,getBoundingClientRect:()=>({x:(i&1)?1080:12,y:(i&2)?680:12,width:8,height:8})}));
  let id=0;
  const window={innerWidth:1100,innerHeight:700,devicePixelRatio:1,
    setTimeout:(f,d)=>{assert.equal(d,1550);timers.set(++id,f);return id;},
    clearTimeout:i=>timers.delete(i)};
  vm.runInNewContext(payload,{window,document:{readyState:'complete',visibilityState:'visible',
    title:'Dexerion comparison: static viewport v1',querySelectorAll:()=>tiles},
    getComputedStyle:t=>({backgroundColor:t.color}),
    requestAnimationFrame:f=>{raf.set(++id,f);return id;},cancelAnimationFrame:i=>raf.delete(i),
    fetch:async(path,opts)=>{
      assert.equal(timers.size,0);
      assert.equal(raf.size,0);
      assert.equal(path,'/paint-ready-benchmark/test/receipt');
      assert.equal(opts.credentials,'omit');
      posts.push(JSON.parse(opts.body));
    }});
  function next(queue){const [i,fn]=queue.entries().next().value;queue.delete(i);fn();}
  assert.equal(timers.size,1);
  assert.equal(raf.size,1);
  if(real){next(raf);assert.equal(posts.length,0);next(raf);} else next(timers);
  assert.equal(posts.length,1);
  assert.equal(posts[0].raf2,real);
  assert.equal(posts[0].w,1100);
  assert.equal(posts[0].bounds,15);
  assert.equal(posts[0].colors,15);
  assert.equal(timers.size,0);
  assert.equal(raf.size,0);
}
'''
        script=ready._script("/paint-ready-benchmark/test/receipt")
        r=subprocess.run([shutil.which("node"),"-e",js],input=script,text=True,capture_output=True,timeout=8)
        self.assertEqual(r.returncode,0,r.stderr)


if __name__=="__main__":
    unittest.main()
