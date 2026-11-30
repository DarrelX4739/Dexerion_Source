'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const sidebar = require('../../code/src/renderer/sidebar-tools');
const tool = require('../../code/src/main/dexi-stopwatch-tool');
const sidebarTools = require('../../code/src/main/dexi-sidebar-tools');
const { toolDefinitions } = require('../../code/src/main/ai-skills');
const { createSkillLoop } = require('../../code/src/main/ai-skill-loop');

test('the monotonic controller has idempotent start and pause, resume retains elapsed, and reset clears it', () => {
  let stamp = 0;
  const timer = sidebar.createStopwatch(() => stamp);
  assert.deepEqual(timer.run('status'), { running: false, elapsedMs: 0 });
  assert.deepEqual(timer.run('start'), { running: true, elapsedMs: 0 });
  stamp = 1050.3;
  assert.deepEqual(timer.run('start'), { running: true, elapsedMs: 1050 });
  assert.deepEqual(timer.run('pause'), { running: false, elapsedMs: 1050 });
  stamp = 2100.7;
  assert.deepEqual(timer.run('pause'), { running: false, elapsedMs: 1050 });
  assert.deepEqual(timer.run('start'), { running: true, elapsedMs: 1050 });
  stamp = 3100.9;
  assert.deepEqual(timer.run('status'), { running: true, elapsedMs: 2050 });
  assert.equal(timer.run('add_elapsed'), null);
  assert.deepEqual(timer.run('reset'), { running: false, elapsedMs: 0 });
  assert.equal(sidebar.stopwatchTime(3661999), '01:01:01');
});

function fakeShell() {
  const dom = new JSDOM(`<div id="tabstrip">
    <section id="sidebar-tool-inline"></section>
    <section id="sidebar-tool-dock"><div id="sidebar-tool-icons"></div>
      <aside id="sidebar-tool-popup" hidden><p id="sidebar-tool-popup-title"></p>
        <button id="sidebar-tool-close"></button><div id="sidebar-tool-popup-body"></div>
      </aside>
    </section><div id="sidebar-tool-stash" hidden></div>
  </div>`, { url: 'https://shell-fixture.test', pretendToBeVisual: true });
  const win = dom.window, doc = win.document;
  let stamp = 0, nextInterval = 0;
  const intervals = new Map();
  Object.defineProperty(win.performance, 'now', { value: () => stamp });
  win.setInterval = (fn, delay) => { assert.equal(delay, 250); intervals.set(++nextInterval, fn); return nextInterval; };
  win.clearInterval = id => intervals.delete(id);
  win.localStorage.setItem('dexerion.sidebarTools.v1', '{"stopwatch":"popup"}');
  const api = sidebar.mount(doc, win, { isExpanded: () => false, setToolPopup() {} });
  const click = selector => doc.querySelector(selector).click();
  return {
    api, doc, intervals, close: () => dom.window.close(),
    advance(ms) { stamp += ms; for (const callback of intervals.values()) callback(); },
    open: () => click('[data-tool-id=stopwatch]'),
    dismiss: () => click('#sidebar-tool-close'),
    time: () => doc.querySelector('[aria-label="Elapsed time"]')?.textContent,
    button: name => Array.from(doc.querySelectorAll('.sidebar-tool-actions button')).find(button => button.textContent === name),
  };
}

test('real mounted widget and approved shell commands share state, with no hidden paint interval', () => {
  const first = fakeShell(), other = fakeShell();
  try {
    assert.equal(first.api.runStopwatch('start').running, true);
    assert.equal(first.time(), undefined, 'an action must not mount or expose a closed widget');
    assert.equal(first.intervals.size, 0);
    first.advance(1200);
    first.open();
    assert.equal(first.time(), '00:00:01');
    assert.equal(first.intervals.size, 1);
    first.button('Pause').click();
    assert.deepEqual(first.api.runStopwatch('status'), { running: false, elapsedMs: 1200 });
    assert.equal(first.intervals.size, 0);
    first.button('Start').click();
    first.advance(1100);
    assert.equal(first.time(), '00:00:02');
    first.dismiss();
    assert.equal(first.intervals.size, 0);
    first.advance(1000);
    first.open();
    assert.equal(first.time(), '00:00:03');
    Object.defineProperty(first.doc, 'hidden', { value: true, configurable: true });
    first.doc.dispatchEvent(new first.doc.defaultView.Event('visibilitychange'));
    assert.equal(first.intervals.size, 0);
    Object.defineProperty(first.doc, 'hidden', { value: false });
    first.doc.dispatchEvent(new first.doc.defaultView.Event('visibilitychange'));
    assert.equal(first.intervals.size, 1);
    assert.deepEqual(first.api.runStopwatch('reset'), { running: false, elapsedMs: 0 });
    assert.equal(first.time(), '00:00:00');
    assert.equal(first.button('Start').textContent, 'Start');
    assert.equal(first.intervals.size, 0);
    assert.deepEqual(other.api.runStopwatch('status'), { running: false, elapsedMs: 0 });
    assert.equal(other.intervals.size, 0);
  } finally { first.close(); other.close(); }
});

function bridge() {
  let stamp = 0;
  const timer = sidebar.createStopwatch(() => stamp);
  const calls = [];
  const frame = { executeJavaScript: async source => {
    calls.push(source);
    const name = /^window\.DexSidebarToolSettings\?\.runStopwatch\("(status|start|pause|reset)"\)$/.exec(source)?.[1];
    assert.ok(name, 'bridge must execute only fixed shell calls');
    return timer.run(name);
  } };
  const sender = { isDestroyed: () => false, mainFrame: frame };
  const event = { sender, senderFrame: frame };
  const st = { accountId: 'a', win: { webContents: sender } };
  const flags = { isShell: () => true, live: () => true };
  return { frame, sender, event, st, flags, calls, advance(by) { stamp += by; } };
}

test('the bridge executes one fixed command in the current shell document and reports its exact result', async () => {
  const { event, st, flags, calls, advance } = bridge();
  assert.match((await tool.run(event, st, { action: 'start' }, flags)).result, /running at \*\*00:00:00\*\*/);
  advance(2130);
  assert.match((await tool.run(event, st, { action: 'pause' }, flags)).result, /stopped at \*\*00:00:02\*\*/);
  advance(1000);
  assert.match((await tool.run(event, st, { action: 'status' }, flags)).result, /stopped at \*\*00:00:02\*\*/);
  assert.match((await tool.run(event, st, { action: 'reset' }, flags)).result, /stopped at \*\*00:00:00\*\*/);
  assert.equal(calls.length, 4);
});

test('stale, mismatched, preview, private or untrusted requests never reach the renderer', async () => {
  const { event, st, flags, calls, sender } = bridge();
  for (const [e, win, checks, command = { action: 'reset' }] of [
    [event, { ...st, preview: true }, flags],
    [event, { ...st, private: true }, flags],
    [event, st, { ...flags, live: () => false }],
    [event, st, { ...flags, isShell: () => false }],
    [{ ...event, sender: { ...sender } }, st, flags],
    [{ ...event, senderFrame: {} }, st, flags],
    [event, st, flags, { action: 'status', extra: 'unused' }],
    [event, st, flags, { action: 'toString' }],
  ]) {
    assert.equal((await tool.run(e, win, command, checks)).ok, false);
  }
  assert.deepEqual(calls, []);
});

test('bridge fails visibly instead of claiming an outcome after frame loss or invalid renderer acknowledgment', async () => {
  const { event, st, flags, frame, sender } = bridge();
  frame.executeJavaScript = async () => ({ running: true, elapsedMs: 20 });
  assert.match((await tool.run(event, st, { action: 'reset' }, flags)).error, /could not verify/i);
  frame.executeJavaScript = async () => {
    sender.mainFrame = {};
    return { running: false, elapsedMs: 0 };
  };
  assert.match((await tool.run(event, st, { action: 'reset' }, flags)).error, /window changed/i);
});

test('Stopwatch tool uses structured standard sidebar consent and does not send local elapsed time to the provider', async () => {
  const expected = ['status', 'start', 'pause', 'reset'];
  const spec = toolDefinitions().find(({ function: fn }) => fn.name === 'manage_stopwatch');
  assert.deepEqual(spec.function.parameters.properties.action.enum, expected);
  assert.equal(sidebarTools.isLocalTool('manage_stopwatch'), true);
  assert.match(sidebarTools.describe('manage_stopwatch', { action: 'reset' }).detail, /clear.*elapsed time.*other windows/i);
  assert.equal(sidebarTools.describe('manage_stopwatch', { action: 'start', windowId: 'another' }), null);

  const { event, st, flags, calls, advance } = bridge();
  await tool.run(event, st, { action: 'start' }, flags);
  advance(2750);
  for (const allow of [false, true]) {
    let turns = 0, asks = 0;
    const evidence = [];
    const loop = createSkillLoop({
      turn: async () => {
        turns++;
        return { text: '', toolCalls: [{ id: 'fixture', name: 'manage_stopwatch', input: { action: 'pause' } }] };
      },
      staysLocal: sidebarTools.isLocalTool,
      ask: async entry => { asks++; assert.equal(entry.tier, 2); assert.equal(entry.via, 'tool'); return { allow }; },
      dispatch: entry => tool.run(event, st, entry.args, flags),
      emit: row => evidence.push(row),
      record: row => evidence.push(row),
    });
    const reply = await loop.run([{ role: 'user', text: 'Pause my stopwatch.' }]);
    assert.equal(reply.last.model, 'dexi-local');
    assert.equal(turns, 1);
    assert.equal(asks, 1);
    assert.equal(calls.length, allow ? 2 : 1);
    assert.match(reply.text, allow ? /stopped at \*\*00:00:02\*\*/ : /not run/);
    assert.doesNotMatch(JSON.stringify(evidence), /00:00:02|"action":"pause"/);
  }
});

test('legacy Pomodoro recovery does not treat stopwatch wording as a Focus Timer request', () => {
  const { topics } = require('../../code/src/main/dexi-natural-request');
  assert.deepEqual(topics('Please pause the stopwatch timer in this window.'), []);
  assert.deepEqual(topics('Start a stopwatch for a focused sprint.'), []);
  assert.deepEqual(topics('Start a 25 minute Pomodoro timer.'), ['control_pomodoro']);
  assert.deepEqual(topics('Start the Focus Timer, not the stopwatch.'), ['control_pomodoro']);
});
