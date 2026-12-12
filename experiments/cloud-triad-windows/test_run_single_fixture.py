"""Offline gates only; no sockets, native launch, files or processes."""
from contextlib import contextmanager
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import run_single_fixture as s

URL="http://127.0.0.1:12345/retained-tabs/"+32*"a"+"/00"
REASON="gpu_no_local_nonsoftware_adapter"
M={"state":"not_measured","reason":REASON,"value":None}
P={"state":"not_measured","reason":"no_present_emi_device","value":None}
DATA={s.CPU_KEY:[812,813],s.RAM_KEY:44*2**20,s.PROC_KEY:5,"gpu":M,"power":P}
SPEC={"path":Path("/private/pinned.exe"),"version":"1.0.0"}
REPORT={**DATA,"afterWindowResidentImageFamilies":s.MISSING_ROLES}

class Test(unittest.TestCase):
    def test_routes_and_launch_has_no_external_url(self):
        for wrong in ((),[URL],(URL,URL),(URL[:-2]+"01",),(URL.replace("12345","99999"),),
                      (URL.replace("127.0.0.1","example.test"),),(URL+"?more",)):
            with self.assertRaises(s.core.Hold): s.validated_url(wrong)
        self.assertTrue(s.validated_url((URL,)))
        def validate(role,path,ver,ref,**mode):
            self.assertEqual(role,"dexerion")
            self.assertEqual(ref,URL.replace("retained-tabs","comparison-diagnostic")[:-3])
            self.assertEqual(mode,{"diagnose":True})
            return ["--user-data-dir=synthetic",ref]
        with patch.object(s.q.v6,"window_args",validate):
            self.assertEqual(s.launch_args("dexerion",Path("unused"),"1.0.0",(URL,)),
                             ["--user-data-dir=synthetic"])
        with patch.object(s.q.v6,"window_args",side_effect=lambda a,b,c,ref,**k:[URL,ref]):
            with self.assertRaises(s.core.Hold): s.launch_args("dexerion",Path("unused"),"1.0.0",(URL,))
    def test_owned_input_is_fixed_and_navigates_existing_tab(self):
        calls=[]
        job=SimpleNamespace(api=object(),assert_foreground=lambda h:calls.append(("owner",h)),
                           window=lambda timeout:18)
        native=SimpleNamespace(_keys=lambda a,p:calls.append(("keys",p)))
        k=s.SingleInput(native,job,18,(URL,),wait=lambda seconds:None)
        with self.assertRaises(s.core.Hold): k.endpoint_shortcuts(lambda:None)
        k.navigate()
        with self.assertRaises(s.core.Hold): k.navigate()
        k.endpoint_shortcuts(lambda:calls.append(("scene",None)))
        keys=[v for a,v in calls if a=="keys"]
        self.assertEqual([keys[i][1][0] for i in (0,3,4)],[0x4c,0x31,0x39])
        self.assertEqual(keys[1],tuple(x for ch in URL for x in ((0,ord(ch),4),(0,ord(ch),6))))
        self.assertEqual(keys[2],((0x0d,0,0),(0x0d,0,2)))
        self.assertEqual(sum(a=="scene" for a,_ in calls),2)
        self.assertEqual(sum(a=="owner" for a,_ in calls),12)
    def test_arm_no_optics_in_window_and_cleanup_before_receipt(self):
        events=[]
        class Job:
            api=None
            def __init__(self,*a): events.append("alloc")
            def __enter__(self): return self
            def __exit__(self,*a): events.append("scope-exit")
            def window(self,timeout): return 18
            def activate(self,*a,**k): events.append("activate")
            def assert_foreground(self,h): assert h==18
            def close(self,h): events.append("close")
            def cpu_sample(self): raise OSError("optional family observer unavailable")
        class Lab:
            def wait_count(self,n,timeout): assert n==1 and timeout==12
            def advance(self,stage): events.append(stage)
            def receipt(self):
                assert events[-1]=="scope-exit"
                return {"tabCount":1,"documentIdentityPreserved":False,
                    "noTimedFixtureActivations":True,"exactOneDeliveryPerTab":True}
        @contextmanager
        def server(scene,count):
            self.assertEqual(count,1)
            yield Lab(),(URL,)
        @contextmanager
        def temp(**kwargs):
            yield "/private/owned"
        def collect(j,h,**d):
            self.assertEqual(events[-1],"timed")
            events.append("cpu+ram")
            return DATA
        n=SimpleNamespace(OwnedJob=Job,_keys=lambda a,p:events.append("keys"))
        with patch.object(s,"retained_server",server),patch.object(s.tempfile,"TemporaryDirectory",temp),\
             patch.object(s.q.v6,"ensure_assets",lambda spec:None),patch.object(s,"launch_args",lambda *a:[]),\
             patch.object(s.q,"native_scene",lambda cb,*args:events.append("scene")):
            out=s.arm(n,"dexerion",SPEC,gpu=None,meter=None,wait=lambda a:None,collect=collect)
        self.assertEqual(out,REPORT)
        self.assertEqual(events[events.index("timed"):events.index("cpu+ram")+1],["timed","cpu+ram"])
        self.assertEqual(events.count("scene"),7)
        self.assertLess(events.index("done"),events.index("close"))
    def test_optional_role_failure_does_not_lose_cpu_or_ram(self):
        bad={**REPORT,"afterWindowResidentImageFamilies":{"path":"C:/secret","value":1}}
        self.assertEqual(s.check_row(bad),REPORT)
        self.assertNotIn("C:/secret",repr(s.check_row(bad)))
        with self.assertRaises(s.core.Hold): s.check_row({**bad,s.RAM_KEY:0})
    def test_optional_owned_families_separate_and_reconciled(self):
        class Job:
            pid=17
            birth=410
            def assert_foreground(self,h): pass
            def cpu_sample(self): return {"right_ns":1000}
            def memory_sample(self,private_image_sink):
                v={"before_ns":1002,"after_ns":1005,"private_working_set_bytes":36,"processes":2}
                rows=((17,410,410,11,20,True),(18,411,411,25,27,True))
                private_image_sink(17,410,(17,18),(17,18),rows,1007,v)
                return v
        fam=s.image_families("dexerion",Job(),7)
        self.assertEqual(fam["imageFamilies"]["root"],[1,11])
        self.assertEqual(fam["imageFamilies"]["pinnedImageChildren"],[1,25])
        self.assertEqual(fam["scope"],"separate_post_window_owned_image_families")
        self.assertNotIn("pid",repr(fam))
        broken={**fam,"privateWorkingSetBytes":37}
        self.assertEqual(s.check_row({**REPORT,"afterWindowResidentImageFamilies":broken}),REPORT)
    def test_mirrored_receipt_never_claims_tab_count_or_score(self):
        seen=[]
        def fake(n,r,sp,*,gpu,meter):
            self.assertIsInstance(gpu,s.f.UnavailableGpu)
            seen.append(r)
            return REPORT
        with patch.object(s.q.v6,"ensure_assets",lambda spec:None):
            d=s.run(None,{r:SPEC for r in s.f.ROLES},REASON,one=fake,make_meter=lambda:None,clock=lambda:0)
        self.assertEqual(seen,["dexerion","edge","chrome","chrome","edge","dexerion"])
        self.assertEqual(s.inspect_receipt(d,0),(d,0))
        self.assertIsNone(d["qualifiers"]["nativeTabCountVerified"])
        self.assertIsNone(d["comparativeScore"])
        self.assertEqual(s.inspect_receipt(d,1),(s.HOLD,1))
        for x in ({**d,"qualifiers":{**d["qualifiers"],"nativeTabCountVerified":1}},
                  {**d,"readings":{**d["readings"],"chrome":[REPORT]}},
                  {**d,"sequence":list(reversed(d["sequence"][1:]))}):
            with self.assertRaises(s.core.Hold): s.inspect_receipt(x,0)

if __name__=="__main__": unittest.main()
