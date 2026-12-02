'use strict';

// Test-only wrapper: retain method names/IDs, never CDP parameters/results,
// synthetic profile contents, debugger endpoints or raw protocol traces.
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const readline = require('node:readline');
const { performance } = require('node:perf_hooks');

const methods = new Set([
  'Browser.getVersion', 'Target.setAutoAttach', 'Target.getTargetInfo', 'Target.attachedToTarget',
  'Target.detachFromTarget', 'Target.detachedFromTarget', 'Target.targetInfoChanged',
  'Runtime.enable', 'Runtime.evaluate', 'Runtime.executionContextCreated',
  'Inspector.enable', 'Page.enable', 'Page.getFrameTree', 'Page.lifecycleEvent',
  'Runtime.runIfWaitingForDebugger',
]);
const labels = new Set(['bookmark:fresh', 'bookmark:restart', 'search:fresh', 'search:restart',
  'bookmark-one:fresh', 'bookmark-one:restart']);
const isBoundary = value => /^(?:chromium:(?:initialize|target-barrier|initial-pages)|node:(?:initialize|runtime-enable|playwright-run)):(?:begin|ok)$/.test(value);
const pagePhases = new Set(['created','detached','initial-frame','committed-frame','commands-ready','commands-error','waiting','ready','resolved-error','rejected']);
const pageKinds = new Set(['blank','shell','local-file','new-tab','bookmarks','settings','welcome','internal','preview','extension','devtools','web','other','unknown']);
const phases = new Set(['attach:begin', 'attach:ok', 'attach:failed', 'window:ok', 'window:failed', 'dom:ok', 'dom:failed', 'fixture:ok']);

function protocolSample(line) {
  const match = line.match(/pw:protocol\s+(?:SEND ►|◀ RECV)\s+(\{.*\})(?:\s+\+\d+(?:ms|s))?\s*$/);
  if (!match) return null;
  try {
    const message = JSON.parse(match[1]);
    const method = methods.has(message.method) ? message.method : undefined;
    if (!method && (message.method || !Number.isSafeInteger(message.id))) return null;
    let checkpoint;
    if (method === 'Runtime.evaluate') {
      if (message.params?.expression === '__playwright_run()') checkpoint = 'playwright-run';
      if (message.params?.expression === "require('electron')") checkpoint = 'electron-module';
    } else if (method === 'Target.attachedToTarget' && ['page','other','iframe','worker'].includes(message.params?.targetInfo?.type)) {
      checkpoint = message.params.targetInfo.type;
    }
    return {
      dir: line.includes('SEND ►') ? 'send' : 'receive',
      ...(Number.isSafeInteger(message.id) ? { id: message.id } : {}),
      ...(method ? { method } : {}),
      ...(checkpoint ? { checkpoint } : {}),
      scoped: Boolean(message.sessionId),
      ...(message.error ? { error: true } : {}),
    };
  } catch { return null; }
}

function main() {
  const root = path.join(__dirname, '..');
  const output = path.join(root, 'test-results-startup-repeat');
  const preload = path.join(__dirname, 'playwright-electron-startup-probe.cjs').replace(/\\/g, '/');
  const nodeOptions = [process.env.NODE_OPTIONS, '--require="' + preload + '"'].filter(Boolean).join(' ');
  const child = spawn(process.execPath, [require.resolve('@playwright/test/cli'), 'test',
    'e2e/bookmark-bar.spec.js', 'e2e/search-keywords.spec.js',
    '--grep', 'nested bookmark folders|explicit address shortcuts', '--output=test-results-startup-repeat',
    '--workers=1', '--repeat-each=2', '--reporter=list,github',
  ], {
    cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, DEBUG: 'pw:browser,pw:api,pw:protocol', DEBUG_COLORS: '0',
      DEX_E2E_STARTUP_TRACE: '1', DEX_E2E_STARTUP_DETAIL: '1', DEX_E2E_BOOKMARK_COHORT: '1', NODE_OPTIONS: nodeOptions },
  });
  const started = performance.now(), attempts = [];
  let current = null, probeLoads = 0, probeUnavailable = 0;
  const time = () => Math.round(performance.now() - started);
  const end = () => { if (current) current = null; };
  for (const [reader, target] of [[child.stdout, process.stdout], [child.stderr, process.stderr]]) {
    readline.createInterface({ input: reader, crlfDelay: Infinity }).on('line', line => {
      const boundary = line.match(/\[startup-boundary\] ([a-z:-]+)\s*$/)?.[1];
      if (boundary === 'probe-active') probeLoads++;
      if (boundary === 'probe-unavailable') probeUnavailable++;
      if (boundary && isBoundary(boundary) && current && current.boundaries.length < 64) {
        current.boundaries.push({ name:boundary, atMs:time() });
      }
      const previous = line.match(/\[startup-restart\] (bookmark|bookmark-one|search) exit=(true|false) windows=(\d+)\s*$/);
      if (previous) {
        if (current && current.label === previous[1] + ':fresh') {
          current.beforeRestart = { exitObserved:previous[2]==='true', windows:Number(previous[3]) };
          end();
        }
      }
      const page = line.match(/\[startup-page\] (\d+) ([a-z-]+) ([a-z-]+)\s*$/);
      if (line.includes('[startup-page]')) {
        if (page && current?.phases.at(-1)?.phase === 'attach:begin' && pagePhases.has(page[2]) && pageKinds.has(page[3])) {
          if (current.pages.length < 80) current.pages.push({ id:Number(page[1]), phase:page[2], kind:page[3], atMs:time() });
          else current.pagesTruncated = true;
        }
        return;
      }
      if (line.includes('pw:protocol')) {
        if (current && current.phases.at(-1)?.phase === 'attach:begin') {
          const sample = protocolSample(line);
          if (sample && current.protocol.length < 180) current.protocol.push({ atMs:time(), ...sample });
          else if (sample) current.protocolTruncated = true;
        }
        return;
      }
      const marker = line.match(/\[startup-phase\]\s+(\{[^\r\n]*\})/);
      if (marker) {
        try {
          const { label, attempt, phase, elapsedMs } = JSON.parse(marker[1]);
          if (labels.has(label) && Number.isInteger(attempt) && attempt >= 1 && attempt <= 4 &&
              phases.has(phase) && Number.isSafeInteger(elapsedMs)) {
            if (phase === 'attach:begin' && attempts.length < 32) {
              current = { label, attempt, atMs: time(), phases: [], protocol: [], boundaries: [], pages: [] };
              attempts.push(current);
            }
            if (current?.label === label && current.attempt === attempt) current.phases.push({ phase, elapsedMs, atMs: time() });
            if (phase.endsWith(':failed') || (phase === 'fixture:ok' && label.endsWith(':restart'))) end();
          }
        } catch { /* malformed diagnostic does not affect the test exit */ }
      }
      // Normal Playwright phase/assertion logs remain available. Raw protocol
      // messages above are not forwarded, even outside a sampled attempt.
      target.write(line + '\n');
    });
  }
  child.on('error', error => console.error('[startup-repeat] ' + error.code));
  child.on('close', (code, signal) => {
    const fixtureLegs = labels.size * 2;
    const initial = attempts.filter(a => a.attempt === 1);
    const failed = initial.filter(a => !a.phases.some(m => m.phase === 'dom:ok'));
    for (const attempt of attempts) {
      // Do not infer a missing target was never created. Missing/truncated
      // observations are unknown; only summarize the observed waiting pages.
      const waiting = [...new Set(attempt.pages.filter(p=>p.phase==='waiting').map(p=>p.id))];
      attempt.initialPages = waiting.map(id => {
        const page = attempt.pages.filter(p=>p.id===id);
        const terminal = page.find(p=>['ready','resolved-error','rejected'].includes(p.phase));
        return { id, kind:page.at(-1).kind, created:page.some(p=>p.phase==='created'),
          detached:page.some(p=>p.phase==='detached'), commandsReady:page.some(p=>p.phase==='commands-ready'),
          outcome:terminal?.phase ?? (attempt.pagesTruncated ? 'unknown' : 'not-observed') };
      });
    }
    fs.mkdirSync(output, { recursive: true });
    fs.writeFileSync(path.join(output, 'startup-phases.json'), JSON.stringify({
      schema: 3, probeLoads, probeUnavailable, fixtureLegs, firstAttemptsSeen: initial.length, firstAttemptsNotReady: failed.length,
      testExit: code, interrupted: Boolean(signal), attempts,
      note: 'Combined Node and Chromium protocol streams may reuse IDs; correlate only when unambiguous.',
    }, null, 2));
    console.log('[startup-repeat] first-attempt ready: ' + (initial.length - failed.length) + '/' + initial.length +
      ' observed legs; ' + fixtureLegs + ' expected if every fixture reaches fresh and restart.');
    process.exitCode = code ?? 1;
  });
}

if (require.main === module) main();
module.exports = { protocolSample };
