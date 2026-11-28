'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { generateKeyPairSync, createHash, sign } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { readBuildInfo, selectUpdate, checkRelease, downloadInstaller, trustedLocation, FILES, DAY } =
  require('../../code/src/main/update-feed');
const { createUpdater } = require('../../code/src/main/updater');
const { identity, signedRelease } = require('../../../.github/updates/release.cjs');
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const publicPem = publicKey.export({ format: 'pem', type: 'spki' }).toString();
const privatePem = privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
const info = identity(25, 0, 'a'.repeat(40), publicPem);
const info2 = identity(25, 1, 'b'.repeat(40), publicPem);
const local = readBuildInfo(info);
const now = Date.now();
const assets = Object.fromEntries(Object.entries(FILES).map(([platform, name]) =>
  [platform, { name, size: 3, sha256: createHash('sha256').update('exe').digest('hex') }]));
const manifest = { schema: 1, channel: 'stable', build: info2.build, source: info2.source, assets,
  tag: 'dexerion-build-' + info2.build + '-' + 'b'.repeat(12), issuedAt: now, expiresAt: now + DAY };
function envelope(m, secret = privateKey) {
  const bytes = Buffer.from(JSON.stringify(m));
  return { payload: bytes.toString('base64'), signature: sign(null, bytes, secret).toString('base64') };
}
const fixture = envelope(manifest);
async function tmp(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dex-update-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

test('missing/invalid release trust fails closed; only Ed25519 PUBLIC keys are accepted', () => {
  for (const key of ['', null, 'not a key', privatePem, generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).publicKey.export({ format:'pem', type:'spki' })])
    assert.equal(readBuildInfo({ ...info, publicKey: key }), null);
  assert.throws(() => identity(0, 0, info.source, publicPem));
  assert.throws(() => identity(1, 256, info.source, publicPem));
  assert.equal(readBuildInfo(identity(25, 0, info.source, '') ), null);
  assert.ok(identity(26, 0, info.source, publicPem).build > identity(25, 255, info.source, publicPem).build);
});
test('valid signed manifest selects ONLY the canonical platform URL', () => {
  for (const os of Object.keys(FILES)) {
    const candidate = selectUpdate(fixture, local, os);
    assert.equal(candidate.name, FILES[os]);
    assert.equal(candidate.url, 'https://github.com/DarrelX4739/Dexerion_Source/releases/download/' + manifest.tag + '/' + FILES[os]);
  }
});
test('same build, older build and same source are not offered', () => {
  for (const build of [manifest.build, manifest.build + 1])
    assert.equal(selectUpdate(fixture, { ...local, build }, 'win32-x64'), null);
  assert.equal(selectUpdate(fixture, { ...local, source: manifest.source }, 'win32-x64'), null);
});
test('wrong key, tampering, invalid/expired manifest and wrong-platform files fail closed', () => {
  const badSig = envelope(manifest, generateKeyPairSync('ed25519').privateKey);
  assert.throws(() => selectUpdate(badSig, local, 'win32-x64'), /signature/);
  assert.throws(() => selectUpdate({ ...fixture, payload: Buffer.from('{}').toString('base64') }, local, 'win32-x64'), /signature/);
  for (const patch of [{ expiresAt: now - 1 }, { expiresAt: now + 95 * DAY }, { issuedAt: now + DAY },
    { source:'main' }, { channel:'dev' }, { schema:2 }, { tag:'other' }, { assets:{} },
    { assets:{'win32-x64':{...assets['win32-x64'], name: '../other.exe'}} },
    { assets:{'win32-x64':{...assets['win32-x64'], size:2**32}} }])
    assert.throws(() => selectUpdate(envelope({ ...manifest, ...patch }), local, 'win32-x64', now));
  assert.throws(() => selectUpdate(fixture, local, 'darwin-arm64'));
});
test('manual redirect handling admits only repo and GitHub asset origins', async () => {
  for (const url of ['https://example.com/file', 'http://github.com/DarrelX4739/Dexerion_Source/releases/x',
    'https://github.com/Other/Repo/releases/file', 'https://foo@release-assets.githubusercontent.com/f',
    'https://release-assets.githubusercontent.com:9999/f', 'https://github.com/DarrelX4739/Dexerion_Source/releases/../bad'])
    assert.equal(trustedLocation(url), false);
  const calls = [];
  const fetcher = async (url, options) => {
    calls.push(url);
    assert.equal(options.redirect, 'manual');
    return calls.length === 1 ? new Response(null, { status:302, headers:{location:'https://release-assets.githubusercontent.com/signed'} }) : Response.json(fixture);
  };
  const r = await checkRelease(local, 'linux-x64', fetcher);
  assert.equal(r.build, manifest.build);
  assert.equal(calls.length, 2);
  await assert.rejects(checkRelease(local, 'linux-x64', async()=>new Response(null,{status:302,headers:{location:'https://untrusted.invalid/x'}})), /outside/);
});
test('missing feed, failed request, indefinite redirection and oversized metadata report failure', async () => {
  for (const response of [()=>new Response(null,{status:404}), ()=>new Response(null,{status:503}),
    ()=>new Response('x'.repeat(20000)), ()=>new Response(null,{status:302,headers:{location:'/DarrelX4739/Dexerion_Source/releases/again'}})])
    await assert.rejects(checkRelease(local, 'linux-x64', response));
});
test('authenticated bounded download and cleanup on short, long, or modified payloads', async t => {
  const dir = await tmp(t), update = selectUpdate(fixture, local, 'linux-x64');
  for (const bad of ['xx', 'exee', 'bad']) {
    await assert.rejects(downloadInstaller(update, dir, async()=>new Response(bad)));
    assert.deepEqual(await fs.readdir(dir), []);
  }
  await assert.rejects(downloadInstaller({ ...update, expiresAt:0 }, dir, ()=>{throw Error('no request');}), /expired/);
  const saved = await downloadInstaller(update, dir, async()=>new Response('exe'));
  assert.equal(await fs.readFile(saved.file,'utf8'), 'exe');
  assert.equal(path.dirname(saved.file), saved.dir);
});
test('signer constructs a release both clients can validate; wrong key refuses publication', async t => {
  const dir = await tmp(t);
  for (const filename of Object.values(FILES)) await fs.writeFile(path.join(dir, filename), filename);
  const opts = { dir, source:info2.source, run:25, index:1, publicKey:publicPem, privateKey:privatePem };
  const release = await signedRelease(opts);
  for (const os of Object.keys(FILES)) {
    const result = selectUpdate(release.envelope, local, os);
    assert.equal(result.size, Buffer.byteLength(FILES[os]));
  }
  await assert.rejects(signedRelease({...opts, privateKey:generateKeyPairSync('ed25519').privateKey.export({format:'pem',type:'pkcs8'})}));
});
async function controller(t, opts={}) {
  const dir = await tmp(t), calls = [], app = new EventEmitter();
  app.isPackaged=opts.packaged!==false;
  app.getPath=()=>dir;
  app.quit=()=>calls.push('quit');
  app.relaunch=()=>calls.push('relaunch');
  const profile = {data:{settings:{autoUpdate:opts.enabled!==false}}};
  const win = { isDestroyed:()=>false };
  const dialog = {showMessageBox:async (_win, spec)=>{ calls.push(spec?.message || _win.message); return {response: opts.response ?? 0}; }};
  const updater = createUpdater({app,dialog,profile,info,platform:'win32-x64',
    openPrompt: async()=>{calls.push('Update detected');return {consent:Promise.resolve((opts.response??0)===0),signal:new AbortController().signal,progress(){},close(){},error(){}};},
    check: opts.check || (async()=>{calls.push('check'); return selectUpdate(fixture,local,'win32-x64');}),
    download: async (update, base)=>{calls.push('download'); if(opts.failDownload) throw Error('unavailable'); return downloadInstaller(update,base,async()=>new Response('exe'));},
    launch: async(_app,_platform,prepared)=>{calls.push('launch:'+await fs.readFile(prepared.file,'utf8'));}});
  return {updater, app, calls, win};
}
test('Settings switch off prevents all startup network; manual checks still require consent', async t => {
  const {updater, calls, win} = await controller(t,{enabled:false,response:1});
  assert.equal((await updater.checkAndOffer(win)).state,'disabled');
  assert.deepEqual(calls,[]);
  assert.equal((await updater.checkAndOffer(win,true)).state,'dismissed');
  assert.deepEqual(calls,['check','Update detected']);
});
test('development builds never fetch and concurrent duplicate checks are suppressed', async t => {
  const dev = await controller(t,{packaged:false});
  assert.equal((await dev.updater.checkAndOffer(dev.win,true)).state, 'unsupported');
  let release; const run=await controller(t,{check:()=>new Promise(resolve=>{release=resolve;})});
  const check=run.updater.checkAndOffer(run.win,true);
  assert.equal((await run.updater.checkAndOffer(run.win,true)).state,'busy');
  release(null); assert.equal((await check).state,'current');
});
test('accepted verified installer waits for will-quit; later and failures never exit or launch', async t => {
  const r=await controller(t);
  assert.equal((await r.updater.checkAndOffer(r.win)).state,'restarting');
  assert.deepEqual(r.calls,['check','Update detected','download','quit']);
  let held=false; r.app.emit('will-quit',{preventDefault(){held=true;}});
  assert.ok(held);
  for(let i=0;i<100&&!r.calls.some(c=>c.startsWith('launch:'));i++) await new Promise(done=>setTimeout(done,5));
  assert.deepEqual(r.calls.slice(-2),['launch:exe','quit']);
  const failure=await controller(t,{failDownload:true});
  assert.equal((await failure.updater.checkAndOffer(failure.win)).state,'error');
  assert.ok(!failure.calls.includes('quit'));
});
