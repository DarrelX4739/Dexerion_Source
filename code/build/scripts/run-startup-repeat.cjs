'use strict';

// Test-only wrapper: retain method names/IDs, never CDP parameters/results,
// synthetic profile contents, debugger endpoints or raw protocol traces.
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const readline = require('node:readline');
const { performance } = require('node:perf_hooks');
const { sanitizeWindowSample, calibrationPassed } = require('../e2e/windows-launch-witness.cjs');

const methods = new Set([
  'Browser.getVersion', 'Target.setAutoAttach', 'Target.getTargetInfo', 'Target.attachedToTarget',
  'Target.detachFromTarget', 'Target.detachedFromTarget', 'Target.targetInfoChanged',
  'Runtime.enable', 'Runtime.evaluate', 'Runtime.executionContextCreated',
  'Inspector.enable', 'Page.enable', 'Page.getFrameTree', 'Page.lifecycleEvent',
  'Runtime.runIfWaitingForDebugger',
]);
const labels = new Set(['bookmark:fresh', 'bookmark:restart', 'search:fresh', 'search:restart',
  'bookmark-one:fresh', 'bookmark-one:restart', 'popup:fresh', 'popup:restart']);
const isBoundary = value => /^(?:chromium:(?:initialize|target-barrier|initial-pages)|node:(?:initialize|runtime-enable|playwright-run)):(?:begin|ok)$/.test(value);
const pagePhases = new Set(['created','detached','initial-frame','committed-frame','commands-ready','commands-error','gate-initial-empty','gate-initial-committed','navigation-settled','navigation-rejected','has-opener','prerender','waiting','ready','resolved-error','rejected']);
const pageKinds = new Set(['initial-empty','about-blank','shell','options-menu','local-file','new-tab','bookmarks','settings','welcome','internal','preview','extension','devtools','search-loopback-fixture','web','other','unknown']);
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

// A URL category reports what the observed target advertised or committed, not
// which native window owns it. Never query a page or infer ownership from focus.
function initialBarrierEvidence(attempt) {
  const began = attempt.boundaries.find(b => b.name === 'chromium:initial-pages:begin');
  if (!began || attempt.boundaries.some(b => b.name === 'chromium:initial-pages:ok') ||
      !attempt.phases.some(p => p.phase === 'attach:failed')) return null;
  const clipped = Boolean(attempt.probePagesLimitHit || attempt.pagesDroppedObserved);
  const members = attempt.initialPages;
  const memberIds = new Set(members.map(p => p.id));
  const kind = k => pageKinds.has(k) ? k : null;
  const terminal = p => ['ready','resolved-error','rejected'].includes(p.outcome);
  // Keep the potentially stalled members first if there were many initial pages.
  const ordered = [...members.filter(p => !terminal(p)), ...members.filter(terminal)];
  const pages = ordered.slice(0, 8).map(p => {
    const sources = [['commit',kind(p.committedFrameKind)], ['initial-frame',kind(p.initialFrameKind)], ['target',kind(p.createdKind)]];
    const evidence = sources.find(([,value]) => value && !['unknown','initial-empty','about-blank'].includes(value));
    const urlKind = evidence?.[1] || null;
    const roleHint = urlKind === 'shell' ? 'shell-url' :
      ['bookmarks','new-tab','welcome','settings','search-loopback-fixture'].includes(urlKind) ? 'tab-url' : 'unknown';
    return { ordinal:p.id, roleHint, roleSource:roleHint === 'unknown' ? null : evidence[0],
      initialFrame:kind(p.initialFrameKind), lastCommit:kind(p.committedFrameKind),
      commandsReady:p.commandsReady, navGate:p.navGate, navigation:p.navOutcome,
      settlement:terminal(p) ? p.outcome : clipped ? 'unknown' : 'no-terminal-observed' };
  });
  // These documents committed while the barrier was open; their wait was not
  // observed. They are context, not extra barrier members or native windows.
  const commits = new Map();
  for (const p of attempt.pages) {
    if (p.atMs >= began.atMs && p.phase === 'committed-frame' && !memberIds.has(p.id) && kind(p.kind))
      commits.set(p.id, kind(p.kind));
  }
  return { clipped, observedWaits:members.length, omittedWaits:members.length-pages.length, pages,
    otherObservedCommits:[...commits].slice(0, 4).map(([ordinal,kind]) => ({ ordinal,kind })),
    omittedOtherCommits:Math.max(0, commits.size-4) };
}

const restorePhases = ['allocated','shell-loaded','session-applied','library-view','library-loaded'];
function restoreMilestone(line) {
  const m = line.match(/\[dex-restore-lifecycle\] ([12]) ([a-z-]+)\s*$/);
  return m && restorePhases.includes(m[2]) ? {ordinal:Number(m[1]), milestone:m[2]} : null;
}

// Match the child stdout relay, not a replayed error block or a late
// line from a child that the preceding attempt was already tearing down.
function relayedRestoreMilestone(line, launchPid) {
  const m = line.match(/pw:browser \[pid=(\d+)\]\[out\] (\[dex-restore-lifecycle\] .*)$/);
  return m && m[1] === launchPid ? restoreMilestone(m[2]) : null;
}

function main() {
  const root = path.join(__dirname, '..');
  const full = process.argv.includes('--full');
  const onePair = !full && process.argv.includes('--bookmark-one-pair');
  const paired = !full && (onePair || process.argv.includes('--bookmark-pair'));
  const bookmarkWitness = !full && !paired && process.argv.includes('--bookmark-restart-witness');
  const bookmarkLifecycle = !full && !paired && !bookmarkWitness && process.argv.includes('--bookmark-lifecycle');
  const focusedLifecycle = !full && !paired && !bookmarkWitness && !bookmarkLifecycle &&
    process.platform === 'win32' && process.env.DEX_E2E_FOCUSED_BOOKMARK_LIFECYCLE === '1';
  const captureLifecycle = bookmarkLifecycle || focusedLifecycle;
  const witnessLabel = bookmarkWitness ? 'bookmark:restart' : 'search:restart';
  const output = path.join(root, full ? 'test-results-startup-full' : paired ? 'test-results-bookmark-pair' :
    bookmarkWitness ? 'test-results-bookmark-restart-witness' : bookmarkLifecycle ? 'test-results-bookmark-lifecycle' : 'test-results-startup-repeat');
  const attemptLimit = full ? 512 : 32;
  const testArgs = full ? ['--workers=1', '--reporter=list,github,json'] : paired ? [
    'e2e/bookmark-bar.spec.js', '--grep', onePair ? 'paired two-window restart: paired-(attach|native)-1' :
      'paired two-window restart', '--output=test-results-bookmark-pair',
    '--workers=1', '--reporter=list,github,json',
  ] : bookmarkWitness ? [
    'e2e/bookmark-bar.spec.js', '--grep', 'nested bookmark folders organize links without moving the bar or mixing profiles across restart$',
    '--output=test-results-bookmark-restart-witness', '--workers=1', '--reporter=list,github',
  ] : bookmarkLifecycle ? [
    'e2e/bookmark-bar.spec.js', '--grep','nested bookmark folders','--output=test-results-bookmark-lifecycle',
    '--workers=1','--reporter=list,github',
  ] : [
    'e2e/bookmark-bar.spec.js', 'e2e/search-keywords.spec.js',
    '--grep', 'nested bookmark folders|explicit address shortcuts', '--output=test-results-startup-repeat',
    '--workers=1', '--repeat-each=2', '--reporter=list,github',
  ];
  const preload = path.join(__dirname, 'playwright-electron-startup-probe.cjs').replace(/\\/g, '/');
  const nodeOptions = [process.env.NODE_OPTIONS, '--require="' + preload + '"'].filter(Boolean).join(' ');
  const witnessEnabled = !full && !paired && process.platform === 'win32' &&
    process.env.DEX_E2E_WINDOWS_LAUNCH_WITNESS === '1' && calibrationPassed(root);
  if (!full && !paired && process.env.DEX_E2E_WINDOWS_LAUNCH_WITNESS === '1')
    console.log('[startup-native-control] '+(witnessEnabled ? 'validated' : 'not-validated; passive scope disabled'));
  if (bookmarkWitness && !witnessEnabled) {
    console.error('[bookmark-restart-witness] calibration unavailable; no comparison launched');
    process.exitCode = 1;
    return;
  }
  const child = spawn(process.execPath, [require.resolve('@playwright/test/cli'), 'test', ...testArgs], {
    cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, DEBUG: full ? '' : 'pw:browser,pw:api,pw:protocol', DEBUG_COLORS: '0',
      DEX_E2E_STARTUP_TRACE: '1', DEX_E2E_STARTUP_DETAIL: '1',
      DEX_E2E_STARTUP_FULL: full ? '1' : '0',
      DEX_E2E_WINDOWS_LAUNCH_WITNESS: witnessEnabled ? '1' : '0',
      DEX_E2E_BOOKMARK_RESTART_WITNESS: bookmarkWitness ? '1' : '0',
      DEX_E2E_BOOKMARK_LIFECYCLE: captureLifecycle ? '1' : '0',
      DEX_E2E_BOOKMARK_COHORT: full || paired || bookmarkWitness ? '0' : '1',
      ...(paired ? { DEX_E2E_BOOKMARK_NATIVE_PAIR:'1' } : {}),
      ...(onePair ? { DEX_E2E_BOOKMARK_PAIR_BLOCK:'1' } : {}), NODE_OPTIONS: nodeOptions },
  });
  const started = performance.now(), attempts = [];
  let current = null, probeLoads = 0, probeUnavailable = 0, attemptsDropped = 0;
  const time = () => Math.round(performance.now() - started);
  let launchPid = null;
  const end = () => { current = null; launchPid = null; };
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
      if (captureLifecycle && current?.phases.at(-1)?.phase === 'attach:begin') {
        const launched = line.match(/pw:browser <launched> pid=(\d+)\s*$/);
        if (launched && !launchPid) launchPid = launched[1];
      }
      if (line.includes('[dex-restore-lifecycle]')) {
        const row=relayedRestoreMilestone(line, launchPid);
        if (captureLifecycle && row && ['bookmark:restart','bookmark-one:restart'].includes(current?.label) &&
            current.phases.at(-1)?.phase==='attach:begin') {
          const milestones=current.restoreMilestones ||= [];
          if (!milestones.some(m=>m.ordinal===row.ordinal && m.milestone===row.milestone)) {
            const evidence={...row,atMs:time()};
            milestones.push(evidence);
            target.write('[startup-restore-lifecycle] '+JSON.stringify({
              label:current.label, worker:current.worker, launch:current.launch, attempt:current.attempt, ...evidence
            })+'\n');
          }
        }
        return;
      }
      if (line.includes('[startup-page-limit]')) {
        if (current?.phases.at(-1)?.phase === 'attach:begin') current.probePagesLimitHit = true;
        return;
      }
      const page = line.match(/\[startup-page\] (\d+) ([a-z-]+) ([a-z-]+)\s*$/);
      if (line.includes('[startup-page]')) {
        if (page && current?.phases.at(-1)?.phase === 'attach:begin' && pagePhases.has(page[2]) && pageKinds.has(page[3])) {
          const kind=page[3]==='search-loopback-fixture' && current.label!=='search:restart' ? 'web' : page[3];
          if (current.pages.length < 80) current.pages.push({ id:Number(page[1]), phase:page[2], kind, atMs:time() });
          else current.pagesDroppedObserved = (current.pagesDroppedObserved || 0) + 1;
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
      const nativePrefix = '[startup-native-window] ';
      const nativeAt = line.indexOf(nativePrefix);
      if (nativeAt >= 0) {
        try {
          const row = JSON.parse(line.slice(nativeAt + nativePrefix.length));
          const { label, worker, launch, attempt, slot, elapsedMs } = row;
          const sample = sanitizeWindowSample(row);
          if (witnessEnabled && label === witnessLabel && current?.label === label &&
              current.worker === worker && current.launch === launch && current.attempt === attempt &&
              current.phases.at(-1)?.phase === 'attach:begin' && ['early','late'].includes(slot) &&
              Number.isSafeInteger(elapsedMs) && elapsedMs >= 0 && elapsedMs <= 55000 && sample &&
              (sample.outcome !== 'sampled' || sample.sampledMs <= elapsedMs)) {
            const checkpoints = current.nativeWindowCheckpoints ||= [];
            if (!checkpoints.some(checkpoint => checkpoint.slot === slot)) {
              const evidence = { slot, elapsedMs, ...sample };
              checkpoints.push(evidence);
              target.write('[startup-native-window] ' + JSON.stringify({ label, worker, launch, attempt, ...evidence }) + '\n');
            }
          }
        } catch { /* No unvalidated diagnostic is forwarded. */ }
        return;
      }
      const marker = line.match(/\[startup-phase\]\s+(\{[^\r\n]*\})/);
      if (marker) {
        try {
          const { label, worker, launch, attempt, phase, elapsedMs } = JSON.parse(marker[1]);
          if ((labels.has(label) || (full && /^suite:[a-z0-9][a-z0-9-]{0,66}$/.test(label))) &&
              Number.isSafeInteger(worker) && worker >= 0 && Number.isSafeInteger(launch) && launch > 0 &&
              Number.isInteger(attempt) && attempt >= 1 && attempt <= 4 && phases.has(phase) && Number.isSafeInteger(elapsedMs)) {
            if (phase === 'attach:begin') {
              end();
              if (attempts.length < attemptLimit) {
                current = { label, worker, launch, attempt, atMs: time(), phases: [], protocol: [], boundaries: [], pages: [] };
                attempts.push(current);
              } else attemptsDropped++;
            }
            if (current?.label === label && current.worker === worker && current.launch === launch && current.attempt === attempt) {
              current.phases.push({ phase, elapsedMs, atMs: time() });
              if (phase.endsWith(':failed') || (phase === 'fixture:ok' && label.endsWith(':restart'))) end();
            }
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
    const fixtureLegs = full ? null : paired ? 6 : bookmarkWitness ? 2 : bookmarkLifecycle ? 4 : labels.size * 2;
    const initial = attempts.filter(a => a.attempt === 1);
    const failed = initial.filter(a => !a.phases.some(m => m.phase === 'dom:ok'));
    let loggedBarriers = 0;
    for (const attempt of attempts) {
      // Do not infer a missing target was never created. Missing/truncated
      // observations are unknown; only summarize the observed waiting pages.
      const waiting = [...new Set(attempt.pages.filter(p=>p.phase==='waiting').map(p=>p.id))];
      attempt.initialPages = waiting.map(id => {
        const page = attempt.pages.filter(p=>p.id===id);
        const terminal = page.find(p=>['ready','resolved-error','rejected'].includes(p.phase));
        const phase = name => page.find(p=>p.phase===name);
        const unavailable = attempt.probePagesLimitHit || attempt.pagesDroppedObserved;
        return { id, kind:page.at(-1).kind, createdKind:phase('created')?.kind ?? null,
          initialFrameKind:phase('initial-frame')?.kind ?? null,
          committedFrameKind:page.findLast(p=>p.phase==='committed-frame')?.kind ?? null,
          detached:Boolean(phase('detached')), commandsReady:Boolean(phase('commands-ready')),
          openerObserved:Boolean(phase('has-opener')), prerenderObserved:Boolean(phase('prerender')),
          navGate:phase('gate-initial-empty') ? 'initial-empty' : phase('gate-initial-committed') ? 'initial-committed' : 'not-observed',
          navOutcome:phase('navigation-settled') ? 'settled' : phase('navigation-rejected') ? 'rejected' : unavailable ? 'unknown' : 'not-observed',
          outcome:terminal?.phase ?? (unavailable ? 'unknown' : 'not-observed') };
      });
      const evidence = initialBarrierEvidence(attempt);
      if (evidence) {
        attempt.initialBarrier = evidence;
        if (loggedBarriers++ < 12) console.log('[startup-initial-barrier] ' + JSON.stringify({
          label:attempt.label, worker:attempt.worker, launch:attempt.launch, attempt:attempt.attempt, ...evidence,
        }));
      }
    }
    fs.mkdirSync(output, { recursive: true });
    fs.writeFileSync(path.join(output, 'startup-phases.json'), JSON.stringify({
      schema: 6, mode: full ? 'full' : paired ? 'bookmark-pair-attachment-only' :
        bookmarkWitness ? 'bookmark-matched-pending-attach' : bookmarkLifecycle ? 'bookmark-restore-lifecycle' : 'focused', probeLoads, probeUnavailable, fixtureLegs,
      attemptsObserved: attempts.length, attemptsDropped, witnessEnabled, captureLifecycle,
      firstAttemptsSeen: initial.length, firstAttemptsNotReady: failed.length,
      testExit: code, interrupted: Boolean(signal),
      attempts: full ? attempts.filter(a => !a.phases.some(m => m.phase === 'dom:ok')) : attempts,
      note: 'Full mode covers only the shared launch helper and retains incomplete-readiness attempts; a missing event is not evidence of a nonexistent page. Fixed CDP URL categories and separate, optional counted native-window observations do not link a target to a window.',
    }, null, 2));
    console.log('[startup-repeat] first-attempt ready: ' + (initial.length - failed.length) + '/' + initial.length +
      (full ? ' observed shared-harness launches.' : ' observed legs; ' + fixtureLegs + ' expected if every fixture reaches fresh and restart.'));
    process.exitCode = code ?? 1;
  });
}

if (require.main === module) main();
module.exports = { protocolSample, initialBarrierEvidence, restoreMilestone, relayedRestoreMilestone };
