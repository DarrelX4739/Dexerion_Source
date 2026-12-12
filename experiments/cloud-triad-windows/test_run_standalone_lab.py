from copy import deepcopy
import contextlib
import hashlib
import io
import json
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import run_standalone_lab as s
import resource_runner_core as core
from test_standalone_receipt_v2 import matched


def manifest():
    return {"format":s.FORMAT,"source":s.q.v6.SOURCE,"sourceTree":s.q.v6.SOURCE_TREE,"assets":{
        role:{ exe:s.q.PINNED[role][1], **(
            {"resources/app.asar":s.q.STOCK_ASAR} if role=="dexerion" else
             {s.q.PINNED[role][0]+"/"+s.ENGINE_FILES[role]:"b"*64})} for role,exe in s.ROLE_PATHS.items()}}


def encode(value):
    raw=json.dumps(value,separators=(",",":")).encode()
    return raw,hashlib.sha256(raw).hexdigest()


class StandaloneTest(unittest.TestCase):
    def test_path_is_fixed_local_lab_name_not_profile_unc_ads_or_arbitrary_root(self):
        self.assertEqual(s.root_argument("D:\\DexerionResourceLab").name,s.LAB)
        for other in ("C:\\Users\\darrel", "C:DexerionResourceLab", "C:\\DexerionResourceLab:stream",
                      "\\\\host\\data\\DexerionResourceLab", "C:\\Other\\DexerionResourceLab",
                      "\\\\?\\C:\\DexerionResourceLab", "C:/DexerionResourceLab"):
            with self.assertRaises(core.Hold):
                s.root_argument(other)

    def test_manifest_exact_stock_canonical_names_no_hash_or_profile_fallback(self):
        d=manifest()
        self.assertEqual(s.decode_lock(*encode(d)),d)
        raw,_=encode(d)
        with self.assertRaises(core.Hold):
            s.decode_lock(raw,"f"*64)
        for edit in (
            lambda a:a.update(source="custom-source"),
            lambda a:a["assets"]["edge"].update({"../private.dat":"a"*64}),
            lambda a:a["assets"]["edge"].update({"msedge.exe:hide":"a"*64}),
            lambda a:a["assets"]["edge"].update({"MSEDGE.EXE":"a"*64}),
            lambda a:a["assets"]["dexerion"].update({"resources/app.asar":"a"*64}),
            lambda a:a["assets"]["chrome"].pop(s.q.PINNED["chrome"][0]+"/chrome.dll"),
            lambda a:a["assets"]["edge"].update({"msedge.dll":"a"*64}),
            lambda a:a.update(profile="anything"),
        ):
            a=deepcopy(d);edit(a)
            with self.assertRaises(core.Hold):
                s.decode_lock(*encode(a))
        d=b'{"format":"a","format":"b"}'
        with self.assertRaises(core.Hold):
            s.decode_lock(d,hashlib.sha256(d).hexdigest())

    def test_disk_manifest_rejects_symlink_hardlinks_and_altered_bytes(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d)
            for role in s.ROLE_PATHS:
                own=root/"assets"/role
                own.mkdir(parents=True)
                (own/"target.exe").write_bytes(b"not invoked")
            manifest={"assets":{r:{"target.exe":hashlib.sha256(b"not invoked").hexdigest()} for r in s.ROLE_PATHS}}
            s.verify_payload(root,manifest)
            focus=root/"assets"/"edge"/"target.exe"
            focus.write_bytes(b"changed")
            with self.assertRaises(core.Hold):
                s.verify_payload(root,manifest)
            focus.write_bytes(b"not invoked")
            alt=focus.with_name("link")
            try:
                alt.symlink_to(focus)
            except OSError:
                pass
            else:
                with self.assertRaises(core.Hold):
                    s.tree_manifest(focus.parent)
                alt.unlink()
            try:
                alt.hardlink_to(focus)
            except OSError:
                pass
            else:
                with self.assertRaises(core.Hold):
                    s.tree_manifest(focus.parent)

    def test_no_ci_environment_inputs_and_no_results_after_a_different_lock(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d).resolve(strict=True);(root/"assets").mkdir()
            events=[]
            original=manifest()
            result=matched()
            def lab_job(*args,**kwargs):
                events.append("run")
                self.assertEqual(tempfile.gettempdir(),str(root/"scratch"))
                return result
            synthetic={"interactiveDefaultDesktop":True,"nativeRgbWitness":True,"bornExitedChildCredited":True,
                       "workPx":s.q.natural.WORK,"screenPx":s.q.natural.SCREEN}
            with patch.object(s,"os",SimpleNamespace(name="nt")), patch.object(s,"fixed_drive",return_value=True), \
                 patch.object(s,"read_lock",side_effect=(original,dict(original,format="changed"))), \
                 patch.object(s,"verify_payload"),patch.object(s,"stage_browser_specs",return_value={}), \
                 patch.object(s.q.v6,"host_controls",return_value=synthetic),patch.object(s,"measured_memory_control"), \
                 patch.object(s.runner,"run",side_effect=lab_job),patch.object(s,"hardware_preflight",return_value=lambda:None), \
                 patch.object(s.entry,"inspect_receipt",return_value=(result,0)),patch.object(s.strict,"require_every_arm",return_value=result):
                with self.assertRaises(core.Hold):
                    s.run(root,"b"*64,host=object())
            self.assertEqual(events,["run"])
            self.assertFalse((root/"receipt.json").exists())
            self.assertFalse((root/"scratch").exists())

    def test_exact_review_candidate_requires_its_matching_manifest_and_binary_bytes(self):
        from copy import deepcopy
        _,old_tree,old_exe,old_asar=s.DEXERION_REVIEWS["stock"]
        source,tree,exe,asar=s.DEXERION_REVIEWS["adaptive-restart-review"]
        obj=manifest()
        obj.update(source=source,sourceTree=tree)
        obj["assets"]["dexerion"].update({"dexerion.exe":exe,"resources/app.asar":asar})
        def admits(x):
            raw=json.dumps(x,separators=(",",":")).encode("ascii")
            return s.decode_lock(raw,hashlib.sha256(raw).hexdigest())
        self.assertEqual(admits(obj),obj)
        for change in [
            lambda x:x.update(sourceTree=old_tree),lambda x:x.update(source="0"*40),
            lambda x:x["assets"]["dexerion"].update({"dexerion.exe":old_exe}),
            lambda x:x["assets"]["dexerion"].update({"resources/app.asar":old_asar}),
        ]:
            bad=deepcopy(obj)
            change(bad)
            with self.assertRaises(core.Hold):
                admits(bad)

    def test_host_uses_safe_work_area_not_a_specific_image_or_screen_size(self):
        gate={"interactiveDefaultDesktop":True,"nativeRgbWitness":True,"bornExitedChildCredited":True}
        for work,screen in [((1024,720),(1024,768)),((1920,1040),(1920,1080)),((980,700),(1024,768))]:
            s.verify_desktop(dict(gate,workPx=work,screenPx=screen))
        for work,screen in [((950,720),(1024,768)),((1024,650),(1024,768)),
                            ((1280,720),(1024,768)),((4096,720),(4096,768))]:
            with self.assertRaises(core.Hold):
                s.verify_desktop(dict(gate,workPx=work,screenPx=screen))

    def test_sanitized_linux_or_bad_arg_holds_do_not_emit_supplied_paths(self):
        for argv in (["--private-setting","C:\\Users\\private"],[
            "--lab-root","C:\\Users\\private","--confirm-disposable-lab",s.ACKNOWLEDGE,"--reviewed-lock-sha256","z"
        ]):
            out=io.StringIO()
            with contextlib.redirect_stdout(out):
                self.assertEqual(s.main(argv),1)
            self.assertNotIn("private",out.getvalue())
            self.assertEqual(json.loads(out.getvalue().split(" ",1)[1]),s.HOLD)


if __name__=="__main__":
    unittest.main()
