from copy import deepcopy
import ctypes as C
import json
from pathlib import Path
import unittest
from unittest.mock import patch

import process_snapshot as p
import resource_runner_core as core
import standalone_resource_v2 as f
import standalone_receipt_v2 as runner
from test_standalone_receipt_v2 import matched


class Api:
    def __init__(self, job):
        self.job = job
        self.handles = []
        self.closed = []

    def OpenProcess(self, rights, inherit, pid):
        assert rights == 0x101000 and inherit is False
        self.handles.append(pid)
        return pid + 1000

    def WaitForSingleObject(self, handle, wait_ms):
        assert not wait_ms
        return 0 if handle in self.job.dead else 258

    def K32GetProcessMemoryInfo(self, handle, output, size):
        assert handle - 1000 in self.job.expected and size == C.sizeof(p.native.RamEx2)
        counters = C.cast(output, C.POINTER(p.native.RamEx2)).contents
        counters.private_ws = (handle - 1000) * 4096
        counters.private_commit = counters.private_ws * 2
        counters.ws = counters.private_ws * 3
        return handle != self.job.failed_memory

    def CloseHandle(self, handle):
        self.closed.append(handle)


class Job:
    exe = Path("/private-path-must-not-leak/app.exe")
    pid = 101
    birth = 51101
    expected = (101, 102, 103, 104, 105)
    foreign = set()
    dead = set()
    failed_memory = None
    changed_identity = None
    count = 0
    new_inventory = False

    def __init__(self):
        self.api = Api(self)
        self.generations = {}
        self.root_calls = 0

    def assert_foreground(self, hwnd):
        assert hwnd == 93

    def _root_live(self):
        self.root_calls += 1

    def _in_job(self, handle):
        return handle - 1000 in self.expected and handle not in self.foreign

    def job_pids(self):
        self.count += 1
        return (*self.expected, 999) if self.count == 2 and self.new_inventory else self.expected

    def times(self, api, handle):
        assert api is self.api
        assert self._in_job(handle) and handle not in self.dead
        self.generations[handle] = self.generations.get(handle,0) + 1
        birth = 50000 + handle
        if handle == self.changed_identity and self.generations[handle] == 3:
            birth += 1
        return birth, 0, handle * 500

    def image(self, api, handle):
        assert api is self.api and self._in_job(handle) and handle != 1101
        return "/private-path-must-not-leak/unpinned.exe" if handle == 1104 else str(self.exe)


class Metadata:
    def __init__(self):
        self.handles = []

    def role(self, handle):
        self.handles.append(handle)
        return {1102: "renderer", 1103:"gpuProcess", 1104:"utility", 1105:"shortcut-ignore"}[handle]


class SnapshotTest(unittest.TestCase):
    def sample(self, job, **kwargs):
        meta = Metadata()
        with patch.object(p.native,"_proc_times",job.times), patch.object(p.native,"_image",job.image):
            result = p.capture(job,93,role_reader=lambda:meta,**kwargs)
        return result,meta.handles

    def test_trusted_job_members_only_positive_roles_and_unknown(self):
        j = Job()
        result, handlers = self.sample(j)
        self.assertEqual(j.api.handles,list(j.expected))
        self.assertEqual(j.api.closed,[x+1000 for x in j.expected])
        self.assertEqual(handlers,[1102, 1103, 1105])
        self.assertGreaterEqual(j.root_calls, 2)
        self.assertEqual(result["state"],"observed_snapshot_only")
        self.assertEqual(result["roles"]["browser"],[1,1101*500,101*4096,101*8192])
        self.assertEqual(result["roles"]["gpuProcess"][0],1)
        self.assertEqual(result["roles"]["renderer"][0],1)
        self.assertEqual(result["roles"]["utility"],[0,0,0,0])
        self.assertEqual(result["roles"]["unclassified"][0],2)
        self.assertEqual(result["totals"], [5, sum(n+1000 for n in j.expected)*500, sum(j.expected)*4096, sum(j.expected)*8192])
        rendered = json.dumps(result)
        for private in ("private-path-must-not-leak", "51101", "processRows", "\"pid\"", "shortcut-ignore"):
            self.assertNotIn(private,rendered)
        self.assertEqual(result["unavailable"],dict.fromkeys(p.UNAVAILABLE))

    def test_rejects_foreign_reused_dead_churn_failed_ram_and_time(self):
        for field,value in [
            ("foreign",{1102}),("changed_identity",1102),("dead",{1102}),
            ("new_inventory",True),("failed_memory",1102),("birth",7777),
        ]:
            with self.subTest(field=field):
                j=Job()
                setattr(j,field,value)
                result,handlers=self.sample(j)
                self.assertEqual(result,p.missing())
                self.assertEqual(set(j.api.closed),{pid+1000 for pid in j.api.handles})
                if field=="foreign":
                    self.assertEqual(handlers,[])
        n=iter((0,p.CAPTURE_BUDGET_NS+1))
        j=Job()
        self.assertEqual(self.sample(j,clock=lambda:next(n))[0],p.missing())
        self.assertEqual(j.api.handles,[])

    def test_metadata_unavailable_never_loses_verified_cpu_and_memory_from_job(self):
        j=Job()
        def unsupported():
            raise OSError("private diagnostic marker")
        with patch.object(p.native,"_proc_times",j.times):
            result=p.capture(j,93,role_reader=unsupported)
        self.assertEqual(result["roles"]["unclassified"][0],4)
        self.assertEqual(result["totals"][0],5)
        self.assertNotIn("marker",json.dumps(result))

    def test_narrow_positive_switches_and_fail_closed_ambiguous_args(self):
        for switch,role in p.CHROMIUM_TYPES.items():
            self.assertEqual(p.command_role(["--foo=123",switch]),role)
        for argv in [[], ["--type"], ["--type=RENDERER"], ["--TYPE=gpu-process"],
                     ["--type=gpu-process","/Type=renderer"], ["--type=utility","--type=utility"],
                     ["--","--type=renderer"], ["--foo=--type=renderer"], ["--type=crashpad-handler"]]:
            self.assertIsNone(p.command_role(argv))

    def test_windows_abi_shape_uses_a_bounded_in_buffer_unicode_string(self):
        r = object.__new__(p.RoleMetadata)
        values = (C.c_wchar_p * 3)("pinned", "--type=renderer", None)
        command = '"C:\\private fixture\\exe" --type=renderer'.encode("utf-16le")
        freed = []
        parsed = []
        def query(handle, cls, buffer, size, returned, *, pointer=None, rc=0):
            self.assertEqual((handle,cls),(555,60))
            c = p.UnicodeString.from_buffer(buffer)
            c.start = C.addressof(buffer) + C.sizeof(c)
            C.memmove(c.start, command, len(command))
            if pointer == "foreign":
                c.start = 2
            c.length,c.maximum = len(command),len(command)+2
            C.cast(returned,C.POINTER(C.c_uint32)).contents.value = C.sizeof(c)+len(command)
            return rc
        def argv(cmd, out):
            self.assertNotIn("\x00",cmd)
            parsed.append(True)
            C.cast(out,C.POINTER(C.c_int)).contents.value=2
            return values
        r.query,r.argv,r.free=query,argv,freed.append
        self.assertEqual(r.role(555),"renderer")
        self.assertEqual(len(freed),1)
        self.assertEqual(parsed,[True])
        r.query = lambda *a: query(*a,pointer="foreign")
        self.assertIsNone(r.role(555))
        r.query = lambda *a: query(*a,rc=-1073741821)
        self.assertIsNone(r.role(555))
        self.assertEqual(parsed,[True])

    def test_checked_projection_refuses_raw_fields_unknown_roles_fabricated_and_malformed_measurements(self):
        result,_=self.sample(Job())
        cases=[
            lambda x: x.update(pid=101),
            lambda x: x["totals"].__setitem__(1,False),
            lambda x: x["roles"].__setitem__("some-private-role", [1,1,1,1]),
            lambda x: x["roles"]["utility"].__setitem__(1,1),
            lambda x: x["roles"]["renderer"].__setitem__(2,p.MAX_BYTES+1),
            lambda x: x["unavailable"].__setitem__("processGpuUtilization",0),
            lambda x: x["unavailable"].__setitem__("path","private"),
        ]
        for mutate in cases:
            broken=deepcopy(result);mutate(broken)
            with self.assertRaises(core.Hold):
                p.inspect(broken)

    def test_maximum_public_receipt_bounds_fit_original_8192_byte_writer(self):
        lines=[p.OwnedRow(1,1,"browser",p.MAX_CPU_TICKS,p.MAX_BYTES,p.MAX_BYTES)]
        lines += [p.OwnedRow(i,i,p.ROLES[1+(i%4)],p.MAX_CPU_TICKS,p.MAX_BYTES,p.MAX_BYTES)
                  for i in range(2,p.MAX_PROCESSES+1)]
        doc=matched()
        for samples in doc["readings"].values():
            for sample in samples:
                sample["ownedCpuMilliPercentagePointInterval"]=[102400000,102400000]
                sample["ownedPrivateResidentBytes"]=2**44
                sample["ownedLiveProcessesAtRamSample"]=4096
                sample["processBreakdown"]=p.project_rows(lines)
        checked,rc=runner.inspect_receipt(doc,0)
        self.assertEqual(rc,0)
        self.assertLessEqual(len(json.dumps(checked,separators=(",",":"))),8192)

    def test_snapshot_only_after_whole_arm_returns_and_errors_keep_legacy_data(self):
        events = []
        def core_collect(job, hwnd, **options):
            events.append(("main",hwnd))
            data=deepcopy(matched()["readings"]["edge"][0])
            del data["processBreakdown"]
            return data
        def reader(job, hwnd):
            events.append(("snapshot",hwnd))
            raise RuntimeError("private data from optional reader")
        observation=f._Observer(2.25,None,None,core_collect,lambda _:None,reader)
        observation.after_sweep(None,93)
        observation.capture(None,93)
        self.assertEqual(events,[("main",93),("snapshot",93)])
        out=observation.admitted(True,f._missing)
        self.assertEqual(out["processBreakdown"],p.missing())
        self.assertEqual(out["ownedCpuMilliPercentagePointInterval"],[320,321])
        self.assertEqual(out["ownedPrivateResidentBytes"],17000000)


if __name__ == "__main__":
    unittest.main()
