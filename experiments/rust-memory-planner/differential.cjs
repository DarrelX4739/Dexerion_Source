'use strict';
const assert=require('node:assert/strict');
const os=require('node:os');
const path=require('node:path');
const fs=require('node:fs');
const {spawnSync}=require('node:child_process');
const {performance}=require('node:perf_hooks');
const SOURCE=path.resolve(__dirname,'../../code/code/src/main/memsaver.js');
const NOW=1_790_123_456_789;
const FLOOR=60_000;
const request=resolve=>require(resolve||SOURCE);
function protocol(ref,fixture,now=NOW,floor=FLOOR) {
  const ids=new Map();
  const records=fixture.map(s=>{
    const key=s.pid||('t:'+s.winId+':'+s.tabId);
    if(!ids.has(key))ids.set(key,ids.size);
    const ts=s.lastActive||0,mem=Number(s.memMB)||0;
    if(!Number.isSafeInteger(ts)||!Number.isFinite(mem)||mem<0)return null;
    return [ids.get(key),ts,mem,ref.isEligible(s,now,floor)?1:0].join(' ');
  });
  return records.includes(null)?null:fixture.length+'\n'+(records.length?records.join('\n')+'\n':'');
}
function expected(ref,fixture) {
  const idx=new Map(fixture.map((v,i)=>[v,i]));
  return ref.orderedEligibleGroups(fixture,NOW,FLOOR).map(g=>g.map(x=>idx.get(x)));
}
function synthetic() {
  let b=0x7504abcd;
  const rand=n=>{b^=b<<13;b^=b>>>17;b^=b<<5;return (b>>>0)%n;};
  const rows=[
    [],
    [{hasView:true,winId:0,tabId:0,pid:1,lastActive:NOW-FLOOR}],
    [{hasView:true,winId:0,tabId:0,pid:1,lastActive:NOW-FLOOR+1}],
    [{hasView:true,winId:0,tabId:0,pid:1,memMB:-0},{hasView:true,winId:0,tabId:1,pid:2,memMB:0}],
  ];
  for(let k=0;k<640;k++){
    const size=[1,9,20,40,80,160,360,1024][k%8];
    rows.push(Array.from({length:size},(_,i)=>{
      const o={
        winId:i%3,tabId:i,hasView:rand(9)!==0,active:rand(13)===0,
        audio:rand(8)===0,audible:rand(8)===0,loading:rand(7)===0,
        lazy:rand(10)===0,sleeping:rand(9)===0,lastActive:NOW-([FLOOR-1,FLOOR,FLOOR+1,1,88_000,90_000,90_000,190_000][rand(8)]),
        url:rand(7)===0?'dexerion://blocked':'https://privacy-fixture.invalid/',
      };
      if(rand(6)>0)o.pid=[0,1,2,5,23,45,600,1000,2200][rand(9)];
      if(rand(6)>0)o.memMB=[0,16,16,32.5,32.5,70.28125,140][rand(7)];
      return o;
    }));
  }
  return rows;
}
function main() {
  const [tool,report,source,...extra]=process.argv.slice(2);
  assert(tool&&report&&!extra.length);
  const executable=path.resolve(tool),out=path.resolve(report);
  const ref=request(source);
  const cases=synthetic();
  const input=cases.map(v=>{const block=protocol(ref,v);assert.notEqual(block,null);return block;}).join('');
  // Refuse dynamic inputs not covered by the Rust contract; neither the app
  // nor its eligibility decisions are changed. This CLI has no production IPC.
  for(const invalid of [{memMB:Infinity},{memMB:-1},{lastActive:NOW+0.1}])
    assert.equal(protocol(ref,[{hasView:true,...invalid}]),null);
  const before=performance.now();
  const proc=spawnSync(executable,{input,encoding:'utf8',timeout:45000,maxBuffer:8*1024*1024,windowsHide:true});
  const processWall=performance.now()-before;
  assert(!proc.error,proc.error?.message);
  assert.equal(proc.status,0,proc.stderr);
  const results=proc.stdout.trimEnd().split(/\r?\n/).map(line=>{
    const [ns,...groups]=line.split('|');
    const n=Number(ns);
    assert(Number.isSafeInteger(n)&&n>=0);
    return {ns:n,groups:groups.map(g=>g.split(',').map(Number))};
  });
  assert.equal(results.length,cases.length);
  for(const [i,c] of cases.entries())assert.deepEqual(results[i].groups,expected(ref,c),`exact JS parity fixture ${i}`);
  const bad=spawnSync(executable,{input:'2\n0 10 2 1\n',encoding:'utf8',timeout:2000,windowsHide:true});
  assert.equal(bad.status,1);
  const edge=spawnSync(executable,{input:'1\n0 10 NaN 1\n',encoding:'utf8',timeout:2000,windowsHide:true});
  assert.equal(edge.status,1);
  fs.writeFileSync(out,JSON.stringify({schema:1,sourceSha:process.env.GITHUB_SHA??null,platform:process.platform,
    node:process.version,host:os.release(),cases:cases.length,tabs:cases.reduce((n,a)=>n+a.length,0),invalidControls:5,
    mismatch:0,processWallMs:processWall,nativeBodyMs:results.reduce((n,v)=>n+v.ns,0)/1e6,
    scope:'Logic-parity shadow. Absolute timings include different boundaries; not an A/B or packaged browser result. No IPC, profiles, or tabs changed.'},null,2)+'\n');
  console.log(`Exact parity in ${cases.length} deterministic cases plus five invalid-input controls.`);
}
if(require.main===module)main();
module.exports={protocol,expected,synthetic};
