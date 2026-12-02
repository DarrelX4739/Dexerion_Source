'use strict';

// Source Electron control: no Playwright, inspector, debugger, application
// injection, public fixture, or real user profile.
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const { spawn, execFile } = require('node:child_process');
const { performance } = require('node:perf_hooks');

const milestoneNames = new Map([
  ['electron ready', 'electron-ready'], ['profile and extensions restored', 'profile-restored'],
  ['shell restoration requested', 'restore-requested'], ['first shell ready', 'shell-ready'],
  ['single instance lock not acquired', 'instance-denied'],
]);
function withDeadline(promise, ms, fallback) {
  let timer;
  return Promise.race([promise, new Promise(resolve => { timer = setTimeout(() => resolve(fallback), ms); })])
    .finally(() => clearTimeout(timer));
}
function html(slot) {
  return '<!doctype html><meta charset="utf-8"><title>Native startup fixture</title>' +
    '<h1>Native restored content</h1><script>const signal=(phase)=>fetch("/"+phase+"/' + slot +
    '",{method:"POST",keepalive:true}).catch(()=>{});' +
    'addEventListener("DOMContentLoaded",()=>{signal("ready");let sent=false;' +
    'const frame=()=>{if(sent||document.hidden)return;requestAnimationFrame(()=>requestAnimationFrame(()=>{' +
    'if(!sent&&!document.hidden){sent=true;signal("frame");}}));};frame();addEventListener("visibilitychange",frame);});</script>';
}

async function sample({ executable, build, count, deadlineMs }) {
  if (![1, 2].includes(count) || !path.isAbsolute(executable)) throw new Error('Invalid native startup control');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dex-native-startup-control-'));
  const milestones = [], ready = new Set(), frames = new Set();
  let child, exited, start, elapsed;
  let finish;
  const complete = new Promise(resolve => { finish = resolve; });
  const enough = () => {
    if (elapsed === undefined && milestones.some(entry => entry.phase === 'shell-ready') && ready.size === count && frames.size > 0) {
      elapsed = Math.round(performance.now() - start);
      finish('ready');
    }
  };
  const fixture = http.createServer((req, res) => {
    const match = /^\/(page|ready|frame)\/([12])$/.exec(req.url);
    const slot = Number(match?.[2]);
    if (!match || slot > count) { res.writeHead(404).end(); return; }
    const [, phase] = match;
    res.setHeader('Cache-Control', 'no-store');
    if (req.method === 'GET' && phase === 'page') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(html(slot));
    } else if (req.method === 'POST' && phase !== 'page') {
      (phase === 'ready' ? ready : frames).add(slot);
      res.writeHead(204).end();
      enough();
    } else res.writeHead(405).end();
  });
  let outcome = 'not-started';
  let childStopped = null;
  try {
    await new Promise((resolve, reject) => { fixture.once('error', reject); fixture.listen(0, '127.0.0.1', resolve); });
    const base = 'http://127.0.0.1:' + fixture.address().port;
    fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({
      onboardingDecision: 'finished', restoreSession: true, welcomeDaily: false,
    }));
    fs.writeFileSync(path.join(root, 'tabs.json'), JSON.stringify({
      windows: Array.from({ length: count }, (_, i) => ({ accountId: 'default', activeIndex: 0,
        tabs: [{ url: base + '/page/' + (i + 1), title: 'Native startup fixture' }] })),
    }));
    // Exclude the Playwright preload and debugger from this control.
    const { NODE_OPTIONS: _preload, ELECTRON_RUN_AS_NODE: _nodeMode, ...env } = process.env;
    start = performance.now();
    child = spawn(executable, ['.', '--user-data-dir=' + root, '--gpu=off'], {
      cwd: build, env: { ...env, DEX_AI_TEST: '1', DEX_E2E_STARTUP_TRACE: '1' },
      stdio: ['ignore', 'pipe', 'pipe'], windowsHide: false,
    });
    exited = new Promise(resolve => {
      child.once('exit', () => { finish('exited-before-ready'); resolve(true); });
      child.once('error', () => { finish('launch-error'); resolve(false); });
    });
    for (const stream of [child.stdout, child.stderr]) {
      readline.createInterface({ input: stream, crlfDelay: Infinity }).on('line', line => {
        const prefix = '[dex-startup] ';
        if (!line.startsWith(prefix)) return;
        const phase = milestoneNames.get(line.slice(prefix.length).trim());
        if (!phase || milestones.some(item => item.phase === phase)) return;
        milestones.push({ phase, ms: Math.round(performance.now() - start) });
        enough();
      });
    }
    outcome = await withDeadline(complete, deadlineMs, 'deadline');
  } finally {
    if (child) {
      if (child.exitCode === null && child.signalCode === null && child.pid) child.kill();
      childStopped = await withDeadline(exited, 8000, false);
      child.stdout.destroy(); child.stderr.destroy();
      if (!childStopped) child.unref();
    }
    fixture.closeAllConnections();
    await new Promise(resolve => fixture.close(resolve));
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 200 });
  }
  return { seededWindows: count, outcome, shellAndFixtureReadyMs: outcome === 'ready' ? elapsed : null,
    documentSlotsObserved: [...ready].sort(), visibleFrameCallbackSlots: [...frames].sort(), milestones, childStopped };
}

// Send the standard Windows close message to this owned shell only. This is
// not process termination, UI key injection, or a new browser control channel.
function requestWindowsClose(child, executable, launchedAt) {
  if (process.platform !== 'win32' || !Number.isInteger(child.pid) ||
      child.exitCode !== null || child.signalCode !== null) return Promise.resolve(false);
  const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script = "$ErrorActionPreference='Stop';" +
    "$p=[Diagnostics.Process]::GetProcessById([int]$env:DEX_CONTROL_PID);" +
    "$started=([DateTimeOffset]$p.StartTime).ToUnixTimeMilliseconds();" +
    "if ($p.MainModule.FileName -ine $env:DEX_CONTROL_EXE -or " +
    "[Math]::Abs($started-[long]$env:DEX_CONTROL_LAUNCHED_AT) -gt 5000 -or " +
    "$p.MainWindowHandle -eq [IntPtr]::Zero -or !$p.CloseMainWindow()) { exit 1 }; exit 0";
  return new Promise(resolve => {
    execFile(ps, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: true, timeout: 7000, maxBuffer: 8192,
      env: { ...process.env, DEX_CONTROL_PID: String(child.pid), DEX_CONTROL_EXE: executable,
        DEX_CONTROL_LAUNCHED_AT: String(launchedAt) },
    }, error => resolve(!error));
  });
}

async function sampleGraceful({ executable, build, deadlineMs, closeWindow = requestWindowsClose }) {
  if (!path.isAbsolute(executable)) throw new Error('Invalid graceful startup control');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dex-native-graceful-control-'));
  const result = { scenario: 'one-window-ordinary-link-graceful-restart', initial: null,
    browserWroteSelectedFixture: false, restart: null };
  let active;
  const route = '/favorite/1';
  const fixture = http.createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.method === 'GET' && req.url === route) {
      if (active?.phase === 'running') active.row.fixtureRequested = true;
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(html(1));
    } else if (req.method === 'POST' && (req.url === '/ready/1' || req.url === '/frame/1')) {
      if (active?.phase === 'running' && active.row.fixtureRequested) {
        if (req.url === '/ready/1') active.row.documentReady = true;
        else active.row.visibleFrameCallback = true;
        active.check();
      }
      res.writeHead(204).end();
    } else res.writeHead(404).end();
  });
  async function run(args) {
    const row = { outcome: 'not-started', shellReady: false, fixtureRequested: false, documentReady: false,
      visibleFrameCallback: false, readyMs: null, closeMessageSent: false, cleanExit: false, ownedChildStopped: false };
    const launchedAt = Date.now(), start = performance.now();
    let finish, child;
    const readiness = new Promise(resolve => { finish = resolve; });
    const stage = { phase: 'running', row, check() {
      if (row.shellReady && row.documentReady && row.visibleFrameCallback && row.readyMs === null) {
        row.readyMs = Math.round(performance.now() - start);
        finish('ready');
      }
    } };
    active = stage;
    const { NODE_OPTIONS: _preload, ELECTRON_RUN_AS_NODE: _nodeMode, ...env } = process.env;
    child = spawn(executable, ['.', '--user-data-dir=' + root, '--gpu=off', ...args], {
      cwd: build, env: { ...env, DEX_AI_TEST: '1', DEX_E2E_STARTUP_TRACE: '1' },
      stdio: ['ignore','pipe','pipe'], windowsHide: false,
    });
    const exited = new Promise(resolve => {
      child.once('exit', (code, signal) => { finish('exited-before-ready'); resolve({ code, signal }); });
      child.once('error', () => { finish('launch-error'); resolve(null); });
    });
    for (const stream of [child.stdout, child.stderr]) {
      readline.createInterface({ input: stream, crlfDelay: Infinity }).on('line', line => {
        if (line.trim() === '[dex-startup] first shell ready') { row.shellReady = true; stage.check(); }
      });
    }
    try {
      row.outcome = await withDeadline(readiness, deadlineMs, 'deadline');
      stage.phase = 'closing';
      if (row.outcome === 'ready') row.closeMessageSent = await closeWindow(child, executable, launchedAt);
      const exit = row.closeMessageSent ? await withDeadline(exited, 10000, null) : null;
      row.cleanExit = exit?.code === 0 && exit.signal === null;
      row.ownedChildStopped = exit !== null;
    } finally {
      active = null;
      if (!row.ownedChildStopped) {
        if (child.exitCode === null && child.signalCode === null && child.pid) child.kill();
        row.ownedChildStopped = (await withDeadline(exited, 8000, null)) !== null;
        if (!row.ownedChildStopped) child.unref();
      }
      child.stdout.destroy(); child.stderr.destroy();
    }
    return row;
  }
  try {
    await new Promise((resolve, reject) => { fixture.once('error', reject); fixture.listen(0,'127.0.0.1',resolve); });
    const url = 'http://127.0.0.1:' + fixture.address().port + route;
    fs.writeFileSync(path.join(root,'settings.json'),JSON.stringify({
      onboardingDecision:'finished', restoreSession:true, welcomeDaily:false,
    }));
    // Cold launch via the existing external-link entry point. No tabs file
    // is planted. The second launch receives no URL at all.
    result.initial = await run([url]);
    if (result.initial.cleanExit) {
      try {
        const { windows } = JSON.parse(fs.readFileSync(path.join(root,'tabs.json'),'utf8'));
        result.browserWroteSelectedFixture = Array.isArray(windows) && windows.length === 1 &&
          windows[0].tabs?.[windows[0].activeIndex]?.url === url;
      } catch (error) {
        if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
      }
      if (result.browserWroteSelectedFixture) result.restart = await run([]);
    }
  } finally {
    fixture.closeAllConnections();
    await new Promise(resolve => fixture.close(resolve));
    fs.rmSync(root,{ recursive:true, force:true, maxRetries:6, retryDelay:200 });
  }
  return result;
}

async function main() {
  if (process.platform !== 'win32') throw new Error('Windows qualification control only');
  const build = path.resolve(__dirname, '..');
  const output = path.join(build, 'test-results-native-startup-control');
  const report = { schema: 1, mode: 'independent seeded source Electron', attempts: [] };
  const deadlineMs = Number(process.env.E2E_LAUNCH_TIMEOUT_MS) || 55000;
  const executable = require('electron');
  if (process.argv[2] === '--graceful') {
    const graceful = await sampleGraceful({ executable, build, deadlineMs });
    fs.mkdirSync(output, { recursive: true });
    fs.writeFileSync(path.join(output, 'graceful-restart.json'), JSON.stringify({ schema:1, ...graceful },null,2));
    console.log('[native-graceful-restart] ' + JSON.stringify(graceful));
    if (!graceful.browserWroteSelectedFixture ||
        [graceful.initial, graceful.restart].some(row => row?.outcome !== 'ready' || !row.cleanExit)) process.exitCode = 1;
    return;
  }
  try {
    for (const count of [1, 2, 1, 2]) {
      const row = await sample({ executable, build, count, deadlineMs });
      report.attempts.push(row);
      console.log('[native-startup-control] ' + JSON.stringify(row));
    }
  } finally {
    fs.mkdirSync(output, { recursive: true });
    fs.writeFileSync(path.join(output, 'readiness.json'), JSON.stringify(report, null, 2));
  }
  if (report.attempts.some(row => row.outcome !== 'ready' || !row.childStopped)) process.exitCode = 1;
}

if (require.main === module) main().catch(error => {
  console.error('[native-startup-control] could not complete the synthetic control:', error.code || error.name);
  process.exitCode = 1;
});
module.exports = { sample, sampleGraceful };
