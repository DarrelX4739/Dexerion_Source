'use strict';

// Source Electron control: no Playwright, inspector, debugger, application
// injection, public fixture, or real user profile.
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const { spawn } = require('node:child_process');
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

async function main() {
  if (process.platform !== 'win32') throw new Error('Windows qualification control only');
  const build = path.resolve(__dirname, '..');
  const output = path.join(build, 'test-results-native-startup-control');
  const report = { schema: 1, mode: 'independent seeded source Electron', attempts: [] };
  const deadlineMs = Number(process.env.E2E_LAUNCH_TIMEOUT_MS) || 55000;
  const executable = require('electron');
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
module.exports = { sample };
