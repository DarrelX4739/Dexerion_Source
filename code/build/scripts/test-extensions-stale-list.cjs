'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const read = file => fs.readFileSync(path.join(__dirname, '../../code', file), 'utf8');
const html = read('src/renderer/pages/extensions.html');
const theme = read('assets/page-theme.js');
const rows = enabled => [{ id: 'demo', name: 'Demo', enabled }];
const flush = () => new Promise(resolve => setImmediate(resolve));

function fixture(t, initiallyHidden = false) {
  const { window: w } = new JSDOM(html, { runScripts: 'outside-only', pretendToBeVisual: true });
  t.after(() => w.close());
  const d = w.document, list = d.getElementById('list');
  function visibility(state) {
    Object.defineProperty(d, 'visibilityState', { configurable: true, value: state });
    d.dispatchEvent(new w.Event('visibilitychange'));
  }
  if (initiallyHidden) visibility('hidden');
  const reads = [], calls = [];
  w.dexerion = {
    on() {},
    async invoke(channel, ...args) {
      calls.push([channel, ...args]);
      if (channel === 'dex:ext-list') {
        const request = Promise.withResolvers();
        reads.push(request);
        return request.promise;
      }
      return null;
    },
  };
  w.eval(theme);
  w.eval([...d.scripts].find(script => !script.src).textContent);
  async function refresh() {
    const count = reads.length;
    await d.getElementById('load').onclick();
    assert.equal(reads.length, count + 1);
  }
  return { w, d, list, reads, calls, refresh, visibility };
}

for (const order of ['old first', 'new first', 'late rejection']) {
  test('initial read overlaps unpacked action refresh: ' + order, async t => {
    const { d, list, calls, reads, refresh } = fixture(t);
    await refresh();
    assert.deepEqual(calls.slice(1), [['dex:ext-list'], ['dex:ext-load-unpacked'], ['dex:ext-list']]);
    if (order === 'old first') {
      reads[0].resolve(rows(false));
      await flush();
      assert.equal(list.childElementCount, 0);
    }
    reads[1].resolve(rows(true));
    await flush();
    const button = list.querySelector('.acts button');
    assert.equal(button.textContent, 'Disable');
    button.focus();
    if (order === 'late rejection') reads[0].reject(Error('obsolete'));
    if (order === 'new first') reads[0].resolve(rows(false));
    await flush();
    assert.equal(d.activeElement, button);
    assert.equal(list.querySelector('.acts button'), button);
    assert.deepEqual(calls.slice(4), [['dex:ext-icon', 'demo', 64]]);
  });
}

test('latest failure survives late success and retries once', async t => {
  const { list, reads, refresh } = fixture(t);
  await refresh();
  reads[1].reject(Error('current failure'));
  await flush();
  const retry = list.querySelector('.dx-error button');
  reads[0].resolve(rows(false));
  await flush();
  assert.match(list.textContent, /current failure/);
  retry.click();
  retry.click();
  assert.equal(reads.length, 3);
  reads[2].resolve(rows(false));
  await flush();
  assert.equal(list.querySelector('.acts button').textContent, 'Enable');
  assert.equal(list.querySelector('.dx-error'), null);
});

test('superseded Retry leaves the mounted card and newer read alone', async t => {
  const { list, reads, refresh } = fixture(t);
  reads[0].reject(Error('first'));
  await flush();
  const retry = list.querySelector('.dx-error button');
  await refresh();
  retry.click();
  assert.ok(retry.isConnected);
  assert.equal(reads.length, 2);
  reads[1].resolve([]);
  await flush();
  assert.ok(list.querySelector('.dx-empty'));
});

test('toggle stays pending through its refresh and preserves action focus', async t => {
  const { d, list, reads, calls } = fixture(t);
  reads[0].resolve(rows(false));
  await flush();
  const toggle = list.querySelector('.acts button');
  toggle.focus();
  toggle.click();
  await flush();
  assert.equal(toggle.getAttribute('aria-disabled'), 'true');
  toggle.click();
  assert.deepEqual(calls.slice(-2), [['dex:ext-toggle', 'demo', true], ['dex:ext-list']]);
  reads[1].resolve(rows(true));
  await flush();
  assert.equal(d.activeElement, list.querySelector('.acts button'));
  assert.equal(d.activeElement.textContent, 'Disable');
  assert.equal(d.activeElement.hasAttribute('aria-disabled'), false);
});

for (const [name, detach] of Object.entries({
  replaced: ({ list }) => list.replaceWith(list.cloneNode(false)),
  hidden: ({ d }) => Object.defineProperty(d, 'visibilityState', { value: 'hidden' }),
  closed: ({ w }) => Object.defineProperty(w, 'closed', { value: true }),
  pagehide: ({ w }) => w.dispatchEvent(new w.Event('pagehide')),
})) {
  test(name + ' page ignores success, failure and Retry', async t => {
    for (const outcome of ['success', 'failure', 'retry']) {
      const f = fixture(t);
      if (outcome === 'retry') {
        f.reads[0].reject(Error('retry'));
        await flush();
      }
      detach(f);
      const before = f.list.innerHTML, count = f.calls.length;
      if (outcome === 'retry') f.list.querySelector('.dx-error button').click();
      else if (outcome === 'failure') f.reads[0].reject(Error('late'));
      else f.reads[0].resolve(rows(true));
      await flush();
      assert.equal(f.list.innerHTML, before);
      assert.equal(f.calls.length, count);
      assert.equal(f.d.querySelector('.dx-error') !== null, outcome === 'retry' && f.list.isConnected);
    }
  });
}

for (const scenario of ['hidden mount', 'rows', 'empty', 'error', 'before refresh', 'during refresh']) {
  test('visibility recovery: ' + scenario, async t => {
    const mount = scenario === 'hidden mount', toggle = scenario.endsWith('refresh');
    const { d, list, reads, calls, visibility } = fixture(t, mount);
    const outside = d.getElementById('load');
    if (toggle) {
      reads[0].resolve(rows(false));
      await flush();
      const button = list.querySelector('.acts button');
      button.focus();
      button.click();
      if (scenario === 'during refresh') await flush();
    }
    visibility('hidden');
    await flush();
    const count = Number(!mount) + Number(scenario === 'during refresh');
    assert.equal(reads.length, count);
    if (count && scenario !== 'before refresh') {
      const read = reads.at(-1);
      if (scenario === 'error') read.reject(Error('offline'));
      else read.resolve(scenario === 'empty' ? [] : rows(true));
      await flush();
    }
    assert.equal(list.childElementCount, Number(toggle));
    outside.focus();
    visibility('visible');
    visibility('visible');
    await flush();
    if (mount || scenario === 'before refresh') {
      reads.at(-1)?.resolve(rows(true));
      await flush();
    }
    assert.equal(reads.length, toggle ? 2 : 1);
    assert.equal(calls.filter(([key]) => key === 'dex:ext-toggle').length, Number(toggle));
    assert.equal(d.activeElement, outside);
    if (scenario === 'error') {
      assert.match(list.textContent, /offline/);
      list.querySelector('.dx-error button').click();
      assert.equal(reads.length, 2);
      reads[1].resolve(rows(true));
      await flush();
    }
    if (scenario === 'empty') assert.ok(list.querySelector('.dx-empty'));
    else assert.equal(list.querySelector('.acts button')?.textContent, 'Disable');
  });
}

test('a newer refresh supersedes a hidden failure and pagehide cancels a waiting read', async t => {
  const { w, d, list, reads, visibility } = fixture(t);
  visibility('hidden');
  reads[0].reject(Error('old'));
  await flush();
  await d.getElementById('load').onclick();
  visibility('visible');
  await flush();
  assert.equal(list.childElementCount, 0);
  assert.equal(reads.length, 2);
  reads[1].resolve(rows(true));
  await flush();
  assert.equal(list.querySelector('.acts button').textContent, 'Disable');
  visibility('hidden');
  await d.getElementById('load').onclick();
  w.dispatchEvent(new w.Event('pagehide'));
  visibility('visible');
  await flush();
  assert.equal(reads.length, 2);
});

function transition(w, type, persisted = true) {
  w.dispatchEvent(new w.PageTransitionEvent(type, { persisted }));
}

for (const order of ['before return', 'after replacement', 'toggle refresh']) {
  test('persisted return revalidates only the interrupted read: ' + order, async t => {
    const { w, d, list, calls, reads } = fixture(t);
    const toggle = order === 'toggle refresh';
    if (toggle) {
      reads[0].resolve(rows(false));
      await flush();
      list.querySelector('.acts button').click();
      await flush();
    }
    const outside = d.getElementById('load');
    outside.focus();
    const old = reads.at(-1), count = reads.length;
    transition(w, 'pagehide');
    if (order === 'before return') old.resolve(rows(false));
    await flush();
    assert.equal(reads.length, count);
    assert.equal(list.childElementCount, Number(toggle));
    transition(w, 'pageshow');
    transition(w, 'pageshow');
    await flush();
    assert.equal(reads.length, count + 1);
    if (toggle) {
      old.reject(Error('abandoned'));
      await flush();
      assert.equal(list.querySelector('.acts button').getAttribute('aria-disabled'), 'true');
    }
    reads.at(-1).resolve(rows(true));
    await flush();
    if (order === 'after replacement') old.resolve(rows(false));
    await flush();
    const action = list.querySelector('.acts button');
    assert.equal(action.textContent, 'Disable');
    assert.equal(action.hasAttribute('aria-disabled'), false);
    assert.equal(d.activeElement, outside);
    assert.equal(calls.filter(([key]) => key === 'dex:ext-toggle').length, Number(toggle));
    assert.equal(reads.length, count + 1);
  });
}

for (const state of ['unloaded', 'replaced', 'settled', 'failed']) {
  test('no automatic read on return: ' + state, async t => {
    const { w, list, reads } = fixture(t);
    if (state === 'settled') reads[0].resolve(rows(true));
    if (state === 'failed') reads[0].reject(Error('offline'));
    await flush();
    transition(w, 'pagehide', state !== 'unloaded');
    if (state === 'replaced') list.replaceWith(list.cloneNode(false));
    transition(w, 'pageshow');
    reads[0].resolve(rows(false));
    await flush();
    assert.equal(reads.length, 1);
    if (state === 'failed') {
      list.querySelector('.dx-error button').click();
      assert.equal(reads.length, 2);
    } else assert.equal(list.childElementCount, Number(state === 'settled'));
  });
}

for (const operation of ['toggle', 'remove']) {
  test(operation + ' settles while suspended and waits for one fresh list', async t => {
    const { w, d, list, reads } = fixture(t);
    const writes = [], held = Promise.withResolvers(), invoke = w.dexerion.invoke;
    w.dexerion.invoke = (channel, ...args) => {
      if (channel === 'dex:confirm') return Promise.resolve(true);
      if (channel === 'dex:ext-' + operation) {
        writes.push(args);
        return held.promise;
      }
      return invoke(channel, ...args);
    };
    reads[0].resolve(rows(false));
    await flush();
    const remove = operation === 'remove';
    const button = list.querySelectorAll('.acts button')[remove ? 3 : 0];
    button.click();
    await flush();
    assert.equal(writes.length, 1);
    const outside = d.getElementById('load');
    outside.focus();
    transition(w, 'pagehide');
    held.resolve(true);
    await flush();
    assert.equal(reads.length, 1);
    transition(w, 'pageshow');
    await flush();
    assert.equal(reads.length, 2);
    assert.equal(button.getAttribute('aria-disabled'), 'true');
    button.click();
    reads[1].resolve(remove ? [] : rows(true));
    await flush();
    assert.equal(writes.length, 1);
    assert.equal(reads.length, 2);
    assert.equal(d.activeElement, outside);
    if (remove) assert.ok(list.querySelector('.dx-empty'));
    else assert.equal(list.querySelector('.acts button').textContent, 'Disable');
  });
}

test('one restored list releases both actions when neither old read settles', async t => {
  const { w, d, list, reads, calls } = fixture(t);
  const pair = enabled => [...rows(enabled), { id: 'other', name: 'Other', enabled }];
  reads[0].resolve(pair(false));
  await flush();
  const buttons = () => [...list.querySelectorAll('.acts button:first-child')];
  for (const button of buttons()) {
    button.click();
    await flush();
  }
  assert.equal(reads.length, 3);
  const outside = d.getElementById('load');
  outside.focus();
  transition(w, 'pagehide');
  await flush();
  transition(w, 'pageshow');
  await flush();
  assert.equal(reads.length, 4);
  for (const button of buttons()) {
    assert.equal(button.getAttribute('aria-disabled'), 'true');
    button.click();
  }
  reads[3].resolve(pair(true));
  await flush();
  assert.equal(buttons().length, 2);
  for (const button of buttons()) {
    assert.equal(button.textContent, 'Disable');
    assert.equal(button.hasAttribute('aria-disabled'), false);
  }
  assert.equal(reads.length, 4);
  assert.equal(calls.filter(([key]) => key === 'dex:ext-toggle').length, 2);
  assert.equal(d.activeElement, outside);
});

for (const move of ['stay', 'outside', 'before ack', 'refocus', 'different action', 'still present']) {
  test('peer Reload supersedes confirmed Remove: ' + move, async t => {
    const { w, d, list, reads } = fixture(t);
    const peer = { id: 'peer', name: 'Peer', enabled: true };
    const pair = [{ ...rows(true)[0], managementId: 'stable' }, peer];
    const held = Promise.withResolvers(), removal = Promise.withResolvers();
    const invoke = w.dexerion.invoke, writes = [];
    w.dexerion.invoke = (channel, ...args) => {
      if (channel === 'dex:confirm') return Promise.resolve(true);
      if (channel === 'dex:ext-reload' || channel === 'dex:ext-remove') {
        writes.push([channel, ...args]);
        return channel === 'dex:ext-reload' ? held.promise : removal.promise;
      }
      return invoke(channel, ...args);
    };
    reads[0].resolve(pair);
    await flush();
    const [first, second] = list.querySelectorAll('.acts');
    second.children[1].click();
    const remove = first.children[3];
    remove.focus();
    remove.click();
    await flush();
    assert.equal(reads.length, 1);
    assert.deepEqual(writes[1], ['dex:ext-remove', 'demo']);
    const outside = d.getElementById('storeurl');
    if (move === 'before ack') {
      outside.focus();
      assert.equal(d.activeElement, outside);
      remove.focus();
      assert.equal(d.activeElement, remove);
    }
    removal.resolve(true);
    await flush();
    assert.equal(reads.length, 2);
    held.resolve(true);
    await flush();
    assert.equal(reads.length, 3);
    if (move === 'outside' || move === 'refocus') outside.focus();
    if (move === 'refocus') remove.focus();
    if (move === 'different action') first.children[1].focus();
    reads[1].resolve([peer]);
    await flush();
    assert.ok(remove.isConnected);
    reads[2].resolve(move === 'still present' ? pair : [peer]);
    await flush();
    const expected = {
      stay: d.getElementById('installed-extensions'),
      outside,
      'before ack': d.body,
      refocus: d.body,
      'different action': d.body,
      'still present': list.querySelector('[data-extension-operation="remove"]'),
    };
    assert.equal(d.activeElement, expected[move]);
    assert.deepEqual(writes, [['dex:ext-reload', 'peer'], ['dex:ext-remove', 'demo']]);
    assert.equal(reads.length, 3);
  });
}
