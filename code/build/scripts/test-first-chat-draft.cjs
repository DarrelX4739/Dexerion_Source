'use strict';
// Run the shipped sidebar and shell markup. IPC is the boundary under test:
// main-process file decoding and native image delivery have separate coverage.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const dir = path.resolve(__dirname, '../../code/src/renderer');
const tick = () => new Promise(resolve => setImmediate(resolve));
const defer = () => { let resolve; const wait = new Promise(r => { resolve = r; }); return { wait, resolve }; };
async function until(check) {
  for (let i = 0; i < 150; i++) { if (check()) return; await tick(); }
  assert.ok(check(), 'expected renderer state did not arrive');
}
async function setup(t, seedReport) {
  const dom = new JSDOM(fs.readFileSync(path.join(dir, 'shell.html'), 'utf8'), {
    url: 'https://fixture.invalid/', runScripts: 'outside-only', pretendToBeVisual: true,
  });
  t.after(() => dom.window.close());
  const w = dom.window, chats = new Map(), calls = [], control = {}, events = new Map();
  if (seedReport) {
    chats.set(seedReport.id, structuredClone(seedReport));
    w.eval(fs.readFileSync(path.join(dir, '../../assets/ai-artifacts.js'), 'utf8'));
  }
  const el = id => w.document.getElementById(id);
  w.dexerion = { on: (key, fn) => events.set(key, fn), invoke: async (key, args) => {
    calls.push({ key, args: structuredClone(args) });
    if (key === 'dex:get-state') return { account: { id: 'fixture' } };
    if (key === 'dex:ai-status') return { hasKey: true, warm: true, modelsLoaded: true };
    if (key === 'dex:ai-chats-list') return [...chats.values()].map(({ id, title }) => ({ id, title }));
    if (key === 'dex:ai-chat-create') {
      const chat = { id: 'chat-' + (chats.size + 1), title: 'New chat', messages: [] };
      chats.set(chat.id, chat);
      if (control.create) await control.create(chat.id);
      return structuredClone(chat);
    }
    if (key === 'dex:ai-process-file') return { ok: true, pages: 1, text: 'Extracted ' + args.fileName };
    if (key === 'dex:ai-chat-append') {
      if (control.append) await control.append(args);
      const chat = chats.get(args.id);
      assert.ok(chat);
      if (!(args.message.text || args.message.images?.length)) throw new Error('A chat message cannot be empty.');
      chat.messages.push(structuredClone(args.message));
      return structuredClone(chat);
    }
    if (key === 'dex:ai-chat-open') return structuredClone(chats.get(args));
    if (key === 'dex:ai-send') return { ok: true, text: 'Fixture reply.' };
    return null;
  } };
  w.eval(fs.readFileSync(process.env.DEX_SIDEBAR_SOURCE || path.join(dir, 'ai-sidebar.js'), 'utf8'));
  await tick();
  async function pickPdf(name) {
    const file = new w.File(['fixture'], name, { type: 'application/pdf' });
    Object.defineProperty(el('ai-files'), 'files', { value: [file], configurable: true });
    el('ai-files').dispatchEvent(new w.Event('change'));
    await until(() => el('ai-pending').textContent.includes(name));
  }
  const enter = () => el('ai-input').dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  const forKey = key => calls.filter(c => c.key === key);
  return { chats, el, enter, pickPdf, control, forKey, events };
}
test('fresh file-only send: failed append preserves PDF; retry submits it once to its original chat', async t => {
  const h = await setup(t);
  await h.pickPdf('notes.pdf');
  h.control.append = () => { throw new Error('fixture append failure'); };
  h.enter();
  await until(() => h.forKey('dex:ai-chat-append').length === 1);
  await tick();
  assert.equal(h.el('ai-pending').hidden, false);
  assert.match(h.el('ai-pending').textContent, /notes\.pdf/);
  assert.equal(h.forKey('dex:ai-send').length, 0);
  delete h.control.append;
  h.enter();
  await until(() => h.forKey('dex:ai-send').length === 1);
  assert.equal(h.forKey('dex:ai-chat-create').length, 1);
  assert.equal(h.forKey('dex:ai-send')[0].args.chatId, 'chat-1');
  assert.match(h.chats.get('chat-1').messages[0].text, /\[PDF: notes\.pdf\]\nExtracted notes\.pdf/);
  assert.equal(h.chats.get('chat-1').messages.filter(m => m.role === 'user').length, 1);
  assert.equal(h.el('ai-pending').hidden, true);
  await tick();
});
test('Enter twice while creating does not duplicate; successful append preserves subsequent edits/picks', async t => {
  const h = await setup(t), gate = defer();
  h.control.create = () => gate.wait;
  await h.pickPdf('first.pdf');
  h.el('ai-input').value = 'original draft';
  h.enter(); h.enter();
  await until(() => h.forKey('dex:ai-chat-create').length > 0);
  h.el('ai-input').value = 'next draft';
  await h.pickPdf('later.pdf');
  gate.resolve();
  await until(() => h.forKey('dex:ai-send').length === 1);
  const first = h.chats.get('chat-1').messages[0].text;
  assert.match(first, /original draft/); assert.match(first, /first\.pdf/); assert.doesNotMatch(first, /later\.pdf/);
  assert.equal(h.forKey('dex:ai-chat-create').length, 1);
  assert.equal(h.el('ai-input').value, 'next draft');
  assert.match(h.el('ai-pending').textContent, /later\.pdf/);
  assert.doesNotMatch(h.el('ai-pending').textContent, /first\.pdf/);
  await tick();
});
test('explicit New chat supersedes a pending create, clears the composer, and never forwards its draft', async t => {
  const h = await setup(t), gate = defer();
  h.control.create = id => id === 'chat-1' ? gate.wait : undefined;
  h.el('ai-input').value = 'only for the first chat';
  await h.pickPdf('private-fixture.pdf');
  h.enter();
  await until(() => h.forKey('dex:ai-chat-create').length === 1);
  h.el('ai-new').click();
  await until(() => h.el('ai-pending').hidden);
  assert.equal(h.el('ai-input').value, '');
  gate.resolve(); await tick();
  assert.equal(h.forKey('dex:ai-chat-append').length, 0);
  assert.equal(h.forKey('dex:ai-send').length, 0);
  h.el('ai-input').value = 'new destination';
  h.enter();
  await until(() => h.forKey('dex:ai-send').length === 1);
  assert.equal(h.forKey('dex:ai-send')[0].args.chatId, 'chat-2');
  assert.equal(h.chats.get('chat-2').messages[0].text, 'new destination');
  await tick();
});
test('first typed message stays intact across create and append failures', async t => {
  const h = await setup(t), text = '  Preserve what I typed.  ';
  h.el('ai-input').value = text;
  h.control.create = () => { throw new Error('fixture create failure'); };
  h.enter(); await tick();
  assert.equal(h.el('ai-input').value, text);
  assert.equal(h.forKey('dex:ai-chat-append').length, 0);
  delete h.control.create;
  h.control.append = () => { throw new Error('fixture append failure'); };
  h.enter(); await tick();
  assert.equal(h.el('ai-input').value, text);
  assert.equal(h.forKey('dex:ai-send').length, 0);
  delete h.control.append;
  h.enter(); await tick();
  assert.equal(h.forKey('dex:ai-send').length, 1);
  assert.equal(h.el('ai-input').value, '');
  assert.equal(h.forKey('dex:ai-send')[0].args.messages[0].text, text.trim());
});
test('switching accounts while create is in flight never forwards the old draft', async t => {
  const h = await setup(t), gate = defer();
  h.control.create = () => gate.wait;
  await h.pickPdf('account-only.pdf');
  h.enter();
  await until(() => h.forKey('dex:ai-chat-create').length === 1);
  h.events.get('dex:state')({ account: { id: 'second' } });
  gate.resolve(); await tick();
  assert.equal(h.forKey('dex:ai-chat-append').length, 0);
  assert.equal(h.forKey('dex:ai-send').length, 0);
});

test('a formatted preview save updates only its matching card and reveals Undo without losing a draft', async t => {
  const original = {kind:'report', title:'Field notes', blocks:[{type:'paragraph', text:'Before'}]};
  const h = await setup(t, {id:'chat-fixture', title:'Reports', messages:[{role:'model', id:'m1', text:'', artifact:original}]});
  h.events.get('dex:ai-open')();
  const thread = h.el('ai-messages');
  await until(() => thread.querySelector('.dxa-card'));
  const card = thread.querySelector('.dxa-card');
  const undo = [...card.querySelectorAll('[role="menuitem"]')].find(el => el.textContent === 'Undo edit');
  assert.ok(undo.hidden);
  h.el('ai-input').value = 'draft preserved';
  const artifact = { ...original, title:'Revised notes', version:2, history:[{version:1, artifact:original}],
    blocks:[{type:'paragraph', text:'After'}] };
  const packet = {accountId:'fixture', chatId:'chat-fixture', index:0, messageId:'m1', artifact};
  const accept = h.events.get('dex:report-saved');
  for (const other of [{accountId:'else'}, {chatId:'else'}, {index:1}, {messageId:'else'}]) {
    accept({...packet,...other});
    assert.equal(card.querySelector('.dxa-title').textContent, 'Field notes');
    assert.ok(undo.hidden);
  }
  accept(packet);
  assert.equal(card, thread.querySelector('.dxa-card'), 'do not replace the thread or card');
  assert.equal(card.querySelector('.dxa-title').textContent, 'Revised notes');
  assert.equal(card.querySelector('[data-block-index="0"]').textContent, 'After');
  assert.equal(undo.hidden, false);
  assert.equal(h.el('ai-input').value, 'draft preserved');
});
