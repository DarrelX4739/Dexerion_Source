from dataclasses import replace
import json
import unittest

from ram_attribution import Hold, ImageFamily as F, Row, ScopedRole as R, Snapshot, project

MIB = 2**20
PIDS = (1234567, 2234567, 3234567, 4234567, 5234567)
BIRTH = 133951111111112233


def fresh():
    images = (F.PINNED_BROWSER, F.PINNED_BROWSER, F.PINNED_BROWSER,
              F.PINNED_HELPER, F.UNVERIFIED_IMAGE)
    resident = (140, 315, 155, 40, 229)
    rows = tuple(Row(p, BIRTH+i, BIRTH+i, True, True, b*MIB, (b+4)*MIB, image)
                 for i, (p, b, image) in enumerate(zip(PIDS, resident, images)))
    return Snapshot("edge", PIDS[0], BIRTH, True, 1_000_000_000, 1_020_000_000,
                    1_200_000_000, 1_300_000_000, PIDS, PIDS[::-1], rows,
                    sum(resident)*MIB, len(rows))


def changed_row(s, i, **fields):
    rows = list(s.rows)
    rows[i] = replace(rows[i], **fields)
    return replace(s, rows=tuple(rows))


class ContractTests(unittest.TestCase):
    def rejected(self, s, reason):
        with self.assertRaisesRegex(Hold, "^"+reason+"$"):
            project(s)

    def test_complete_image_only_keeps_residual(self):
        s = fresh()
        projection = project(s)
        i = projection["imageFamilies"]
        self.assertEqual("diagnostic_only", projection["status"])
        self.assertEqual(s.original_total_bytes, projection["privateWorkingSetBytes"])
        self.assertEqual([140, 470, 40, 229],
                         [part["privateWorkingSetBytes"]//MIB for part in i.values()])
        r = projection["pinnedImageChildRoles"]
        self.assertEqual(470*MIB, r["unverifiedRole"]["privateWorkingSetBytes"])
        self.assertTrue(projection["hasUnverifiedImage"])
        self.assertTrue(projection["hasUnverifiedPinnedChildRole"])

    def test_independent_proven_role_with_unknown_remainder(self):
        s = changed_row(fresh(), 1, role=R.GPU_PROCESS, role_verified=True)
        p = project(s)
        r = p["pinnedImageChildRoles"]
        self.assertEqual(315*MIB, r["gpuProcess"]["privateWorkingSetBytes"])
        self.assertEqual(155*MIB, r["unverifiedRole"]["privateWorkingSetBytes"])
        self.assertIsNone(p["gpu"])
        self.assertIsNone(p["power"])

    def test_complete_pinned_role_partition(self):
        s = changed_row(fresh(), 1, role=R.RENDERER, role_verified=True)
        s = changed_row(s, 2, role=R.UTILITY, role_verified=True)
        p = project(s)
        self.assertFalse(p["hasUnverifiedPinnedChildRole"])
        self.assertTrue(p["hasUnverifiedImage"])
        r = p["pinnedImageChildRoles"]
        self.assertEqual(470*MIB, sum(v["privateWorkingSetBytes"] for v in r.values()))

    def test_output_has_no_raw_marks(self):
        s = fresh()
        got = json.dumps(project(s))
        for mark in (*PIDS, BIRTH, s.cpu_right_ns, s.ram_begin_ns,
                     s.ram_end_ns, s.identity_end_ns):
            self.assertNotIn(str(mark), got)
        for key in ("pid", "timestamp", "digest", "path", "commandLine", "handles"):
            self.assertNotIn(key, got)

    def test_private_resident_zero_supported_when_total_positive(self):
        s = changed_row(fresh(), 4, private_bytes=0, working_set_bytes=0)
        p = project(replace(s, original_total_bytes=s.original_total_bytes-229*MIB))
        self.assertEqual(0, p["imageFamilies"]["unverifiedImages"]["privateWorkingSetBytes"])
        self.assertTrue(p["hasUnverifiedImage"])

    def test_root_must_be_exact_pinned_handle(self):
        s = fresh()
        for bad in (replace(s, root_birth=BIRTH+1), replace(s, root_pid=44),
                    changed_row(s, 0, family=F.PINNED_HELPER)):
            self.rejected(bad, "root_unverified")

    def test_exact_scope_and_false_positive_bool(self):
        s = fresh()
        self.rejected(replace(s, admitted=1), "scope_unverified")
        self.rejected(replace(s, provider="other"), "scope_unverified")
        self.rejected(changed_row(s, 0, active_member_after=1),
                      "generation_or_membership_changed")

    def test_pid_reuse_or_churn_holds(self):
        s = fresh()
        self.rejected(changed_row(s, 2, birth_after=BIRTH+22),
                      "generation_or_membership_changed")
        self.rejected(changed_row(s, 3, active_member_after=False),
                      "generation_or_membership_changed")
        self.rejected(replace(s, pids_after=PIDS[:-1]), "inventory_unreconciled")

    def test_omitted_duplicate_or_extra_row_holds(self):
        s = fresh()
        for rows in (s.rows[:-1], (*s.rows[:-1], s.rows[0]),
                     (*s.rows[:-1], replace(s.rows[-1], pid=404)),
                     (*s.rows, s.rows[0])):
            self.rejected(replace(s, rows=rows), "inventory_unreconciled")
        self.rejected(replace(s, original_process_count=4), "inventory_unreconciled")
        self.rejected(replace(s, pids_before=(PIDS[0],)*len(PIDS)), "inventory_unreconciled")

    def test_invalid_native_resident_holds(self):
        s = fresh()
        for bad in ({"private_bytes": True}, {"private_bytes": -1},
                    {"working_set_bytes": 100*MIB}, {"working_set_bytes": 2**44+1}):
            self.rejected(changed_row(s, 0, **bad), "private_resident_invalid")

    def test_accounting_not_adjustable(self):
        s = fresh()
        self.rejected(replace(s, original_total_bytes=s.original_total_bytes-229*MIB),
                      "resident_total_unreconciled")
        self.rejected(replace(s, original_total_bytes=s.original_total_bytes+1),
                      "resident_total_unreconciled")

    def test_untrusted_roles_cannot_claim_attribution(self):
        s = fresh()
        for i, kwargs in [(1, {"role": R.RENDERER}), (1, {"role_verified": True}),
                          (0, {"role": R.UTILITY, "role_verified": True}),
                          (4, {"role": R.GPU_PROCESS, "role_verified": True}),
                          (3, {"role": R.GPU_PROCESS, "role_verified": True}),
                          (2, {"role": "renderer", "role_verified": True})]:
            self.rejected(changed_row(s, i, **kwargs), "role_evidence_invalid")
        self.rejected(changed_row(s, 2, family="pinned-browser"), "image_family_invalid")

    def test_preserves_endpoint_time_with_late_identity_only(self):
        s = fresh()
        for kwargs in ({"ram_begin_ns": s.cpu_right_ns-1},
                       {"ram_begin_ns": s.cpu_right_ns+50_000_001},
                       {"ram_end_ns": s.ram_begin_ns+500_000_001},
                       {"identity_end_ns": s.ram_end_ns-1},
                       {"identity_end_ns": s.ram_end_ns+3_000_000_001},
                       {"cpu_right_ns": True}):
            self.rejected(replace(s, **kwargs), "sample_bracket_invalid")


if __name__ == "__main__":
    unittest.main()
