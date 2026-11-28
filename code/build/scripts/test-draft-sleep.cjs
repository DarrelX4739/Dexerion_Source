'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { JSDOM } = require('jsdom');
const { createSleepGuard } = require('../../code/src/main/sleep-guard');
const { orderedEligibleGroups } = require('../../code/src/main/memsaver');
const preload = fs.readFileSync(path.join(__dirname, '../../code/preload.js'), 'utf8');

async function fixture(html) {
  const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'https://fixture.example/' });
  const win = dom.window;
  win.process = { isMainFrame: true };
  const exposed = {};
  win.require = () => ({ contextBridge: { exposeInMainWorld: (k, v) => { exposed[k] = v; } }, ipcRenderer: {} });
  win.eval(preload);
  if (win.document.readyState !== 'complete') await new Promise(r => win.addEventListener('load', r, { once: true }));
  assert.deepEqual(Object.keys(exposed), ['dexerion']);
  assert(!('__dexerionSafeToDiscard' in exposed.dexerion));
  return { win, safe: () => win.__dexerionSafeToDiscard(), close: () => win.close() };
}

test('pristine controls eligible, script-seeded text without events is retained', async () => {
  const f = await fixture('<input value="baseline"><textarea>original</textarea><select><option>A<option>B</select>');
  try {
    assert.equal(f.safe(), true);
    f.win.document.querySelector('textarea').value = 'offline fixture';
    assert.equal(f.safe(), false);
  } finally { f.close(); }
});

test('edits survive DOM replacement and SPA navigation; a fresh document starts clean', async () => {
  for (const ev of ['beforeinput', 'input', 'change', 'paste', 'cut', 'drop', 'compositionstart']) {
    const f = await fixture('<input>');
    const el = f.win.document.querySelector('input');
    try {
      el.dispatchEvent(new f.win.Event(ev, { bubbles: true }));
      el.remove();
      f.win.history.pushState(null, '', '#route2');
      assert.equal(f.safe(), false, ev);
    } finally { f.close(); }
  }
  const pristine = await fixture('<p>read only</p>');
  try { assert.equal(pristine.safe(), true); } finally { pristine.close(); }
});

test('unsupported editors, unknown frames and excessively complex documents fail closed', async () => {
  for (const page of ['<iframe></iframe>', '<div contenteditable>', '<custom-editor></custom-editor>',
    '<canvas></canvas>', '<div role="textbox"></div>', '<p></p>'.repeat(4097)]) {
    const f = await fixture(page);
    try { assert.equal(f.safe(), false); } finally { f.close(); }
  }
});

test('script-only checkbox, select, multiple select; no password or file value accessed', async () => {
  const f = await fixture('<input type=checkbox><select><option>A<option>B</select><select multiple><option>C</select>');
  try {
    const d = f.win.document, box = d.querySelector('input'), [one, many] = d.querySelectorAll('select');
    box.checked = true; assert.equal(f.safe(), false); box.checked = false;
    one.selectedIndex = 1; assert.equal(f.safe(), false); one.selectedIndex = 0;
    many.options[0].selected = true; assert.equal(f.safe(), false);
  } finally { f.close(); }
  for (const type of ['password', 'file']) {
    const p = await fixture('<input type="'+type+'">');
    try {
      const el = p.win.document.querySelector('input');
      Object.defineProperty(el, 'value', { get() { throw Error('must not read sensitive values'); } });
      assert.equal(p.safe(), type === 'file');
    } finally { p.close(); }
  }
});

function harness() {
  const guard = createSleepGuard(30), wc = new EventEmitter();
  let settle, active = false, discarded = 0;
  wc.isDestroyed = wc.isLoadingMainFrame = () => false;
  wc.mainFrame = { framesInSubtree: [{}] };
  wc.executeJavaScriptInIsolatedWorld = (world) => { assert.equal(world, 999); return new Promise(r => { settle = r; }); };
  guard.watch(wc);
  return { wc, check: () => guard.discardIfSafe(wc, () => !active, () => { discarded++; }),
    reply: v => settle(v), activate: () => { active = true; }, count: () => discarded };
}

test('only an affirmative answer from the current frame may cause teardown', async () => {
  for (const change of [h=>h.activate(), h=>h.wc.emit('did-start-navigation'), h=>h.wc.emit('did-frame-navigate'),
    h=>h.wc.emit('before-input-event'), h=>{ h.wc.mainFrame = { framesInSubtree: [{}] }; },
    h=>{ h.wc.mainFrame.framesInSubtree.push({}); }, h=>{ h.wc.isLoadingMainFrame = () => true; }]) {
    const h = harness(), answer = h.check();
    change(h); h.reply(true);
    assert.equal(await answer, false); assert.equal(h.count(), 0);
  }
  for (const value of [undefined, false, null, 'true', true]) {
    const h = harness(), answer = h.check();
    h.reply(value); assert.equal(await answer, value === true); assert.equal(h.count(), value === true ? 1 : 0);
  }
  const stuck = harness(); assert.equal(await stuck.check(), false);
  stuck.reply(true); assert.equal(stuck.count(), 0);
  const failed = harness(); failed.wc.executeJavaScriptInIsolatedWorld = async () => { throw Error('detached'); };
  assert.equal(await failed.check(), false); assert.equal(failed.count(), 0);
});

test('protected high-cost process does not hide fallback groups from the pressure sweep', () => {
  const snaps = [{ pid: 9, memMB: 500 }, { pid: 10, memMB: 300 }, { pid: 9, memMB: 500 },
    { pid: 11, memMB: 400, active: true }].map((s, id) => ({ hasView: true, lastActive: id, winId: 1, tabId: id, ...s }));
  assert.deepEqual(orderedEligibleGroups(snaps, 9000, 0).map(g => g.map(t => t.pid)), [[9, 9], [10]]);
});

test('probe budget caps total admissions, concurrency and wall-clock admission time across groups', async () => {
  const { createProbeBudget } = require('../../code/src/main/sleep-guard');
  let clock = 0, active = 0, peak = 0, total = 0;
  const budget = createProbeBudget({ max: 7, workers: 3, windowMs: 9, now: () => clock });
  const visit = async () => {
    total++; peak = Math.max(peak, ++active);
    await new Promise(resolve => setImmediate(resolve));
    active--;
  };
  await budget.run([1, 2], visit);
  await budget.run(Array(100).fill(0), visit);
  assert.equal(total, 7); assert.equal(peak, 3); assert.equal(budget.available(), false);
  const expired = createProbeBudget({ now: () => clock, windowMs: 1 });
  clock = 2;
  await expired.run([1, 2], visit);
  assert.equal(total, 7);
});

test('a stalled renderer does not accumulate duplicate pending JS evaluations or close after timeout', async () => {
  const guard = createSleepGuard(15), wc = new EventEmitter();
  wc.mainFrame = { framesInSubtree: [{}] };
  wc.isDestroyed = wc.isLoadingMainFrame = () => false;
  let calls = 0, settle, closed = 0;
  wc.executeJavaScriptInIsolatedWorld = () => { calls++; return new Promise(r => { settle = r; }); };
  const check = () => guard.discardIfSafe(wc, () => true, () => { closed++; });
  const slow = check();
  assert.equal(await check(), false);
  assert.equal(await slow, false);
  assert.equal(await check(), false); assert.equal(calls, 1);
  settle(true); await new Promise(resolve => setImmediate(resolve));
  assert.equal(closed, 0);
  const next = check(); settle(true);
  assert.equal(await next, true); assert.equal(calls, 2); assert.equal(closed, 1);
});
