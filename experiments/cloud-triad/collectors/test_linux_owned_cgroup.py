from pathlib import Path
CODE=(Path(__file__).parent/'linux_owned_cgroup.py').read_text()

# Offline cases + actual inert, ungrouped child; no browser or cgroup changes.
import json, os, select, subprocess, sys, types
from pathlib import Path
module=types.ModuleType("linux_owned_cgroup");sys.modules[module.__name__]=module
exec(compile(CODE,'linux_owned_cgroup.py','exec'),module.__dict__)
checks=[]
failures=[]
def expect_hold(fn,label):
    try:fn()
    except module.Hold:checks.append(label)
    else:failures.append(label)
v2="58 29 0:67 / /sys/fs/cgroup rw,nosuid,nodev,noexec,relatime - cgroup2 cgroup rw"
ro=v2.replace("rw,nosuid","ro,nosuid")
v1=v2.replace("cgroup2","cgroup")
assert module.find_mount(v2,Path("/sys/fs/cgroup/a"))==(Path("/sys/fs/cgroup"),Path("/"));checks.append("cgroup2 mount resolves")
expect_hold(lambda:module.find_mount(ro,Path("/sys/fs/cgroup/a")),"readonly mount")
expect_hold(lambda:module.find_mount(v1,Path("/sys/fs/cgroup/a")),"legacy mount")
vm=v2+"\n"+r"59 58 0:68 /sub\040scope /sys/fs/cgroup/bench\040root rw - cgroup2 cgroup rw"
assert module.find_mount(vm,Path("/sys/fs/cgroup/bench root/a"))==(Path("/sys/fs/cgroup/bench root"),Path("/sub scope"));checks.append("longest mount / escaping")
assert module.usage("usage_usec 102\nuser_usec 80\nsystem_usec 22\nfoo 0\n")==102;checks.append("lifetime CPU parsing")
expect_hold(lambda:module.usage("usage_usec 102\nusage_usec 103\nuser_usec 80\nsystem_usec 22"),"duplicate CPU field")
expect_hold(lambda:module.usage("usage_usec 102\nuser_usec 80"),"truncated CPU counter")
expect_hold(lambda:module.usage("usage_usec -1\nuser_usec 80\nsystem_usec 22"),"invalid CPU field")
assert module.pidset("42\n31\n")== (31,42);checks.append("pid sorting")
expect_hold(lambda:module.pidset("42\n42\n"),"ambiguous repeated process")
expect_hold(lambda:module.pidset("0\n"),"invalid member")
assert module.proc_membership("0::/foo/bar\n") == "/foo/bar";checks.append("unified member path")
expect_hold(lambda:module.proc_membership("1:cpu:/foo/bar"),"missing v2 membership")
s='37 (with ) embedded space) S '+' '.join(str(i) for i in range(4,22))+' 800 1 1 1\n'
assert module.start_ticks(s,37)==800;checks.append("process generation with parentheses")
expect_hold(lambda:module.start_ticks(s,38),"wrong process generation identity")
expect_hold(lambda:module.start_ticks(s.replace(') S',') Z'),37),"dead generation")
m="Private_Clean: 12 kB\nPrivate_Dirty: 34 kB\nPrivate_Hugetlb: 2 kB\n"
assert module.private_resident(m) == (46*1024,2*1024);checks.append("private resident and separate huge pages")
expect_hold(lambda:module.private_resident("Private_Dirty: 34 kB\n"),"missing private pages")
expect_hold(lambda:module.private_resident(m+m),"duplicate private pages")
A=module.CPU((12,13),(55,42),1_000_000,1_000_100,9)
B=module.CPU((12,13),(55,42),3_000_000,3_000_100,123)
assert module.delta_cpu(A,B)['core_usage_usec']==114;checks.append("bounded cumulative delta")
expect_hold(lambda:module.delta_cpu(B,A),"bad time order")
expect_hold(lambda:module.delta_cpu(A,module.CPU((12,13),(55,43),3_000_000,3_000_100,123)),"changed generation")
expect_hold(lambda:module.delta_cpu(A,module.CPU((12,13),(55,42),3_000_000,3_000_100,0)),"counter reset")
expect_hold(lambda:module.delta_cpu(A,module.CPU((12,13),(55,42),3_000_000,40_000_000,123)),"sample too slow")
assert module.host_preflight(None)['status']=="HOLD";checks.append("absent delegation")
# Actual host preflight refuses root and nonexistent directory without writes.
preflight=module.host_preflight("/sys/fs/cgroup")
assert preflight['status']=="HOLD";checks.append("live host preflight refused")
rr,rw=os.pipe(); gr,gw=os.pipe()
child=None
try:
 child=subprocess.Popen([sys.executable,"-I","-S","-c",module._WRAPPER,str(rw),str(gr),
                         sys.executable,"-I","-S","-c",
                         "import time; b=bytearray(8*1024*1024); print('INERT',flush=True); time.sleep(0.6)"],
                        pass_fds=(rw,gr),stdout=subprocess.PIPE,stderr=subprocess.PIPE)
 os.close(rw);rw=None
 os.close(gr);gr=None
 readable,_,_=select.select([rr],[],[],2)
 assert readable and os.read(rr,1)==b'R'
 assert not select.select([child.stdout],[],[],0.05)[0]
 before=module.start_ticks((Path('/proc')/str(child.pid)/'stat').read_text(),child.pid)
 os.write(gw,b'G');os.close(gw);gw=None
 readable,_,_=select.select([child.stdout],[],[],2)
 assert readable and child.stdout.readline()==b'INERT\n'
 first=module.start_ticks((Path('/proc')/str(child.pid)/'stat').read_text(),child.pid)
 private,huge=module.private_resident((Path('/proc')/str(child.pid)/'smaps_rollup').read_text())
 last=module.start_ticks((Path('/proc')/str(child.pid)/'stat').read_text(),child.pid)
 assert first==last==before and private >= 8*1024*1024
 assert child.wait(timeout=2)==0
 checks+=["actual exec gate holds inert worker until released","actual child generation stable through exec","actual inert child private pages readable"]
finally:
 for x in (rr,rw,gr,gw):
  if x is not None:os.close(x)
 if child is not None and child.poll() is None:child.terminate();child.wait(timeout=2)
assert not failures,failures
print(json.dumps({"scope":"parser / arithmetic controls and real owned inert child gate, no group or browser launch",
 "passes":len(checks),"failed":len(failures),"checks":checks,"host":preflight,
 "inert_child_private_bytes":private,"private_hugetlb_separate":huge,
 "cgroup_measurement_verified":False,"browser_metric":None},indent=2))
