'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM, VirtualConsole } = require('jsdom');
const { createExtensionManager } = require('../../code/src/main/extensions');
const { SYNC_BRIDGE_SOURCE, SYNC_KEY_PREFIX } = require('../../code/src/main/ext-sync-bridge');

function engine(id) {
  const loaded = new Set();
  return { loaded, loads: 0, async loadExtension(dir) {
    this.loads++;
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
    if (manifest.manifest_version !== 3) throw new Error('Invalid fixture manifest');
    loaded.add(id);
    return { id };
  }, removeExtension(id) { loaded.delete(id); } };
}

test('extension management buttons keep disabled extensions stopped and recover failed native loads', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dex-extension-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const src = path.join(dir, 'source');
  fs.mkdirSync(src);
  const manifestPath = path.join(src, 'manifest.json');
  const valid = JSON.stringify({ name: 'Local fixture', manifest_version: 3, version: '1' });
  fs.writeFileSync(manifestPath, valid);
  const primary = engine('primary-id'), secondary = engine('secondary-id');
  const profile = { dir, data: { extensions: [] }, saveSoon() {} };
  const manager = createExtensionManager({ profile, session: primary });
  await manager.addSession('second', secondary);
  const rec = await manager.loadUnpacked(src);
  const html = fs.readFileSync(path.join(__dirname, '../../code/src/renderer/pages/extensions.html'), 'utf8');
  const dom = new JSDOM(html, { runScripts: 'outside-only', virtualConsole: new VirtualConsole() });
  t.after(() => dom.window.close());
  const { window } = dom, doc = window.document;
  window.DexPage = { guard: read => read() };
  const actions = {
    'dex:ext-list': () => manager.records().map(r => ({ ...r, id: manager.displayId(r) })),
    'dex:ext-icon': () => null, 'dex:ext-toggle': manager.setEnabled,
    'dex:ext-reload': manager.reload, 'dex:ext-remove': manager.remove, 'dex:confirm': () => true,
  };
  window.dexerion = { invoke: async (key, ...args) => actions[key](...args) };
  window.eval(Array.from(doc.scripts).find(script => !script.src).textContent);
  const settled = () => new Promise(resolve => setImmediate(resolve));
  await settled();
  const click = async label => {
    const button = Array.from(doc.querySelectorAll('.acts button')).find(b => b.textContent === label);
    assert.ok(button, 'row has ' + label);
    button.click();
    await settled();
  };
  await click('Disable');
  assert.equal(primary.loaded.size + secondary.loaded.size, 0);
  const startLoads = primary.loads + secondary.loads;
  await click('Reload');
  assert.equal(primary.loads + secondary.loads, startLoads, 'no inactive worker or scripts are started');
  assert.equal(doc.querySelector('.dx-badge').textContent, 'Disabled');
  await click('Enable');
  assert.ok(primary.loaded.has('primary-id') && secondary.loaded.has('secondary-id'));

  fs.writeFileSync(manifestPath, '{}');
  await click('Reload');
  assert.equal(primary.loaded.size + secondary.loaded.size, 0);
  assert.match(doc.querySelector('.err')?.textContent || '', /Invalid fixture manifest/);
  assert.equal(manager.displayId(rec), 'primary-id');
  assert.deepEqual(rec.ids, {}, 'no failed session is represented as live');
  fs.writeFileSync(manifestPath, valid);
  await click('Reload');
  assert.ok(primary.loaded.has('primary-id') && secondary.loaded.has('secondary-id'));
  assert.equal(doc.querySelector('.err'), null);
  fs.writeFileSync(manifestPath, '{}');
  await click('Reload');
  await click('Remove');
  assert.equal(manager.records().length, 0);
  assert.ok(fs.existsSync(manifestPath), 'remove only the browser copy');
});

test('extension Remove keeps a cancelled row and asks only once while confirmation is pending', async (t) => {
  const html = fs.readFileSync(path.join(__dirname, '../../code/src/renderer/pages/extensions.html'), 'utf8');
  const dom = new JSDOM(html, { runScripts: 'outside-only', virtualConsole: new VirtualConsole() });
  t.after(() => dom.window.close());
  const { window } = dom, doc = window.document;
  // In this isolated DOM only, model the owned foreground document.
  doc.hasFocus=()=>true;
  let records = [
    { id:'owned', managementId:'owned-record', name:'Owned extension', enabled:true },
    { id:'peer', managementId:'peer-record', name:'Separate extension', enabled:true, hostPermissions:['<all_urls>','https://fixture.invalid/*'] },
  ];
  const calls = [], dialogs = [];
  window.DexPage = { guard: read => read() };
  window.dexerion = { async invoke(channel,...args) {
    calls.push([channel,structuredClone(args)]);
    if (channel === 'dex:ext-list') return records;
    if (channel === 'dex:ext-icon' || channel === 'dex:notice') return null;
    if (channel === 'dex:confirm') {
      const dialog = Promise.withResolvers();
      dialogs.push(dialog);
      return dialog.promise;
    }
    if (channel === 'dex:ext-remove') {
      records = records.filter(record => record.id !== args[0]);
      return true;
    }
    throw new Error('Unexpected extension fixture call: '+channel);
  } };
  const called = channel => calls.filter(call => call[0] === channel).map(call => call[1]);
  const settled = () => new Promise(resolve => setImmediate(resolve));
  window.eval(Array.from(doc.scripts).find(script => !script.src).textContent);
  await settled();
  const row = doc.querySelector('[data-extension-key="owned-record"]');
  const remove = row.querySelector('[data-extension-operation="remove"]');
  remove.focus();
  remove.click();
  for (const key of ['Enter',' ']) {
    const repeated = new window.KeyboardEvent('keydown',{key,repeat:true,bubbles:true,cancelable:true});
    remove.dispatchEvent(repeated);
    assert.equal(repeated.defaultPrevented,true);
  }
  remove.click(); // A second pointer activation while the first still owns the target.
  assert.equal(dialogs.length,1);
  assert.deepEqual(called('dex:confirm'),[[{message:'Remove Owned extension?',action:'Remove'}]]);
  assert.equal(remove.getAttribute('aria-disabled'),'true');
  assert.equal(row.querySelector('.acts button').hasAttribute('aria-disabled'),false);
  assert.equal(called('dex:ext-remove').length,0);
  dialogs[0].resolve(false);
  await settled();
  assert.equal(doc.querySelector('[data-extension-key="owned-record"]'),row);
  assert.equal(doc.activeElement,remove);
  assert.equal(remove.hasAttribute('aria-disabled'),false);
  assert.equal(called('dex:ext-list').length,1);
  assert.equal(called('dex:ext-remove').length,0);

  remove.click();
  dialogs[1].reject(new Error('Owned dialog unavailable'));
  await settled();
  assert.deepEqual(called('dex:notice'),[['Remove failed: Owned dialog unavailable']]);
  assert.equal(doc.activeElement,remove);
  assert.equal(called('dex:ext-list').length,1);

  remove.click();
  assert.equal(dialogs.length,3);
  assert.equal(called('dex:ext-remove').length,0);
  dialogs[2].resolve(true);
  await settled();
  assert.deepEqual(called('dex:ext-remove'),[['owned']]);
  assert.equal(called('dex:ext-list').length,2);
  assert.equal(doc.querySelector('[data-extension-key="owned-record"]'),null);
  const peer = doc.querySelector('[data-extension-key="peer-record"]');
  assert.ok(peer);
  const heading = doc.querySelector('#installed-extensions');
  assert.equal(doc.activeElement,heading,'a successful removal lands on a non-action target');
  assert.equal(heading.tagName,'H2');
  assert.equal(heading.tabIndex,-1);
  const declarations = peer.querySelector('.ext-hosts');
  assert.equal(declarations.querySelector('h4').textContent,'Declared site access');
  assert.deepEqual([...declarations.querySelectorAll('.dx-chip')].map(el=>el.textContent),['<all_urls>','https://fixture.invalid/*']);
  assert.equal(declarations.querySelector('all_urls'),null,'manifest markers remain text');
  assert.equal(called('dex:ext-remove').length,1);

});

test('legacy record with no remaining Chromium IDs keeps a management handle across restarts', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dex-extension-legacy-'));
  try {
    const data = { extensions: [{ ids: {}, enabled: true, path: path.join(dir, 'absent') }] };
    const manager = d => createExtensionManager({ profile: { dir, data: d, saveSoon() {} }, session: engine('default') });
    const first = manager(data);
    await first.restore();
    const id = first.displayId(data.extensions[0]);
    assert.ok(id);
    const reopened = manager(JSON.parse(JSON.stringify(data)));
    await reopened.restore();
    assert.equal(reopened.displayId(reopened.records()[0]), id);
    await reopened.remove(id);
    assert.equal(reopened.records().length, 0);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('injected storage.sync bridge dispatches once with zero or multiple global listeners', async () => {
  const listeners = new Set(), values = { [SYNC_KEY_PREFIX + 'theme']: 'light', ordinary: 1 };
  const changed = {
    addListener: fn => listeners.add(fn), removeListener: fn => listeners.delete(fn),
    hasListener: fn => listeners.has(fn),
  };
  const emit = changes => { for (const cb of [...listeners]) cb(changes, 'local'); };
  const chrome = { storage: { local: { get: (_, callback) => callback(values) }, onChanged: changed } };
  vm.runInNewContext(SYNC_BRIDGE_SOURCE, { window: { chrome } });
  const { sync } = chrome.storage;
  let changes = [];
  const listener = (...args) => changes.push(JSON.parse(JSON.stringify(args)));
  sync.onChanged.addListener(listener);
  sync.onChanged.addListener(listener);
  emit({ [SYNC_KEY_PREFIX + 'theme']: { newValue: 'dark' } });
  assert.deepEqual(changes, [[{ theme: { newValue: 'dark' } }]]);
  const globalA = [], globalB = [];
  const a = (_, area) => globalA.push(area), b = (_, area) => globalB.push(area);
  changed.addListener(a);
  changed.addListener(b);
  changes = [];
  emit({ ordinary: { oldValue: 1 }, [SYNC_KEY_PREFIX + 'theme']: { newValue: 'light' } });
  assert.deepEqual(globalA, ['sync', 'local']);
  assert.deepEqual(globalB, globalA);
  assert.deepEqual(changes, [[{ theme: { newValue: 'light' } }]]);
  emit({ ordinary: { newValue: 2 } });
  assert.equal(changes.length, 1);
  sync.onChanged.removeListener(listener);
  changed.removeListener(a);
  changed.removeListener(b);
  assert.equal(listeners.size, 0);
  let callback;
  assert.equal(sync.get(items => { callback = items; }), undefined);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(JSON.parse(JSON.stringify(callback)), { theme: 'light' });
});

test('a later Disable wins over an in-flight reload, enable or new-account load', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dex-extension-concurrent-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const src = path.join(dir, 'source');
  fs.mkdirSync(src);
  fs.writeFileSync(path.join(src, 'manifest.json'), JSON.stringify({ name: 'Async fixture', manifest_version: 3, version: '1' }));
  const primary = engine('primary-id'), secondary = engine('secondary-id');
  const profile = { dir, data: { extensions: [] }, saveSoon() {} };
  const manager = createExtensionManager({ profile, session: primary });
  const rec = await manager.loadUnpacked(src);
  const id = manager.displayId(rec);
  for (const [api, start] of [
    [primary, () => manager.reload(id)],
    [primary, () => manager.setEnabled(id, true)],
    [secondary, () => manager.addSession('second', secondary)],
  ]) {
    if (api === secondary) await manager.setEnabled(id, true);
    const nextLoad = Promise.withResolvers(), release = Promise.withResolvers();
    const load = api.loadExtension.bind(api);
    api.loadExtension = async dir => { nextLoad.resolve(); await release.promise; return load(dir); };
    const pending = start();
    await nextLoad.promise;
    const disable = manager.setEnabled(id, false);
    await new Promise(resolve => setImmediate(resolve)); // Disable arrives while native load is unresolved.
    release.resolve();
    await Promise.all([pending, disable]);
    api.loadExtension = load;
    assert.equal(rec.enabled, false);
    assert.equal(primary.loaded.size + secondary.loaded.size, 0, 'no live engine after Disable resolves');
  }
});

test('failed native disable is visible, retry succeeds, and removal beats queued registration', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dex-extension-remove-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const src = path.join(dir, 'source');
  fs.mkdirSync(src);
  fs.writeFileSync(path.join(src, 'manifest.json'), JSON.stringify({ name: 'Remove fixture', manifest_version: 3, version: '1' }));
  const first = engine('id'), other = engine('other');
  const manager = createExtensionManager({ profile: { dir, data: { extensions: [] }, saveSoon() {} }, session: first });
  const rec = await manager.loadUnpacked(src);
  const id = manager.displayId(rec);
  const original = first.removeExtension.bind(first);
  first.removeExtension = () => { throw new Error('Native unload failed'); };
  await assert.rejects(manager.setEnabled(id, false), /Native unload failed/);
  assert.equal(rec.enabled, true, 'do not declare a live extension disabled');
  assert.match(rec.loadError, /Native unload failed/);
  first.removeExtension = original;
  await manager.setEnabled(id, false);
  assert.equal(first.loaded.size, 0, 'previous queue failure did not poison retry');
  await manager.setEnabled(id, true);
  // remove(), addSession() and reload() enter the same record queue in this order.
  const results = await Promise.allSettled([manager.remove(id), manager.addSession('second', other), manager.reload(id)]);
  assert.deepEqual(results.map(r => r.status), ['fulfilled', 'fulfilled', 'rejected']);
  assert.match(results[2].reason.message, /unknown extension/);
  assert.equal(first.loaded.size + other.loaded.size, 0);
  assert.equal(manager.records().length, 0);
});

test('the local extension importer accepts ZIP filenames regardless of case', async t => {
  const AdmZip = require('adm-zip');
  for (const suffix of ['.zip', '.ZIP', '.ZiP']) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dex-extension-archive-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const archive = new AdmZip();
    const manifest = JSON.stringify({ name: 'ZIP fixture', manifest_version: 3, version: '1.0' });
    archive.addFile('manifest.json', Buffer.from(manifest));
    const input = path.join(dir, 'publisher-package' + suffix);
    archive.writeZip(input);
    const primary = engine('archive-id');
    const manager = createExtensionManager({
      profile: { dir, data: { extensions: [] }, saveSoon() {} }, session: primary,
    });
    const rec = await manager.installFromCrxOrZip(input);
    assert.equal(rec.name, 'ZIP fixture');
    assert.ok(primary.loaded.has('archive-id'));
    assert.equal(fs.readFileSync(path.join(rec.path, 'manifest.json'), 'utf8'), manifest);
  }
});


test('a local CRX with one wrapper folder loads without staging ZIP bytes inside the installed extension', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dex-extension-crx-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const archive = new (require('adm-zip'))();
  const manifest = JSON.stringify({ name: 'Wrapped extension', manifest_version: 3, version: '1.0' });
  archive.addFile('extension/manifest.json', Buffer.from(manifest));
  archive.addFile('extension/icon.txt', Buffer.from('local extension fixture'));
  const header = Buffer.alloc(12);
  header.write('Cr24');
  header.writeUInt32LE(3, 4);
  const input = path.join(dir, 'publisher-package.CrX');
  fs.writeFileSync(input, Buffer.concat([header, archive.toBuffer()]));
  const primary = engine('wrapped-id');
  const manager = createExtensionManager({
    profile: { dir, data: { extensions: [] }, saveSoon() {} }, session: primary,
  });
  const rec = await manager.installFromCrxOrZip(input);
  assert.equal(rec.name, 'Wrapped extension');
  assert.ok(primary.loaded.has('wrapped-id'));
  assert.deepEqual(fs.readdirSync(rec.path).sort(), ['icon.txt', 'manifest.json']);
  assert.equal(fs.readFileSync(path.join(rec.path, 'manifest.json'), 'utf8'), manifest);
});

test('an explicitly selected legacy CRX uses both header field lengths and rejects a wrong wrapper', async t => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'dex-extension-crx2-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const zip=new (require('adm-zip'))();
  zip.addFile('manifest.json',Buffer.from(JSON.stringify({name:'Legacy wrapper',manifest_version:3,version:'1.0'})));
  const header=Buffer.alloc(16);
  header.write('Cr24');
  header.writeUInt32LE(2,4);
  const key=Buffer.from('fixture key bytes'), signature=Buffer.from('fixture signature bytes');
  header.writeUInt32LE(key.length,8);
  header.writeUInt32LE(signature.length,12);
  const input=path.join(dir,'legacy.crx');
  fs.writeFileSync(input,Buffer.concat([header,key,signature,zip.toBuffer()]));
  const manager=createExtensionManager({
    profile:{dir,data:{extensions:[]},saveSoon(){}},
    session:engine('legacy-fixture-id'),
  });
  assert.equal((await manager.installFromCrxOrZip(input)).name,'Legacy wrapper');
  fs.writeFileSync(input,zip.toBuffer());
  await assert.rejects(manager.installFromCrxOrZip(input),/not a complete CRX/);
  assert.equal(manager.records().length,1);
});

test('concurrent local extension imports own distinct files and a failed import leaves no staging folder', async t => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'dex-extension-concurrency-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const AdmZip=require('adm-zip');
  function packageFor(name, valid=true) {
    const file=path.join(dir,name+'.zip');
    const zip=new AdmZip();
    if(valid)zip.addFile('manifest.json',Buffer.from(JSON.stringify({name,manifest_version:3,version:'1.0'})));
    zip.addFile('fixture.txt',Buffer.from(name));
    zip.writeZip(file);
    return file;
  }
  const manager=createExtensionManager({
    profile:{dir,data:{extensions:[]},saveSoon(){}},
    session:{async loadExtension(folder){return {id:path.basename(folder)}},removeExtension(){}},
  });
  t.mock.method(Date,'now',()=>54321);
  const [a,b]=await Promise.all([
    manager.installFromCrxOrZip(packageFor('Package A')),
    manager.installFromCrxOrZip(packageFor('Package B')),
  ]);
  assert.notEqual(a.path,b.path);
  assert.equal(fs.readFileSync(path.join(a.path,'fixture.txt'),'utf8'),'Package A');
  assert.equal(fs.readFileSync(path.join(b.path,'fixture.txt'),'utf8'),'Package B');
  await assert.rejects(manager.installFromCrxOrZip(packageFor('Incomplete',false)),/manifest\.json/);
  assert.equal(manager.records().length,2);
  assert.deepEqual(fs.readdirSync(path.join(dir,'Extensions')).sort(),[a.path,b.path].map(p=>path.basename(p)).sort());
});

async function extensionActionFixture(t) {
  const html = fs.readFileSync(path.join(__dirname, '../../code/src/renderer/pages/extensions.html'), 'utf8');
  const dom = new JSDOM(html, { runScripts: 'outside-only', virtualConsole: new VirtualConsole() });
  t.after(() => dom.window.close());
  const w=dom.window,d=w.document;
  const rows=[{id:'live-first',managementId:'stable-first',name:'Owned first',enabled:false},
    {id:'live-other',managementId:'stable-other',name:'Owned other',enabled:true}];
  const writes=[];
  let redirectRead=null;
  w.DexPage={guard: read=>read()};
  w.dexerion={invoke:async (channel,...args)=>{
    if(channel==='dex:ext-list')return redirectRead ? redirectRead() : structuredClone(rows);
    if(channel==='dex:ext-icon')return null;
    assert.ok(['dex:ext-toggle','dex:ext-reload'].includes(channel));
    return new Promise((resolve,reject)=>writes.push({channel,args,resolve,reject}));
  }};
  w.eval([...d.scripts].find(s=>!s.src).textContent);
  const flush = () => new Promise(resolve => setImmediate(resolve));
  await flush();
  const action=(i,j)=>d.querySelectorAll('.ext')[i].querySelectorAll('.acts button')[j];
  const key=(button,key,repeat)=>button.dispatchEvent(new w.KeyboardEvent('keydown',
    {key,repeat,bubbles:true,cancelable:true}));
  return {w,d,rows,writes,flush,action,key,readWith(fn){redirectRead=fn;}};
}
test('extension Toggle and Reload coalesce per stable row, suppress repeats and allow exact retries',async t=>{
  const f=await extensionActionFixture(t), first=f.action(0,0);
  first.focus();first.click();
  assert.equal(first.getAttribute('aria-disabled'),'true');
  assert.equal(f.action(0,1).getAttribute('aria-disabled'),'true');
  assert.equal(f.action(0,2).hasAttribute('aria-disabled'),false);
  assert.equal(f.key(first,'Enter',true),false);
  assert.equal(f.key(first,' ',true),false);
  first.click();f.action(0,1).click();
  assert.equal(f.writes.length,1);
  f.action(1,1).click();
  assert.equal(f.writes.length,2,'a different extension remains actionable');
  f.rows[0].id='new-display-first';
  f.rows[0].loadError='Owned manifest rejection';
  f.writes[0].reject(Error(f.rows[0].loadError));await f.flush();
  assert.equal(f.d.activeElement,f.action(0,0));
  assert.equal(f.action(0,0).textContent,'Enable');
  assert.equal(f.action(0,0).hasAttribute('aria-disabled'),false);
  assert.match(f.d.querySelector('.ext .err').textContent,/Owned manifest rejection/);
  assert.equal(f.action(1,1).getAttribute('aria-disabled'),'true','pending follows its row through a repaint');
  f.action(1,0).click();assert.equal(f.writes.length,2);
  assert.equal(f.key(f.action(0,0),'Enter',false),true);
  f.action(0,0).click();
  assert.deepEqual(f.writes.map(x=>[x.channel,x.args]),[
    ['dex:ext-toggle',['live-first',true]],['dex:ext-reload',['live-other']],['dex:ext-toggle',['new-display-first',true]],
  ]);
  f.rows[0].enabled=true;delete f.rows[0].loadError;
  f.writes[2].resolve(true);await f.flush();
  assert.equal(f.d.activeElement,f.action(0,0));
  assert.equal(f.action(0,0).textContent,'Disable');
  assert.equal(f.key(f.action(0,0),'Enter',true),false);
  assert.equal(f.d.querySelector('.ext .err'),null);
  f.writes[1].resolve(true);await f.flush();
  assert.equal(f.action(1,1).hasAttribute('aria-disabled'),false);
});
test('extension refresh preserves newer focus within another row or outside the list without owning other controls',async t=>{
  const f=await extensionActionFixture(t);
  const invoked=f.action(0,1);
  invoked.focus();invoked.click();
  let finishRead;
  f.readWith(()=>new Promise(resolve=>{finishRead=()=>resolve(structuredClone(f.rows));}));
  f.writes[0].resolve(true);await f.flush();
  const popup=f.action(1,2);
  popup.focus();finishRead();await f.flush();
  assert.equal(f.d.activeElement,f.action(1,2));
  assert.equal(f.d.activeElement.textContent,'Popup');
  assert.equal(f.key(f.d.activeElement,'Enter',true),true,'unrelated controls retain their current event behavior');
  f.action(0,1).focus();f.action(0,1).click();
  f.writes[1].resolve(true);await f.flush();
  const newer=f.d.getElementById('storeurl');
  newer.focus();finishRead();await f.flush();
  assert.equal(f.d.activeElement,newer);
  assert.equal(f.writes.length,2);
});
