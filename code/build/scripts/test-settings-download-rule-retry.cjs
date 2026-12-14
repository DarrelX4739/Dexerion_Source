'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const source = file => fs.readFileSync(path.join(__dirname, '../../code', file), 'utf8');
const html = source('src/renderer/pages/settings.html');
const finder = source('assets/settings-finder.js');
const init = html.match(/async function initDownloadRule\(\) \{[\s\S]*?\r?\n\}\r?\ninitDownloadRule\(\);/)[0];
const read = 'dex:download-rule';
const rule = { extension: 'pdf', folder: 'C:\\Mock & <docs>' };
const settle = () => new Promise(resolve => setImmediate(resolve));

function fixture(t) {
  const dom = new JSDOM(html, { url: 'https://example.invalid/settings#downloads',
    runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window, d = w.document, calls = [], pending = [];
  t.after(() => w.close());
  w.scrollTo = () => {};
  d.hasFocus = () => true;
  w.dexerion = { invoke(...args) {
    calls.push(args);
    return new Promise((resolve, reject) => pending.push({ resolve, reject }));
  }};
  w.eval(finder);
  w.eval(init);
  const f = { w, d, calls, query: d.getElementById('settings-query'),
    async reply(value) {
      const request = pending.shift();
      if (value instanceof Error) request.reject(value);
      else request.resolve(value);
      await settle();
    }
  };
  for (const id of ['ext','choose','remove','retry','status','current','form'])
    f[id] = d.getElementById('download-rule-' + id);
  return f;
}

test('first rejection leaves Choose folder disabled and reports a safe error', async t => {
  const f = fixture(t);
  await f.reply(Error('private'));
  assert.equal(f.status.textContent, 'Could not load the download rule.');
  assert.ok(f.status.hasAttribute('data-error'));
  assert.ok(f.ext.disabled && f.choose.disabled && f.remove.hidden);
  assert.deepEqual(f.calls, [[read]]);
});

async function retrying(t) {
  const f = fixture(t);
  assert.ok(f.retry.hidden);
  await f.reply(Error());
  assert.equal(f.retry.type, 'button');
  assert.equal(f.retry.textContent, 'Retry');
  assert.ok(!f.retry.hidden && !f.retry.disabled);
  f.retry.focus();
  f.retry.click();
  return f;
}

test('held Retry coalesces repeats and blocks chooser, submit and removal through repeated failure', async t => {
  const f = await retrying(t);
  for (const result of [Error(), undefined, {}, { extension: 'pdf' }]) {
    for (const key of ['Enter', ' ']) {
      const event = new f.w.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, repeat: true });
      assert.equal(f.retry.dispatchEvent(event), false);
    }
    const count = f.calls.length;
    f.retry.click();
    f.ext.value = 'pdf';
    f.choose.click();
    f.form.requestSubmit();
    f.remove.click();
    assert.equal(f.calls.length, count);
    await f.reply(result);
    assert.equal(f.d.activeElement, f.retry);
    assert.ok(f.ext.disabled && f.choose.disabled && f.remove.disabled && !f.retry.hidden);
    assert.ok(f.status.hasAttribute('data-error'));
    f.retry.click();
  }
  await f.reply(null);
  assert.deepEqual(f.calls, Array(6).fill([read]));
  assert.equal(f.d.activeElement, f.ext);
});

for (const value of [null, rule]) {
  test('initial and recovered presentation agree for ' + (value ? 'saved' : 'empty') + ' rule', async t => {
    for (const retry of [false, true]) {
      const f = retry ? await retrying(t) : fixture(t);
      const origin = f.d.activeElement;
      await f.reply(value);
      assert.equal(f.d.activeElement, retry ? f.ext : origin);
      assert.equal(f.current.textContent, value ? '.pdf → ' + rule.folder : 'No file type rule set.');
      assert.equal(f.ext.value, value ? 'pdf' : '');
      assert.equal(f.choose.textContent, value ? 'Change rule' : 'Choose folder');
      assert.equal(f.remove.hidden, !value);
      assert.ok(f.retry.hidden && !f.ext.disabled && !f.choose.disabled);
      assert.equal(f.status.textContent, '');
      assert.ok(!f.status.hasAttribute('data-error'));
      f.retry.click();
      assert.deepEqual(f.calls, retry ? [[read],[read]] : [[read]]);
    }
  });
}

test('recovered form still validates, cancels, saves and removes once', async t => {
  const f = await retrying(t);
  await f.reply(null);
  f.ext.value = '*.pdf';
  f.choose.click();
  assert.equal(f.status.textContent, 'Enter one file extension, such as pdf.');
  f.ext.value = ' .PDF ';
  f.choose.click();
  await f.reply(null);
  assert.equal(f.status.textContent, 'No change.');
  f.choose.click();
  await f.reply(rule);
  assert.equal(f.status.textContent, 'Download rule saved.');
  f.remove.click();
  await f.reply(null);
  assert.equal(f.status.textContent, 'Download rule removed.');
  assert.deepEqual(f.calls, [[read],[read],['dex:download-rule-choose','.PDF'],
    ['dex:download-rule-choose','.PDF'],['dex:download-rule-remove']]);
});

test('newer focus and selection survive even if the user then blurs', async t => {
  for (const blur of [false,true]) {
    const f = await retrying(t);
    f.query.focus();
    f.query.value = 'download';
    f.query.setSelectionRange(2,4);
    if (blur) f.query.blur();
    await f.reply(rule);
    assert.equal(f.d.activeElement, blur ? f.d.body : f.query);
    assert.equal(f.query.selectionStart, 2);
    assert.equal(f.query.selectionEnd, 4);
    assert.equal(f.ext.value, 'pdf');
  }
});

for (const mode of ['away','back','blur','unfocused','hidden','pagehide','replaced']) {
  test('discard pending result on ' + mode, async t => {
    const f = await retrying(t);
    const search = value => {
      f.query.value = value;
      f.query.dispatchEvent(new f.w.Event('input'));
    };
    if (mode === 'away' || mode === 'back') {
      search('default search engine');
      assert.ok(f.form.closest('[data-settings-inactive]'));
      if (mode === 'back') search('');
    } else if (mode === 'replaced') {
      f.form.replaceWith(f.form.cloneNode(true));
    } else if (mode === 'unfocused') {
      f.d.hasFocus = () => false;
    } else if (mode === 'hidden') {
      Object.defineProperty(f.d, 'hidden', { value: true, configurable: true });
      f.d.dispatchEvent(new f.w.Event('visibilitychange'));
      delete f.d.hidden;
    } else f.w.dispatchEvent(new f.w.Event(mode));
    let focused = false;
    f.ext.addEventListener('focus', () => { focused = true; });
    await f.reply(rule);
    assert.equal(focused, false);
    assert.ok(f.ext.disabled && f.choose.disabled);
    assert.equal(f.current.textContent, '');
    if (mode === 'replaced') return;
    f.d.hasFocus = () => true;
    if (mode === 'away') search('');
    f.retry.click();
    await f.reply(null);
    assert.ok(!f.choose.disabled);
    assert.deepEqual(f.calls, [[read],[read],[read]]);
  });
}

test('activation without Retry focus never transfers focus', async t => {
  const f = fixture(t);
  f.query.focus();
  await f.reply(Error());
  f.retry.click();
  await f.reply(rule);
  assert.equal(f.d.activeElement, f.query);
  assert.equal(f.ext.value, 'pdf');
});

test('Space pressed while busy cannot activate Retry on release after failure', async t => {
  const f = await retrying(t);
  const key = (target, value, type = 'keydown') => target.dispatchEvent(
    new f.w.KeyboardEvent(type, { key: value, bubbles: true, cancelable: true }));
  // jsdom does not synthesize the default button click on Space release.
  function pressSpace() {
    const armed = key(f.retry, ' ');
    return () => {
      if (key(f.retry, ' ', 'keyup') && armed) f.retry.click();
    };
  }
  const release = pressSpace();
  await f.reply(Error());
  release();
  assert.deepEqual(f.calls, [[read],[read]]);
  assert.equal(f.d.activeElement, f.retry);
  assert.ok(f.ext.disabled && f.choose.disabled && f.remove.disabled);
  pressSpace()();
  assert.deepEqual(f.calls, [[read],[read],[read]]);
  assert.equal(key(f.retry, 'Enter'), false);
  assert.equal(key(f.retry, 'Tab'), true);
  for (const control of [f.ext, f.choose, f.remove, f.query]) {
    assert.equal(key(control, 'Enter'), true);
    assert.equal(key(control, ' '), true);
  }
  await f.reply(rule);
  assert.equal(f.d.activeElement, f.ext);
  assert.equal(f.ext.value, 'pdf');
  assert.deepEqual(f.calls, [[read],[read],[read]]);
});

for (const timing of ['before', 'after']) {
  test('abandoned initial read settles ' + timing + ' persisted return', async t => {
    const f = fixture(t);
    await settle();
    f.query.focus();
    f.w.dispatchEvent(new f.w.PageTransitionEvent('pagehide', { persisted: true }));
    if (timing === 'before') await f.reply(rule);
    f.w.dispatchEvent(new f.w.PageTransitionEvent('pageshow'));
    assert.ok(f.retry.hidden && f.choose.disabled);
    f.w.dispatchEvent(new f.w.PageTransitionEvent('pageshow', { persisted: true }));
    assert.ok(!f.retry.hidden && f.choose.disabled && f.ext.disabled && f.remove.disabled);
    assert.equal(f.d.activeElement, f.query);
    assert.deepEqual(f.calls, [[read]]);
    f.retry.click();
    if (timing === 'after') await f.reply(rule);
    assert.equal(f.current.textContent, '');
    assert.ok(f.choose.disabled);
    await f.reply(null);
    assert.equal(f.current.textContent, 'No file type rule set.');
    assert.ok(f.retry.hidden && !f.choose.disabled);
    assert.equal(f.d.activeElement, f.query);
    assert.deepEqual(f.calls, [[read],[read]]);
  });
}

test('ordinary pagehide discards the initial read without recovery actions', async t => {
  const f = fixture(t);
  f.w.dispatchEvent(new f.w.PageTransitionEvent('pagehide'));
  await f.reply(rule);
  f.w.dispatchEvent(new f.w.PageTransitionEvent('pageshow', { persisted: true }));
  assert.ok(f.retry.hidden && f.choose.disabled);
  assert.equal(f.current.textContent, '');
  assert.equal(f.status.textContent, '');
  assert.deepEqual(f.calls, [[read]]);
});
