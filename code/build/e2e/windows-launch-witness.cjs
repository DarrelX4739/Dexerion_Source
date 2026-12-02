'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');

const outcomes = new Set(['sampled','child-not-observed','child-ambiguous','child-changed','enum-unavailable','observer-unavailable']);
const fields = ['roots','visible','minimized','nonempty','displayCandidates'];
function sanitizeWindowSample(row) {
  const { outcome } = row || {};
  if (!outcomes.has(outcome)) return null;
  if (outcome !== 'sampled') return { outcome };
  const bounded = (n,max) => Number.isSafeInteger(n) && n >= 0 && n <= max;
  if (!bounded(row.sampledMs,55000) || !bounded(row.roots,64) ||
      !fields.every(key=>bounded(row[key],row.roots)) ||
      row.displayCandidates > Math.min(row.visible,row.nonempty,row.roots-row.minimized)) return null;
  return Object.fromEntries([['outcome',outcome],['sampledMs',row.sampledMs], ...fields.map(key=>[key,row[key]])]);
}

// Only on the gated Windows focused two-window fixture, and only while
// Playwright is still attaching. No waits or UI calls in the launch path.
function observeWindowsLaunch({ executable, profile, write }) {
  if (process.platform !== 'win32' || process.env.DEX_E2E_WINDOWS_LAUNCH_WITNESS !== '1') return () => {};
  const start = Date.now();
  const timers = [], children = new Set();
  let waiting = true;
  const cmd = process.env.ComSpec || path.join(process.env.SystemRoot || 'C:\\Windows','System32','cmd.exe');
  const ps = path.join(process.env.SystemRoot || 'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
  const shellEnv = {};
  for (const key of ['SystemRoot','SystemDrive','WINDIR','PATH','TEMP','TMP','LOCALAPPDATA']) {
    if (process.env[key] !== undefined) shellEnv[key] = process.env[key];
  }
  for (const [slot, delay] of [['early',8000],['late',42000]]) {
    const timer = setTimeout(() => {
      if (!waiting) return;
      try {
        const command = fs.readFileSync(path.join(__dirname,'windows-launch-witness.ps1'),'utf8');
        const child = execFile(ps,['-NoLogo','-NoProfile','-NonInteractive','-Command',command],{
          windowsHide:true, timeout:6500, maxBuffer:8192,
          env:{ ...shellEnv, DEX_WITNESS_PARENT:String(process.pid), DEX_WITNESS_START:String(start),
            DEX_WITNESS_EXE:executable, DEX_WITNESS_PROFILE:profile, DEX_WITNESS_CMD:cmd },
        }, (error, stdout) => {
          children.delete(child);
          if (!waiting) return;
          let sample;
          if (!error) {
            try { sample=sanitizeWindowSample(JSON.parse(stdout)); } catch {}
          }
          write(slot,sample || {outcome:'observer-unavailable'});
        });
        children.add(child);
      } catch { if (waiting) write(slot,{outcome:'observer-unavailable'}); }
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

module.exports = { observeWindowsLaunch, sanitizeWindowSample };
