from fractions import Fraction
import json
import unittest

from retained_exploratory_score import (
    Arm, HOST, Hold, LATIN, MIB, MIN_NS, Plan, SOURCE, SOURCE_TREE, STOCK, WORKLOAD,
    cpu_limits, project_exploratory, sequence, upward_guard,
)


def token(value):
    return f'{value:032x}'


def plan(*, axis="forward", matched=1, aa=1):
    return Plan(token(1), HOST, SOURCE, SOURCE_TREE, WORKLOAD, axis, aa, matched,
                True, True, True, True)


def ticks(cpu_pp):
    return int(Fraction(str(cpu_pp)) * MIN_NS / 10_000)


def fixture(p, aa_override=None, match_override=None):
    aa_override = aa_override or {}
    match_override = match_override or {}
    default = {"dexerion":(1,240), "edge":(3,270), "chrome":(4,280)}
    occurrence = {}
    arms = []
    for i, (phase, role) in enumerate(sequence(p)):
        k = (phase, role)
        off = occurrence[k] = occurrence.get(k,-1)+1
        a, m = (aa_override.get((phase,role,off), default[role]) if phase.startswith("aa")
                else match_override.get(k, default[role]))
        arms.append(Arm(p.runner, role, STOCK[role], i, token(i*3+100), token(i*3+101),
                        WORKLOAD, True, True, True, True, True, True, MIN_NS, MIN_NS,
                        ticks(a), m*MIB))
    return tuple(arms)


class ExploratoryTest(unittest.TestCase):
    def test_single_block_lower_profile_and_no_projection_leaks(self):
        p = plan()
        rows = fixture(p)
        r = project_exploratory(p, rows)
        self.assertEqual(r["status"],"exploratory_only")
        self.assertFalse(r["completeLatinCycle"])
        self.assertEqual(r["matchedBlocks"],1)
        self.assertEqual(r["sameHostAAPairsPerBrowser"],1)
        self.assertEqual(r["median"]["dexerion"],{"cpuPctOneLogicalCore":1.0,"privateWorkingSetMiB":240.0})
        self.assertEqual(r["against"]["edge"],{"jointDirection":"dexerion_lower_both_every_block",
                        "cpuGuardPercentagePoints":0.2, "privateWorkingSetGuardMiB":4.0})
        self.assertIsNone(r["gpu"])
        self.assertIsNone(r["power"])
        s = json.dumps(r)
        for private in (p.runner,rows[0].freshProfile,rows[0].ownedJob,SOURCE, str(MIN_NS),
                        "timestamps", "path", "delta_sequence", "raw", "cpu_samples"):
            self.assertNotIn(private,s)

    def test_sequences_are_fixed_and_balanced_only_on_three(self):
        p = plan(axis="reverse", matched=3, aa=2)
        s = sequence(p)
        self.assertEqual(s[:6],tuple(("aa0", role) for role in LATIN["reverse"][0] for _ in range(2)))
        self.assertEqual(s[6:15],tuple((f"match{i}",role) for i, block in enumerate(LATIN["reverse"])
                                       for role in block))
        self.assertEqual(s[-6:],tuple(("aa1",role) for role in LATIN["reverse"][1] for _ in range(2)))
        self.assertTrue(project_exploratory(p, fixture(p))["completeLatinCycle"])

    def test_two_block_medians_have_exact_even_sampling(self):
        p = plan(matched=2)
        r = project_exploratory(p, fixture(p, match_override={("match1","dexerion"):(2,241)}))
        self.assertEqual(r["median"]["dexerion"],{"cpuPctOneLogicalCore":1.5,"privateWorkingSetMiB":240.5})
        self.assertFalse(r["completeLatinCycle"])

    def test_mixed_or_below_noise_never_joint(self):
        p = plan(matched=2)
        for case in ({("match1","dexerion"):(1,269)},   # RAM guard unresolved
                     {("match1","dexerion"):(4,240)},   # opposite CPU
                     {("match1","dexerion"):(1,280)},   # opposite RAM
                     {("match1","dexerion"):(2.8,240)}, # equal to CPU guard at microtick precision
                     {("match1","dexerion"):(1,266)}):  # equal to RAM guard
            with self.subTest(case=case):
                r = project_exploratory(p, fixture(p, match_override=case))
                self.assertEqual(r["against"]["edge"]["jointDirection"],"joint_direction_unresolved")

    def test_both_higher_is_reported_but_only_if_every_block(self):
        p = plan(matched=3)
        custom = {(f"match{i}","dexerion"):(5,320) for i in range(3)}
        r = project_exploratory(p, fixture(p,match_override=custom))
        self.assertEqual(r["against"]["edge"]["jointDirection"],"dexerion_higher_both_every_block")

    def test_observed_aa_noise_sums_exact_arms_and_post_round_counts(self):
        p = plan(aa=2)
        r = project_exploratory(p, fixture(p, aa_override={
            ("aa1","dexerion",1):(3,275), ("aa1","edge",1):(4,270)}))
        self.assertEqual(r["against"]["edge"]["cpuGuardPercentagePoints"],3)
        self.assertEqual(r["against"]["edge"]["privateWorkingSetGuardMiB"],37)
        self.assertEqual(r["against"]["edge"]["jointDirection"],"joint_direction_unresolved")

    def test_late_level_shift_is_kept_even_with_identical_adjacent_pairs(self):
        p = plan(matched=3,aa=2)
        r = project_exploratory(p, fixture(p, aa_override={
            ("aa1","dexerion",offset):(4,279) for offset in range(2)}))
        self.assertGreaterEqual(r["against"]["edge"]["cpuGuardPercentagePoints"],3)
        self.assertGreaterEqual(r["against"]["edge"]["privateWorkingSetGuardMiB"],41)
        self.assertEqual(r["against"]["edge"]["jointDirection"],"joint_direction_unresolved")

    def test_bracket_uncertainty_uses_worst_case_and_upward_guard(self):
        p = plan()
        arms = list(fixture(p, match_override={("match0","dexerion"):(20,240),
                                             ("match0","edge"):(20.24,270)}))
        i = next(i for i,row in enumerate(arms) if sequence(p)[i]==("match0","edge"))
        arms[i] = arms[i]._replace(upper_ns=MIN_NS+500_000_000)
        v = cpu_limits(arms[i])
        self.assertAlmostEqual(float(v[0]),20.24*60/60.5,places=6)
        self.assertEqual(project_exploratory(p,tuple(arms))["against"]["edge"]["jointDirection"],
                         "joint_direction_unresolved")
        self.assertEqual(upward_guard(Fraction(200001,1000000),3),0.201)

    def test_no_optional_missing_held_or_partial_arms(self):
        p = plan()
        rows = fixture(p)
        with self.assertRaisesRegex(Hold,"^matched_plan_incomplete$"):
            project_exploratory(p,rows[1:])
        for field in ("identityAndOwnership","exactTenDocumentsAndOrder","exactNativeFixtureBeforeAfter",
                      "noInputAndNoFixtureEventsTimed","completeLinearJobCleanup","cpuAndRamGatePassed"):
            with self.subTest(field=field), self.assertRaisesRegex(Hold,"^arm_identity_or_admission_unverified$"):
                project_exploratory(p,(rows[0]._replace(**{field:False}),*rows[1:]))

    def test_mismatched_runner_shape_and_fresh_profile_never_project(self):
        p = plan()
        rows = fixture(p)
        for updates in ({"runner":token(90)},{"shape":("external-link",1)},
                        {"binary":("9.9.9","a"*64,None)},{"ordinal":90},
                        {"freshProfile":rows[1].ownedJob},{"ownedJob":rows[1].ownedJob}):
            with self.subTest(updates=updates), self.assertRaises(Hold):
                project_exploratory(p,(rows[0]._replace(**updates),*rows[1:]))

    def test_out_of_bound_and_number_types_are_held(self):
        p = plan();r=fixture(p)
        for updates in ({"lower_ns":MIN_NS-1},{"upper_ns":60_500_000_001},
                        {"private_ws_bytes":0},{"ticks_100ns":False},{"ticks_100ns":-1},
                        {"ticks_100ns":10**16},{"private_ws_bytes":2**47}):
            with self.subTest(updates=updates), self.assertRaisesRegex(Hold,"^arm_metrics_outside_bounds$"):
                project_exploratory(p,(r[0]._replace(**updates),*r[1:]))

    def test_wrong_plans_denied_without_sensitive_echo(self):
        p = plan();r=fixture(p)
        for updates in ({"qualificationMatched":False},{"image":("new-host","token")},
                        {"declaredBeforeMeasurement":False},{"pinnedStockAndOrdinarySettings":False},
                        {"tree":"not-stock"},{"axis":"secret path"},{"matchedBlocks":4},
                        {"calibrationRounds":0}):
            with self.subTest(updates=updates), self.assertRaisesRegex(Hold,"^same_host_plan_unverified$"):
                project_exploratory(p._replace(**updates),r)


if __name__ == "__main__":
    unittest.main()
