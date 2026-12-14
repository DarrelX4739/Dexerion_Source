'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '../../code/src/renderer/shell.js'), 'utf8');
const start = source.indexOf('function pomoFmt(');
const end = source.indexOf('function pomoEnsureAudio(', start);
assert.ok(start > 0 && end > start);

function setup() {
  const calls = [];
  let allocations = 0, replacements = 0;
  function node(tag) {
    return {
      tag, attrs: {}, dataset: {}, children: [], style: {},
      contains(target) { return this.children.includes(target); },
      append(...nodes) { this.children.push(...nodes); },
      appendChild(child) { this.children.push(child); },
      setAttribute(name, value) { this.attrs[name] = value; },
      classList: { toggle() {} },
    };
  }
  const nodes = new Map(['#rail-timer', '#rt-phase', '#rt-time', '#rt-fill', '#rt-toggle', '#rt-work', '#rt-break',
    '#rt-sound', '#rt-vol', '#rt-sites', '#rm-start', '#rm-run', '#rm-time', '#rm-toggle', '#rm-sound', '#rm-minutes', '#rm-seconds']
    .map((id) => [id, node('div')]));
  const document = { activeElement: null, createElement(tag) { allocations++; return node(tag); } };
  nodes.get('#rt-sites').replaceChildren = function () {
    replacements++;
    if (this.children.some((row) => row.children.includes(document.activeElement))) document.activeElement = null;
    this.children = [];
  };
  const update = vm.runInNewContext(source.slice(start, end) + '\nupdateTimer;', {
    $: (id) => nodes.get(id),
    window: { dexerion: { invoke(...args) { calls.push(args); return Promise.resolve(); } } },
    document,
    syncPomoAudio: (p, on) => calls.push(['audio', p.running, on]),
  });
  return { update, nodes, document, calls, counts: () => ({ allocations, replacements }) };
}

const timing = (blocklist, overrides = {}) => ({ pomoAudio: true, pomodoro: {
  phase: 'work', workMin: 25, breakMin: 5, running: true, remainMs: 63000,
  sound: 'rain', volume: 45, blocklist, ...overrides,
} });

test('500 ms timer updates still update clocks, controls and audio but do not recreate unchanged site buttons', () => {
  const f = setup();
  const mt = f.nodes.get('#rt-sites');
  const sites = Array.from({ length: 25 }, (_, i) => 'example-' + i + '.test');
  f.update(timing(sites));
  const rows = mt.children;
  const remove = rows[3].children[1];
  f.document.activeElement = remove;
  for (let i = 1; i <= 120; i++) f.update(timing(sites.slice(), { remainMs: 63000 - i * 500 }));
  assert.equal(mt.children, rows);
  assert.equal(f.document.activeElement, remove);
  assert.equal(f.nodes.get('#rt-time').textContent, '00:03');
  assert.equal(f.nodes.get('#rm-time').dataset.reading, '00:03');
  assert.equal(f.nodes.get('#rm-minutes').textContent,'00');
  assert.equal(f.nodes.get('#rm-seconds').textContent,'03');
  assert.equal(f.nodes.get('#rt-toggle').dataset.running, 'true');
  assert.equal(f.nodes.get('#rm-toggle').title, 'Pause focus timer');
  assert.equal(f.nodes.get('#rm-start').hidden, true);
  assert.equal(f.calls.length, 121);
  assert.deepEqual(f.calls.at(-1), ['audio', true, true]);
  assert.deepEqual(f.counts(), { allocations: 75, replacements: 1 });
  remove.onclick();
  assert.deepEqual(f.calls.at(-1), ['dex:pomo-block-remove', 'example-3.test']);
});

test('ordered updates rebuild the correct controls, including empty list and paused/mute state', () => {
  const f = setup();
  const mt = f.nodes.get('#rt-sites');
  f.update(timing([]));
  assert.equal(mt.children[0].textContent, 'Nothing blocked.');
  f.update(timing(['one.test', 'two.test']));
  assert.deepEqual(mt.children.map((n) => n.children[0].textContent), ['one.test', 'two.test']);
  f.update(timing(['two.test', 'one.test'], { running: false, sound: 'off' }));
  assert.deepEqual(mt.children.map((n) => n.children[0].title), ['two.test', 'one.test']);
  assert.equal(f.nodes.get('#rt-phase').textContent, 'Work · paused');
  assert.equal(f.nodes.get('#rt-toggle').dataset.running, 'false');
  assert.equal(f.nodes.get('#rt-toggle').title, 'Resume focus timer');
  assert.equal(f.nodes.get('#rm-sound').title, 'Unmute focus timer sound');
  const remove = mt.children[0].children[1];
  assert.equal(remove.attrs['aria-label'], 'Unblock two.test');
  remove.onclick();
  assert.deepEqual(f.calls.at(-1), ['dex:pomo-block-remove', 'two.test']);
  f.update(timing([]));
  assert.equal(mt.children.length, 1);
  assert.equal(mt.children[0].textContent, 'Nothing blocked.');
});

function addFixture(t, active) {
  const { createRequire } = require('node:module');
  const { createPomodoro } = require('../../code/src/main/pomodoro');
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'pomo-add-'));
  t.after(() => fs.rmSync(root, { recursive:true, force:true }));
  const file = require.resolve('../../code/src/main/profile');
  const local = createRequire(file), mod = { exports:{} };
  const io = Object.create(fs);
  new Function('require', 'module', fs.readFileSync(file, 'utf8'))(
    id => id === 'electron' ? { app:{ getPath:() => root } } : id === 'fs' ? io : local(id), mod);
  const profile = new mod.exports.ProfileStore();
  const settings = path.join(root, 'settings.json');
  fs.writeFileSync(settings, JSON.stringify({ other:42, pomoBlocklist:['saved.test'] }));
  const disk = () => JSON.parse(fs.readFileSync(settings, 'utf8'));
  profile.data.settings.pomoBlocklist = disk().pomoBlocklist;
  const writes = [], events = [];
  profile.saveSoon = () => writes.push('deferred');
  const save = profile.saveSettingsPatch.bind(profile);
  profile.saveSettingsPatch = (patch, options) => {
    writes.push([patch, options, timer.state().blocklist]);
    return save(patch, options);
  };
  const timer = createPomodoro({ profile, onChange:(_, state) => events.push([disk(), state.blocklist]) });
  t.after(() => timer.reset());
  if (active) {
    // Freeze scheduled ticks while Add settles, but keep all change events observable.
    t.mock.timers.enable({ apis:['Date', 'setTimeout'] });
    timer.startSession('work', { blocklist:['session.test'] });
  }
  events.length = 0;
  return { timer, io, profile, disk, writes, events };
}

test('invalid rail input does not schedule a write or emit', async t => {
  const { input, button, messages, calls } = rail(t);
  const { timer, writes, events } = addFixture(t, true);
  input.value = 'bad host';
  button.click();
  calls[0].resolve(timer.addBlock(calls[0].args[1]));
  await settled();
  assert.deepEqual(writes, []);
  assert.deepEqual(events, []);
  assert.equal(input.value, 'bad host');
  assert.equal(messages.length, 1);
  assert.deepEqual(timer.savedConfig().blocklist, ['saved.test']);
  assert.deepEqual(timer.state().blocklist, ['session.test']);
  t.mock.timers.tick(1000);
  assert.equal(events.length, 1, 'the active timer still emits on its first tick');
});

for (const active of [false, true]) {
  test('rail Add validates and commits before changing either list, active=' + active, t => {
    const { timer, io, profile, disk, writes, events } = addFixture(t, active);
    const before = timer.state().blocklist;
    const saved = ['saved.test', 'new.test'];
    const input = ' HTTPS://WWW.New.TEST.:443/path?q=1 ';
    io.fsyncSync = () => { throw Error('private path'); };
    assert.equal(timer.addBlock(input), null);
    assert.deepEqual(timer.state().blocklist, before);
    assert.deepEqual(profile.data.settings.pomoBlocklist, ['saved.test']);
    assert.deepEqual(disk(), { other:42, pomoBlocklist:['saved.test'] });
    assert.deepEqual(events, []);
    delete io.fsyncSync;
    assert.deepEqual(timer.addBlock(input), saved);
    assert.deepEqual(timer.addBlock('*.NEW.test'), saved);
    const attempt = [{ pomoBlocklist:saved }, { requireFlush:true }, before];
    assert.deepEqual(writes, [attempt, attempt]);
    assert.deepEqual(events, [[{ other:42, pomoBlocklist:saved }, [...before, 'new.test']]]);
    assert.deepEqual(timer.savedConfig().blocklist, saved);
    assert.deepEqual(timer.state().blocklist, [...before, 'new.test']);
  });
}

test('a duplicate on just one side still requires a strict save', t => {
  const { timer, profile, writes, events } = addFixture(t, true);
  const save = profile.saveSettingsPatch;
  profile.saveSettingsPatch = () => { throw Error('private path'); };
  assert.equal(timer.addBlock('saved.test'), null);
  assert.equal(timer.addBlock('session.test'), null);
  assert.deepEqual(timer.state().blocklist, ['session.test']);
  assert.deepEqual(timer.savedConfig().blocklist, ['saved.test']);
  assert.equal(events.length, 0);
  profile.saveSettingsPatch = save;
  assert.deepEqual(timer.addBlock('saved.test'), ['saved.test']);
  assert.deepEqual(timer.addBlock('session.test'), ['saved.test', 'session.test']);
  assert.deepEqual(timer.state().blocklist, ['session.test', 'saved.test']);
  assert.equal(writes.length, 2);
  assert.equal(events.length, 2);
});

function rail(t) {
  const { JSDOM } = require('jsdom');
  const { window } = new JSDOM(fs.readFileSync(path.join(__dirname, '../../code/src/renderer/shell.html'), 'utf8'));
  t.after(() => window.close());
  const $ = selector => window.document.querySelector(selector);
  const input = $('#rt-site'), button = $('#rt-site-add'), calls = [], messages = [];
  window.dexerion = { invoke(...args) {
    const pending = Promise.withResolvers();
    calls.push({ args, ...pending });
    return pending.promise;
  } };
  const from = source.indexOf("$('#rt-vol').addEventListener('change'");
  const to = source.indexOf('// Collapsed-rail timer controls', from);
  assert.ok(from > 0 && to > from);
  vm.runInNewContext(source.slice(from, to), { window, $, commandStatus:text => messages.push(text) });
  const enter = (target, repeat = false) => target.dispatchEvent(
    new window.KeyboardEvent('keydown', { key:'Enter', repeat, cancelable:true }));
  window.document.body.append($('#rail-timer'));
  $('#rail-timer').hidden = false;
  $('#rt-options').open = true;
  input.focus();
  input.value = ' New.test ';
  return { input, button, calls, enter, messages, window };
}

const settled = () => new Promise(resolve => setImmediate(resolve));

test('Enter and click share pending Add, retain focus and allow deliberate retry', async t => {
  const { input, button, calls, enter, messages, window } = rail(t);
  const { timer, io, writes, events } = addFixture(t, true);
  assert.equal(enter(input), false);
  button.click();
  enter(input);
  assert.equal(input.value, ' New.test ');
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].args, ['dex:pomo-block-add', 'New.test']);
  io.fsyncSync = () => { throw Error('private path'); };
  calls[0].resolve(timer.addBlock(calls[0].args[1]));
  await settled();
  assert.equal(input.value, ' New.test ');
  assert.equal(window.document.activeElement, input);
  assert.equal(messages.length, 1);
  assert.equal(events.length, 0);
  assert.equal(enter(input, true), false);
  button.focus();
  assert.equal(enter(button, true), false);
  assert.equal(calls.length, 1);
  delete io.fsyncSync;
  button.click();
  calls[1].resolve(timer.addBlock(calls[1].args[1]));
  await settled();
  assert.equal(input.value, '');
  assert.equal(window.document.activeElement, button);
  assert.equal(writes.length, 2);
  assert.equal(events.length, 1);
});

test('rail preserves rejected and edited drafts, including change away and back', async t => {
  const { input, button, calls, window, messages } = rail(t);
  button.click();
  calls[0].reject(Error('private path'));
  await settled();
  assert.equal(input.value, ' New.test ');
  assert.equal(messages.length, 1);
  assert.doesNotMatch(messages[0], /private path/);
  for (const edits of [['other.test'], ['third.test', 'other.test']]) {
    button.click();
    for (const value of edits) {
      input.value = value;
      input.dispatchEvent(new window.Event('input'));
    }
    calls.at(-1).resolve(['new.test', 'other.test']);
    await settled();
    assert.equal(input.value, 'other.test');
  }
  assert.equal(calls.length, 3);
});
