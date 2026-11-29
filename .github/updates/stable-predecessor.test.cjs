'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash, generateKeyPairSync, sign } = require('node:crypto');
const { LEGACY, verifyPredecessor } = require('./stable-predecessor.cjs');
const { FILES, MANIFEST, DAY, releaseTag } = require('../../code/code/src/main/update-feed');

const key = () => generateKeyPairSync('ed25519');
const original = key();
const replacement = key();
const publicKey = original.publicKey.export({ format:'pem', type:'spki' }).toString();
const now = Date.UTC(2026,10,29);
const candidate = { build: 200, source:'a'.repeat(40), publicKey, version:'1.0.1' };
const sha = s => 'sha256:' + createHash('sha256').update(s).digest('hex');
const legacy = { id:LEGACY.id, tag_name:LEGACY.tag, draft:false, prerelease:false,
  assets:[{ id:LEGACY.assetId, name:LEGACY.assetName, digest:LEGACY.digest }] };

function fixture(variant = {}, signer = original) {
  const prev = { schema:1, channel:'stable', build:100, source:'b'.repeat(40),
    version:'1.0.0', issuedAt:now-DAY, expiresAt:now+89*DAY,
    assets:Object.fromEntries(Object.entries(FILES).map(([os,name])=>[os,{name,size:33,sha256:'c'.repeat(64)}])),
    ...variant };
  const tag = releaseTag(prev.build,prev.source);
  prev.tag = tag;
  const signedBytes = Buffer.from(JSON.stringify(prev));
  const manifest = Buffer.from(JSON.stringify({
    payload:signedBytes.toString('base64'),
    signature:sign(null,signedBytes,signer.privateKey).toString('base64'),
  }));
  const latest = { id:12345, tag_name:tag, draft:false, prerelease:false, assets:[
    { name:MANIFEST, digest:sha(manifest), size:manifest.length },
    ...Object.values(prev.assets).map(a=>({ name:a.name,size:a.size,digest:'sha256:'+a.sha256 })),
  ] };
  return {latest,manifest,candidate,now};
}

test('only the pinned public legacy installation and explicit protected bootstrap can enroll S1', () => {
  const input = {latest:legacy,candidate:{...candidate,version:'1.0.0'},bootstrap:true,priorSignedRelease:false,now};
  assert.match(verifyPredecessor(input), /first signed S1/);
  assert.throws(()=>verifyPredecessor({...input,bootstrap:false}),/bootstrap approval/);
  assert.throws(()=>verifyPredecessor({...input,priorSignedRelease:true}),/bootstrap approval/);
  assert.throws(()=>verifyPredecessor({...input,candidate}),/only enroll/);
  const spoofed = {...legacy,assets:[{...legacy.assets[0],digest:'sha256:'+'c'.repeat(64)}]};
  for (const latest of [null, spoofed, {...legacy,draft:true}, {...legacy,tag_name:'preview'}]) {
    assert.throws(()=>verifyPredecessor({...input,latest}),/Unexpected GitHub Latest/);
  }
});
test('authenticated live or expired Latest sets the signed rollback floor', () => {
  assert.match(verifyPredecessor(fixture()), /strictly newer/);
  assert.match(verifyPredecessor(fixture({issuedAt:now-95*DAY,expiresAt:now-5*DAY})), /strictly newer/);
  const f = fixture();
  for (const bad of [{version:'1.0.0'}, {version:'0.9.5'}, {version:null}, {build:100},
    {build:99}, {source:'b'.repeat(40)}]) assert.throws(()=>verifyPredecessor({...f,candidate:{...candidate,...bad}}));
  assert.doesNotThrow(()=>verifyPredecessor({...f,candidate:{...candidate,version:'2.0.0'}}));
  assert.throws(()=>verifyPredecessor(fixture({version:undefined})),/no versioned rollback floor/);
});
test('a missing, untrusted, malformed or mismatched manifest never silently bootstraps', () => {
  const f=fixture();
  assert.throws(()=>verifyPredecessor({...f,bootstrap:true,manifest:null}),/metadata bytes/);
  assert.throws(()=>verifyPredecessor(fixture({},replacement)),/signature did not match/);
  assert.throws(()=>verifyPredecessor(fixture({issuedAt:now+12*DAY})),/invalid issue time/);
  assert.throws(()=>verifyPredecessor(fixture({expiresAt:now+95*DAY})),/invalid or no longer current/);
  const noManifest={...f.latest,assets:f.latest.assets.filter(a=>a.name!==MANIFEST)};
  assert.throws(()=>verifyPredecessor({...f,bootstrap:true,latest:noManifest}),/exactly one/);
  const largeManifest={...f.latest,assets:f.latest.assets.map(a=>a.name===MANIFEST?{...a,size:16385}:a)};
  assert.throws(()=>verifyPredecessor({...f,latest:largeManifest}),/too large/);
  const duplicate={...f.latest,assets:[...f.latest.assets,f.latest.assets[0]]};
  assert.throws(()=>verifyPredecessor({...f,latest:duplicate}),/exactly one/);
  const versionedWrongTag={...f.latest,tag_name:releaseTag(90,'e'.repeat(40))};
  assert.throws(()=>verifyPredecessor({...f,latest:versionedWrongTag}),/authenticated metadata/);
  const wrongInstaller={...f.latest,assets:f.latest.assets.map(a=>a.name===FILES['win32-x64']?{...a,size:44}:a)};
  assert.throws(()=>verifyPredecessor({...f,latest:wrongInstaller}),/release file/);
  const modified=Buffer.from(f.manifest); modified[modified.length-2]^=1;
  assert.throws(()=>verifyPredecessor({...f,manifest:modified}),/metadata bytes/);
});
