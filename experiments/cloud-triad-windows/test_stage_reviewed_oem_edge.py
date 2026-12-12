"""Staging-only native-independent checks; no system copy or executable runs."""
from contextlib import nullcontext
from pathlib import Path
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import patch
import stat

import stage_reviewed_oem_edge as s


class StageOnly(TestCase):
    def fixture(self):
        root=Path(Path.cwd().anchor) / "synthetic" / "Edge" / "Application"
        ver=root/s.VERSION
        data={}
        def add(p,mode,size=0):
            data[p]=SimpleNamespace(st_mode=mode,st_nlink=1,st_ino=len(data)+1,st_dev=7,
                                     st_size=size,st_mtime_ns=15,st_file_attributes=0)
        for p in (*reversed(root.parents),root,ver,ver/"Installer",ver/"Locales",root/"OldUpdate"):
            add(p,stat.S_IFDIR)
        for p in (root/"msedge.exe",ver/"msedge.dll",ver/"resources.pak",
                  ver/"Locales"/"en-US.pak",ver/"Installer"/"setup.exe",root/"OldUpdate"/"service"):
            add(p,stat.S_IFREG,19)
        accessed=[]
        scanned=[]
        def record(p):
            accessed.append(p)
            return data[p]
        class Entry:
            def __init__(self,p):self.p=p;self.name=p.name
            def is_symlink(self):return stat.S_ISLNK(data[self.p].st_mode)
            def is_dir(self,*,follow_symlinks=False):return stat.S_ISDIR(data[self.p].st_mode)
            def is_file(self,*,follow_symlinks=False):return stat.S_ISREG(data[self.p].st_mode)
        def walk(folder):
            scanned.append(folder)
            return nullcontext(iter([Entry(p) for p in data if p!=folder and p.parent==folder]))
        return root,ver,data,accessed,scanned,record,walk

    def test_narrow_selected_runtime_keeps_paks_and_never_walks_installer_or_neighbor(self):
        root,ver,data,accessed,scanned,record,walk=self.fixture()
        with patch.object(Path,"resolve",lambda p,**_:p),patch.object(Path,"lstat",record), \
             patch.object(s.os,"scandir",walk):
            dirs,files,_=s.snapshot(root)
        self.assertEqual(set(files),{"msedge.exe",f"{s.VERSION}/msedge.dll",
                         f"{s.VERSION}/resources.pak",f"{s.VERSION}/Locales/en-US.pak"})
        self.assertEqual(scanned,[ver,ver/"Locales"])
        self.assertNotIn(ver/"Installer"/"setup.exe",accessed)
        self.assertNotIn(root/"OldUpdate",accessed)

    def test_alias_reparse_in_scope_and_stage_limit_refuse(self):
        for kind in ("file_reparse","folder_reparse","collision","hardlink","capacity"):
            root,ver,data,accessed,scanned,record,walk=self.fixture()
            q=ver/"resources.pak"
            if kind=="file_reparse":data[q].st_file_attributes=0x400
            elif kind=="folder_reparse":data[ver/"Locales"].st_file_attributes=0x400
            elif kind=="collision":
                default_walk=walk
                def walk(folder):
                    with default_walk(folder) as native:
                        observed=list(native)
                    if folder==ver:
                        # Windows Path dict keys collapse case; native
                        # directory enumeration must supply both spellings.
                        observed.append(SimpleNamespace(name="RESOURCES.PAK",is_symlink=lambda:False,
                                                        is_file=lambda **_:True,is_dir=lambda **_:False))
                    return nullcontext(iter(observed))
            elif kind=="hardlink":data[q].st_nlink=2
            else:data[q].st_size=s.MAX_BYTES
            with patch.object(Path,"resolve",lambda p,**_:p),patch.object(Path,"lstat",record), \
                 patch.object(s.os,"scandir",walk):
                with self.assertRaises(ValueError):s.snapshot(root)

    def test_stage_parent_drift_abort_and_no_open(self):
        root,ver,data,accessed,scanned,record,walk=self.fixture()
        def unstable(p):
            r=record(p)
            if p==root and accessed.count(p)>1:
                r=SimpleNamespace(**vars(r));r.st_ino+=10
            return r
        with patch.object(Path,"resolve",lambda p,**_:p),patch.object(Path,"lstat",unstable), \
             patch.object(s.os,"scandir",walk),patch.object(Path,"open") as reading:
            with self.assertRaises(ValueError):s.snapshot(root)
        reading.assert_not_called()

    def test_host_scope_denies_before_read_if_contract_absent(self):
        with patch.object(Path,"lstat") as stat_fn:
            with self.assertRaises(ValueError):s.source_scope({},Path(Path.cwd().anchor) / "not-runner")
        stat_fn.assert_not_called()
