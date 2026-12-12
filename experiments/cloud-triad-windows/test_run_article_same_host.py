"""Offline authority and chronology only; never run Windows/native code."""
import os
from pathlib import Path
from unittest import TestCase
from unittest.mock import patch

import run_article_same_host as entry

AREA=Path(Path.cwd().anchor)/"isolated"/"reviewed-stage"
WORK=Path(Path.cwd().anchor)/"isolated"/"root-checkout"
PRIOR,REF="a"*64,"b"*64
NODE=str(AREA/"node.exe")

def env(**kw):
    base = dict(GITHUB_RUN_ID="102",DX_ARTICLE_APPROVED_PRIOR_RUN_ID="101",
                DX_ARTICLE_RUNTIME_MANIFEST_SHA=PRIOR,
                DX_ARTICLE_NATIVE_REFERENCE_STAGE=entry.reference.STAGE,GITHUB_WORKSPACE=str(WORK))
    base.update({f"DX_{tag}":str(AREA/tag/"Dexerion.exe")
                 for tag in ("DFE4","BETA","EDGE","EDGE_ENGINE")})
    base.update(kw)
    return base

class AuthorityTests(TestCase):
    def test_empty_placeholder_current_job_or_wrong_reference_holds_before_read(self):
        invalid=(dict(DX_ARTICLE_RUNTIME_MANIFEST_SHA="HOLD_AWAITING_SEAL"),
                 dict(DX_ARTICLE_APPROVED_PRIOR_RUN_ID="102"),
                 dict(DX_ARTICLE_NATIVE_REFERENCE_STAGE=""),
                 dict(DX_ARTICLE_REFERENCE_SHA=REF))
        for values in invalid:
            with patch.dict(os.environ,env(**values),clear=True), \
                    patch.object(entry.measure,"reviewed_scope",return_value=AREA), \
                    patch.object(Path,"resolve",lambda x,**_:x), \
                    patch.object(entry.measure,"digest") as file_read:
                with self.assertRaises(entry.measure.core.Hold):entry.execute([NODE])
            file_read.assert_not_called()

    def test_hash_mismatch_holds_before_instrumentation(self):
        with patch.dict(os.environ,env(),clear=True), \
                patch.object(entry.measure,"reviewed_scope",return_value=AREA), \
                patch.object(Path,"resolve",lambda x,**_:x), \
                patch.object(entry.measure,"digest",return_value="c"*64), \
                patch.object(entry.measure,"Assets") as native:
            with self.assertRaises(entry.measure.core.Hold):entry.execute([NODE])
        native.assert_not_called()

    def test_no_measured_call_when_same_job_private_reference_readback_fails(self):
        with patch.dict(os.environ,env(),clear=True), \
                patch.object(entry.measure,"reviewed_scope",return_value=AREA), \
                patch.object(Path,"resolve",lambda x,**_:x), \
                patch.object(entry.measure,"digest",return_value=PRIOR), \
                patch.object(entry.measure,"Assets",return_value=object()), \
                patch.object(entry.reference,"produce_same_job_reference",return_value=REF), \
                patch.object(entry.measure,"reference_inputs",side_effect=entry.measure.core.Hold("bad")), \
                patch.object(entry.measure,"main") as native:
            with self.assertRaises(entry.measure.core.Hold):entry.execute([NODE])
            self.assertNotIn("DX_ARTICLE_REFERENCE_SHA",os.environ)
        native.assert_not_called()

    def test_independent_stage_then_reference_recheck_then_metrics(self):
        calls=[]
        def call(tag,result):
            def check(*args):
                calls.append(tag)
                if tag=="measure": self.assertEqual(os.environ["DX_ARTICLE_REFERENCE_SHA"],REF)
                else: self.assertNotIn("DX_ARTICLE_REFERENCE_SHA",os.environ)
                return result
            return check
        with patch.dict(os.environ,env(),clear=True), \
                patch.object(entry.measure,"reviewed_scope",return_value=AREA), \
                patch.object(Path,"resolve",lambda x,**_:x), \
                patch.object(entry.measure,"digest",side_effect=call("prior",PRIOR)), \
                patch.object(entry.measure,"Assets",side_effect=call("lock",object())), \
                patch.object(entry.reference,"produce_same_job_reference",side_effect=call("reference",REF)), \
                patch.object(entry.measure,"reference_inputs",side_effect=call("readback",{"approved_reference_sha256":REF})), \
                patch.object(entry.measure,"main",side_effect=call("measure",0)):
            self.assertEqual(entry.execute([NODE]),0)
        self.assertEqual(calls,["prior","lock","reference","readback","measure"])
