'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { performance } = require('node:perf_hooks');

const scriptOutcomes = new Set(['sampled','child-not-observed','child-ambiguous','child-changed','enum-unavailable','script-failure']);
const hostOutcomes = new Set(['spawn-unavailable','spawn-error','deadline','exit-nonzero','exit-unknown','output-limit','json-invalid','json-unexpected']);
const scriptStages = new Set(['lookup','ownership','interop','enumeration']);
const fields = ['roots','visible','minimized','nonempty','displayCandidates'];
function sanitizeWindowSample(row) {
  const { outcome } = row || {};
  if (!scriptOutcomes.has(outcome) && !hostOutcomes.has(outcome) && outcome !== 'observer-unavailable') return null;
  const bounded = (n,max) => Number.isSafeInteger(n) && n >= 0 && n <= max;
  if (row.durationMs !== undefined && !bounded(row.durationMs,55000)) return null;
  const details = row.durationMs === undefined ? {} : { durationMs:row.durationMs };
  if (outcome === 'script-failure')
    return scriptStages.has(row.stage) ? { outcome,stage:row.stage,...details } : null;
  if (outcome !== 'sampled') return { outcome,...details };
  if (!bounded(row.sampledMs,55000) || !bounded(row.roots,64) ||
      !fields.every(key=>bounded(row[key],row.roots)) ||
      row.displayCandidates > Math.min(row.visible,row.nonempty,row.roots-row.minimized)) return null;
  return { outcome,...details,sampledMs:row.sampledMs,...Object.fromEntries(fields.map(key=>[key,row[key]])) };
}

function classifyProbe({ error, stdout, expired = false }) {
  if (expired) return {outcome:'deadline'};
  if (error) {
    if (error.code === 'ENOENT') return {outcome:'spawn-unavailable'};
    if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return {outcome:'output-limit'};
    if (Number.isInteger(error.code) && error.code !== 0) return {outcome:'exit-nonzero'};
    if (typeof error.code === 'string') return {outcome:'spawn-error'};
    return {outcome:'exit-unknown'};
  }
  let raw;
  try { raw=JSON.parse(stdout); } catch { return {outcome:'json-invalid'}; }
  if (!scriptOutcomes.has(raw?.outcome)) return {outcome:'json-unexpected'};
  // The monotonic duration is from this launcher, never subprocess output.
  const { durationMs:_ignore, ...result } = raw;
  return sanitizeWindowSample(result) || {outcome:'json-unexpected'};
}

// Same snapshot path for calibration and for the passive pending diagnostic.
const controlDir = 'test-results-window-witness-control';
const controlFile = 'calibration.json';
function calibrationPassed(buildDir) {
  try {
    const row = JSON.parse(fs.readFileSync(path.join(buildDir,controlDir,controlFile),'utf8'));
    const sample = sanitizeWindowSample(row.own);
    const excluded = sanitizeWindowSample(row.excluded);
    return row.validated === true && excluded?.outcome === 'child-not-observed' &&
      Number.isSafeInteger(excluded.durationMs) && sample?.outcome === 'sampled' &&
      Number.isSafeInteger(sample.durationMs) && sample.roots === 2 && sample.displayCandidates === 2;
  } catch { return false; }
}

const calibrationPhases = ['script-begin','lookup-begin','lookup-end','interop-begin','interop-end','enumeration-end'];
function phaseRecorder(now) {
  const rows = [];
  let tail = '';
  function consume(chunk) {
    const lines = (tail + String(chunk)).split(/\r?\n/);
    tail = lines.pop();
    if (tail.length > 64) tail = '';
    for (const line of lines) {
      const phase = calibrationPhases[rows.length];
      if (phase && line === 'dex-witness-phase:' + phase) rows.push({ phase, elapsedMs:now() });
    }
  }
  return { consume, receipt:()=>rows.slice() };
}

function sampleWindowsLaunch({ executable, profile, started, write, writePhases }) {
  const cmd = process.env.ComSpec || path.join(process.env.SystemRoot || 'C:\\Windows','System32','cmd.exe');
  const ps = path.join(process.env.SystemRoot || 'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
  const shellEnv = {};
  for (const key of ['SystemRoot','SystemDrive','WINDIR','PATH','TEMP','TMP','LOCALAPPDATA']) {
    if (process.env[key] !== undefined) shellEnv[key] = process.env[key];
  }
  const invoked = performance.now();
  const phases = writePhases ? phaseRecorder(()=>Math.round(performance.now()-invoked)) : null;
  let published = false, timer;
  function finish(proof) {
    if (published) return;
    published=true;
    clearTimeout(timer);
    const durationMs = Math.round(performance.now()-invoked);
    if (phases) writePhases(phases.receipt());
    write(sanitizeWindowSample({...proof,durationMs}) || {outcome:'exit-unknown'});
  }
  let command;
  try { command = fs.readFileSync(path.join(__dirname,'windows-launch-witness.ps1'),'utf8'); }
  catch { finish({outcome:'spawn-unavailable'}); return null; }
  try {
    const child = execFile(ps,['-NoLogo','-NoProfile','-NonInteractive','-Command',command],{
      windowsHide:true, maxBuffer:8192,
      env:{ ...shellEnv, DEX_WITNESS_PARENT:String(process.pid), DEX_WITNESS_START:String(started),
        DEX_WITNESS_EXE:executable, DEX_WITNESS_PROFILE:profile, DEX_WITNESS_CMD:cmd,
        DEX_WITNESS_PHASES:phases?'1':'0' },
    }, (error, stdout)=>finish(classifyProbe({error,stdout})));
    if (phases) child.stderr.on('data',phases.consume);
    timer=setTimeout(()=>{
      // Mark the explicit budget before terminating; a signal alone cannot
      // prove expiration. A late callback must not replace the outcome.
      finish(classifyProbe({expired:true}));
      try { child.kill(); } catch {}
    },Math.max(0,6500-(performance.now()-invoked)));
    timer.unref();
    return child;
  } catch (error) { finish(classifyProbe({error})); return null; }
}

// Only on a calibrated, gated Windows restart, and only while Playwright
// is still attaching. No waits or UI calls in the launch path.
function observeWindowsLaunch({ executable, profile, write }) {
  if (process.platform !== 'win32' || process.env.DEX_E2E_WINDOWS_LAUNCH_WITNESS !== '1') return () => {};
  const started = Date.now();
  const timers = [], children = new Set();
  let waiting = true;
  for (const [slot, delay] of [['early',8000],['late',42000]]) {
    const timer = setTimeout(() => {
      if (!waiting) return;
      let child;
      child = sampleWindowsLaunch({ executable,profile,started,write: sample=>{
        children.delete(child);
        if (waiting) write(slot,sample);
      } });
      if (child) children.add(child);
    },delay);
    timer.unref();
    timers.push(timer);
  }
  return () => {
    waiting=false;
    for (const timer of timers) clearTimeout(timer);
    for (const child of children) { try { child.kill(); } catch {} }
    children.clear();
  };
}

module.exports = { observeWindowsLaunch, sanitizeWindowSample, classifyProbe, sampleWindowsLaunch, phaseRecorder, calibrationPassed, controlDir, controlFile };
