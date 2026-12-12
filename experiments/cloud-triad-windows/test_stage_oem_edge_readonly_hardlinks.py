"""Offline OEM-source copy contract: never touch real Win32 or user files."""
from contextlib import contextmanager, nullcontext
from hashlib import sha256
from io import BytesIO
from pathlib import Path
import stat
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import patch

import stage_oem_edge_readonly_hardlinks as s


def info(links=2, ino=28, *, size=4, mode=stat.S_IFREG, attrs=0):
    return SimpleNamespace(st_dev=17,st_ino=ino,st_size=size,st_mtime_ns=12,
                           st_nlink=links,st_mode=mode,st_file_attributes=attrs)


class Contract(TestCase):
    def setUp(self):
        root=Path(Path.cwd().anchor)/"synthetic"
        self.source=root/"signed-oem-root"
        self.private=root/"owned-job"
        self.name=self.source/"msedge.exe"
        self.initial=info()
        self.expected=s.leaf_stamp(self.initial)

    def test_allowance_is_solely_oem_source_not_private_stage(self):
        self.assertEqual(s.leaf_stamp(self.initial)[4],2)
        with self.assertRaises(ValueError):s.strict.key(self.initial)
        with self.assertRaises(s.strict.c.core.Hold):s.strict.c._file_key(self.initial)
        for row in (info(links=0), info(ino=0), info(mode=stat.S_IFLNK), info(attrs=0x400)):
            with self.assertRaises(ValueError):s.leaf_stamp(row)

    def test_scope_switch_refusal_before_touching_source(self):
        with patch.object(s.strict,"source_scope") as scope,patch.object(s,"held_oem_reader") as native:
            with self.assertRaises(ValueError):s.stage_reviewed_oem_source({},self.private)
        scope.assert_not_called()
        native.assert_not_called()

    def test_pins_are_held_before_any_target_creation(self):
        target=self.private.joinpath(*s.strict.A)
        leaves=(("msedge.exe",self.expected),)
        proof=s.Inventory((),leaves,())
        with patch.object(s.strict,"source_scope",return_value=self.source), \
                patch.object(Path,"exists",return_value=False),patch.object(Path,"is_symlink",return_value=False), \
                patch.object(s,"source_inventory",return_value=proof), \
                patch.object(s,"held_source",return_value=nullcontext(BytesIO(b"fake"))), \
                patch.object(Path,"mkdir") as no_create:
            with self.assertRaises(ValueError):
                s.stage_reviewed_oem_source({"DX_ARTICLE_OEM_SOURCE_HARDLINK_STAGE":s.REVIEW_SWITCH},self.private)
        no_create.assert_not_called()

    def test_replacement_at_same_name_while_old_object_held_holds(self):
        events=[]
        @contextmanager
        def reader(path):
            self.assertEqual(path,self.name)
            i=sum(x[0]=="open" for x in events)+1
            events.append(("open",i))
            try: yield SimpleNamespace(fileno=lambda:i)
            finally: events.append(("close",i))
        def captured(fd): return self.initial if fd==1 else info(ino=77)
        with patch.object(s,"exact_name",return_value=(self.name,())), \
                patch.object(s,"held_oem_reader",side_effect=reader), \
                patch.object(s.os,"fstat",side_effect=captured):
            with self.assertRaises(ValueError):
                with s.held_source(object(),self.source,"msedge.exe",self.expected):
                    events.append(("inside",1))
        self.assertEqual(events,[("open",1),("inside",1),("open",2),("close",2),("close",1)])

    def test_rename_then_same_inode_but_changed_link_count_still_holds(self):
        row=info(links=3)
        events=[]
        @contextmanager
        def reader(path):
            self.assertEqual(path,self.name)
            try: yield SimpleNamespace(fileno=lambda:6)
            finally: events.append("closed")
        with patch.object(s,"exact_name",return_value=(self.name,())), \
                patch.object(s,"held_oem_reader",side_effect=reader), \
                patch.object(s.os,"fstat",side_effect=(self.initial,row)):
            with self.assertRaises(ValueError):
                with s.held_source(object(),self.source,"msedge.exe",self.expected):
                    events.append("inside")
        self.assertEqual(events,["inside","closed"])

    def test_native_share_denial_never_falls_back_to_path_open(self):
        with patch.object(s,"exact_name",return_value=(self.name,())), \
                patch.object(s,"held_oem_reader",side_effect=PermissionError),patch.object(Path,"open") as unheld:
            with self.assertRaises(PermissionError):
                with s.held_source(object(),self.source,"msedge.exe",self.expected):
                    self.fail("compatible held read never opened")
        unheld.assert_not_called()

    def test_destination_open_writer_time_alone_is_not_file_substitution(self):
        dest=self.private/"independent-destination"
        held=info(links=1,ino=72)
        named=info(links=1,ino=72)
        named.st_mtime_ns=0
        with patch.object(s.os,"fstat",return_value=held),patch.object(Path,"lstat",return_value=named):
            self.assertEqual(s.writing_target_stamp(dest,70,self.expected),s.strict.c._file_key(held))
        for kind in ("links","id","length","same-source"):
            moved=info(links=2 if kind=="links" else 1,
                       ino=self.expected[1] if kind=="same-source" else 73 if kind=="id" else 72,
                       size=5 if kind=="length" else 4)
            first=moved if kind=="same-source" else held
            with patch.object(s.os,"fstat",return_value=first),patch.object(Path,"lstat",return_value=moved):
                with self.assertRaises((ValueError,s.strict.c.core.Hold)):
                    s.writing_target_stamp(dest,70,self.expected)

    def test_earlier_closed_destination_rechecked_after_last_transfer(self):
        target=self.private/"EDGE"/"Application"
        good=sha256(b"four").hexdigest()
        bad=sha256(b"xxxx").hexdigest()
        previous=s.strict.c._file_key(info(links=1,ino=72))
        closed={"msedge.exe":(good,previous)}
        known={"":("same-directory",)}
        with patch.object(s,"dir_chain",return_value=known[""]), \
                patch.object(s.strict.c,"_bounded_read",return_value=(good,previous)):
            s.final_targets_unchanged(target,known,closed)
        for current in ((bad,previous),(good,(*previous[:3],90))):
            with patch.object(s,"dir_chain",return_value=known[""]), \
                    patch.object(s.strict.c,"_bounded_read",return_value=current):
                with self.assertRaises(ValueError):s.final_targets_unchanged(target,known,closed)

    def test_nested_destination_phase_survives_native_adapter_sanitization(self):
        events=[]
        @contextmanager
        def sanitizing_reader(_path):
            try:
                yield SimpleNamespace(fileno=lambda:33)
            except ValueError:
                raise ValueError("native adapter would flatten caller errors") from None
            finally:
                events.append("closed")
        with patch.object(s,"exact_name",return_value=(self.name,())), \
                patch.object(s,"held_oem_reader",side_effect=sanitizing_reader), \
                patch.object(s.os,"fstat",return_value=self.initial):
            with self.assertRaisesRegex(s.StageFailure,"^"+s.COPY+"$"):
                with s.held_source(object(),self.source,"msedge.exe",self.expected):
                    with s.phase(s.COPY):
                        raise OSError("private destination error")
        self.assertEqual(events,["closed"])

    def test_fixed_first_phase_never_wraps_nested_copy_or_leaks_native_error(self):
        with self.assertRaisesRegex(s.StageFailure,"^"+s.COPY+"$"):
            with s.phase(s.HELD):
                with s.phase(s.COPY):
                    raise OSError("private basename never projected")
        for tag in (s.SCOPE,s.INVENTORY,s.HELD,s.COPY,s.VERIFY,s.SOURCE_END):
            with self.assertRaisesRegex(s.StageFailure,"^"+tag+"$"):
                with s.phase(tag):
                    raise ValueError("sensitive reason stays internal")

    def test_exact_eof_and_output_short_write_do_not_verify(self):
        whole=b"four"
        out=BytesIO()
        self.assertEqual(s.transfer(BytesIO(whole),len(whole),out),sha256(whole).hexdigest())
        self.assertEqual(out.getvalue(),whole)
        for other in (whole+b"x",whole[:-1]):
            with self.assertRaises(ValueError):s.transfer(BytesIO(other),len(whole))
        bad=SimpleNamespace(write=lambda block: len(block)-1)
        with self.assertRaises(ValueError):s.transfer(BytesIO(whole),len(whole),bad)
