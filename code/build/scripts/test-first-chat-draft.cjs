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
async function setup(t) {
  const dom = new JSDOM(fs.readFileSync(path.join(dir, 'shell.html'), 'utf8'), {
    url: 'https://fixture.invalid/', runScripts: 'outside-only', pretendToBeVisual: true,
  });
  t.after(() => dom.window.close());
  const w = dom.window, chats = new Map(), calls = [], control = {}, events = new Map();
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
    if (key === 'dex:ai-inspect-tabs') return control.inspect?.(args);
    if (key === 'dex:ai-recipe-list') return [];
    if (key === 'dex:ai-send') return control.send ? control.send(args) : { ok: true, text: 'Fixture reply.' };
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

const reportFixture = { kind: 'report', title: 'Fixture report', blocks: [{ type: 'paragraph', text: 'Fixture body.' }] };
async function finishToolReply(h, { name = 'make_report', outcome = true, artifact = reportFixture,
  otherRequest = false, early = false, cancelled = false } = {}) {
  let request;
  const event = payload => h.events.get('dex:ai-skill')(payload);
  h.control.send = ({ reqId }) => {
    request = reqId;
    const payload = { reqId, skill: name, label: name === 'make_report' ? 'Make a report' : 'Make a website' };
    const run = { ...payload, type: 'skill-run' };
    event(run);
    event(run); // A repeat creation in the same request is one visible row.
    event({ ...payload, type: 'skill-result', reqId: reqId + '-stale', ok: false });
    if (early) event({ ...payload, type: 'skill-result', ok: outcome, summary: 'Early result detail.' });
    return { ok: true, cancelled, reqId: otherRequest ? reqId + '-different' : reqId, text: 'Fixture reply.',
      skills: outcome === null ? [] : [{ skill: name, ok: outcome, decision: 'auto' }], artifact };
  };
  h.el('ai-input').value = 'Build a fixture deliverable';
  h.enter();
  await until(() => h.forKey('dex:ai-send').length === 1 && !h.el('ai-send').disabled);
  return { request, event, saved: h.chats.get('chat-1').messages.find(m => m.role === 'model') };
}

test('a completed Report survives a late skill result as one saved and visible terminal row', async t => {
  const h = await setup(t);
  const { request, event, saved } = await finishToolReply(h);
  assert.deepEqual(saved.artifact, reportFixture);
  assert.doesNotMatch(saved.text, /<tool_?calls?|<function=|<parameter=/i);
  assert.equal(saved.steps.length, 1);
  assert.equal(saved.steps[0].name, 'make_report');
  assert.equal(saved.steps[0].status, 'ok');
  assert.equal(h.el('ai-messages').querySelectorAll('.ai-step.is-ok').length, 1);
  event({ reqId: request, skill: 'make_report', type: 'skill-result', ok: true, summary: 'Late result detail.' });
  assert.equal(h.forKey('dex:ai-chat-append').filter(c => c.args.message.role === 'model').length, 1);
  assert.equal(h.el('ai-messages').querySelectorAll('.ai-step.is-ok').length, 1);
});

test('Report arming without a usable artifact is not persisted as success', async t => {
  const h = await setup(t);
  const { saved } = await finishToolReply(h, { artifact: null });
  assert.equal(saved.steps.length, 1);
  assert.equal(saved.steps[0].status, 'bad');
  assert.equal(Object.hasOwn(saved, 'artifact'), false);
  assert.equal(h.el('ai-messages').querySelectorAll('.ai-step.is-bad').length, 1);
});

for (const [label, options, expected] of [
  ['early Report event preserves the settled row', { early: true }, 'ok'],
  ['mismatched request never promotes the Report row', { otherRequest: true }, 'live'],
  ['missing terminal Report outcome never promotes its row', { outcome: null }, 'live'],
  ['non-Report outcomes never promote a website without an artifact', { name: 'make_site', artifact: null }, 'live'],
]) {
  test(label, async t => {
    const h = await setup(t);
    const { saved } = await finishToolReply(h, options);
    assert.equal(saved.steps.length, 1);
    assert.equal(saved.steps[0].status, expected);
    if (options.early) assert.equal(saved.steps[0].detail, 'Early result detail.');
  });
}

test('a cancelled Report does not append a terminal message', async t => {
  const h = await setup(t);
  const { saved } = await finishToolReply(h, { cancelled: true });
  assert.equal(saved, undefined);
});

test('three queued turns drain once without overwriting the editable overflow draft', async t => {
  const h = await setup(t), gate = defer();
  h.control.send = async () => {
    if (h.forKey('dex:ai-send').length === 1) await gate.wait;
    return { ok: true, text: 'Fixture reply.' };
  };
  const input = h.el('ai-input'), button = h.el('ai-send'), status = h.el('ai-taskbar-status');
  const first = 'First fixture turn', queued = ['Queued fixture one', 'Queued fixture two', 'Queued fixture three'];
  const overflow = '  Overflow fixture draft  ';
  const users = () => h.chats.get('chat-1').messages.filter(m => m.role === 'user').map(m => m.text);
  const type = text => { input.value = text; h.enter(); };
  input.focus();
  type(first);
  await until(() => h.forKey('dex:ai-send').length === 1);
  for (const text of queued) type(text);
  assert.equal(status.hidden, false);
  assert.equal(status.getAttribute('role'), 'status');
  assert.equal(status.getAttribute('aria-live'), 'polite');
  assert.match(status.textContent, /queued · 3/);
  type(overflow);
  assert.match(h.el('ai-hint').textContent, /queue is full/);
  assert.equal(input.value, overflow);
  assert.deepEqual(users(), [first]);
  input.setSelectionRange(4, 12);
  gate.resolve();
  const idle = () => h.forKey('dex:ai-send').length === 4 && button.getAttribute('aria-label') === 'Send';
  const deadline = Date.now() + 3000;
  while (!idle() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5));
  assert.ok(idle(), 'the held and three queued replies must finish');
  assert.deepEqual(users(), [first, ...queued]);
  assert.ok(!/queued ·/.test(status.textContent));
  assert.equal(input.value, overflow);
  assert.deepEqual([input.selectionStart, input.selectionEnd], [4, 12]);
  const edited = 'Explicitly submitted overflow draft';
  input.value = edited;
  await tick();
  assert.deepEqual(users(), [first, ...queued]);
  h.enter();
  await until(() => h.forKey('dex:ai-send').length === 5);
  assert.deepEqual(users(), [first, ...queued, edited]);
});

test('queued text does not clear matching unsent text or inherit its later attachment', async t => {
  const h = await setup(t), gate = defer();
  h.control.send = async () => {
    if (h.forKey('dex:ai-send').length === 1) await gate.wait;
    return { ok: true, text:'Fixture reply.' };
  };
  const input = h.el('ai-input'), button = h.el('ai-send');
  const text = 'A matching unsent draft';
  input.value = 'First fixture request';
  h.enter();
  await until(() => h.forKey('dex:ai-send').length === 1);
  input.value = text;
  h.enter();
  assert.equal(input.value,'');
  input.value = text;
  await h.pickPdf('unsent-notes.pdf');
  gate.resolve();
  const idle = () => h.forKey('dex:ai-send').length === 2 && button.getAttribute('aria-label') === 'Send';
  const deadline = Date.now()+3000;
  while (!idle() && Date.now()<deadline) await new Promise(resolve=>setTimeout(resolve,5));
  assert.ok(idle(), 'the queued request must finish');
  assert.equal(input.value,text);
  assert.match(h.el('ai-pending').textContent,/unsent-notes\.pdf/);
  const sent = () => h.chats.get('chat-1').messages.filter(m=>m.role==='user');
  assert.equal(sent()[1].text,text);
  h.enter();
  await until(() => h.forKey('dex:ai-send').length === 3);
  assert.match(sent()[2].text,/\[PDF: unsent-notes\.pdf\]/);
  assert.equal(h.el('ai-pending').hidden,true);
});

async function waitForQueue(check) {
  const deadline = Date.now()+2500;
  while (!check() && Date.now()<deadline) await new Promise(resolve=>setTimeout(resolve,5));
  assert.ok(check(),'expected queue transition did not arrive');
}

test('each queued local panel action continues to the next action without a provider call', async t => {
  const h=await setup(t), held=defer();
  h.control.send=async()=>{await held.wait; return {ok:true,text:'Fixture reply.'};};
  const input=h.el('ai-input'), status=h.el('ai-taskbar-status');
  const history=h.el('ai-chat-sheet'), recipes=h.el('ai-recipe-sheet');
  const send=text=>{input.value=text;h.enter();};
  send('The first ordinary fixture message');
  await until(()=>h.forKey('dex:ai-send').length===1);
  send('Show my chat history');
  send('Show my recipes');
  input.value='Unsubmitted draft after the local actions';
  assert.match(status.textContent,/queued · 2/);
  held.resolve();
  await waitForQueue(()=>!history.hidden);
  await waitForQueue(()=>!recipes.hidden);
  assert.equal(history.hidden,true);
  assert.equal(status.hidden,true);
  assert.equal(h.forKey('dex:ai-send').length,1);
  assert.equal(h.chats.get('chat-1').messages.filter(m=>m.role==='user').length,1);
  assert.equal(input.value,'Unsubmitted draft after the local actions');
});

test('a queued local inspection waits for completion and then continues to chat exactly once', async t => {
  const h=await setup(t), held=defer(), inspect=defer();
  h.control.send=async()=>{if(h.forKey('dex:ai-send').length===1) await held.wait;return {ok:true,text:'Fixture reply.'};};
  h.control.inspect=()=>inspect.wait;
  const input=h.el('ai-input'), status=h.el('ai-taskbar-status');
  const send=text=>{input.value=text;h.enter();};
  send('The first ordinary fixture message');
  await until(()=>h.forKey('dex:ai-send').length===1);
  send('Read all my open tabs');
  send('The following ordinary fixture message');
  input.value='Private live draft';
  held.resolve();
  await waitForQueue(()=>h.forKey('dex:ai-inspect-tabs').length===1);
  assert.equal(h.forKey('dex:ai-send').length,1);
  assert.equal(input.value,'Private live draft');
  inspect.resolve({ok:false,error:'Fixture inspection complete'});
  await waitForQueue(()=>h.forKey('dex:ai-send').length===2 && status.hidden);
  assert.equal(h.forKey('dex:ai-inspect-tabs').length,1);
  assert.deepEqual(h.chats.get('chat-1').messages.filter(m=>m.role==='user').map(m=>m.text),
    ['The first ordinary fixture message','The following ordinary fixture message']);
  assert.equal(input.value,'Private live draft');
});

test('a queued append failure cannot replay that turn or strand the next queued message', async t => {
  const h=await setup(t), held=defer();
  h.control.send=async()=>{if(h.forKey('dex:ai-send').length===1) await held.wait;return {ok:true,text:'Fixture reply.'};};
  h.control.append=({message})=>{if(message.text==='Unwritten queued fixture') throw new Error('Fixture write refused');};
  const input=h.el('ai-input'), status=h.el('ai-taskbar-status');
  const send=text=>{input.value=text;h.enter();};
  send('First fixture before append failure');
  await until(()=>h.forKey('dex:ai-send').length===1);
  send('Unwritten queued fixture');
  send('Following queued fixture');
  input.value='Draft stays separate';
  held.resolve();
  await waitForQueue(()=>h.forKey('dex:ai-send').length===2 && status.hidden);
  assert.equal(h.forKey('dex:ai-chat-append').filter(x=>x.args.message.text==='Unwritten queued fixture').length,1);
  assert.deepEqual(h.chats.get('chat-1').messages.filter(m=>m.role==='user').map(m=>m.text),
    ['First fixture before append failure','Following queued fixture']);
  assert.equal(input.value,'Draft stays separate');
});

test('a chat change cancels the previous chat queue before the delayed drain', async t => {
  const h=await setup(t), held=defer();
  h.control.send=async()=>{if(h.forKey('dex:ai-send').length===1) await held.wait;return {ok:true,text:'Fixture reply.'};};
  const input=h.el('ai-input'), status=h.el('ai-taskbar-status'), button=h.el('ai-send');
  const send=text=>{input.value=text;h.enter();};
  send('First fixture in the original chat');
  await until(()=>h.forKey('dex:ai-send').length===1);
  send('Never move this queued fixture to another chat');
  held.resolve();
  await until(()=>button.getAttribute('aria-label')==='Send');
  h.el('ai-new').click();
  await until(()=>h.chats.has('chat-2') && status.hidden);
  await tick();
  send('Explicit fixture in the new chat');
  await waitForQueue(()=>h.forKey('dex:ai-send').length===2 && status.hidden);
  assert.deepEqual(h.chats.get('chat-2').messages.filter(m=>m.role==='user').map(m=>m.text),['Explicit fixture in the new chat']);
  assert.equal(h.forKey('dex:ai-chat-append').some(x=>x.args.message.text.includes('Never move')),false);
});
