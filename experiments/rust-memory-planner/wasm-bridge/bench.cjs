'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {performance}=require('node:perf_hooks');
const {createHash}=require('node:crypto');
const ref=require('../../../code/code/src/main/memsaver');
const {makeRustPlanner}=require('./adapter.cjs');
const {synthetic}=require('../differential.cjs');
const NOW=1_790_123_456_789, FLOOR=60_000, ROUNDS=8, REPEATS=7;
const med=(values)=>{const a=[...values].sort((a,b)=>a-b);return (a[(a.length-1)>>1]+a[a.length>>1])/2;};
function time(call,cases,reps) {
  let combined=0;
  const before=performance.now();
  for(let r=0;r<reps;r++)for(const c of cases) {
    const groups=call(c,NOW,FLOOR);
    combined+=groups.length*17;
    for(const g of groups)combined+=g.length+(g[0]?.tabId??0);
  }
  return {ms:performance.now()-before,checksum:combined};
}
const [file,out,...extra]=process.argv.slice(2);
assert(file&&out&&!extra.length);
const bytes=fs.readFileSync(file);
const seen=performance.now();
const module_=new WebAssembly.Module(bytes);
assert.deepEqual(WebAssembly.Module.imports(module_),[],'standalone wasm must not import host capabilities');
const machine=new WebAssembly.Instance(module_,{});
const loadMs=performance.now()-seen;
const planner=makeRustPlanner(machine,ref);
// Match collectTabSnaps's canonical number defaults, preserving JS behavior.
const cases=synthetic().filter(x=>x.length>0).map(x=>x.map(s=>({...s,pid:s.pid||0,
  memMB:s.memMB||0,lastActive:s.lastActive||0,url:s.url||''})));
for(const [i,x] of cases.entries())
  assert.deepEqual(planner.rank(x,NOW,FLOOR),ref.orderedEligibleGroups(x,NOW,FLOOR),'adapter parity fixture '+i);
assert.equal(planner.state.wasmCalls,cases.length,'test must hit Rust and never silently fall back');
const groups=Array.from(new Set(cases.map(x=>x.length))).sort((a,b)=>a-b);
const outRows=[];
for(const n of groups){
  const c=cases.filter(x=>x.length===n);
  time(ref.orderedEligibleGroups,c,3);time(planner.rank,c,3);
  const sample=[];
  for(let round=0;round<ROUNDS;round++){
    const order=round%2===0?['js','rust']:['rust','js'];
    const row={order};
    for(const name of order) {
      const fn=name==='js'?ref.orderedEligibleGroups:planner.rank;
      row[name]=time(fn,c,REPEATS);
    }
    assert.equal(row.js.checksum,row.rust.checksum);
    assert(row.js.ms>0&&row.rust.ms>0);
    sample.push(row);
  }
  outRows.push({tabs:n,fixtures:c.length,evalsPerArm:c.length*REPEATS,
    jsMs:med(sample.map(r=>r.js.ms)),rustMs:med(sample.map(r=>r.rust.ms)),
    pairedDeltaPct:med(sample.map(r=>100*(r.rust.ms/r.js.ms-1))),pairs:sample});
}
assert.equal(planner.state.fallbackCalls,0,'candidate silently avoided the Rust path');
fs.writeFileSync(out,JSON.stringify({schema:1,sourceSha:process.env.GITHUB_SHA??null,platform:process.platform,node:process.version,
  wasmBytes:bytes.length,wasmSha256:createHash('sha256').update(bytes).digest('hex'),abi:1,
  coldWasmModuleAndInstanceMs:loadMs,wasmCalls:planner.state.wasmCalls,
  differentialCases:cases.length,fallbackCalls:planner.state.fallbackCalls,
  rows:outRows,scope:'In-process JS vs Rust+Wasm boundary microbenchmark. Includes ancestry-free data marshalling and mapping back to the exact source snapshots. No app RAM, UI, CPU or battery claim.'},null,2)+'\n');
console.log('Wasm exact parity across',cases.length,'conditions and 8 balanced pairs in each tab-size group.');
