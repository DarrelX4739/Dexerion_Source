'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const source = file => fs.readFileSync(path.join(__dirname, '../../code', file), 'utf8');
const html = source('src/renderer/pages/settings.html');
const flush = () => new Promise(resolve => setImmediate(resolve));
const read = ['dex:sidebar-settings'];
const compact = [...read, { rail: { railMode: 'compact' } }];
const tool = [...read, { tools: { demo: 'inline' } }];
const saved = 'Sidebar settings saved.';
const failed = 'Could not save the sidebar setting. Try again.';
const loadError = 'Sidebar settings could not be loaded. Reload this page to try again.';

function state(railMode = 'auto', demo = 'off') {
  return { rail: { railMode, railWidth: 220, railHoverDelay: 100, railCloseDelay: 200, railAnimate: true },
    catalog: [{ id: 'demo', title: 'Demo' }], tools: { demo } };
}

async function fixture(t, ...expected) {
  const { window: w } = new JSDOM(html, {
    url: 'dexerion://settings#sidebar', runScripts: 'outside-only', pretendToBeVisual: true,
  });
  const d = w.document, calls = [], requests = [];
  t.after(() => {
    w.close();
    assert.deepEqual(calls, [read, ...expected]);
  });
  w.scrollTo = () => {};
  w.dexerion = { invoke(...args) {
    calls.push(structuredClone(args));
    const request = Promise.withResolvers();
    requests.push(request);
    return request.promise;
  }};
  const mode = d.querySelector('#sidebar-mode'), status = d.querySelector('#sidebar-save-status');
  async function reply(index, result) {
    const request = requests[index];
    if (result instanceof Error) request.reject(result);
    else request.resolve(result);
    await flush();
  }
  function check(value, message = '', error = false) {
    assert.deepEqual([mode.value, status.textContent, status.hasAttribute('data-error')],
      [value, message, error]);
  }
  async function focus() {
    w.dispatchEvent(new w.Event('focus'));
    await flush();
  }
  async function change(value = 'compact', input = mode) {
    assert.equal(input.disabled, false);
    input.value = value;
    input.dispatchEvent(new w.Event('change', { bubbles: true }));
    await flush();
  }
  for (const script of d.scripts) {
    if (['dexerion://assets/sidebar-settings-page.js', 'dexerion://assets/settings-finder.js'].includes(script.src))
      w.eval(source('assets/' + script.src.split('/').pop()));
  }
  assert.equal(d.activeElement.id, 'sidebar-title');
  await focus();
  await reply(0, state());
  assert.deepEqual(calls, [read]);
  check('auto');
  return { focus, change, check, reply, calls, d, w, select: d.querySelector('#sidebar-tool-rows select') };
}

for (const order of ['early success', 'late success', 'late rejection']) {
  test('focus before Compact save: ' + order, async t => {
    const f = await fixture(t, read, compact);
    await f.focus();
    await f.change();
    if (order === 'early success') {
      await f.reply(1, state());
    }
    await f.reply(2, state('compact'));
    f.check('compact', saved);
    if (order !== 'early success') await f.reply(1, order === 'late success' ? state() : Error());
    f.check('compact', saved);
    assert.ok(f.d.querySelector('#sidebar-open-delay').disabled);
  });
}

test('only the latest focus can paint, and a current load failure is reported', async t => {
  const f = await fixture(t, read, read, read);
  await f.focus();
  await f.focus();
  await f.reply(2, state('expanded'));
  await f.reply(1, state());
  await f.focus();
  await f.reply(3, Error());
  f.check('expanded', loadError, true);
});

test('focus queued between writes cannot read over the later tool change', async t => {
  const f = await fixture(t, compact, tool, read);
  await f.change();
  await f.focus();
  await f.change('inline', f.select);
  assert.deepEqual(f.calls, [read, compact]);
  await f.reply(1, state('compact'));
  await f.reply(2, state('compact', 'inline'));
  f.check('compact', saved);
  assert.equal(f.select.value, 'inline');
  f.d.dispatchEvent(new f.w.Event('visibilitychange'));
  assert.equal(f.calls.length, 3);
  await f.focus();
  await f.reply(3, state('expanded', 'popup'));
  f.check('expanded', saved);
  assert.equal(f.select.value, 'popup');
});

test('failed save reconciles before a waiting focus refresh', async t => {
  const f = await fixture(t, compact, read, read);
  await f.change();
  await f.reply(1, Error());
  await f.focus();
  assert.equal(f.calls.length, 3);
  await f.reply(2, state('expanded'));
  f.check('expanded', failed, true);
  await f.reply(3, state());
  f.check('auto', failed, true);
});

test('older focus rejection cannot replace failed-save feedback or block the next save', async t => {
  const f = await fixture(t, read, compact, read, compact);
  await f.focus();
  await f.change();
  await f.reply(2, Error());
  await f.reply(3, state());
  await f.reply(1, Error());
  f.check('auto', failed, true);
  await f.change();
  await f.reply(4, state('compact'));
  f.check('compact', saved);
});

test('a pending tool edit survives a focus reply before save completion', async t => {
  const f = await fixture(t, read, tool);
  await f.focus();
  await f.change('inline', f.select);
  await f.reply(1, state());
  const pending = f.select.value;
  await f.reply(2, state('auto', 'inline'));
  assert.equal(pending, 'inline');
  f.check('auto', saved);
});

test('validation feedback survives an earlier focus failure', async t => {
  const f = await fixture(t, read, read);
  await f.focus();
  const width = f.d.querySelector('#sidebar-width');
  await f.change('301', width);
  await f.reply(2, state());
  await f.reply(1, Error());
  assert.equal(width.value, '220');
  f.check('auto', 'Enter a value between 176 and 300.', true);
});

test('failed reconciliation still releases a queued write and the latest focus', async t => {
  const f = await fixture(t, compact, read, tool, read);
  await f.change();
  await f.change('inline', f.select);
  await f.focus();
  await f.reply(1, Error());
  await f.reply(2, Error());
  f.check('compact', failed, true);
  assert.deepEqual(f.calls, [read, compact, read, tool]);
  await f.reply(3, state('auto', 'inline'));
  f.check('auto', saved);
  await f.reply(4, state('expanded', 'inline'));
  f.check('expanded', saved);
});

function type(f, input, value) {
  input.focus();
  input.value = value;
  input.dispatchEvent(new f.w.Event('input', { bubbles: true }));
}

for (const [id, key, value] of [
  ['sidebar-width', 'railWidth', 263],
  ['sidebar-open-delay', 'railHoverDelay', 125],
  ['sidebar-close-delay', 'railCloseDelay', 325],
]) {
  test(id + ' keeps live input across pending and returning focus until change', async t => {
    const f = await fixture(t, read, [...read, { rail: { [key]: value } }], read);
    const input = f.d.getElementById(id);
    await f.focus();
    type(f, input, String(value));
    await f.reply(1, state());
    assert.equal(input.valueAsNumber, value);
    await f.focus();
    assert.deepEqual(f.calls, [read, read]);
    input.dispatchEvent(new f.w.Event('change', { bubbles: true }));
    await flush();
    const result = state();
    result.rail[key] = value;
    await f.reply(2, result);
    f.check('auto', saved);
    await f.focus();
    await f.reply(3, state());
    assert.equal(input.valueAsNumber, state().rail[key]);
  });
}

test('a live draft invalidates pending errors, restoring the original releases refresh without change', async t => {
  const f = await fixture(t, read, read, read);
  const width = f.d.getElementById('sidebar-width');
  await f.focus();
  type(f, width, '263');
  await f.reply(1, Error());
  f.check('auto');
  type(f, width, '220');
  await f.focus();
  await f.reply(2, state('expanded'));
  f.check('expanded');
  width.blur();
  await f.focus();
  await f.reply(3, Error());
  f.check('expanded', loadError, true);
});

test('invalid live width validates on change at blur, then allows return refresh', async t => {
  const f = await fixture(t, read, read);
  const width = f.d.getElementById('sidebar-width');
  type(f, width, '301');
  await f.focus();
  assert.deepEqual(f.calls, [read]);
  width.dispatchEvent(new f.w.Event('change', { bubbles: true }));
  width.blur();
  await f.reply(1, state());
  assert.equal(width.value, '220');
  const message = 'Enter a value between 176 and 300.';
  f.check('auto', message, true);
  await f.focus();
  await f.reply(2, state('expanded'));
  f.check('expanded', message, true);
});

test('window blur keeps the active draft, leaving the field without change releases it', async t => {
  const f = await fixture(t, read);
  const width = f.d.getElementById('sidebar-width');
  type(f, width, '263');
  f.w.dispatchEvent(new f.w.Event('blur'));
  width.dispatchEvent(new f.w.Event('blur'));
  await f.focus();
  assert.deepEqual(f.calls, [read]);
  width.value = '220';
  width.blur();
  await f.focus();
  await f.reply(1, state('expanded'));
  f.check('expanded');
});

const delayError = 'Enter a value between 0 and 900.';
async function invalidDelay(f) {
  const delay = f.d.getElementById('sidebar-open-delay');
  assert.deepEqual([delay.min, delay.max], ['0', '900']);
  type(f, delay, '901');
  await f.change('901', delay);
  delay.blur();
  assert.deepEqual(f.calls.at(-1), read);
  return delay;
}

for (const order of ['validation only', 'early success', 'late success', 'late rejection']) {
  test('Open delay validation: ' + order, async t => {
    const only = order === 'validation only';
    const f = await fixture(t, read, ...(only ? [] : [compact]));
    const delay = await invalidDelay(f);
    if (only || order === 'early success') {
      await f.reply(1, state());
      assert.equal(delay.value, '100');
      f.check('auto', delayError, true);
      if (only) return;
    }
    await f.change();
    await f.reply(2, state('compact'));
    f.check('compact', saved);
    if (order.startsWith('late')) await f.reply(1, order === 'late success' ? state() : Error());
    f.check('compact', saved);
    assert.ok(delay.disabled);
  });
}

test('a newer width validation owns reconciliation and feedback across navigation', async t => {
  const f = await fixture(t, read, read);
  await invalidDelay(f);
  const width = f.d.getElementById('sidebar-width');
  await f.change('301', width);
  for (const hash of ['#search', '#sidebar']) {
    f.w.history.replaceState(null, '', hash);
    f.w.dispatchEvent(new f.w.Event('hashchange'));
    f.d.dispatchEvent(new f.w.Event('visibilitychange'));
  }
  await f.reply(2, state('expanded'));
  await f.reply(1, state());
  assert.equal(width.value, '220');
  f.check('expanded', 'Enter a value between 176 and 300.', true);
});

test('a new draft survives validation and still blocks focus refresh', async t => {
  const f = await fixture(t, read);
  const delay = await invalidDelay(f);
  type(f, delay, '125');
  await f.reply(1, state());
  assert.equal(delay.value, '125');
  f.check('auto');
  await f.focus();
});

test('queued Compact supersedes validation before its write starts', async t => {
  const f = await fixture(t, tool, read, compact);
  await f.change('inline', f.select);
  await invalidDelay(f);
  await f.change();
  assert.deepEqual(f.calls, [read, tool, read]);
  await f.reply(2, state());
  f.check('compact');
  assert.equal(f.select.value, 'inline');
  await f.reply(1, state('auto', 'inline'));
  await f.reply(3, state('compact', 'inline'));
  f.check('compact', saved);
});

test('failed save reconciliation keeps ownership over older validation', async t => {
  const f = await fixture(t, read, compact, read);
  await invalidDelay(f);
  await f.change();
  await f.reply(2, Error());
  await f.reply(3, state('expanded'));
  await f.reply(1, state());
  f.check('expanded', failed, true);
});

test('focus alone does not cancel current validation feedback', async t => {
  const f = await fixture(t, read, read);
  const delay = await invalidDelay(f);
  await f.focus();
  await f.reply(1, state());
  assert.equal(delay.value, '100');
  f.check('auto', delayError, true);
  await f.reply(2, state());
  f.check('auto', delayError, true);
});
