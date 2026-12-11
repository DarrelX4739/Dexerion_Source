'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { needsOnboarding, isOnboardingUrl, onboardingPreferences, onboardingPatch } = require('../../code/src/main/onboarding');

const engines = {
  google: { name: 'Google', url: 'https://www.google.com/search?q=%s' },
  bing: { name: 'Bing', url: 'https://www.bing.com/search?q=%s' },
  duckduckgo: { name: 'DuckDuckGo', url: 'https://duckduckgo.com/?q=%s' },
};
const preferences = onboardingPreferences({ searchEngine: 'google', uiZoom: 5 }, engines);
function choices(override = {}) {
  return { appearance: { theme: 'dark', accent: '#1f6f6b' }, preferences, tools: {}, toolsAvailable: true, ...override };
}

test('the setup decision is independent of the daily welcome and accepts only scoped choices', () => {
  assert.equal(needsOnboarding(undefined), true);
  assert.equal(needsOnboarding({ welcomeFirstRunDone: true, welcomeDaily: false }), true);
  for (const onboardingDecision of ['finished', 'skipped']) assert.equal(needsOnboarding({ onboardingDecision }), false);
  assert.equal(isOnboardingUrl('dexerion://onboarding?replay=1'), true);
  assert.equal(isOnboardingUrl('dexerion://onboarding-preview'), false);
  assert.equal(isOnboardingUrl('https://dexerion.test/onboarding'), false);
  const input = {
    appearance: { theme: 'light', accent: '#7451B3', welcomeDaily: true },
    preferences: { searchEngine: 'duckduckgo', uiZoom: 0, fontSize: 'large', nimKey: 'not accepted' },
    tools: { timer: 'inline', calculator: 'off', clock: 'popup', notes: 'invalid' },
  };
  assert.deepEqual(onboardingPatch('finish', input, engines), {
    decision: 'finished', appearance: { theme: 'light', accent: '#7451b3' },
    preferences: { searchEngine: 'duckduckgo', uiZoom: 0 }, tools: { timer: 'inline' },
  });
  assert.deepEqual(onboardingPatch('skip', input, engines), { decision: 'skipped', appearance: {}, preferences: {}, tools: {} });
  assert.throws(() => onboardingPatch('open', {}, engines), /Unknown setup action/);
  for (const uiZoom of ['0', -1, 11, NaN, 1.1]) {
    assert.deepEqual(onboardingPatch('finish', { preferences: { searchEngine: '__proto__', uiZoom } }, engines).preferences, {});
  }
  assert.deepEqual(onboardingPatch('finish', { preferences: { searchEngine: 'bing', uiZoom: 10 } }, engines).preferences,
    { searchEngine: 'bing', uiZoom: 10 });
  const options = onboardingPreferences({ searchEngine: 'unknown', uiZoom: 0 }, engines);
  assert.equal(options.searchEngine, 'google');
  assert.equal(options.uiZoom, 0);
  assert.equal(options.elementScales.length, 11);
  assert.deepEqual(options.searchEngines, [{ id: 'google', name: 'Google' }, { id: 'bing', name: 'Bing' }, { id: 'duckduckgo', name: 'DuckDuckGo' }]);
});

async function launchPage(invoke) {
  const { JSDOM } = require('jsdom');
  const page = path.resolve(__dirname, '../../code/src/renderer/pages/onboarding.html');
  const dom = new JSDOM(fs.readFileSync(page, 'utf8'), { url: 'https://fixture.invalid/', runScripts: 'outside-only' });
  const listeners = new Map();
  dom.window.dexerion = { invoke, on:(channel,fn)=>listeners.set(channel,fn) };
  dom.emit = (channel,value)=>listeners.get(channel)?.(value);
  for (const script of dom.window.document.querySelectorAll('script:not([src])')) dom.window.eval(script.textContent);
  await new Promise(resolve => setImmediate(resolve));
  return dom;
}

function goTo(doc, title) {
  const next = doc.getElementById('tour-next');
  for (let i = 0; i < 7 && doc.querySelector('.tour-step:not([hidden]) h1').id !== title; i++) {
    assert.notEqual(next.textContent, 'Finish setup', 'test navigation must not finish setup');
    next.click();
  }
  assert.equal(doc.querySelector('.tour-step:not([hidden]) h1').id, title);
}

test('the guided setup uses the requested order, preserves edits, and keeps NIM optional', async () => {
  const calls = [];
  const dom = await launchPage(async (...args) => {
    calls.push(JSON.parse(JSON.stringify(args)));
    if (args[0] === 'dex:onboarding-state') {
      return choices({ appearance: { theme: 'dark', accent: '#35c4ff' }, tools: { notes: 'popup' } });
    }
    return true;
  });
  try {
    const doc = dom.window.document;
    const $ = id => doc.getElementById(id);
    assert.equal(doc.documentElement.dataset.theme, 'dark');
    const light = doc.querySelector('[name=theme][value=light]');
    light.click();
    assert.equal(doc.documentElement.dataset.theme, 'light');
    assert.deepEqual(calls.at(-1), ['dex:onboarding-preview-theme', 'light']);
    $('tour-next').click();
    assert.equal(doc.activeElement.id, 'accent-title');
    assert.equal(doc.querySelector('[data-accent="#35c4ff"]').getAttribute('aria-pressed'), 'true');
    doc.querySelector('[data-accent="#8b7bff"]').click();
    assert.equal(doc.documentElement.style.getPropertyValue('--accent'), '#8b7bff');
    assert.equal($('tour-accent-value').value, '#8b7bff');
    $('tour-next').click();
    assert.equal(doc.activeElement.id, 'search-title');
    assert.equal(doc.querySelector('[name=search-engine]:checked').value, 'google');
    doc.querySelector('[name=search-engine][value=duckduckgo]').click();
    $('tour-next').click();
    assert.equal(doc.activeElement.id, 'nim-title');
    assert.equal($('tour-next').textContent, 'Skip this step');
    assert.equal(doc.querySelector('input[type=password]'), null);
    $('tour-next').click();
    assert.equal(doc.activeElement.id, 'sizing-title');
    assert.deepEqual(calls, [['dex:onboarding-state'], ['dex:onboarding-preview-theme', 'light']],
      'skipping NIM must not make or save a connection');
    assert.equal($('tour-size').getAttribute('aria-valuetext'), 'Level 5 of 10');
    $('tour-size').value = '0';
    $('tour-size').dispatchEvent(new dom.window.Event('input'));
    assert.equal($('tour-size').getAttribute('aria-valuetext'), 'Level 0 of 10');
    assert.equal($('tour-size-preview').style.getPropertyValue('--sample-scale'), '0.8');
    assert.equal(doc.documentElement.hasAttribute('data-ui-zoom'), false, 'input only previews the sample');
    $('tour-back').click();
    assert.equal(doc.activeElement.id, 'nim-title');
    $('tour-nim-settings').click();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(calls.at(-1), ['dex:new-tab', 'dexerion://settings#assistant', false]);
    assert.equal($('tour-skip').disabled, false);
    $('tour-next').click();
    assert.equal($('tour-size').value, '0');
    $('tour-next').click();
    assert.equal(doc.activeElement.id, 'tools-title');
    assert.equal($('tour-notes').value, 'popup');
    assert.equal($('tour-timer').value, 'off');
    $('tour-timer').value = 'inline';
    $('tour-next').click();
    assert.equal(doc.activeElement.id, 'shortcuts-title');
    $('tour-back').click();
    assert.equal(doc.activeElement.id, 'tools-title');
    assert.equal($('tour-timer').value, 'inline');
    $('tour-next').click();
    $('tour-next').click();
    assert.deepEqual(calls.at(-1), ['dex:onboarding-complete', 'finish', {
      appearance: { theme: 'light', accent: '#8b7bff' },
      preferences: { searchEngine: 'duckduckgo', uiZoom: 0 },
      tools: { timer: 'inline' },
    }]);
  } finally { dom.window.close(); }
});

test('Skip never saves preview edits and stays available when choices cannot load', async () => {
  const calls = [];
  const dom = await launchPage(async (...args) => {
    calls.push(args);
    if (args[0] === 'dex:onboarding-state') throw new Error('unavailable');
    return true;
  });
  try {
    const doc = dom.window.document;
    assert.equal(doc.getElementById('tour-next').disabled, true);
    doc.getElementById('tour-skip').click();
    assert.deepEqual(calls.at(-1), ['dex:onboarding-complete', 'skip', null]);
  } finally { dom.window.close(); }
});

test('replay keeps stored size zero and can finish when opening Assistant settings fails', async () => {
  const calls = [];
  const dom = await launchPage(async (channel, ...args) => {
    if (channel === 'dex:onboarding-state') return choices({ preferences: { ...preferences, searchEngine: 'bing', uiZoom: 0 } });
    if (channel === 'dex:new-tab') throw new Error('unavailable');
    calls.push(JSON.parse(JSON.stringify([channel, ...args])));
    return true;
  });
  try {
    const doc = dom.window.document, $ = id => doc.getElementById(id);
    goTo(doc, 'nim-title');
    $('tour-nim-settings').click();
    await new Promise(resolve => setImmediate(resolve));
    assert.match($('tour-status').textContent, /Could not open Assistant settings/);
    assert.equal($('tour-next').disabled, false);
    $('tour-next').click();
    assert.equal($('tour-size').value, '0');
    assert.equal($('tour-size').getAttribute('aria-valuetext'), 'Level 0 of 10');
    assert.equal($('tour-status').textContent, '');
    goTo(doc, 'shortcuts-title');
    $('tour-next').click();
    assert.deepEqual(calls, [['dex:onboarding-complete', 'finish', { appearance: {}, preferences: {}, tools: {} }]]);
  } finally { dom.window.close(); }
});

test('the first-run welcome offers opt-in setup; Enter on the new button does not close Welcome', async () => {
  const { JSDOM } = require('jsdom');
  const page = path.resolve(__dirname, '../../code/src/renderer/pages/welcome.html');
  for (const query of ['', '?first=1', '?first=1&setup=1']) {
    const url = 'https://fixture.invalid/' + query;
    const dom = new JSDOM(fs.readFileSync(page, 'utf8'), { url, runScripts: 'outside-only' });
    const { window: w } = dom, d = w.document;
    const calls = [];
    w.matchMedia = () => ({ matches: true });
    w.dexerion = { invoke: async (...args) => { calls.push(args); return 11; } };
    for (const script of d.querySelectorAll('script:not([src])')) w.eval(script.textContent);
    try {
      const setup = d.getElementById('start-setup');
      assert.equal(setup.hidden, query !== '?first=1&setup=1');
      assert.deepEqual(calls, []);
      if (!setup.hidden) {
        setup.focus();
        assert.equal(setup.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })), true);
        assert.deepEqual(calls, []);
        setup.click();
        await new Promise(resolve => setImmediate(resolve));
        assert.deepEqual(calls, [['dex:onboarding-open']]);
        assert.equal(setup.disabled, false);
      }
      d.getElementById('enter').click();
      assert.deepEqual(calls.at(-1), ['dex:close-tab', null]);
    } finally { w.close(); }
  }
});

test('failed Finish and Skip restore only their own retry focus and require a fresh activation', async () => {
  for (const action of ['finish','skip']) {
    const calls=[];
    const dom=await launchPage(async (channel,...args)=>{
      if(channel==='dex:onboarding-state')return choices();
      assert.equal(channel,'dex:onboarding-complete');
      return new Promise((resolve,reject)=>calls.push({args,resolve,reject}));
    });
    try {
      const w=dom.window,d=w.document,$=id=>d.getElementById(id);
      const chosen=action==='finish'?$('tour-next'):$('tour-skip');
      if(action==='finish'){
        d.querySelector('[name=theme][value=light]').click();
        goTo(d, 'tools-title');$('tour-timer').value='inline';goTo(d, 'shortcuts-title');
      }
      chosen.focus();chosen.click();
      assert.equal(chosen.disabled,true);
      // The real Chromium check sees BODY when disabling a focused button.
      // Model that automatic transfer in jsdom, where a disabled button's blur is inert.
      d.body.tabIndex=-1;d.body.focus();d.body.removeAttribute('tabindex');
      assert.equal(d.activeElement,d.body);
      const disabled=d.activeElement;
      calls[0].reject(Error('Temporary write failure'));
      await new Promise(resolve=>setImmediate(resolve));
      assert.notEqual(d.activeElement,disabled);
      assert.equal(d.activeElement,chosen);
      assert.equal(chosen.disabled,false);
      assert.equal($('tour-status').textContent,'Temporary write failure');
      const input=(key,repeat)=>chosen.dispatchEvent(new w.KeyboardEvent('keydown',
        {key,repeat,bubbles:true,cancelable:true}));
      assert.equal(input('Enter',true),false);
      assert.equal(input(' ',true),false);
      assert.equal(calls.length,1);
      assert.equal(input('Enter',false),true);
      chosen.click();
      const expected=action==='finish'?[action,{appearance:{theme:'light'},preferences:{},tools:{timer:'inline'}}]:[action,null];
      assert.deepEqual(JSON.parse(JSON.stringify(calls.map(c=>c.args))),[expected,expected]);
      calls[1].resolve(true);
      await new Promise(resolve=>setImmediate(resolve));
      assert.equal($('tour-status').textContent,'');
    } finally { dom.window.close(); }
  }
});
test('onboarding leaves newer focus alone even if it returns to the body before a rejected save', async () => {
  const calls=[];
  const dom=await launchPage(async (channel,...args)=>{
    if(channel==='dex:onboarding-state')return choices();
    assert.equal(channel,'dex:onboarding-complete');
    return new Promise((resolve,reject)=>calls.push({resolve,reject}));
  });
  try {
    const w=dom.window,d=w.document,$=id=>d.getElementById(id),next=$('tour-next'),skip=$('tour-skip');
    goTo(d, 'shortcuts-title');
    next.focus();next.click();
    next.blur();
    $('shortcuts-title').focus();
    assert.equal(d.activeElement,$('shortcuts-title'));
    calls[0].reject(Error('Temporary write failure'));
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(d.activeElement,$('shortcuts-title'));
    skip.focus();skip.click();
    skip.blur();
    $('shortcuts-title').focus();$('shortcuts-title').blur();
    calls[1].resolve(false);
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(d.activeElement,d.body);
    assert.equal(skip.disabled,false);
    assert.match($('tour-status').textContent,/already saving/);
  } finally { dom.window.close(); }
});


test('setup follows a newly saved theme until edited, then keeps its own preview', async () => {
  const calls = [];
  const dom = await launchPage(async (...args) => {
    calls.push(JSON.parse(JSON.stringify(args)));
    if (args[0] === 'dex:onboarding-state') return choices();
    return true;
  });
  try {
    const d = dom.window.document;
    const mode = () => d.documentElement.dataset.theme;
    const checked = () => d.querySelector('[name=theme]:checked').value;
    dom.emit('dex:ui-theme',{theme:'light'});
    assert.equal(mode(),'light');
    assert.equal(checked(),'light');
    assert.deepEqual(calls,[['dex:onboarding-state']]);
    d.querySelector('[name=theme][value=dark]').click();
    assert.equal(mode(),'dark');
    assert.deepEqual(calls.at(-1),['dex:onboarding-preview-theme','dark']);
    dom.emit('dex:ui-theme',{theme:'light'});
    assert.equal(mode(),'dark');
    assert.equal(checked(),'dark');
    goTo(d,'shortcuts-title');
    d.getElementById('tour-next').click();
    assert.deepEqual(calls.at(-1),[
      'dex:onboarding-complete','finish',{appearance:{theme:'dark'},preferences:{},tools:{}},
    ]);
  } finally {dom.window.close();}
});

test('the same inert miniature previews New Tab and its sidebar on Theme, Accent and Sizing', async () => {
  const calls = [];
  const dom = await launchPage(async (...params) => {
    calls.push(params);
    return params[0] === 'dex:onboarding-state' ? choices() : true;
  });
  try {
    const win = dom.window, doc = win.document, $ = id => doc.getElementById(id);
    const figure = $('tour-size-preview');
    assert.equal(figure.tagName, 'FIGURE');
    assert.equal(figure.hidden, false);
    assert.match(figure.querySelector('figcaption').textContent, /New Tab and sidebar/);
    const mockup = figure.querySelector('.tour-sample-window');
    assert.equal(mockup.hasAttribute('inert'), true);
    assert.equal(mockup.getAttribute('aria-hidden'), 'true');
    assert.equal(mockup.querySelector('a, button, input, iframe, audio, video, [tabindex]'), null);
    assert.deepEqual([...mockup.querySelectorAll('[src]')].map(el=>el.getAttribute('src')), ['dexerion://assets/logo.png']);
    for (const part of ['rail','page','quote','date','search','tasks']) assert.ok(mockup.querySelector('.tour-sample-'+part));
    doc.querySelector('[name=theme][value=light]').click();
    assert.equal(doc.documentElement.dataset.theme,'light');
    $('tour-next').click();
    assert.equal(figure.hidden, false);
    doc.querySelector('[data-accent="#8b7bff"]').click();
    assert.equal(doc.documentElement.style.getPropertyValue('--accent'),'#8b7bff');
    $('tour-next').click();
    assert.equal(figure.hidden,true);
    $('tour-next').click();
    assert.equal(figure.hidden,true);
    $('tour-next').click();
    assert.equal(figure.hidden,false);
    for (const [level, factor] of [[0,'0.8'],[10,'1.32']]) {
      $('tour-size').value=String(level);
      $('tour-size').dispatchEvent(new win.Event('input'));
      assert.equal(figure.style.getPropertyValue('--sample-scale'),factor);
      assert.equal(doc.documentElement.hasAttribute('data-ui-zoom'),false);
    }
    $('tour-back').click();
    assert.equal(figure.hidden,true);
    $('tour-next').click();
    assert.equal($('tour-size-preview'),figure);
    assert.equal(figure.style.getPropertyValue('--sample-scale'),'1.32');
    $('tour-skip').click();
    assert.deepEqual(calls,[['dex:onboarding-state'],['dex:onboarding-preview-theme','light'],
      ['dex:onboarding-complete','skip',null]]);
  } finally { dom.window.close(); }
});
