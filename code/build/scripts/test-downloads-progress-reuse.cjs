'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { test } = require('node:test');
const { JSDOM } = require('jsdom');

const html = fs.readFileSync(path.join(__dirname, '../../code/src/renderer/pages/downloads.html'), 'utf8');
const active = (changes = {}) => ({
  id: 'moving', fileName: 'slow-transfer.bin', path: '/downloads/slow-transfer.bin',
  url: 'http://localhost/moving', received: 1024, total: 4096, percent: 0.25,
  bytesPerSecond: 2_097_152, canResume: true, state: 'progressing', active: true, error: '', ...changes,
});
const complete = (i, changes = {}) => ({
  id: 'done-' + i, fileName: 'finished-' + i + '.txt', path: 'C:\\Downloads\\finished-' + i + '.txt',
  url: 'http://localhost/finished-' + i, received: 4096, total: 4096,
  percent: 1, bytesPerSecond: 0, canResume: false, state: 'completed', active: false, error: '', ...changes,
});

function fixture(source = html, t, initialRead) {
  const dom = new JSDOM(source, { runScripts: 'outside-only' });
  const { window } = dom;
  const { document } = window;
  if (t) t.after(() => window.close());
  const calls = [];
  const hooks = new Map();
  const invoke = new Map(initialRead ? [['dex:downloads', initialRead]] : []);
  let downloads = [];
  let additions = 0;
  const list = document.getElementById('list');
  const watch = new window.MutationObserver(rows => { additions += count(rows); });
  const count = rows => rows.reduce((n, m) => n + m.addedNodes.length, 0);
  watch.observe(list, { childList: true });
  window.dexerion = {
    invoke(channel, ...args) {
      calls.push([channel, ...args]);
      if (invoke.has(channel)) return invoke.get(channel)(...args);
      if (channel === 'dex:downloads') return Promise.resolve(structuredClone(downloads));
      return Promise.resolve(true);
    },
    on(name, handler) { hooks.set(name, handler); },
  };
  window.DexPage = { guard: async fn => fn(), fail() {} };
  const inline = [...document.querySelectorAll('script')].find(s => !s.src);
  assert.ok(inline);
  const reload = window.eval(inline.textContent + '\nload');
  async function update(next) {
    downloads = next;
    await reload();
  }
  return { window, document, list, calls, hooks, invoke, update,
    additions() { const sum = additions + count(watch.takeRecords()); additions = 0; return sum; } };
}
const button = (row, label) => [...row.querySelectorAll('button')].find(b => b.textContent === label);
const settle = () => new Promise(resolve => setImmediate(resolve));

if (process.argv.includes('--bench')) {
  const old = fs.readFileSync(process.argv.at(-1), 'utf8');
  (async () => {
    async function run(source, size, ticks, parity) {
      const f = fixture(source);
      await settle(); // initial production load
      const stable = Array.from({ length: size }, (_, i) => complete(i));
      await f.update([active(), ...stable]);
      f.additions();
      const markup = [];
      const t0 = performance.now();
      for (let i = 0; i < ticks; i++) {
        await f.update([active({ received: 1536 + i, percent: .35 + i / 200, bytesPerSecond: 1_280_000 + i }), ...stable]);
        if (parity) markup.push(f.list.innerHTML);
      }
      const elapsed = performance.now() - t0;
      const insertions = f.additions();
      f.window.close();
      return { elapsed, insertions, markup };
    }
    for (const [size, ticks] of [[20, 16], [200, 24]]) {
      const reference = [], next = [];
      for (let i = 0; i < 7; i++) {
        if (i % 2) next.push(await run(html, size, ticks, false));
        reference.push(await run(old, size, ticks, false));
        if (!(i % 2)) next.push(await run(html, size, ticks, false));
      }
      assert.deepEqual((await run(old, size, ticks, true)).markup, (await run(html, size, ticks, true)).markup);
      const median = (rows, k) => rows.map(r => r[k]).sort((a, b) => a - b)[3];
      const digest = rows => Object.fromEntries(['insertions', 'elapsed'].map(k => [k, median(rows, k)]));
      console.log(JSON.stringify({ size, ticks, reference: digest(reference), next: digest(next), markupParity: true }));
    }
  })().catch(error => { console.error(error); process.exitCode = 1; });
} else {
  test('Open checks the sender and stored completed row, sharing only pending work', async () => {
    const src = fs.readFileSync(path.join(__dirname, '../../code/src/main/browser.js'), 'utf8');
    const frame = { url: 'dexerion://downloads' }, sender = { mainFrame: frame };
    const event = { sender, senderFrame: frame };
    const tab = { view: { webContents: sender } };
    const calls = [], row = complete(1);
    let open, reply;
    require('node:vm').runInNewContext(
      src.slice(src.indexOf('  function chromeSender('), src.indexOf('  function parityShell(')) +
      src.slice(src.indexOf("  ipcMain.handle('dex:downloads'"), src.indexOf("  ipcMain.handle('dex:download-folder'")), {
        windows: [{ win: {}, tabs: [[1, tab]] }],
        S: { downloads: [row, active(), complete(2, { path: '' })] },
        ipcMain: { handle(name, fn) { if (name === 'dex:download-open') open = fn; } },
        shell: { async openPath(p) { calls.push(p); return reply; } },
      });
    await assert.rejects(open({ sender, senderFrame: {} }, row.id), /denied/);
    for (const id of ['gone', 'moving', 'done-2', '/mock/other', { id: row.id }]) {
      assert.equal(await open(event, id), false);
    }
    assert.deepEqual(calls, []);
    for (reply of ['', 'private error', undefined, Promise.reject(Error('private'))]) {
      const pair = await Promise.all([open(event, row.id, '/mock/other'), open(event, row.id)]);
      assert.deepEqual(pair, [reply === '', reply === '']);
    }
    assert.deepEqual(calls, Array(4).fill(row.path));
  });

  for (const [key, code] of [['Enter', 'Enter'], [' ', 'Space']]) {
    test('Open owns held ' + code + ' through fast failure and repaint until release', async t => {
      const f = fixture(html, t);
      const row = complete(1);
      await f.update([row]);
      let calls = 0;
      f.invoke.set('dex:download-open', async () => ++calls > 1);
      const dispatch = (target, type, repeat = false) => target.dispatchEvent(
        new f.window.KeyboardEvent(type, { key, code, repeat, bubbles: true, cancelable: true }));
      const original = button(f.list.firstElementChild, 'Open');
      original.focus();
      assert.equal(dispatch(original, 'keydown'), true);
      // JSDOM has no native keyboard click. Model Enter's default and an
      // activation already in flight during a held Space press.
      original.click();
      await settle();
      assert.equal(original.hasAttribute('aria-disabled'), false);
      await f.update([active(), complete(2,{state:'cancelled'}), row]);
      const open = button(f.list.lastElementChild, 'Open');
      assert.notEqual(open, original);
      assert.equal(f.document.activeElement, open);
      const allowed = dispatch(open, 'keydown', true);
      if (allowed && key === 'Enter') open.click();
      assert.equal(calls, 1);
      assert.equal(allowed, false);
      const other = button(f.list, 'Retry');
      other.focus();
      assert.equal(dispatch(other, 'keydown', true), false);
      dispatch(other, 'keyup');
      assert.equal(dispatch(other, 'keydown', true), true);
      open.focus();
      assert.equal(dispatch(open, 'keydown'), true);
      if (key === 'Enter') open.click();
      assert.equal(dispatch(open, 'keyup'), true);
      if (key === ' ') open.click();
      await settle();
      assert.equal(calls, 2);
      assert.equal(f.list.querySelector('.dl-open-status').textContent, '');
    });
  }

  test('Open does not arm Space during pending IPC and clears gesture state on blur or hide', async t => {
    const f = fixture(html, t);
    await f.update([complete(1),complete(2,{state:'cancelled'})]);
    const open = button(f.list.firstElementChild, 'Open');
    const other = button(f.list, 'Retry');
    const space = (target, repeat = false) => target.dispatchEvent(new f.window.KeyboardEvent(
      'keydown', { key: ' ', code: 'Space', repeat, bubbles: true, cancelable: true }));
    const pending = Promise.withResolvers();
    f.invoke.set('dex:download-open', () => pending.promise);
    open.click();
    assert.equal(space(open), false);
    pending.resolve(false);
    await settle();
    assert.equal(space(open, true), false);
    f.window.dispatchEvent(new f.window.Event('blur'));
    assert.equal(space(other, true), true);
    assert.equal(space(open), true);
    assert.equal(space(other, true), false);
    Object.defineProperty(f.document, 'hidden', { value: true });
    f.document.dispatchEvent(new f.window.Event('visibilitychange'));
    assert.equal(space(other, true), true);
    assert.equal(f.list.querySelector('.dl-open-status').textContent, '');
    assert.equal(f.calls.filter(([c]) => c === 'dex:download-open').length, 1);
  });

  test('Open failure survives background rebuilds quietly and expires with its row or view', async t => {
    const f = fixture(html, t);
    const row = complete(1);
    await f.update([row]);
    f.invoke.set('dex:download-open', async () => false);
    const open = () => button(f.list.lastElementChild, 'Open');
    const feedback = () => f.list.querySelector('.dl-open-status');
    open().focus();
    await open().onclick();
    const message = feedback().textContent;
    assert.match(message, /Could not open/);
    assert.equal(feedback().getAttribute('role'), 'status');
    assert.notEqual(feedback().getAttribute('aria-live'), 'off');
    for (const rows of [[active(), row], [active({ received: 2048 }), row], [row]]) {
      await f.update(rows);
      assert.equal(feedback().textContent, message);
      assert.equal(feedback().getAttribute('aria-live'), 'off');
      assert.equal(f.document.activeElement, open());
    }
    const filter = f.document.getElementById('download-filter');
    filter.value = 'completed';
    filter.dispatchEvent(new f.window.Event('change'));
    assert.equal(feedback().textContent, '');
    for (const rows of [[], [complete(1, { path: '/mock/new' })], [complete(1, { at: 2 })]]) {
      await open().onclick();
      assert.equal(feedback().textContent, message);
      assert.notEqual(feedback().getAttribute('aria-live'), 'off');
      await f.update(rows);
      await f.update([row]);
      assert.equal(feedback().textContent, '');
    }
    const late = Promise.withResolvers();
    f.invoke.set('dex:download-open', () => late.promise);
    open().click();
    await f.update([]);
    await f.update([row]);
    late.resolve(false);
    await settle();
    assert.equal(feedback().textContent, '');
    assert.equal(open().hasAttribute('aria-disabled'), false);
  });

  test('Open survives repaint, reports failure in place and permits deliberate retry', async t => {
    const f = fixture(html, t);
    const rows = [complete(1), complete(2)];
    await f.update(rows);
    const pending = Promise.withResolvers();
    f.invoke.set('dex:download-open', id => id === 'done-1' ? pending.promise : true);
    const first = () => button(f.list.firstElementChild, 'Open');
    const old = first();
    old.focus();
    old.click();
    old.click();
    await f.update([...rows, active()]);
    const open = first();
    assert.notEqual(open, old);
    assert.equal(f.document.activeElement, open);
    assert.equal(open.getAttribute('aria-disabled'), 'true');
    for (const key of ['Enter', ' ']) {
      assert.equal(open.dispatchEvent(new f.window.KeyboardEvent('keydown',
        { key, repeat: true, bubbles: true, cancelable: true })), false);
    }
    open.click();
    button(f.list.children[1], 'Open').click();
    pending.resolve(false);
    await settle();
    const status = f.list.querySelector('[role=status]');
    assert.equal(status.textContent, 'Could not open this download. Try Open again.');
    assert.equal(f.document.activeElement, open);
    assert.equal(open.hasAttribute('aria-disabled'), false);
    f.invoke.set('dex:download-open', async () => true);
    open.click();
    await settle();
    assert.equal(status.textContent, '');
    assert.equal(first(), open);
    assert.deepEqual(f.calls.slice(2), [['dex:download-open', 'done-1'], ['dex:downloads'],
      ['dex:download-open', 'done-2'], ['dex:download-open', 'done-1']]);
  });

  test('Open contains IPC errors and drops late feedback after a filter change', async t => {
    const f = fixture(html, t);
    await f.update([complete(1)]);
    const open = button(f.list.firstElementChild, 'Open');
    f.invoke.set('dex:download-open', async () => { throw Error('private'); });
    await open.onclick();
    const status = f.list.querySelector('[role=status]');
    assert.equal(status.textContent, 'Could not open this download. Try Open again.');
    open.click();
    const filter = f.document.getElementById('download-filter');
    filter.focus();
    filter.value = 'completed';
    filter.dispatchEvent(new f.window.Event('change'));
    await settle();
    assert.equal(status.textContent, '');
    assert.equal(f.document.activeElement, filter);
    assert.equal(open.hasAttribute('aria-disabled'), false);
  });

  test('live progress replaces only changed rows and keeps accurate transfer, ARIA, and route controls', async (t) => {
    const f = fixture(html, t);
    await f.update([active(), complete(1), complete(2)]);
    const [first, saved, other] = f.list.children;
    const changed = active({ received: 2560, percent: .625, bytesPerSecond: 1_572_864 });
    await f.update([changed, complete(1), complete(2)]);
    assert.notEqual(f.list.children[0], first);
    assert.equal(f.list.children[1], saved);
    assert.equal(f.list.children[2], other);
    assert.equal(f.list.children[0].querySelector('small').textContent, '2.5 KB of 4.0 KB  ·  1.5 MB/s');
    const progress = f.list.children[0].querySelector('[role=progressbar]');
    assert.equal(progress.getAttribute('aria-valuenow'), '63');
    assert.equal(progress.getAttribute('aria-label'), 'slow-transfer.bin progress');
    assert.equal(f.list.children[0].querySelector('.dl-progress span').style.width, '62.5%');
    button(saved, 'Open').click();
    f.invoke.set('dex:confirm', async () => false);
    button(other, 'Delete').click();
    await settle();
    assert.deepEqual(structuredClone(f.calls.filter(c => c[0] !== 'dex:downloads')),
      [['dex:download-open', 'done-1'], ['dex:confirm', { message: 'Delete finished-2.txt?' }]]);
    assert.equal(f.hooks.has('dex:downloads-updated'), true);
  });

  test('a displayed download list recovers after a failed refresh with the same IDs', async (t) => {
    const f=fixture(html,t);
    const same=[active(),complete(1)];
    // Use the shipped recovery card, which removes the rendered row nodes.
    f.window.eval(fs.readFileSync(path.join(__dirname,'../../code/assets/page-theme.js'),'utf8'));
    await f.update(same);
    const before=[...f.list.children];
    f.invoke.set('dex:downloads',async()=>{throw Error('Synthetic transient refresh failure');});
    await f.update(same);
    assert.ok(before.every(row=>!row.isConnected));
    const retry=f.list.querySelector('button');
    assert.equal(retry?.textContent,'Try again');
    f.invoke.delete('dex:downloads');
    retry.click();
    await settle();
    const recovered=[...f.list.children];
    assert.deepEqual(recovered.map(row=>row.querySelector('.dl-title').textContent),
      ['slow-transfer.bin','finished-1.txt']);
    assert.notEqual(recovered[1],before[1]);
    assert.equal(f.list.querySelector('.dx-error'),null);

    let reject;
    f.invoke.set('dex:downloads',()=>new Promise((_resolve,fail)=>{reject=fail;}));
    const obsolete=f.update(same);
    f.invoke.delete('dex:downloads');
    await f.update(same);
    reject(Error('An older request completed out of order'));
    await obsolete;
    assert.equal(f.list.children[1],recovered[1],'the old failure must not clear the live list');
    assert.deepEqual(f.calls.filter(([channel])=>channel.startsWith('dex:download-')),[]);
  });

  function updateFilters(f, term, status) {
    const query=f.document.getElementById('download-query');
    const filter=f.document.getElementById('download-filter');
    query.value=term;
    query.dispatchEvent(new f.window.InputEvent('input'));
    filter.value=status;
    filter.dispatchEvent(new f.window.Event('change'));
    return [query,filter];
  }
  const showRecoveryCard=f=>f.window.eval(fs.readFileSync(path.join(__dirname,'../../code/assets/page-theme.js'),'utf8'));

  test('Downloads keeps the initial error and retry available while filters change, even after another failed read', async t=>{
    const f=fixture(html,t,async()=>{throw Error('Owned initial read failure');});
    showRecoveryCard(f);
    await settle();
    const retry=f.list.querySelector('.dx-error button');
    assert.equal(retry?.textContent,'Try again');
    const [query,filter]=updateFilters(f,'slow','active');
    assert.equal(f.list.querySelector('.dx-error button'),retry);
    assert.equal(f.document.getElementById('search-status').textContent,'');

    f.invoke.set('dex:downloads',async()=>null);
    retry.click();await settle();
    assert.equal(query.value,'slow');assert.equal(filter.value,'active');
    const again=f.list.querySelector('.dx-error button');
    assert.equal(again?.textContent,'Try again');
    assert.notEqual(again,retry);
    assert.equal(f.list.querySelector('.dl-actions'),null);
    f.invoke.set('dex:downloads',async()=>[active(),complete(1)]);
    again.click();await settle();
    assert.equal(f.list.querySelector('.dx-error'),null);
    assert.equal(f.list.querySelector('.dl-title').textContent,'slow-transfer.bin');
    assert.equal(f.list.querySelectorAll('.dl-row').length,1);
    assert.equal(query.value,'slow');assert.equal(filter.value,'active');
    assert.deepEqual(f.calls.filter(([ch])=>ch.startsWith('dex:download-')),[]);
  });

  test('editing the filters after Cancel then a failed refresh cannot restore stale active controls', async t=>{
    const f=fixture(html,t);
    showRecoveryCard(f);
    const owner=active();
    const peer=active({id:'peer',fileName:'peer-transfer.bin'});
    await f.update([owner,peer]);
    updateFilters(f,'','active');
    let snapshot=[owner,peer];
    f.invoke.set('dex:download-cancel',async id=>{
      assert.equal(id,owner.id);
      snapshot=[{...owner,state:'cancelled',active:false},peer];
      return true;
    });
    f.invoke.set('dex:downloads',async()=>{throw Error('Owned authoritative read failed');});
    await button(f.list.children[0],'Cancel').onclick();
    const retry=f.list.querySelector('.dx-error button');
    assert.equal(retry?.textContent,'Try again');
    updateFilters(f,'slow','active');
    assert.equal(f.list.querySelector('.dx-error button'),retry);
    assert.equal(f.list.querySelector('.dl-actions'),null);
    assert.equal(f.document.getElementById('search-status').textContent,'');
    f.invoke.set('dex:downloads',async()=>snapshot);
    retry.click();await settle();
    assert.equal(f.list.querySelector('.dx-empty b').textContent,'No downloads match');
    assert.equal(f.document.getElementById('search-status').textContent,'No downloads match');
    updateFilters(f,'','active');
    assert.equal(f.list.querySelector('.dl-title').textContent,'peer-transfer.bin');
    updateFilters(f,'slow','retryable');
    assert.equal(f.list.querySelector('.st').textContent,'Cancelled');
    assert.ok(button(f.list.children[0],'Retry'));
    assert.equal(button(f.list.children[0],'Cancel'),undefined);
    assert.deepEqual(f.calls.filter(([ch])=>ch.startsWith('dex:download-')),[['dex:download-cancel',owner.id]]);
  });

  test('a stale read cannot clear the Downloads error; the newest successful subscription can', async t=>{
    const f=fixture(html,t);
    showRecoveryCard(f);
    await f.update([active()]);
    let resolveOld;
    f.invoke.set('dex:downloads',()=>new Promise(resolve=>{resolveOld=resolve;}));
    const older=f.update([]);
    f.invoke.set('dex:downloads',async()=>{throw Error('Owned newest read failed');});
    await f.update([]);
    const repair=f.list.querySelector('.dx-error button');
    assert.equal(repair?.textContent,'Try again');
    resolveOld([active({fileName:'obsolete-transfer.bin'})]);await older;
    updateFilters(f,'latest','completed');
    assert.equal(f.list.querySelector('.dx-error button'),repair);
    assert.equal(f.list.querySelector('.dl-row'),null);

    f.invoke.set('dex:downloads',async()=>[complete(1,{fileName:'latest-fixture.txt'}),active()]);
    let scheduled;
    f.window.setTimeout=(callback,delay)=>{assert.equal(delay,50);scheduled=callback;return 1;};
    f.hooks.get('dex:downloads-updated')();
    assert.ok(scheduled);
    await scheduled();
    assert.equal(f.list.querySelector('.dx-error'),null);
    assert.equal(f.list.querySelector('.dl-title').textContent,'latest-fixture.txt');
    assert.equal(f.list.querySelector('.st').textContent,'Complete');
    assert.equal(f.list.querySelectorAll('.dl-row').length,1);
    assert.equal(f.document.getElementById('search-status').textContent,'');
    assert.deepEqual(f.calls.filter(([ch])=>ch.startsWith('dex:download-')),[]);
  });

  async function recoveryFixture(t){
    const f=fixture(html,t,async()=>false);
    Object.defineProperty(f.document,'hidden',{value:false,configurable:true});
    showRecoveryCard(f);
    await settle();
    f.recovery=()=>f.list.querySelector('.dx-error > button');
    f.refresh=read=>{
      f.invoke.set('dex:downloads',read);
      let scheduled;
      f.window.setTimeout=(callback,delay)=>{assert.equal(delay,50);scheduled=callback;return 1;};
      f.hooks.get('dex:downloads-updated')();
      return scheduled();
    };
    t.after(()=>assert.ok(f.calls.every(([channel])=>channel==='dex:downloads'||channel==='dex:get-state')));
    return f;
  }

  test('failed notifications preserve Try again focus at replacement time until a successful read', async t=>{
    const f=await recoveryFixture(t);
    const held=Promise.withResolvers();
    const first=f.refresh(()=>held.promise);
    f.recovery().focus();
    held.reject(Error('Read failed'));
    for(const refresh of [()=>first,()=>f.refresh(async()=>false),()=>f.refresh(async()=>null)]){
      const old=f.recovery();
      await refresh();
      assert.equal(old.isConnected,false);
      assert.equal(f.list.querySelectorAll('.dx-error').length,1);
      assert.equal(f.recovery().textContent,'Try again');
      assert.equal(f.document.activeElement,f.recovery(),'focus fell to '+f.document.activeElement.tagName);
    }
    assert.equal(f.list.querySelector('.dx-error span').textContent,'Download data is unavailable.');
    await f.refresh(async()=>[complete(1)]);
    assert.equal(f.recovery(),null);
    assert.equal(f.document.activeElement,f.document.body);
    assert.ok(button(f.list,'Open'));
    button(f.list,'Open').focus();
    await f.refresh(async()=>false);
    assert.equal(f.document.activeElement,f.document.body);
  });

  test('a failed notification yields to controls focused during the read', async t=>{
    const f=await recoveryFixture(t);
    for(const id of ['download-query','download-filter','folder']){
      f.recovery().focus();
      const pending=f.refresh(async()=>false);
      const control=f.document.getElementById(id);
      control.focus();
      await pending;
      assert.equal(f.document.activeElement,control);
    }
  });

  test('stale and pre-restore failures leave the winning recovery card alone', async t=>{
    const f=await recoveryFixture(t);
    f.recovery().focus();
    for(const restore of [false,true]){
      const original=f.recovery();
      const held=Promise.withResolvers();
      const pending=f.refresh(()=>held.promise);
      if(restore){
        transition(f,'pagehide',true);
        f.invoke.set('dex:downloads',async()=>false);
        transition(f,'pageshow',true);
        await settle();
      }else await f.refresh(async()=>false);
      const winner=f.recovery();
      assert.notEqual(winner,original);
      winner.focus();
      held.reject(Error('Stale'));
      await pending;
      assert.equal(f.recovery(),winner);
      assert.equal(f.document.activeElement,winner);
    }
  });

  for(const change of ['initially hidden','hidden','inactive','detached','replaced list','reconnected button','pagehide','focus moved']){
    test('recovery focus skips '+change+' during card replacement',async t=>{
      const f=await recoveryFixture(t);
      const folder=f.document.getElementById('folder');
      const original=f.recovery();
      original.focus();
      if(change==='initially hidden')Object.defineProperty(f.document,'hidden',{value:true});
      const fail=f.window.DexPage.fail;
      f.window.DexPage.fail=(...args)=>{
        fail(...args);
        if(change==='initially hidden')Object.defineProperty(f.document,'hidden',{value:false});
        if(change==='hidden')Object.defineProperty(f.document,'hidden',{value:true});
        if(change==='replaced list')f.list.id='obsolete';
        if(change==='reconnected button')f.document.body.append(original);
        if(change==='inactive')f.document.hasFocus=()=>false;
        if(change==='detached')f.list.remove();
        if(change==='pagehide')transition(f,'pagehide',true);
        if(change==='focus moved')folder.focus();
      };
      await f.refresh(async()=>false);
      assert.equal(f.document.activeElement,change==='focus moved'?folder:f.document.body);
    });
  }

  test('the focused Downloads keyboard retry hands off to Search before the error card unmounts', async t=>{
    const f=fixture(html,t,async()=>{throw Error('Owned read failure');});
    showRecoveryCard(f);await settle();
    Object.defineProperty(f.document,'hidden',{value:false});
    const [query,filter]=updateFilters(f,'slow','active');
    const retry=f.list.querySelector('.dx-error button');
    let resolve;
    f.invoke.set('dex:downloads',()=>new Promise(r=>{resolve=r;}));
    retry.focus();retry.click();
    assert.ok(resolve);
    assert.equal(retry.isConnected,false);
    assert.equal(f.document.activeElement,query);
    filter.focus();
    resolve(null);await settle();
    assert.equal(f.document.activeElement,filter,'a later failure must not retake focus');
    const again=f.list.querySelector('.dx-error button');
    assert.equal(again?.textContent,'Try again');
    f.invoke.set('dex:downloads',async()=>[active(),complete(1)]);
    again.focus();again.click();await settle();
    assert.equal(f.document.activeElement,query);
    assert.equal(query.value,'slow');
    assert.equal(filter.value,'active');
    assert.equal(f.list.querySelectorAll('.dl-row').length,1);
    assert.deepEqual(f.calls.filter(([ch])=>ch.startsWith('dex:download-')),[]);
  });

  test('Downloads does not redirect focus from pointer retry, another control, or a passive refresh', async t=>{
    const f=fixture(html,t,async()=>{throw Error('Owned read failure');});
    showRecoveryCard(f);await settle();
    Object.defineProperty(f.document,'hidden',{value:false});
    let retry=f.list.querySelector('.dx-error button');
    const query=f.document.getElementById('download-query');
    const filter=f.document.getElementById('download-filter');
    retry.focus();
    retry.dispatchEvent(new f.window.MouseEvent('click',{bubbles:true,detail:1}));
    await settle();
    assert.equal(f.document.activeElement,f.document.body);
    retry=f.list.querySelector('.dx-error button');
    filter.focus();retry.click();await settle();
    assert.equal(f.document.activeElement,filter);
    retry=f.list.querySelector('.dx-error button');
    retry.focus();
    f.invoke.delete('dex:downloads');
    await f.update([active()]);
    assert.notEqual(f.document.activeElement,query);
    assert.equal(f.list.querySelectorAll('.dl-row').length,1);
  });

  test('progress refresh keeps the focused action on the same active or finished download', async (t) => {
    const f = fixture(html, t);
    const finished = complete(1);
    await f.update([active(), finished]);
    const originalPause = button(f.list.children[0], 'Pause');
    originalPause.focus();
    await f.update([active({ received: 2400 }), finished]);
    assert.equal(f.document.activeElement, button(f.list.children[0], 'Pause'));
    assert.notEqual(f.document.activeElement, originalPause);

    const open = button(f.list.children[1], 'Open');
    open.focus();
    await f.update([active({ received: 2500 }), finished]);
    assert.equal(f.document.activeElement, open);
    assert.equal(button(f.list.children[1], 'Open'), open);

    const renamed = complete(1, { fileName: 'renamed.txt' });
    await f.update([renamed, active({ received: 2600 })]);
    assert.equal(f.document.activeElement, button(f.list.children[0], 'Open'));
    assert.equal(f.list.children[0].querySelector('.dl-title').textContent, 'renamed.txt');
  });

  test('refresh follows Pause to Resume, falls back to search on removal, and leaves deliberate focus changes alone', async (t) => {
    const f = fixture(html, t);
    const search = f.document.getElementById('download-query');
    const filter = f.document.getElementById('download-filter');
    await f.update([active(), complete(1)]);
    button(f.list.children[0], 'Pause').focus();
    await f.update([active({ state: 'paused' }), complete(1)]);
    assert.equal(f.document.activeElement, button(f.list.children[0], 'Resume'));
    await f.update([active({ state: 'paused', canResume: false }), complete(1)]);
    assert.equal(f.document.activeElement, search, 'do not redirect to Cancel or Delete when Resume is disabled');
    button(f.list.children[1], 'Open').focus();
    await f.update([active()]);
    assert.equal(f.document.activeElement, search);

    button(f.list.children[0], 'Pause').focus();
    let resolve;
    f.invoke.set('dex:downloads', () => new Promise(r => { resolve = r; }));
    const refresh = f.update([]);
    filter.focus();
    filter.value = 'completed';
    filter.dispatchEvent(new f.window.Event('change'));
    resolve([complete(2)]);
    await refresh;
    assert.equal(f.document.activeElement, filter);
    assert.equal(f.list.children[0].querySelector('.dl-title').textContent, 'finished-2.txt');
  });

  test('Pause remains focusable before canResume and while activation is pending', async (t) => {
    const f = fixture(html, t);
    const running = active({ canResume: false });
    const paused = active({ state: 'paused' });
    await f.update([running]);
    const pause = button(f.list.children[0], 'Pause');
    assert.equal(pause.disabled, false);
    let finish;
    f.invoke.set('dex:download-pause', () => new Promise(resolve => { finish = resolve; }));
    pause.focus();
    const pending = pause.onclick();
    assert.equal(f.document.activeElement, pause);
    assert.equal(pause.disabled, false);
    assert.equal(pause.getAttribute('aria-disabled'), 'true');
    await f.update([running]);
    const replacement = button(f.list.children[0], 'Pause');
    assert.equal(f.document.activeElement, replacement);
    assert.equal(replacement.getAttribute('aria-disabled'), 'true');
    await replacement.onclick();
    assert.equal(f.calls.filter(([ch])=>ch==='dex:download-pause').length, 1);
    await f.update([paused]);
    const resume = button(f.list.children[0], 'Resume');
    assert.equal(f.document.activeElement, resume);
    finish(true);
    await pending;
    assert.equal(f.document.activeElement, button(f.list.children[0], 'Resume'));
    assert.equal(f.document.activeElement.getAttribute('aria-disabled'), null);
  });

  test('a held transfer key cannot repeat onto its replacement action after a repaint', async (t) => {
    const f = fixture(html, t);
    const trigger = (target, type, key, code, repeat = false) => target.dispatchEvent(
      new f.window.KeyboardEvent(type, { key, code, repeat, bubbles: true, cancelable: true }));
    const progressing = active({ canResume: false });
    const paused = active({ state: 'paused' });
    const finished = complete(1, { id: progressing.id, fileName: progressing.fileName });
    for (const [start, result, action, next, key, code] of [
      [progressing, paused, 'Pause', 'Resume', 'Enter', 'Enter'],
      [paused, progressing, 'Resume', 'Pause', 'Enter', 'NumpadEnter'],
      [progressing, paused, 'Pause', 'Resume', ' ', 'Space'],
    ]) {
      await f.update([start]);
      const old = button(f.list.children[0], action);
      old.focus();
      assert.equal(trigger(old, 'keydown', key, code, true), false);
      assert.equal(trigger(old, 'keydown', key, code), true, 'a deliberate transfer can activate');
      await f.update([result]);
      const replacement = button(f.list.children[0], next);
      assert.equal(f.document.activeElement, replacement);
      assert.equal(trigger(replacement, 'keydown', key, code, true), false);
      await f.update([finished,complete(2,{state:'cancelled'})]);
      const open = button(f.list.children[0], 'Open');
      assert.equal(f.document.activeElement, open);
      assert.equal(trigger(open, 'keydown', key, code, true), false, 'do not open on the transfer key repeat');
      const query = f.document.getElementById('download-query');
      assert.equal(trigger(query, 'keyup', key, code), true, 'release may take place outside the list');
      assert.equal(trigger(open, 'keydown', key, code), true);
      assert.equal(trigger(open, 'keydown', key, code, true), false, 'a fresh Open press owns its repeats');
      trigger(open, 'keyup', key, code);
      const other = button(f.list, 'Retry');
      assert.equal(trigger(other, 'keydown', key, code, true), true, 'an unrelated repeat is not captured');
    }
  });

  const retryFixture = t => {
    const f=fixture(html,t);
    // JSDOM starts prerendered. Model the visible Downloads document.
    Object.defineProperty(f.document,'hidden',{value:false,configurable:true});
    return f;
  };
  const retryChannel = 'dex:download-retry';
  const retries = f => f.calls.filter(([channel]) => channel === retryChannel);
  const stopped = (changes = {}) => complete(1, {state:'cancelled', ...changes});

  for (const outcome of [true, false, 'reject']) {
    test('Retry owns one record across repaint and reconciliation on ' + outcome, async t => {
      const f = retryFixture(t);
      const row = stopped({state:outcome===false?'interrupted':'cancelled'});
      const reply = Promise.withResolvers(), read = Promise.withResolvers();
      await f.update([row]);
      const retry = () => button(f.list,'Retry');
      const original = retry();
      original.focus();
      f.invoke.set(retryChannel,()=>reply.promise);
      const pending = original.onclick();
      await f.update([{...row,received:42}]);
      assert.notEqual(retry(),original);
      retry().click();
      assert.deepEqual(retries(f),[[retryChannel,row.id]]);
      assert.equal(f.document.activeElement,retry());
      assert.equal(retry().getAttribute('aria-disabled'),'true');
      updateFilters(f,'missing','');
      updateFilters(f,'','retryable');
      original.onclick();
      retry().click();
      const before = readCount(f);
      f.invoke.set('dex:downloads',()=>read.promise);
      if(outcome==='reject')reply.reject(Error('private IPC details'));
      else reply.resolve(outcome);
      await settle();
      assert.equal(readCount(f),before+1);
      retry().click();
      assert.deepEqual(retries(f),[[retryChannel,row.id]]);
      const query = f.document.getElementById('download-query');
      query.focus();
      read.resolve([row]);
      await pending;
      assert.equal(f.document.activeElement,query);
      assert.equal(retry().hasAttribute('aria-disabled'),false);
      assert.doesNotMatch(f.list.textContent,/private IPC details|Complete/);
      const status=f.document.getElementById('download-transfer-status');
      assert.equal(status.textContent,outcome===true?'':outcome===false?
        'Could not retry “finished-1.txt”.':
        'Could not confirm the retry for “finished-1.txt”. Check Downloads before trying again.');
      await original.onclick();
      assert.deepEqual(retries(f),[[retryChannel,row.id]]);
      if(outcome!==true){
        f.invoke.set(retryChannel,()=>true);
        await retry().onclick();
        assert.equal(status.textContent,'');
        assert.deepEqual(retries(f),Array(2).fill([retryChannel,row.id]));
      }
    });
  }

  for(const [key,code] of [['Enter','Enter'],[' ','Space']]){
    test('Retry guards held '+code+' through fast settlement and release', async t=>{
      const f=retryFixture(t);
      const row=stopped(), retry=()=>button(f.list,'Retry');
      const dispatch=(type,repeat=false)=>retry().dispatchEvent(new f.window.KeyboardEvent(
        type,{key,code,repeat,bubbles:true,cancelable:true}));
      await f.update([row]);
      const reply=Promise.withResolvers();
      f.invoke.set(retryChannel,()=>reply.promise);
      retry().focus();
      assert.equal(dispatch('keydown'),true);
      // Model Enter's default click or a pointer click while Space is down.
      retry().click();
      await f.update([row]);
      assert.equal(dispatch('keydown',true),false);
      assert.equal(dispatch('keyup'),true);
      const armed=dispatch('keydown');
      assert.equal(armed,false,'pending Retry must not arm Space');
      reply.resolve(false);
      await settle();
      assert.equal(f.document.activeElement,retry());
      assert.equal(dispatch('keydown',true),false);
      if(dispatch('keyup')&&armed&&key===' ')retry().click();
      assert.deepEqual(retries(f),[[retryChannel,row.id]]);
      assert.equal(dispatch('keydown'),true);
      if(key==='Enter'){
        retry().click();
        await settle();
        assert.equal(dispatch('keydown',true),false,'fast failure cannot repeat on the replacement');
      }
      assert.equal(dispatch('keyup'),true);
      if(key===' ')retry().click();
      await settle();
      assert.deepEqual(retries(f),Array(2).fill([retryChannel,row.id]));
    });
  }

  test('Retry is independent of peer Retry, Delete and active controls', async t=>{
    const f=retryFixture(t);
    const a=stopped(), b=complete(2,{state:'interrupted'});
    const held=Promise.withResolvers();
    await f.update([a,b]);
    f.invoke.set(retryChannel,id=>id===a.id?held.promise:true);
    f.invoke.set('dex:confirm',()=>false);
    const pending=button(f.list,'Retry').onclick();
    await button(f.list,'Delete').onclick();
    const peer=button(f.list.children[1],'Retry');
    peer.focus();
    await peer.onclick();
    assert.equal(button(f.list,'Retry').getAttribute('aria-disabled'),'true');
    await f.update([{...a,state:'progressing',active:true},b]);
    assert.equal(button(f.list,'Cancel').hasAttribute('aria-disabled'),false);
    held.resolve(true);
    await pending;
    assert.equal(f.document.activeElement,button(f.list.children[1],'Retry'));
    assert.deepEqual(structuredClone(f.calls.filter(([c])=>c!=='dex:downloads')),[
      [retryChannel,a.id],['dex:confirm',{message:'Delete '+a.fileName+'?'}],[retryChannel,b.id]]);
  });

  test('Retry does not follow a reused ID, detached control or ineligible row', async t=>{
    const f=retryFixture(t);
    const a=stopped(), b=stopped({url:'https://example.invalid/replacement'});
    const old=Promise.withResolvers(), current=Promise.withResolvers();
    await f.update([a]);
    f.invoke.set(retryChannel,()=>old.promise);
    const stale=button(f.list,'Retry');
    stale.focus();
    const first=stale.onclick();
    await f.update([b]);
    assert.equal(f.document.activeElement,f.document.getElementById('download-query'));
    f.invoke.set(retryChannel,()=>current.promise);
    const fresh=button(f.list,'Retry');
    assert.equal(fresh.hasAttribute('aria-disabled'),false);
    const second=fresh.onclick();
    const reads=readCount(f);
    old.resolve(true);
    await first;
    assert.equal(readCount(f),reads);
    assert.equal(fresh.getAttribute('aria-disabled'),'true');
    fresh.click();
    fresh.focus();
    await f.update([{...b,active:true,state:'progressing',canResume:false}]);
    assert.equal(f.document.activeElement,button(f.list,'Pause'));
    current.resolve(false);
    await second;
    assert.equal(f.document.getElementById('download-transfer-status').textContent,'');
    for(const changes of [{url:''},{active:true},{state:'completed'}]){
      await f.update([{...b,...changes}]);
      assert.equal(button(f.list,'Retry'),undefined);
      await stale.onclick();
      await fresh.onclick();
    }
    assert.deepEqual(retries(f),Array(2).fill([retryChannel,a.id]));
  });

  const retryStatus=f=>f.document.getElementById('download-transfer-status').textContent;
  const interrupted=stopped({state:'interrupted'});
  const refused='Could not retry “finished-1.txt”.';
  const uncertain='Could not confirm the retry for “finished-1.txt”. Check Downloads before trying again.';
  async function failedRetryRead(t,outcome=false){
    const f=retryFixture(t);
    showRecoveryCard(f);
    await f.update([interrupted]);
    f.invoke.set(retryChannel,()=>{
      if(outcome==='reject')return Promise.reject(Error('private acknowledgement'));
      if(outcome==='throw')throw Error('private bridge');
      return outcome;
    });
    f.invoke.set('dex:downloads',async()=>{throw Error('private refresh');});
    const retry=button(f.list,'Retry');
    retry.focus();
    await retry.onclick();
    assert.equal(retryStatus(f),'');
    assert.ok(button(f.list,'Try again'));
    return f;
  }
  for(const outcome of [false,'reject','throw',true]){
    test('Retry feedback after repeated failed refresh and recovery: '+outcome,async t=>{
      const f=await failedRetryRead(t,outcome);
      const card=()=>button(f.list,'Try again');
      const firstFocus=f.document.activeElement===card();
      const error=f.list.textContent;
      card().focus();
      card().click();
      await settle();
      assert.equal(f.document.activeElement,f.document.getElementById('download-query'));
      const secondError=f.list.textContent;
      f.invoke.delete('dex:downloads');
      card().click();
      await settle();
      assert.equal(retryStatus(f),outcome===true?'':outcome===false?refused:uncertain);
      assert.equal(firstFocus,true);
      assert.doesNotMatch(error+secondError+f.document.body.textContent,/private /);
      assert.equal(button(f.list,'Retry').hasAttribute('aria-disabled'),false);
      assert.deepEqual(retries(f),[[retryChannel,interrupted.id]]);
      f.invoke.set(retryChannel,()=>true);
      await button(f.list,'Retry').onclick();
      assert.equal(retryStatus(f),'');
      assert.equal(retries(f).length,2);
    });
  }

  test('Retry feedback waits for a visible matching row through search, filter and tab hiding',async t=>{
    const f=await failedRetryRead(t);
    f.invoke.delete('dex:downloads');
    updateFilters(f,'absent','');
    await f.update([interrupted]);
    assert.equal(retryStatus(f),'');
    updateFilters(f,'absent','active');
    updateFilters(f,'','active');
    assert.equal(retryStatus(f),'');
    const visibility=hidden=>{
      Object.defineProperty(f.document,'hidden',{value:hidden,configurable:true});
      f.document.dispatchEvent(new f.window.Event('visibilitychange'));
    };
    visibility(true);
    updateFilters(f,'','');
    assert.equal(retryStatus(f),'');
    visibility(false);
    assert.equal(retryStatus(f),refused);
    assert.equal(retries(f).length,1);
  });

  test('Retry feedback expires on removal, replacement, lost eligibility or view disposal',async t=>{
    for(const changes of [null,{at:42},{url:''},{active:true},{state:'completed'}]){
      const f=await failedRetryRead(t);
      f.invoke.delete('dex:downloads');
      await f.update(changes?[{...interrupted,...changes}]:[]);
      await f.update([interrupted]);
      assert.equal(retryStatus(f),'');
      assert.equal(retries(f).length,1);
    }
    for(const cached of [true,false]){
      const f=await failedRetryRead(t,'reject');
      transition(f,'pagehide',cached);
      f.invoke.delete('dex:downloads');
      transition(f,'pageshow',cached);
      await settle();
      assert.equal(retryStatus(f),'');
      assert.equal(retries(f).length,1);
      if(cached)assert.equal(button(f.list,'Retry').hasAttribute('aria-disabled'),false);
    }
  });

  test('Retry feedback survives a superseding failed read and a stale empty reply',async t=>{
    const f=retryFixture(t),read=Promise.withResolvers();
    showRecoveryCard(f);
    await f.update([interrupted]);
    f.invoke.set(retryChannel,()=>false);
    f.invoke.set('dex:downloads',()=>read.promise);
    const pending=button(f.list,'Retry').onclick();
    await settle();
    f.invoke.set('dex:downloads',async()=>{throw Error('unavailable');});
    await f.update([]);
    read.resolve([]);
    await pending;
    f.invoke.delete('dex:downloads');
    await f.update([interrupted]);
    assert.equal(retryStatus(f),refused);
    assert.equal(retries(f).length,1);
  });

  test('Retry feedback yields to newer Retry or Pause while its row is filtered out',async t=>{
    for(const pause of [false,true]){
      const f=await failedRetryRead(t);
      f.invoke.delete('dex:downloads');
      const peer=pause?active():stopped({id:'peer',fileName:'peer.txt'});
      updateFilters(f,pause?'slow':'peer','');
      await f.update([interrupted,peer]);
      f.invoke.set(retryChannel,()=>false);
      await button(f.list,pause?'Pause':'Retry').onclick();
      updateFilters(f,'','');
      assert.equal(retryStatus(f),pause?'':'Could not retry “peer.txt”.');
      assert.deepEqual(f.calls.filter(([name])=>name.startsWith('dex:download-')),
        [[retryChannel,interrupted.id],[pause?'dex:download-pause':retryChannel,peer.id]]);
    }
  });

  test('Retry feedback from a late rejection cannot overwrite a newer refusal',async t=>{
    const f=retryFixture(t),late=Promise.withResolvers();
    await f.update([interrupted,stopped({id:'peer',fileName:'peer.txt'})]);
    f.invoke.set(retryChannel,id=>id==='peer'?false:late.promise);
    const pending=button(f.list,'Retry').onclick();
    const peer=button(f.list.children[1],'Retry');
    peer.focus();
    await peer.onclick();
    late.reject(Error('private acknowledgement'));
    await pending;
    assert.equal(retryStatus(f),'Could not retry “peer.txt”.');
    assert.equal(f.document.activeElement,button(f.list.children[1],'Retry'));
    assert.equal(retries(f).length,2);
  });

  test('Retry feedback waits through a hidden recovery, announces once and clears on removal',async t=>{
    const f=await failedRetryRead(t,'reject');
    const status=f.document.getElementById('download-transfer-status');
    const changes=new f.window.MutationObserver(()=>{});
    changes.observe(status,{childList:true});
    f.invoke.delete('dex:downloads');
    Object.defineProperty(f.document,'hidden',{value:true,configurable:true});
    f.document.dispatchEvent(new f.window.Event('visibilitychange'));
    await f.update([interrupted]);
    assert.equal(retryStatus(f),'');
    Object.defineProperty(f.document,'hidden',{value:false});
    f.document.dispatchEvent(new f.window.Event('visibilitychange'));
    assert.equal(retryStatus(f),uncertain);
    assert.equal(changes.takeRecords().length,1);
    f.document.dispatchEvent(new f.window.Event('visibilitychange'));
    assert.equal(changes.takeRecords().length,0);
    changes.disconnect();
    await f.update([]);
    assert.equal(retryStatus(f),'');
    assert.equal(retries(f).length,1);
  });

  test('Retry feedback cannot outlive pagehide during recovery or a detached list',async t=>{
    for(const close of [true,false]){
      const f=await failedRetryRead(t);
      const read=Promise.withResolvers();
      f.invoke.set('dex:downloads',()=>read.promise);
      const pending=f.update([interrupted]);
      if(close)transition(f,'pagehide',false);
      else f.list.remove();
      read.resolve([interrupted]);
      await pending;
      assert.equal(retryStatus(f),'');
      assert.equal(retries(f).length,1);
    }
  });

  test('Retry waits for the winning read and recovers after a read error', async t=>{
    const f=retryFixture(t);
    const row=stopped(), first=Promise.withResolvers(), latest=Promise.withResolvers();
    await f.update([row]);
    f.invoke.set('dex:downloads',()=>first.promise);
    const pending=button(f.list,'Retry').onclick();
    await settle();
    f.invoke.set('dex:downloads',()=>latest.promise);
    const winning=f.update([row]);
    first.resolve([row]);
    await pending;
    button(f.list,'Retry').click();
    assert.deepEqual(retries(f),[[retryChannel,row.id]]);
    latest.reject(Error('list unavailable'));
    await winning;
    f.invoke.delete('dex:downloads');
    await f.update([row]);
    await button(f.list,'Retry').onclick();
    assert.deepEqual(retries(f),Array(2).fill([retryChannel,row.id]));
  });

  test('Retry rejects hidden, restored stale and disconnected list controls', async t=>{
    const f=retryFixture(t);
    const row=stopped(), reply=Promise.withResolvers(), restore=Promise.withResolvers();
    await f.update([row]);
    const original=button(f.list,'Retry');
    let hidden=true;
    Object.defineProperty(f.document,'hidden',{get:()=>hidden});
    f.document.dispatchEvent(new f.window.Event('visibilitychange'));
    await original.onclick();
    assert.deepEqual(retries(f),[]);
    hidden=false;
    f.document.dispatchEvent(new f.window.Event('visibilitychange'));
    f.invoke.set(retryChannel,()=>reply.promise);
    const pending=original.onclick();
    const before=readCount(f);
    transition(f,'pagehide',true);
    reply.resolve(false);
    await pending;
    f.invoke.set('dex:downloads',()=>restore.promise);
    transition(f,'pageshow',true);
    original.click();
    restore.resolve([row]);
    await settle();
    assert.equal(readCount(f),before+1);
    const fresh=button(f.list,'Retry');
    assert.notEqual(fresh,original);
    assert.equal(fresh.hasAttribute('aria-disabled'),false);
    f.list.remove();
    await fresh.onclick();
    assert.deepEqual(retries(f),[[retryChannel,row.id]]);
  });

  test('rejected live commands show a named failure and retry against the authoritative row', async (t) => {
    const f = fixture(html, t);
    const status = f.document.getElementById('download-transfer-status');
    const peer = complete(2);
    for (const [label, changes] of [
      ['Pause', {canResume:false}], ['Resume', {state:'paused'}], ['Cancel', {canResume:false}],
    ]) {
      const channel = 'dex:download-' + label.toLowerCase();
      const initial = active(changes);
      f.invoke.delete('dex:downloads');
      await f.update([initial, peer]);
      const stablePeer = f.list.children[1];
      const control = button(f.list.children[0], label);
      const priorReads = f.calls.filter(([name])=>name==='dex:downloads').length;
      f.invoke.set(channel,async () => {throw Error('Private fixture path not for display');});
      control.focus();
      await control.onclick();
      assert.equal(f.calls.filter(([name])=>name==='dex:downloads').length, priorReads+1);
      assert.equal(status.textContent, 'Could not '+label.toLowerCase()+' “slow-transfer.bin”.');
      assert.equal(status.getAttribute('role'),'status');
      assert.equal(f.document.activeElement,button(f.list.children[0], label));
      assert.equal(f.list.children[1],stablePeer);

      // A separate retry can be refused because the item already completed.
      // The authoritative model, not an optimistic success/error, decides.
      f.invoke.set(channel,async () => false);
      f.invoke.set('dex:downloads',async () => [complete(1,{id:initial.id,fileName:initial.fileName}),peer]);
      await button(f.list.children[0],label).onclick();
      assert.equal(status.textContent,'');
      assert.equal(f.list.children[0].querySelector('.st').textContent,'Complete');
      assert.equal(f.document.activeElement,button(f.list.children[0],'Open'));
      assert.equal(f.list.children[1],stablePeer);
      assert.deepEqual(f.calls.filter(([name])=>name===channel),[[channel,initial.id],[channel,initial.id]]);
    }
  });

  test('Cancel keeps focus and its own pending target across progress redraws', async (t) => {
    const f = fixture(html, t);
    const status = f.document.getElementById('download-transfer-status');
    const running = active({canResume:false});
    const peer = active({id:'peer',fileName:'peer.bin',canResume:false});
    const pause = Promise.withResolvers(), cancel = Promise.withResolvers();
    await f.update([running,peer]);
    f.invoke.set('dex:download-pause',()=>pause.promise);
    f.invoke.set('dex:download-cancel',()=>cancel.promise);
    const pauseIntent = button(f.list.children[0],'Pause').onclick();
    const origin = button(f.list.children[0],'Cancel');
    assert.equal(origin.hasAttribute('aria-disabled'),false,'Cancel is separate from Pause/Resume');
    origin.focus();
    const key = (target,type,repeat=false) => target.dispatchEvent(new f.window.KeyboardEvent(
      type,{key:'Enter',code:'Enter',repeat,bubbles:true,cancelable:true}));
    assert.equal(key(origin,'keydown'),true);
    const cancelIntent = origin.onclick();
    assert.equal(f.document.activeElement,origin);
    assert.equal(origin.disabled,false);
    assert.equal(origin.getAttribute('aria-disabled'),'true');

    await f.update([active({received:2300,canResume:false}),peer]);
    const rebuilt = button(f.list.children[0],'Cancel');
    assert.notEqual(rebuilt,origin);
    assert.equal(f.document.activeElement,rebuilt);
    assert.equal(rebuilt.getAttribute('aria-disabled'),'true');
    assert.equal(button(f.list.children[1],'Cancel').hasAttribute('aria-disabled'),false);
    await rebuilt.onclick();
    assert.deepEqual(f.calls.filter(([name])=>name==='dex:download-cancel'),[['dex:download-cancel',running.id]]);
    pause.reject(Error('Older pause failed'));
    await pauseIntent;
    assert.equal(status.textContent,'','older error does not supersede the newer Cancel');
    assert.equal(button(f.list.children[0],'Cancel').getAttribute('aria-disabled'),'true');
    f.invoke.set('dex:downloads',async () => [active({active:false,canResume:false,state:'cancelled'}),peer]);
    cancel.resolve(true);
    await cancelIntent;

    assert.equal(f.list.children[0].querySelector('.st').textContent,'Cancelled');
    const retry = button(f.list.children[0],'Retry');
    assert.equal(f.document.activeElement,retry);
    assert.equal(key(retry,'keydown',true),false,'a held Cancel cannot start a retry');
    assert.equal(key(retry,'keyup'),true);
    assert.equal(key(retry,'keydown'),true,'a separate deliberate action is not prevented');
    assert.equal(status.textContent,'');
    assert.equal(f.list.children[1].querySelector('.st').textContent,'Downloading');
  });

  test('Downloads announces a committed empty filter once, not on repeated progress or IME edits', async (t) => {
    const f = fixture(html, t);
    const status = f.document.getElementById('search-status');
    const search = f.document.getElementById('download-query');
    assert.equal(status.getAttribute('role'), 'status');
    assert.equal(status.getAttribute('aria-atomic'), 'true');
    assert.equal(status.textContent, '');
    const changes = [];
    const observer = new f.window.MutationObserver(()=>changes.push(status.textContent));
    observer.observe(status,{childList:true});
    t.after(()=>observer.disconnect());
    const searchFor = (value, isComposing = false) => {
      search.value = value;
      search.dispatchEvent(new f.window.InputEvent('input',{isComposing}));
    };
    await f.update([]);
    assert.equal(status.textContent, '');
    await f.update([active()]);
    search.focus();
    searchFor('nothing', true);
    await f.update([active({ received: 2000 })]);
    assert.equal(status.textContent, '');
    assert.equal(f.list.querySelector('.dl-title').textContent, 'slow-transfer.bin');
    search.dispatchEvent(new f.window.CompositionEvent('compositionend'));
    await f.update([active({ received: 2500 })]);
    searchFor('another miss');
    await settle();
    assert.deepEqual(changes, ['No downloads match']);
    searchFor('slow');await settle();
    searchFor('none again');await settle();
    assert.deepEqual(changes, ['No downloads match', '', 'No downloads match']);
    assert.equal(f.document.activeElement, search);
  });

  const remove = 'dex:download-delete';
  const feedback = f => f.list.querySelector('.dl-delete-status')?.textContent;
  const deletes = f => f.calls.filter(([channel]) => channel === remove);

  for (const [name, reply, expected] of [
    ['rejection', () => Promise.reject(Error('IPC /secret')), /confirm deletion/],
    ['busy', () => ({ok:false, reason:'busy'}), /busy/],
    ['refusal', () => ({ok:false, reason:'shared-path', error:'IPC /secret'}), /Could not delete/],
    ['unknown', () => ({ok:true}), /confirm deletion/],
    ['missing', () => undefined, /confirm deletion/],
  ]) test('Delete handles ' + name + ' and retries only after confirmation', async t => {
    const f = fixture(html,t);
    await f.update([complete(1)]);
    const control = button(f.list,'Delete');
    control.focus();
    f.invoke.set(remove,reply);
    await control.onclick();
    assert.match(feedback(f),expected);
    assert.match(feedback(f),/Try Delete again/);
    assert.doesNotMatch(f.list.textContent,/secret|IPC/);
    assert.equal(f.document.activeElement,control);
    f.invoke.set('dex:confirm',()=>false);
    await control.onclick();
    assert.equal(deletes(f).length,1);
    f.invoke.set('dex:confirm',()=>true);
    f.invoke.set(remove,()=>true);
    f.invoke.set('dex:downloads',()=>[]);
    await control.onclick();
    assert.deepEqual(deletes(f),[[remove,'done-1'],[remove,'done-1']]);
    assert.equal(f.list.querySelector('.dl-row'),null);
    assert.equal(f.document.activeElement.id,'download-query');
  });

  test('Delete guards confirmation, dispatch and refresh across progress paints and key repeats', async t => {
    const f = fixture(html,t);
    const confirm = Promise.withResolvers(), result = Promise.withResolvers(), read = Promise.withResolvers();
    await f.update([active()]);
    const control = () => button(f.list,'Delete');
    const blocked = (key,repeat) => !control().dispatchEvent(new f.window.KeyboardEvent('keydown',{key,repeat,bubbles:true,cancelable:true}));
    f.invoke.set('dex:confirm',()=>confirm.promise);
    f.invoke.set(remove,()=>result.promise);
    control().focus();
    assert.equal(blocked('Enter',false),false);
    const operation = control().onclick();
    control().click();
    assert.equal(f.calls.filter(([c])=>c==='dex:confirm').length,1);
    confirm.resolve(true);
    await settle();
    await f.update([active({received:2048}),complete(2)]);
    assert.equal(f.document.activeElement,control());
    assert.equal(blocked(' ',false),true);
    control().click();
    f.invoke.set('dex:downloads',()=>read.promise);
    result.resolve(true);
    await settle();
    control().click();
    read.resolve([active({active:false,state:'cancelled'})]);
    await operation;
    assert.match(feedback(f),/still listed/);
    assert.equal(blocked('Enter',true),true);
    assert.equal(blocked(' ',true),true);
    assert.deepEqual(deletes(f),[[remove,'moving']]);
    assert.equal(control().hasAttribute('aria-disabled'),false);
    f.invoke.delete('dex:downloads');
    await f.update([]);
    assert.equal(feedback(f),undefined);
  });

  for (const change of ['filter','pagehide','replacement','detached']) test('Delete drops stale feedback after '+change, async t => {
    const f = fixture(html,t);
    const result = Promise.withResolvers();
    await f.update([complete(1)]);
    f.invoke.set(remove,()=>result.promise);
    const operation = button(f.list,'Delete').onclick();
    await settle();
    if(change==='filter'){updateFilters(f,'none','');updateFilters(f,'','');}
    if(change==='pagehide')f.window.dispatchEvent(new f.window.Event('pagehide'));
    if(change==='replacement')await f.update([complete(1,{path:'/other'})]);
    if(change==='detached')f.list.remove();
    const calls = f.calls.length;
    result.resolve({ok:false,reason:'busy'});
    await operation;
    assert.equal(f.calls.length,calls);
    assert.equal(feedback(f),'');
    assert.equal(button(f.list,'Delete').hasAttribute('aria-disabled'),false);
  });

  test('Delete keeps Open feedback and hides native errors in replies, records and recovery', async t => {
    const f = fixture(html,t);
    showRecoveryCard(f);
    await f.update([complete(1)]);
    f.invoke.set('dex:download-open',()=>false);
    await button(f.list,'Open').onclick();
    const error = 'IPC EACCES /secret';
    f.invoke.set(remove,()=>({ok:false,error}));
    f.invoke.set('dex:downloads',()=>[complete(1,{error})]);
    await button(f.list,'Delete').onclick();
    assert.match(f.list.querySelector('.dl-open-status').textContent,/Could not open/);
    assert.match(feedback(f),/Could not delete/);
    assert.doesNotMatch(f.list.textContent,/IPC|secret|EACCES/);
    f.invoke.set(remove,()=>true);
    f.invoke.set('dex:downloads',()=>{throw Error(error);});
    button(f.list,'Delete').focus();
    await button(f.list,'Delete').onclick();
    assert.doesNotMatch(f.list.textContent,/IPC|secret|EACCES|deleted/i);
    const retry = f.list.querySelector('.dx-error button');
    assert.equal(f.document.activeElement,retry);
    f.invoke.delete('dex:downloads');
    retry.click();
    await settle();
    assert.equal(feedback(f),'');
    assert.equal(deletes(f).length,2);
  });

  for (const change of ['search','filter','hide','popup','newer notification','pagehide','replaced']) {
    test('Delete read ordering across '+change, async t => {
      const f = fixture(html,t);
      const rows = [complete(1),active()];
      await f.update(rows);
      const result = Promise.withResolvers(), older = Promise.withResolvers(), newer = Promise.withResolvers();
      f.invoke.set(remove,()=>result.promise);
      const reads = [older.promise,newer.promise];
      f.invoke.set('dex:downloads',()=>reads.shift());
      let queued;
      f.window.setTimeout = fn => { queued=fn; };
      const notify = () => { f.hooks.get('dex:downloads-updated')(); return queued(); };
      const op = button(f.list,'Delete').onclick();
      await settle();
      const later = change==='newer notification';
      const first = later ? null : notify();
      result.resolve(true);
      await settle();
      const second = later ? notify() : null;
      assert.equal(reads.length,0);
      if(change==='search')updateFilters(f,'slow','');
      if(change==='filter')updateFilters(f,'','active');
      if(change==='hide'){
        Object.defineProperty(f.document,'hidden',{value:true});
        f.document.dispatchEvent(new f.window.Event('visibilitychange'));
      }
      if(change==='popup')f.window.dispatchEvent(new f.window.Event('blur'));
      if(change==='pagehide')f.window.dispatchEvent(new f.window.Event('pagehide'));
      if(change==='replaced')f.list.replaceWith(f.list.cloneNode(false));
      newer.resolve([active()]);
      await (later ? second : op);
      older.resolve(rows);
      await (later ? op : first);
      if(change==='search'||change==='filter')updateFilters(f,'','');
      const closed = change==='pagehide'||change==='replaced';
      assert.equal(f.list.querySelectorAll('.dl-row').length,closed?2:1);
      assert.doesNotMatch(f.list.textContent,/deleted|still listed|try delete/i);
    });
  }

  test('Delete shields only new target errors through notifications and delayed cancellation', async t => {
    const f = fixture(html,t);
    const other = complete(2,{error:'Check your save folder.'});
    await f.update([active({error:'Existing hint'}),other]);
    const result = Promise.withResolvers();
    f.invoke.set(remove,()=>result.promise);
    const op = button(f.list,'Delete').onclick();
    await settle();
    const cancelled = active({state:'cancelled',active:false,error:'Existing hint'});
    await f.update([cancelled,other]);
    assert.match(f.list.textContent,/Existing hint/);
    result.resolve(true);
    await op;
    await f.update([{...cancelled,error:'EACCES /secret'},other]);
    assert.match(feedback(f),/Could not delete/);
    updateFilters(f,'finished','');updateFilters(f,'','');
    assert.doesNotMatch(f.list.textContent,/EACCES|secret|still listed/);
    assert.match(f.list.textContent,/Check your save folder/);
    await f.update([{...cancelled,path:'/different',error:'Replacement hint'},other]);
    assert.match(f.list.textContent,/Replacement hint/);
  });

  test('Delete notification before the reply protects only the exact failed record', async t => {
    const f = fixture(html,t);
    await f.update([complete(1)]);
    const result = Promise.withResolvers();
    f.invoke.set(remove,()=>result.promise);
    const op = button(f.list,'Delete').onclick();
    await settle();
    const error = 'EPERM /secret';
    await f.update([complete(1,{error}),complete(2,{error:'Other hint'})]);
    assert.doesNotMatch(f.list.textContent,/EPERM|secret/);
    assert.match(f.list.textContent,/Other hint/);
    result.resolve({ok:false,error});
    await op;
    assert.match(feedback(f),/Could not delete/);
    assert.doesNotMatch(f.list.textContent,/EPERM|secret/);
    f.invoke.set(remove,()=>({ok:false,reason:'busy'}));
    await button(f.list,'Delete').onclick();
    assert.match(feedback(f),/busy/);
    assert.doesNotMatch(f.list.textContent,/EPERM|secret/);
  });

  const transition = (f,type,persisted) => f.window.dispatchEvent(new f.window.PageTransitionEvent(type,{persisted}));
  const readCount = f => f.calls.filter(([c])=>c==='dex:downloads').length;

  test('Delete restores a persisted page with one fresh read and no replay', async t => {
    const f=fixture(html,t);
    await f.update([complete(1)]);
    const before=readCount(f);
    transition(f,'pageshow',false);
    const held=Promise.withResolvers();
    f.invoke.set('dex:downloads',()=>held.promise);
    const op=button(f.list,'Delete').onclick();
    await settle();
    assert.equal(readCount(f),before+1);
    transition(f,'pagehide',true);
    held.resolve([]);
    await op;
    assert.ok(button(f.list,'Delete'));
    f.invoke.set('dex:downloads',()=>[]);
    transition(f,'pageshow',true);
    transition(f,'pageshow',true);
    await settle();
    assert.equal(f.list.querySelector('.dl-row'),null);
    assert.equal(readCount(f),before+2);
    assert.equal(deletes(f).length,1);
    assert.equal(f.calls.filter(([c])=>c==='dex:confirm').length,1);
  });

  test('Delete restoration rejects earlier notifications and yields to newer ones', async t => {
    const f=fixture(html,t);
    await f.update([complete(1)]);
    const old=Promise.withResolvers(), restored=Promise.withResolvers();
    const reads=[old.promise,restored.promise,[active()]];
    f.invoke.set('dex:downloads',()=>reads.shift());
    let queued;
    f.window.setTimeout=fn=>{queued=fn;};
    const notify=f.hooks.get('dex:downloads-updated');
    notify();
    const first=queued();
    notify();
    const stale=queued;
    transition(f,'pagehide',true);
    notify();
    transition(f,'pageshow',true);
    stale();
    assert.equal(reads.length,1);
    notify();
    await queued();
    restored.resolve([]);
    old.resolve([complete(1)]);
    await first;
    await settle();
    assert.equal(f.list.querySelector('.dl-title').textContent,'slow-transfer.bin');
    const count=readCount(f);
    transition(f,'pagehide',false);
    transition(f,'pageshow',false);
    notify();
    await queued();
    assert.equal(readCount(f),count);
  });

  test('Delete retained cleanup failure is readable after leaving Active without a second announcement', async t => {
    const f=fixture(html,t);
    await f.update([active()]);
    updateFilters(f,'','active');
    const row=active({active:false,state:'cancelled'});
    f.invoke.set('dex:downloads',()=>[row]);
    await button(f.list,'Delete').onclick();
    assert.equal(f.list.querySelector('.dl-row'),null);
    const failed={...row,error:'EPERM /secret'};
    f.invoke.set('dex:downloads',()=>[failed]);
    let queued;
    f.window.setTimeout=fn=>{queued=fn;};
    f.hooks.get('dex:downloads-updated')();
    await queued();
    updateFilters(f,'','');
    const checkHint=()=>{
      assert.equal(f.list.textContent.match(/Could not delete/g)?.length,1);
      assert.doesNotMatch(f.list.textContent,/secret|EPERM|accepted/);
      assert.equal(feedback(f),'');
      assert.equal(f.list.querySelector('.dl-error').closest('[role=status]'),null);
    };
    checkHint();
    updateFilters(f,'','active');updateFilters(f,'','');
    checkHint();
    f.invoke.set('dex:confirm',()=>false);
    await button(f.list,'Delete').onclick();
    assert.equal(deletes(f).length,1);
    checkHint();
    f.invoke.set('dex:confirm',()=>true);
    f.invoke.set(remove,()=>({ok:false,reason:'busy'}));
    await button(f.list,'Delete').onclick();
    assert.match(feedback(f),/busy/);
    assert.doesNotMatch(f.list.textContent,/Could not delete|secret/);
    f.invoke.set(remove,()=>({ok:false,error:failed.error}));
    await button(f.list,'Delete').onclick();
    assert.match(feedback(f),/Could not delete/);
    assert.equal(f.list.textContent.match(/Could not delete/g).length,1);
    f.invoke.set(remove,()=>true);
    f.invoke.set('dex:downloads',()=>[]);
    await button(f.list,'Delete').onclick();
    assert.equal(deletes(f).length,4);
    assert.equal(f.list.querySelector('.dl-row'),null);
  });

  test('pending deletion, state changes, ordering and empty/error paths retain existing behavior', async (t) => {
    const f = fixture(html, t);
    const rows = [active(), complete(1), complete(2)];
    await f.update(rows);

    const old = f.list.children[1];
    let finishDelete;
    f.invoke.set('dex:download-delete', () => new Promise(resolve => { finishDelete = resolve; }));
    button(old, 'Delete').click();
    await settle();
    assert.equal(button(old, 'Delete').getAttribute('aria-disabled'), 'true');
    await f.update(rows);
    assert.equal(f.list.children[1], old);
    assert.equal(button(old, 'Delete').getAttribute('aria-disabled'), 'true');
    finishDelete(true);
    await settle();

    const changed = complete(1, { received: 8192, total: 8192, fileName: 'renamed.txt', path: '/tmp/renamed.txt', error: 'Could not move file' });
    const next = [active({ state: 'paused' }), changed, complete(2)];
    await f.update(next);
    assert.equal(f.list.children[0].querySelector('.st').textContent, 'Paused');
    assert.ok(button(f.list.children[0], 'Resume'));
    assert.equal(f.list.children[1].querySelector('.dl-title').textContent, 'renamed.txt');
    assert.equal(f.list.children[1].querySelector('.dl-path').textContent, '/tmp');
    assert.equal(f.list.children[1].querySelector('.dl-error').textContent, 'Could not move file');
    await f.update([changed, next[0]]);
    assert.equal(f.list.children[0].querySelector('.dl-title').textContent, 'renamed.txt');
    const prior = f.list.innerHTML;
    f.invoke.set('dex:downloads', () => Promise.reject(Error('Connection interrupted')));
    await f.update([]);
    assert.equal(f.list.innerHTML, prior);
    f.invoke.delete('dex:downloads');
    await f.update([]);
    assert.equal(f.list.children.length, 1);
    assert.equal(f.list.querySelector('.dx-empty b').textContent, 'No downloads yet');
  });
}
