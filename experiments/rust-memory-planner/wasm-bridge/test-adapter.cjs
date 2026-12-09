'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {makeRustPlanner}=require('./adapter.cjs');
const MEM=require('../../../code/code/src/main/memsaver');
const rows=[
  {hasView:true,winId:1,tabId:7,pid:5,memMB:60,lastActive:24,url:'https://doc.invalid/'},
  {hasView:true,winId:1,tabId:8,pid:4,memMB:200,lastActive:10,url:'https://calendar.invalid/'},
  {hasView:true,winId:1,tabId:9,pid:5,memMB:60,lastActive:6,url:'https://doc.invalid/'},
  {hasView:true,winId:1,tabId:10,pid:9,memMB:960,lastActive:6,active:true,url:'https://foreground.invalid/'},
  {hasView:true,winId:2,tabId:11,pid:0,memMB:600,lastActive:6,url:'dexerion://blocked?local=true'},
];
function fake(words,offset=4096) {
  const memory=new WebAssembly.Memory({initial:1});
  for(const [i,v] of words.entries())new DataView(memory.buffer).setUint32(offset+i*4,v,true);
  const f={exports:{memory,dx_abi_version:()=>1,dx_reserve_rows:n=>n===5?48:0,
    dx_run:()=>words.length,dx_result_address:()=>offset}};
  return f;
}
test('encodes an existing protected tab as ineligible, and returns original snapshot identities',()=>{
  const instance=fake([1,0xffffffff,2,0,0xffffffff]);
  const p=makeRustPlanner(instance,MEM);
  const r=p.rank(rows,99_000,30);
  assert.deepEqual(r,[[rows[1]],[rows[2],rows[0]]]);assert.equal(r[0][0],rows[1]);
  assert.deepEqual(p.state,{wasmCalls:1,fallbackCalls:0});
  const expected=new DataView(instance.exports.memory.buffer,48);
  assert.equal(expected.getUint32(3*24+4,true),0);
  assert.equal(expected.getUint32(4*24+4,true),0);
  assert.equal(expected.getFloat64(24+16,true),200);
  assert.equal(expected.getFloat64(24+8,true),10);
});
test('rejects duplicate, protected, out-of-bounds and missing output rows',()=>{
  const exp=MEM.orderedEligibleGroups(rows,99_000,30);
  for(const i of [fake([1,0xffffffff,2,2,0xffffffff]),fake([3,0xffffffff]),
    fake([7,0xffffffff]),fake([1,0xffffffff]),fake([1,0xffffffff],65524)].map((v,i)=>{
      if(i===4)v.exports.dx_result_address=()=>65535;return v;
    })) {
    const p=makeRustPlanner(i,MEM);
    assert.deepEqual(p.rank(rows,99_000,30),exp);
    assert.deepEqual(p.rank(rows,99_000,30),exp);
    assert.deepEqual(p.state,{wasmCalls:0,fallbackCalls:2});
  }
});
test('reference is unchanged for absent modules and weird input outside the ABI domain',()=>{
  const p=makeRustPlanner(null,MEM);
  assert.deepEqual(p.rank(rows,99_000,30),MEM.orderedEligibleGroups(rows,99_000,30));
  const weird=rows.map((x,i)=>i===0?{...x,memMB:Infinity}:x);
  const t=makeRustPlanner(fake([1,0xffffffff,2,0,0xffffffff]),MEM);
  assert.deepEqual(t.rank(weird,99_000,30),MEM.orderedEligibleGroups(weird,99_000,30));
  assert.equal(t.state.wasmCalls,0);
});
