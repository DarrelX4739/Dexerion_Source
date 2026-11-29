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

def read_memory(snapshot):
    values = []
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
    return {'pssMiB':sum(row['Pss'] for row in values)/1024,
            'privateMiB':sum(row['Private_Clean']+row['Private_Dirty'] for row in values)/1024}

def delta_cpu(first, last, seconds):
    if {pid: v[0] for pid,v in first.items()} != {pid: v[0] for pid,v in last.items()}:
        return None
    differences = [last[k][1] - first[k][1] for k in first]
    if min(differences) < 0:
        return None
    return sum(differences)*100/os.sysconf('SC_CLK_TCK')/seconds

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
            self.routes={p:(h, animate and i==0) for i,(p,h) in enumerate(zip(paths,hosts))}
        return paths, [f'http://{h}{p}' for p,h in zip(paths,hosts)]
    def latest(self, route):
        with self.lock:
            return self.received.get(route)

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
    except subprocess.SubprocessError:
        return []

def key(*args):
    command('xdotool','key','--clearmodifiers',*args)

def navigate(url):
    key('ctrl+l')
    command('xdotool','type','--clearmodifiers','--delay','1',url)
    key('Return')

def report_median(values):
    return statistics.median(values) if len(values) >= 3 else None

def measure(kind, exe, fixture, urls, routes, animated, settle, sample):
    with tempfile.TemporaryDirectory(prefix='dex-live-'+kind+'-') as profile, tempfile.TemporaryFile() as stderr:
        if kind=='firefox':
            args=['--no-remote','--profile',profile,'about:blank']
        elif kind=='dexerion':
            args=['--user-data-dir='+profile,'--ozone-platform=x11']
        else:
            args=['--user-data-dir='+profile,'--no-first-run','--no-default-browser-check',
                  '--ozone-platform=x11','about:blank']
        env=os.environ.copy()
        if kind=='firefox':
            env['MOZ_ENABLE_WAYLAND']='0'
        proc=subprocess.Popen([exe,*args],env=env,start_new_session=True,
                              stdout=subprocess.DEVNULL, stderr=stderr)
        last_w=None
        try:
            def find_window():
                if proc.poll() is not None:
                    stderr.seek(0)
                    detail = stderr.read(650).decode(errors='replace').strip().splitlines()
                    raise RuntimeError(f'{kind} exited before its window (status {proc.returncode}): '
                                       + ' '.join(detail[:2]).replace(profile,'<profile>'))
                candidates=windows(proc.pid)
                # Ignore splash/menu windows that do not have room for the fixture.
                for w in candidates:
                    try:
                        geometry=command('xdotool','getwindowgeometry','--shell',w)
                        width=int(re.search(r'^WIDTH=(\d+)$',geometry,re.M)[1])
                        height=int(re.search(r'^HEIGHT=(\d+)$',geometry,re.M)[1])
                        if width>=800 and height>=600:
                            return w
                    except (TypeError,subprocess.SubprocessError):
                        continue
                return None
            # Some products start smaller and Xvfb has no automatic maximisation.
            last_w=wait_for(find_window,45,'large native window unavailable')
            command('xdotool','windowmove',last_w,'0','0')
            command('xdotool','windowsize',last_w,'1280','900')
            command('xdotool','windowfocus','--sync',last_w)
            time.sleep(1.5)
            for i,(route,url) in enumerate(zip(routes,urls)):
                if i:
                    key('ctrl+t')
                    time.sleep(.5)
                navigate(url)
                wait_for(lambda: fixture.latest(route),14,f'fixture tab {i+1} did not load')
            if len(urls)>1:
                key('alt+1' if kind=='firefox' else 'ctrl+1')
            def proof():
                d=fixture.latest(routes[0])
                return d if d and d['v']==1 and d['w']>=640 and d['h']>=360 and d['d']==1 and time.monotonic()-d['recv']<3 else None
            wait_for(proof,12,'foreground proof failed')
            time.sleep(settle)
            before=wait_for(proof,4,'foreground missing at start')
            one=tree(proc.pid)
            start=time.monotonic()
            time.sleep(sample)
            two=tree(proc.pid)
            end=time.monotonic()
            ram=read_memory(two)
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
                    'viewport':[after['w'],after['h']],'processes':len(two)}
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
    for name in ('dexerion','chrome','firefox'):
        p.add_argument('--'+name,required=True)
    p.add_argument('--source',required=True)
    p.add_argument('--out',required=True,type=Path)
    p.add_argument('--reps',type=int,choices=(1,4,6),default=4)
    p.add_argument('--settle',type=float,default=18)
    p.add_argument('--sample',type=float,default=10)
    p.add_argument('--scenarios',nargs='+',choices=SCENARIOS,default=list(SCENARIOS))
    args=p.parse_args()
    if not re.fullmatch(r'[a-f0-9]{40}',args.source) or not os.environ.get('DISPLAY'):
        p.error('exact source SHA and isolated display required')
    used=('dexerion','chrome','firefox')
    orders=[used,used[::-1],(used[1],used[2],used[0]),(used[0],used[2],used[1]),
            (used[2],used[0],used[1]),(used[1],used[0],used[2])]
    data={'source':args.source,'host':platform.release(),'display':'1440x1024 Xvfb; 1280x900 browser windows; no hardware GPU/power claims',
          'versions':{k:command(getattr(args,k),'--version') for k in ('chrome','firefox')},
          'repetitions':args.reps,'settleSeconds':args.settle,'sampleSeconds':args.sample,'scenarios':{}}
    fixture=Fixture()
    fixture.begin()
    complete=True
    try:
        for name in args.scenarios:
            count, animate=SCENARIOS[name]
            rows=[]
            for index,order in enumerate(orders[:args.reps]):
                row={'order':order}
                for i,kind in enumerate(order):
                    routes, urls=fixture.setup(f'{name}-{index}-{i}',count,animate)
                    try:
                        row[kind]=measure(kind,getattr(args,kind),fixture,urls,routes,animate,args.settle,args.sample)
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
            args.out.write_text(json.dumps(data,indent=2)+'\n')
    finally:
        fixture.close()
    return 0 if complete else 1

if __name__=='__main__':
    raise SystemExit(main())
