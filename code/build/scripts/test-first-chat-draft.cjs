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
async function setup(t, clock, {getState = () => ({account:{id:'fixture'}})} = {}) {
  const dom = new JSDOM(fs.readFileSync(path.join(dir, 'shell.html'), 'utf8'), {
    url: 'https://fixture.invalid/', runScripts: 'outside-only', pretendToBeVisual: true,
  });
  t.after(() => dom.window.close());
  const w = dom.window, chats = new Map(), calls = [], control = {}, events = new Map();
  clock?.install(w);
  const el = id => w.document.getElementById(id);
  w.dexerion = { on: (key, fn) => events.set(key, fn), invoke: async (key, args) => {
    calls.push({ key, args: structuredClone(args) });
    if (key === 'dex:get-state') return getState();
    if (key === 'dex:ai-status') {
      return control.status ? control.status() : { hasKey: true, warm: true, modelsLoaded: true };
    }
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
    if (key === 'dex:ai-chat-open') {
      if (control.open) await control.open(args);
      return structuredClone(chats.get(args));
    }
    if (key === 'dex:confirm') return control.confirm?.(args) ?? false;
    if (key === 'dex:ai-chat-clear' || key === 'dex:ai-chat-delete') throw new Error('Fixture must not mutate chat data.');
    if (key === 'dex:ai-inspect-tabs') return control.inspect?.(args);
    if (key === 'dex:ai-page-get') return control.pageGet?.() ?? null;
    if (key === 'dex:ai-page-set') return control.pageSet?.(args) ?? null;
    if (key === 'dex:ai-site-get') return control.siteGet?.() ?? {host:'',off:false};
    if (key === 'dex:ai-site-set') return control.siteSet?.(args) ?? null;
    if (key === 'dex:ai-recipe-list') return [];
    if (key === 'dex:ai-agent-get') return control.agentPrefs?.() ?? null;
    if (key === 'dex:ai-agent-run') return control.agentRun?.(args);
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
test('an empty provider reply saves a plain retry message instead of attempting an empty append',async t=>{
  const h=await setup(t);
  h.events.get('dex:ai-open')();
  await tick();
  h.control.send=async()=>({ok:true,text:'  '});
  h.el('ai-input').value='Ask the fixture a question';
  h.enter();
  await until(()=>h.forKey('dex:ai-chat-append').length===2);
  assert.equal(h.forKey('dex:ai-chat-append').at(-1).args.message.text,'The provider returned an empty reply. Please try again.');
});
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

const quietQueueWindow = () => new Promise(resolve => setTimeout(resolve, 110));

for (const dismissal of ['Cancel', 'Escape', 'native cancellation']) {
  test('local confirmation holds the queue until ' + dismissal, async t => {
    const h=await setup(t), held=defer(), native=defer(), skill=defer();
    h.control.send=async args=>{
      if (h.forKey('dex:ai-send').length===1) await held.wait;
      else {
        h.events.get('dex:ai-skill')({type:'skill-ask',reqId:args.reqId,id:'fixture-read',tier:2,skill:'fixture_read',what:'Read fixture item?'});
        await skill.wait;
      }
      return {ok:true,text:'Fixture reply.'};
    };
    h.control.confirm=()=>native.wait;
    const input=h.el('ai-input'), status=h.el('ai-taskbar-status'), card=h.el('ai-ask');
    const send=text=>{input.value=text;h.enter();};
    send('First held fixture');
    await until(()=>h.forKey('dex:ai-send').length===1);
    send('Clear this chat');
    send('Read a fictional item');
    input.value='Unsent draft';
    held.resolve();
    await waitForQueue(()=>!card.hidden);
    assert.match(h.el('ai-ask-what').textContent,/^Clear this chat/);
    await quietQueueWindow();
    assert.equal(h.forKey('dex:ai-send').length,1);
    assert.match(status.textContent,/queued · 1/);
    assert.equal(card.hidden,false);
    if (dismissal==='native cancellation') {
      h.el('ai-ask-yes').click();
      await until(()=>h.forKey('dex:confirm').length===1);
      await quietQueueWindow();
      assert.equal(h.forKey('dex:ai-send').length,1);
      native.resolve(false);
    } else if (dismissal==='Escape') {
      h.el('ai-ask-no').dispatchEvent(new card.ownerDocument.defaultView.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
    } else h.el('ai-ask-no').click();
    await waitForQueue(()=>h.forKey('dex:ai-send').length===2 && !card.hidden);
    assert.equal(h.el('ai-ask-what').textContent,'Read fixture item?');
    assert.equal(h.forKey('dex:ai-skill-decide').length,0);
    h.el('ai-ask-no').click();
    await until(()=>h.forKey('dex:ai-skill-decide').length===1);
    assert.deepEqual(h.forKey('dex:ai-skill-decide')[0].args,{id:'fixture-read',allow:false,scope:'deny'});
    skill.resolve();
    await waitForQueue(()=>status.hidden);
    assert.equal(h.forKey('dex:ai-send').length,2);
    assert.equal(h.forKey('dex:ai-chat-clear').length,0);
    assert.equal(h.forKey('dex:ai-chat-delete').length,0);
    assert.equal(input.value,'Unsent draft');
  });
}

test('a failed History open resumes the surviving chat queue exactly once in order', async t => {
  const h=await setup(t), held=defer(), opening=defer();
  h.control.send=async()=>{if(h.forKey('dex:ai-send').length===1) await held.wait;return {ok:true,text:'Fixture reply.'};};
  h.control.open=async id=>{if(id==='other-chat'){await opening.wait;throw new Error('Fixture open refused');}};
  const input=h.el('ai-input'), status=h.el('ai-taskbar-status'), button=h.el('ai-send');
  const send=text=>{input.value=text;h.enter();};
  h.chats.set('other-chat',{id:'other-chat',title:'Other fixture chat',messages:[]});
  send('First held fixture');
  await until(()=>h.forKey('dex:ai-send').length===1);
  send('Show my chat history');
  send('First accepted same-chat fixture');
  send('Second accepted same-chat fixture');
  input.value='Unsent draft during navigation';
  held.resolve();
  await waitForQueue(()=>!h.el('ai-chat-sheet').hidden && button.getAttribute('aria-label')==='Send');
  const row=h.el('ai-chat-sheet').querySelector('[data-id="other-chat"] .chat-main');
  assert.ok(row,'History shows the target fixture');
  row.click();
  await until(()=>h.forKey('dex:ai-chat-open').some(c=>c.args==='other-chat'));
  await quietQueueWindow();
  assert.equal(h.forKey('dex:ai-send').length,1);
  assert.match(status.textContent,/queued · 2/);
  opening.resolve();
  await waitForQueue(()=>h.forKey('dex:ai-send').length===3 && status.hidden);
  const original = h.forKey('dex:ai-send')[0].args.chatId;
  assert.deepEqual(h.chats.get(original).messages.filter(m=>m.role==='user').map(m=>m.text),
    ['First held fixture','First accepted same-chat fixture','Second accepted same-chat fixture']);
  assert.deepEqual(h.chats.get('other-chat').messages,[]);
  assert.equal(input.value,'Unsent draft during navigation');
});

test('New chat dismisses the prior local confirmation and its pending queue', async t => {
  const h=await setup(t), held=defer();
  h.events.get('dex:ai-open')();
  await tick();
  h.control.send=async()=>{if(h.forKey('dex:ai-send').length===1) await held.wait;return {ok:true,text:'Fixture reply.'};};
  const input=h.el('ai-input'), status=h.el('ai-taskbar-status'), card=h.el('ai-ask');
  const send=text=>{input.value=text;h.enter();};
  send('First held fixture');
  await until(()=>h.forKey('dex:ai-send').length===1);
  send('Clear this chat');
  send('Pending in the original chat only');
  held.resolve();
  await waitForQueue(()=>!card.hidden);
  assert.equal(card.ownerDocument.activeElement.id,'ai-ask-no');
  h.el('ai-new').click();
  await waitForQueue(()=>h.chats.has('chat-2') && card.hidden && status.hidden && card.ownerDocument.activeElement===input);
  send('Explicit new chat fixture');
  await waitForQueue(()=>h.forKey('dex:ai-send').length===2 && status.hidden);
  assert.equal(h.forKey('dex:confirm').length,0);
  assert.equal(h.forKey('dex:ai-chat-clear').length,0);
  assert.deepEqual(h.chats.get('chat-2').messages.filter(m=>m.role==='user').map(m=>m.text),['Explicit new chat fixture']);
});

test('provider catalogue readiness, not an idle send, controls setup and effort eligibility', async t => {
  const h=await setup(t);
  const ready={hasKey:true,warm:true,modelsLoaded:true,allModels:['fixture-model'],model:'fixture-model'};
  const empty={...ready,allModels:[],model:''};
  const setupCard=h.el('ai-setup'), effort=h.el('ai-effort-wrap'), send=h.el('ai-send');
  h.control.status=()=>ready;
  h.events.get('dex:ai-open')();
  await waitForQueue(()=>setupCard.hidden && !effort.hidden);
  h.el('ai-input').value='Fictional provider readiness fixture';
  h.enter();
  await waitForQueue(()=>h.el('ai-messages').textContent.includes('Fixture reply.') && send.getAttribute('aria-label')==='Send');
  h.control.status=()=>empty;
  h.events.get('dex:ai-key-changed')();
  await waitForQueue(()=>!setupCard.hidden && effort.hidden);
  assert.equal(h.el('ai-keywarn').hidden,true);
  assert.equal(send.getAttribute('aria-label'),'Send');
  assert.equal(h.forKey('dex:ai-send').length,1);
  h.control.status=()=>ready;
  h.events.get('dex:ai-key-changed')();
  await waitForQueue(()=>setupCard.hidden && !effort.hidden);
  assert.equal(h.forKey('dex:ai-send').length,1);
});

for (const outcome of ['fails', 'succeeds', 'is superseded', 'is followed by account switch']) {
  test('New Chat ' + outcome + ' with two accepted messages waiting', async t => {
    const h=await setup(t), held=defer(), creation=defer();
    h.control.send=async()=>{if(h.forKey('dex:ai-send').length===1) await held.wait;return {ok:true,text:'Fixture reply.'};};
    h.control.create=async id=>{
      if(id!=='chat-2') return;
      await creation.wait;
      if(outcome==='succeeds') return;
      h.chats.delete(id);
      throw new Error('Fixture create refused');
    };
    const input=h.el('ai-input'), hint=h.el('ai-hint'), status=h.el('ai-taskbar-status');
    const button=h.el('ai-send'), start=h.el('ai-new');
    const send=text=>{input.value=text;h.enter();};
    send('First fixture in the old chat');
    await until(()=>h.forKey('dex:ai-send').length===1);
    send('Accepted old-chat fixture one');
    send('Accepted old-chat fixture two');
    input.value='Manually typed draft';
    held.resolve();
    await until(()=>button.getAttribute('aria-label')==='Send');
    start.click();
    await until(()=>h.forKey('dex:ai-chat-create').length===2);
    await quietQueueWindow();
    assert.match(status.textContent,/queued · 2/);
    assert.equal(input.value,'Manually typed draft');
    assert.equal(h.forKey('dex:ai-send').length,1);
    if(outcome==='is superseded') {
      start.click();
      await waitForQueue(()=>h.chats.has('chat-3') && status.hidden && !input.value);
      await tick();
    }
    if(outcome==='is followed by account switch') {
      h.events.get('dex:state')({account:{id:'other-synthetic-account'}});
      creation.resolve();
      await waitForQueue(()=>status.hidden);
      await quietQueueWindow();
      assert.equal(h.forKey('dex:ai-send').length,1);
      assert.doesNotMatch(hint.textContent,/Could not start a chat/);
      assert.equal(h.forKey('dex:ai-chat-append').some(c=>c.args.message.text.startsWith('Accepted old-chat')),false);
      return;
    }
    creation.resolve();
    if(outcome==='fails') {
      await waitForQueue(()=>/Could not start a chat/.test(hint.textContent));
      assert.equal(hint.parentElement.getAttribute('aria-live'),'polite');
      assert.equal(input.value,'Manually typed draft');
      await waitForQueue(()=>h.forKey('dex:ai-send').length===3 && status.hidden);
      assert.deepEqual(h.chats.get('chat-1').messages.filter(m=>m.role==='user').map(m=>m.text),
        ['First fixture in the old chat','Accepted old-chat fixture one','Accepted old-chat fixture two']);
      assert.equal(input.value,'Manually typed draft');
      return;
    }
    await waitForQueue(()=>status.hidden && !input.value);
    await tick();
    await quietQueueWindow();
    assert.equal(h.forKey('dex:ai-send').length,1);
    assert.doesNotMatch(hint.textContent,/Could not start a chat/);
    send('Explicit message in the new chat');
    await waitForQueue(()=>h.forKey('dex:ai-send').length===2 && status.hidden);
    const next=outcome==='is superseded'?'chat-3':'chat-2';
    assert.equal(h.forKey('dex:ai-send')[1].args.chatId,next);
    assert.deepEqual(h.chats.get(next).messages.filter(m=>m.role==='user').map(m=>m.text),['Explicit message in the new chat']);
    assert.equal(h.forKey('dex:ai-chat-append').some(c=>c.args.message.text.startsWith('Accepted old-chat')),false);
  });
}


test('a committed New Chat clears only an earlier create failure notice', async t => {
  const h=await setup(t);
  const failure=defer();
  h.events.get('dex:ai-open')();
  await tick();
  h.el('ai-input').value='A fixture in the original conversation';
  h.enter();
  await waitForQueue(()=>h.forKey('dex:ai-send').length===1 &&
    h.el('ai-send').getAttribute('aria-label')==='Send');
  const button=h.el('ai-new'), input=h.el('ai-input'), hint=h.el('ai-hint');
  h.control.create=async id=>{
    if(id!=='chat-2') return;
    await failure.wait;
    // Keep the synthetic ID allocated so the next create uses chat-3.
    throw new Error('Fixture create failure');
  };
  input.value='A draft that belongs to the original chat';
  button.focus();
  button.click();
  await until(()=>h.forKey('dex:ai-chat-create').length===2);
  failure.resolve();
  await waitForQueue(()=>/Could not start a chat/.test(hint.textContent));
  assert.equal(hint.ownerDocument.activeElement,button);
  assert.equal(input.value,'A draft that belongs to the original chat');
  button.click();
  await waitForQueue(()=>h.chats.has('chat-3') && hint.ownerDocument.activeElement===input);
  assert.doesNotMatch(hint.textContent,/Could not start a chat/);
  assert.equal(input.value,'');
});

// Virtualize only the two timers under test. DOM events, renderer refresh,
// provider IPC and message persistence still exercise the normal harness.
function composerClock(delays = [60, 3200]) {
  let now=0, nextId=0;
  const timers=new Map();
  return {
    install(w) {
      const set=w.setTimeout.bind(w), clear=w.clearTimeout.bind(w);
      w.setTimeout=(run,ms,...args)=>{
        if(!delays.includes(ms)) return set(run,ms,...args);
        const id=--nextId;
        timers.set(id,{at:now+ms,run:()=>run(...args)});
        return id;
      };
      w.clearTimeout=id=>{if(id<0) timers.delete(id);else clear(id);};
    },
    advance(ms) {
      const end=now+ms;
      while (true) {
        const next=[...timers].filter(([,task])=>task.at<=end).sort((a,b)=>a[1].at-b[1].at)[0];
        if(!next) break;
        const [id,task]=next;
        timers.delete(id);
        now=task.at;
        task.run();
      }
      now=end;
    },
  };
}

for(const behavior of ['expiry and manual feedback','manual feedback before expiry','a higher-priority append error']) {
  test('New Chat failure notice preserves ' + behavior, async t => {
    const clock=composerClock(), h=await setup(t,clock), provider=defer(), creation=defer();
    const input=h.el('ai-input'), hint=h.el('ai-hint'), status=h.el('ai-taskbar-status'), button=h.el('ai-send');
    const send=text=>{input.value=text;h.enter();};
    h.events.get('dex:ai-open')();
    await tick();
    h.control.send=async()=>{
      if(h.forKey('dex:ai-send').length===1) await provider.wait;
      return {ok:true,text:'Fictional response.'};
    };
    h.control.create=async id=>{
      if(id==='chat-2') {
        await creation.wait;
        h.chats.delete(id);
        throw new Error('Fixture create failure');
      }
    };
    if(behavior==='a higher-priority append error') {
      h.control.append=({message})=>{
        if(message.text==='Automatic fixture one') throw new Error('Fixture append refused');
      };
    }
    send('Original held fixture');
    await until(()=>h.forKey('dex:ai-send').length===1);
    send('Automatic fixture one');
    if(behavior==='expiry and manual feedback') send('Automatic fixture two');
    input.value='Unsent draft stays editable';
    provider.resolve();
    await until(()=>button.getAttribute('aria-label')==='Send');
    h.el('ai-new').click();
    await until(()=>h.forKey('dex:ai-chat-create').length===2);
    const focusBefore=hint.ownerDocument.activeElement;
    creation.resolve();
    await until(()=>/Could not start a chat/.test(hint.textContent));
    const notice=hint.textContent;
    assert.equal(hint.ownerDocument.activeElement,focusBefore);
    assert.equal(hint.parentElement.getAttribute('aria-live'),'polite');
    clock.advance(59);
    await tick();
    assert.equal(h.forKey('dex:ai-send').length,1);
    assert.equal(hint.textContent,notice);
    clock.advance(1);
    if(behavior==='a higher-priority append error') {
      await until(()=>hint.textContent==='Fixture append refused');
      assert.equal(h.forKey('dex:ai-send').length,1);
      assert.equal(h.forKey('dex:ai-chat-append').filter(c=>c.args.message.text==='Automatic fixture one').length,1);
      assert.equal(input.value,'Unsent draft stays editable');
      assert.equal(status.hidden,true);
      return;
    }
    await until(()=>h.forKey('dex:ai-send').length===2 && button.getAttribute('aria-label')==='Send');
    assert.equal(hint.textContent,notice,'the automatic send receipt must not replace the failure hint');
    assert.equal(input.value,'Unsent draft stays editable');
    if(behavior==='expiry and manual feedback') {
      assert.match(status.textContent,/queued · 1/);
      clock.advance(60);
      await until(()=>h.forKey('dex:ai-send').length===3 && status.hidden);
      assert.deepEqual(h.chats.get('chat-1').messages.filter(m=>m.role==='user').map(m=>m.text),
        ['Original held fixture','Automatic fixture one','Automatic fixture two']);
      clock.advance(3079);
      assert.equal(hint.textContent,notice);
      clock.advance(1);
      assert.equal(hint.textContent,'');
    }
    assert.equal(status.hidden,true);
    send('Manual follow-up fixture');
    await until(()=>hint.textContent==='Sent');
    assert.equal(hint.textContent,'Sent');
  });
}

for(const mode of ['sidebar control','outside control','removed control','another surface']) {
  test('queued reply preserves keyboard focus: '+mode, async t=>{
    const h=await setup(t), first=defer(), second=defer();
    const panel=h.el('ai-sidebar'), input=h.el('ai-input'), button=h.el('ai-send'), status=h.el('ai-taskbar-status');
    const doc=panel.ownerDocument;
    // JSDOM has no native window activation. Model shell focus separately
    // from moving to an embedded surface; real sequential Tab is in E2E.
    doc.hasFocus=()=>mode!=='another surface';
    h.events.get('dex:ai-open')();
    await tick();
    h.control.send=async()=>{
      const sends=h.forKey('dex:ai-send').length;
      if(sends===1) await first.wait;
      if(sends===2) await second.wait;
      return {ok:true,text:'Synthetic focus reply '+sends};
    };
    const send=text=>{input.value=text;h.enter();};
    send('First focus fixture');
    await until(()=>h.forKey('dex:ai-send').length===1);
    send('Queued focus fixture');
    input.value='An unsubmitted focus fixture';
    first.resolve();
    await waitForQueue(()=>h.forKey('dex:ai-send').length===2);
    const candidate=mode==='outside control'?h.el('omnibox'):h.el('ai-attach-btn');
    candidate.focus();
    assert.equal(doc.activeElement,candidate);
    if(mode==='removed control') candidate.remove();
    if(mode==='another surface') candidate.blur();
    second.resolve();
    await waitForQueue(()=>h.el('ai-messages').textContent.includes('Synthetic focus reply 2') &&
      button.getAttribute('aria-label')==='Send' && status.hidden);
    const expected=mode==='removed control'?input:mode==='another surface'?doc.body:candidate;
    assert.equal(doc.activeElement.id || doc.activeElement.tagName,expected.id || expected.tagName);
    assert.equal(input.value,'An unsubmitted focus fixture');
    assert.deepEqual(h.chats.get('chat-1').messages.filter(m=>m.role==='user').map(m=>m.text),
      ['First focus fixture','Queued focus fixture']);
    assert.equal(h.forKey('dex:ai-send').length,2);
  });
}

for(const [mode, next] of [
  ['sidebar control','expiry'], ['outside control','expiry'],
  ['removed control','expiry'], ['inactive shell','expiry'],
  ['sidebar control','manual send'], ['sidebar control','new chat'],
  ['sidebar control','account change'], ['sidebar control','newer error'],
]) {
  test('rejected queued save preserves keyboard focus: '+mode+' / '+next, async t=>{
    const clock=composerClock(), h=await setup(t,clock);
    const provider=defer(), append=defer();
    const input=h.el('ai-input'), button=h.el('ai-send'), status=h.el('ai-taskbar-status'), hint=h.el('ai-hint');
    const doc=input.ownerDocument;
    doc.hasFocus=()=>mode!=='inactive shell';
    h.events.get('dex:ai-open')();
    await tick();
    h.control.send=async()=>{
      if(h.forKey('dex:ai-send').length===1) await provider.wait;
      return {ok:true,text:'Synthetic save fixture reply'};
    };
    h.control.append=async({message})=>{
      if(message.text==='Refused queued fixture') {
        await append.wait;
        throw new Error('Fixture queued save refused');
      }
      if(next==='newer error' && message.text==='Later refused fixture') {
        throw new Error('Fixture newer save error');
      }
    };
    const send=text=>{input.value=text;h.enter();};
    const draft='Not submitted while the save is pending';
    send('Initial held fixture');
    await until(()=>h.forKey('dex:ai-send').length===1);
    send('Refused queued fixture');
    send('Eligible queued fixture');
    if(next==='newer error') send('Later refused fixture');
    input.value=draft;
    provider.resolve();
    await until(()=>button.getAttribute('aria-label')==='Send');
    clock.advance(60);
    const rejected=()=>h.forKey('dex:ai-chat-append').filter(c=>c.args.message.text==='Refused queued fixture');
    await until(()=>rejected().length===1);
    const candidate=mode==='outside control'?h.el('omnibox'):h.el('ai-attach-btn');
    candidate.focus();
    assert.equal(doc.activeElement,candidate);
    if(mode==='removed control') candidate.remove();
    if(mode==='inactive shell') candidate.blur();
    const expected=mode==='removed control'?input:mode==='inactive shell'?doc.body:candidate;
    const observed=[];
    const listener=new doc.defaultView.MutationObserver(()=>observed.push(hint.textContent));
    listener.observe(hint,{childList:true,characterData:true,subtree:true});
    t.after(()=>listener.disconnect());
    append.resolve();
    await until(()=>hint.textContent==='Fixture queued save refused' && button.getAttribute('aria-label')==='Send');
    assert.equal(doc.activeElement.id || doc.activeElement.tagName,expected.id || expected.tagName);
    assert.equal(hint.parentElement.getAttribute('aria-live'),'polite');
    assert.equal(input.value,draft);
    assert.match(status.textContent,next==='newer error'?/queued · 2/:/queued · 1/);
    assert.equal(h.forKey('dex:ai-send').length,1);
    clock.advance(59);
    await tick();
    assert.equal(h.forKey('dex:ai-send').length,1);
    assert.equal(hint.textContent,'Fixture queued save refused');
    clock.advance(1);
    await until(()=>h.forKey('dex:ai-send').length===2 && button.getAttribute('aria-label')==='Send');
    if(next!=='newer error') assert.equal(status.hidden,true);
    assert.equal(hint.textContent,'Fixture queued save refused',
      'automatic success must leave the existing failure visible');
    assert.equal(rejected().length,1);
    assert.equal(observed.filter(value=>value==='Fixture queued save refused').length,1);
    assert.equal(doc.activeElement,expected);
    assert.equal(input.value,draft);
    assert.deepEqual(h.chats.get('chat-1').messages.filter(m=>m.role==='user').map(m=>m.text),
      ['Initial held fixture','Eligible queued fixture']);
    if(next==='manual send') {
      send('Manual receipt fixture');
      await until(()=>hint.textContent==='Sent');
      clock.advance(3140);
      assert.equal(hint.textContent,'Sent','old expiry must not erase manual feedback');
    } else if(next==='new chat') {
      h.el('ai-new').click();
      await until(()=>h.chats.has('chat-2') && input.value==='');
      assert.equal(hint.textContent,'');
    } else if(next==='account change') {
      h.events.get('dex:state')({account:{id:'other-synthetic-account'}});
      assert.equal(hint.textContent,'');
    } else if(next==='newer error') {
      clock.advance(60);
      await until(()=>hint.textContent==='Fixture newer save error' && status.hidden);
      clock.advance(3080);
      assert.equal(hint.textContent,'Fixture newer save error');
      assert.equal(h.forKey('dex:ai-send').length,2);
    } else {
      clock.advance(3139);
      assert.equal(hint.textContent,'Fixture queued save refused');
      clock.advance(1);
      assert.equal(hint.textContent,'');
    }
  });
}

test('queued save rejected after an account switch does not publish a stale hint', async t=>{
  const clock=composerClock(), h=await setup(t,clock), provider=defer(), append=defer();
  const input=h.el('ai-input'), button=h.el('ai-send'), hint=h.el('ai-hint'), status=h.el('ai-taskbar-status');
  h.events.get('dex:ai-open')();
  await tick();
  h.control.send=async()=>{
    await provider.wait;
    return {ok:true,text:'Synthetic account-switch reply'};
  };
  h.control.append=async({message})=>{
    if(message.text==='Pending account switch fixture') {
      await append.wait;
      throw new Error('Old account queued save error');
    }
  };
  const send=text=>{input.value=text;h.enter();};
  send('Initial held account fixture');
  await until(()=>h.forKey('dex:ai-send').length===1);
  send('Pending account switch fixture');
  const draft='Unsent account test draft';
  input.value=draft;
  provider.resolve();
  await until(()=>button.getAttribute('aria-label')==='Send');
  clock.advance(60);
  await until(()=>h.forKey('dex:ai-chat-append').some(c=>c.args.message.text==='Pending account switch fixture'));
  const observed=[];
  const listener=new hint.ownerDocument.defaultView.MutationObserver(()=>observed.push(hint.textContent));
  listener.observe(hint,{childList:true,characterData:true,subtree:true});
  t.after(()=>listener.disconnect());
  h.events.get('dex:state')({account:{id:'other-synthetic-account'}});
  append.resolve();
  await until(()=>button.getAttribute('aria-label')==='Send' && status.hidden);
  await tick();
  assert.notEqual(hint.textContent,'Old account queued save error');
  assert.ok(!observed.includes('Old account queued save error'));
  assert.equal(input.value,draft);
  assert.equal(h.forKey('dex:ai-send').length,1);
});

for (const mode of ['sidebar control','outside control','removed control','inactive shell','manual']) {
  test('delayed local stop-reading preference preserves the intended focus: '+mode, async t=>{
    const clock=composerClock(), h=await setup(t,clock), provider=defer(), preference=defer();
    const input=h.el('ai-input'), button=h.el('ai-send'), status=h.el('ai-taskbar-status'), strip=h.el('ai-page-strip');
    const doc=input.ownerDocument, manual=mode==='manual';
    doc.hasFocus=()=>mode!=='inactive shell';
    h.control.pageGet=()=>({usePage:true});
    h.control.pageSet=async args=>{await preference.wait;return args;};
    h.control.send=async()=>{
      if(h.forKey('dex:ai-send').length===1) await provider.wait;
      return {ok:true,text:'Synthetic preference fixture reply'};
    };
    h.events.get('dex:ai-open')();
    await until(()=>!strip.hidden);
    const send=text=>{input.value=text;h.enter();};
    if(!manual) {
      send('Initial held preference fixture');
      await until(()=>h.forKey('dex:ai-send').length===1);
    }
    send('Stop using my page');
    const draft='Deliberately unsent manual wording';
    if(!manual) {
      send('Next queued preference fixture');
      input.value=draft;
      provider.resolve();
      await until(()=>button.getAttribute('aria-label')==='Send');
      clock.advance(60);
    }
    await until(()=>h.forKey('dex:ai-page-set').length===1);
    const reads=h.forKey('dex:ai-read-page').length;
    const candidate=mode==='outside control'?h.el('omnibox'):h.el('ai-attach-btn');
    candidate.focus();
    assert.equal(doc.activeElement,candidate);
    if(mode==='removed control') candidate.remove();
    if(mode==='inactive shell') candidate.blur();
    const expected=manual||mode==='removed control'?input:mode==='inactive shell'?doc.body:candidate;
    assert.equal(strip.hidden,false,'preference still held');
    preference.resolve();
    await until(()=>strip.hidden);
    await tick();
    assert.equal(doc.activeElement.id || doc.activeElement.tagName,expected.id || expected.tagName);
    assert.deepEqual(h.forKey('dex:ai-page-set').map(call=>call.args),[{usePage:false}]);
    if(manual) {
      assert.equal(input.value,'');
      assert.equal(h.forKey('dex:ai-chat-append').length,0);
      assert.equal(h.forKey('dex:ai-send').length,0);
    } else {
      assert.equal(input.value,draft);
      assert.equal(h.forKey('dex:ai-send').length,1);
      clock.advance(60);
      await until(()=>h.forKey('dex:ai-send').length===2 && status.hidden);
      assert.equal(input.value,draft);
      assert.deepEqual(h.forKey('dex:ai-chat-append').map(c=>c.args.message).filter(m=>m.role==='user').map(m=>m.text),
        ['Initial held preference fixture','Next queued preference fixture']);
      assert.equal(doc.activeElement,expected);
    }
    assert.equal(h.forKey('dex:ai-read-page').length,reads,'preference completion and next queued message do not read the page');
    assert.equal(h.forKey('dex:confirm').length,0);
  });
}

test('an ordinary read-page shortcut does not clear a paused site', async t=>{
  const h=await setup(t);
  const input=h.el('ai-input'), hint=h.el('ai-hint');
  h.control.siteGet=()=>({host:'one.test',off:true});
  h.events.get('dex:ai-open')();
  await until(()=>h.forKey('dex:ai-site-get').length===1);
  await tick();
  input.value='Read my page';
  h.enter();
  await tick();
  assert.equal(h.forKey('dex:ai-site-set').length,0);
  assert.equal(h.forKey('dex:ai-page-set').length,0);
  assert.equal(h.forKey('dex:ai-read-page').length,0);
  assert.equal(h.forKey('dex:ai-send').length,0);
  assert.match(hint.textContent,/off for this site/);
});

test('a failed explicit site AI switch restores the checkbox and reports the failure', async t=>{
  const h=await setup(t);
  const hint=h.el('ai-set-site-status'), toggle=h.el('ai-set-site');
  h.control.siteGet=()=>({host:'one.test',off:false});
  h.control.siteSet=()=>({ok:false,host:'one.test',off:false,error:'Fixture could not save site AI setting.'});
  h.events.get('dex:ai-open')();
  await tick();
  h.el('ai-more').click();
  h.el('ai-more-menu').querySelector('[data-sheet="settings"]').click();
  await until(()=>!toggle.disabled && toggle.checked);
  toggle.click();
  await tick();
  assert.equal(toggle.checked,true);
  assert.match(hint.textContent,/could not save site AI setting/i);
  assert.deepEqual(h.forKey('dex:ai-site-set').map(c=>c.args),[{host:'one.test',off:true}]);
});

test('the existing explicit site AI switch still pauses and re-enables the displayed host', async t=>{
  const h=await setup(t);
  const hint=h.el('ai-set-site-status'), toggle=h.el('ai-set-site');
  const host='one.test';
  let off=false;
  h.control.siteGet=()=>({host,off});
  h.control.siteSet=patch=>{
    assert.equal(patch.host,host);
    off=patch.off;
    return {ok:true,host,off};
  };
  h.events.get('dex:ai-open')();
  await tick();
  h.el('ai-more').click();
  h.el('ai-more-menu').querySelector('[data-sheet="settings"]').click();
  await until(()=>!toggle.disabled && toggle.checked);
  toggle.click();
  await until(()=>/AI is paused for this site/.test(hint.textContent));
  assert.equal(toggle.checked,false);
  toggle.click();
  await tick();
  assert.equal(toggle.checked,true);
  assert.deepEqual(h.forKey('dex:ai-site-set').map(c=>c.args),[{host,off:true},{host,off:false}]);
  assert.equal(h.forKey('dex:ai-page-set').length,0);
  assert.equal(h.forKey('dex:ai-send').length,0);
});

test('site settings track the current host with Dexi open, without starting page reads', async t=>{
  const h=await setup(t), pendingA=defer(), pendingB=defer();
  const toggle=h.el('ai-set-site'), label=h.el('ai-set-site-host'), strip=h.el('ai-page-strip');
  let site={host:'one.test',off:true}, held=null;
  h.control.pageGet=()=>({usePage:true});
  h.control.siteGet=()=>{
    const result=site, next=held;
    return next ? next.wait.then(()=>result) : result;
  };
  h.control.siteSet=({host,off})=>({host,off,ok:true});
  function navigate(account, host, id) {
    h.events.get('dex:state')({account:{id:account},active:id,tabs:[{id,url:'https://'+host+'/fixture'}],aiOpen:true});
  }
  navigate('fixture','one.test','t1');
  h.el('ai-more').click();
  h.el('ai-more-menu').querySelector('[data-sheet="settings"]').click();
  await until(()=>label.textContent==='one.test' && !toggle.disabled);
  assert.equal(toggle.checked,false);
  assert.equal(strip.hidden,true);
  held=pendingA;
  const reads=h.forKey('dex:ai-site-get').length;
  h.events.get('dex:ai-caps-updated')({vision:true});
  await until(()=>h.forKey('dex:ai-site-get').length>reads);
  // Keep the outgoing refresh unresolved while moving to the other host.
  site={host:'two.test',off:false};
  held=pendingB;
  navigate('fixture','two.test','t2');
  assert.equal(toggle.disabled,true);
  assert.notEqual(label.textContent,'one.test');
  assert.equal(strip.hidden,true);
  toggle.click();
  assert.equal(h.forKey('dex:ai-site-set').length,0);
  pendingB.resolve();
  await until(()=>label.textContent==='two.test' && !toggle.disabled);
  assert.equal(toggle.checked,true);
  assert.equal(strip.hidden,false);
  pendingA.resolve();
  await tick();
  assert.equal(label.textContent,'two.test');
  assert.equal(toggle.checked,true);
  const calls=h.forKey('dex:ai-site-get').length;
  navigate('fixture','two.test','t2');
  await tick();
  assert.equal(h.forKey('dex:ai-site-get').length,calls,'unchanged host state does not refetch');
  toggle.focus();
  toggle.click();
  await until(()=>toggle.checked===false);
  assert.deepEqual(h.forKey('dex:ai-site-set').map(c=>c.args),[{host:'two.test',off:true}]);
  assert.equal(toggle.ownerDocument.activeElement,toggle);
  assert.equal(h.forKey('dex:ai-read-page').length,0);
  assert.equal(h.forKey('dex:ai-send').length,0);
});

test('host switches update the local read control without touching either site pause', async t=>{
  const h=await setup(t);
  const input=h.el('ai-input'), hint=h.el('ai-hint'), strip=h.el('ai-page-strip');
  let site={host:'one.test',off:true};
  h.control.siteGet=()=>site;
  h.control.pageSet=args=>args;
  const navigate=(host,off)=>{
    site={host,off};
    const id=host;
    h.events.get('dex:state')({account:{id:'fixture'},active:id,tabs:[{id,url:'https://'+host+'/fixture'}],aiOpen:true});
  };
  const usePage=()=>{input.value='Read my page';h.enter();};
  navigate('one.test',true);
  await until(()=>h.forKey('dex:ai-site-get').length===1);
  await tick();
  navigate('two.test',false);
  usePage();
  await until(()=>h.forKey('dex:ai-page-set').length===1);
  await tick();
  assert.equal(strip.hidden,false);
  const inertReads=h.forKey('dex:ai-read-page').length;
  navigate('one.test',true);
  usePage();
  await until(()=>/off for this site/.test(hint.textContent));
  assert.equal(strip.hidden,true);
  assert.equal(h.forKey('dex:ai-page-set').length,1);
  assert.equal(h.forKey('dex:ai-read-page').length,inertReads);
  assert.equal(h.forKey('dex:ai-site-set').length,0);
  assert.equal(h.forKey('dex:ai-send').length,0);
});

test('a late site-setting response cannot repaint another account’s current host', async t=>{
  const h=await setup(t), save=defer();
  const label=h.el('ai-set-site-host'), toggle=h.el('ai-set-site');
  let site={host:'one.test',off:false};
  h.control.siteGet=()=>site;
  h.control.siteSet=async ({host,off})=>{
    await save.wait;
    return {ok:true,host,off};
  };
  const navigate=(account, host)=>{
    site={host,off:false};
    h.events.get('dex:state')({account:{id:account},active:host,tabs:[{id:host,url:'https://'+host}],aiOpen:true});
  };
  navigate('fixture','one.test');
  h.el('ai-more').click();
  h.el('ai-more-menu').querySelector('[data-sheet="settings"]').click();
  await until(()=>label.textContent==='one.test' && !toggle.disabled && toggle.checked);
  toggle.click();
  await until(()=>h.forKey('dex:ai-site-set').length===1);
  navigate('other-fixture','two.test');
  await until(()=>label.textContent==='two.test' && !toggle.disabled && toggle.checked);
  save.resolve();
  await tick();
  assert.equal(label.textContent,'two.test');
  assert.equal(toggle.checked,true);
  assert.deepEqual(h.forKey('dex:ai-site-set').map(c=>c.args),[{host:'one.test',off:true}]);
  assert.match(h.el('ai-set-site-status').textContent,/until you turn it back on/);
  assert.equal(toggle.hasAttribute('aria-disabled'),false);
  assert.equal(h.forKey('dex:ai-read-page').length,0);
});

function openFixtureSite(h, host='one.test', id='tab') {
  h.events.get('dex:state')({account:{id:'fixture'},active:id,tabs:[{id,url:'https://'+host+'/fixture'}],aiOpen:true});
  if (h.el('ai-settings-sheet').hidden) {
    h.el('ai-more').click();
    h.el('ai-more-menu').querySelector('[data-sheet="settings"]').click();
  }
}

test('two stationary site switches follow saved changes without reading page contents', async t=>{
  const writer=await setup(t), peer=await setup(t), oldRead=defer();
  let off=false, holdPeer=false;
  const host='one.test', a=writer.el('ai-set-site'), b=peer.el('ai-set-site');
  writer.control.siteGet=()=>({host,off});
  peer.control.siteGet=()=>{
    const snapshot={host,off};
    return holdPeer ? oldRead.wait.then(()=>snapshot) : snapshot;
  };
  const notify=h=>h.events.get('dex:ai-site-updated')?.();
  writer.control.siteSet=patch=>{
    off=patch.off;
    notify(peer); // No preference data travels in the event.
    return {ok:true,host,off};
  };
  openFixtureSite(writer,host,'first'); openFixtureSite(peer,host,'second');
  await until(()=>a.checked && b.checked);
  b.focus();
  holdPeer=true;
  const reads=peer.forKey('dex:ai-site-get').length;
  notify(peer);
  await until(()=>peer.forKey('dex:ai-site-get').length===reads+1);
  holdPeer=false;
  a.click();
  await until(()=>!a.checked && !b.checked);
  oldRead.resolve(); await tick();
  assert.equal(b.checked,false,'the older GET cannot repaint a previously allowed state');
  a.click();
  await until(()=>a.checked && b.checked);
  assert.equal(b.ownerDocument.activeElement,b);
  assert.equal(peer.el('ai-set-site-host').textContent,host);
  assert.deepEqual(writer.forKey('dex:ai-site-set').map(c=>c.args),[{host,off:true},{host,off:false}]);
  for(const h of [writer,peer]) {
    assert.equal(h.forKey('dex:ai-read-page').length,0);
    assert.equal(h.forKey('dex:ai-send').length,0);
  }
  assert.equal(peer.forKey('dex:ai-site-set').length,0);
});

for (const outcome of ['commit','reject']) {
  test('a slow site switch preserves keyboard focus, saves once and reports '+outcome, async t=>{
    const h=await setup(t), save=defer();
    const toggle=h.el('ai-set-site'), feedback=h.el('ai-set-site-status');
    const host='one.test';
    h.control.siteGet=()=>({host,off:false});
    h.control.siteSet=async ()=>{
      await save.wait;
      if(outcome==='reject') throw new Error('Fixture lost the response.');
      return {ok:true,host,off:true};
    };
    openFixtureSite(h,host);
    await until(()=>toggle.checked);
    toggle.focus(); toggle.click();
    assert.equal(feedback.getAttribute('role'),'status');
    assert.match(feedback.textContent,/Saving this site’s AI setting/);
    assert.equal(toggle.getAttribute('aria-disabled'),'true');
    assert.equal(toggle.checked,true);
    assert.equal(toggle.ownerDocument.activeElement,toggle);
    toggle.click();
    assert.equal(toggle.checked,true);
    assert.equal(h.forKey('dex:ai-site-set').length,1);
    save.resolve();
    await until(()=>!toggle.hasAttribute('aria-disabled'));
    assert.equal(toggle.checked,outcome==='reject');
    assert.match(feedback.textContent,outcome==='commit' ? /AI is paused/ : /Could not save/);
    assert.equal(toggle.ownerDocument.activeElement,toggle);
    assert.equal(h.forKey('dex:ai-read-page').length,0);
  });
}

test('a peer change during a held local save is rechecked after the response', async t=>{
  const h=await setup(t), save=defer();
  const host='one.test', toggle=h.el('ai-set-site');
  h.control.siteGet=()=>({host,off:false});
  h.control.siteSet=async ()=>{
    await save.wait;
    return {ok:true,host,off:true}; // Peer has since explicitly re-enabled.
  };
  openFixtureSite(h,host);
  await until(()=>toggle.checked);
  toggle.click();
  const reads=h.forKey('dex:ai-site-get').length;
  h.events.get('dex:ai-site-updated')?.();
  assert.equal(h.forKey('dex:ai-site-get').length,reads);
  assert.equal(toggle.checked,true);
  save.resolve();
  await until(()=>h.forKey('dex:ai-site-get').length===reads+1 && toggle.checked);
  assert.match(h.el('ai-set-site-status').textContent,/setting saved/i);
  assert.equal(h.forKey('dex:ai-site-set').length,1);
  assert.equal(h.forKey('dex:ai-read-page').length,0);
});

for (const order of ['direct open before updated state','late initial closed snapshot']) {
  test('open site switch refreshes despite '+order+' and skips refresh while hidden', async t=>{
    const initial = defer();
    const host = 'one.test', tab = {id:'fixture-tab',url:'https://'+host+'/fixture'};
    const closed = {account:{id:'fixture'},active:tab.id,tabs:[tab],aiOpen:false};
    const h = await setup(t,null,{getState:()=>initial.wait});
    const panel = h.el('ai-sidebar'), toggle = h.el('ai-set-site');
    const sheet = h.el('ai-settings-sheet'), label = h.el('ai-set-site-host');
    const notify = h.events.get('dex:ai-site-updated');
    let off = false;
    h.control.siteGet = () => ({host,off});
    if (order.startsWith('direct')) {
      initial.resolve(closed); await tick();
      h.events.get('dex:ai-open')();
    } else {
      h.events.get('dex:state')({...closed,aiOpen:true});
    }
    h.el('ai-more').click();
    h.el('ai-more-menu').querySelector('[data-sheet="settings"]').click();
    await until(()=>!panel.hidden && !sheet.hidden && toggle.checked && !toggle.disabled);
    if (order.startsWith('late')) initial.resolve(closed);
    await tick();
    assert.equal(label.textContent,host);
    assert.equal(panel.hidden,false,'the closed snapshot is older than the mounted sidebar');
    toggle.focus();
    let before = h.forKey('dex:ai-site-get').length;
    off = true;
    notify();
    assert.equal(h.forKey('dex:ai-site-get').length,before+1,'a mounted sidebar must fetch despite a cached closed flag');
    await until(()=>!toggle.checked);
    assert.equal(toggle.ownerDocument.activeElement,toggle);
    assert.equal(label.textContent,host);
    assert.equal(sheet.hidden,false);
    h.events.get('dex:ai-close')();
    assert.equal(panel.hidden,true);
    before = h.forKey('dex:ai-site-get').length;
    off = false;
    notify();
    await tick();
    assert.equal(h.forKey('dex:ai-site-get').length,before,'a hidden sidebar must not fetch from the notification');
    h.events.get('dex:ai-open')();
    await until(()=>toggle.checked && !toggle.disabled);
    assert.equal(h.forKey('dex:ai-site-set').length,0);
    assert.equal(h.forKey('dex:ai-read-page').length,0);
    assert.equal(h.forKey('dex:ai-send').length,0);
  });
}

test('an older send-time status cannot reopen setup after a connected catalogue paints', async t=>{
  const h=await setup(t,null,{getState:()=>({account:{id:'fixture'}})});
  const pending=defer(), ready={hasKey:true,warm:true,modelsLoaded:true,allModels:['fixture-model'],model:'fixture-model'};
  let requests=0;
  h.control.status=()=>++requests===1?pending.wait:ready;
  h.control.send=()=>({ok:true,text:'Reply with a settled catalogue.'});
  h.el('ai-input').value='A chat message while the catalogue is loading';
  h.enter();
  await until(()=>requests===1);
  h.events.get('dex:ai-key-changed')();
  await until(()=>h.el('ai-model-wrap').hidden===false);
  assert.equal(h.el('ai-setup').hidden,true);
  pending.resolve({hasKey:true,warm:false,modelsLoaded:false,allModels:[]});
  await until(()=>h.el('ai-messages').textContent.includes('Reply with a settled catalogue.'));
  await until(()=>h.el('ai-send').getAttribute('aria-label')==='Send');
  assert.equal(h.el('ai-setup').hidden,true);
  assert.equal(h.el('ai-model-wrap').hidden,false);
  assert.equal(h.el('ai-effort-wrap').hidden,false);
  assert.equal(h.forKey('dex:ai-send').length,1);
});

test('a first provider reply reconciles the catalogue once when its initial status was loading',async t=>{
  const h=await setup(t);
  const ready={hasKey:true,warm:true,modelsLoaded:true,allModels:['fixture-model'],model:'fixture-model'};
  let requests=0;
  h.control.status=()=>++requests===1?{hasKey:true,warm:true,modelsLoaded:false,allModels:[]}:ready;
  h.events.get('dex:state')({account:{id:'fixture'},aiOpen:true});
  await until(()=>!h.el('ai-setup').hidden && h.el('ai-keywarn').hidden);
  h.el('ai-input').value='Ask while the catalogue loads';
  h.enter();
  await until(()=>h.el('ai-messages').textContent.includes('Fixture reply.'));
  await until(()=>h.el('ai-model-wrap').hidden===false);
  assert.equal(h.el('ai-setup').hidden,true);
  assert.equal(h.el('ai-effort-wrap').hidden,false);
  assert.equal(requests,2);
  assert.equal(h.forKey('dex:ai-send').length,1);
});

test('without a key or with an empty loaded catalogue setup still offers a recovery path',async t=>{
  const h=await setup(t);
  h.control.status=()=>({hasKey:false,modelsLoaded:false,allModels:[]});
  h.events.get('dex:state')({account:{id:'fixture'},aiOpen:true});
  await until(()=>!h.el('ai-setup').hidden && !h.el('ai-keywarn').hidden);
  assert.equal(h.el('ai-model-wrap').hidden,true);
  assert.equal(h.el('ai-effort-wrap').hidden,true);
  h.control.status=()=>({hasKey:true,modelsLoaded:true,allModels:[]});
  h.events.get('dex:ai-key-changed')();
  await until(()=>h.el('ai-keywarn').hidden);
  assert.equal(h.el('ai-setup').hidden,false);
  assert.equal(h.el('ai-model-wrap').hidden,true);
  assert.equal(h.el('ai-effort-wrap').hidden,true);
});

test('approval details replace prior copy and yes/no hides only the unused textbox', async t=>{
  const h=await setup(t), outcomes=[defer(),defer()], agentOutcome=defer();
  h.events.get('dex:ai-open')();
  await tick();
  const card=h.el('ai-ask'), field=h.el('ai-ask-text'), input=h.el('ai-input');
  const doc=card.ownerDocument, w=doc.defaultView;
  // Read the actual rules for this field; JSDOM does not load linked CSS.
  const css=fs.readFileSync(path.join(dir,'shell.css'),'utf8');
  const style=doc.createElement('style');
  style.textContent=[...css.matchAll(/^\.ai-ask-text[^{}]*\{[^{}]*\}/gm)].map(m=>m[0]).join('\n');
  assert.ok(style.textContent);
  doc.head.append(style);
  h.control.send=async args=>{
    const i=h.forKey('dex:ai-send').length-1;
    h.events.get('dex:ai-skill')({type:'skill-ask',reqId:args.reqId,id:'fixture-'+i,tier:2,
      skill:i?'control_pomodoro':'manage_tasks',what:i?'Reset the Focus Timer?':'Add task: pack reeds?',
      desc:i?'This affects the shared Focus Timer.':'Due 2027-04-04 at 02:30, first occurrence (UTC+11:00).'});
    await outcomes[i].wait;
    return {ok:true,text:'Fixture reply.'};
  };
  const send=text=>{input.value=text;h.enter();};
  const description=()=>card.getAttribute('aria-describedby')?.split(/\s+/).map(id=>h.el(id)?.textContent).join(' ') || '';
  const yes=h.el('ai-ask-yes'), no=h.el('ai-ask-no');
  send('Add this fixture task');
  await until(()=>!card.hidden);
  assert.equal(doc.activeElement,yes);
  assert.equal(w.getComputedStyle(field).display,'none');
  assert.match(description(),/first occurrence \(UTC\+11:00\)/);
  no.click();
  assert.equal(card.hasAttribute('aria-describedby'),false);
  outcomes[0].resolve();
  await until(()=>h.el('ai-send').getAttribute('aria-label')==='Send');
  send('Reset this fixture timer');
  await until(()=>!card.hidden);
  assert.equal(w.getComputedStyle(field).display,'none');
  assert.match(description(),/shared Focus Timer/);
  assert.doesNotMatch(description(),/due|02:30|UTC|reeds/i);
  no.click();
  outcomes[1].resolve();
  await until(()=>h.el('ai-send').getAttribute('aria-label')==='Send');

  // Exercise the shipped Agent question renderer with inert IPC events.
  h.control.agentPrefs=()=>({agent:true});
  h.control.agentRun=async()=>{
    const event=h.events.get('dex:agent-event');
    event({type:'start',runId:'fixture-run'});
    event({type:'ask',input:true,runId:'fixture-run',askId:'fixture-question',what:'What is the fixture answer?',why:'Fixture question.'});
    await agentOutcome.wait;
    return {ok:true,text:'Fixture agent reply.'};
  };
  h.events.get('dex:ai-open')();
  await tick();
  send('Ask the fictional question');
  await until(()=>!card.hidden && !field.hidden);
  assert.equal(w.getComputedStyle(field).display,'block');
  assert.equal(doc.activeElement,field);
  assert.equal(field.getAttribute('aria-label'),'What is the fixture answer?');
  assert.equal(h.el('ai-ask-desc').textContent,'');
  assert.match(description(),/Fixture question/);
  assert.doesNotMatch(description(),/Focus Timer|reeds|UTC/);
  field.value='synthetic answer';
  field.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
  assert.deepEqual(h.forKey('dex:ai-agent-answer').at(-1).args,
    {runId:'fixture-run',askId:'fixture-question',ok:true,text:'synthetic answer'});
  h.events.get('dex:agent-event')({
    type:'ask',input:true,runId:'fixture-run',askId:'fixture-skip',what:'Another fixture question?',
  });
  field.value='draft that should stay local';
  no.click();
  no.click();
  assert.equal(h.forKey('dex:ai-agent-answer').length,2);
  assert.deepEqual(h.forKey('dex:ai-agent-answer').at(-1).args,
    {runId:'fixture-run',askId:'fixture-skip',ok:false,text:''});
  assert.equal(field.value,'');
  assert.equal(doc.activeElement,input);
  agentOutcome.resolve();
  await until(()=>card.hidden && !card.hasAttribute('aria-describedby'));
});

test('Tasks completion uses the verified matching reply even without live events', async t => {
  const h = await setup(t);
  h.control.send = args => ({
    ok:true, reqId:args.reqId, text:'Task created.', model:'dexi-local',
    nativeStep:{name:'manage_tasks',ok:true},
  });
  h.el('ai-input').value = 'Create the fixture task.';
  h.enter();
  await until(() => h.el('ai-messages').querySelector('.ai-step.is-ok'));
  const row = h.el('ai-messages').querySelector('.ai-step.is-ok');
  assert.equal(row.querySelector('summary').getAttribute('aria-label'),'Run Use Dexerion Tasks — Completed');
  assert.ok(row.querySelector('.ai-step-mark'));
  const steps = h.chats.get('chat-1').messages.find(m=>m.role==='model').steps;
  assert.deepEqual(steps.map(({name,status})=>[name,status]),[['manage_tasks','ok']]);
});

test('a main-owned result replaces a running Tasks row, not a failure with a tick', async t => {
  const h = await setup(t);
  h.control.send = args => {
    h.events.get('dex:ai-skill')({reqId:args.reqId,type:'skill-run',skill:'manage_tasks',label:'Use Dexerion Tasks'});
    return {ok:true,reqId:args.reqId,text:'No task was written.',nativeStep:{name:'manage_tasks',ok:false}};
  };
  h.el('ai-input').value = 'Create the fixture task.';
  h.enter();
  await until(() => h.el('ai-messages').querySelector('.ai-step.is-bad'));
  assert.equal(h.el('ai-messages').querySelectorAll('.ai-step').length,1);
  assert.equal(h.el('ai-messages').querySelectorAll('.ai-step.is-ok').length,0);
  const label = h.el('ai-messages').querySelector('.ai-step summary').getAttribute('aria-label');
  assert.equal(label,'Run Use Dexerion Tasks — Failed');
});

test('a Tasks result from a mismatched reply cannot create a step', async t => {
  const h = await setup(t);
  h.control.send = () => ({ok:true,reqId:'earlier',text:'Ordinary reply.',nativeStep:{name:'manage_tasks',ok:true}});
  h.el('ai-input').value = 'Hello.';
  h.enter();
  await until(() => h.el('ai-messages').textContent.includes('Ordinary reply.'));
  assert.equal(h.el('ai-messages').querySelectorAll('.ai-step').length,0);
});

for (const mode of ['saved', 'cancelled', 'rejected', 'append rejected', 'completed', 'failed', 'completed unsaved', 'failed unsaved']) {
  test('Agent checklist settles only its own run: ' + mode, async t => {
    const h = await setup(t), reply = defer();
    const messages = h.el('ai-messages'), event = h.events.get('dex:agent-event');
    const send = text => { h.el('ai-input').value = text; h.enter(); };
    const plan = { goal: 'Fixture plan', steps: [
      { id:'a', text:'First item', status:'done' },
      { id:'b', text:'Second item', status:'doing' },
      { id:'c', text:'Third item', status:'failed' },
    ] };
    const step = { n:1, what:'Fixture action', status:'live' };
    const start = runId => {
      event({type:'start', runId});
      event({type:'plan', runId, plan:structuredClone(plan)});
      event({type:'step', runId, step:{...step}});
    };
    const finalStatus = mode.startsWith('completed') ? 'done' : mode.startsWith('failed') ? 'failed' : 'doing';
    const terminal = structuredClone(plan);
    terminal.steps[1].status = finalStatus;
    const action = {...step, status: finalStatus === 'done' ? 'ok' : finalStatus === 'failed' ? 'bad' : 'live'};
    h.control.agentPrefs = () => ({agent:true});
    h.events.get('dex:ai-open')();
    await tick();
    h.control.agentRun = async ({reqId}) => {
      start('first');
      await reply.wait;
      if (mode === 'rejected') throw Error('Fixture run rejected');
      if (mode !== 'append rejected') event({type:'end', runId:'first', halted:mode === 'cancelled'});
      return {ok:true, reqId, text:'Fixture result', plan:terminal, steps:[action],
        partial:mode === 'cancelled', halted:mode === 'cancelled'};
    };
    if (mode === 'append rejected' || mode.endsWith('unsaved')) h.control.append = ({message}) => {
      if (message.role === 'model') throw Error('Fixture append rejected');
    };
    send('Fixture plan');
    await until(() => messages.querySelector('.ai-plan-step.is-doing'));
    assert.equal(messages.querySelector('.is-doing .ai-step-dot').title, 'Running');
    if (mode === 'cancelled') {
      h.el('ai-send').click();
      assert.equal(h.forKey('dex:ai-agent-stop').at(-1).args, 'first');
    }
    reply.resolve();
    await until(() => /Fixture (result|run rejected|append rejected)/.test(messages.textContent));
    await tick();
    const check = () => {
      const expected = finalStatus === 'done' ? 'Completed' : finalStatus === 'failed' ? 'Failed' : 'Completion not confirmed';
      assert.equal(messages.querySelector('.ai-plan-count').textContent, finalStatus === 'done' ? '2/3' : '1/3');
      assert.equal(messages.querySelectorAll('.ai-plan-step.is-doing, .ai-step.is-live').length, 0);
      assert.deepEqual([...messages.querySelectorAll('.ai-plan-step .ai-step-dot')].map(dot => dot.getAttribute('aria-label')),
        ['Completed', expected, 'Failed']);
      assert.equal(messages.querySelector('.ai-step .ai-step-dot').title, expected);
      assert.ok(messages.querySelector('.ai-plan-step.is-done .ai-step-mark'));
    };
    check();
    if (mode !== 'saved') return;
    assert.equal(h.chats.get('chat-1').messages.at(-1).plan.steps[1].status, 'doing');
    const previous = messages.querySelector('.ai-plan');
    h.el('ai-history').click();
    h.el('ai-chat-sheet').querySelector('[data-id="chat-1"] .chat-main').click();
    await until(() => !previous.isConnected && messages.querySelector('.ai-plan'));
    check();

    const second = defer();
    h.control.agentRun = async () => { start('second'); return second.wait; };
    send('Next fixture');
    await until(() => messages.querySelector('.ai-plan-step.is-doing'));
    event({type:'end', runId:'first'});
    assert.equal(messages.querySelectorAll('.ai-plan-step.is-doing').length, 1);
    assert.equal(messages.querySelectorAll('.ai-step.is-live').length, 1);
    event({type:'end', runId:'second'});
    assert.equal(messages.querySelectorAll('.ai-plan-step.is-doing, .ai-step.is-live').length, 0);
    second.resolve({ok:false, error:'Second fixture ended'});
    await tick();
  });
}

test('closing Dexi defers chat paint, catches up once, and keeps stopped partial text', async t => {
  const clock = composerClock([50]), h = await setup(t, clock), reply = defer();
  const panel = h.el('ai-sidebar'), input = h.el('ai-input');
  const w = input.ownerDocument.defaultView, paints = [];
  w.DexMarkdown = { render(node, text) {
    if (text.startsWith('Stream fixture:')) paints.push([panel.hidden, text]);
    node.textContent = text;
  } };
  h.control.send = () => reply.wait;
  h.events.get('dex:ai-open')();
  input.value = 'Fictional streaming reply';
  h.enter();
  await until(() => h.forKey('dex:ai-send').length === 1);
  const { reqId } = h.forKey('dex:ai-send')[0].args;
  const chunk = full => h.events.get('dex:ai-chunk')({ reqId, full });

  chunk('Stream fixture: visible');
  clock.advance(50);
  assert.deepEqual(paints, [[false, 'Stream fixture: visible']]);
  chunk('Stream fixture: queued paint');
  h.el('ai-sidebar-close').click();
  chunk('Stream fixture: hidden latest');
  clock.advance(100);
  assert.equal(panel.hidden, true);
  assert.deepEqual(paints, [[false, 'Stream fixture: visible']], 'closed ordinary chat must not repaint');

  h.events.get('dex:ai-open')();
  h.events.get('dex:ai-open')();
  clock.advance(50);
  assert.equal(input.ownerDocument.activeElement, input);
  assert.deepEqual(paints, [[false, 'Stream fixture: visible'], [false, 'Stream fixture: hidden latest']]);

  h.el('ai-send').click();
  assert.equal(h.forKey('dex:ai-stop').at(-1).args, reqId);
  h.el('ai-sidebar-close').click();
  chunk('Stream fixture: stopped partial');
  clock.advance(50);
  reply.resolve({ cancelled: true });
  await until(() => h.el('ai-send').getAttribute('aria-label') === 'Send');
  assert.match(h.el('ai-messages').textContent, /Stream fixture: stopped partial/);
  assert.deepEqual(paints, [
    [false, 'Stream fixture: visible'],
    [false, 'Stream fixture: hidden latest'],
    [true, 'Stream fixture: stopped partial'],
  ]);
  assert.equal(h.forKey('dex:ai-chat-append').filter(c => c.args.message.role === 'model').length, 0);
  h.events.get('dex:ai-open')();
  clock.advance(50);
  assert.equal(paints.length, 3, 'terminal Stop must consume partial text without replay on reopen');
});

test('the closed chat paint gate does not change Agent intermediate scrolling or its terminal reply', async t => {
  const clock = composerClock([50]), h = await setup(t, clock), reply = defer();
  const messages = h.el('ai-messages');
  let scrollWrites = 0;
  Object.defineProperty(messages, 'scrollTop', {
    configurable: true,
    get: () => 0,
    set: () => { scrollWrites++; },
  });
  h.control.agentPrefs = () => ({ agent: true });
  h.control.agentRun = async () => {
    h.events.get('dex:agent-event')({ type: 'start', runId: 'fixture-stream-agent' });
    await reply.wait;
    return { ok: true, text: 'Fixture final Agent response.' };
  };
  h.events.get('dex:ai-open')();
  await tick();
  h.el('ai-input').value = 'Fictional Agent turn';
  h.enter();
  await until(() => h.forKey('dex:ai-agent-run').length === 1);
  const { reqId } = h.forKey('dex:ai-agent-run')[0].args;
  const chunk = () => h.events.get('dex:ai-chunk')({ reqId, full: 'Agent intermediate, not a reply.' });
  for (const hidden of [false, true]) {
    if (hidden) h.el('ai-sidebar-close').click();
    const before = scrollWrites;
    chunk();
    clock.advance(50);
    assert.equal(scrollWrites, before + 1);
    assert.doesNotMatch(messages.textContent, /Agent intermediate/);
  }
  reply.resolve();
  await until(() => messages.textContent.includes('Fixture final Agent response.'));
  assert.equal(h.forKey('dex:ai-chat-append').filter(c => c.args.message.role === 'model').length, 1);
});
