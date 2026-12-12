'use strict';
// Exercise the actual integrated Settings document, without a network, native
// browser, production credentials, or downloads. The separate Chromium test
// checks layout and keyboard interaction.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { setImmediate: tick } = require('node:timers/promises');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const html = fs.readFileSync(path.join(__dirname, '../../code/src/renderer/pages/settings.html'), 'utf8');

async function setup(t, replies) {
  const calls = [];
  const dom = new JSDOM(html, { url:'https://settings.invalid/', runScripts:'outside-only' });
  t.after(() => dom.window.close());
  const { window } = dom;
  window.dexerion = { on() {}, async invoke(channel, ...args) {
    calls.push([channel, ...args]);
    if (Object.hasOwn(replies, channel)) return replies[channel](...args);
    if (channel === 'dex:settings') return { searchEngine:'google' };
    if (channel === 'dex:release-info') return { name:'Dexerion S1.0.0', version:'1.0.0' };
    return [];
  }};
  const { document } = window;
  // Evaluate only this checkout's inline Settings controller. No resource
  // loader fetches scripts, fonts, images, profiles, or release metadata.
  for (const script of document.querySelectorAll('script:not([src])')) window.eval(script.textContent);
  await tick();
  return { window, document, calls, auto:document.getElementById('update-auto'), check:document.getElementById('update-check'),
    status:document.getElementById('update-status'), toast:document.getElementById('saved'),
    about:document.getElementById('about-release') };
}

test('integrated Settings displays S1 identity, toggles startup checks and reports an actual manual check', async t => {
  const ui = await setup(t, {'dex:update-status':() => ({ supported:true, build:264 }),
    'dex:update-check':() => ({ state:'current' }) });
  assert.equal(ui.about.textContent,'Dexerion S1.0.0');
  assert.match(ui.status.textContent,/Dexerion S1\.0\.0 \(build 264\)/);
  assert.equal(ui.auto.checked,true);
  ui.auto.click(); await tick();
  assert.deepEqual(ui.calls.filter(([ch]) => ch === 'dex:update-preference'),[['dex:update-preference',false]]);
  assert.equal(ui.auto.checked,false);
  ui.check.click(); await tick();
  assert.equal(ui.status.textContent,'You’re up to date.');
});

test('unenrolled or unavailable update service keeps both controls disabled and does not start an update', async t => {
  for (const [status, message] of [[() => ({supported:false}), /aren’t available/],
    [() => { throw Error('offline'); }, /settings are unavailable/]]) {
    const ui = await setup(t, {'dex:update-status':status});
    assert.equal(ui.auto.disabled,true);
    assert.equal(ui.check.disabled,true);
    assert.match(ui.status.textContent,message);
    ui.check.click(); ui.auto.click(); await tick();
    assert.equal(ui.calls.some(([ch]) => ['dex:update-check','dex:update-preference'].includes(ch)),false);
  }
});

test('failed preference changes roll back, failed manual checks stay retryable and never claim success', async t => {
  const ui = await setup(t, {'dex:update-status':() => ({supported:true,build:264}),
    'dex:update-preference':() => { throw Error('Not saved'); }, 'dex:update-check':() => { throw Error('Unavailable'); }});
  ui.auto.click(); await tick();
  assert.equal(ui.auto.checked,true);
  assert.equal(ui.auto.disabled,false);
  assert.equal(ui.toast.textContent,'Not saved');
  ui.check.click(); await tick();
  assert.match(ui.status.textContent,/Could not check/);
  assert.equal(ui.check.disabled,false);
});

test('update controls return only their own lost keyboard focus, without a repeating activation', async t => {
  for (const [kind, failure, move] of [
    ['check',false,'none'], ['auto',true,'none'], ['check',false,'other'],
    ['auto',false,'other-then-body'], ['check',false,'window-blur'],
  ]) {
    const pending = Promise.withResolvers();
    const channel = kind === 'check' ? 'dex:update-check' : 'dex:update-preference';
    const ui = await setup(t, { 'dex:update-status':() => ({supported:true,build:264}),
      [channel]:() => pending.promise });
    const control = ui[kind];
    const other = kind === 'check' ? ui.auto : ui.check;
    control.focus();
    control.click();
    assert.equal(control.disabled,true);
    // JSDOM does not perform Chromium's native focus loss when disabled.
    ui.document.body.tabIndex=-1;
    ui.document.body.focus();
    if (move.startsWith('other')) other.focus();
    if (move === 'other-then-body') ui.document.body.focus();
    if (move === 'window-blur') ui.window.dispatchEvent(new ui.window.Event('blur'));
    if (failure) pending.reject(Error('Owned preference failure'));
    else pending.resolve({state:'current'});
    await tick();
    assert.equal(control.disabled,false);
    assert.equal(ui.document.activeElement,move === 'none' ? control : move === 'other' ? other : ui.document.body);
    assert.equal(ui.calls.filter(([name]) => name === channel).length,1);
    if (kind === 'auto') assert.equal(control.checked,failure);
    const key = kind === 'check' ? 'Enter' : ' ';
    const activation = repeat => control.dispatchEvent(new ui.window.KeyboardEvent(
      'keydown',{ key, repeat, bubbles:true, cancelable:true }));
    assert.equal(activation(true),false);
    assert.equal(activation(false),true);
  }
});
