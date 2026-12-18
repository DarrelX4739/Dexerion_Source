# Offline test-only oracle for Windows Job lifetime qualification.
# All time values except perf-counter query timing are Windows 100 ns ticks.
from dataclasses import dataclass
import unittest

class Hold(Exception):
    pass

def require(ok, label):
    if not ok:
        raise Hold(label)

def ticks(value):
    return type(value) is int and 0 <= value < (1 << 63)

@dataclass(frozen=True)
class Life:
    pid: int
    born: int
    exited: int
    user_before: int
    kernel_before: int
    user_after: int
    kernel_after: int
    recorded_member: bool
    exit_code: int

    def cpu(self):
        require(type(self.pid) is int and self.pid > 0 and
                ticks(self.born) and ticks(self.exited) and 0 < self.born < self.exited,
                "invalid_process_generation")
        require(type(self.exit_code) is int and self.exit_code == 0,
                "owned_control_not_cleanly_exited")
        require(all(map(ticks, (self.user_before, self.kernel_before,
                               self.user_after, self.kernel_after))) and
                self.user_after >= self.user_before and self.kernel_after >= self.kernel_before,
                "invalid_process_cpu")
        return self.user_after-self.user_before+self.kernel_after-self.kernel_before

@dataclass(frozen=True)
class Accounting:
    user: int
    kernel: int
    total: int
    active: int

def qualify(before, after, root, child, outside, setup_cpu_bracket):
    require(all(ticks(value) for snap in (before, after)
                for value in (snap.user, snap.kernel, snap.total, snap.active)),
            "invalid_job_accounting")
    require((before.total, before.active, after.total, after.active) == (1, 1, 2, 0),
            "job_inventory_mismatch")
    root_ticks, child_ticks, outside_ticks = (p.cpu() for p in (root, child, outside))
    require(len({p.pid for p in (root, child, outside)}) == 3 and
            root.recorded_member is True and child.recorded_member is True and
            outside.recorded_member is False,
            "duplicate_or_wrong_job_membership")
    require(ticks(setup_cpu_bracket) and setup_cpu_bracket <= 20_000,
            "job_process_baselines_misaligned")
    require(child_ticks >= 1_800_000 and root_ticks > child_ticks and
            outside_ticks >= 1_200_000,
            "insufficient_fixture_signal")
    require((child.user_before, child.kernel_before) == (0, 0) and
            (outside.user_before, outside.kernel_before) == (0, 0),
            "control_worker_baseline_nonzero")
    expected = root_ticks + child_ticks
    tolerance = min(max(200_000, expected * 3 // 100),
                    child_ticks // 5, outside_ticks // 5)
    require(abs(outside_ticks - child_ticks) > 4 * tolerance,
            "outside_control_too_similar_to_owned_child")
    require(after.user >= before.user and after.kernel >= before.kernel,
            "job_cpu_counter_reversed")
    measured = (after.user-before.user) + (after.kernel-before.kernel)
    require(abs(measured - expected) <= tolerance,
            "job_lifetime_cpu_mismatch")
    return {"job_100ns": measured, "independent_100ns": expected,
            "residual_100ns": measured-expected, "allowed_100ns": tolerance,
            "outside_100ns": outside_ticks}

class Synthetic(unittest.TestCase):
    def rec(self, pid, total, member=True, *, user_before=0, kernel_before=0):
        return Life(pid,100+pid,500+pid,user_before,kernel_before,
                    total+user_before,kernel_before,member,0)
    def job(self, inc, *, final_count=2, final_active=0):
        return Accounting(0,0,1,1),Accounting(inc,0,final_count,final_active)
    def check(self, value, *, root=None, child=None, outside=None, **opts):
        return qualify(*self.job(value,**opts), root or self.rec(1,3_600_000),
                       child or self.rec(2,2_200_000),
                       outside or self.rec(3,1_200_000,False), 10_000)
    def test_exact_and_small_timing_agreement(self):
        self.assertEqual(self.check(5_800_000)["allowed_100ns"],200_000)
        self.assertEqual(self.check(5_880_000)["residual_100ns"],80_000)
        self.assertEqual(self.check(5_600_000)["residual_100ns"],-200_000)
    def test_parent_alone_fools_previous_lower_bound(self):
        wrong_job=3_600_000
        self.assertGreaterEqual(wrong_job,2_200_000)
        with self.assertRaisesRegex(Hold,"job_lifetime_cpu_mismatch"): self.check(wrong_job)
    def test_child_double_count_rejected(self):
        with self.assertRaisesRegex(Hold,"job_lifetime_cpu_mismatch"): self.check(8_000_000)
    def test_outside_contamination_rejected_even_if_job_counts_look_right(self):
        with self.assertRaisesRegex(Hold,"job_lifetime_cpu_mismatch"): self.check(7_000_000)
    def test_combined_child_omission_and_unequal_outside_inclusion_rejected(self):
        with self.assertRaisesRegex(Hold,"job_lifetime_cpu_mismatch"): self.check(4_800_000)
        with self.assertRaisesRegex(Hold,"job_lifetime_cpu_mismatch"):
            self.check(7_000_000,outside=self.rec(3,3_400_000,False))
    def test_duplicate_or_outside_member_rejected(self):
        with self.assertRaisesRegex(Hold,"duplicate_or_wrong_job_membership"):
            self.check(5_800_000,child=self.rec(1,2_200_000))
        with self.assertRaisesRegex(Hold,"duplicate_or_wrong_job_membership"):
            self.check(5_800_000,outside=self.rec(3,1_200_000,True))
    def test_census_counts_and_actual_drain_validated(self):
        with self.assertRaisesRegex(Hold,"job_inventory_mismatch"): self.check(5_800_000,final_count=3)
        with self.assertRaisesRegex(Hold,"job_inventory_mismatch"): self.check(5_800_000,final_active=1)
    def test_cross_contamination_cancellation_fixture_rejected(self):
        with self.assertRaisesRegex(Hold,"outside_control_too_similar"):
            self.check(5_800_000,outside=self.rec(3,2_200_000,False))
    def test_baseline_subtraction_and_bracket_rejected_if_misaligned(self):
        root=Life(1,101,501,80_000,20_000,3_620_000,80_000,True,0)
        child=self.rec(2,2_200_000)
        outside=self.rec(3,1_200_000,False)
        before=Accounting(90_000,10_000,1,1)
        after=Accounting(5_790_000,110_000,2,0)
        self.assertEqual(qualify(before,after,root,child,outside,20_000)["independent_100ns"],5_800_000)
        with self.assertRaisesRegex(Hold,"job_process_baselines_misaligned"):
            qualify(before,after,root,child,outside,20_001)
    def test_invalid_counters_and_true_zero_fixture_cannot_self_qualify(self):
        with self.assertRaisesRegex(Hold,"insufficient_fixture_signal"):
            self.check(5_800_000,child=self.rec(2,0))
        with self.assertRaisesRegex(Hold,"invalid_process_cpu"):
            self.check(5_800_000,root=self.rec(1,-1))
        with self.assertRaisesRegex(Hold,"invalid_process_generation"):
            self.check(5_800_000,child=Life(2,102,None,0,0,2_200_000,0,True,0))

if __name__ == "__main__":
    unittest.main(verbosity=2)
