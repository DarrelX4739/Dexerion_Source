'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const { createRequire } = require('node:module');
const { JSDOM } = require('jsdom');
const main = require.resolve('../../code/src/main/browser.js');
const source = readFileSync(main, 'utf8');
const card = readFileSync(require.resolve('../../code/assets/ai-artifacts.js'), 'utf8');
const artifactEdit = require('../../code/src/main/ai-artifact-edit');

function part(start, end) {
  const a = source.indexOf(start), b = source.indexOf(end, a + 1);
  assert(a >= 0 && b > a, start);
  return source.slice(a, b);
}

// Run the real sender checks, storage selection and IPC handlers with a disposable account.
function fixture(saveChats = true, succeeds = true) {
  const frame = { url: 'dexerion://report/?chat=c&i=0' };
  const sender = { mainFrame: frame };
  const st = { accountId: 'a', win: {}, tabs: new Map([[1, { view: { webContents: sender } }]]) };
  const artifact = { kind: 'report', title: 'First', blocks: [{ type: 'paragraph', text: 'Original' }] };
  const account = { chats: [{ id: 'c', messages: [{ artifact }] }], aiUi: { saveChats } };
  const handlers = new Map(), writes = [];
  const bindings = {
    require: createRequire(main), artifactEdit, aiArtifacts: require('../../code/src/main/ai-artifacts'),
    ipcMain: { handle: (name, fn) => handlers.set(name, fn) }, windows: new Map([[1, st]]),
    accData: () => account, aiUiPrefs: a => a.aiUi, broadcastChats() {},
    saveAcc: () => writes.push('scheduled'),
    profile: { saveAccountChats() { writes.push('commit'); return succeeds; } },
  };
  const routes = ['chat-open', 'artifact-patch', 'report-edit', 'artifact-restore'];
  new Function(...Object.keys(bindings),
    part('  function chromeSender(', '  // Unlike generic') +
    part('  function Aof(', '  // The difficulty') + part('  function chatFor(', '  function newChat(') +
    routes.map(key => part("  ipcMain.handle('dex:ai-" + key + "'", '\n  });') + '\n  });').join('\n')
  )(...Object.values(bindings));
  const call = (key, data, senderFrame = frame) =>
    structuredClone(handlers.get('dex:ai-' + key)({ sender, senderFrame }, structuredClone(data)));
  const target = { chatId: 'c', index: 0 };
  const read = () => call('chat-open', 'c').messages[0].artifact;
  const patch = annotations => call('artifact-patch', { ...target, patch: { annotations } });
  const edit = () => call('report-edit', { ...target, changes: [
    { group: 'report', index: 0, field: 'title', before: 'First', value: 'Second' },
    { group: 'blocks', index: 0, field: 'text', before: 'Original', value: 'Edited' },
  ] });
  return { call, read, patch, edit, target, writes, account, frame };
}

const old = { id: 'a', note: 'old', quote: 'Original', prefix: 'pre', suffix: 'post',
  blockId: 'b0', at: 123, who: 'Reader', occurrence: 2, offset: 3 };
const fresh = { ...old, id: 'b', note: 'new' };
const changed = { ...old, note: 'changed', offset: 7, at: 456 };

for (const [name, before, after] of [
  ['deleted', [old], []], ['edited and reordered', [old, fresh], [fresh, changed]],
  ['added', [], [fresh]], ['absent', undefined, undefined], ['empty', [], []],
]) test('card text Undo preserves notes ' + name, async t => {
  const f = fixture();
  if (before) f.patch(before);
  assert(f.edit().ok);
  const dom = new JSDOM('<article></article>', { runScripts: 'outside-only', pretendToBeVisual: true });
  t.after(() => dom.window.close());
  const w = dom.window;
  w.eval(card);
  const host = w.document.querySelector('article');
  let saved, request;
  w.DexArtifacts.render(host, f.read(), { ...f.target, sidebarMenus: true, onArtifactSaved: a => { saved = a; } });
  if (after) f.patch(after); // The card can be older than the report viewer.
  const current = f.read();
  assert.deepEqual(current.annotations?.map(a => a.note), after?.map(a => a.note));
  w.dexerion = { invoke(route, payload) {
    request = [route, structuredClone(payload)];
    return f.call(route.slice('dex:ai-'.length), payload);
  } };
  host.querySelector('[aria-label="More actions"]').click();
  const undo = [...host.querySelectorAll('[role="menuitem"]')].find(b => b.textContent === 'Undo edit');
  assert.equal(undo.hidden, false);
  undo.click();
  await new Promise(resolve => setImmediate(resolve));
  const result = f.read();
  assert.equal(result.title, 'First');
  assert.equal(result.blocks[0].text, 'Original');
  assert.deepEqual(result.annotations, current.annotations);
  assert.equal(Object.hasOwn(result, 'annotations'), Object.hasOwn(current, 'annotations'));
  assert.deepEqual(saved, result);
  assert.deepEqual(request, ['dex:ai-artifact-restore', { ...f.target, intent: 'undoReportText' }]);
  assert.equal(result.version, 3);
  assert.deepEqual(result.history[0].artifact, current);
  assert(f.call('artifact-restore', request[1]).ok);
  assert.equal(f.read().title, 'Second');
  assert.deepEqual(f.read().annotations, current.annotations);
});

test('full restore, timestamp, site and missing notes retain distinct semantics', () => {
  const f = fixture();
  f.patch([old]); f.edit(); f.patch([changed, fresh]);
  const current = f.read(), at = current.history[0].at;
  const restore = data => f.call('artifact-restore', { ...f.target, ...data });
  assert.equal(restore({ at: -1 }).ok, false);
  assert.deepEqual(f.read(), current);
  assert.deepEqual(restore({ at, intent: 'undoReportText' }).artifact.annotations.map(a => a.note), ['old', 'new']);
  assert.equal(artifactEdit.restoreVersion(current).artifact.annotations[0].note, 'old');
  delete current.annotations;
  assert(!Object.hasOwn(artifactEdit.restoreVersion(current, undefined, 'undoReportText').artifact, 'annotations'));
  const site = { kind: 'site', html: 'new', history: [{ at, artifact: { kind: 'site', html: 'old' } }] };
  for (const stamp of [undefined, at]) {
    const result = artifactEdit.restoreVersion(site, stamp, 'undoReportText').artifact;
    assert.equal(result.html, 'old');
    assert.deepEqual(result.history[0].artifact, site);
  }
});

test('session, failed Save, sender validation and unavailable Undo', () => {
  const f = fixture(false);
  const undo = { ...f.target, intent: 'undoReportText' };
  assert.equal(f.call('artifact-restore', undo).ok, false);
  f.patch([old]); assert(f.edit().ok); f.patch([]);
  assert.deepEqual(f.call('artifact-restore', undo).artifact.annotations, []);
  assert.deepEqual(f.writes, []);
  assert.equal(f.account.chats[0].messages[0].artifact.annotations, undefined);
  assert.throws(() => f.call('artifact-restore', { ...undo, index: -1 }), /Artifact not found/);
  assert.throws(() => f.call('artifact-restore', undo, { ...f.frame }), /denied/);
  f.frame.url = 'https://example.invalid/';
  assert.throws(() => f.call('artifact-restore', undo), /denied/);
  const failed = fixture(true, false);
  const before = failed.read();
  assert.equal(failed.edit().ok, false);
  assert.deepEqual(failed.read(), before);
  assert.deepEqual(failed.writes, ['commit']);
});

test('Undo between queued viewer note writes keeps both input order and restored text', async () => {
  const f = fixture();
  f.patch([old]); assert(f.edit().ok);
  const viewer = readFileSync(require.resolve('../../code/src/renderer/pages/report.html'), 'utf8');
  const queue = viewer.slice(viewer.indexOf('  let annoSaveChain'), viewer.indexOf('  // Consume the failed turn'));
  const art = f.read(), sent = [];
  let release;
  const window = { dexerion: { invoke(route, data) {
    assert.equal(route, 'dex:ai-artifact-patch');
    sent.push(data.patch.annotations.map(a => a.note));
    const result = f.call('artifact-patch', data);
    if (sent.length === 1) return new Promise(resolve => { release = () => resolve(result); });
    return result;
  } } };
  const bindings = {
    window, document: { getElementById: () => ({}) }, copyTarget: { ...f.target, art },
    liveReport: () => true, getAnnotations: a => a.annotations, annoHint: {}, suspended: null,
    ANNO_NOTE_MAX: 2000, showHint: assert.fail,
  };
  const persist = new Function(...Object.keys(bindings), queue + '\nreturn persistAnnotations;')(...Object.values(bindings));
  art.annotations = [changed];
  const first = persist();
  art.annotations = [fresh];
  const second = persist();
  await Promise.resolve();
  assert.deepEqual(sent, [['changed']]);
  const result = f.call('artifact-restore', { ...f.target, intent: 'undoReportText' });
  assert.deepEqual(result.artifact.annotations.map(a => a.note), ['changed']);
  release();
  await Promise.all([first, second]);
  assert.deepEqual(sent, [['changed'], ['new']]);
  assert.deepEqual(f.read().annotations.map(a => a.note), ['new']);
  assert.equal(f.read().blocks[0].text, 'Original');
  assert.deepEqual(f.writes, ['scheduled', 'commit', 'scheduled', 'scheduled', 'scheduled']);
});
