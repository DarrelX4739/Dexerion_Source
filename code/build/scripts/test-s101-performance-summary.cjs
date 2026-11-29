'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {median,compareMetrics,pairedOrder}=require('./s101-native-performance.cjs');
const row=(pid,time,cpu,rss)=>({pid,creationTime:time,cpu:{cumulativeCPUUsage:cpu},memory:{workingSetSize:rss}});

test('median retains literal zero and ignores unobserved data',()=>{
  assert.equal(median([null,0,9,2,8]),5);
  assert.equal(median([null,NaN]),null);
  assert.equal(median([0]),0);
});
test('idle samples report counters and process counts separately',()=>{
  assert.deepEqual(compareMetrics([row(1,1,0,100)],[row(1,1,1,90)],1010),
    {cpuSeconds:1,elapsedMs:1010,stableProcessSet:true,workingSetKiB:90,processCount:1});
});
test('no fabricated CPU total if process membership, counter or PID identity changes',()=>{
  const before=[row(1,1,3,500)];
  for(const after of [[row(1,2,1,400)],[row(1,1,2,400)],[row(1,1,undefined,400)],
    [row(1,1,4,400),row(2,1,1,100)],[row(2,1,1,400)]]){
    const result=compareMetrics(before,after,1010);
    assert.equal(result.cpuSeconds,null);
    assert.equal(result.stableProcessSet,false);
    assert.equal(result.workingSetKiB,after.length===2?500:400);
  }
  assert.equal(compareMetrics([],[],1010).cpuSeconds,null);
});


test('six measured pairs balance run order without warm-up or dropped results',()=>{
  const pairs=pairedOrder(6);
  assert.equal(pairs.length,6);
  assert.equal(pairs.filter(([first,second])=>first==='baseline'&&second==='candidate').length,3);
  assert.equal(pairs.filter(([first,second])=>first==='candidate'&&second==='baseline').length,3);
  for(const n of [0,1,3,2.5,NaN])assert.throws(()=>pairedOrder(n),/even number/);
});
