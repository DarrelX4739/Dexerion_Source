'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter, once } = require('node:events');
const { generateKeyPairSync, createHash, sign } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { readBuildInfo, selectUpdate, checkRelease, downloadInstaller, trustedLocation, parseReleaseVersion, releaseTag, FILES, DAY } =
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
test('release versions are canonical bounded numeric triples; malformed stamps and signed fields fail closed', () => {
  for (const [version, parts] of [['0.0.0',[0,0,0]], ['1.0.2',[1,0,2]], ['10.9.4',[10,9,4]],
    ['9007199254740991.0.1',[Number.MAX_SAFE_INTEGER,0,1]]])
    assert.deepEqual(parseReleaseVersion(version), parts);
  for (const version of [undefined, null, false, 0, ['1.0.1'], {}, '', 'S1.0.1', 'v1.0.1', '1.0',
    '1.0.1.2', ' 1.0.1', '1.0.1\n', '1.0.01', '01.0.1', '1.-1.0', '１.０.１', '1.0.1-rc.1',
    '1.0.1+build', '9007199254740992.0.1', '9'.repeat(500) + '.1.2']) {
    assert.equal(parseReleaseVersion(version), null);
    assert.equal(readBuildInfo({...info, version}), null);
    if (version !== undefined) {
      assert.throws(() => identity(25, 0, info.source, publicPem, version), /version/);
      assert.throws(() => selectUpdate(envelope({...manifest, version}), local, 'win32-x64'), /version/);
    }
  }
});

test('S1 signed progression advances both package version and anti-rollback build number', async t => {
  const dir = await tmp(t);
  for (const filename of Object.values(FILES)) {
    await fs.writeFile(path.join(dir, filename), filename);
  }
  const stamps = ['1.0.0','1.0.1','1.0.2'].map((version, index) =>
    identity(25, 253+index, 'abcdef'[index].repeat(40), publicPem, version));
  // Cross both the matrix-index boundary and a decimal digit boundary; neither
  // prerelease math nor lexicographic string comparison should affect this.
  const next = identity(26, 0, 'd'.repeat(40), publicPem, '1.0.10');
  const releases = await Promise.all([...stamps, next].map(info => signedRelease({
    dir, source:info.source, run:Math.floor(info.build/256), index:info.build%256,
    publicKey:publicPem, privateKey:privatePem, version:info.version,
  })));
  for (const os of Object.keys(FILES)) {
    for (let i=0; i<stamps.length; i++) {
      const current = readBuildInfo(stamps[i]), latest = [...stamps, next][i+1];
      const candidate = selectUpdate(releases[i+1].envelope, current, os);
      assert.equal(candidate.version, latest.version);
      assert.equal(candidate.build, latest.build);
      assert.equal(candidate.url.split('/').at(-2), releaseTag(latest.build, latest.source));
      assert.equal(selectUpdate(releases[i].envelope, current, os), null);
    }
    assert.equal(selectUpdate(releases[2].envelope, readBuildInfo(stamps[0]), os).version, '1.0.2',
      'a client may skip a stage because latest points directly at the current installer');
    const current = readBuildInfo(stamps[2]);
    assert.equal(selectUpdate(releases[1].envelope, current, os), null);
    assert.equal(selectUpdate(releases[0].envelope, readBuildInfo(info2), os).version, '1.0.0',
      'versionless signed clients still accept newer signed build numbers');
    // Exercise a real signature over each invalid relationship independently.
    const attempted = (patch) => {
      const update = {...manifest, build:current.build+1, source:'e'.repeat(40), ...patch};
      return envelope({...update, tag:releaseTag(update.build, update.source)});
    };
    for (const version of ['1.0.0','1.0.1','1.0.2','0.99.99']) {
      assert.equal(selectUpdate(attempted({version}), current, os), null);
    }
    assert.equal(selectUpdate(attempted({version:'1.0.3',build:current.build-1}), current, os), null);
    assert.equal(selectUpdate(attempted({version:'1.0.3',source:current.source}), current, os), null);
    assert.throws(() => selectUpdate(attempted({}), current, os), /missing.*version/);
    const unsignedChange = { ...releases[1].envelope, payload: Buffer.from(JSON.stringify({
      ...JSON.parse(Buffer.from(releases[1].envelope.payload,'base64')), version:'1.0.99',
    })).toString('base64') };
    assert.throws(() => selectUpdate(unsignedChange, current, os), /signature/);
  }
});

async function controller(t, opts={}) {
  const dir = await tmp(t), calls = [], app = new EventEmitter();
  app.isPackaged=opts.packaged!==false;
  app.getPath=()=>dir;
  if (opts.appVersion !== undefined) app.getVersion=()=>opts.appVersion;
  app.quit=()=>{calls.push('quit');app.emit('before-quit');};
  app.relaunch=(...args)=>{calls.push('relaunch');opts.onRelaunch?.(...args);};
  const profile = {data:{settings:{autoUpdate:opts.enabled!==false}}};
  const win = { isDestroyed:()=>false };
  const showRecovery = async (_win, spec)=>{
    calls.push(spec.message);
    if (opts.onDialog) await opts.onDialog();
    if (opts.failDialog) throw Error('dialog unavailable');
    return {response: opts.response ?? 0};
  };
  const promptController = new AbortController();
  const updater = createUpdater({app,showRecovery,profile,now:opts.now,info:opts.info || info,platform:opts.platform || 'win32-x64',
    openPrompt: async()=>{calls.push('Update detected');return {consent:Promise.resolve((opts.response??0)===0),signal:promptController.signal,progress(){},close(){promptController.abort();},error(){calls.push('prompt error');}};},
    check: opts.check || (async()=>{calls.push('check'); return selectUpdate(fixture,local,'win32-x64');}),
    download: async (update, base)=>{calls.push('download'); if(opts.failDownload) throw Error('unavailable'); return downloadInstaller(update,base,async()=>new Response('exe'));},
    launch: async(_app,_platform,prepared)=>{
      calls.push('launch:'+await fs.readFile(prepared.file,'utf8'));
      if (opts.onLaunch) await opts.onLaunch(prepared);
      if (opts.failLaunch) throw Error('launch failed');
    }});
  return {updater, app, calls, win, dir, dismiss: () => promptController.abort()};
}
function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}
function willQuit(app) {
  let held = false;
  app.emit('will-quit', {preventDefault(){held=true;}});
  return held;
}
test('installed version must match the signed channel stamp, but a legacy controller need not expose getVersion', async t => {
  const stamped = identity(25, 0, info.source, publicPem, '1.0.0');
  const never = () => assert.fail('A mismatched version must not check for updates');
  for (const appVersion of [undefined, '1.0.1', 'S1']) {
    const r = await controller(t,{info:stamped,appVersion,check:never});
    assert.deepEqual(r.updater.status(), {supported:false,build:null,busy:false});
    assert.equal((await r.updater.checkAndOffer(r.win,true)).state,'unsupported');
  }
  const r = await controller(t,{info:stamped,appVersion:'1.0.0',check:async local => {
    assert.equal(local.version,'1.0.0');
    return null;
  }});
  assert.deepEqual(r.updater.status(), {supported:true,build:stamped.build,version:'1.0.0',busy:false});
  assert.equal((await r.updater.checkAndOffer(r.win,true)).state,'current');
  const legacy = await controller(t,{check:async()=>null});
  assert.deepEqual(legacy.updater.status(), {supported:true,build:info.build,busy:false});
  assert.equal((await legacy.updater.checkAndOffer(legacy.win,true)).state,'current');
});

test('Settings switch off prevents all startup network; manual checks still require consent', async t => {
  const {updater, calls, win} = await controller(t,{enabled:false,response:1});
  assert.equal((await updater.checkAndOffer(win)).state,'disabled');
  assert.deepEqual(calls,[]);
  assert.equal((await updater.checkAndOffer(win,true)).state,'dismissed');
  assert.deepEqual(calls,['check','Update detected']);
});
test('Startup updater honors a preference change while the real offline release check is pending', {timeout:3000}, async t => {
  function setup() {
    const requested = deferred(), deliver = deferred();
    const profile = {data:{settings:{autoUpdate:true}}};
    const win = {isDestroyed:()=>false}, events = [];
    const blocked = () => assert.fail('Declined checks must not stage, quit, or launch');
    const app = Object.assign(new EventEmitter(), {
      isPackaged:true, getPath:blocked, quit:blocked, relaunch:blocked,
    });
    const fetchFixture = async (url, options) => {
      assert.equal(url, 'https://github.com/DarrelX4739/Dexerion_Source/releases/latest/download/dexerion-update.json');
      assert.equal(options.redirect, 'manual');
      events.push('manifest');
      requested.resolve();
      await deliver.promise;
      return Response.json(fixture);
    };
    const updater = createUpdater({app,profile,info,platform:'win32-x64',
      check:(local,os)=>checkRelease(local,os,fetchFixture),
      download:blocked, launch:blocked, showRecovery:blocked,
      openPrompt:async parent=>{
        assert.equal(parent,win);
        events.push('consent');
        return {consent:Promise.resolve(false),signal:new AbortController().signal};
      },
    });
    return {updater,profile,win,events,requested,deliver};
  }
  async function verify({manual=false, optOut=false, expected, events}) {
    const r = setup();
    if (manual) r.profile.data.settings.autoUpdate = false;
    const pending = r.updater.checkAndOffer(r.win, manual);
    try {
      const requested = await Promise.race([
        r.requested.promise.then(() => true),
        pending.then(() => false),
      ]);
      assert.equal(requested, true, 'The check settled before requesting the synthetic manifest');
      assert.equal(r.updater.status().busy, true);
      assert.deepEqual(r.events, ['manifest']);
      if (optOut) r.profile.data.settings.autoUpdate = false;
    } finally {
      r.deliver.resolve();
      await pending.catch(() => {});
    }
    assert.deepEqual(await pending, {state:expected});
    assert.deepEqual(r.events, events);
    assert.equal(r.updater.status().busy, false);
  }
  await t.test('live opt-out prevents a deferred startup prompt', () =>
    verify({optOut:true,expected:'disabled',events:['manifest']}));
  await t.test('unchanged startup preference still reaches explicit consent', () =>
    verify({expected:'dismissed',events:['manifest','consent']}));
  await t.test('manual check still reaches consent with startup opted out', () =>
    verify({manual:true,expected:'dismissed',events:['manifest','consent']}));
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
  for(let i=0;i<100&&r.calls.filter(c=>c==='quit').length<2;i++) await new Promise(done=>setTimeout(done,5));
  assert.deepEqual(r.calls.slice(-2),['launch:exe','quit']);
  const failure=await controller(t,{failDownload:true});
  assert.equal((await failure.updater.checkAndOffer(failure.win)).state,'error');
  assert.ok(!failure.calls.includes('quit'));
});

test('expiry before restart removes staging and leaves the session open', async t => {
  const r = await controller(t, { now: () => manifest.expiresAt });
  assert.equal((await r.updater.checkAndOffer(r.win, true)).state, 'error');
  assert.deepEqual(r.calls, ['check','Update detected','download','prompt error']);
  assert.deepEqual(await fs.readdir(path.join(r.dir, 'updater-cache')), []);
  assert.equal(willQuit(r.app), false);
  r.dismiss();
  assert.equal(r.updater.status().busy, false);
});

for (const offset of [-1, 0, 1]) {
  test(`consented close at expiry ${offset} ms checks freshness once before launch`, {timeout:5000}, async t => {
    let clock = manifest.expiresAt - 1;
    const r = await controller(t, { now: () => clock });
    assert.equal((await r.updater.checkAndOffer(r.win)).state, 'restarting');
    clock = manifest.expiresAt + offset;
    const exiting = once(r.app, 'before-quit');
    assert.equal(willQuit(r.app), true);
    assert.equal(willQuit(r.app), true);
    await exiting;
    const result = offset < 0 ? ['launch:exe'] : ['The updater could not open.', 'relaunch'];
    assert.deepEqual(r.calls, ['check','Update detected','download','quit', ...result, 'quit']);
    assert.equal(willQuit(r.app), false);
    if (offset >= 0) {
      assert.equal(r.updater.status().busy, false);
      assert.deepEqual(await fs.readdir(path.join(r.dir, 'updater-cache')), []);
    }
  });
}

test('two repeated quits cannot exit or launch again while the verified installer spawn is pending',
  {timeout:5000}, async t => {
    const launchStarted = deferred(), spawnAccepted = deferred();
    t.after(() => spawnAccepted.resolve());
    const r = await controller(t, { onLaunch:async prepared => {
      launchStarted.resolve(prepared);
      await spawnAccepted.promise;
    }});
    assert.equal((await r.updater.checkAndOffer(r.win,true)).state,'restarting');
    assert.equal(willQuit(r.app), true);
    const prepared = await launchStarted.promise;
    for (let n=0; n<2; n++) {
      r.app.quit();
      assert.equal(willQuit(r.app), true, 'repeated quit must be held until spawn acceptance');
    }
    assert.equal((await r.updater.checkAndOffer(r.win,true)).state, 'busy');
    assert.equal(await fs.readFile(prepared.file,'utf8'),'exe');
    const exiting = once(r.app, 'before-quit');
    spawnAccepted.resolve();
    await exiting;
    assert.deepEqual(r.calls, ['check','Update detected','download','quit','launch:exe','quit','quit','quit']);
    assert.equal(willQuit(r.app), false, 'do not hold the final graceful quit');
    assert.equal(r.app.listenerCount('before-quit'), 0);
  });

test('repeated quit waits through recovery and relaunches the unchanged browser once', {timeout:5000}, async t => {
  const dialogShown = deferred(), dialogClosed = deferred();
  t.after(() => dialogClosed.resolve());
  const r = await controller(t, { failLaunch:true, onDialog:async () => {
    dialogShown.resolve();
    await dialogClosed.promise;
  }});
  assert.equal((await r.updater.checkAndOffer(r.win,true)).state,'restarting');
  assert.equal(willQuit(r.app), true);
  await dialogShown.promise;
  assert.deepEqual(await fs.readdir(path.join(r.dir,'updater-cache')),[]);
  r.app.quit();
  assert.equal(willQuit(r.app), true, 'recovery dialog still owns the lifecycle');
  assert.equal((await r.updater.checkAndOffer(r.win,true)).state,'busy');
  const exiting = once(r.app, 'before-quit');
  dialogClosed.resolve();
  await exiting;
  assert.deepEqual(r.calls.slice(-5), ['launch:exe','The updater could not open.','quit','relaunch','quit']);
  assert.equal(r.updater.status().busy,false);
  assert.equal(willQuit(r.app), false);
});


test('dismissing an in-flight download cancels the stalled stream and removes staging', {timeout:2000}, async t => {
  const dir = await tmp(t), update = selectUpdate(fixture, local, 'linux-x64');
  const cancel = new AbortController();
  let wrote, canceled = false;
  const started = new Promise(resolve => { wrote = resolve; });
  const fetcher = async () => new Response(new ReadableStream({
    start(body) { body.enqueue(Buffer.from('e')); },
    cancel() { canceled = true; },
  }));
  const transfer = downloadInstaller(update, dir, fetcher, {signal:cancel.signal, onProgress:wrote});
  const rejected = assert.rejects(transfer, {name:'AbortError'});
  await started;
  cancel.abort();
  await rejected;
  assert.equal(canceled,true);
  assert.deepEqual(await fs.readdir(dir),[]);
  await assert.rejects(downloadInstaller(update,dir,() => assert.fail('aborted downloads must not fetch'),
    {signal:cancel.signal}), {name:'AbortError'});
  assert.deepEqual(await fs.readdir(dir),[]);
});

test('consented update staging prunes only old owned folders after a clean startup', {timeout:8000}, async t => {
  const dir = await tmp(t), cache = path.join(dir,'updater-cache');
  const old = 'dexerion-update-a0B1c2', recent = 'dexerion-update-J1k2L3';
  const unrelated = 'unrelated', regular = 'dexerion-update-Z9y8X7';
  const installer = FILES['win32-x64'];
  await fs.mkdir(cache);
  for (const [name, bytes, hours] of [[old,'partial',48],[recent,'recent',1],[unrelated,'notes',48]]) {
    const folder = path.join(cache,name);
    await fs.mkdir(folder);
    await fs.writeFile(path.join(folder,installer),bytes);
    const time = new Date(Date.now() - hours * 3600000);
    await fs.utimes(folder,time,time);
  }
  const regularPath = path.join(cache,regular), oldTime = new Date(Date.now()-48*3600000);
  await fs.writeFile(regularPath,'other');
  await fs.utimes(regularPath,oldTime,oldTime);
  const all = [old,recent,unrelated,regular].sort(), kept = [recent,unrelated,regular].sort();
  const names = async () => (await fs.readdir(cache)).sort();
  const assertKept = async () => {
    assert.equal(await fs.readFile(path.join(cache,recent,installer),'utf8'),'recent');
    assert.equal(await fs.readFile(path.join(cache,unrelated,installer),'utf8'),'notes');
    assert.equal(await fs.readFile(regularPath,'utf8'),'other');
  };

  const baseUrl = 'https://github.com/DarrelX4739/Dexerion_Source/releases';
  const manifestUrl = baseUrl + '/latest/download/dexerion-update.json';
  const assetUrl = baseUrl + '/download/' + manifest.tag + '/' + installer;
  const upToDate = envelope({...manifest,build:info.build,source:info.source,tag:releaseTag(info.build,info.source)});
  const activity = {manifest:0,prompt:0,asset:0,quit:0,launch:0,relaunch:0};
  const started = deferred(), stop = new AbortController();
  const fixtureSignal = AbortSignal.any([stop.signal,t.signal]);
  let updateAvailable = false, consent = false, dismissed = false;
  const fetchFixture = async (url, options) => {
    fixtureSignal.throwIfAborted();
    assert.equal(options.redirect,'manual');
    if (url === manifestUrl) {
      activity.manifest++;
      return Response.json(updateAvailable ? fixture : upToDate);
    }
    assert.equal(url,assetUrl);
    activity.asset++;
    return new Response(new ReadableStream({
      start(stream) { stream.enqueue(Buffer.from('e')); },
      cancel() { dismissed = true; },
    }));
  };
  const forbid = name => () => {
    activity[name]++;
    assert.fail('Unexpected updater lifecycle action: ' + name);
  };
  const app = Object.assign(new EventEmitter(), {
    isPackaged:true, getPath(key){assert.equal(key,'userData'); return dir;},
    quit:forbid('quit'), relaunch:forbid('relaunch'),
  });
  const win = {isDestroyed:()=>false};
  const updater = createUpdater({app,profile:{data:{settings:{}}},info,platform:'win32-x64',
    check:(current,os)=>checkRelease(current,os,fetchFixture),
    download:(update,cache,_unused,options)=>{
      fixtureSignal.throwIfAborted();
      return downloadInstaller(update,cache,fetchFixture,options);
    },
    openPrompt:async parent=>{
      fixtureSignal.throwIfAborted();
      assert.equal(parent,win);
      activity.prompt++;
      return {consent:Promise.resolve(consent),signal:fixtureSignal,
        progress(fraction){assert.equal(fraction,1/3); started.resolve();},
        close:()=>assert.fail('An unverified transfer must never advance to handoff'),
        error:()=>assert.fail('Cancellation must not be shown as a download error'),
      };
    },
    launch:forbid('launch'), showRecovery:()=>assert.fail('Unexpected installer recovery'),
  });

  assert.deepEqual(await updater.checkAndOffer(win),{state:'current'});
  assert.deepEqual(await names(),all);
  updateAvailable = true;
  assert.deepEqual(await updater.checkAndOffer(win),{state:'dismissed'});
  assert.deepEqual(await names(),all);
  assert.equal(await fs.readFile(path.join(cache,old,installer),'utf8'),'partial');
  await assertKept();
  assert.deepEqual(activity,{manifest:2,prompt:1,asset:0,quit:0,launch:0,relaunch:0});

  consent = true;
  const transferDeadline = setTimeout(()=>stop.abort(Error('Fixture transfer did not reach its checkpoints')),4500);
  let rejectOnAbort;
  const stopped = new Promise((_, reject)=>{
    rejectOnAbort = ()=>reject(fixtureSignal.reason);
    if (fixtureSignal.aborted) rejectOnAbort();
    else fixtureSignal.addEventListener('abort',rejectOnAbort,{once:true});
  });
  // Observe an already-aborted test before launching or awaiting the transfer.
  void stopped.catch(()=>{});
  const within = operation => Promise.race([operation,stopped]);
  const pending = Promise.resolve().then(()=>{
    fixtureSignal.throwIfAborted();
    return updater.checkAndOffer(win,true);
  });
  try {
    const transferring = await within(Promise.race([started.promise.then(()=>true),pending.then(()=>false)]));
    assert.equal(transferring,true,'The fresh transfer must remain incomplete');
    const entries = await within(names()), added = entries.filter(name=>!kept.includes(name));
    assert.equal(added.length,1);
    assert.match(added[0],/^dexerion-update-[A-Za-z0-9]{6}$/);
    assert.notEqual(added[0],old);
    assert.deepEqual(entries,[...kept,added[0]].sort());
    const payload = path.join(cache,added[0],installer);
    const deadline = Date.now()+3000;
    let written = false;
    do {
      fixtureSignal.throwIfAborted();
      const st = await within(fs.stat(payload).catch(e=>{if(e.code!=='ENOENT') throw e; return null;}));
      if (st?.size === 1) { written = true; break; }
      await new Promise(resolve=>setTimeout(resolve,10));
    } while (Date.now()<deadline);
    assert.equal(written,true,'Wait for actual staged data, not just a progress callback');
    assert.equal(updater.status().busy,true);
  } finally {
    clearTimeout(transferDeadline);
    fixtureSignal.removeEventListener('abort',rejectOnAbort);
    stop.abort();
    const settled = pending.then(()=>true,()=>true);
    let drainTimer;
    try {
      const limit = new Promise(resolve=>{drainTimer=setTimeout(()=>resolve(false),1200);});
      assert.equal(await Promise.race([settled,limit]),true,'Aborted fixture transfer did not settle');
    } finally {
      clearTimeout(drainTimer);
    }
  }
  assert.deepEqual(await pending,{state:'dismissed'});
  assert.equal(dismissed,true);
  assert.deepEqual(await names(),kept);
  await assertKept();
  assert.equal(updater.status().busy,false);
  assert.deepEqual(activity,{manifest:3,prompt:2,asset:1,quit:0,launch:0,relaunch:0});
});

test('failed download retains only one update dialog until it is dismissed', async t => {
  let fetches = 0;
  const r = await controller(t, {failDownload:true, check:async () => {
    if (++fetches === 1) return selectUpdate(fixture, local, 'win32-x64');
    return null;
  }});
  assert.equal((await r.updater.checkAndOffer(r.win,true)).state,'error');
  assert.ok(r.calls.includes('prompt error'));
  assert.equal(r.updater.status().busy,true);
  assert.equal((await r.updater.checkAndOffer(r.win,true)).state,'busy');
  assert.equal(fetches,1);
  r.dismiss();
  assert.equal(r.updater.status().busy,false);
  assert.equal((await r.updater.checkAndOffer(r.win,true)).state,'current');
  assert.equal(fetches,2);
});

test('failed installer launch reopens the unchanged app even if its recovery dialog fails', async t => {
  const r = await controller(t,{failLaunch:true,failDialog:true});
  assert.equal((await r.updater.checkAndOffer(r.win,true)).state,'restarting');
  const terminate = r.app.listeners('will-quit')[0];
  let held = false;
  await terminate({preventDefault(){held=true;}});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(held,true);
  assert.deepEqual(r.calls.slice(-4),['launch:exe','The updater could not open.','relaunch','quit']);
  assert.deepEqual(await fs.readdir(path.join(r.dir,'updater-cache')),[]);
  assert.equal(r.updater.status().busy,false);
});


test('an ordinary quit after a vetoed update quit does not launch the staged installer', async t => {
  const r = await controller(t);
  assert.equal((await r.updater.checkAndOffer(r.win,true)).state,'restarting');
  assert.equal(r.app.listenerCount('will-quit'),1);
  // The first quit did not reach will-quit. A later quit has its own
  // before-quit event and must not be mistaken for the update restart.
  r.app.quit();
  r.app.emit('will-quit',{preventDefault:() => assert.fail('An ordinary quit must not be blocked')});
  assert.equal(r.app.listenerCount('will-quit'),0);
  assert.equal(r.app.listenerCount('before-quit'),0);
  for(let i=0;i<50 && r.updater.status().busy;i++) await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal(r.updater.status().busy,false);
  assert.ok(!r.calls.some(c=>c.startsWith('launch:')));
  assert.deepEqual(await fs.readdir(path.join(r.dir,'updater-cache')),[]);
});


test('Linux recovery relaunches the outer installed AppImage with the original browser arguments', async t => {
  const previous = process.env.APPIMAGE;
  t.after(() => { if (previous === undefined) delete process.env.APPIMAGE; else process.env.APPIMAGE=previous; });
  const image = path.join(await tmp(t), 'path with spaces', 'Dexerion.AppImage');
  process.env.APPIMAGE=image;
  let actual;
  const r = await controller(t,{platform:'linux-x64', failLaunch:true, onRelaunch:(...args)=>{actual=args;}});
  assert.equal((await r.updater.checkAndOffer(r.win,true)).state,'restarting');
  await r.app.listeners('will-quit')[0]({preventDefault(){}});
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(actual,[{execPath:image,args:process.argv.slice(1)}]);
  assert.deepEqual(r.calls.slice(-3),['The updater could not open.','relaunch','quit']);
  assert.deepEqual(await fs.readdir(path.join(r.dir,'updater-cache')),[]);
});

for (const end of ['timeout','second quit','handoff']) {
  test('restart status tracks only the consented attempt through ' + end, async t => {
    let checks = 0;
    const r = await controller(t,{check:async()=> ++checks === 1 ? selectUpdate(fixture,local,'win32-x64') : null});
    const status = () => r.updater.status();
    const manual = () => r.updater.checkAndOffer(r.win,true);
    assert.equal(Object.hasOwn(status(),'restart'),false);
    t.mock.timers.enable({apis:['setTimeout']});
    const result = await manual();
    const pending = {id:1,state:'pending'};
    const cache = path.join(r.dir,'updater-cache');
    assert.equal((await fs.readdir(cache)).length,1);
    t.mock.timers.tick(89999);
    assert.deepEqual(result,{state:'restarting',restart:pending});
    assert.deepEqual(status().restart,pending);
    assert.deepEqual(await manual(),{state:'busy',restart:pending});
    assert.equal(r.app.listenerCount('before-quit'),1);
    assert.equal(r.app.listenerCount('will-quit'),1);
    if (end === 'handoff') {
      const exiting = once(r.app,'before-quit');
      assert.equal(willQuit(r.app),true);
      t.mock.timers.tick(1);
      await exiting;
      assert.deepEqual(r.calls.slice(-2),['launch:exe','quit']);
      assert.equal(status().busy,true);
      assert.equal(Object.hasOwn(status(),'restart'),false);
    } else {
      const gate = deferred(), cleaned = deferred();
      const remove = fs.rm;
      const cleanup = t.mock.method(fs,'rm',async (...args)=>{
        await gate.promise;
        await remove(...args);
        cleaned.resolve();
      });
      if (end === 'timeout') t.mock.timers.tick(1);
      else r.app.quit();
      assert.equal(cleanup.mock.callCount(),1);
      assert.equal(status().busy,true);
      assert.deepEqual(status().restart,pending);
      assert.equal(willQuit(r.app),false);
      gate.resolve();
      await cleaned.promise;
      await new Promise(resolve=>setImmediate(resolve));
      t.mock.timers.tick(90000);
      assert.equal(cleanup.mock.callCount(),1);
      cleanup.mock.restore();
      assert.deepEqual(await fs.readdir(cache),[]);
      assert.equal(status().busy,false);
      assert.deepEqual(status().restart,{id:1,state:'canceled'});
      assert.deepEqual(await manual(),{state:'current'});
      assert.equal(Object.hasOwn(status(),'restart'),false);
      assert.equal(r.calls.some(call=>call.startsWith('launch:')),false);
    }
    assert.equal(r.app.listenerCount('before-quit'),0);
    assert.equal(r.app.listenerCount('will-quit'),0);
  });
}

test('synchronous will-quit drops pending identity before the manual response',async t=>{
  const r=await controller(t);
  const quit=r.app.quit;
  r.app.quit=()=>{
    quit();
    if(r.app.listenerCount('will-quit'))assert.equal(willQuit(r.app),true);
  };
  const result=await r.updater.checkAndOffer(r.win,true);
  assert.deepEqual(result,{state:'restarting'});
  assert.equal(r.updater.status().busy,true);
  assert.equal(Object.hasOwn(r.updater.status(),'restart'),false);
  const exiting=once(r.app,'before-quit');
  await exiting;
  assert.equal(r.calls.filter(c=>c==='launch:exe').length,1);
  assert.equal(r.app.listenerCount('will-quit'),0);
});

test('rejected staging cleanup settles before cancellation and a fresh manual check',async t=>{
  let checks=0;
  const r=await controller(t,{check:async()=>++checks===1?selectUpdate(fixture,local,'win32-x64'):null});
  const result=await r.updater.checkAndOffer(r.win,true);
  const cleanup=Promise.withResolvers();
  const remove=t.mock.method(fs,'rm',()=>cleanup.promise);
  try{
    r.app.quit();
    assert.equal(remove.mock.callCount(),1);
    assert.equal(r.updater.status().busy,true);
    assert.deepEqual(r.updater.status().restart,{id:1,state:'pending'});
    assert.equal(r.app.listenerCount('will-quit'),0);
    assert.equal(r.app.listenerCount('before-quit'),0);
    cleanup.reject(Error('simulated cleanup failure'));
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(r.updater.status().busy,false);
    assert.deepEqual(r.updater.status().restart,{id:result.restart.id,state:'canceled'});
    assert.deepEqual(await r.updater.checkAndOffer(r.win,true),{state:'current'});
    assert.equal(Object.hasOwn(r.updater.status(),'restart'),false);
  }finally{remove.mock.restore();}
});

const { createGraphicsRestart } = require('../../code/src/main/graphics-restart');
const { scheduleReleaseStartup } = require('../../code/src/main/whats-new');

function graphicsFixture(r) {
  const timers = [], failures = [];
  const request = createGraphicsRestart(r.app, {
    allowed: () => !r.updater.status().busy, options: () => ({ args: [] }),
    onFailure: () => failures.push('failed'),
    schedule(fn, ms) {
      assert.equal(ms, 90000);
      const timer = { fire: fn, cleared: false };
      timers.push(timer);
      return timer;
    },
    clear(timer) { timer.cleared = true; },
  });
  return { request, timers, failures };
}

function startupCheck(r) {
  let result;
  scheduleReleaseStartup({ ...r.win, isVisible: () => true, isMinimized: () => false }, {
    defer: fn => fn(), check: win => { result = r.updater.checkAndOffer(win); },
  });
  assert.ok(result);
  return result;
}

for (const kind of ['manual', 'startup']) {
  test('graphics first preserves relaunch during ' + kind + ' check', { timeout: 3000 }, async t => {
    const response = deferred();
    let checks = 0;
    const r = await controller(t, { check: () => { checks++; return response.promise; } });
    const g = graphicsFixture(r);
    assert.equal(g.request(), true);
    const check = kind === 'manual' ? r.updater.checkAndOffer(r.win, true) : startupCheck(r);
    const busy = r.updater.status().busy;
    assert.equal(willQuit(r.app), false);
    response.resolve(null);
    const result = await check;
    assert.deepEqual(r.calls, ['quit', 'relaunch']);
    assert.equal(busy, false);
    assert.equal(checks, 0);
    assert.deepEqual(result, { state: 'graphics-restart' });
    assert.equal(g.timers[0].cleared, true);
  });
}

test('coalesced quit and rapid graphics requests leave only one owner', async t => {
  const r = await controller(t, { check: async () => null });
  const g = graphicsFixture(r);
  assert.equal(g.request(), true);
  for (let i = 0; i < 3; i++) {
    assert.equal(g.request(), false);
    assert.equal((await r.updater.checkAndOffer(r.win, true)).state, 'graphics-restart');
  }
  assert.equal(g.timers.length, 1);
  assert.equal(willQuit(r.app), false);
  assert.equal(willQuit(r.app), false);
  assert.deepEqual(r.calls, ['quit', 'relaunch']);
});

test('retired graphics callbacks cannot disarm or finish a later request', async t => {
  const r = await controller(t, { check: async () => null });
  const g = graphicsFixture(r);
  assert.equal(g.request(), true);
  const [oldFinish] = r.app.listeners('will-quit');
  const [oldBefore] = r.app.listeners('before-quit');
  g.timers[0].fire();
  assert.equal(g.request(), true);
  g.timers[0].fire();
  oldBefore({});
  oldFinish({});
  assert.deepEqual(r.calls, ['quit', 'quit']);
  assert.equal(g.request(), false);
  assert.equal((await startupCheck(r)).state, 'graphics-restart');
  assert.equal(willQuit(r.app), false);
  assert.deepEqual(r.calls, ['quit', 'quit', 'relaunch']);
});

for (const end of ['before veto', 'will veto', 'second quit', 'timeout', 'quit throws', 'relaunch throws']) {
  test('graphics releases checks after ' + end, { timeout: 3000 }, async t => {
    let checks = 0;
    const r = await controller(t, { check: async () => { checks++; return null; } });
    const g = graphicsFixture(r);
    if (end === 'before veto') r.app.quit = () => r.app.emit('before-quit', { defaultPrevented: true });
    if (end === 'quit throws') r.app.quit = () => { throw Error('quit failed'); };
    if (end === 'relaunch throws') r.app.relaunch = () => { throw Error('relaunch failed'); };
    assert.equal(g.request(), end !== 'quit throws');
    if (end === 'will veto') r.app.emit('will-quit', { defaultPrevented: true });
    if (end === 'second quit') { r.app.quit(); assert.equal(willQuit(r.app), false); }
    if (end === 'timeout') {
      assert.equal((await startupCheck(r)).state, 'graphics-restart');
      g.timers[0].fire();
    }
    if (end === 'relaunch throws') assert.equal(willQuit(r.app), true);
    assert.equal(g.failures.length, end === 'relaunch throws' ? 1 : 0);
    assert.equal(g.timers[0].cleared, true);
    assert.equal(r.app.listenerCount('before-quit'), 0);
    assert.equal(r.app.listenerCount('will-quit'), 0);
    assert.equal(r.calls.includes('relaunch'), false);
    assert.equal((await r.updater.checkAndOffer(r.win, true)).state, 'current');
    assert.equal((await startupCheck(r)).state, 'current');
    assert.equal(checks, 2);
  });
}

test('graphics owner is app scoped and disabled startup stays disabled', async t => {
  const r = await controller(t, { enabled: false, check: async () => null });
  const other = await controller(t, { check: async () => null });
  const g = graphicsFixture(r);
  assert.equal(g.request(), true);
  assert.equal((await startupCheck(r)).state, 'disabled');
  assert.equal((await startupCheck(other)).state, 'current');
  assert.equal((await r.updater.checkAndOffer(r.win, true)).state, 'graphics-restart');
  g.timers[0].fire();
  assert.equal((await r.updater.checkAndOffer(r.win, true)).state, 'current');
});

test('updater first keeps priority through verified handoff and final quit', { timeout: 3000 }, async t => {
  const r = await controller(t);
  const g = graphicsFixture(r);
  const check = r.updater.checkAndOffer(r.win, true);
  assert.equal(g.request(), false);
  assert.equal((await check).state, 'restarting');
  assert.equal(g.request(), false);
  const exiting = once(r.app, 'before-quit');
  assert.equal(willQuit(r.app), true);
  await exiting;
  assert.deepEqual(r.calls, ['check','Update detected','download','quit','launch:exe','quit']);
  assert.equal(g.timers.length, 0);
});

for (const coalesced of [true, false]) {
  test('graphics first excludes a complete update with repeated quit coalesced=' + coalesced,
    { timeout: 3000 }, async t => {
      const r = await controller(t);
      const g = graphicsFixture(r);
      let requests = 0;
      r.app.quit = () => {
        if (++requests === 1 || !coalesced) r.app.emit('before-quit');
      };
      assert.equal(g.request(), true);
      const result = await r.updater.checkAndOffer(r.win, true);
      const held = willQuit(r.app);
      assert.equal(held, false);
      assert.equal(requests, 1);
      assert.deepEqual(r.calls, ['relaunch']);
      assert.equal(result.state, 'graphics-restart');
      assert.equal(r.updater.status().restart, undefined);
    });
}
