'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { JSDOM } = require('jsdom');

const html = readFileSync(resolve(__dirname, '../../code/src/renderer/pages/settings.html'), 'utf8');
const tick = () => new Promise(done => setImmediate(done));
function held() {
  let release, reject;
  const promise = new Promise((yes, no) => { release = yes; reject = no; });
  return { promise, release, reject };
}
const status = (model, extra = {}) => ({
  model, hasKey: true, keyMasked: 'fixture', modelsLoaded: true, modelAvailable: true,
  models: ['A'], allModels: ['A', 'B', 'C'], providers: [{ active: true, baseUrl: '' }], ...extra,
});
const cold = status('A', { modelsLoaded: false, models: [], allModels: [] });
const cleared = { ...cold, hasKey: false };
const accepted = model => ({ ok: true, model });
const stale = { ok: false, error: 'Model selection changed.' };

async function fixture(t, initial = status('A'), fromDexi = false) {
  const dom = new JSDOM(html, {
    url: 'dexerion://settings' + (fromDexi ? '?source=dexi' : ''), runScripts: 'outside-only',
  });
  t.after(() => dom.window.close());
  const { window } = dom, doc = window.document;
  const el = id => doc.getElementById(id);
  const calls = [], picks = [], lists = [], reads = [initial], saves = [], clears = [];
  const f = { el, doc, window, calls, picks, lists, reads, saves, clears, current: status('A') };
  function enqueue(queue) {
    const request = held();
    queue.push(request);
    return request.promise;
  }
  window.dexerion = {
    on() {},
    async invoke(key, arg) {
      if (key.startsWith('dex:ai-')) calls.push(key.slice(7));
      switch (key) {
        case 'dex:settings': return { theme: 'dark', accent: '#1f6f6b' };
        case 'dex:logins': case 'dex:ai-memory-list': return [];
        case 'dex:default-status': case 'dex:update-status': return { supported: false };
        case 'dex:confirm': return true;
        case 'dex:ai-status': return reads.length ? reads.shift() : f.current;
        case 'dex:ai-models-refresh': return enqueue(lists);
        case 'dex:ai-key-clear': return enqueue(clears);
        case 'dex:ai-test': return enqueue(saves);
        case 'dex:ai-model-set': {
          const promise = enqueue(picks);
          picks.at(-1).id = arg;
          return promise;
        }
        default: return null;
      }
    },
  };
  for (const script of doc.querySelectorAll('script:not([src])')) window.eval(script.textContent);
  await tick();
  f.edit = (id, value) => {
    const field = el(id);
    field.value = value;
    field.dispatchEvent(new window.Event('input'));
    return field;
  };
  f.pick = (id, custom = false) => {
    f.edit(custom ? 'aimodel-custom' : 'aimodel', id).dispatchEvent(new window.Event('change'));
    return picks.at(-1);
  };
  f.refresh = () => { el('aimodels').click(); return lists.at(-1); };
  f.check = model => {
    assert.equal(el('aimodel').value, model);
    assert.equal(el('aisub').textContent, 'Model: ' + model);
  };
  f.note = () => el('aimodelsub').textContent;
  f.toast = () => el('saved').classList.contains('show');
  return f;
}

for (const early of [true, false]) {
  test('older catalogue delivered ' + (early ? 'before' : 'after') + ' B commits', async t => {
    const f = await fixture(t);
    f.check('A');
    const list = f.refresh(), b = f.pick('B');
    if (early) {
      list.release({ ok: true, ...status('A') });
      await tick();
      assert.equal(f.el('aimodel').value, 'B');
      assert.equal(f.toast(), false);
    }
    f.current = status('B');
    b.release(accepted('B'));
    await tick();
    if (!early) { list.release({ ok: true, ...status('A') }); await tick(); }
    f.check('B');
    assert.deepEqual(f.picks.map(p => p.id), ['B']);
  });
  for (const customLast of [true, false]) {
    test('stale B early=' + early + ', custom last=' + customLast, async t => {
      const f = await fixture(t);
      const b = f.pick('B', !customLast), c = f.pick('C', customLast);
      if (early) {
        b.release(stale);
        await tick();
        assert.doesNotMatch(f.note(), /selection changed/);
        assert.equal(f.toast(), false);
      }
      f.current = status('C');
      c.release(accepted('C'));
      await tick();
      if (!early) { b.release(stale); await tick(); }
      f.check('C');
      assert.doesNotMatch(f.note(), /selection changed/);
      assert.notEqual(f.el('aimodel-custom').value, 'B');
      assert.deepEqual(f.picks.map(p => p.id), ['B', 'C']);
      assert.deepEqual(f.calls.filter(k => !['status', 'memory-list'].includes(k)), ['model-set', 'model-set']);
    });
  }
}

test('a superseded reconciliation cannot overwrite C or its warning', async t => {
  const f = await fixture(t), old = held();
  f.reads.push(old.promise);
  f.pick('B').release(accepted('B'));
  await tick();
  f.current = status('C');
  f.pick('C').release({ ...accepted('C'), warning: 'Saved but unverified' });
  await tick();
  old.release(status('B'));
  await tick();
  f.check('C');
  assert.equal(f.note(), 'Saved but unverified');
  assert.equal(f.toast(), false);
});

for (const result of [{ ok: false, error: 'Storage refused' }, { ok: false, error: 'Missing', model: 'B' },
  { ...accepted('B'), warning: 'Key rejected' }]) {
  test('account status and persistent feedback for ' + (result.error || result.warning), async t => {
    const f = await fixture(t);
    const actual = result.warning ? 'B' : result.model ? 'C' : 'A';
    f.current = status(actual);
    f.pick('B').release(result);
    await tick();
    f.check(actual);
    f.refresh().release({ ok: true, ...status('B') });
    await tick();
    f.check(actual);
    assert.equal(f.note(), result.error || result.warning);
    assert.equal(f.toast(), false);
    assert.equal(f.picks.length, 1);
  });
}

for (const ok of [false, true]) test('unavailable reconciliation, setter ok=' + ok, async t => {
  const f = await fixture(t), read = held();
  f.reads.push(read.promise);
  f.pick('B').release(ok ? accepted('B') : { ok: false, error: 'Refused' });
  await tick();
  assert.equal(f.calls.filter(k => k === 'status').length, 2);
  read.reject(Error('offline'));
  await tick();
  assert.equal(f.el('aimodel').value, '');
  assert.doesNotMatch(f.el('aisub').textContent, /Model: [AB]/);
  assert.match(f.note(), ok ? /status/i : /Refused/);
  assert.equal(f.toast(), false);
});

test('drafts and focus survive picker and catalogue replies', async t => {
  const f = await fixture(t);
  const pick = f.pick('B', true);
  f.edit('aimodel-custom', 'draft').focus();
  f.edit('aibaseurl', 'https://draft.invalid');
  f.edit('aikey', 'unsent');
  f.current = status('B');
  pick.release(accepted('B'));
  await tick();
  f.refresh().release({ ok: true, ...status('A') });
  await tick();
  f.check('B');
  assert.equal(f.doc.activeElement, f.el('aimodel-custom'));
  assert.equal(f.el('aimodel-custom').value, 'draft');
  assert.equal(f.el('aibaseurl').value, 'https://draft.invalid');
  assert.equal(f.el('aikey').value, 'unsent');
});

test('explicit custom clear uses effort status exactly once', async t => {
  const f = await fixture(t);
  f.current = status('C');
  f.pick('', true).release(accepted('A'));
  await tick();
  f.check('C');
  assert.deepEqual(f.picks.map(p => p.id), ['']);
});

test('Dexi navigation is local and click uses account effort', async t => {
  const f = await fixture(t, cold, true);
  assert.deepEqual(f.calls, ['status', 'memory-list']);
  f.current = status('C');
  f.refresh().release({ ok: true, ...status('A') });
  await tick();
  f.check('C');
  assert.equal(f.lists.length, 1);
});

test('explicit refresh supersedes automatic catalogue and stale initial status', async t => {
  for (const delayInitial of [false, true]) {
    const old = held();
    const f = await fixture(t, delayInitial ? old.promise : cold);
    assert.equal(f.lists.length, delayInitial ? 0 : 1);
    f.current = status('C');
    f.refresh().release({ ok: true, ...status('A') });
    await tick();
    if (delayInitial) old.release(cold);
    else f.lists[0].release({ ok: true, ...status('A') });
    await tick();
    f.check('C');
    assert.equal(f.lists.length, delayInitial ? 1 : 2);
    assert.equal(f.el('aimodel-custom').disabled, false);
  }
});

test('overlapping refresh status reads paint in request order', async t => {
  const f = await fixture(t, cold), old = held();
  f.reads.push(old.promise);
  f.lists[0].release({ ok: true, ...status('A') });
  await tick();
  f.current = status('C');
  f.refresh().release({ ok: true, ...status('B') });
  await tick();
  old.release(status('B'));
  await tick();
  f.check('C');
});

test('confirmed key removal invalidates a pending pick and catalogue', async t => {
  const f = await fixture(t), list = f.refresh(), pick = f.pick('B');
  f.el('aiclear').click();
  await tick();
  f.current = cleared;
  f.clears[0].release(cleared);
  await tick();
  pick.release(stale);
  list.release({ ok: true, ...status('A') });
  await tick();
  assert.equal(f.el('aimodel').disabled, true);
  assert.equal(f.el('aisub').hidden, true);
  assert.doesNotMatch(f.note(), /selection changed/);
  assert.equal(f.picks.length, 1);
});

test('Save & test cannot repaint an older model or overwrite drafts', async t => {
  const f = await fixture(t);
  f.edit('aikey', 'fixture');
  f.el('aisave').click();
  await tick();
  f.lists[0].release({ ok: true, ...status('A') });
  await tick();
  f.current = status('C');
  f.pick('C').release({ ...accepted('C'), warning: 'Unverified' });
  await tick();
  f.edit('aibaseurl', 'https://draft.invalid').focus();
  f.saves[0].release(accepted('A'));
  await tick();
  f.check('C');
  assert.equal(f.note(), 'Unverified');
  assert.doesNotMatch(f.el('aikeymsg').textContent, /model A/);
  assert.equal(f.el('aibaseurl').value, 'https://draft.invalid');
  assert.equal(f.doc.activeElement, f.el('aibaseurl'));
  assert.equal(f.toast(), false);
  assert.deepEqual(f.calls.filter(k => !['status', 'memory-list'].includes(k)),
    ['baseurl-set', 'key-set', 'models-refresh', 'test', 'model-set']);
});

test('page exit invalidates a pending selection', async t => {
  const f = await fixture(t), pick = f.pick('B');
  f.window.dispatchEvent(new f.window.Event('pagehide'));
  pick.release(accepted('B'));
  await tick();
  assert.equal(f.toast(), false);
  assert.equal(f.calls.filter(k => k === 'status').length, 1);
});

test('a late connection test cannot cancel a pending picker status read', async t => {
  const f = await fixture(t), read = held();
  f.el('aisave').click();
  await tick();
  f.lists[0].release({ ok: true, ...status('A') });
  await tick();
  f.reads.push(read.promise);
  f.pick('B').release(accepted('B'));
  await tick();
  f.saves[0].release(accepted('A'));
  await tick();
  read.release(status('B'));
  await tick();
  f.check('B');
  assert.doesNotMatch(f.el('aikeymsg').textContent, /model A/);
});

test('a later endpoint commit invalidates an in-flight picker read', async t => {
  const f = await fixture(t), old = held();
  f.reads.push(old.promise);
  f.pick('B').release(accepted('B'));
  await tick();
  f.current = status('C');
  f.edit('aibaseurl', 'https://fixture.invalid').dispatchEvent(new f.window.Event('change'));
  await tick();
  old.release(status('B'));
  await tick();
  f.check('C');
  assert.equal(f.calls.filter(k => k === 'baseurl-set').length, 1);
});

test('a completed key clear cannot repaint a newer connection', async t => {
  const f = await fixture(t);
  f.el('aiclear').click();
  await tick();
  f.edit('aikey', 'replacement');
  f.el('aisave').click();
  await tick();
  f.lists[0].release({ ok: true, ...status('A') });
  await tick();
  f.current = status('C');
  f.saves[0].release(accepted('A'));
  await tick();
  f.clears[0].release(cleared);
  await tick();
  f.check('C');
  assert.equal(f.el('aimodel').disabled, false);
  assert.equal(f.el('aimodel-custom').disabled, false);
});

test('a fresh refusal removes the preceding selection success toast', async t => {
  const f = await fixture(t);
  f.current = status('B');
  f.pick('B').release(accepted('B'));
  await tick();
  assert.equal(f.toast(), true);
  f.pick('C').reject(Error('Write refused'));
  await tick();
  f.check('B');
  assert.equal(f.note(), 'Write refused');
  assert.equal(f.toast(), false);
});

test('normal entry still loads once and honours account effort', async t => {
  const f = await fixture(t, cold);
  assert.equal(f.lists.length, 1);
  f.current = status('C');
  f.lists[0].release({ ok: true, ...status('A') });
  await tick();
  f.check('C');
  assert.equal(f.lists.length, 1);
  assert.equal(f.picks.length, 0);
});

test('a custom pick during cold load keeps its model when options arrive', async t => {
  const f = await fixture(t, cold);
  f.current = { ...cold, model: 'C' };
  f.pick('C', true).release(accepted('C'));
  await tick();
  f.current = status('C');
  f.lists[0].release({ ok: true, ...status('A') });
  await tick();
  f.check('C');
  assert.equal(f.lists.length, 1);
  assert.equal(f.picks.length, 1);
});

test('failed Save & test keeps the key for correction and uses effort status', async t => {
  const f = await fixture(t);
  f.edit('aikey', 'fixture');
  f.el('aisave').click();
  await tick();
  f.lists[0].release({ ok: true, ...status('A') });
  await tick();
  f.current = status('C');
  f.saves[0].release({ ok: false, error: 'Rejected' });
  await tick();
  assert.equal(f.el('aimodel').value, 'C');
  assert.equal(f.el('aikey').value, 'fixture');
  assert.match(f.el('aikeymsg').textContent, /Rejected/);
  assert.match(f.el('aisub').textContent, /last test failed/);
  assert.equal(f.toast(), false);
});

test('confirmed key removal invalidates a held picker status read', async t => {
  const f = await fixture(t), read = held();
  f.reads.push(read.promise);
  f.pick('B').release(accepted('B'));
  await tick();
  f.el('aiclear').click();
  await tick();
  f.current = cleared;
  f.clears[0].release(cleared);
  await tick();
  read.release(status('B'));
  await tick();
  assert.equal(f.el('aimodel').disabled, true);
  assert.equal(f.el('aimodel').value, '');
  assert.equal(f.el('aisub').hidden, true);
});

// Model lifecycle events are paired explicitly. JSDOM normally reports hidden.
function lifecycle(f) {
  let hidden = false;
  Object.defineProperty(f.doc, 'hidden', { get: () => hidden });
  const page = (type, persisted) =>
    f.window.dispatchEvent(new f.window.PageTransitionEvent(type, { persisted }));
  return {
    hide: (persisted = true) => page('pagehide', persisted),
    show: (persisted = true) => page('pageshow', persisted),
    visible(value) {
      hidden = !value;
      f.doc.dispatchEvent(new f.window.Event('visibilitychange'));
    },
    reads: () => f.calls.filter(k => k === 'status').length,
  };
}

for (const early of [true, false]) test('persisted restoration, commit before show=' + early, async t => {
  const f = await fixture(t), page = lifecycle(f);
  const b = f.pick('B');
  f.edit('aimodel-custom', 'draft').focus();
  f.edit('aibaseurl', 'https://draft.invalid');
  page.hide();
  if (!early) { page.show(); await tick(); }
  f.current = status('B');
  b.release(accepted('B'));
  await tick();
  if (early) { assert.equal(page.reads(), 1); page.show(); }
  page.show();
  await tick();
  f.check('B');
  assert.deepEqual(f.calls, ['status', 'memory-list', 'model-set', 'status']);
  assert.equal(f.doc.activeElement, f.el('aimodel-custom'));
  assert.equal(f.el('aimodel-custom').value, 'draft');
  assert.equal(f.el('aibaseurl').value, 'https://draft.invalid');
  assert.equal(f.toast(), false);
});

test('hidden restore waits for visibility, reads once and never loads a catalogue', async t => {
  const f = await fixture(t), page = lifecycle(f);
  f.current = cold;
  page.show();
  page.hide();
  page.visible(false);
  page.show();
  page.show();
  await tick();
  assert.equal(page.reads(), 1);
  page.visible(true);
  page.visible(true);
  page.show();
  await tick();
  assert.deepEqual(f.calls, ['status', 'memory-list', 'status']);
  assert.equal(f.el('aimodel').disabled, true);
});

test('hard exit, unpaired events and a detached picker cannot resume', async t => {
  for (const mode of ['hard', 'detached', 'unpaired']) {
    const f = await fixture(t), page = lifecycle(f);
    if (mode !== 'unpaired') page.hide(mode !== 'hard');
    if (mode === 'detached') f.el('aimodel').remove();
    page.show(false);
    page.show();
    page.visible(true);
    await tick();
    assert.equal(page.reads(), 1);
  }
});

test('later selection owns the display over a held resume read', async t => {
  const f = await fixture(t), page = lifecycle(f), old = held();
  f.reads.push(old.promise);
  page.hide();
  page.show();
  await tick();
  assert.equal(page.reads(), 2);
  f.current = status('C');
  f.pick('C').release({ ...accepted('C'), warning: 'Still unverified' });
  await tick();
  old.release(status('B'));
  await tick();
  f.check('C');
  assert.equal(f.note(), 'Still unverified');
  assert.equal(f.toast(), false);
});

test('a second hide invalidates the first resume read', async t => {
  const f = await fixture(t), page = lifecycle(f), old = held();
  f.reads.push(old.promise);
  page.hide();
  page.show();
  await tick();
  page.hide();
  f.current = status('C');
  page.show();
  await tick();
  old.release(status('B'));
  await tick();
  assert.equal(page.reads(), 3);
  f.check('C');
});

for (const error of [false, true]) test('unrelated toast survives picks and stale replies, error=' + error, async t => {
  const f = await fixture(t), saved = f.el('saved');
  f.current = status('B');
  f.pick('B').release(accepted('B'));
  await tick();
  const message = error ? 'Appearance failed' : 'Appearance saved';
  f.window.toast(message, error);
  const old = f.pick('A');
  assert.equal(f.toast(), true);
  f.pick('C').release({ ok: false, error: 'Storage refused' });
  await tick();
  old.release(accepted('A'));
  await tick();
  f.check('B');
  assert.equal(f.note(), 'Storage refused');
  assert.equal(f.toast(), true);
  assert.equal(saved.textContent, message);
  assert.equal(saved.classList.contains('err'), error);
  saved.classList.remove('show'); // simulate normal expiry
  f.current = status('C');
  f.pick('C').release(accepted('C'));
  await tick();
  f.check('C');
  assert.equal(f.toast(), true);
  assert.equal(saved.textContent, 'Saved');
  assert.equal(saved.classList.contains('err'), false);
});

test('an intervening shared error is not overwritten by a model read', async t => {
  const f = await fixture(t), read = held();
  f.reads.push(read.promise);
  f.pick('B').release(accepted('B'));
  await tick();
  f.window.toast('Could not save the endpoint.', true);
  read.release(status('B'));
  await tick();
  f.check('B');
  assert.equal(f.el('saved').textContent, 'Could not save the endpoint.');
  assert.equal(f.el('saved').classList.contains('err'), true);
});

test('explicit successful refresh retains its live feedback, passive refresh stays quiet', async t => {
  const f = await fixture(t, cold);
  f.lists[0].release({ ok: true, ...status('A') });
  await tick();
  assert.equal(f.toast(), false);
  f.refresh().release({ ok: true, ...status('A') });
  await tick();
  assert.equal(f.toast(), true);
  assert.equal(f.el('saved').getAttribute('role'), 'status');
  assert.equal(f.el('saved').textContent, 'Saved');
});

test('Save & test announces the account model and never leaves a stale success label', async t => {
  const f = await fixture(t);
  f.el('aisave').click();
  await tick();
  f.lists[0].release({ ok: true, ...status('A') });
  await tick();
  f.current = status('B');
  f.saves[0].release(accepted('A'));
  await tick();
  f.check('B');
  assert.equal(f.el('aikeymsg').textContent, 'Connected ✓ — model B');
  f.current = status('C');
  f.pick('C').release(accepted('C'));
  await tick();
  f.check('C');
  assert.doesNotMatch(f.el('aikeymsg').textContent, /model B/);
});

test('a new pick can supersede the pre-cache setter before it settles', async t => {
  const f = await fixture(t), page = lifecycle(f);
  const old = f.pick('B');
  page.hide();
  page.show();
  f.current = status('C');
  f.pick('C', true).release(accepted('C'));
  await tick();
  f.check('C');
  old.release(stale);
  await tick();
  f.check('C');
  assert.doesNotMatch(f.note(), /selection changed/);
  assert.equal(page.reads(), 2);
  assert.deepEqual(f.picks.map(p => p.id), ['B', 'C']);
});

test('resume and manual refresh preserve an unrelated live connection toast', async t => {
  const f = await fixture(t), page = lifecycle(f);
  f.el('aisave').click();
  await tick();
  f.lists[0].release({ ok: true, ...status('A') });
  await tick();
  f.saves[0].release(accepted('A'));
  await tick();
  const saved = f.el('saved'), timer = saved._x;
  assert.equal(f.toast(), true);
  const old = f.pick('B');
  page.hide();
  f.current = status('B');
  old.release(accepted('B'));
  await tick();
  page.show();
  await tick();
  f.refresh().release({ ok: true, ...status('A') });
  await tick();
  f.check('B');
  assert.equal(f.toast(), true);
  assert.equal(saved._x, timer);
});
