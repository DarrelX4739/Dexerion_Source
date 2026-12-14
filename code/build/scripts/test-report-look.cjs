'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

async function viewer(t) {
  const read = file => fs.readFileSync(path.join(__dirname, '../../code', file), 'utf8');
  const { window: w } = new JSDOM(read('src/renderer/pages/report.html'), {
    runScripts: 'outside-only', pretendToBeVisual: true, url: 'https://fixture.test/?chat=c&i=0&b=1',
  });
  t.after(() => w.close());
  const d = w.document, el = id => d.getElementById(id);
  w.scrollY = 120;
  w.scrollTo = (_, y) => { w.scrollY = y; };
  const original = { kind: 'report', title: 'Fixture', blocks: [], theme: 'clean',
    paper: 'paper', pattern: 'solid', font: 'neutral' };
  const message = { id: 'm', artifact: { ...original } }, calls = [], exports = [];
  const io = { reads: 0, copies: 0 };
  Object.defineProperty(w.navigator, 'clipboard', { value: { writeText: async () => io.copies++ } });
  w.dexerion = { invoke(name, data) {
    if (name === 'dex:ai-chat-open' && io.reads++) return Promise.resolve(io.chat);
    if (name === 'dex:ai-chat-open') return Promise.resolve({ id: 'c', messages: [message] });
    if (name === 'dex:ai-artifact-look') return new Promise((resolve, reject) => {
      calls.push({ data: structuredClone(data), resolve, reject });
    });
    if (name === 'dex:ai-report-edit') {
      return Promise.resolve({ ok: true, artifact: { ...message.artifact, title: 'Edited' } });
    }
    if (name === 'dex:ai-report-export') {
      exports.push(structuredClone(data.artifact));
      return Promise.resolve({ canceled: true });
    }
    throw Error(name);
  } };
  for (const asset of ['preview-menu', 'ai-markdown', 'ai-artifacts', 'report-editor']) {
    w.eval(read('assets/' + asset + '.js'));
  }
  // The shipped asset lacks the Copy formatter. Observe its input at the boundary.
  w.DexArtifacts = { ...w.DexArtifacts, artifactHtml: art => { io.theme = art.theme; return 'fixture'; } };
  await w.eval(d.querySelector('script:not([src])').textContent);
  const choose = (id, value) => {
    el(id).value = value;
    el(id).dispatchEvent(new w.Event('change'));
  };
  async function answer(value) {
    const call = calls.at(-1);
    if (value instanceof Error) call.reject(value);
    else call.resolve(value);
    await new Promise(setImmediate);
  }
  const accept = patch => answer({ ok: true, artifact: { ...original, ...patch } });
  return { io, w, d, el, message, calls, exports, choose, answer, accept,
    body: () => d.querySelector('.dxa-report').dataset };
}

test('different fields preview immediately and rebase on canonical replies', async t => {
  const { el, message, calls, choose, accept, body, exports, io } = await viewer(t);
  choose('theme', 'brief');
  choose('font', 'typewriter');
  assert.deepEqual(calls.map(c => c.data), [{ chatId: 'c', index: 0, look: { theme: 'brief' } }]);
  assert.equal(body().font, 'typewriter');
  for (const id of ['btnCopy', 'btnExportHtml', 'btnExportPdf', 'btnExportMd', 'btnEditReport']) {
    el(id).click();
    assert.match(el('copyStatus').textContent, /try again/i);
  }
  assert.equal(exports.length + io.copies, 0);
  assert.equal(el('reportEditTools').hidden, true);
  message.artifact.annotations = [];
  await accept({ theme: 'modern', pattern: 'hatch' });
  assert.deepEqual(calls[1].data.look, { font: 'typewriter' });
  assert.equal(el('theme').value, 'modern');
  assert.equal(body().pattern, 'hatch');
  assert.equal(body().font, 'typewriter');
  await accept({ theme: 'modern', pattern: 'hatch', font: 'editorial' });
  assert.equal(el('font').value, 'editorial');
  assert.equal(body().font, 'editorial');
  assert.deepEqual(message.artifact.annotations, []);
  assert.equal(exports.length + io.copies, 0);
  el('btnCopy').click();
  el('btnExportHtml').click();
  assert.equal(io.copies, 1);
  assert.equal(io.theme, 'modern');
  assert.deepEqual(exports[0], message.artifact);
});

test('same field refusal, newer success, current failure and deliberate retry', async t => {
  const { choose, answer, accept, body, calls, el } = await viewer(t);
  choose('theme', 'brief');
  choose('theme', 'modern');
  await answer(new Error('/private/path'));
  assert.equal(body().theme, 'modern');
  assert.deepEqual(calls[1].data.look, { theme: 'modern' });
  await accept({ theme: 'modern' });
  choose('font', 'editorial');
  await answer({ ok: false });
  assert.equal(body().theme, 'modern');
  assert.equal(body().font, 'neutral');
  assert.match(el('lookHint').textContent, /^Could not confirm/);
  assert.equal(calls.length, 3);
  choose('font', 'editorial');
  await accept({ theme: 'modern', font: 'editorial' });
  assert.equal(body().font, 'editorial');
  assert.equal(el('lookHint').textContent, 'Style is saved with the report');
});

test('two failures cannot resurrect a preview or claim success', async t => {
  const { choose, answer, body, el } = await viewer(t);
  choose('theme', 'brief');
  choose('font', 'editorial');
  await answer({ ok: false });
  await answer({ ok: true, artifact: { kind: 'report' } });
  assert.equal(body().theme, 'clean');
  assert.equal(body().font, 'neutral');
  assert.doesNotMatch(el('lookHint').textContent, /saved|reverted/);
});

for (const state of ['missing', 'replacement', 'closed']) {
  test(state + ' report invalidates pending replies and queued requests', async t => {
    const { w, el, message, choose, calls, answer, accept } = await viewer(t);
    choose('theme', 'brief');
    choose('font', 'editorial');
    const before = el('wrap').firstChild;
    if (state === 'missing') delete message.artifact;
    if (state === 'replacement') message.artifact = { ...message.artifact, title: 'Other' };
    if (state === 'closed') w.dispatchEvent(new w.Event('pagehide'));
    if (state === 'replacement') await accept({ theme: 'brief' });
    else await answer(new Error('/private/path'));
    assert.equal(calls.length, 1);
    assert.equal(el('wrap').firstChild, before);
    assert.equal(message.artifact?.theme, state === 'missing' ? undefined : 'clean');
    assert.equal(el('lookHint').textContent, 'Saving style…');
  });
}

test('paper picker, focus, reader position and active draft survive replies', async t => {
  const { w, d, el, calls, accept, body, choose } = await viewer(t);
  const trigger = el('paperTrigger');
  trigger.click();
  assert.equal(d.activeElement.dataset.paper, 'paper');
  d.activeElement.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(d.activeElement, trigger);
  trigger.click();
  el('papers').querySelector('[data-paper="blue"]').click();
  assert.deepEqual(calls[0].data.look, { paper: 'blue' });
  await accept({ paper: 'blue' });
  assert.equal(d.activeElement, trigger);
  assert.equal(el('papers').hidden, true);
  assert.equal(trigger.dataset.paper, 'blue');
  assert.equal(w.scrollY, 120);
  assert.equal(w.location.search, '?chat=c&i=0&b=1');
  choose('theme', 'brief');
  el('btnEditReport').click();
  assert.equal(el('reportEditTools').hidden, true);
  await accept({ paper: 'blue', theme: 'brief' });
  el('btnEditReport').click();
  const title = d.querySelector('.dxa-report-title');
  title.textContent = 'Local draft';
  choose('theme', 'modern');
  assert.equal(calls.length, 2);
  assert.ok(title.isConnected);
  assert.equal(title.textContent, 'Local draft');
  el('cancelReportEdit').click();
  assert.equal(body().theme, 'brief');
  assert.equal(d.querySelector('.dxa-report-title').textContent, 'Fixture');
});

test('burst keeps the latest unsent choice per field in last selection order', async t => {
  const { choose, accept, calls, body } = await viewer(t);
  choose('theme', 'brief');
  for (let i = 0; i < 32; i++) choose('theme', i % 2 ? 'minimal' : 'academic');
  choose('font', 'typewriter');
  choose('theme', 'modern');
  assert.equal(calls.length, 1);
  await accept({ theme: 'brief' });
  assert.deepEqual(calls[1].data.look, { font: 'typewriter' });
  assert.equal(body().theme, 'modern');
  await accept({ theme: 'brief', font: 'typewriter' });
  assert.deepEqual(calls[2].data.look, { theme: 'modern' });
  await accept({ theme: 'modern', font: 'typewriter' });
  assert.equal(calls.length, 3);
});

for (const mode of ['early', 'late', 'refusal', 'wrong message', 'wrong chat', 'read error']) {
  test('persisted restoration: ' + mode, async t => {
    const { w, io, message, choose, calls, answer, accept, el, body, exports } = await viewer(t);
    const page = type => w.dispatchEvent(new w.PageTransitionEvent(type, { persisted: true }));
    choose('theme', 'brief');
    choose('font', 'typewriter');
    page('pagehide');
    io.chat = { id: mode === 'wrong chat' ? 'other' : 'c', messages: [{
      id: mode === 'wrong message' ? 'other' : 'm',
      artifact: { ...message.artifact, theme: mode === 'refusal' ? 'clean' : 'modern' },
    }] };
    if (mode === 'read error') io.chat = { then: (_, reject) => reject(Error('/private/path')) };
    if (mode === 'late') {
      page('pageshow');
      choose('theme', 'minimal');
      el('btnExportPdf').click();
      assert.equal(exports.length, 0);
      assert.equal(io.reads, 1);
      assert.equal(body().theme, 'clean');
    }
    if (mode === 'refusal') await answer(new Error('/private/path'));
    else await accept({ theme: 'modern' });
    if (mode !== 'late') page('pageshow');
    await new Promise(setImmediate);
    assert.equal(io.reads, 2);
    assert.equal(calls.length, 1);
    assert.equal(body().font, 'neutral');
    assert.equal(w.scrollY, 120);
    const ok = mode === 'early' || mode === 'late';
    assert.equal(body().theme, ok ? 'modern' : 'clean');
    if (!ok) assert.doesNotMatch(el('lookHint').textContent, /saved|private|reverted/i);
    choose('theme', 'brief');
    assert.equal(calls.length, ok || mode === 'refusal' ? 2 : 1);
  });
}

test('settled edit replacement keeps output usable', async t => {
  const { choose, accept, el, d, exports } = await viewer(t);
  choose('theme', 'brief');
  await accept({ theme: 'brief' });
  el('btnEditReport').click();
  d.querySelector('.dxa-report-title').textContent = 'Edited';
  el('saveReportEdit').click();
  await new Promise(setImmediate);
  el('btnExportPdf').click();
  assert.equal(exports[0].title, 'Edited');
  assert.equal(exports[0].theme, 'brief');
});
