import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import qualify_retained as q
import project_retained as p


class ProjectTest(unittest.TestCase):
    def test_project_accepts_success_only_with_all_three_and_no_resource_values(self):
        with tempfile.TemporaryDirectory() as d:
            file=Path(d)/"receipt.json"
            q.write_receipt(file,"QUALIFIED_UNSCORED","native_retained_tab_controls_passed",list(q.v6.BROWSER))
            result=p.project(file,0)
            self.assertEqual(result["status"],"QUALIFIED_UNSCORED")
            self.assertEqual([result[k] for k in ("cpu","privateRam","gpu","power")],[None]*4)
            self.assertEqual(p.project(file,1),p.malformed())
            self.assertEqual(p.project(file,None),p.malformed())
            r=json.loads(file.read_text())
            for mutation in ({"gpu":5},{"scored":True},{"tenTabOnly":False},{"privateRam":12},
                    {"admittedRoles":["dexerion","edge"]},{"unexpected":"/private/credential"},
                    {"why":"secret"},{"source":"outside-case"}):
                file.write_text(json.dumps({**r,**mutation}))
                self.assertEqual(p.project(file,0),p.malformed())

    def test_project_hold_requires_bounded_reason_and_exit_consistency(self):
        with tempfile.TemporaryDirectory() as d:
            f=Path(d)/"receipt.json"
            q.write_receipt(f,"HOLD","retained_fixture_unqualified",["dexerion"])
            result=p.project(f,1)
            self.assertEqual(result["why"],"retained_fixture_unqualified")
            self.assertEqual(result["admittedRoles"],["dexerion"])
            self.assertEqual(p.project(f,0),p.malformed())
            original = f.read_bytes()
            f.write_bytes(original.replace(b'"cpu":null',b'"cpu":null,"cpu":null'))
            self.assertEqual(p.project(f,1),p.malformed())
            f.write_bytes(b" "*(p.MAX_BYTES+1))
            self.assertEqual(p.project(f,1),p.malformed())
            # Validate the refusal without requiring symlink privileges on
            # Windows or altering actual runner security policy.
            f.write_bytes(original)
            with patch.object(type(f),"is_symlink",return_value=True):
                self.assertEqual(p.project(f,1),p.malformed())

if __name__=="__main__":
    unittest.main()
