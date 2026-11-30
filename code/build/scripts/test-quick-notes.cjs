'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createRequire } = require('node:module');
const { JSDOM } = require('jsdom');
const { createQuickNotes, NOTE_LIMIT, NOTES_FILE } = require('../../code/src/main/quick-notes');
const notesModule = require('../../code/src/main/quick-notes-ipc');
const sidebar = require('../../code/src/renderer/sidebar-tools');
const sidebarTools = require('../../code/src/main/dexi-sidebar-tools');
const { toolDefinitions } = require('../../code/src/main/ai-skills');
const { createSkillLoop } = require('../../code/src/main/ai-skill-loop');
const markdown = require('../../code/assets/ai-markdown');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dex-quick-notes-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = require.resolve('../../code/src/main/profile');
  const local = createRequire(file);
  const module = { exports: {} };
  new Function('require', 'module', '__dirname', fs.readFileSync(file, 'utf8'))(
    id => id === 'electron' ? { app: { getPath: () => root } } : local(id), module, path.dirname(file));
  const createProfile = () => new module.exports.ProfileStore();
  const profile = createProfile();
  const notePath = account => path.join(profile.accountDir(account), NOTES_FILE);
  const store = createQuickNotes({
    load: account => profile.loadAccountQuickNote(account),
    save: (account, note) => profile.saveAccountQuickNote(account, note),
  });
  return { profile, createProfile, store, notePath };
}

test('Notes use a dedicated per-account atomic store and reject stale saves, overflow and corrupt files', t => {
  const { profile, createProfile, store, notePath } = fixture(t);
  assert.deepEqual(store.read('ada'), { text: '', revision: 0 });
  assert.equal(store.replace('ada', 'existing\r\nline', 0).ok, true);
  assert.deepEqual(store.append('ada', 'appended').note, { text: 'existing\nline\nappended', revision: 2 });
  const stale = store.replace('ada', 'stale draft', 1);
  assert.deepEqual(stale, { ok: false, code: 'conflict', note: { text: 'existing\nline\nappended', revision: 2 } });
  assert.deepEqual(createProfile().loadAccountQuickNote('ada'), stale.note);
  assert.deepEqual(store.read('other'), { text: '', revision: 0 });
  assert.equal(fs.existsSync(notePath('other')), false);

  const original = fs.readFileSync(notePath('ada'), 'utf8');
  const rename = fs.renameSync;
  const failWrite = t.mock.method(fs, 'renameSync', (src, dst) => {
    if (dst === notePath('ada')) throw new Error('simulated atomic rename failure');
    return rename(src, dst);
  });
  try {
    assert.equal(store.append('ada', 'cannot commit').code, 'unavailable');
    assert.equal(fs.readFileSync(notePath('ada'), 'utf8'), original);
    assert.equal(fs.existsSync(notePath('ada') + '.tmp'), false);
  } finally { failWrite.mock.restore(); }

  assert.equal(store.replace('ada', 'a'.repeat(NOTE_LIMIT), 2).ok, true);
  assert.equal(store.append('ada', 'x').code, 'full');
  assert.equal(profile.loadAccountQuickNote('ada').revision, 3);
  fs.writeFileSync(notePath('ada'), '{corrupt');
  assert.throws(() => store.append('ada', 'not written'));
  assert.equal(fs.readFileSync(notePath('ada'), 'utf8'), '{corrupt');
});

function bridgeFixture(t) {
  const files = fixture(t);
  const handlers = new Map(), windows = new Map();
  const known = new Set(['default', 'ada']);
  const make = (id, flags = {}) => {
    const shell = { legacy: null, reads: [], events: [] };
    const frame = { async executeJavaScript(code) { shell.reads.push(code); return shell.legacy; } };
    const sender = { mainFrame: frame, isDestroyed: () => false, send(...args) { shell.events.push(args); shell.notify?.(...args); } };
    const state = { accountId: id, win: { webContents: sender }, ...flags };
    const event = { sender, senderFrame: frame };
    windows.set(sender, state);
    return Object.assign(shell, { frame, event, state });
  };
  const tools = notesModule.registerQuickNotes({
    ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) },
    profile: files.profile, windows,
    needChrome: event => ({ st: windows.get(event.sender) }),
    isShell: event => event.senderFrame === event.sender.mainFrame && !event.senderFrame.internal,
    getAccountMeta: id => known.has(id),
  });
  const manual = (shell, action, event = shell.event) => handlers.get('dex:quick-notes')(event, action);
  const run = (shell, action, approved = () => true) => tools.run(shell.event, shell.state, action, approved);
  return { ...files, make, manual, run };
}

test('legacy import is one-time and default-only; notifications carry no note contents to other accounts', async t => {
  const f = bridgeFixture(t);
  const primary = f.make('default'), sameAccount = f.make('default'), other = f.make('ada');
  const privateWindow = f.make('default', { private: true }), preview = f.make('default', { preview: true });
  primary.legacy = 'Legacy Chromium note';
  sameAccount.legacy = primary.legacy;
  other.legacy = 'not allowed to import';
  assert.deepEqual((await f.manual(other, { action: 'read' })).note, { text: '', revision: 0 });
  assert.deepEqual(other.reads, []);
  assert.deepEqual((await f.manual(primary, { action: 'read' })).note, { text: 'Legacy Chromium note', revision: 1 });
  assert.deepEqual(primary.reads, ['window.localStorage.getItem("dexerion.sidebarTools.notes.v1")']);
  assert.deepEqual(sameAccount.events, [['dex:quick-note-changed', 1]]);
  assert.deepEqual(other.events, []);
  assert.deepEqual(privateWindow.events, []);
  assert.deepEqual(preview.events, []);

  assert.equal((await f.run(primary, { action: 'append', text: 'Added after migration' })).ok, true);
  const persisted = f.createProfile().loadAccountQuickNote('default');
  assert.deepEqual(persisted, { text: 'Legacy Chromium note\nAdded after migration', revision: 2 });
  assert.equal((await f.manual(primary, { action: 'save', revision: 2, text: '' })).ok, true);
  assert.deepEqual((await f.manual(sameAccount, { action: 'read' })).note, { text: '', revision: 3 });
  assert.deepEqual(sameAccount.reads, [], 'do not reimport into a deliberately empty note');
  assert.equal(f.profile.loadAccountQuickNote('ada'), null);
});

test('unapproved, wrongly framed, private and cancelled operations cannot read, migrate or mutate Notes', async t => {
  const f = bridgeFixture(t);
  const primary = f.make('default'), privateWindow = f.make('default', { private: true }),
    preview = f.make('default', { preview: true }), unknown = f.make('missing');
  for (const shell of [privateWindow, preview, unknown]) {
    assert.equal((await f.run(shell, { action: 'append', text: 'private' })).ok, false);
    await assert.rejects(f.manual(shell, { action: 'read' }), /denied/);
    assert.deepEqual(shell.reads, []);
  }
  await assert.rejects(f.manual(primary, { action: 'read' }, { ...primary.event, senderFrame: {} }), /denied/);
  assert.equal((await f.run(primary, { action: 'append', text: 'not approved' }, () => false)).ok, false);
  assert.equal((await f.run(primary, { action: 'replace', text: 'unregistered' })).ok, false);
  assert.equal((await f.manual(primary, { action: 'read', accountId: 'ada' })).code, 'invalid');
  assert.deepEqual(primary.reads, []);

  let live = true;
  primary.frame.executeJavaScript = async () => { live = false; return 'legacy after a stop'; };
  assert.match((await f.run(primary, { action: 'append', text: 'cancel before write' }, () => live)).error, /not run/i);
  assert.equal(f.profile.loadAccountQuickNote('default'), null);
});

test('read and append are normal one-time tool proposals whose content and replies stay local', async t => {
  const f = bridgeFixture(t);
  const primary = f.make('ada');
  const toolDefinition = toolDefinitions().find(({ function: fn }) => fn.name === 'manage_quick_notes');
  assert.deepEqual(toolDefinition.function.parameters.properties.action.enum, ['read', 'append']);
  assert.equal(sidebarTools.isLocalTool('manage_quick_notes'), true);
  assert.equal(notesModule.describe({ action: 'read', text: 'extra' }), null);
  assert.equal(notesModule.describe({ action: 'append', text: '   ' }), null);
  assert.equal(notesModule.describe({ action: 'append', text: 'abc\u202e' }), null);
  assert.match(notesModule.describe({ action: 'append', text: 'line\r\nnext' }).detail, /"line\\nnext"/);
  const literal = 'Stored private note: [link](https://example.test) and ```dex-artifact\n<sample>';
  assert.equal((await f.manual(primary, { action: 'save', text: literal, revision: 0 })).ok, true);

  for (const [command, allow] of [
    [{ action: 'append', text: 'Not added' }, false],
    [{ action: 'append', text: 'Approved private append' }, true],
    [{ action: 'read' }, true],
  ]) {
    let turns = 0, writes = 0;
    const events = [];
    const loop = createSkillLoop({
      turn: async () => {
        turns++;
        return { toolCalls: [{ id: 'fixture', name: 'manage_quick_notes', input: command }] };
      },
      staysLocal: sidebarTools.isLocalTool,
      ask: async entry => {
        assert.equal(entry.via, 'tool');
        assert.equal(entry.tier, 2);
        return { allow };
      },
      dispatch: entry => {
        writes++;
        return f.run(primary, entry.args, () => allow);
      },
      record: event => events.push(event),
      emit: event => events.push(event),
    });
    const reply = await loop.run([{ role: 'user', text: 'Use Quick Notes.' }]);
    assert.equal(reply.last.model, 'dexi-local');
    assert.equal(turns, 1);
    assert.equal(writes, Number(allow));
    assert.doesNotMatch(JSON.stringify(events), /Stored private note|Approved private append|Not added/);
    if (command.action === 'read') {
      assert.match(reply.text, /Stored private note/);
      const dom = new JSDOM('<section></section>');
      const section = dom.window.document.querySelector('section');
      try {
        markdown.render(section, reply.text);
        assert.equal(section.querySelectorAll('a').length, 0);
        assert.equal(section.querySelector('code').textContent.replace(/\u200b/g, ''), literal + '\nApproved private append');
      } finally { dom.window.close(); }
    }
  }
  assert.equal(f.profile.loadAccountQuickNote('ada').revision, 2);
});

function widgetShell(browser, f) {
  const dom = new JSDOM(`<div id="tabstrip">
    <section id="sidebar-tool-inline"></section>
    <section id="sidebar-tool-dock"><div id="sidebar-tool-icons"></div>
      <aside id="sidebar-tool-popup" hidden><p id="sidebar-tool-popup-title"></p>
        <button id="sidebar-tool-close"></button><div id="sidebar-tool-popup-body"></div>
      </aside>
    </section><div id="sidebar-tool-stash" hidden></div>
  </div>`, { url: 'https://quick-notes-fixture.test', pretendToBeVisual: true });
  const listeners = new Map();
  const win = dom.window, doc = win.document;
  win.dexerion = { invoke: (_, action) => f.manual(browser, action), on: (channel, run) => listeners.set(channel, run) };
  browser.notify = (channel, ...args) => listeners.get(channel)?.(...args);
  win.localStorage.setItem('dexerion.sidebarTools.v1', '{"notes":"popup"}');
  sidebar.mount(doc, win, { isExpanded: () => false, setToolPopup() {} });
  return {
    close: () => dom.window.close(),
    show: () => doc.querySelector('[data-tool-id=notes]').click(),
    area: () => doc.querySelector('[aria-label="Local notes"]'),
    status: () => doc.querySelector('[aria-label="Notes status"]').textContent,
    button: label => [...doc.querySelectorAll('button')].find(button => button.textContent === label),
    flush: () => new Promise(resolve => setImmediate(resolve)),
  };
}

test('the mounted note widget refreshes clean views and preserves a stale draft after an approved append', async t => {
  const f = bridgeFixture(t);
  const primary = f.make('ada'), sibling = f.make('ada');
  const first = widgetShell(primary, f), other = widgetShell(sibling, f);
  t.after(() => { first.close(); other.close(); });
  await f.manual(primary, { action: 'save', text: 'Saved base', revision: 0 });
  first.show(); other.show();
  await first.flush();
  assert.equal(first.area().value, 'Saved base');
  assert.equal(other.area().value, 'Saved base');
  first.area().value = 'Unsaved draft to keep';
  assert.equal((await f.run(sibling, { action: 'append', text: 'AI addition' })).ok, true);
  await first.flush();
  assert.equal(other.area().value, 'Saved base\nAI addition');
  assert.equal(first.area().value, 'Unsaved draft to keep');
  assert.match(first.status(), /draft is still here/);
  assert.equal(first.button('Save note').disabled, true);
  assert.equal(first.button('Discard draft and load saved note').hidden, false);
  first.button('Discard draft and load saved note').click();
  assert.equal(first.area().value, 'Saved base\nAI addition');
  first.area().value += '\nManual change';
  first.button('Save note').click();
  await first.flush();
  assert.equal(first.status(), 'Note saved.');
  assert.equal(other.area().value, 'Saved base\nAI addition\nManual change');
});
