'use strict';
// Hosted runner only. A private, synthetic fetch fixture streams the exact
// locally built B installer. The production feed, verifier, downloader and
// final OS handoff are unchanged. The app lifecycle and consent are fixtures.
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { Readable } = require('node:stream');
const { generateKeyPairSync, createHash, sign, createPublicKey } = require('node:crypto');
const { FILES, MANIFEST, checkRelease, downloadInstaller, releaseTag } =
  require('../../code/code/src/main/update-feed');
const { createUpdater } = require('../../code/code/src/main/updater');

const trusted = 'https://github.com/DarrelX4739/Dexerion_Source/releases';
const platform = process.platform + '-' + process.arch;
function temporary(file) {
  const rel = path.relative(path.resolve(process.env.RUNNER_TEMP), path.resolve(file));
  assert(rel && !rel.startsWith('..') && !path.isAbsolute(rel), 'Expected a disposable runner path');
  return path.resolve(file);
}
async function hash(file) {
  const h = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) h.update(chunk);
  return h.digest('hex');
}
async function keygen(dir) {
  const keys = generateKeyPairSync('ed25519');
  await fsp.mkdir(dir, { mode: 0o700 });
  await fsp.writeFile(path.join(dir, 'test-public.pem'), keys.publicKey.export({type:'spki',format:'pem'}), { flag:'wx' });
  await fsp.writeFile(path.join(dir, 'test-private.pem'), keys.privateKey.export({type:'pkcs8',format:'pem'}), { flag:'wx',mode:0o600 });
}
async function signAll(dir, pairs) {
  const privateFile = path.join(dir, 'test-private.pem');
  const privateKey = await fsp.readFile(privateFile);
  await fsp.unlink(privateFile);
  for (const [setup, identityPath, sealed] of pairs) {
    const info = JSON.parse(await fsp.readFile(identityPath, 'utf8'));
    assert(createPublicKey(privateKey).equals(createPublicKey(info.publicKey)), 'Fixture signer does not match the enrolled public key');
    assert.equal(path.basename(setup), FILES[platform]);
    const payload = Buffer.from(JSON.stringify({ schema:1, channel:'stable', build:info.build, source:info.source,
      version:info.version, tag:releaseTag(info.build,info.source), issuedAt:Date.now(), expiresAt:Date.now()+3600000,
      assets:{[platform]:{name:FILES[platform],size:(await fsp.stat(setup)).size,sha256:await hash(setup)}} }));
    const envelope = {payload:payload.toString('base64'),signature:sign(null,payload,privateKey).toString('base64')};
    await fsp.writeFile(sealed, JSON.stringify(envelope), {flag:'wx'});
  }
}
async function exercise(sealed, setup, from, to, installed, profile) {
  const lower = JSON.parse(await fsp.readFile(from, 'utf8'));
  const higher = JSON.parse(await fsp.readFile(to, 'utf8'));
  assert(createPublicKey(lower.publicKey).equals(createPublicKey(higher.publicKey)), 'Fixture builds must share one enrolled key');
  assert(higher.build > lower.build && higher.source !== lower.source);
  assert.equal(path.basename(setup), FILES[platform]);
  const envelope = JSON.parse(await fsp.readFile(sealed, 'utf8'));
  const original = await hash(installed);
  const cache = path.join(profile, 'updater-cache');
  const cacheEntries = async () => {
    try { return (await fsp.readdir(cache)).sort(); }
    catch (e) { if (e.code === 'ENOENT') return []; throw e; }
  };
  // Successful Setup handoffs intentionally leave a verified installer in
  // the cache temporarily; the updater prunes it later. The next declined
  // or cancelled attempt must not add anything to the existing cache.
  const oldEntries = await cacheEntries();
  const manifestUrl = trusted + '/latest/download/' + MANIFEST;
  const installerUrl = trusted + '/download/' + releaseTag(higher.build,higher.source) + '/' + FILES[platform];
  const app = Object.assign(new EventEmitter(), {
    isPackaged:true,
    getVersion:()=>lower.version,
    getPath(key) { if(key==='userData') return profile; if(key==='exe') return installed; throw Error('Unmapped staging path'); },
    quit() {
      setImmediate(() => {
        const event = { blocked:false, preventDefault() { this.blocked=true; } };
        this.emit('will-quit',event);
        if(!event.blocked) process.exit(exitState === 'restarting' && !handoffFailed ? 0 : 1);
      });
    },
    relaunch() { handoffFailed=true; },
  });
  if(process.platform==='linux') process.env.APPIMAGE=installed;
  let mode, reads=0, total=0, promptErrors=0, exitState, handoffFailed=false;
  let quitCount=0, promptController;
  app.on('will-quit',()=>quitCount++);
  const fixtureFetch=async (url, options)=>{
    assert.equal(options.redirect,'manual');
    if(url===manifestUrl) return Response.json(envelope);
    assert.equal(url,installerUrl,'Only the two local fixture routes may be resolved');
    reads++;
    if(mode==='interrupted') {
      return new Response(new ReadableStream({start(c){ c.error(Error('fixture interruption')); }}));
    }
    if(mode==='cancel') {
      // The transport does not react to fetch's optional signal; the updater
      // must abort its own streaming pipeline even if reads stop arriving.
      return new Response(new ReadableStream({start(c){ c.enqueue(new Uint8Array([42])); }}));
    }
    return new Response(Readable.toWeb(fs.createReadStream(setup,{highWaterMark:64*1024})),{status:200});
  };
  const u=createUpdater({app, info:lower, platform, profile:{data:{settings:{}}},
    dialog:{showMessageBox:async()=>{handoffFailed=true;}},
    check:(local,os)=>checkRelease(local,os,fixtureFetch),
    download:(update,cache,_unused,options)=>downloadInstaller(update,cache,fixtureFetch,options),
    openPrompt:async()=>{
      const ct=promptController=new AbortController();
      return {consent:Promise.resolve(mode!=='decline'), signal:ct.signal, close(){},
        error(){promptErrors++;}, progress(frac){if(!ct.signal.aborted) total=frac; if(mode==='cancel') ct.abort();}};
    },
  });
  const win={isDestroyed(){return false;}};
  const state=async next=>{mode=next;return (await u.checkAndOffer(win,true)).state;};
  const assertUnchanged=async()=>{
    assert.equal(await hash(installed),original);
    assert.equal(quitCount,0);
    assert.deepEqual(await cacheEntries(),oldEntries);
  };
  assert.equal(u.status().supported,true);
  assert.equal(await state('decline'),'dismissed');
  assert.equal(reads,0);
  await assertUnchanged();
  assert.equal(await state('cancel'),'dismissed');
  assert.equal(reads,1);
  assert(total>0 && total<1, 'Unexpected first progress value: '+total);
  await assertUnchanged();
  assert.equal(await state('interrupted'),'error');
  assert.equal(promptErrors,1);
  assert.equal(await state('accept'),'busy','A failed update cannot open another prompt before dismissal.');
  assert.equal(reads,2);
  promptController.abort();
  assert.equal(u.status().busy,false);
  await assertUnchanged();
  console.log('Staging '+lower.version+' → '+higher.version+': decline, download cancellation and interruption left the installed file and existing cache unchanged.');
  exitState=await state('accept');
  assert.equal(exitState,'restarting');
  assert.equal(total,1);
  assert.equal(reads,3);
  console.log('Staging '+lower.version+' → '+higher.version+': retry verified signed manifest, full size and SHA-256, and started native Setup handoff.');
}
(async()=>{
  assert.equal(process.env.CI,'true');
  assert.equal(process.env.GITHUB_ACTIONS,'true');
  assert(['refs/heads/mock','refs/heads/S1', 'refs/heads/s1-github-update-rehearsal'].includes(process.env.GITHUB_REF));
  const [command,...args]=process.argv.slice(2);
  if(command==='keygen'){assert.equal(args.length,1);await keygen(temporary(args[0]));}
  else if(command==='seal'){assert.equal(args.length,7);const [dir,...files]=args.map(temporary);await signAll(dir,[files.slice(0,3),files.slice(3)]);}
  else if(command==='exercise'){assert.equal(args.length,6);await exercise(...args.map(temporary));}
  else throw Error('Unknown rehearsal command');
})().catch(e=>{console.error(e);process.exit(1);});
