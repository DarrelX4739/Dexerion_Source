'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const [folder,out,...extra]=process.argv.slice(2);
assert(folder&&out&&!extra.length);
const get=f=>JSON.parse(fs.readFileSync(path.join(folder,f),'utf8'));
const manifest=get('rust-payload-manifest.json');
const payload=fs.readFileSync(path.join(folder,'../code/src/main/rust-assets/memory-planner.wasm'));
assert.equal(manifest.bytes,payload.length);
assert.equal(manifest.abi,1);
assert.equal(manifest.target,'wasm32-unknown-unknown');
assert.equal(manifest.sha256,createHash('sha256').update(payload).digest('hex'));
function leafSpecs(suites){
 return suites.flatMap(s=>[...(s.specs||[]),...leafSpecs(s.suites||[])]);
}
const states={};
for(const arm of ['fallback','wasm']){
 const file=get(arm+'-pressure-results.json');
 assert.equal(file.stats.unexpected,0);
 assert.equal(file.stats.flaky,0);
 assert.equal(file.stats.expected,1);
 assert.equal(file.stats.skipped,0);
 const specs=leafSpecs(file.suites);
 assert.equal(specs.length,1);
 assert.match(specs[0].title,/native and silent drafts.*pressure$/);
 assert.equal(specs[0].tests.length,1);
 const {results}=specs[0].tests[0];
 assert.equal(results.length,1);
 assert.equal(results[0].status,'passed');
 const a=results[0].attachments.filter(a=>a.name==='main-rust-memory-planner');
 assert.equal(a.length,1);
 assert.equal(a[0].contentType,'application/json');
 assert(typeof a[0].body==='string' && a[0].body.length<4096,'only bounded inline receipt supported');
 const str=a[0].body.trim();
 const {before,after}=JSON.parse(str.startsWith('{')?str:Buffer.from(str,'base64').toString('utf8'));
 for(const v of [before,after])assert([v.wasmCalls,v.fallbackCalls].every(n=>Number.isSafeInteger(n)&&n>=0));
 if(arm==='fallback'){
   assert.deepEqual([after.loaded,after.available,after.sha256,after.wasmCalls],[false,false,null,0]);
   assert(after.fallbackCalls>before.fallbackCalls);
 }else{
   assert.equal(after.sha256,manifest.sha256);
   assert(after.loaded&&after.available&&after.wasmCalls>before.wasmCalls);
   assert.equal(after.fallbackCalls,before.fallbackCalls);
 }
 states[arm]={before,after};
}
fs.writeFileSync(out,JSON.stringify({schema:1,head:process.env.GITHUB_SHA,platform:process.platform,
 sourceBase:'b26df5ef855c84f5270993b54bdaa23571e1e2d3',sourceTree:'2bf3e9eab1845e7ec2982701b3754a6de6c2bd74',
 manifest,states,scope:'Real source Electron process, synthetic pressure trigger and both protected and pristine fixture tabs. Not active packaged browser or measured performance.'},null,2)+'\n');
