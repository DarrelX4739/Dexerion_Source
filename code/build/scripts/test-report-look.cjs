'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const { normalizeArtifact, normalizeAnnotation } = require('../../code/src/main/ai-artifacts');
const { artifactHtml } = require('../../code/src/main/ai-artifact-html');
const tick = () => new Promise(setImmediate);

function serialize(artifact) {
  const checked = normalizeArtifact(artifact);
  if (!checked.ok) return checked;
  return { ok: true, kind: checked.artifact.kind, html: artifactHtml(checked.artifact) };
}

async function viewer(t, chatId = 'c', annotations = [], options = {}) {
  const read = file => fs.readFileSync(path.join(__dirname, '../../code', file), 'utf8');
  const { window: w } = new JSDOM(read('src/renderer/pages/report.html'), {
    runScripts: 'outside-only', pretendToBeVisual: true, url: options.url || 'https://fixture.test/?chat=c&i=0&b=1',
  });
  t.after(() => w.close());
  const d = w.document, el = id => d.getElementById(id);
  w.scrollY = 120;
  w.scrollTo = (_, y) => { w.scrollY = y; };
  const original = { kind: 'report', title: 'Fixture', blocks: [{ type: 'paragraph', text: 'A & <sample> **bold**' }], theme: 'clean',
    paper: 'paper', pattern: 'solid', font: 'neutral' };
  const message = { id: 'm', artifact: { ...original, annotations } }, calls = [], exports = [];
  const io = { reads: 0, writes: [], requests: [], formats: [], serialize };
  Object.defineProperty(w.navigator, 'clipboard', { value: { writeText: async html => io.writes.push(html) } });
  w.dexerion = { invoke(name, data) {
    if (name === 'dex:ai-chat-open' && io.reads++) return Promise.resolve(io.chat);
    if (name === 'dex:ai-chats-list') return Promise.resolve([{ id: 'c' }]);
    if (name === 'dex:ai-chat-open') return Promise.resolve(options.missingChat ? null : { id: chatId, messages: options.messages || [message] });
    if (name === 'dex:ai-artifact-html') {
      const artifact = structuredClone(data.artifact);
      io.requests.push(artifact);
      return Promise.resolve(io.serialize(artifact));
    }
    if (name === 'dex:ai-artifact-look' || name === 'dex:ai-artifact-patch') return new Promise((resolve, reject) => {
      calls.push({ data: structuredClone(data), resolve, reject });
    });
    if (name === 'dex:ai-report-edit') {
      if (io.edit) return io.edit(data);
      return Promise.resolve({ ok: true, artifact: { ...message.artifact, title: 'Edited' } });
    }
    if (name === 'dex:ai-report-export') {
      io.formats.push([data.format, data.html, data.markdown]);
      exports.push(structuredClone(data.artifact));
      return Promise.resolve({ canceled: true });
    }
    throw Error(name);
  } };
  for (const asset of ['preview-menu', 'ai-markdown', 'ai-artifacts', 'report-editor']) {
    w.eval(read('assets/' + asset + '.js'));
  }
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
  assert.equal(exports.length + io.writes.length, 0);
  assert.equal(io.requests.length, 0);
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
  assert.equal(exports.length + io.writes.length, 0);
  el('btnCopy').click();
  el('btnExportHtml').click();
  await tick();
  assert.equal(io.requests.length, 1);
  assert.equal(io.requests[0].theme, 'modern');
  assert.equal(io.requests[0].font, 'editorial');
  assert.equal(io.requests[0].pattern, 'hatch');
  assert.deepEqual(io.writes, [serialize(message.artifact).html]);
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

test('Copy writes standalone HTML source only, preserving focus and position', async t => {
  const { w, d, io, el, message } = await viewer(t);
  const copy = el('btnCopy');
  Object.assign(message.artifact, { settings: 'private', annotations: [{ note: 'private' }],
    dynamicData: [{ query: 'private' }], html: 'private' });
  el('btnEditReport').click();
  d.querySelector('.dxa-report-title').textContent = 'private draft';
  copy.click();
  el('cancelReportEdit').click();
  copy.focus();
  assert.equal(io.requests.length, 0);
  // Native keyboard activation delivers a click with detail zero.
  copy.dispatchEvent(new w.MouseEvent('click', { bubbles: true, detail: 0 }));
  await tick();
  assert.equal(d.activeElement, copy);
  assert.equal(w.scrollY, 120);
  assert.equal(w.location.search, '?chat=c&i=0&b=1');
  assert.equal(io.writes.length, 1);
  assert.match(io.writes[0], /^<!doctype html>[\s\S]*<style>[\s\S]*<h1>Fixture<\/h1>/);
  assert.match(io.writes[0], /A &amp; &lt;sample&gt; <strong>bold<\/strong>/);
  assert.doesNotMatch(io.writes[0], /private|<button|<script|<sample>|data-report-edit/);
  assert.doesNotMatch(JSON.stringify(io.requests), /private/);
  assert.equal(el('copyStatus').textContent, 'Copied to clipboard.');
  for (const id of ['btnExportHtml', 'btnExportPdf', 'btnExportMd']) {
    el(id).click();
    await tick();
  }
  assert.deepEqual(io.formats, [['html', '', ''], ['pdf', '', ''],
    ['md', '', w.DexArtifacts.toMarkdown(message.artifact)]]);
  assert.equal(io.writes.length, 1);
});

test('Copy failures stay plain and require explicit retry', async t => {
  const { w, io, el } = await viewer(t);
  const click = () => el('btnCopy').dispatchEvent(new w.MouseEvent('click', { bubbles: true, detail: 1 }));
  const refused = async () => { throw Error('/private/path'); };
  for (const fn of [refused, () => ({ ok: false, error: '/private/path' }),
    () => ({ ok: true, kind: 'site', html: 'wrong' }), () => ({ ok: true, kind: 'report', html: ' ' })]) {
    io.serialize = fn;
    click();
    await tick();
    assert.match(el('copyStatus').textContent, /^Copy not available here\.$|^Could not prepare report HTML\.$/);
    assert.equal(io.writes.length, 0);
  }
  io.serialize = serialize;
  const sink = w.navigator.clipboard;
  const write = sink.writeText;
  let attempts = 0;
  sink.writeText = () => { attempts++; return refused(); };
  click();
  await tick();
  assert.equal(attempts, 1);
  assert.equal(el('copyStatus').textContent, 'Copy not available here.');
  sink.writeText = write;
  click();
  await tick();
  assert.equal(io.writes.length, 1);
  assert.equal(el('copyStatus').textContent, 'Copied to clipboard.');
});

test('Copy rejects a mismatched loaded chat', async t => {
  const { io, el } = await viewer(t, 'other');
  el('btnCopy').click();
  await tick();
  assert.equal(io.requests.length, 0);
});

for (const change of ['id', 'artifact', 'pagehide', 'style', 'editor']) {
  test('Copy drops delayed HTML after ' + change, async t => {
    const { w, io, el, message, choose, accept } = await viewer(t);
    let finish;
    io.serialize = art => new Promise(resolve => { finish = () => resolve(serialize(art)); });
    el('btnCopy').click();
    el('btnCopy').click();
    assert.equal(io.requests.length, 1);
    if (change === 'id') message.id = 'other';
    if (change === 'artifact') message.artifact = { ...message.artifact };
    if (change === 'pagehide') w.dispatchEvent(new w.PageTransitionEvent('pagehide'));
    if (change === 'editor') el('btnEditReport').click();
    if (change === 'style') {
      choose('theme', 'brief');
      await accept({ theme: 'brief' });
    }
    finish();
    await tick();
    assert.equal(io.writes.length, 0);
    assert.doesNotMatch(el('copyStatus').textContent, /copied/i);
  });
}

for (const phase of ['hidden', 'returned', 'writing']) {
  test('Copy visibility change while ' + phase, async t => {
    const { w, d, io, el, choose, accept } = await viewer(t);
    const copy = el('btnCopy');
    copy.focus();
    assert.equal(d.activeElement, copy);
    function visibility(state) {
      Object.defineProperty(d, 'visibilityState', { configurable: true, value: state });
      Object.defineProperty(d, 'hidden', { configurable: true, value: state === 'hidden' });
      d.dispatchEvent(new w.Event('visibilitychange', { bubbles: true }));
    }
    let finish;
    const pending = new Promise(resolve => { finish = resolve; });
    const writing = phase === 'writing';
    if (writing) {
      w.navigator.clipboard.writeText = html => { io.writes.push(html); return pending; };
    } else io.serialize = async art => { await pending; return serialize(art); };
    copy.click();
    await tick();
    assert.equal(io.requests.length, 1);
    assert.equal(io.writes.length, Number(writing));
    visibility('hidden');
    if (phase !== 'hidden') {
      visibility('visible');
      visibility('hidden');
      visibility('visible');
    }
    finish();
    await tick();
    assert.equal(io.writes.length, Number(writing));
    assert.equal(el('copyStatus').textContent, '');
    if (phase === 'hidden') {
      copy.click();
      await tick();
      visibility('visible');
    }
    await tick();
    assert.equal(io.requests.length, 1);
    choose('theme', 'brief');
    copy.click();
    await accept({ theme: 'brief' });
    assert.equal(io.requests.length, 1);
    copy.focus();
    copy.click();
    await tick();
    assert.equal(io.requests.length, 2);
    assert.equal(io.writes.length, Number(writing) + 1);
    assert.equal(el('copyStatus').textContent, 'Copied to clipboard.');
  });
}

async function notes(t, chatId) {
  const v = await viewer(t, chatId, ['A', 'B'].map(id => normalizeAnnotation({
    id, note: id + '-old', quote: 'bold', blockId: '0', offset: 5, at: 1, status: 'resolved',
  })));
  const { d, w, el, calls, accept } = v;
  el('btnAnnotations').click();
  const row = id => d.querySelector('.anno[data-id="' + id + '"]');
  const edit = (id, text, save = true) => {
    row(id).querySelector('[title="Edit this note"]').click();
    const area = row(id).querySelector('textarea');
    area.value = text;
    if (save) row(id).querySelector('.primary').click();
    return area;
  };
  const sent = () => calls.at(-1).data.patch.annotations;
  const confirm = (changes = {}) => accept({
    annotations: sent().map(a => normalizeAnnotation({ ...a, ...changes[a.id] })), theme: 'modern',
  });
  const visibility = state => {
    Object.defineProperty(d, 'visibilityState', { configurable: true, value: state });
    d.dispatchEvent(new w.Event('visibilitychange'));
    return tick();
  };
  return { ...v, row, edit, sent, confirm, visibility };
}

test('notes keep B through A acknowledgement, refusal and visibility retry', async t => {
  const { edit, calls, sent, answer, confirm, visibility, message, row, el, io, exports } = await notes(t);
  edit('A', 'A-new');
  await tick();
  edit('B', 'B-new');
  assert.equal(calls.length, 1);
  assert.equal(sent()[1].note, 'B-old');
  await confirm({ A: { who: 'Canonical' } });
  assert.equal(sent()[0].who, 'Canonical');
  assert.equal(sent()[1].note, 'B-new');
  await answer(new Error('failed'));
  assert.match(el('annoHint').textContent, /retried/);
  assert.equal(calls.length, 2);
  el('btnCopy').click();
  el('btnExportHtml').click();
  await tick();
  await visibility('hidden');
  await visibility('visible');
  assert.equal(calls.length, 3);
  assert.equal(sent()[1].note, 'B-new');
  assert.equal(sent()[0].who, 'Canonical');
  assert.equal(sent()[0].status, 'resolved');
  assert.equal(io.requests[0].annotations, undefined);
  assert.match(serialize(exports[0]).html, /B-new/);
  await confirm();
  await visibility('visible');
  assert.equal(calls.length, 3);
  assert.equal(message.artifact.theme, 'clean');
  assert.equal(message.artifact.annotations[1].note, 'B-new');
  assert.equal(row('B').querySelector('.note').textContent, 'B-new');
  assert.ok(el('annoHint').hidden);
});

test('notes delete survives older edit and failed retry', async t => {
  const { edit, calls, row, sent, answer, confirm, visibility, message } = await notes(t);
  edit('A', boundary);
  await tick();
  const del = row('A').querySelector('[title="Delete this note"]');
  del.click();
  del.click();
  await confirm();
  for (const state of ['hidden', 'visible']) {
    assert.deepEqual(sent().map(a => a.id), ['B']);
    await answer({ ok: false });
    await visibility(state);
  }
  assert.deepEqual(sent().map(a => a.id), ['B']);
  await confirm();
  assert.equal(calls.length, 4);
  assert.equal(row('A'), null);
  assert.equal(message.artifact.annotations.length, 1);
});

test('notes preserve focused typing and live Save binding across canonical success', async t => {
  const { edit, d, w, el, calls, sent, confirm, visibility } = await notes(t);
  edit('A', 'A-new');
  await tick();
  const row = d.querySelector('.anno[data-id="B"]');
  row.querySelector('[title="Scroll to the highlighted text"]').click();
  assert.equal(w.location.search, '?chat=c&i=0&b=0');
  const area = edit('B', 'typing', false);
  area.setSelectionRange(2, 4);
  el('annotationsBody').scrollTop = 37;
  await confirm({ B: { prefix: 'accepted' } });
  await visibility('visible');
  assert.equal(calls.length, 1);
  assert.equal(d.activeElement, area);
  assert.equal(area.value, 'typing');
  assert.equal(area.selectionStart, 2);
  assert.equal(w.scrollY, 120);
  assert.equal(el('annotationsBody').scrollTop, 37);
  assert.equal(w.location.search, '?chat=c&i=0&b=0');
  area.nextSibling.querySelector('.primary').click();
  await tick();
  assert.equal(sent()[1].note, 'typing');
  assert.equal(sent()[1].prefix, 'accepted');
  await confirm();
});

test('notes ignore obsolete failure and reject malformed success', async t => {
  const { edit, el, calls, sent, answer, confirm, visibility } = await notes(t);
  edit('A', 'A-new');
  edit('A', 'later-new');
  await tick();
  assert.equal(sent()[0].note, 'A-new');
  await answer({ ok: false });
  assert.ok(el('annoHint').hidden);
  assert.equal(sent()[0].note, 'later-new');
  await confirm();
  await visibility('visible');
  assert.equal(calls.length, 2);
  edit('B', 'B-new');
  await tick();
  await answer({ ok: true, artifact: { kind: 'report', annotations: [] } });
  assert.match(el('annoHint').textContent, /retried/);
  await visibility('hidden');
  assert.equal(sent()[1].note, 'B-new');
  await confirm();
});

for (const state of ['closed', 'replacement', 'id', 'mismatch']) {
  test('notes stop on ' + state, async t => {
    const { w, edit, calls, message, confirm, visibility } = await notes(t, state === 'mismatch' ? 'other' : 'c');
    edit('A', 'A-new');
    await tick();
    if (state === 'mismatch') return assert.equal(calls.length, 0);
    edit('B', 'B-new');
    if (state === 'closed') w.dispatchEvent(new w.Event('pagehide'));
    if (state === 'replacement') message.artifact = { ...message.artifact, annotations: [] };
    if (state === 'id') message.id = 'other';
    const before = JSON.stringify(message);
    await confirm();
    await visibility('visible');
    assert.equal(calls.length, 1);
    assert.equal(JSON.stringify(message), before);
  });
}

const boundary = 'a'.repeat(1999) + ' b';
for (const action of ['add', 'edit']) {
  test('notes accept trimmed boundary on ' + action + ' without retry', async t => {
    const { edit, w, d, el, sent, confirm, calls, visibility, message, row } = await notes(t);
    if (action === 'add') {
      const range = d.createRange();
      range.selectNodeContents(d.querySelector('[data-block-index] strong').firstChild);
      w.getSelection().removeAllRanges();
      w.getSelection().addRange(range);
      el('annoAdd').click();
      el('annoNote').value = boundary;
      el('annoSave').click();
    } else edit('B', boundary);
    await tick();
    const submitted = sent().at(-1);
    assert.equal(submitted.note, boundary.slice(0, 2000));
    const canonical = normalizeAnnotation(submitted).note;
    assert.equal(canonical.length, 1999);
    const draft = edit('A', 'one\r\ntwo\rthree', false);
    await confirm();
    await visibility('hidden');
    assert.equal(calls.length, 1);
    assert.ok(el('annoHint').hidden);
    assert.equal(message.artifact.annotations.at(-1).note, canonical);
    assert.equal(row(submitted.id).querySelector('.note').textContent, canonical);
    assert.equal(d.activeElement, draft);
    assert.equal(draft.value, 'one\ntwo\nthree');
    draft.nextSibling.querySelector('.primary').click();
    await tick();
    assert.equal(sent()[0].note, draft.value);
    assert.equal(sent().at(-1).note, canonical);
    await confirm();
    assert.ok(el('annoHint').hidden);
  });
}

test('notes apply canonical metadata without replacing newer text or accepting unrelated text', async t => {
  const { edit, sent, confirm, el, visibility, message } = await notes(t);
  edit('A', boundary);
  await tick();
  edit('A', 'newer');
  await confirm({ A: { who: 'Canonical' } });
  assert.equal(sent()[0].note, 'newer');
  assert.equal(sent()[0].who, 'Canonical');
  await confirm({ A: { note: 'unrelated' } });
  assert.match(el('annoHint').textContent, /retried/);
  assert.equal(message.artifact.annotations[0].note, 'newer');
  await visibility('visible');
  assert.equal(sent()[0].note, 'newer');
  await confirm();
});

// Simulate main independently of the viewer's optimistic artifact.
for (const mode of ['accepted', 'refused A', 'refused B', 'cached', 'departed', 'replaced', 'cancel', 'unchanged']) {
  test('notes precede report Save: ' + mode, async t => {
    const { applyReportEdit } = require('../../code/src/main/ai-artifact-edit');
    const { w, d, el, io, message, edit, calls, sent, answer } = await notes(t);
    const stored = structuredClone(message.artifact);
    let saves = 0;
    io.edit = data => {
      saves++;
      return applyReportEdit(structuredClone(stored), data);
    };
    function acceptNotes() {
      stored.annotations = sent().map(normalizeAnnotation);
      return { ok: true, artifact: structuredClone(stored) };
    }
    edit('A', 'A-new');
    await tick();
    const first = mode === 'refused A' ? { ok: false } : acceptNotes();
    edit('B', 'B-new');
    el('btnEditReport').click();
    const title = d.querySelector('.dxa-report-title');
    if (mode !== 'unchanged') title.textContent = mode === 'refused B' ? 'Fixture ' : 'Edited';
    if (mode === 'refused B') d.querySelector('[data-block-index]').textContent = 'Changed passage';
    const save = el('saveReportEdit');
    const selection = w.getSelection();
    selection.setBaseAndExtent(title.firstChild, 1, title.firstChild, 3);
    save.click();
    if (mode === 'accepted') {
      assert.ok(!save.disabled && !el('cancelReportEdit').disabled);
      await Promise.resolve();
      assert.equal(selection.toString(), 'di');
      assert.equal(title.getAttribute('contenteditable'), 'plaintext-only');
      assert.match(el('reportEditMessage').textContent, /Waiting for notes/);
      await new Promise(resolve => setTimeout(resolve, 420));
    }
    await tick();
    assert.equal(saves, 0);
    if (mode === 'unchanged') {
      assert.ok(el('reportEditTools').hidden);
    } else {
      assert.equal(title.getAttribute('contenteditable'), 'plaintext-only');
      assert.ok(!save.disabled && !el('cancelReportEdit').disabled);
      assert.match(el('reportEditMessage').textContent, /Waiting for notes/);
      save.click();
      if (mode === 'accepted') title.textContent = 'Still editing';
      if (mode === 'cancel') el('cancelReportEdit').click();
    }
    if (mode === 'replaced') message.artifact = structuredClone(stored);
    if (mode === 'cached' || mode === 'departed') {
      w.dispatchEvent(new w.PageTransitionEvent('pagehide', { persisted: mode === 'cached' }));
    }
    await answer(first);
    if (mode === 'cached') {
      assert.equal(calls.length, 1);
      w.dispatchEvent(new w.PageTransitionEvent('pageshow', { persisted: true }));
      await tick();
    }
    if (mode === 'departed' || mode === 'replaced') {
      save.click();
      await tick();
      assert.equal(calls.length, 1);
      assert.equal(saves, 0);
      return;
    }
    assert.equal(calls.length, 2);
    assert.equal(saves, 0);
    assert.deepEqual(sent().map(a => a.note), ['A-new', 'B-new']);
    if (mode === 'refused B') {
      await answer({ ok: false });
      assert.equal(saves, 0);
      assert.equal(calls.length, 2);
      assert.equal(title.textContent, 'Fixture ');
      assert.ok(title.isConnected && !save.disabled);
      assert.match(el('reportEditMessage').textContent, /retry/);
      save.click();
      await tick();
      save.click();
      await tick();
      assert.ok(!save.disabled && !el('cancelReportEdit').disabled);
      assert.equal(calls.length, 3);
      assert.equal(sent()[1].note, 'B-new');
    }
    await answer(acceptNotes());
    assert.equal(saves, 0);
    assert.equal(calls.length, mode === 'refused B' ? 3 : 2);
    if (mode === 'cancel' || mode === 'unchanged') {
      assert.ok(el('reportEditTools').hidden);
      assert.equal(d.querySelector('.dxa-report-title').textContent, 'Fixture');
      return;
    }
    assert.match(el('reportEditMessage').textContent, /Notes confirmed/);
    if (mode === 'accepted') assert.equal(title.textContent, 'Still editing');
    title.textContent = 'Edited again';
    save.click();
    await tick();
    assert.equal(saves, 1);
    assert.equal(message.artifact.title, 'Edited again');
    assert.deepEqual(message.artifact.annotations, stored.annotations);
    if (mode === 'refused B') {
      assert.equal(message.artifact.blocks[0].text, 'Changed passage');
      assert.equal(d.querySelector('.anno .badge').textContent, 'Text not found');
    }
  });
}

for (const state of ['pending', 'refused']) {
  for (const change of ['space', 'markup']) {
    test('notes leave normalized no-op alone: ' + state + ' ' + change, async t => {
      const { d, el, edit, calls, answer, io } = await notes(t);
      let saves = 0;
      io.edit = () => { saves++; return { ok: false }; };
      edit('A', 'A-new');
      await tick();
      if (state === 'refused') await answer({ ok: false });
      el('btnEditReport').click();
      if (change === 'space') d.querySelector('.dxa-report-title').textContent += ' ';
      else d.querySelector('[data-block-index] strong').outerHTML = '<b>bold</b>';
      el('saveReportEdit').click();
      await tick();
      assert.equal(saves, 0);
      assert.equal(calls.length, 1);
      assert.ok(el('reportEditTools').hidden);
      assert.equal(el('copyStatus').textContent, 'No changes to save.');
    });
  }
}

for (const [caseName, slot, extras] of [
  ['a missing index', 3, []],
  ['an index now occupied by a Website', 1, [{ id: 'site', artifact: { kind: 'site', title: 'Unrelated site' } }]],
]) {
  test('an explicit Report target fails closed for ' + caseName, async t => {
    const first = { id: 'new-report', artifact: { kind: 'report', title: 'New unrelated report', blocks: [{ type: 'paragraph', text: 'New body' }] } };
    const { d, io } = await viewer(t, 'c', [], {
      url: 'https://fixture.test/?chat=c&i=' + slot,
      messages: [first, ...extras],
    });
    assert.equal(d.querySelector('.err')?.textContent, 'This report is no longer available.');
    assert.equal(d.title, 'Report — Dexerion');
    assert.equal(d.querySelector('.dxa-report'), null);
    assert.equal(io.requests.length, 0);
  });
}

test('Report exact selection, omitted-index discovery, and unavailable chat remain distinct', async t => {
  const messages = [
    { id: 'first', artifact: { kind: 'report', title: 'First report', blocks: [] } },
    { id: 'second', artifact: { kind: 'report', title: 'Selected report', blocks: [] } },
  ];
  for (const [query, title] of [['?chat=c&i=1', 'Selected report'], ['?chat=c', 'First report'], ['', 'First report']]) {
    const { d } = await viewer(t, 'c', [], { url: 'https://fixture.test/' + query, messages });
    assert.equal(d.title, title + ' — Dexerion');
  }
  const { d } = await viewer(t, 'other', [], {
    url: 'https://fixture.test/?chat=c&i=1', messages, missingChat: true,
  });
  assert.match(d.body.textContent, /This report is no longer available\./);
  assert.equal(d.querySelector('.dxa-report'), null);
});
