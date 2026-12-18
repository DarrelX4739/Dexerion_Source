'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const repo = path.resolve(__dirname, '../../..');
const dir = path.join(repo, '.github/packaging/linux-installer');
const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
const script = fs.readFileSync(path.join(dir, 'view.js'), 'utf8');
const later = () => new Promise(resolve => setImmediate(resolve));
async function wizard(t, opts = {}) {
  const attempts = [], finishes = [];
  const dom = new JSDOM(html, { runScripts:'outside-only' });
  t.after(() => dom.window.close());
  const w = dom.window, d = w.document, $ = id => d.getElementById(id);
  let lastPrimaryAction;
  if (opts.finish) {
    const primary = $('primary');
    const addPrimaryListener = primary.addEventListener.bind(primary);
    primary.addEventListener = (type, listener, ...args) => addPrimaryListener(type,
      type === 'click' ? event => {
        lastPrimaryAction = listener.call(primary, event);
        // Keep a lost IPC response observable to this Finish test.
        lastPrimaryAction.catch(() => {});
      } : listener, ...args);
  }
  w.setup = {
    info:async () => ({ preview:false, defaultPath:'/home/fixture/Dexerion', ...opts }),
    target:opts.target ?? (async folder => ({ target:folder.endsWith('/Dexerion') ? folder : folder+'/Dexerion' })),
    browse:opts.browse,
    install:async dir => {
      attempts.push(dir);
      return opts.fail ? {error:'Folder unavailable'} : { warning:opts.warning };
    },
    finish:async launch => { finishes.push(launch); return opts.finish?.(launch) ?? {}; },
    close(){}, minimize(){}, onProgress(){},
  };
  w.eval(script);
  await later();
  const next = async () => { $('primary').click(); await later(); };
  const editPath = value => {
    const input = $('install-path');
    input.value = value;
    input.dispatchEvent(new w.Event('input', { bubbles:true }));
  };
  return { $, d, next, editPath, attempts, finishes, lastPrimaryAction:() => lastPrimaryAction };
}

test('Linux Setup identifies real stages and only starts after the exact path is confirmed', async t => {
  const { $, d, next, attempts, finishes } = await wizard(t);
  assert.match(d.querySelector('.stage-label').textContent, /Step 1 of 2/);
  assert.match(d.querySelector('.install-note').textContent, /existing Dexerion profile/);
  assert.deepEqual(attempts, []);
  await next();
  assert.match(d.querySelector('.stage-label').textContent, /Step 2 of 2/);
  assert.match(d.querySelector('.install-scope').textContent, /account only/);
  assert.deepEqual(attempts, []);
  $('install-path').value = '/home/fixture/alternate';
  await next();
  assert.equal($('install-path').value, '/home/fixture/alternate/Dexerion');
  assert.match($('path-status').textContent, /Install again/);
  assert.deepEqual(attempts, []);
  await next();
  assert.deepEqual(attempts, ['/home/fixture/alternate/Dexerion']);
  assert.equal($('heading').textContent, 'Dexerion is installed');
  assert.match(d.querySelector('.description').textContent, /applications menu/);
  assert.equal(d.querySelector('input[name=launch]').checked, true);
  assert.deepEqual(finishes, []);
  d.querySelector('input[name=launch]').checked = false;
  await next();
  assert.deepEqual(finishes, [false]);
});

test('preview and failed setup never present a real completed installation', async t => {
  const preview = await wizard(t,{preview:true});
  await preview.next();
  await preview.next();
  assert.equal(preview.$('heading').textContent, 'Preview complete');
  const launch = preview.d.querySelector('input[name=launch]');
  assert.equal(launch.checked,false);
  assert.equal(launch.disabled,true);
  await preview.next();
  assert.deepEqual(preview.finishes,[false]);

  const failed = await wizard(t,{fail:true});
  await failed.next();
  await failed.next();
  assert.equal(failed.$('heading').textContent, 'Installation could not be verified');
  assert.equal(failed.d.querySelector('.description').textContent, 'Folder unavailable');
  await failed.next();
  assert.equal(failed.$('heading').textContent, 'Install options');
  assert.deepEqual(failed.finishes,[]);
});

const installerPathA = '/home/fixture/Dexerion';
const installerPathB = '/home/fixture/alternate/Dexerion';
function deferred() {
  let resolve, reject;
  const promise = new Promise((a,b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
}

for (const [name, outcome] of [
  ['approved destination', {target:installerPathA}],
  ['normalized destination', {target:'/home/fixture/old-normalized/Dexerion'}],
  ['reported error', {error:'Old folder unavailable'}],
  ['rejected check', new Error('Setup target check interrupted')]
]) {
  test('editing the install path retires an old '+name, async t => {
    const pending = deferred(), checked = [];
    const w = await wizard(t,{target:folder => {
      checked.push(folder);
      return checked.length === 1 ? pending.promise : Promise.resolve({target:folder});
    }});
    await w.next();
    const first = w.next();
    assert.equal(w.d.body.getAttribute('aria-busy'),'true');
    w.editPath(installerPathB);
    if (outcome instanceof Error) pending.reject(outcome);
    else pending.resolve(outcome);
    await first;
    assert.deepEqual(checked,[installerPathA]);
    assert.deepEqual(w.attempts,[]);
    assert.equal(w.$('heading').textContent,'Install options');
    assert.equal(w.$('install-path').value,installerPathB);
    assert.equal(w.$('path-status').textContent,'');
    assert.equal(w.d.body.hasAttribute('aria-busy'),false);
    await w.next();
    assert.deepEqual(checked,[installerPathA,installerPathB]);
    assert.deepEqual(w.attempts,[installerPathB]);
  });
}

test('retyping the original path requires a fresh Install click', async t => {
  const pending = deferred(), checked = [];
  const w = await wizard(t,{target:folder => {
    checked.push(folder);
    return checked.length === 1 ? pending.promise : Promise.resolve({target:folder});
  }});
  await w.next();
  const first = w.next();
  w.editPath(installerPathB);
  w.editPath(installerPathA);
  pending.resolve({target:installerPathA});
  await first;
  assert.deepEqual(w.attempts,[]);
  assert.equal(w.$('install-path').value,installerPathA);
  await w.next();
  assert.deepEqual(checked,[installerPathA,installerPathA]);
  assert.deepEqual(w.attempts,[installerPathA]);
});

test('an unchanged path can still report a validation error and retry', async t => {
  const w = await wizard(t,{target:async () => ({error:'Folder unavailable'})});
  await w.next();
  await w.next();
  assert.equal(w.$('heading').textContent,'Install options');
  assert.equal(w.$('path-status').textContent,'Folder unavailable');
  assert.deepEqual(w.attempts,[]);
  assert.equal(w.d.body.hasAttribute('aria-busy'),false);
});

for (const [name, outcome] of [
  ['folder list',{current:installerPathA,folders:[]}],
  ['error',{error:'Old folder unavailable'}]
]) {
  test('editing the install path retires an old Browse '+name, async t => {
    const pending = deferred(), browsed = [], checked = [];
    const w = await wizard(t,{
      browse:folder => {
        browsed.push(folder);
        return browsed.length === 1 ? pending.promise : Promise.resolve({current:folder,folders:[]});
      },
      target:async folder => { checked.push(folder); return {target:folder}; }
    });
    await w.next();
    w.$('browse-button').click();
    w.editPath(installerPathB);
    await w.next(); // Install cannot start while the browse request is pending.
    assert.deepEqual(checked,[]);
    pending.resolve(outcome);
    await later();
    assert.deepEqual(browsed,[installerPathA]);
    assert.deepEqual(w.attempts,[]);
    assert.equal(w.$('heading').textContent,'Install options');
    assert.equal(w.$('install-path').value,installerPathB);
    assert.equal(w.$('path-status').textContent,'');
    assert.equal(w.d.body.hasAttribute('aria-busy'),false);
    w.$('browse-button').click();
    await later();
    assert.deepEqual(browsed,[installerPathA,installerPathB]);
    assert.equal(w.$('heading').textContent,'Choose a folder');
    assert.equal(w.d.querySelector('.current-folder').textContent,installerPathB);
  });
}

for (const requestedLaunch of [true, false]) {
  test('interrupted Finish reports unknown '+(requestedLaunch ? 'launch' : 'completion')+' without another launch', async t => {
    const pending = deferred();
    const warning = 'Shortcut creation could not be verified.';
    let requests = 0;
    const w = await wizard(t,{ warning, finish:() => ++requests === 1 ? pending.promise : {} });
    await w.next();
    await w.next();
    const launch = w.d.querySelector('input[name=launch]');
    launch.checked = requestedLaunch;
    assert.equal(w.$('ready-status').textContent,warning);
    w.$('primary').click();
    const first = w.lastPrimaryAction();
    launch.checked = !requestedLaunch;
    w.$('primary').click();
    assert.deepEqual(w.finishes,[requestedLaunch]);
    pending.reject(new Error('IPC response lost'));
    await assert.doesNotReject(first);
    assert.equal(w.$('heading').textContent,'Dexerion is installed');
    assert.equal(w.$('ready-status').textContent,requestedLaunch
      ? 'Setup could not confirm that Dexerion opened. Check for its window before opening it manually. '+warning
      : 'Setup could not confirm Finish. You can close this window. '+warning);
    assert.equal(launch.checked,false);
    assert.equal(launch.disabled,true);
    assert.deepEqual(w.finishes,[requestedLaunch]);
    // Even a stale checked flag on this disabled control must not send another launch.
    launch.checked = true;
    await w.next();
    assert.deepEqual(w.finishes,[requestedLaunch,false]);
    assert.deepEqual(w.attempts,[installerPathA]);
  });
}

test('Finish accepts checked launch once while pending and does not show an error on success', async t => {
  const pending = deferred();
  const w = await wizard(t,{ finish:() => pending.promise });
  await w.next();
  await w.next();
  w.$('primary').click();
  const first = w.lastPrimaryAction();
  w.$('primary').click();
  assert.deepEqual(w.finishes,[true]);
  pending.resolve({});
  await first;
  assert.equal(w.$('ready-status').textContent,'');
  assert.deepEqual(w.finishes,[true]);
});

test('an ordinary Finish launch error is shown and leaves manual launch selection available', async t => {
  const w = await wizard(t,{ finish:() => ({error:'Could not open Dexerion.'}) });
  await w.next();
  await w.next();
  await w.next();
  const launch = w.d.querySelector('input[name=launch]');
  assert.equal(w.$('ready-status').textContent,'Could not open Dexerion.');
  assert.equal(launch.checked,false);
  assert.equal(launch.disabled,false);
  assert.deepEqual(w.finishes,[true]);
});

test('installer review is opt-in and can never enter the live publisher', () => {
  const yml = fs.readFileSync(path.join(repo,'.github/workflows/release.yml'),'utf8');
  const [packagers, publish] = yml.split('\n  publish-update:');
  assert.match(packagers,/branches: \[main, dev-T, review\/dec07-native-qa\]/);
  assert.match(packagers,/contains\(github\.event\.head_commit\.message, '\[installer-review\]'\)/);
  assert.match(packagers,/windows-update-smoke\.ps1/);
  assert.match(packagers,/linux-update-smoke\.sh/);
  assert.match(publish,/github\.event_name == 'push' && github\.ref == 'refs\/heads\/main'/);
  assert.match(publish,/environment: dexerion-stable-updates/);
  assert.match(publish,/check-stable-predecessor\.sh/);
  assert.match(publish,/verify-draft\.cjs/);
});
