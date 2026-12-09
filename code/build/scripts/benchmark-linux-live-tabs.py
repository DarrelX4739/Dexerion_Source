"""Matched desktop-browser measurements on an isolated Linux X11 display."""
import argparse
import contextlib
import http.server
import json
import os
from pathlib import Path
import platform
import re
import signal
import statistics
import subprocess
import tempfile
import threading
import time

SCENARIOS = {'idle': (1, False), 'active': (1, True),
             'background': (9, False), 'multitasking': (9, True)}
WINDOW_SIZE = (1280, 900)
# Fixed X11 window and fresh default chrome, not a debug or injected action.
# The midpoint of the address field is within both default rail widths.
DEXERION_ADDRESS_POINT = (620, 26)

def command(*args):
    return subprocess.check_output(args, text=True, stderr=subprocess.DEVNULL, timeout=15).strip()

def parse_stat(raw):
    columns = raw[raw.rindex(')') + 1:].split()
    return int(columns[1]), int(columns[19]), int(columns[11])+int(columns[12])

def tree(root):
    table = {}
    for p in Path('/proc').iterdir():
        if p.name.isdecimal():
            try:
                table[int(p.name)] = parse_stat((p/'stat').read_text())
            except (OSError, ValueError, IndexError):
                continue
    if root not in table:
        raise RuntimeError('owned browser process exited')
    owned = {root}
    while True:
        next_owned = owned | {pid for pid, stat in table.items() if stat[0] in owned and
                              stat[1] >= table[stat[0]][1]}
        if next_owned == owned:
            return {pid: table[pid][1:] for pid in owned}
        owned = next_owned

PROCESS_ROLES = ('browser', 'renderer', 'gpu-process', 'utility', 'zygote', 'crashpad-handler', 'other')
ANGLE_BACKENDS = (b'swiftshader',b'swiftshader-webgl',b'gl',b'gles',b'vulkan',b'default')
GL_BACKENDS = (b'angle',b'desktop',b'egl',b'swiftshader',b'disabled')

def classify_argv(root, pid, argv):
    if pid == root:
        role = 'browser'
    else:
        kinds = [part[7:] for part in argv if part.startswith(b'--type=')]
        allowed = {r.encode('ascii'):r for r in PROCESS_ROLES[1:-1]}
        if len(kinds)==1 and kinds[0] in allowed:
            role = allowed[kinds[0]]
        elif argv and Path(os.fsdecode(argv[0])).name == 'chrome_crashpad_handler':
            role = 'crashpad-handler'
        else:
            role = 'other'
    hints=[]
    if role in ('browser','gpu-process'):
        for name,values in ((b'--use-angle=',ANGLE_BACKENDS),(b'--use-gl=',GL_BACKENDS)):
            hints.extend(part.decode('ascii')
                         for part in argv if part.startswith(name) and part[len(name):] in values)
        if b'--disable-gpu' in argv:
            hints.append('--disable-gpu')
    return role,tuple(sorted(set(hints)))

def read_process_roles(snapshot, root):
    roles,hints={},set()
    for pid,(birth,_) in snapshot.items():
        proc=Path('/proc')/str(pid)
        if parse_stat((proc/'stat').read_text())[1] != birth:
            raise RuntimeError('process changed generation before role classification')
        try:
            with (proc/'cmdline').open('rb') as f:
                prefix=f.read(65536)
            argv=prefix.split(b'\x00')
            if len(prefix)==65536: argv=argv[:-1]
        except PermissionError:
            argv=[] # keep it unattributed; never read those arguments as root
        role,names=classify_argv(root,pid,argv)
        if parse_stat((proc/'stat').read_text())[1] != birth:
            raise RuntimeError('process changed generation during role classification')
        roles[pid]=role
        hints.update(names)
    return roles,sorted(hints)

def read_memory(snapshot, roles=None):
    values = []
    groups={role:{'pssKiB':0,'privateKiB':0,'count':0} for role in PROCESS_ROLES} if roles else None
    for pid, (birth, _) in snapshot.items():
        p = Path('/proc')/str(pid)
        try:
            rollup = (p/'smaps_rollup').read_text()
        except PermissionError:
            # Sandboxed renderers may be non-dumpable. The isolated CI host
            # reads only the owned PID's aggregate counters, not its memory.
            rollup = command('sudo', '-n', 'cat', str(p/'smaps_rollup'))
        if parse_stat((p/'stat').read_text())[1] != birth:
            raise RuntimeError('process changed generation during memory sample')
        metrics = dict((k, int(v)) for k,v in re.findall(r'^(Pss|Private_Clean|Private_Dirty):\s+(\d+)\s+kB$', rollup, re.M))
        if len(metrics) != 3:
            raise RuntimeError('incomplete smaps rollup')
        values.append(metrics)
        if groups is not None:
            row=groups[roles[pid]]
            row['pssKiB']+=metrics['Pss']
            row['privateKiB']+=metrics['Private_Clean']+metrics['Private_Dirty']
            row['count']+=1
    total={'pssMiB':sum(row['Pss'] for row in values)/1024,
           'privateMiB':sum(row['Private_Clean']+row['Private_Dirty'] for row in values)/1024}
    return {**total,'memoryRoles':groups} if groups is not None else total

def delta_cpu(first, last, seconds):
    if {pid: v[0] for pid,v in first.items()} != {pid: v[0] for pid,v in last.items()}:
        return None
    differences = [last[k][1] - first[k][1] for k in first]
    if min(differences) < 0:
        return None
    return sum(differences)*100/os.sysconf('SC_CLK_TCK')/seconds

def cpu_by_role(first,last,seconds,roles):
    if delta_cpu(first,last,seconds) is None or set(roles)!=set(last):
        return None
    groups=dict.fromkeys(PROCESS_ROLES,0)
    for pid in roles:
        groups[roles[pid]]+=last[pid][1]-first[pid][1]
    scale=100/os.sysconf('SC_CLK_TCK')/seconds
    return {k:v*scale for k,v in groups.items()}

HTML = """<!doctype html><meta charset=utf-8><title>Local matched workload</title>
<style>body{margin:0}canvas{display:block}</style><canvas width=640 height=360></canvas>
<script>
const c=document.querySelector('canvas').getContext('2d'); let n=0;
const origin=performance.timeOrigin, animated=ANIMATION;
function draw(){
  n++;
  c.fillStyle='#121826'; c.fillRect(0,0,640,360);
  for(let i=0;i<48;i++){c.fillStyle='hsl('+((i*29+n)%360)+' 75% 55%)';
    c.fillRect((i*37+n*2)%614,(i*53+n)%330,26,28);}
  if(animated)requestAnimationFrame(draw);
}
requestAnimationFrame(draw);
function ping(){
  fetch(location.pathname+'/p?'+new URLSearchParams({origin,n,v:+!document.hidden,
    w:innerWidth,h:innerHeight,d:devicePixelRatio,now:performance.now().toFixed(1)}),
    {cache:'no-store',keepalive:true}).catch(()=>{});
}
addEventListener('visibilitychange',ping); setInterval(ping,1000); ping();
</script>"""

class Fixture:
    def __init__(self):
        self.lock = threading.Lock()
        self.routes = {}
        self.received = {}
        self.served = {}
        f = self
        class Handler(http.server.BaseHTTPRequestHandler):
            def log_message(self,*args):
                pass
            def do_GET(self):
                from urllib.parse import urlsplit, parse_qs
                u = urlsplit(self.path)
                record = u.path.endswith('/p')
                route = u.path[:-2] if record else u.path
                with f.lock:
                    matched = f.routes.get(route)
                    if not matched or self.headers.get('Host') != matched[0]:
                        self.send_error(404)
                        return
                    if record:
                        p = parse_qs(u.query)
                        try:
                            row = {k:float(p[k][0]) for k in ('origin','n','v','w','h','d','now')}
                        except (ValueError,KeyError,IndexError):
                            self.send_error(400)
                            return
                        row['recv']=time.monotonic()
                        f.received[route]=row
                    else:
                        f.served[route] = f.served.get(route, 0) + 1
                body = b'' if record else HTML.replace('ANIMATION','true' if matched[1] else 'false').encode()
                self.send_response(204 if record else 200)
                self.send_header('Content-Type','text/html; charset=utf-8')
                self.send_header('Cache-Control','no-store')
                self.send_header('Content-Length',str(len(body)))
                self.end_headers()
                if body:
                    self.wfile.write(body)
        self.servers = [http.server.ThreadingHTTPServer(('127.0.0.1',0),Handler)]
        self.port = self.servers[0].server_address[1]
        try:
            self.servers.extend(http.server.ThreadingHTTPServer((f'127.0.0.{i}',self.port),Handler)
                                for i in range(2,10))
        except OSError:
            for server in self.servers:
                server.server_close()
            raise
    def begin(self):
        self.threads = [threading.Thread(target=s.serve_forever,daemon=True) for s in self.servers]
        for worker in self.threads:
            worker.start()
    def close(self):
        for server, worker in zip(self.servers,self.threads):
            server.shutdown()
            server.server_close()
            worker.join()
    def setup(self, token, count, animate):
        port=self.port
        paths=[f'/bench/{token}/{i}' for i in range(count)]
        hosts=[f'127.0.0.{i+1}:{port}' for i in range(count)]
        with self.lock:
            self.received.clear()
            self.served.clear()
            self.routes={p:(h, animate and i==0) for i,(p,h) in enumerate(zip(paths,hosts))}
        return paths, [f'http://{h}{p}' for p,h in zip(paths,hosts)]
    def latest(self, route):
        with self.lock:
            return self.received.get(route)

    def progress(self, routes):
        with self.lock:
            return [{'documents': self.served.get(r, 0),
                     'heartbeat': r in self.received} for r in routes]

def wait_for(check, timeout, label):
    until=time.monotonic()+timeout
    while time.monotonic()<until:
        v=check()
        if v:
            return v
        time.sleep(.15)
    raise RuntimeError(label)

def windows(pid):
    try:
        return [i for i in command('xdotool','search','--onlyvisible','--pid',str(pid)).splitlines()
                if re.fullmatch(r'[0-9]+',i)]
    except (OSError, subprocess.SubprocessError):
        return []

def key(*args):
    command('xdotool','key','--clearmodifiers',*args)

def maybe_xdotool(*args):
    try:
        return command('xdotool', *args)
    except (OSError, subprocess.SubprocessError):
        return ''

def window_geometry(w):
    data = maybe_xdotool('getwindowgeometry', '--shell', w)
    values = dict(re.findall(r'^(WIDTH|HEIGHT)=(\d+)$', data, re.M))
    return (int(values['WIDTH']), int(values['HEIGHT'])) if len(values) == 2 else None

def activate(w):
    command('xdotool', 'windowactivate', '--sync', w)
    wait_for(lambda: maybe_xdotool('getactivewindow') == w, 3,
             'window manager did not activate the owned browser')

def navigate(kind, w, url):
    if maybe_xdotool('getactivewindow') != w:
        raise RuntimeError('owned browser lost window-manager activation before navigation')
    if kind == 'dexerion':
        # A page WebContentsView and the Electron shell are distinct keyboard
        # targets. Click the real toolbar instead of hoping that Ctrl+L has
        # asynchronously moved focus before typing into the current surface.
        x, y = DEXERION_ADDRESS_POINT
        command('xdotool', 'mousemove', '--window', w, str(x), str(y), 'click', '1')
        time.sleep(.15)
        key('ctrl+a')
    else:
        key('ctrl+l')
    time.sleep(.15)
    command('xdotool','type','--clearmodifiers','--delay','2',url)
    time.sleep(.10)
    if maybe_xdotool('getactivewindow') != w:
        raise RuntimeError('owned browser lost window-manager activation before address submit')
    key('Return')

def dexerion_startup_state(version):
    if not isinstance(version, str) or not re.fullmatch(r'(0|[1-9][0-9]{0,8})(\.(0|[1-9][0-9]{0,8})){2}', version):
        raise ValueError('the exact packaged Dexerion numeric version is required')
    # Startup-only UI state, analogous to Chrome's --no-first-run. Do not
    # seed tabs, alter GPU/renderer policy, or tune any resource settings.
    return {'welcomeDaily': False, 'whatsNewSeenVersion': version}

def launch_args(kind, profile, dexerion_version):
    if kind == 'firefox':
        return ['--no-remote','--profile',profile,'about:blank']
    if kind == 'dexerion':
        (Path(profile)/'settings.json').write_text(json.dumps(dexerion_startup_state(dexerion_version))+'\n')
        return ['--user-data-dir='+profile,'--ozone-platform=x11']
    return ['--user-data-dir='+profile,'--no-first-run','--no-default-browser-check',
            '--ozone-platform=x11','about:blank']

def diagnostics(proc, profile, stderr, fixture, routes):
    owned = [{'id': w, 'title': maybe_xdotool('getwindowname', w)[:120],
              'size': window_geometry(w)} for w in windows(proc.pid)[:5]]
    active = maybe_xdotool('getactivewindow')
    end = os.fstat(stderr.fileno()).st_size
    start = max(0, end-2400)
    tail = os.pread(stderr.fileno(), end-start, start).decode(errors='replace').replace(profile, '<profile>')
    return {'activeOwned': active if active in {w['id'] for w in owned} else None,
            'ownedWindows': owned, 'fixture': fixture.progress(routes),
            'stderrTail': tail.splitlines()[-6:], 'exitStatus': proc.poll()}

def report_median(values):
    return statistics.median(values) if len(values) >= 3 else None

def measure(kind, exe, fixture, urls, routes, animated, settle, sample,
            dexerion_version, preflight=False, process_roles=False):
    with tempfile.TemporaryDirectory(prefix='dex-live-'+kind+'-') as profile, tempfile.TemporaryFile() as stderr:
        args=launch_args(kind,profile,dexerion_version)
        env=os.environ.copy()
        if kind=='firefox':
            env['MOZ_ENABLE_WAYLAND']='0'
        proc=subprocess.Popen([exe,*args],env=env,start_new_session=True,
                              stdout=subprocess.DEVNULL, stderr=stderr)
        last_w=None
        try:
            def find_window():
                if proc.poll() is not None:
                    raise RuntimeError(f'{kind} exited before its window (status {proc.returncode})')
                candidates=windows(proc.pid)
                # Ignore splash/menu windows that do not have room for the fixture.
                for w in candidates:
                    geom = window_geometry(w)
                    if not geom or geom[0] < 800 or geom[1] < 600:
                        continue
                    if kind == 'dexerion':
                        # The packaged shell first calls itself Dexerion. Only
                        # after tab state arrives does it expose a real title.
                        title = maybe_xdotool('getwindowname', w)
                        if not title.endswith(' — Dexerion'):
                            continue
                    return w
                return None
            # Some products start smaller and Xvfb has no automatic maximisation.
            last_w=wait_for(find_window,45,'large native window unavailable')
            command('xdotool','windowmove',last_w,'0','0')
            command('xdotool','windowsize','--sync',last_w,*map(str,WINDOW_SIZE))
            wait_for(lambda: window_geometry(last_w) == WINDOW_SIZE, 5,
                     'owned browser did not reach the matched window size')
            activate(last_w)
            for i,(route,url) in enumerate(zip(routes,urls)):
                if i:
                    key('ctrl+t')
                    time.sleep(.5)
                navigate(kind,last_w,url)
                wait_for(lambda: fixture.latest(route),14,f'fixture tab {i+1} did not load')
            if len(urls)>1:
                key('alt+1' if kind=='firefox' else 'ctrl+1')
            # Move the pointer away from chrome in all three products; an
            # idle/active trial should not include a hovered toolbar control.
            command('xdotool','mousemove','--window',last_w,'1240','840')
            def proof():
                d=fixture.latest(routes[0])
                if not (d and d['v']==1 and d['w']>=640 and d['h']>=360 and
                        d['d']==1 and time.monotonic()-d['recv']<3):
                    return None
                return d if maybe_xdotool('getactivewindow') == last_w else None
            first = wait_for(proof,12,'foreground proof failed')
            if preflight:
                wait_for(lambda: all((d:=fixture.latest(r)) and d['v'] == 0
                                     and d['recv'] >= first['recv']-2 for r in routes[1:]),
                         8, 'preflight could not prove live hidden tabs')
                if not proof():
                    raise RuntimeError('preflight lost foreground window')
                return {'viewport': [first['w'], first['h']], 'loadedTabs': len(routes)}
            time.sleep(settle)
            before=wait_for(proof,4,'foreground missing at start')
            one=tree(proc.pid)
            start=time.monotonic()
            time.sleep(sample)
            two=tree(proc.pid)
            end=time.monotonic()
            roles,hints=read_process_roles(two,proc.pid) if process_roles else (None,[])
            ram=read_memory(two,roles)
            if {p:r[0] for p,r in tree(proc.pid).items()} != {p:r[0] for p,r in two.items()}:
                raise RuntimeError('process set changed during memory sample')
            after=wait_for(proof,4,'foreground missing at end')
            if after['origin'] != before['origin']:
                raise RuntimeError('foreground reloaded')
            if any(not (d:=fixture.latest(r)) or d['recv'] < before['recv']-2 or d['v'] != 0
                   for r in routes[1:]):
                raise RuntimeError('missing recent hidden-tab proof')
            fps=(after['n']-before['n'])*1000/(after['now']-before['now'])
            if animated and not 25 <= fps <= 90:
                raise RuntimeError('foreground animation rate outside eligible range')
            return {**ram,'cpuPctOneCore':delta_cpu(one,two,end-start),'fps':fps if animated else None,
                    'viewport':[after['w'],after['h']],'processes':len(two),
                    **({'cpuRoles':cpu_by_role(one,two,end-start,roles),'graphicsLaunchHints':hints} if roles is not None else {})}
        except (OSError,RuntimeError,subprocess.SubprocessError,ValueError,ZeroDivisionError) as error:
            raise RuntimeError(f'{error}; evidence: '+json.dumps(
                diagnostics(proc,profile,stderr,fixture,routes),ensure_ascii=False)) from error
        finally:
            if last_w and proc.poll() is None:
                try:
                    command('xdotool','windowclose',last_w)
                    proc.wait(timeout=3)
                except (subprocess.SubprocessError, OSError):
                    pass
            with contextlib.suppress(ProcessLookupError):
                os.killpg(proc.pid,signal.SIGTERM)
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                with contextlib.suppress(ProcessLookupError):
                    os.killpg(proc.pid,signal.SIGKILL)
                proc.wait(timeout=5)

def paired(rows, key):
    ratios=[100*(a[key]/b[key]-1) for a,b in rows if a and b and a[key] is not None and
            b[key] is not None and a[key]>0 and b[key]>0 and
            (a['fps'] is None or .85 <= a['fps']/b['fps'] <= 1.15)]
    return {'n':len(ratios),'medianPct':report_median(ratios),'rangePct':[min(ratios),max(ratios)] if ratios else None}

def main():
    p=argparse.ArgumentParser()
    p.add_argument('--dexerion',required=True)
    for name in ('chrome','edge','firefox'):
        p.add_argument('--'+name)
    p.add_argument('--source',required=True)
    p.add_argument('--dexerion-version',required=True)
    p.add_argument('--out',required=True,type=Path)
    p.add_argument('--reps',type=int,choices=(1,4,6),default=4)
    p.add_argument('--settle',type=float,default=18)
    p.add_argument('--sample',type=float,default=10)
    p.add_argument('--scenarios',nargs='+',choices=SCENARIOS,default=list(SCENARIOS))
    p.add_argument('--preflight-only',action='store_true')
    p.add_argument('--process-roles',action='store_true')
    args=p.parse_args()
    if not re.fullmatch(r'[a-f0-9]{40}',args.source) or not os.environ.get('DISPLAY'):
        p.error('exact source SHA and isolated display required')
    if args.process_roles and not (os.environ.get('GITHUB_ACTIONS')=='true'
            and os.environ.get('GITHUB_REF')=='refs/heads/review/dec07-native-qa'
            and os.environ.get('GITHUB_SHA')==args.source):
        p.error('process attribution is restricted to isolated exact review jobs')
    try:
        state = dexerion_startup_state(args.dexerion_version)
    except ValueError as error:
        p.error(str(error))
    if any(os.environ.get(name) for name in ('ELECTRON_DISABLE_SANDBOX','MOZ_DISABLE_CONTENT_SANDBOX')):
        p.error('a browser sandbox disabling environment variable is set')
    compare=tuple(k for k in ('chrome','edge','firefox') if getattr(args,k))
    if len(compare) not in (1,2):
        p.error('provide one or two official comparator binaries')
    used=('dexerion',*compare)
    orders=([used,used[::-1]]*3 if len(compare)==1 else
        [used,used[::-1],(used[1],used[2],used[0]),(used[0],used[2],used[1]),
         (used[2],used[0],used[1]),(used[1],used[0],used[2])])
    data={'source':args.source,'host':platform.release(),'display':'1440x1024 Xvfb; 1280x900 browser windows; no hardware GPU/power claims',
          'versions':{'dexerion':args.dexerion_version,**{k:command(getattr(args,k),'--version') for k in compare}},
          'dexerionStartupUiState':state,
          'navigation': {'dexerion':'native address-field click and keyboard submission',
                         **{k:'native address shortcut and keyboard submission' for k in compare}},
          'preflight':{}, 'mode':'owned-roles' if args.process_roles else 'full',
          'repetitions':args.reps,'settleSeconds':args.settle,'sampleSeconds':args.sample,'scenarios':{}}
    fixture=Fixture()
    fixture.begin()
    complete=True
    def write_report():
        args.out.write_text(json.dumps(data,indent=2)+'\n')
    try:
        # A disposable, unmeasured launch prevents the same incompatible or
        # obstructed product from wasting every expensive comparison block.
        # Two native tabs exercise navigation, foreground switching and live
        # background proof; no preflight profile or page is reused.
        for kind in used:
            routes, urls = fixture.setup('preflight-'+kind,2,False)
            try:
                data['preflight'][kind] = measure(kind,getattr(args,kind),fixture,urls,routes,False,
                                                  0,0,args.dexerion_version,preflight=True)
                print('preflight',kind,'valid',flush=True)
            except (OSError,RuntimeError,subprocess.SubprocessError,ValueError,ZeroDivisionError) as error:
                data['preflight'][kind] = {'error':str(error)}
                print('preflight',kind,'ineligible:',error,flush=True)
                write_report()
                return 1
            write_report()
        if args.preflight_only:
            return 0
        for name in args.scenarios:
            count, animate=SCENARIOS[name]
            rows=[]
            for index,order in enumerate(orders[:args.reps]):
                row={'order':order}
                for i,kind in enumerate(order):
                    routes, urls=fixture.setup(f'{name}-{index}-{i}',count,animate)
                    try:
                        row[kind]=measure(kind,getattr(args,kind),fixture,urls,routes,animate,
                                          args.settle,args.sample,args.dexerion_version,process_roles=args.process_roles)
                        print(name,index+1,kind,'valid',flush=True)
                    except (OSError,RuntimeError,subprocess.SubprocessError,ValueError,ZeroDivisionError) as e:
                        row[kind+'Error']=str(e)
                        print(name,index+1,kind,'ineligible:',e,flush=True)
                rows.append(row)
            stats={k:{m:paired([(r.get('dexerion'),r.get(k)) for r in rows],m)
                      for m in ('pssMiB','privateMiB','cpuPctOneCore')} for k in used[1:]}
            if any(b['pssMiB']['n'] < min(3,args.reps) for b in stats.values()):
                complete=False
            data['scenarios'][name]={'trials':rows,'dexerionRelative':stats}
            write_report()
    finally:
        fixture.close()
    return 0 if complete else 1

if __name__=='__main__':
    raise SystemExit(main())
