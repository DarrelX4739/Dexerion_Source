"""Real hosted CPU-lifetime positive control, never a browser metric."""
from __future__ import annotations
from pathlib import Path
import json, sys, tempfile, time
from collectors import linux_owned_cgroup as cg

_ROOT = r"""
from pathlib import Path
import json, os, subprocess, sys, time
d=Path(sys.argv[1])
def until(leaf):
    deadline=time.monotonic()+10
    while not (d/leaf).is_file():
        if time.monotonic()>deadline: raise TimeoutError(leaf)
        time.sleep(.02)
(d/'ready').touch()
until('go')
# A child that starts after opening and exits before closing CPU sample.
worker='import time; stop=time.process_time()+.16\nwhile time.process_time()<stop: pass'
child=subprocess.Popen([sys.executable,'-I','-S','-c',worker])
pid, stat, ru=os.wait4(child.pid,0)
if stat: raise RuntimeError('positive-control worker failed')
tmp=d/'working.json'
tmp.write_text(json.dumps({'child':pid,'child_usage_usec':round((ru.ru_utime+ru.ru_stime)*1e6)}))
tmp.replace(d/'done.json')
until('stop')
"""
def wait_for(p, proc, secs):
    end=time.monotonic()+secs
    while not p.is_file() and time.monotonic()<end and proc.poll() is None:
        time.sleep(.02)
    if not p.is_file():
        raise cg.Hold("short-lived CPU control did not reach " + p.name)
def live_lifetime_control(parent,outdir):
    with tempfile.TemporaryDirectory(prefix="inert-child-",dir=outdir) as t:
        path=Path(t)
        with cg.OwnedScope(parent) as scope:
            root=scope.launch([sys.executable,"-I","-S","-c",_ROOT,t],t,{})
            try:
                wait_for(path/"ready",root,4)
                a=scope.cpu_sample()
                (path/"go").touch()
                wait_for(path/"done.json",root,5)
                b=scope.cpu_sample()
                seen=json.loads((path/"done.json").read_text())
                cg.require(scope.group.members()==(root.pid,), "inert CPU child did not exit")
                cg.require(type(seen["child_usage_usec"]) is int and seen["child_usage_usec"]>=100000,
                           "inert CPU child too short for native positive control")
                row=cg.delta_cpu(a,b)
                cg.require(row["core_usage_usec"]>=seen["child_usage_usec"]-3000,
                           "counter lost work from the exited child")
                ram=scope.memory_sample()
                cg.require(ram["private_clean_plus_dirty_bytes"]>0,"owned memory unavailable")
            finally:
                (path/"stop").touch()
                root.wait(timeout=4)
        return {"status":"OWNED_SHORT_LIVED_CHILD_CAPTURED","child_usage_usec":seen["child_usage_usec"],
                "scope_usage_usec":row["core_usage_usec"],"owned_ram_sample_read":True,"browser_metrics":None}
