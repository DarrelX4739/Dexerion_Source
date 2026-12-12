import json
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase

import active_switch_contract as c
import run_active_retained_repeat as r


def arms():
    out=[]
    for i,role in enumerate(r.ORDER):
        start=(i+1)*100_000_000_000
        end=start+c.WINDOW_NS
        # 6e6 increments of 100ns are 0.6 CPU seconds over 60 seconds (1%).
        ref=c.Reference(start-100,start,end,end+100,end+200,end+300,True)
        out.append(r.Arm(role,i,f"{i+1:032x}",ref,6_000_000+i*600_000,100_000_000+4096*i))
    return tuple(out)


class Repeat(TestCase):
    def test_normalization_and_mirrored_same_role_pair(self):
        row=r.admitted_view(arms())
        self.assertEqual(row["sameBrowserPairs"],3)
        self.assertEqual(row["switchesPerArm"],20)
        self.assertEqual(row["pairs"]["dexerion"]["ownedCpuMilliPercentagePointIntervals"],
                         [[999,1000],[1499,1500]])
        self.assertEqual(row["pairs"]["dexerion"]["privateResidentDisagreementBytes"],4096*5)
        self.assertFalse(row["observerOverheadMeasured"])
        self.assertTrue(row["comparativeScore"] is row["gpu"] is row["power"] is None)
        self.assertEqual(r.validate_projection(row),row)

    def test_missing_reordered_duplicate_or_overlap_holds_every_result(self):
        a=arms()
        for changed in (a[:5], a[1:]+a[:1], a[:1]+(a[1]._replace(ticket=a[0].ticket),)+a[2:],
                        a[:1]+(a[1]._replace(reference=a[0].reference),)+a[2:]):
            with self.assertRaises(c.Hold):
                r.admitted_view(changed)

    def test_rejects_bad_numeric_lifetime_types_and_resource_endpoint(self):
        a=arms()
        for changes in ({'cpu_ticks_100ns':True},{'resident_bytes':0},
                        {'reference':a[0].reference._replace(ram_start_ns=a[0].reference.end_right_ns+100_000_000)}):
            with self.assertRaises(c.Hold):
                r.admitted_view((a[0]._replace(**changes),)+a[1:])

    def test_project_will_not_bracket_bad_schema_or_export_partial(self):
        with TemporaryDirectory() as temp:
            p=Path(temp)/"test.json"
            a=r.admitted_view(arms())
            p.write_text(json.dumps(a))
            self.assertEqual(r.project(p,0),(a,0))
            self.assertEqual(r.project(p,1)[1],1)
            for bad in ('{"gpu":0,'+json.dumps(a)[1:],json.dumps({**a,"extra":"raw"}),"z"*8200):
                p.write_text(bad)
                self.assertEqual(r.project(p,0),(r.held(None),1))
            a["pairs"]["chrome"]["privateResidentDisagreementBytes"]+=1
            p.write_text(json.dumps(a))
            self.assertEqual(r.project(p,0)[1],1)

    def test_raises_if_qualification_callback_leaks_partial_data(self):
        def malformed(*a,private_resource_sink):
            private_resource_sink((arms()[0].reference,1,1024))
            return False
        with self.assertRaisesRegex(c.Hold,"stock_repeat_pair_incomplete"):
            r.run(None,{"dexerion":{}},clock=lambda:1,qualify=malformed)
