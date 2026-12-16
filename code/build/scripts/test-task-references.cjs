'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const model = require('../../code/src/main/task-references');
const tasks = require('../../code/src/main/tasks');
const { createPomodoro } = require('../../code/src/main/pomodoro');

const now = Date.UTC(2035, 0, 24, 9, 0);
const task = (id, more = {}) => ({ id, title: id, dueMs: now + 180_000, hasTime: true,
  priority: 'medium', createdAt: now, done: false, notes: 'Private task content', ...more });
const source = (url, title = 'Research notes') => ({ url, title, body: 'Not link metadata', cookies: 'Never needed' });
const result = (out, key) => { assert.equal(out.ok, true, out.reason); return out[key]; };
const ids = rows => rows.map(row => row.id);
const safe = source('https://Example.test:443/notes/q?view=full#chapter-2');

test('attaches explicit safe page links with exact navigation, strips unrelated fields', () => {
  const own = [task('design')];
  const saved = model.attachTaskReference(own, null, 'design', safe, now);
  assert.equal(saved.reference.url, 'https://example.test/notes/q?view=full#chapter-2');
  assert.deepEqual(Object.keys(saved.reference).sort(), ['id', 'savedAt', 'site', 'title', 'url']);
  assert.equal(saved.reference.savedAt, now);
  assert.equal(saved.reference.site, 'example.test');
  assert.equal(saved.reference.title, 'Research notes');
  assert.equal(own[0].references, undefined);
  assert.equal(model.attachTaskReference(own, saved.referencesByTask, 'design', { ...safe, title: 'another title' }).reason, 'duplicate');
  const different = model.attachTaskReference(own, saved.referencesByTask, 'design', source(safe.url.replace('chapter-2', 'chapter-3')));
  assert.equal(different.ok, true);
  assert.notEqual(different.reference.id, saved.reference.id);
});

test('rejects unsupported destinations and recognizable credential material; title is safe text', () => {
  const rejected = ['about:blank', 'dexerion://newtab', 'file:///home/example', 'blob:https://example.test/x',
    'app://example.test/', 'ftp://example.test/', '//example.test', 'https://u:p@example.test/',
    'https://@example.test/', 'https://examp\\le.test/', 'https://example.test/?Access_Token=dummy',
    'https://example.test/?%61pi-key=dummy', 'https://example.test/#/cb?token=dummy',
    'https://example.test/?code=dummy&state=dummy', 'https://example.test/?X-Amz-Signature=dummy',
    'https://example.test/?sig=dummy&sv=dummy&se=dummy', 'https://example.test/?key-pair-id=dummy&signature=dummy',
    'https://example.test/?q=' + 'a'.repeat(2048), ' https://example.test'];
  for (const url of rejected) assert.equal(model.normalizeTaskReferenceSource(source(url)), null, url);
  assert.equal(model.normalizeTaskReferenceSource(source(safe.url, '\u202E\u0000Research \u202CDocs')).title, 'Research Docs');
  assert.equal(model.normalizeTaskReferenceSource(source(safe.url, '')).title, 'example.test');
});

test('does not attach to a stale, deleted or completed task; existing completed links can be found and removed', () => {
  const own = [task('open'), task('closed', { done: true })];
  for (const id of ['closed', 'missing', '__proto__', { id: 'open' }]) {
    assert.equal(model.attachTaskReference(own, {}, id, safe).reason, 'stale');
  }
  const saved = model.attachTaskReference([task('closed')], {}, 'closed', safe);
  assert.equal(saved.ok, true);
  const ref = saved.reference.id;
  assert.equal(model.findTaskReference(own, saved.referencesByTask, 'open', ref), null);
  assert.equal(model.findTaskReference(own, saved.referencesByTask, 'closed', ref).url, saved.reference.url);
  assert.deepEqual(ids(model.listTaskReferences(own, saved.referencesByTask)), ['open', 'closed']);
  const removed = model.removeTaskReference(own, saved.referencesByTask, 'closed', ref);
  assert.equal(removed.ok, true);
  assert.equal(Object.keys(removed.referencesByTask).length, 0);
  assert.equal(own.length, 2);
  assert.equal(own[1].done, true);
  assert.deepEqual(ids(model.listTaskReferences(own, removed.referencesByTask)), ['open']);
  assert.equal(model.removeTaskReference(own, removed.referencesByTask, 'closed', ref).reason, 'stale');
});

test('the caller’s own account index is the sole source of saved links, even when IDs overlap', () => {
  const accountA = [task('tWin')];
  const accountB = [task('tWin')];
  const a = model.attachTaskReference(accountA, {}, 'tWin', source('https://account-a.test/'));
  const b = model.attachTaskReference(accountB, {}, 'tWin', source('https://account-b.test/'));
  assert.equal(model.findTaskReference(accountB, b.referencesByTask, 'tWin', a.reference.id), null);
  assert.equal(model.removeTaskReference(accountB, b.referencesByTask, 'tWin', a.reference.id).reason, 'stale');
  assert.equal(model.listTaskReferences(accountB, b.referencesByTask)[0].references[0].url, 'https://account-b.test/');
  assert.equal(model.listTaskReferences(accountA, {})[0].references.length, 0);
  assert.equal(model.listTaskReferences([], a.referencesByTask).length, 0);
});

test('task order, New Tab top three, due flags and Pomodoro state do not change across save/reload', () => {
  const own = [task('z', { dueMs: now + 200 }), task('a', { priority: 'high', dueMs: now + 200 }),
    task('today', { dueMs: now + 50, priority: 'low', remindedPre: true }),
    task('later', { dueMs: now + 9000 }), task('done', { done: true })];
  const fixture = structuredClone(own);
  const profile = { data: { settings: {} } };
  const pomo = createPomodoro({ profile });
  pomo.start('work');
  try {
    const before = pomo.state();
    const oldTop = ids(tasks.nextThree(own));
    const referenceMap = result(model.attachTaskReference(own, {}, 'later', safe, now), 'referencesByTask');
    const reloaded = JSON.parse(JSON.stringify(referenceMap));
    const view = model.listTaskReferences(own, reloaded);
    assert.deepEqual(ids(view), ['today', 'a', 'z', 'later']);
    assert.deepEqual(ids(tasks.nextThree(own)), oldTop);
    assert.deepEqual(own, fixture);
    assert.equal(Object.hasOwn(view[0], 'notes'), false);
    assert.equal(Object.hasOwn(view[0], 'remindedPre'), false);
    assert.equal(view[3].references[0].title, 'Research notes');
    assert.equal(pomo.state().phase, before.phase);
    assert.equal(pomo.state().endsAt, before.endsAt);
    assert.equal(tasks.reminderKind(own[2], now + 10), null);
  } finally { pomo.reset(); }
});

test('sanitizes duplicates, invalid rows and inherited/unsafe task keys from disk', () => {
  const value = JSON.parse('{"__proto__":[],"constructor":[],"valid":[],"empty":true}');
  const ref = { ...safe, id: randomUUID(), savedAt: now };
  value.valid.push(ref, { ...ref, id: randomUUID() }, { ...ref, url: 'file:///local' },
    { ...ref, id: randomUUID(), url: 'https://ok.test', savedAt: Infinity }, { ...ref, id: 'invalid' });
  const cleaned = model.sanitizeTaskReferences(value);
  assert.equal(Object.getPrototypeOf(cleaned), null);
  assert.deepEqual(Object.keys(cleaned), ['valid']);
  assert.equal(cleaned.valid.length, 1);
  assert.equal(cleaned.valid[0].url, 'https://example.test/notes/q?view=full#chapter-2');
});

test('caps each task and the whole account without evicting links', () => {
  const own = Array.from({ length: model.MAX_ACCOUNT_REFERENCES }, (_, i) => task('t' + i));
  let index = {};
  for (let i = 0; i < model.MAX_TASK_REFERENCES; i++) {
    index = result(model.attachTaskReference(own, index, 't0', source('https://example.test/' + i), now), 'referencesByTask');
  }
  assert.equal(model.attachTaskReference(own, index, 't0', safe, now).reason, 'full');
  for (let i = 1; i <= model.MAX_ACCOUNT_REFERENCES - model.MAX_TASK_REFERENCES; i++) {
    index = result(model.attachTaskReference(own, index, 't' + i, safe, now), 'referencesByTask');
  }
  assert.equal(model.attachTaskReference(own, index, 't255', safe, now).reason, 'account-full');
  assert.equal(index.t0.length, model.MAX_TASK_REFERENCES);
});

const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { JSDOM } = require('jsdom');
const page = file => readFileSync(join(__dirname, '../../code', file), 'utf8');
const settle = () => new Promise(resolve => setImmediate(resolve));

async function copyFixture(t, { legacy = false, copied = false, setup, priorOpen, pendingOpen = false } = {}) {
  const dom = new JSDOM(page('src/renderer/pages/task-references.html'), { runScripts: 'outside-only' });
  const { window } = dom;
  const { document } = window;
  t.after(() => window.close());
  const get = id => document.getElementById(id);
  const references = ['first', 'second'].map(id => ({ id, title: id, url: 'https://fiction.test/' + id + '?q=1#part' }));
  const writes = [], commands = [], opens = [];
  window.dexerion = { invoke: async command => {
    if (command === 'dex:task-reference-open') return new Promise(resolve => opens.push(resolve));
    if (command === 'dex:task-reference-remove') return { ok: true, tasks: [task('a', { references: [] })] };
    assert.equal(command, 'dex:task-references-list');
    return { initialTaskId: 'a', tasks: [task('a', { references }), task('b')] };
  } };
  if (!legacy) Object.defineProperty(window.navigator, 'clipboard', { value: {
    writeText: text => new Promise((resolve, reject) => writes.push({ text, resolve, reject })),
  } });
  document.execCommand = command => {
    commands.push([command, document.querySelector('.ref-copy-temp').value]);
    return copied;
  };
  const manual = get('ref-copy-manual');
  manual.scrollIntoView = () => {};
  window.eval(page('assets/task-references-page.js'));
  await settle();
  const [first, second] = document.querySelectorAll('[data-action="copy"]');
  const open = document.querySelector('[data-action="open"]');
  if (priorOpen) {
    open.click();
    opens.shift()(priorOpen);
    await settle();
    assert.equal(get('feedback').textContent, priorOpen.ok ? '' : openError);
  }
  if (pendingOpen) open.click();
  first.focus();
  setup?.(window);
  first.click();
  assert.deepEqual(writes.map(write => write.text), legacy ? [] : [references[0].url]);
  return { window, document, first, second, opens, writes, commands, manual, references,
    selector: get('task'), feedback: get('feedback'), input: get('ref-copy-text') };
}

for (const [name, move] of [
  ['selector focus', f => f.selector.focus()],
  ['focus moved and returned', f => { f.selector.focus(); f.first.focus(); }],
  ['window blur', f => f.window.dispatchEvent(new f.window.Event('blur'))],
  ['window blur and return', f => {
    for (const type of ['blur', 'focus']) f.window.dispatchEvent(new f.window.Event(type));
  }],
  ['keyboard navigation', f => {
    const event = new f.window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    assert.ok(f.first.dispatchEvent(event));
  }],
  ...['mousedown', 'pointerdown'].map(type => [type, f => {
    assert.ok(f.selector.dispatchEvent(new f.window.MouseEvent(type, { bubbles: true, cancelable: true })));
  }]),
  ['disabled source', f => { f.first.disabled = true; }],
  ['replaced source', f => f.first.replaceWith(f.first.cloneNode(true))],
  ['new text selection', f => {
    f.window.getSelection().selectAllChildren(f.document.querySelector('#references .ref-name'));
    assert.equal(String(f.window.getSelection()), 'first');
  }],
  ['task change', f => { f.selector.value = 'b'; f.selector.dispatchEvent(new f.window.Event('change')); }],
  ['reference removal', f => f.document.querySelector('[data-action="remove"]').click()],
]) {
  test('late copy failure after ' + name, async t => {
    const f = await copyFixture(t);
    move(f);
    await settle();
    const active = f.document.activeElement;
    const selection = String(f.window.getSelection());
    const feedback = f.feedback.textContent;
    f.writes[0].reject();
    await settle();
    assert.equal(f.document.activeElement, active);
    assert.equal(String(f.window.getSelection()), selection);
    assert.equal(f.writes.length, 1);
    assert.deepEqual([f.commands.length, f.manual.hidden, f.feedback.textContent], [0, true, feedback]);
    assert.equal(f.document.querySelector('.ref-copy-temp'), null);
  });
}

test('successful requested write still reports completion after focus moves', async t => {
  const f = await copyFixture(t);
  f.selector.focus();
  f.writes[0].resolve();
  await settle();
  assert.equal(f.feedback.textContent, 'Link copied.');
  assert.equal(f.document.activeElement, f.selector);
  assert.deepEqual(f.commands, []);
});

for (const older of ['resolve', 'reject']) {
  test('newer manual copy survives older ' + older, async t => {
    const f = await copyFixture(t);
    f.second.focus();
    f.second.click();
    assert.deepEqual(f.writes.map(write => write.text), f.references.map(ref => ref.url));
    f.writes[1].reject();
    await settle();
    f.writes[0][older]();
    await settle();
    assert.deepEqual(f.commands, [['copy', f.references[1].url]]);
    assert.equal(f.manual.hidden, false);
    assert.match(f.feedback.textContent, /Automatic copy unavailable/);
    assert.equal(f.input.value, f.references[1].url);
    assert.deepEqual([f.input.selectionStart, f.input.selectionEnd], [0, f.input.value.length]);
    f.input.focus();
    const escape = new f.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    f.input.dispatchEvent(escape);
    assert.ok(escape.defaultPrevented);
    assert.ok(f.manual.hidden);
    assert.equal(f.document.activeElement, f.second);
  });
}

for (const legacy of [true, false]) {
  test('legacy copy succeeds once ' + (legacy ? 'without API' : 'after owned rejection'), async t => {
    const f = await copyFixture(t, { legacy, copied: true });
    if (!legacy) {
      assert.deepEqual(f.commands, []);
      f.writes[0].reject();
      await settle();
    }
    assert.deepEqual(f.commands, [['copy', f.references[0].url]]);
    assert.equal(f.feedback.textContent, 'Link copied.');
    assert.ok(f.manual.hidden);
    assert.equal(f.document.querySelector('.ref-copy-temp'), null);
  });
}

test('a second copy on the same button supersedes the first without a focus change', async t => {
  const f = await copyFixture(t);
  f.first.click();
  assert.equal(f.writes.length, 2);
  f.writes[0].reject();
  await settle();
  assert.deepEqual(f.commands, []);
  assert.ok(f.manual.hidden);
  f.writes[1].resolve();
  await settle();
  assert.equal(f.feedback.textContent, 'Link copied.');
});

const unavailable = () => { throw new Error('selection unavailable'); };
for (const [name, probe] of [
  ['missing', undefined], ['throwing', unavailable],
  ['throwing property', () => ({ get anchorNode() { return unavailable(); } })],
]) {
  test(name + ' selection cannot prevent a successful explicit write', async t => {
    const f = await copyFixture(t, { setup: w => { w.getSelection = probe; } });
    f.writes[0].resolve();
    await settle();
    assert.equal(f.feedback.textContent, 'Link copied.');
    assert.deepEqual(f.commands, []);
  });
}

for (const phase of ['click', 'settlement']) {
  test('selection probe failure at ' + phase + ' retires only fallback', async t => {
    const f = await copyFixture(t, { setup: w => {
      if (phase === 'click') w.getSelection = unavailable;
    } });
    if (phase === 'settlement') f.window.getSelection = unavailable;
    f.writes[0].reject();
    await settle();
    assert.deepEqual(f.commands, []);
    assert.ok(f.manual.hidden);
    assert.equal(f.document.activeElement, f.first);
    assert.equal(f.feedback.textContent, '');
  });
}

test('stable null selection allows owned fallback', async t => {
  const f = await copyFixture(t, { setup: w => { w.getSelection = () => null; } });
  f.writes[0].reject();
  await settle();
  assert.deepEqual(f.commands, [['copy', f.references[0].url]]);
  assert.equal(f.manual.hidden, false);
});

test('missing clipboard API never needs a selection probe', async t => {
  let probes = 0;
  const f = await copyFixture(t, { legacy: true, setup: w => {
    w.getSelection = () => { probes++; return unavailable(); };
  } });
  assert.equal(probes, 0);
  assert.deepEqual(f.commands, [['copy', f.references[0].url]]);
  assert.equal(f.input.value, f.references[0].url);
});

test('modifier keys alone preserve the owned fallback', async t => {
  const f = await copyFixture(t);
  for (const key of ['Shift', 'Control', 'Alt', 'Meta', 'AltGraph']) {
    for (const type of ['keydown', 'keyup']) {
      assert.ok(f.first.dispatchEvent(new f.window.KeyboardEvent(type, { key, bubbles: true, cancelable: true })));
    }
  }
  f.writes[0].reject();
  await settle();
  assert.deepEqual(f.commands, [['copy', f.references[0].url]]);
  assert.equal(f.input.value, f.references[0].url);
});

test('retry clears old success even when the retry later loses focus', async t => {
  const f = await copyFixture(t);
  f.writes[0].resolve();
  await settle();
  assert.equal(f.feedback.textContent, 'Link copied.');
  f.second.focus();
  f.second.click();
  const pending = f.feedback.textContent;
  f.selector.focus();
  f.writes[1].reject();
  await settle();
  assert.deepEqual([pending, f.feedback.textContent], ['', '']);
  assert.deepEqual(f.commands, []);
  f.second.focus();
  f.second.click();
  f.writes[2].reject();
  await settle();
  assert.deepEqual(f.commands, [['copy', f.references[1].url]]);
  assert.equal(f.manual.hidden, false);
});

for (const outcome of ['resolve', 'reject']) {
  test('newer feedback survives ' + outcome + ' until a successful retry', async t => {
    const f = await copyFixture(t);
    f.feedback.textContent = 'Page attached.';
    f.writes[0][outcome]();
    await settle();
    assert.equal(f.feedback.textContent, 'Page attached.');
    assert.deepEqual(f.commands, []);
    assert.ok(f.manual.hidden);
    f.second.click();
    assert.equal(f.feedback.textContent, 'Page attached.');
    f.writes[1].resolve();
    await settle();
    assert.equal(f.feedback.textContent, 'Link copied.');
  });
}

test('manual result is retired on retry without clearing a later unrelated message', async t => {
  const f = await copyFixture(t);
  f.writes[0].reject();
  await settle();
  f.first.click();
  assert.ok(f.manual.hidden);
  assert.equal(f.feedback.textContent, '');
  f.writes[1].reject();
  await settle();
  f.feedback.textContent = 'Page attached.';
  f.input.dispatchEvent(new f.window.KeyboardEvent('keydown', { key: 'Escape' }));
  assert.equal(f.feedback.textContent, 'Page attached.');
});

const openError = 'The saved page couldn’t open. Try again.';
const failedOpen = { ok: false, reason: 'unavailable' };
const manualMessage = 'Automatic copy unavailable. Copy the selected address.';

for (const priorOpen of [{ ok: true }, failedOpen]) {
  for (const [mode, legacy, copied, outcome] of [
    ['async success', false, false, 'resolve'],
    ['async legacy success', false, true, 'reject'],
    ['async manual', false, false, 'reject'],
    ['immediate legacy success', true, true],
    ['immediate manual', true, false],
  ]) {
    test(mode + ' after prior Open ' + (priorOpen.ok ? 'success' : 'failure'), async t => {
      const f = await copyFixture(t, { priorOpen, legacy, copied });
      if (!legacy) {
        assert.equal(f.feedback.textContent, priorOpen.ok ? '' : openError);
        f.writes[0][outcome]();
        await settle();
      }
      const automatic = outcome === 'resolve' || copied;
      assert.deepEqual(f.commands, outcome === 'resolve' ? [] : [['copy', f.references[0].url]]);
      assert.equal(f.feedback.textContent, automatic ? 'Link copied.' : manualMessage);
      assert.equal(f.manual.hidden, automatic);
      if (!automatic) {
        assert.equal(f.input.value, f.references[0].url);
        f.input.focus();
        f.input.dispatchEvent(new f.window.KeyboardEvent('keydown', { key: 'Escape' }));
        assert.equal(f.feedback.textContent, '');
        assert.ok(f.manual.hidden);
      }
      assert.equal(f.document.activeElement, f.first);
    });
  }
}

for (const outcome of ['resolve', 'reject']) {
  for (const scenario of ['new', 'same text', 'cleared then restored']) {
    test('later Open error (' + scenario + ') takes priority over ' + outcome, async t => {
      const f = await copyFixture(t, { priorOpen: scenario === 'new' ? null : failedOpen, pendingOpen: true });
      const previous = f.feedback.firstChild;
      if (scenario === 'cleared then restored') f.feedback.textContent = '';
      f.opens.shift()(failedOpen);
      await settle();
      const latest = f.feedback.firstChild;
      assert.notEqual(latest, previous);
      assert.equal(f.feedback.textContent, openError);
      f.writes[0][outcome]();
      await settle();
      assert.equal(f.feedback.firstChild, latest);
      assert.equal(f.feedback.textContent, openError);
      assert.equal(f.document.activeElement, f.first);
      assert.deepEqual(f.commands, []);
      assert.ok(f.manual.hidden);
    });
  }
}

test('a quiet Open completion does not block a newer Copy result', async t => {
  const f = await copyFixture(t, { priorOpen: failedOpen, pendingOpen: true });
  f.opens.shift()({ ok: true });
  await settle();
  assert.equal(f.feedback.textContent, openError);
  f.writes[0].resolve();
  await settle();
  assert.equal(f.feedback.textContent, 'Link copied.');
  assert.equal(f.document.activeElement, f.first);
});

for (const reason of ['focus returned', 'selection unavailable']) {
  test('prior Open feedback remains when Copy has no outcome after ' + reason, async t => {
    const f = await copyFixture(t, { priorOpen: failedOpen });
    const previous = f.feedback.firstChild;
    if (reason === 'focus returned') {
      f.selector.focus();
      f.first.focus();
    } else f.window.getSelection = unavailable;
    f.writes[0].reject();
    await settle();
    assert.equal(f.feedback.firstChild, previous);
    assert.equal(f.feedback.textContent, openError);
    assert.equal(f.document.activeElement, f.first);
    assert.deepEqual(f.commands, []);
    assert.ok(f.manual.hidden);
  });
}

test('Escape after a later Open failure retires only the manual field', async t => {
  const f = await copyFixture(t, { pendingOpen: true });
  f.writes[0].reject();
  await settle();
  assert.equal(f.feedback.textContent, manualMessage);
  f.input.focus();
  f.opens.shift()(failedOpen);
  await settle();
  assert.equal(f.feedback.textContent, openError);
  f.input.dispatchEvent(new f.window.KeyboardEvent('keydown', { key: 'Escape' }));
  assert.equal(f.feedback.textContent, openError);
  assert.equal(f.document.activeElement, f.first);
  assert.ok(f.manual.hidden);
});
