#!/usr/bin/env python3
"""Read-only cgroup-v2 CPU and process-private resident memory adapter.

Caller must create and exclusively own a new empty leaf under an explicitly
delegated subtree, start the trusted launch child STOPPED on a pipe gate, and
move only that owned child into the leaf before it execs the browser. Keep
observer, fixture server, and OS tooling outside. The probe is read-only. An explicitly gated future runner may create one
child cgroup and launch only its own process there; no controller, mount,
permission, sandbox, system policy, or foreign task is changed. A private RAM
sample is a generation-bracketed sweep, not an atomic peak/committed count.
No GPU statistic is produced.
"""
from dataclasses import dataclass
from pathlib import Path
import argparse
import json
import os
import re
import secrets
import select
import subprocess
import sys
import time

class Hold(RuntimeError):
    """Missing or inconsistent evidence: keep lane unmeasured."""

def require(check, detail):
    if not check:
        raise Hold(detail)

def integer(text, field):
    require(re.fullmatch(r"[0-9]+", text) is not None, "bad " + field)
    return int(text)

def numbers(text):
    values = {}
    for line in text.splitlines():
        fields = line.split()
        require(len(fields) == 2 and fields[0] not in values, "malformed cgroup counter")
        values[fields[0]] = integer(fields[1], fields[0])
    return values

def usage(text):
    rows = numbers(text)
    require({"usage_usec", "user_usec", "system_usec"} <= rows.keys(), "incomplete cpu.stat")
    return rows["usage_usec"]

def pidset(text):
    pids = [integer(x, "PID") for x in text.split()]
    require(all(p > 0 for p in pids) and len(pids) == len(set(pids)), "possible unstable member enumeration")
    return tuple(sorted(pids))

def start_ticks(stat, expected_pid):
    prefix, closing, tail = stat.rpartition(")")
    require(bool(closing) and prefix.split(" (", 1)[0] == str(expected_pid), "wrong process identity")
    fields = tail.split()
    require(len(fields) > 19 and fields[0] not in {"Z", "X", "x"}, "dead or unavailable process")
    return integer(fields[19], "start clock ticks")

def private_resident(rollup):
    values = {}
    for row in rollup.splitlines():
        m = re.fullmatch(r"(Private_Clean|Private_Dirty|Private_Hugetlb):\s+([0-9]+)\s+kB\s*", row)
        if m:
            key = m[1]
            require(key not in values, "duplicate smaps line")
            values[key] = integer(m[2], key) * 1024
    require({"Private_Clean", "Private_Dirty"} <= values.keys(), "smaps private pages unavailable")
    return values["Private_Clean"] + values["Private_Dirty"], values.get("Private_Hugetlb")

def proc_membership(text):
    entries = [r[3:] for r in text.splitlines() if r.startswith("0::/")]
    require(len(entries) == 1, "unified membership unavailable")
    return entries[0]

def decode_mount(s):
    return re.sub(r"\\([0-7]{3})", lambda m: chr(int(m[1], 8)), s)

def find_mount(mountinfo, p):
    candidates = []
    for line in mountinfo.splitlines():
        f = line.split()
        if "-" not in f:
            continue
        d = f.index("-")
        if d < 6 or len(f) < d + 4:
            continue
        where = Path(decode_mount(f[4]))
        if p == where or where in p.parents:
            candidates.append((where, f, d))
    require(bool(candidates), "cgroup mount not found")
    where, f, d = max(candidates, key=lambda x: len(x[0].parts))
    require(f[d+1] == "cgroup2", "not a cgroup-v2 filesystem")
    require("rw" in f[5].split(",") and "rw" in f[d+3].split(","), "cgroup mount is read-only")
    mountroot = Path(decode_mount(f[3]))
    require(mountroot.is_absolute(), "ambiguous cgroup mount root")
    return where, mountroot

def checked_path(raw):
    value = Path(raw)
    require(value.is_absolute() and value.resolve(strict=True) == value, "path alias or noncanonical scope")
    return value

def probe_delegate(delegate):
    """Read-only, rejects missing paths/rights without attempting a write."""
    delegate = checked_path(delegate)
    where, mountroot = find_mount(Path("/proc/self/mountinfo").read_text(), delegate)
    require(delegate != where, "never use cgroup mount root as delegation")
    require(os.access(delegate, os.W_OK | os.X_OK) and os.access(delegate/"cgroup.procs", os.W_OK),
            "no delegated writable child/process directory")
    require(not (os.statvfs(delegate).f_flag & os.ST_RDONLY), "cgroup mount is read-only")
    require((delegate/"cgroup.controllers").is_file(), "incomplete delegation")
    ds = delegate.stat(); ps = (delegate/"cgroup.procs").stat()
    require(ds.st_uid == ps.st_uid == os.geteuid() and not (ds.st_mode & 0o022) and not (ps.st_mode & 0o022),
            "delegation is not exclusively attributable to current user")
    # The browser is never privileged to get around missing scope or sandbox.
    require(os.geteuid() != 0, "observer must use an ordinary user")
    return delegate, where, mountroot

@dataclass(frozen=True)
class CPU:
    scope: tuple
    generation: tuple | None
    left_ns: int
    right_ns: int
    usage_usec: int

def delta_cpu(a, b, *, max_sample_ms=25):
    """Subtract cgroup-lifetime counters; transient children are not dropped."""
    require(a.scope == b.scope and a.generation == b.generation and a.generation is not None, "different owned scopes/generations")
    require(a.left_ns <= a.right_ns < b.left_ns <= b.right_ns, "bad monotonic bounds")
    require(max(a.right_ns-a.left_ns,b.right_ns-b.left_ns) <= max_sample_ms*1_000_000,
            "CPU sampler too slow for agreed window")
    require(b.usage_usec >= a.usage_usec, "CPU counter reset")
    return {"core_usage_usec":b.usage_usec-a.usage_usec,
            "minimum_wall_ns":b.left_ns-a.right_ns,
            "maximum_wall_ns":b.right_ns-a.left_ns,
            "clock":"CLOCK_MONOTONIC", "measurement":"cgroup-v2 cpu.stat lifetime counter"}

class _OwnedLeaf:
    """Exclusivity is required at creation, not inferred from PID snapshots.

    Caller creates a dedicated empty leaf with no foreign writers, calls
    OwnedScope before launch, then moves its exact blocked child into the
    scope, calls bind_root(pid, ticks), and only then releases its exec gate.
    Other child processes must inherit membership; do not migrate them.
    """
    def __init__(self, delegate, leaf):
        base, mount, root = probe_delegate(delegate)
        p = checked_path(leaf)
        require(p.parent == base, "scope must be an immediate delegated child")
        require(p.stat().st_dev == base.stat().st_dev and find_mount(Path("/proc/self/mountinfo").read_text(), p) == (mount,root),
                "inconsistent cgroup mount")
        require(os.access(p/"cgroup.procs", os.W_OK), "leaf cgroup.procs not writable")
        require((p/"cgroup.type").read_text().strip() == "domain", "process-domain cgroup required")
        self.p = p
        self.expected_membership = str(root/p.relative_to(mount))
        st = p.stat(); self.identity = (st.st_dev,st.st_ino)
        self.root = None
        self.last_cpu = None
        require(not self.members() and numbers((p/"cgroup.events").read_text()).get("populated") == 0,
                "leaf not empty before workload")
        usage((p/"cpu.stat").read_text())
    def live_leaf(self):
        st = self.p.stat()
        require((st.st_dev,st.st_ino) == self.identity, "leaf changed")
        require(not any(x.is_dir() for x in self.p.iterdir()), "unexpected nested cgroup")
    def members(self):
        self.live_leaf()
        members = pidset((self.p/"cgroup.procs").read_text())
        require(os.getpid() not in members, "collector inside measured scope")
        return members
    def generation(self, pid):
        ppid = Path("/proc")/str(pid)
        require(proc_membership((ppid/"cgroup").read_text()) == self.expected_membership, "wrong process scope")
        return start_ticks((ppid/"stat").read_text(), pid)
    def bind_root(self, pid, ticks):
        require(self.root is None and isinstance(pid,int) and isinstance(ticks,int) and pid > 0 and ticks > 0, "invalid launch receipt")
        require(self.members() == (pid,), "launch gate does not own only intended process")
        require(self.generation(pid) == ticks, "PID-generation mismatch")
        self.root = (pid,ticks)
        return self.root
    def owned_alive(self):
        require(self.root is not None and self.root[0] in self.members() and self.generation(self.root[0]) == self.root[1],
                "root generation not verified")
    def cpu_sample(self):
        self.owned_alive()
        boot_before = time.monotonic_ns()
        count = usage((self.p/"cpu.stat").read_text())
        boot_after = time.monotonic_ns()
        self.owned_alive()
        require(self.last_cpu is None or count >= self.last_cpu, "CPU reset")
        self.last_cpu = count
        return CPU(self.identity,self.root,boot_before,boot_after,count)
    def ram_sample(self, *, max_sweep_ms=100):
        self.owned_alive()
        first = time.monotonic_ns()
        roster = self.members()
        before = {p:self.generation(p) for p in roster}
        by_member = {}
        for pid in roster:
            if self.generation(pid) != before[pid]:
                raise Hold("PID reused before smaps")
            by_member[pid] = private_resident((Path("/proc")/str(pid)/"smaps_rollup").read_text())
            require(self.generation(pid) == before[pid], "process vanished/reused during smaps")
        require(roster == self.members() and before == {p:self.generation(p) for p in roster}, "unstable RAM process set")
        last = time.monotonic_ns()
        require(last-first <= max_sweep_ms*1_000_000, "private RAM sweep too slow")
        huge = [x[1] for x in by_member.values()]
        return {"private_clean_plus_dirty_bytes":sum(x[0] for x in by_member.values()),
                "private_hugetlb_bytes_separate":sum(huge) if all(x is not None for x in huge) else None,
                "owned_members":len(roster),"sweep_monotonic_ns":last-first,
                "clock":"CLOCK_MONOTONIC","atomic":False}

_WRAPPER = """import os, sys
ready, gate = map(int, sys.argv[1:3])
os.write(ready, b'R')
os.close(ready)
go = os.read(gate, 1)
os.close(gate)
if go != b'G':
    raise SystemExit(125)
os.execvpe(sys.argv[3], sys.argv[3:], os.environ)
"""

def host_preflight(path=None):
    """Pure read-only feature probe; pass the actual preapproved parent path."""
    if not path:
        return {"status":"HOLD", "reason":"no approved existing cgroup delegation supplied", "gpu":None}
    try:
        p, _, _ = probe_delegate(path)
    except (Hold,OSError) as e:
        return {"status":"HOLD", "reason":str(e), "gpu":None}
    return {"status":"PROBE_OK", "delegate":str(p), "gpu":None,
            "exclusive_leaf_and_owned_launch_still_required":True}

class OwnedScope:
    """Create one uniquely named leaf only on a separately authorized delegate."""
    def __init__(self, parent):
        self.parent = parent
        self.path = None
        self.created_identity = None
        self.group = None
        self.child = None
        self.pre_exec_cpu = None
        self.release_bounds_ns = None
        self.cleanup_note = None

    def __enter__(self):
        parent, _, _ = probe_delegate(self.parent)
        p = parent / ("dexerion-bench-" + secrets.token_hex(12))
        p.mkdir(mode=0o700)  # setup of this ephemeral owned leaf only
        self.path = p
        st = p.stat(); self.created_identity = (st.st_dev,st.st_ino)
        try:
            self.group = _OwnedLeaf(parent,p)
        except Exception:
            # Removing an empty brand new leaf is harmless; rmdir fails if not empty.
            try:
                self._remove_if_same()
            except (Hold,OSError):
                pass
            raise
        return self

    def launch(self, args, cwd, env, *, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL):
        require(self.group is not None and self.child is None, "scope missing or already launched")
        require(isinstance(args, (list,tuple)) and args and all(isinstance(a,str) and "\0" not in a for a in args)
                and Path(args[0]).is_absolute(), "expected exact absolute executable argument")
        require(not self.group.members(), "unexpected process before launch")
        rr,rw = os.pipe()
        gr,gw = os.pipe()
        fds = {rr,rw,gr,gw}
        def close(fd):
            if fd in fds:
                fds.remove(fd)
                os.close(fd)
        try:
            child = subprocess.Popen([sys.executable, "-I","-S","-c",_WRAPPER,str(rw),str(gr),*args],
                                     cwd=cwd,env=env,pass_fds=(rw,gr),
                                     stdin=subprocess.DEVNULL,stdout=stdout,stderr=stderr)
            self.child = child
            close(rw)
            close(gr)
            readable,_,_ = select.select([rr], [], [], 5)
            require(bool(readable) and os.read(rr,1)==b'R' and child.poll() is None,
                    "owned launch helper did not reach exec gate")
            ticks = start_ticks((Path("/proc")/str(child.pid)/"stat").read_text(),child.pid)
            # At this point the helper is blocked; the browser executable and
            # every natural descendant start in this predeclared owned leaf.
            with (self.group.p/"cgroup.procs").open("w") as f:
                f.write(str(child.pid)+"\n")
            self.group.bind_root(child.pid,ticks)
            self.pre_exec_cpu = self.group.cpu_sample()
            lo = time.monotonic_ns()
            require(os.write(gw,b'G') == 1, "failed to release exec gate")
            hi = time.monotonic_ns()
            self.release_bounds_ns = (lo,hi)
            return child
        finally:
            for fd in list(fds):
                close(fd)

    def cpu_sample(self):
        require(self.group is not None, "scope not entered")
        return self.group.cpu_sample()

    def memory_sample(self, *, max_sweep_ms=100):
        require(self.group is not None, "scope not entered")
        return self.group.ram_sample(max_sweep_ms=max_sweep_ms)

    def _remove_if_same(self):
        st=self.path.stat()
        require((st.st_dev,st.st_ino)==self.created_identity,"ephemeral scope identity changed")
        self.path.rmdir() # succeeds only if this is empty

    def __exit__(self, exc_type, exc, tb):
        # Caller closes the browser normally before leaving this scope.
        # On a failure, reap or terminate only the original Popen child,
        # even if the child failed before being assigned. Never signal a
        # list of PIDs from cgroup.procs, never kill a pre-existing browser.
        if self.child is not None:
            try:
                self.child.wait(timeout=1)
            except subprocess.TimeoutExpired:
                try:
                    self.child.terminate()
                    self.child.wait(timeout=2)
                except (OSError,subprocess.TimeoutExpired) as e:
                    self.cleanup_note = "owned root not reaped: " + str(e)
        if self.path is not None:
            try:
                self._remove_if_same()
            except (Hold,OSError):
                self.cleanup_note = "owned leaf not empty or inaccessible; no other process signalled"
        if not exc_type and self.cleanup_note:
            raise Hold(self.cleanup_note)

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--probe", metavar="ABSOLUTE_DELEGATE", required=True, help="Check only existing delegation, do not write")
    args=p.parse_args()
    result = host_preflight(args.probe)
    result["browser_launched"] = False
    print(json.dumps(result))
    return 0 if result["status"] == "PROBE_OK" else 2

if __name__ == "__main__":
    raise SystemExit(main())
