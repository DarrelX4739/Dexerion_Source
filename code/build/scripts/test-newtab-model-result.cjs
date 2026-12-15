'use strict';
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { test } = require('node:test');
const { JSDOM } = require('jsdom');

const { runInNewContext } = require('node:vm');
const main = readFileSync(resolve(__dirname, '../../code/src/main/browser.js'), 'utf8');
const start = main.indexOf("ipcMain.handle('dex:ai-model-set'");
const end = main.indexOf('\n  });', start);
assert(start > 0 && end > start);
const handler = main.slice(start, end + 6);
const html = readFileSync(resolve(__dirname, '../../code/src/renderer/pages/newtab.html'), 'utf8');
const picker = html.slice(html.indexOf('const modelSel='), html.indexOf('function leaveAI()'));
const submit = html.slice(html.indexOf('form.onsubmit=async'));
const afterStatus = submit.slice(submit.indexOf('\n', submit.indexOf("invoke('dex:ai-status')")),
  submit.indexOf('if(!st.hasKey)'));
const status = { providerId: 'one', hasKey: true, modelsLoaded: true,
  model: 'first', models: ['first'], allModels: ['first', 'second', 'third'] };
const raw = '<img src=x> private diagnostic';

const settle = () => new Promise(resolve => setImmediate(resolve));

function fakeMain(failMirror = false) {
  const pins = { one: 'first', two: 'third' };
  const verified = [], writes = [], mirrors = [], warms = [];
  const settings = {};
  let provider = 'one', invoke, finish, owner;
  const ai = {
    status: () => ({ ...status, providerId: provider, model: pins[provider] || 'fallback' }),
    beginModelPick() { return owner = Symbol(); },
    acceptVerification(token, model, verdict) {
      if (token !== owner) return null;
      if (verdict.modelMissing) this.save({ pinned: '' });
      else this.setModel(model);
      return owner;
    },
    setModel(model) { owner = Symbol(); writes.push(model); return pins[provider] = model; },
    save({ pinned }) { writes.push(pinned); pins[provider] = pinned; },
    verifyModel(model) {
      verified.push(model);
      return new Promise(resolve => { finish = resolve; });
    },
    prewarm: async force => { warms.push(force); },
  };
  runInNewContext(handler, {
    ipcMain: { handle(name, fn) { assert.equal(name, 'dex:ai-model-set'); invoke = fn; } },
    ai, S: { settings }, Aof: () => ({}), difficultyOf: () => 0,
    profile: { saveSoon() { mirrors.push(settings.aiModel); if (failMirror) throw Error(raw); } },
  });
  return { pins, verified, writes, mirrors, warms, pick: value => invoke({}, value),
    switchTo(id) { owner = Symbol(); provider = id; return ai.status(); },
    async resolve(result) { finish(result); await settle(); } };
}

async function fixture(t, backend) {
  const { window: w } = new JSDOM(html, { runScripts: 'outside-only' });
  t.after(() => w.close());
  const select = w.document.getElementById('ai-model');
  const sub = w.document.getElementById('ai-sub');
  const calls = [], expected = [['dex:ai-status']];
  w.fetch = w.XMLHttpRequest = w.WebSocket = function unexpectedNetwork() {
    calls.push(['unexpected network']);
    throw Error('Unexpected network');
  };
  let pending;
  w.dexerion = {
    invoke(...args) {
      calls.push(args);
      if (args[0] === 'dex:ai-status') return Promise.resolve({ ...status });
      if (args[0] !== 'dex:ai-model-set') throw Error('Unexpected IPC');
      if (backend) return backend.pick(args[1]);
      return new Promise((resolve, reject) => { pending = { resolve, reject }; });
    },
  };
  t.after(() => assert.deepEqual(calls, expected));
  w.eval(picker + '\nwindow.observe=st=>{' + afterStatus + '};');
  await settle();
  w.document.body.classList.add('ai');
  select.focus();
  function change(value) {
    select.value = value;
    select.dispatchEvent(new w.Event('input', { bubbles: true }));
    select.dispatchEvent(new w.Event('change', { bubbles: true }));
  }
  function pick(value) {
    expected.push(['dex:ai-model-set', value]);
    change(value);
    if (backend) return;
    const request = pending;
    return async result => {
      if (result instanceof Error) request.reject(result);
      else request.resolve(result);
      await settle();
    };
  }
  function check(value, feedback) {
    assert.equal(select.value, value);
    assert.equal(w.document.activeElement, select);
    assert.equal(select.disabled, false);
    assert.equal(select.hasAttribute('aria-busy'), false);
    assert.equal(select.hasAttribute('aria-disabled'), false);
    assert.ok(!w.document.body.textContent.includes(raw));
    if (feedback) assert.match(sub.textContent, feedback);
    else assert.equal(sub.textContent, 'Dexerion Assistant · ' + value);
    assert.ok(sub.textContent.includes(value));
  }
  check('first');
  return { pick, change, check, w, select, sub };
}

test('unavailable pick shows the returned fallback even outside the catalogue', async t => {
  const { pick, check } = await fixture(t);
  await pick('second')({ ok: false, model: 'fallback', error: raw });
  check('fallback', /unavailable/i);
  await pick('third')(Error(raw));
  check('fallback', /could not/i);
});

test('accepted pick updates the header and survives a later rejection', async t => {
  const { pick, check } = await fixture(t);
  await pick('second')({ ok: true, model: 'second' });
  check('second');
  await pick('third')(Error(raw));
  check('second', /could not/i);
});

test('transient warning keeps the accepted model with safe feedback', async t => {
  const { pick, check } = await fixture(t);
  await pick('second')({ ok: true, model: 'second', warning: raw });
  check('second', /unverified/i);
  await pick('first')({ ok: true, model: 'first' });
  check('first');
});

test('missing or unusable result restores the confirmed model', async t => {
  const { pick, check } = await fixture(t);
  for (const result of [null, { ok: false, error: raw }, { ok: true, model: ' ' }, Error(raw)]) {
    await pick('second')(result);
    check('first', /could not/i);
  }
});

for (const [name, verdict, model, feedback] of [
  ['success', { ok: true }, 'second'],
  ['unavailable', { ok: false, modelMissing: true, error: raw }, 'fallback', /unavailable/i],
  ['warning', { ok: false, error: raw }, 'second', /unverified/i],
]) {
  test('main handler dispatches once until ' + name + ', then requires explicit input', async t => {
    const backend = fakeMain();
    const { w, pick, change, check, select, sub } = await fixture(t, backend);
    const key = key => select.dispatchEvent(new w.KeyboardEvent('keydown', { key, cancelable: true }));
    assert.equal(key('ArrowDown'), true);
    pick('second');
    change('third');
    change('first');
    assert.deepEqual(backend.verified, ['second']);
    assert.deepEqual(backend.writes, []);
    assert.equal(backend.pins.one, 'first');
    assert.equal(key('ArrowDown'), false);
    assert.equal(key('Tab'), true);
    assert.equal(select.getAttribute('aria-busy'), 'true');
    assert.equal(select.getAttribute('aria-disabled'), 'true');
    assert.equal(w.document.activeElement, select);
    assert.equal(sub.getAttribute('role'), 'status');
    assert.match(sub.textContent, /checking model/i);
    await backend.resolve(verdict);
    check(model, feedback);
    assert.equal(key('ArrowDown'), true);
    assert.deepEqual(backend.verified, ['second']);
    assert.deepEqual(backend.writes, verdict.modelMissing ? [''] : ['second']);
    pick('third');
    await backend.resolve({ ok: true });
    check('third');
    assert.deepEqual(backend.verified, ['second', 'third']);
    assert.equal(backend.pins.one, 'third');
  });
}

test('bridge rejection unlocks without replay or stealing focus', async t => {
  const { pick, change, check, select, w } = await fixture(t);
  const finish = pick('second');
  change('third');
  const other = w.document.getElementById('ai-new');
  other.focus();
  await finish(Error(raw));
  assert.equal(w.document.activeElement, other);
  select.focus();
  check('first', /could not/i);
  await pick('third')({ ok: true, model: 'third' });
  check('third');
});

for (const back of [false, true]) {
  test('provider switch invalidates verification, return = ' + back, async t => {
    const backend = fakeMain();
    const { pick, change, check, w, select, sub } = await fixture(t, backend);
    pick('second');
    w.observe(backend.switchTo('two'));
    if (back) w.observe(backend.switchTo('one'));
    change('third');
    assert.deepEqual(backend.verified, ['second']);
    assert.equal(select.selectedIndex, -1);
    await backend.resolve(back ? { ok: true } : { ok: false, modelMissing: true, error: raw });
    assert.equal(backend.pins.two, 'third');
    assert.equal(select.selectedIndex, -1);
    assert.match(sub.textContent, /unconfirmed/i);
    assert.equal(select.hasAttribute('aria-busy'), false);
    pick('first');
    await backend.resolve({ ok: true });
    check('first');
  });
}

test('same-provider status during verification cannot promote the provisional pin', async t => {
  const { pick, check, w } = await fixture(t);
  const finish = pick('second');
  w.observe({ ...status, model: 'second' });
  await finish(Error(raw));
  check('first', /could not/i);
});

test('loss of connection remains disabled after a stale verification', async t => {
  const { pick, select, sub, w } = await fixture(t);
  const finish = pick('second');
  w.observe({ ...status, hasKey: false });
  await finish({ ok: true, model: 'second' });
  assert.equal(select.disabled, true);
  assert.equal(select.selectedIndex, -1);
  assert.match(sub.textContent, /not connected/i);
  w.observe(status);
  await pick('third')({ ok: true, model: 'third' });
  assert.equal(select.value, 'third');
});

for (const verified of [true, false]) {
  test('committed pick with profile scheduling failure, verified=' + verified, async t => {
    const backend = fakeMain(true);
    const { pick, check } = await fixture(t, backend);
    pick('second');
    assert.deepEqual(backend.writes, []);
    assert.deepEqual(backend.mirrors, []);
    await backend.resolve(verified ? { ok: true } : { ok: false, error: raw });
    assert.equal(backend.pins.one, 'second');
    assert.deepEqual(backend.verified, ['second']);
    assert.deepEqual(backend.writes, ['second']);
    assert.deepEqual(backend.mirrors, ['second']);
    assert.deepEqual(backend.warms, verified ? [] : [true]);
    check('second', verified
      ? /^Verified and saved · Profile update not scheduled · second$/
      : /^Selected, unverified · Profile update not scheduled · second$/);
  });
}

test('warning text alone cannot claim a verified selection', async t => {
  const { pick, check } = await fixture(t);
  await pick('second')({ ok: true, model: 'second', warning: 'Model verified and saved. ' + raw });
  check('second', /^Selected, unverified · second$/);
});
