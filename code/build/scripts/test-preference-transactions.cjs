'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const vm = require('node:vm');
const { test } = require('node:test');
const autoplay = require('../../code/src/main/autoplay');
const uiZoom = require('../../code/src/main/ui-zoom');
const { onboardingPatch } = require('../../code/src/main/onboarding');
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

test('setup saves display and search together, lays out live chrome, and closes its own tab', async () => {
  const state = { settings: { theme: 'dark', accent: '#1f6f6b', welcomeDaily: false, uiZoom: 5, fontSize: 'medium', searchEngine: 'google' } };
  const tabs = new Map([['setup', { url: 'dexerion://onboarding' }]]);
  const st = { id: 10, tabs };
  const events = [];
  const cb = handler('onboarding-complete', {
    S: state, parityPage: () => st, chromeSender: () => ({ tab: 'setup' }),
    onboardingPatch, uiZoom, SEARCH_ENGINES: { google: {}, duckduckgo: {} },
    appearancePatch: (settings) => ({ theme: settings.theme, accent: settings.accent }),
    profile: { saveSettingsPatch: (p, options) => { events.push([{ ...p }, { ...options }]); Object.assign(state.settings, p); return true; } },
    websiteZoom: { refresh: () => events.push(['website zoom', state.settings.uiZoom]) },
    syncTheme: () => events.push('theme'), broadcastUiTheme: () => events.push('broadcast'),
    applySelectionAccentAll: () => events.push('accent'), windows: new Map([[10, st]]),
    layout: (id) => events.push('layout ' + id), pushState: (id) => events.push(id), setImmediate: (fn) => fn(),
    isOnboardingUrl: (u) => u === 'dexerion://onboarding', closeTab: (_win, tab) => tabs.delete(tab),
  });
  assert.equal(await cb({}, 'finish', {
    appearance: { theme: 'light' }, preferences: { uiZoom: 0, searchEngine: 'duckduckgo' },
  }), true);
  assert.deepEqual(events, [
    [{ theme: 'light', uiZoom: 0, searchEngine: 'duckduckgo', onboardingDecision: 'finished' }, { requireFlush: true }],
    ['website zoom', 0], 'theme', 'broadcast', 'accent', 'layout 10', 10,
  ]);
  assert.equal(state.settings.welcomeDaily, false);
  assert.equal(state.settings.fontSize, 'medium');
  assert.equal(st.onboardingSaving, false);
  assert.equal(tabs.size, 0);
});

test('failed setup settings write rolls back tool placement and leaves sizing, search, and the tab alone', async () => {
  const settings = { theme: 'dark', accent: '#1f6f6b', uiZoom: 5, searchEngine: 'google' };
  const tabs = new Map([['setup', { url: 'dexerion://onboarding' }]]);
  const seen = [];
  const st = { tabs, win: { webContents: { executeJavaScript: async invocation => {
    seen.push(invocation);
    if (invocation.endsWith('readEffective()')) return { timer: 'inline' };
    return true;
  } } } };
  const cb = handler('onboarding-complete', {
    S: { settings }, parityPage: () => st, chromeSender: () => ({ tab: 'setup' }),
    onboardingPatch, uiZoom, SEARCH_ENGINES: { google: {}, bing: {} },
    appearancePatch: (x) => ({ theme: x.theme, accent: x.accent }),
    tourToolPatch: x => x, profile: { saveSettingsPatch: () => false },
    websiteZoom: { refresh: () => assert.fail('an unsuccessful write cannot resize websites') },
    setImmediate: () => assert.fail('a rejected write must not close setup'),
  });
  await assert.rejects(cb({}, 'finish', { preferences: { uiZoom: 10, searchEngine: 'bing' }, tools: { timer: 'popup' } }),
    /Could not save setup on this profile/);
  assert.deepEqual(seen, [
    'window.DexSidebarToolSettings?.readEffective()',
    'window.DexSidebarToolSettings?.apply({"timer":"popup"})',
    'window.DexSidebarToolSettings?.apply({"timer":"inline"})',
  ]);
  assert.equal(st.onboardingSaving, false);
  assert.equal(tabs.size, 1);
  assert.deepEqual(settings, { theme: 'dark', accent: '#1f6f6b', uiZoom: 5, searchEngine: 'google' });
});

test('setup theme draft is transient, window-scoped and bound to its originating document', () => {
  const setup = {}, unrelated = {}, saved = { theme:'dark' }, pulses = [];
  const st = { id:4, active:'setup', tabs:new Map([['setup',{view:{webContents:setup}}]]) };
  const onboardingThemeDrafts = new WeakMap();
  const e = { sender:setup, allowed:true, tab:'setup' };
  const cb = handler('onboarding-preview-theme', {
    onboardingThemeDrafts, pushState:id=>pulses.push(id), S:{settings:saved},
    profile:{saveSettingsPatch:()=>{throw new Error('draft must not persist');}},
    parityPage:(request, host)=>{
      assert.equal(host,'onboarding');
      if (!request.allowed) throw new Error('denied');
      return st;
    },
    chromeSender:request=>({tab:request.tab}),
  });
  assert.throws(()=>cb({...e,allowed:false},'light'),/denied/);
  assert.equal(cb(e,'blue'),false);
  assert.equal(cb({...e,sender:unrelated},'light'),false);
  assert.equal(cb(e,'light'),true);
  assert.deepEqual(pulses,[4]);
  assert.equal(onboardingThemeDrafts.get(setup),'light');
  assert.equal(onboardingThemeDrafts.has(unrelated),false);
  assert.equal(cb(e,'light'),true);
  assert.deepEqual(pulses,[4]);
  st.active='other';
  assert.equal(cb(e,'dark'),true);
  assert.equal(onboardingThemeDrafts.get(setup),'dark');
  assert.deepEqual(pulses,[4]);
  st.onboardingSaving=true;
  assert.equal(cb(e,'light'),false);
  assert.equal(onboardingThemeDrafts.get(setup),'dark');
  assert.deepEqual(saved,{theme:'dark'});
  assert.match(source,/wc\.on\('did-navigate',[^\n]*\n\s*onboardingThemeDrafts\.delete\(wc\)/);
  assert.match(source,/draftTheme = onboardingThemeDrafts\.get\(st\.tabs\.get\(active\)\?\.view\?\.webContents\)/);
});
