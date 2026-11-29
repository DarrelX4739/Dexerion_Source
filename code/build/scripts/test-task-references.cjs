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
