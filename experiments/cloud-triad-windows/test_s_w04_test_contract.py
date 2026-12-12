"""Synthetic closed W04 pairs; no launch, custody scan, or historical promotion."""
from dataclasses import replace
from fractions import Fraction
import unittest
import retained_exploratory_score as old
import s_w04_test_contract as q


def plan():
    u=q.StageSeal("50000000001",q.SOURCE,q.TREE,"a"*64,"b"*64,"c"*64,
                  q.EDGE_EXE,q.EDGE_DLL,q.EDGE_VERSION,True)
    return q.Plan(u,"50000000002","d"*32,old.HOST,old.WORKLOAD,True,True,True)


def arm(p,role,ordinal,cpu,ram):
    exe=("1.0.0",p.seal.s_exe,p.seal.s_asar) if role==q.S else (q.EDGE_VERSION,q.EDGE_EXE,q.EDGE_DLL)
    row=old.Arm(p.guest,role,exe,ordinal,f"{ordinal*2+1:032x}",f"{ordinal*2+2:032x}",
                p.workload,True,True,True,True,True,True,
                60_000_000_000,60_000_000_000,int(cpu*6_000_000),ram*old.MIB)
    return q.Sample(p.seal.runtime_sha,p.run,row)


def fixture(p,changes=None):
    changes=changes or {}
    return tuple(tuple(arm(p,r,2*k+j,*changes.get(2*k+j,((1,140) if r==q.S else (4,900))))
                       for j,r in enumerate(pair)) for k,pair in enumerate(q.SCHEDULE))


def swap(xs,i,j,item):
    copy=list(xs[i]);copy[j]=item
    return xs[:i]+(tuple(copy),)+xs[i+1:]


class SQuietTestContract(unittest.TestCase):
    def test_four_counterbalanced_pairs_in_one_complete_sixteen_arm_order(self):
        p=plan()
        data=fixture(p)
        self.assertEqual(q.AB,((q.S,q.E),(q.E,q.S),(q.E,q.S),(q.S,q.E)))
        self.assertEqual(sum(map(len,data)),16)
        out=q.evaluate(p,data)
        self.assertEqual((out["matchedPairs"],out["sameBuildPairsPerRole"]),(4,2))
        self.assertIsNone(out["score"])
        self.assertIs(out["nativeVerified"],False)
        self.assertEqual(out["state"],"dry-contract-only")
        self.assertEqual((out["gpu"],out["energy"]),("held_unmeasured","held_unmeasured"))
        cpu=out["measurements"]["cpuPercentagePointsOfOneCore"]
        self.assertEqual(cpu["guard"],Fraction(1,5))
        self.assertEqual(cpu["lowerBoundReductionBasisPoints"],7000)
        self.assertEqual(cpu["target20Percent"],"supported_for_this_metric")

    def test_full_pre_post_drift_can_swamp_both_adjacent_pairs(self):
        p=plan()
        out=q.evaluate(p,fixture(p,{14:(4.5,800),15:(4.5,800)}))
        cpu=out["measurements"]["cpuPercentagePointsOfOneCore"]
        ram=out["measurements"]["privateResidentBytesAtEndpoint"]
        self.assertGreater(cpu["guard"],Fraction(7,2))
        self.assertEqual(cpu["direction"],"unresolved")
        self.assertEqual(ram["target20Percent"],"not_established")

    def test_near_zero_edge_suppresses_cpu_percent_not_absolute_or_ram(self):
        p=plan()
        changes={i:(Fraction(0),140) if r==q.S else (Fraction(3,10),900)
                 for i,r in enumerate(r for pair in q.SCHEDULE for r in pair)}
        out=q.evaluate(p,fixture(p,changes))["measurements"]
        cpu=out["cpuPercentagePointsOfOneCore"]
        ram=out["privateResidentBytesAtEndpoint"]
        self.assertEqual(cpu["direction"],"s_lower_all_four")
        self.assertGreater(cpu["edgeMinusSAbsoluteRangeWithGuard"][0],0)
        self.assertIsNone(cpu["lowerBoundReductionBasisPoints"])
        self.assertEqual(cpu["percentageSuppression"],"edge_baseline_inside_20percent_noise_resolution")
        self.assertEqual(ram["target20Percent"],"supported_for_this_metric")

    def test_zero_edge_cpu_never_divides(self):
        p=plan()
        data=fixture(p,{i:(0,900) for i,r in enumerate(r for pair in q.SCHEDULE for r in pair) if r==q.E})
        out=q.evaluate(p,data)
        self.assertIsNone(out["measurements"]["cpuPercentagePointsOfOneCore"]["lowerBoundReductionBasisPoints"])

    def test_cpu_threshold_equality_is_conservative_and_ram_is_independent(self):
        p=plan()
        data=fixture(p,{4:(3,905),7:(3,905),9:(3,905),10:(3,905)})
        out=q.evaluate(p,data)["measurements"]
        self.assertEqual(out["cpuPercentagePointsOfOneCore"]["lowerBoundReductionBasisPoints"],2000)
        self.assertEqual(out["cpuPercentagePointsOfOneCore"]["target20Percent"],"supported_for_this_metric")
        self.assertEqual(out["privateResidentBytesAtEndpoint"]["direction"],"s_higher_all_four")
        self.assertEqual(out["privateResidentBytesAtEndpoint"]["target20Percent"],"not_established")

    def test_reversal_or_guard_overlap_not_hidden_by_favorable_median(self):
        p=plan()
        out=q.evaluate(p,fixture(p,{10:(4.2,899)}))["measurements"]
        for metric in out.values():
            self.assertEqual(metric["direction"],"unresolved")
            self.assertIsNone(metric["lowerBoundReductionBasisPoints"])

    def test_missing_extra_wrong_order_reused_profile_or_failed_view_holds(self):
        p=plan();data=fixture(p)
        replay=replace(data[-1][-1],raw=data[-1][-1].raw._replace(freshProfile=data[0][0].raw.ownedJob))
        false=replace(data[-1][-1],raw=data[-1][-1].raw._replace(exactNativeFixtureBeforeAfter=False))
        for changes in (data[:-1],data+data[:1],data[:3]+(data[3][::-1],)+data[4:],
                        swap(data,7,1,replay),swap(data,7,1,false)):
            out=q.evaluate(p,changes)
            self.assertEqual(out["state"],"hold")
            self.assertIsNone(out["measurements"])

    def test_old_stock_projects_and_old_stage_runtime_cannot_be_reused(self):
        p=plan();data=fixture(p)
        old_arm=replace(data[0][0],raw=data[0][0].raw._replace(binary=old.STOCK["dexerion"]))
        historic_summary={"lane":old.OUTPUT_LANE,"retainedTabs":10,"run":q.OLD_STOCK_RUN,
                          "status":"exploratory_only","gpu":None,"power":None}
        for pp,dd in (
            (replace(p,seal=replace(p.seal,source=old.SOURCE,tree=old.SOURCE_TREE)), data),
            (replace(p,seal=replace(p.seal,stage_run=q.OLD_STOCK_RUN)), data),
            (replace(p,run=p.seal.stage_run), data),
            (replace(p,independent_runtime_reproduced=False), data),
            (p,swap(data,0,0,old_arm)), (p,swap(data,0,0,historic_summary)),
            (p,swap(data,0,0,replace(data[0][0],runtime_sha="1"*64))),
        ):
            result=q.evaluate(pp,dd)
            self.assertEqual(result["state"],"hold")
            self.assertIsNone(result["measurements"])
