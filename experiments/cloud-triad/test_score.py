import copy
import unittest
from score import ROLES, ORDER, AA_PAIRS, LANE, Hold, score

F="1"*64
IDS={k:str(i+2)*64 for i,k in enumerate(ROLES)}
def data():
    ls=[]
    def row(b,s,role):
        return {"block":b,"slot":s,"role":role,"asset":IDS[role],"fixture":F,
             "lane":LANE,"admitted":True,"seconds":10.005,"cpu_one_core_pct":{"dexerion":2.,"edge":3.,"chrome":5.}[role],
             "private_resident_mib":{"dexerion":100,"edge":100.1,"chrome":125}[role],"gpu":None,"output_fingerprint":"a"*64}
    for i,order in enumerate([(r,r) for _ in range(AA_PAIRS) for r in ROLES]+list(ORDER)):
        ls.extend(row(i,s,r) for s,r in enumerate(order))
    return ls
def go(ar): return score(ar,fixture_sha256=F,seconds=10,identities=IDS)
class ScoreTests(unittest.TestCase):
    def test_good(self):
        a=go(data())
        self.assertIsNone(a["gpu"]); self.assertIsNone(a["joint_cpu_gpu_ram"])
        self.assertEqual(a["comparisons"]["edge"]["private_resident_mib"]["comparison"],"not-resolved")
        self.assertEqual(a["comparisons"]["chrome"]["cpu_one_core_pct"]["comparison"],"lower-beyond-observed-aa")
    def test_unstable_control(self):
        x=data(); x[0]["cpu_one_core_pct"]+=7
        self.assertEqual(go(x)["comparisons"]["chrome"]["cpu_one_core_pct"]["comparison"],"not-resolved")
    def test_reject(self):
        for k,v in [("gpu",0),("admitted",False),("seconds",9.999),("seconds",40),
                    ("output_fingerprint","b"*64),("fixture","f"*64),("asset","d"*64),
                    ("cpu_one_core_pct",float("nan")),("private_resident_mib",0),("lane","windows")]:
            with self.subTest(k=k):
                x=data(); x[0][k]=v
                with self.assertRaises(Hold): go(x)
    def test_missing_duplicate_and_wrong_order(self):
        ls=data()
        for x in (ls[:-1],ls+[copy.deepcopy(ls[-1])],ls+[dict(ls[0],block=999)], [dict(ls[0],role="edge",asset=IDS["edge"])]+ls[1:]):
            with self.assertRaises(Hold): go(x)
if __name__=="__main__": unittest.main()
