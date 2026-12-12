from gpu_dxcore_admission import *

import unittest
H=Host("a"*32,(5,25),(5,25),2000,True,True,True,True,True,True,1_000_000,
       (0,10_000,0),0,((0,"3D"),(2,"Copy")))
rows=((17,2,0,100,100,0,True),(18,3,0,100,100,1,True),
      (17,2,2,100,100,0,True),(18,3,2,100,100,1,True))
A=Snap(H.ticket,H.luid,100,100,2,((17,2),(18,3)),rows,True)
D=60_000_000_000
B=A._replace(cpu_l=100+D,cpu_r=100+D,rows=tuple(
    (p,b,n,l+D,r+D,v+d,True) for (p,b,n,l,r,v,_),d in zip(
    rows,(12_000_000,6_000_000,18_000_000,0))))
class Check(unittest.TestCase):
    def bad(self,why,h=H,a=A,b=B):
        with self.assertRaisesRegex(Hold,why): reduce(h,a,b)
    def test_output(self):
        v=reduce(H,A,B)
        self.assertEqual(v["engines"],[
          {"engine":1,"class":"3D","coveredProcesses":2,
           "activeUsBounds":[12_000_000,18_000_000],"engineMilliPercentBounds":[20000,30000]},
          {"engine":2,"class":"Copy","coveredProcesses":2,
           "activeUsBounds":[18_000_000,18_000_000],"engineMilliPercentBounds":[30000,30000]} ])
        self.assertIsNone(v["gpuTotal"]); self.assertIsNone(v["power"])
    def test_hardware(self):
        self.bad("HARDWARE",h=H._replace(wddm=1300))
        self.bad("HARDWARE",h=H._replace(known_hardware=False))
        self.bad("HARDWARE",h=H._replace(warp_negative=False))
        self.bad("HARDWARE",h=H._replace(control_luid=(1,1)))
        self.bad("HARDWARE",h=H._replace(one_physical=False))
    def test_timing_and_control(self):
        self.bad("TIMED_CONTROL",h=H._replace(control_intervals_us=(20000,10000,0)))
        self.bad("TIMED_CONTROL",h=H._replace(driver_bound_ns=11_000_000))
        self.bad("WRONG_WINDOW",b=B._replace(cpu_l=B.cpu_l-100,cpu_r=B.cpu_r-100))
    def test_engine_map(self):
        self.bad("ENGINE_MAP",h=H._replace(engines=((0,"3D"),(0,"Copy"))))
    def test_failed_or_missing_aux(self):
        self.bad("COVERAGE",b=B._replace(rows=B.rows[:-1]))
        self.bad("ROW_NOT_VERIFIED",b=B._replace(rows=B.rows[:-1]+(B.rows[0],)))
        self.bad("ROW_NOT_VERIFIED",b=B._replace(rows=(B.rows[0][:-1]+(False,),)+B.rows[1:]))
    def test_identity_churn(self):
        self.bad("SCOPE",b=B._replace(luid=(5,27)))
        self.bad("GENERATION_CHURN",b=B._replace(lifetime_count=3))
        self.bad("GENERATION_CHURN",b=B._replace(expected_generations=((17,5),(18,3)),
         rows=tuple((p,5 if p==17 else g,n,l,r,v,ok) for p,g,n,l,r,v,ok in B.rows)))
    def test_stale_zero_and_counter_reset(self):
        self.bad("NO_POSITIVE",b=B._replace(rows=tuple(row[:5]+(a[5],True)
                           for row,a in zip(B.rows,A.rows))))
        self.bad("RESET_OR_RANGE",b=B._replace(rows=(B.rows[0][:5]+(61_000_000,True),)+B.rows[1:]))
        self.bad("RESET_OR_RANGE",b=B._replace(rows=(B.rows[0],B.rows[1][:5]+(0,True))+B.rows[2:]))
    def test_quantization_edges(self):
        v=reduce(H._replace(driver_bound_ns=1000),A,B)["engines"][0]
        self.assertEqual(v["activeUsBounds"],[11_999_998,18_000_004])
        self.bad("ROW_NOT_VERIFIED",
             b=B._replace(rows=(B.rows[0][:4]+(B.rows[0][4]+51_000_000,)+B.rows[0][5:],)+B.rows[1:]))
if __name__=="__main__": unittest.main()
