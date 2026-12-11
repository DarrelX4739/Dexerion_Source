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
  w.setup = {
    info:async () => ({ preview:false, defaultPath:'/home/fixture/Dexerion', ...opts }),
    target:async folder => ({ target:folder.endsWith('/Dexerion') ? folder : folder+'/Dexerion' }),
    install:async dir => { attempts.push(dir); return opts.fail ? {error:'Folder unavailable'} : {}; },
    finish:async launch => { finishes.push(launch); return {}; },
    close(){}, minimize(){}, onProgress(){},
  };
  w.eval(script);
  await later();
  const next = async () => { $('primary').click(); await later(); };
  return { $, d, next, attempts, finishes };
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
