"""Synthetic exact metadata diagnostics: no files written or browsers opened."""
from contextlib import nullcontext, redirect_stdout
from io import StringIO
from pathlib import Path, PureWindowsPath
import stat
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import patch

import diagnose_reviewed_oem_edge_source as d


def info(mode=stat.S_IFREG, links=1, index=7, attr=0):
    return SimpleNamespace(st_mode=mode,st_nlink=links,st_ino=index,st_dev=12,
                           st_size=2,st_mtime_ns=6,st_file_attributes=attr)


class BoundedProbe(TestCase):
    def test_exact_frozen_metadata_checks_report_only_enums(self):
        cases=((info(links=2),d.HARDLINK),(info(index=0),d.NO_ID),
               (info(mode=stat.S_IFLNK),d.REPARSE),(info(attr=0x400),d.REPARSE),
               (info(mode=stat.S_IFDIR),d.LAYOUT))
        for item,want in cases:
            try:
                d.frozen.key(item)
            except ValueError as err:
                self.assertEqual(d.snapshot_failure(err),want)
            else:
                self.fail("exact frozen metadata guard did not refuse synthetic failure")

    def test_missing_host_scope_holds_without_layout_read(self):
        with patch.object(d.frozen,"snapshot") as snapshot:
            self.assertEqual(d.diagnose({}),d.HOST)
        snapshot.assert_not_called()

    def test_x64_oem_path_stays_unqualified_under_exact_x86_contract(self):
        class WindowsMock(Path,PureWindowsPath): pass
        runner=WindowsMock("D:/a/_temp")
        area=runner/"dex-article-native-7"
        x86=WindowsMock("C:/Program Files (x86)/Microsoft/Edge/Application")
        x64=WindowsMock("C:/Program Files/Microsoft/Edge/Application")
        env={"GITHUB_ACTIONS":"true","GITHUB_REPOSITORY":"DarrelX4739/Dexerion_Source",
             "GITHUB_EVENT_NAME":"push","GITHUB_REF":"refs/heads/E-dev","GITHUB_RUN_ATTEMPT":"1",
             "RUNNER_ENVIRONMENT":"github-hosted","RUNNER_OS":"Windows","RUNNER_ARCH":"X64",
             "ImageOS":"win25-vs2026","ImageVersion":"20261207.335.1","GITHUB_RUN_ID":"7",
             "DX_SCOPE":str(area),"RUNNER_TEMP":str(runner),
             "ProgramFiles(x86)":"C:/Program Files (x86)",
             "DX_EDGE":str(x64/"msedge.exe"),"DX_EDGE_ENGINE":str(x64/d.frozen.VERSION/"msedge.dll")}
        with patch.object(d,"Path",WindowsMock),patch.object(d.frozen,"Path",WindowsMock), \
                patch.object(d.frozen,"os",SimpleNamespace(name="nt")), \
                patch.object(WindowsMock,"resolve",lambda p,**_:p),patch.object(d.frozen,"snapshot") as never:
            self.assertEqual(d.diagnose(env),d.ROOT)
            never.assert_not_called()
            env["DX_EDGE"]=str(x86/"msedge.exe");env["DX_EDGE_ENGINE"]=str(x86/d.frozen.VERSION/"msedge.dll")
            self.assertEqual(d.qualified_source(env),(x86,None))

    def test_exact_read_only_handle_identity_no_payload_copy_or_read(self):
        root=Path(Path.cwd().anchor)/"synthetic"/"Stage"
        row=info()
        expected=d.frozen.key(row)
        files={p:expected for p in d.frozen.c.PINS["edge"]}
        trap=lambda *a,**k:self.fail("payload read is not needed")
        target=SimpleNamespace(fileno=lambda:123,read=trap,write=trap)
        with patch.object(Path,"lstat",lambda _:row), \
                patch.object(Path,"open",lambda p,mode:self.open(p,mode,target)), \
                patch.object(d.os,"fstat",return_value=row):
            res=d.anchored_identity(root,files)
        self.assertEqual(res,d.PASS)

    def open(self,path,mode,target):
        self.assertIn(path.name,("msedge.exe","msedge.dll"))
        self.assertEqual(mode,"rb")
        return nullcontext(target)

    def test_handle_mismatch_reports_separately_and_never_reads_destination(self):
        p=Path(Path.cwd().anchor)/"synthetic"/"Stage"
        current,other=info(),info(index=17)
        files={rel:d.frozen.key(current) for rel in d.frozen.c.PINS["edge"]}
        target=SimpleNamespace(fileno=lambda:123)
        with patch.object(Path,"lstat",lambda _:current), \
                patch.object(Path,"open",lambda p,mode:self.open(p,mode,target)), \
                patch.object(d.os,"fstat",return_value=other):
            self.assertEqual(d.anchored_identity(p,files),d.FD)

    def test_drift_before_known_anchors_never_opens_either_handle(self):
        p=Path(Path.cwd().anchor)/"synthetic"/"Stage"
        now=info(index=11); old=info(index=12)
        initial={rel:d.frozen.key(old) for rel in d.frozen.c.PINS["edge"]}
        with patch.object(Path,"lstat",lambda _:now),patch.object(Path,"open") as must_not:
            self.assertEqual(d.anchored_identity(p,initial),d.DRIFT)
        must_not.assert_not_called()

    def test_single_fixed_vocab_even_for_noisy_errors(self):
        def fail(_env):
            raise RuntimeError("something that must remain private")
        for effect,wanted in ((lambda _: "unrecognized",d.LAYOUT),(fail,d.LAYOUT),(lambda _: d.PASS,d.PASS)):
            with redirect_stdout(StringIO()) as out,patch.object(d,"diagnose",side_effect=effect), \
                    patch.object(d.sys,"argv",["locked-module.py"]):
                self.assertEqual(d.main(),0)
                self.assertEqual(out.getvalue(),d.PREFIX+wanted+"\n")
