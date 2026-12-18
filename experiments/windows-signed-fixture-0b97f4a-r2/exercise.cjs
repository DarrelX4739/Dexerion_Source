'use strict';
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createHash, generateKeyPairSync, sign } = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { Readable } = require('node:stream');

const source = '0b97f4ac59fee45e274615641ea576c332c63788';
const ref = 'refs/heads/review/windows-signed-fixture-0b97f4a-r2';
const setupName = 'Dexerion-Setup-Branded.exe';
const platform = 'win32-x64';
const repoRelease = 'https://github.com/DarrelX4739/Dexerion_Source/releases';
const tabUrl = 'about:blank#dexerion-signed-fixture';
const sentinel = 'synthetic signed update fixture';
const bookmark = { id: 'signed-rehearsal-bookmark', title: 'Rehearsal bookmark', url: tabUrl, type: 'url' };

function guard() {
  assert.equal(process.platform, 'win32');
  assert.equal(process.arch, 'x64');
  assert.equal(process.env.CI, 'true');
  assert.equal(process.env.GITHUB_ACTIONS, 'true');
  assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted');
  assert.equal(process.env.GITHUB_REPOSITORY, 'DarrelX4739/Dexerion_Source');
  assert.equal(process.env.GITHUB_REF, ref);
}
function inside(root, file) {
  assert(path.isAbsolute(root) && path.isAbsolute(file));
  const relative = path.relative(root, file);
  assert(relative && !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep));
}
function json(file) { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); }
async function fileSha(file) {
  const hash = createHash('sha256');
  for await (const bytes of fs.createReadStream(file)) hash.update(bytes);
  return hash.digest('hex');
}

function fixtureCases(releaseTag, base, other) {
  const differently = fields => {
    const body = { ...base, ...fields };
    return { ...body, tag: releaseTag(body.build, body.source) };
  };
  return {
    expired: differently({ issuedAt: base.issuedAt - 120000, expiresAt: base.issuedAt - 60000 }),
    foreign: base,
    stale: differently({ build: base.build - 2, source: other }),
    current: differently({ build: base.build, source: other, version: '1.0.0' }),
    wrongHash: differently({ assets: { [platform]: {
      ...base.assets[platform], sha256: '0'.repeat(64),
    } } }),
    ready: base,
  };
}

function versionOverlay(body, lock) {
  const before = JSON.parse(body);
  let next = body.replace(/^  "version": "1\.0\.0",(\r?)$/m, '  "version": "1.0.1",$1');
  if (lock) next = next.replace(/(^    "": \{\r?\n      "name": "dexerion",\r?\n      "version": ")1\.0\.0(",\r?)$/m, (_m, prefix, suffix) => prefix + '1.0.1' + suffix);
  const expected = structuredClone(before);
  assert.equal(expected.version, '1.0.0');
  expected.version = '1.0.1';
  if (lock) {
    assert.equal(expected.packages[''].version, '1.0.0');
    expected.packages[''].version = '1.0.1';
  }
  assert.deepEqual(JSON.parse(next), expected);
  assert.notEqual(next, body);
  return next;
}

function profileFixture(mode, dir) {
  assert.equal(path.resolve(dir), path.resolve(process.env.APPDATA, 'Dexerion'));
  const account = path.join(dir, 'Accounts', 'default');
  const sentinelPath = path.join(dir, 'signed-update-fixture.txt');
  if (mode === 'seed') {
    assert(!fs.existsSync(dir));
    fs.mkdirSync(account, { recursive: true });
    const save = (file, data) => fs.writeFileSync(file, JSON.stringify(data), { flag: 'wx' });
    const bookmarks = { roots: { bar: [bookmark], other: [] } };
    save(path.join(dir, 'bookmarks.json'), bookmarks);
    save(path.join(account, 'bookmarks.json'), bookmarks);
    save(path.join(dir, 'settings.json'), { autoUpdate: false, fontSize: 'large' });
    save(path.join(dir, 'tabs.json'), { windows:[{ accountId:'default', activeIndex:0,
      tabs:[{ url:tabUrl, title:'Rehearsal tab' }], groups:[] }] });
    fs.writeFileSync(sentinelPath, sentinel, { flag: 'wx' });
  } else {
    assert.equal(mode, 'verify');
    assert.equal(fs.readFileSync(sentinelPath, 'utf8'), sentinel);
    assert(json(path.join(account, 'bookmarks.json')).roots.bar.some(x => x.id === bookmark.id && x.url === tabUrl));
    const settings = json(path.join(dir, 'settings.json'));
    assert.equal(settings.autoUpdate, false);
    assert.equal(settings.fontSize, 'large');
    assert(json(path.join(dir, 'tabs.json')).windows.flatMap(w => w.tabs.map(t => t.url)).includes(tabUrl));
  }
}

function archiveVerify(app, archive, version) {
  inside(process.env.RUNNER_TEMP, archive);
  const { extractFile, listPackage } = require(path.join(app, 'code/build/node_modules/@electron/asar'));
  assert.equal(JSON.parse(extractFile(archive, 'package.json')).version, version);
  const settings = extractFile(archive, 'src/renderer/pages/settings.html');
  assert.equal(createHash('sha256').update(settings).digest('hex'),
    '710bbf2ac1a198508989dc8d2096dcaaaa22da992c1adb4cb424d229afc68b4c');
  assert(!listPackage(archive).some(p => /(?:^|[\\/])update-build-info\.json$/i.test(p)));
}

async function exercise(appDir, setup, baseline, b, installed, cacheParent) {
  for (const file of [setup, installed, cacheParent]) inside(process.env.RUNNER_TEMP, file);
  assert.equal(path.basename(setup), setupName);
  assert.equal(path.basename(installed), 'Dexerion.exe');
  assert.equal(baseline.sourceCommit, source);
  assert.notEqual(b.sourceCommit, source);
  assert.match(b.sourceCommit, /^[0-9a-f]{40}$/);
  assert.equal(b.appVersion, '1.0.1');
  const exact = file => path.join(appDir, 'code/code/src/main', file);
  const { FILES, MANIFEST, checkRelease, downloadInstaller, releaseTag } = require(exact('update-feed.js'));
  const { createUpdater } = require(exact('updater.js'));
  assert.equal(FILES[platform], setupName);

  // No code may fall back to Node's live fetch. Neither installed application
  // is enrolled; this clock/key/consent/transport exists only in this process.
  globalThis.fetch = async () => { throw Error('Live fetch is not part of this fixture.'); };
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const foreignKey = generateKeyPairSync('ed25519').privateKey;
  const current = { build: 1100, source, version: '1.0.0',
    publicKey: publicKey.export({ type: 'spki', format: 'pem' }) };
  const installAsar = path.join(path.dirname(installed), 'resources', 'app.asar');
  assert.equal(await fileSha(installed), baseline.appExeSha256);
  assert.equal(await fileSha(installAsar), baseline.appAsarSha256);
  const exactSha = await fileSha(setup);
  assert.equal(exactSha, b.artifactSha256);
  assert.notEqual(exactSha, '0'.repeat(64));
  const size = (await fsp.stat(setup)).size;
  assert.equal(size, b.artifactBytes);
  const now = Date.now();
  const manifest = { schema:1, channel:'stable', build:1101, source:b.sourceCommit, version:'1.0.1',
    tag:releaseTag(1101,b.sourceCommit), issuedAt:now, expiresAt:now+20*60000,
    assets:{ [platform]:{ name:setupName, size, sha256:exactSha } } };
  const cases = fixtureCases(releaseTag, manifest, b.sourceCommit);
  const envelope = (m, k) => {
    const bytes = Buffer.from(JSON.stringify(m));
    return { payload:bytes.toString('base64'), signature:sign(null,bytes,k).toString('base64') };
  };
  const manifestUrl = repoRelease + '/latest/download/' + MANIFEST;
  const installerUrl = repoRelease + '/download/' + manifest.tag + '/' + setupName;
  await fsp.mkdir(cacheParent);
  const cache = path.join(cacheParent, 'updater-cache');
  let mode, manifests=0, downloads=0, prompts=0, errors=0, closes=0, quit=0, willQuit=0, recovered=0, progress=0, success=false, ct, rejectedCheck, rejectedDownload;
  const clean = async () => {
    assert.equal(await fileSha(installAsar), baseline.appAsarSha256);
    assert.equal(await fileSha(installed), baseline.appExeSha256);
    assert.equal(quit, 0);
    assert.equal(recovered, 0);
    assert.deepEqual(await fsp.readdir(cache).catch(e => {
      if(e.code === 'ENOENT') return []; throw e;
    }), []);
  };
  const app = Object.assign(new EventEmitter(), {
    isPackaged:true,
    getVersion: () => current.version,
    getPath(name) {
      if (name === 'exe') return installed;
      if (name === 'userData') return cacheParent;
      throw Error('Unmapped fixture path.');
    },
    quit() {
      quit++;
      setImmediate(() => {
        app.emit('before-quit');
        const e = { vetoed:false, preventDefault() { this.vetoed=true; } };
        willQuit++;
        app.emit('will-quit', e);
        if (!e.vetoed) {
          if (!success || recovered || quit !== 2 || willQuit !== 2) process.exit(1);
          console.log('DEX_WIN_UPDATE_PASS signed-accepted-real-native-handoff');
          process.exit(0);
        }
      });
    },
    relaunch() { recovered++; },
  });
  const fixture = async (url, request) => {
    assert.equal(request.redirect, 'manual');
    if (url === manifestUrl) {
      manifests++;
      return Response.json(envelope(cases[mode], mode === 'foreign' ? foreignKey : privateKey));
    }
    assert.equal(url, installerUrl);
    assert(['wrongHash','ready'].includes(mode));
    downloads++;
    return new Response(Readable.toWeb(fs.createReadStream(setup, { highWaterMark: 256*1024 })));
  };
  const client = createUpdater({
    app, info:current, platform, profile:{ data:{ settings:{} } },
    check:async(local, os)=>{
      try { return await checkRelease(local,os,fixture); }
      catch (e) { rejectedCheck=e.message; throw e; }
    },
    download:async(update, cachePath, _none, options)=>{
      try { return await downloadInstaller(update,cachePath,fixture,options); }
      catch(e) { rejectedDownload=e.message; throw e; }
    },
    showRecovery:async()=>{ recovered++; },
    openPrompt:async()=>{
      prompts++;
      ct = new AbortController();
      return { consent:Promise.resolve(true), signal:ct.signal, close(){closes++;},
        error(){errors++;}, progress(fraction){progress=fraction;} };
    },
    // Intentionally no launch override: use updater.js's default nativeLaunch.
  });
  assert.equal(client.status().supported, true);
  const win = { isDestroyed(){return false;} };
  const state = async test => { mode=test; rejectedCheck=undefined; rejectedDownload=undefined; return (await client.checkAndOffer(win,true)).state; };
  for (const [test, expected] of [['expired','error'],['foreign','error'],['stale','current'],['current','current']]) {
    assert.equal(await state(test), expected);
    if(test==='expired') assert.match(rejectedCheck,/no longer current/);
    else if(test==='foreign') assert.match(rejectedCheck,/signature did not match/);
    else assert.equal(rejectedCheck,undefined);
    assert.equal(rejectedDownload,undefined);
    assert.equal(client.status().busy, false);
    await clean();
  }
  assert.equal(manifests,4);
  assert.equal(prompts,0);
  assert.equal(downloads,0);
  console.log('DEX_WIN_UPDATE_PASS signed-expiry-wrong-key-and-version-rejections');
  assert.equal(await state('wrongHash'), 'error');
  assert.equal(rejectedCheck,undefined);
  assert.match(rejectedDownload,/installer did not match the signed update/);
  assert.equal(downloads,1);
  assert.equal(prompts,1);
  assert.equal(errors,1);
  assert.equal(closes,0);
  assert.equal(client.status().busy, true);
  ct.abort();
  assert.equal(client.status().busy, false);
  await clean();
  console.log('DEX_WIN_UPDATE_PASS signed-wrong-hash-no-native-handoff');
  setTimeout(()=>{console.error('DEX_WIN_UPDATE_HOLD native-handoff-timeout'); process.exit(1);}, 45000).unref();
  assert.equal(await state('ready'), 'restarting');
  assert.equal(rejectedCheck,undefined);
  assert.equal(rejectedDownload,undefined);
  assert.equal(progress,1);
  assert.equal(manifests,6);
  assert.equal(downloads,2);
  assert.equal(prompts,2);
  assert.equal(errors,1);
  assert.equal(closes,1);
  success=true;
}

async function main() {
  guard();
  const [mode, ...args] = process.argv.slice(2);
  if (mode === 'overlay') {
    assert.equal(args.length, 1);
    for (const name of ['package.json','package-lock.json']) {
      const file = path.join(args[0], 'code/build', name);
      fs.writeFileSync(file, versionOverlay(fs.readFileSync(file,'utf8'), name === 'package-lock.json'));
    }
  } else if (mode === 'seed' || mode === 'verify') {
    assert.equal(args.length, 1);
    profileFixture(mode,args[0]);
  } else if (mode === 'verify-asar') {
    assert.equal(args.length, 3);
    archiveVerify(...args);
  } else if (mode === 'exercise') {
    process.exitCode=1;
    assert.equal(args.length, 6);
    const [app, setup, receiptA, receiptB, installed, fixtureCache] = args;
    await exercise(app, setup, json(receiptA), json(receiptB), installed, fixtureCache);
  } else throw Error('Unrecognized fixture mode.');
}
module.exports = { versionOverlay, fixtureCases };
if (require.main === module) main().catch(() => {
  console.error('DEX_WIN_UPDATE_HOLD fixture-controller');
  process.exit(1);
});
