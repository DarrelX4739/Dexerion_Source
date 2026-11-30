'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const vm = require('node:vm');
const { test } = require('node:test');
const autoplay = require('../../code/src/main/autoplay');
const source = fs.readFileSync(path.resolve(__dirname, '../../code/src/main/browser.js'), 'utf8');

function handler(name, env) {
  const start = source.indexOf(`  ipcMain.handle('dex:${name}',`);
  const end = source.indexOf('\n  });', start);
  assert(start >= 0 && end > start);
  let cb;
  vm.runInNewContext(source.slice(start, end + 6), {
    ...env, ipcMain: { handle: (_name, fn) => { cb = fn; } },
  });
  assert.equal(typeof cb, 'function');
  return cb;
}

test('update toggle saves only the requested setting and reports a rejected write', () => {
  const calls = [];
  let ok = true;
  const cb = handler('update-preference', {
    requireUpdateSettings: () => {},
    profile: { saveSettingsPatch: (patch) => { calls.push({ ...patch }); return ok; } },
  });
  assert.equal(cb({}, false), false);
  ok = false;
  assert.throws(() => cb({}, true), /Could not save/);
  assert.deepEqual(calls, [{ autoUpdate: false }, { autoUpdate: true }]);
  assert.throws(() => cb({}, 'yes'), /Invalid update preference/);
});

test('privacy change rolls back runtime autoplay when the settings save is rejected', () => {
  const state = { settings: { autoplayAllowedHosts: [], autoplayBlockedHosts: [], trackingMode: 'standard', httpsOnly: false } };
  const old = state.settings;
  const seen = [];
  const cb = handler('privacy-settings', {
    S: state, autoplay, parityPage: () => {}, blockedTrackers: 0,
    parity: { normalizeHost: s => s },
    syncAutoplayPolicy: () => seen.push([...state.settings.autoplayBlockedHosts]),
    profile: { saveSettingsPatch: () => false },
  });
  assert.throws(() => cb({}, { autoplayBlockedHosts: ['audio.example'], httpsOnly: true }), /Could not save/);
  assert.equal(state.settings, old);
  assert.deepEqual(seen, [['audio.example'], []]);
  assert.equal(old.httpsOnly, false);
});

test('setup saves appearance and decision, refreshes live chrome, and closes its own tab', async () => {
  const state = { settings: { theme: 'dark', accent: 'teal', welcomeDaily: false } };
  const tabs = new Map([['setup', { url: 'dexerion://onboarding' }]]);
  const st = { id: 10, tabs };
  const events = [];
  const cb = handler('onboarding-complete', {
    S: state, parityPage: () => st, chromeSender: () => ({ tab: 'setup' }),
    onboardingPatch: () => ({ tools: {}, appearance: { theme: 'light' }, decision: 'complete' }),
    appearancePatch: (settings) => ({ theme: settings.theme, accent: settings.accent }),
    profile: { saveSettingsPatch: (p) => { events.push({ ...p }); Object.assign(state.settings, p); return true; } },
    syncTheme: () => events.push('theme'), broadcastUiTheme: () => events.push('broadcast'),
    applySelectionAccentAll: () => events.push('accent'), windows: new Map([[10, st]]),
    pushState: (id) => events.push(id), setImmediate: (fn) => fn(),
    isOnboardingUrl: (u) => u === 'dexerion://onboarding', closeTab: (_win, tab) => tabs.delete(tab),
  });
  assert.equal(await cb({}, 'complete', {}), true);
  assert.deepEqual(events, [{ theme: 'light', onboardingDecision: 'complete' }, 'theme', 'broadcast', 'accent', 10]);
  assert.equal(state.settings.welcomeDaily, false);
  assert.equal(st.onboardingSaving, false);
  assert.equal(tabs.size, 0);
});
