from copy import deepcopy
from contextlib import contextmanager
import json
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import qualify_retained as q
import retained_exploratory_score as stats
import run_retained_exploratory as runner
import project_retained_exploratory as projector


class DriverTest(unittest.TestCase):
    def test_same_fixed_balanced_arm_plan_and_cleanup_before_projection(self):
        events=[]
        ids=iter(range(1,50))
        def tokens(size):
            self.assertEqual(size,16)
            return f"{next(ids):032x}"
        def measure(_native,role,spec,*,private_sink):
            self.assertIs(spec,specs[role])
            events.append(role)
            private_sink((q.BRACKET_NS,q.BRACKET_NS+20,300000,100*stats.MIB))
            return True
        specs={role:object() for role in stats.STOCK}
        with patch.object(q,"qualify_arm",measure), patch.object(q.v6,"ensure_assets") as verify:
            public=runner.pilot(None,specs,make_token=tokens)
        self.assertEqual(events,["dexerion","dexerion","chrome","chrome","edge","edge",
                                 "dexerion","chrome","edge","chrome","edge","dexerion",
                                 "edge","dexerion","chrome","chrome","chrome","edge","edge",
                                 "dexerion","dexerion"])
        self.assertEqual(verify.call_count,3)
        self.assertEqual(public["retainedTabs"],10)
        self.assertEqual(public["sameHostAAPairsPerBrowser"],2)
        self.assertEqual(public["matchedBlocks"],3)
        self.assertIsNone(public["gpu"])
        self.assertEqual(public["against"]["edge"]["jointDirection"],"joint_direction_unresolved")

    def test_one_missing_arm_is_not_replaced_and_exports_no_partial_result(self):
        events=[]
        def stop(_,role,spec,*,private_sink):
            events.append(role)
            if len(events)==3:
                raise q.v6.Hold("retained_fixture_unqualified")
            private_sink((q.BRACKET_NS,q.BRACKET_NS+20,300000,100*stats.MIB))
            return True
        with patch.object(q,"qualify_arm",stop), patch.object(stats,"project_exploratory") as project:
            with self.assertRaises(q.v6.Hold):
                runner.pilot(None,{role:object() for role in stats.STOCK})
        self.assertEqual(len(events),3)
        project.assert_not_called()
        self.assertNotIn("median",runner.held())

    def test_projection_rejects_bad_stats_and_leaks(self):
        result={"lane":stats.OUTPUT_LANE,"status":"exploratory_only","retainedTabs":10,
                "matchedBlocks":3,"completeLatinCycle":True,"sameHostAAPairsPerBrowser":2,"axis":"forward",
                "median":{role:{"cpuPctOneLogicalCore":1,"privateWorkingSetMiB":100} for role in stats.STOCK},
                "against":{k:{"jointDirection":"joint_direction_unresolved","cpuGuardPercentagePoints":0.2,
                              "privateWorkingSetGuardMiB":4} for k in ["edge","chrome"]},
                "gpu":None,"power":None}
        with tempfile.TemporaryDirectory() as tmp:
            f=Path(tmp)/"r.json"
            f.write_text(json.dumps(result))
            self.assertEqual(projector.project(f,0),result)
            self.assertEqual(projector.project(f,1),runner.held())
            for key, value in [("gpu",0),("median",{"path":"private"}),("observations",{}),
                               ("retainedTabs",True),("matchedBlocks",2),("power",False)]:
                f.write_text(json.dumps({**result,key:value}))
                self.assertEqual(projector.project(f,0),runner.held())
            for field, val in [("cpuPctOneLogicalCore",float('nan')),("privateWorkingSetMiB",-1)]:
                bad=deepcopy(result); bad["median"]["dexerion"][field]=val
                f.write_text(json.dumps(bad))
                self.assertEqual(projector.project(f,0),runner.held())

    def test_default_module_cannot_score_another_workflow(self):
        with patch.object(q.v6,"host_controls") as controls:
            with self.assertRaisesRegex(q.v6.Hold,"unsupported_review_host"):
                runner.fixed_scope(object(),{"GITHUB_WORKFLOW_REF":q.REPOSITORY+"/other"})
        controls.assert_not_called()


if __name__ == "__main__":
    unittest.main()
