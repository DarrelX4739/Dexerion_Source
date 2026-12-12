"""Bounded, in-job Windows process diagnostics. No machine-wide inventory."""
from __future__ import annotations

import ctypes as C
from dataclasses import dataclass
import os
import time

import resource_runner_core as core
import win32_native as native

FORMAT = "windows-owned-process-snapshot-v1"
ROLES = ("browser", "renderer", "gpuProcess", "utility", "unclassified")
CHROMIUM_TYPES = {"--type=renderer": "renderer", "--type=gpu-process": "gpuProcess",
                  "--type=utility": "utility"}
CAPTURE_BUDGET_NS = 2_000_000_000
MAX_PROCESSES = native.MAX_MEMBERS
MAX_BYTES = 2**44
MAX_CPU_TICKS = 2**58
MAX_CMDLINE_BYTES = 65_534
UNAVAILABLE = ("processGpuUtilization", "processGpuDedicatedBytes", "processGpuSharedBytes",
               "processDiskBytes", "processNetworkBytes", "processEnergyJ")
HOLD_REASONS = frozenset({"disabled", "owned_process_snapshot_unavailable"})


class UnicodeString(C.Structure):
    _fields_ = [("length", C.c_uint16), ("maximum", C.c_uint16), ("start", C.c_void_p)]


@dataclass(frozen=True)
class OwnedRow:
    # Raw identity is used only in-memory; never included in projection.
    pid: int
    birth: int
    role: str
    cpu_ticks: int
    private_resident: int
    private_commit: int


def need(ok, why):
    core.need(ok, why)


def int_in(n, lo, hi):
    return type(n) is int and lo <= n <= hi


def command_role(args):
    # Chromium accepts alternate Windows switch prefixes/casing. Fail closed
    # on duplicate or noncanonical switches rather than guessing precedence.
    found = None
    for arg in args:
        if arg == "--":
            break
        name = arg.split("=", 1)[0].lower()
        if name in ("--type", "-type", "/type"):
            if found is not None or arg not in CHROMIUM_TYPES:
                return None
            found = CHROMIUM_TYPES[arg]
    return found


class RoleMetadata:
    """Read only a prequalified held member handle. No fallback enumeration."""
    def __init__(self):
        need(os.name == "nt" and C.sizeof(C.c_void_p) == 8, "role_metadata_unavailable")
        module = C.WinDLL("ntdll.dll", use_last_error=False)
        shell = C.WinDLL("shell32.dll", use_last_error=True)
        kernel = C.WinDLL("kernel32.dll", use_last_error=True)
        self.query = native._fn(module, "NtQueryInformationProcess", C.c_int32,
                                C.c_void_p, C.c_uint32, C.c_void_p, C.c_uint32, C.POINTER(C.c_uint32))
        self.argv = native._fn(shell, "CommandLineToArgvW", C.POINTER(C.c_wchar_p),
                               C.c_wchar_p, C.POINTER(C.c_int))
        self.free = native._fn(kernel, "LocalFree", C.c_void_p, C.c_void_p)

    def role(self, handle):
        # Meaning/ABI of info class 60 is not guaranteed by Windows. Bad
        # status/shape yields unknown, never a role extrapolated from a file name.
        length = C.c_uint32()
        ring = C.create_string_buffer(C.sizeof(UnicodeString) + MAX_CMDLINE_BYTES + 2)
        argv = None
        try:
            rc = self.query(handle, 60, ring, C.sizeof(ring), C.byref(length))
            if rc != 0 or not C.sizeof(UnicodeString) <= length.value <= C.sizeof(ring):
                return None
            header = UnicodeString.from_buffer_copy(ring)
            address = C.addressof(ring)
            if not (header.start and header.length > 0 and header.length % 2 == 0
                    and header.length <= header.maximum <= MAX_CMDLINE_BYTES + 2
                    and address + C.sizeof(UnicodeString) <= header.start
                    and header.start % 2 == 0
                    and header.start + header.length <= address + length.value):
                return None
            command = C.string_at(header.start, header.length).decode("utf-16-le", "strict")
            if "\x00" in command or not command.strip():
                return None
            argc = C.c_int()
            argv = self.argv(command, C.byref(argc))
            if not argv or not 1 <= argc.value <= 512:
                return None
            # Skip executable name. Ignore args after the switch terminator.
            return command_role(argv[i] for i in range(1, argc.value))
        except (OSError, ValueError, TypeError):
            return None
        finally:
            if argv:
                self.free(C.cast(argv, C.c_void_p))
            C.memset(ring, 0, C.sizeof(ring))


def _generation(job, handle):
    # Check membership and liveness before *every* read sequence. No request
    # for VM_READ, debugger rights, privilege elevation or process termination.
    need(job._in_job(handle) and job.api.WaitForSingleObject(handle, 0) == 258,
         "process_snapshot_ownership_changed")
    birth, exited, ticks = native._proc_times(job.api, handle)
    need(int_in(birth, 1, 2**64 - 1) and exited == 0 and int_in(ticks, 0, MAX_CPU_TICKS),
         "process_snapshot_generation_invalid")
    return birth, ticks


def _stats(job, handle):
    m = native.RamEx2()
    m.cb = C.sizeof(m)
    need(job.api.K32GetProcessMemoryInfo(handle, C.byref(m), C.sizeof(m))
         and m.cb == C.sizeof(m) and 0 <= m.private_ws <= m.ws <= MAX_BYTES
         and int_in(m.private_commit, 0, MAX_BYTES), "process_snapshot_ram_unavailable")
    return m.private_ws, m.private_commit


def missing(reason="owned_process_snapshot_unavailable"):
    need(type(reason) is str and reason in HOLD_REASONS, "invalid_process_snapshot_hold")
    return {"state": "not_measured", "reason": reason, "value": None}


def capture(job, hwnd, *, clock=time.perf_counter_ns, role_reader=RoleMetadata):
    """After benchmark and hardware close, before post-workload qualifications.

    A missing snapshot never turns valid benchmark CPU/RAM into a hold; the
    optional projection is not part of either timed measurement boundary.
    """
    handles = {}
    try:
        start = clock()
        def budget():
            need(0 <= clock() - start <= CAPTURE_BUDGET_NS, "process_snapshot_timing_invalid")

        job.assert_foreground(hwnd)
        job._root_live()
        before = job.job_pids()
        need(type(before) is tuple and 0 < len(before) <= MAX_PROCESSES
             and all(int_in(pid, 1, 2**32 - 1) for pid in before) and len(set(before)) == len(before)
             and job.pid in before, "process_snapshot_inventory_invalid")
        initial = {}
        for pid in before:
            budget()
            handle = job.api.OpenProcess(0x101000, False, pid) # SYNCHRONIZE | QUERY_LIMITED_INFORMATION
            need(handle, "process_snapshot_handle_unavailable")
            handles[pid] = handle
            initial[pid] = _generation(job, handle)[0]
        need(initial[job.pid] == job.birth, "process_snapshot_root_changed")
        try:
            metadata = role_reader()
        except (AttributeError, OSError, ValueError):
            metadata = None

        pinned = os.path.normcase(os.path.normpath(str(job.exe)))
        rows = []
        for pid, handle in handles.items():
            budget()
            birth, _ = _generation(job, handle)
            need(birth == initial[pid], "process_snapshot_generation_changed")
            resident, commit = _stats(job, handle)
            role = "browser" if pid == job.pid else "unclassified"
            if pid != job.pid and metadata is not None:
                try:
                    if native._image(job.api, handle) == pinned:
                        positive = metadata.role(handle)
                        if positive in ROLES[1:-1]:
                            role = positive
                except (native.Hold, OSError, ValueError):
                    pass
            current, ticks = _generation(job, handle)
            need(birth == current, "process_snapshot_generation_changed")
            rows.append(OwnedRow(pid, birth, role, ticks, resident, commit))

        # All initial handles are still held, no PID can migrate between samples.
        # A new/exited process during the observation invalidates this optional view.
        need(job.job_pids() == before, "process_snapshot_inventory_changed")
        for row in rows:
            birth, ticks = _generation(job, handles[row.pid])
            need(birth == row.birth and ticks >= row.cpu_ticks, "process_snapshot_generation_changed")
        job._root_live()
        job.assert_foreground(hwnd)
        budget()
        return project_rows(rows)
    except Exception:
        return missing()
    finally:
        for handle in handles.values():
            try:
                job.api.CloseHandle(handle)
            except (AttributeError, OSError):
                pass


COLUMNS = ("processCount", "lifetimeCpu100ns", "privateResidentBytes", "privateCommitBytes")
SAMPLING = "post-measurement live Job Object members only"
ROLE_METHOD = "held owned launch root or pinned-image canonical Chromium process-type switch; otherwise unclassified"


def project_rows(rows):
    need(type(rows) is list and 0 < len(rows) <= MAX_PROCESSES, "process_snapshot_row_count")
    identities, buckets = set(), {role: [0, 0, 0, 0] for role in ROLES}
    for r in rows:
        need(type(r) is OwnedRow and int_in(r.pid, 1, 2**32 - 1) and int_in(r.birth, 1, 2**64 - 1)
             and r.pid not in identities, "process_snapshot_row_identity")
        need(type(r.role) is str and r.role in ROLES and int_in(r.cpu_ticks, 0, MAX_CPU_TICKS)
             and int_in(r.private_resident, 0, MAX_BYTES) and int_in(r.private_commit, 0, MAX_BYTES),
             "process_snapshot_row_invalid")
        identities.add(r.pid)
        for i, v in enumerate((1, r.cpu_ticks, r.private_resident, r.private_commit)):
            buckets[r.role][i] += v
    total = [sum(b[i] for b in buckets.values()) for i in range(len(COLUMNS))]
    return inspect({"state": "observed_snapshot_only", "format": FORMAT,
                    "sampling": SAMPLING, "roleMethod": ROLE_METHOD, "columns": list(COLUMNS),
                    "totals": total, "roles": buckets, "unavailable": dict.fromkeys(UNAVAILABLE)})


def inspect(data):
    """Rebuild the public receipt from bounded enum/int/null fields only."""
    need(type(data) is dict, "process_snapshot_invalid")
    if data.get("state") == "not_measured":
        need(set(data) == {"state", "reason", "value"} and data["value"] is None, "process_snapshot_hold_invalid")
        return missing(data["reason"])
    need(set(data) == {"state", "format", "sampling", "roleMethod", "columns", "roles", "totals", "unavailable"}
         and data["state"] == "observed_snapshot_only" and data["format"] == FORMAT and data["sampling"] == SAMPLING
         and data["roleMethod"] == ROLE_METHOD and data["columns"] == list(COLUMNS), "process_snapshot_fields_invalid")
    need(type(data["unavailable"]) is dict and set(data["unavailable"]) == set(UNAVAILABLE)
         and all(v is None for v in data["unavailable"].values()), "process_snapshot_unavailable_not_null")
    def valid_bucket(b):
        return (type(b) is list and len(b) == len(COLUMNS) and int_in(b[0], 0, MAX_PROCESSES)
                and all(int_in(v, 0, b[0]*cap) for v, cap in zip(b[1:], (MAX_CPU_TICKS, MAX_BYTES, MAX_BYTES))))
    buckets, total = data["roles"], data["totals"]
    need(type(buckets) is dict and set(buckets) == set(ROLES)
         and all(valid_bucket(b) for b in buckets.values()) and valid_bucket(total)
         and buckets["browser"][0] == 1
         and total == [sum(b[i] for b in buckets.values()) for i in range(len(COLUMNS))], "process_snapshot_totals_unreconciled")
    return {"state": "observed_snapshot_only", "format": FORMAT, "sampling": SAMPLING,
            "roleMethod": ROLE_METHOD, "columns": list(COLUMNS), "totals": list(total),
            "roles": {role: list(buckets[role]) for role in ROLES},
            "unavailable": dict.fromkeys(UNAVAILABLE)}
