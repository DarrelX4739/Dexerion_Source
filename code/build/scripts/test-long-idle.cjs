'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {CHECKPOINTS,readOwnedSnapshot,memoryArm,memoryPair,possibleNativeGeneration,wakeEvidence,wakeComparison,describeParity,waitForQuietCheckpoint,quietTimingEvidence}=require('./read-long-idle.cjs');
const {verify}=require('./owned-working-set-preflight.cjs');
const {quietPairOrder}=require('./measure-long-idle.cjs');

test('balances four independent slots and keeps the historical order by default',()=>{
  const env={GITHUB_ACTIONS:'true',GITHUB_REF:'refs/heads/review/dec07-native-qa',ORBIT_BENCHMARK:'1',ORBIT_QUIET_MIXED:'1'};
  assert.deepEqual(quietPairOrder({}),{trial:null,order:['edge','dexerion']});
  for(const trial of ['1','2','3','4'])assert.deepEqual(quietPairOrder({...env,ORBIT_QUIET_TRIAL:trial}),{
    trial:Number(trial),order:Number(trial)%2 ? ['dexerion','edge'] : ['edge','dexerion'],
  });
  for(const k of Object.keys(env))assert.throws(()=>quietPairOrder({...env,[k]:'unexpected',ORBIT_QUIET_TRIAL:'1'}),/invalid quiet replication/);
  for(const trial of ['', '0','5','01','1 ; echo wrong','1\n'])assert.throws(()=>quietPairOrder({...env,ORBIT_QUIET_TRIAL:trial}),/invalid quiet replication/);
});
const base=Date.parse('2026-11-28T15:00:00Z');
const profile='C:\\temp\\dex-long-idle-stock';
const birth=i=>new Date(base+i).toISOString();
function makeArm(name,privateWsBytes=300000000) {
  const root={pid:101,ppid:1,name,privateWsBytes,startedUtc:birth(17),cmdline:name+' --user-data-dir='+profile};
  const child={pid:102,ppid:101,name,privateWsBytes:100000000,startedUtc:birth(21),
    cmdline:name+' --type=renderer --no-sandbox'};
  return [root,child];
}
function read(rows,aim,delay=400){
  return readOwnedSnapshot({capturedAt:birth(aim+delay),count:rows.length,processes:rows},
    101,rows[0].name,profile,base+aim,base+aim+5000);
}
const rootBirth='134100000000000000';
function qualified(aim,total=400000000,root=rootBirth){
  const request=base+aim,lo=(aim+10000)*10000+1471933;
  const raw={acquisition:{beforeInventoryUtcMs:request+4,beforeUtcMs:request+20,
    afterUtcMs:request+120,afterInventoryUtcMs:request+128,
    lowQpc:String(lo),highQpc:String(lo+1000000),qpcFreq:'10000000'},
    rows:[{pid:101,ppid:20,birth:root,privateWorkingSetBytes:total-50000000,
      providerQpc:String(lo+700000),providerFreq:'10000000'},
    {pid:102,ppid:101,birth:'134100000000000099',privateWorkingSetBytes:50000000,
      providerQpc:String(lo+700000),providerFreq:'10000000'}]};
  return {...verify(raw,101,request,request+180),requestedAt:request,receivedAt:request+180};
}
const warm=qualified(-500);
const normal=(total=400000000)=>CHECKPOINTS.map(a=>qualified(a,total));
test('uses the qualified real provider intervals and preserves both elapsed checkpoints',()=>{
  const edge=memoryArm(normal(),base,warm);
  const dex=memoryArm(normal(350000000),base,warm);
  const results=memoryPair(edge,dex);
  assert.deepEqual(results[1],{plannedElapsedMs:286000,edgePrivateResidentBytes:400000000,
    dexerionPrivateResidentBytes:350000000,edgeProviderWindowElapsedMs:[286088,286092],
    dexerionProviderWindowElapsedMs:[286088,286092],dexerionMinusEdgeBytes:-50000000});
  assert(!JSON.stringify(results).includes('cpu'));
  assert(!JSON.stringify(results).includes(profile));
});
test('cleanup inspection preserves prior exact native ancestry and PID/creation matches',()=>{
  const rows=makeArm('msedge.exe');
  assert.throws(()=>read([...rows,rows[1]],CHECKPOINTS[0]),/duplicate/);
  assert.throws(()=>read([rows[0],{...rows[1],startedUtc:birth(10)}],CHECKPOINTS[0]),/ancestry/);
  assert.throws(()=>read([rows[0],{...rows[1],startedUtc:null}],CHECKPOINTS[0]),/ancestry/);
  assert.throws(()=>read([{...rows[0],cmdline:rows[0].cmdline+' --no-sandbox'},rows[1]],CHECKPOINTS[0]),/Verified browser launch/);
  assert.throws(()=>read([rows[0],{...rows[1],cmdline:rows[1].cmdline+' --disable-web-security'}],CHECKPOINTS[0]),/unexpected policy/);
  const id=101,known=new Map([[id,[BigInt(base+21)*10000n+116444736000000000n]]]);
  assert(possibleNativeGeneration({pid:id,startedUtc:birth(22)},known));
  assert(possibleNativeGeneration({pid:id,startedUtc:null},known));
  assert(!possibleNativeGeneration({pid:id,startedUtc:birth(24)},known));
  assert(!possibleNativeGeneration({pid:102,startedUtc:birth(21)},known));
});
test('requires a completed prewarm before t0, fresh matching QPC, sound phases and exact generations',()=>{
  assert.throws(()=>memoryArm(normal(),base,null),/warmup/);
  assert.throws(()=>memoryArm(normal(),base,{...warm,providerMaxUtcMs:base+1}),/warmup/);
  assert.throws(()=>memoryArm([qualified(CHECKPOINTS[0]),qualified(CHECKPOINTS[1],400000000,'134100000000000001')],base,warm),/generation changed/);
  assert.throws(()=>memoryArm([qualified(CHECKPOINTS[0]),{...qualified(CHECKPOINTS[1]),clockFrequency:999n}],base,warm),/clock mismatch/);
  assert.throws(()=>memoryArm([qualified(CHECKPOINTS[0]),{...qualified(CHECKPOINTS[1]),minProviderQpc:warm.minProviderQpc}],base,warm),/stale provider tick/);
  const reused=qualified(CHECKPOINTS[0]);reused.scopeOfGenerations.get(102).birth+=1n;
  assert.throws(()=>memoryArm([reused,qualified(CHECKPOINTS[1])],base,warm),/PID reused/);
});
test('missing counters, matched wall-clock but poor provider time, and extra timing slack do not become evidence',()=>{
  const good=memoryArm(normal(),base,warm);
  assert.throws(()=>memoryArm([{...normal()[0],privateResidentBytes:null},normal()[1]],base,warm),/invalid measured/);
  const partial=[{...good[0],privateResidentBytes:null},good[1]];
  assert.equal(memoryPair(good,partial)[0].dexerionMinusEdgeBytes,null);
  assert.equal(memoryPair(good,partial)[1].dexerionMinusEdgeBytes,0);
  assert.throws(()=>memoryPair(good.slice(0,1),partial),/no silent dropping/);
  assert.throws(()=>memoryPair(good,[{...good[0],providerWindowElapsedMs:undefined},good[1]]),/provider windows/);
  assert.throws(()=>memoryPair(good,[{...good[0],providerWindowElapsedMs:[274088,274092]},good[1]]),/provider windows/);
  assert.throws(()=>memoryArm([qualified(CHECKPOINTS[0]-1),normal()[1]],base,warm),/request_before_target/);
  assert.throws(()=>memoryArm([qualified(CHECKPOINTS[0]+2500),normal()[1]],base,warm),/provider_after_target_bound/);
  assert.throws(()=>memoryArm([normal()[0],{...normal()[1],receivedAt:base+300001}],base,warm),/reply_over_budget/);
});
test('rechecks after a real timer wake one millisecond before planned provider scheduling',async()=>{
  const anchor={wall:base,mono:100.25};
  const delay=CHECKPOINTS[0];
  let wall=anchor.wall,mono=anchor.mono;
  const calls=[];
  const fake={wall:()=>wall,mono:()=>mono,wait:async d=>{
    calls.push(d);
    // First wake (the exact old one-shot failure) passes the 60ms drift
    // guard but is still early in wall and monotonic time.
    const actual=calls.length===1?d-1:d;
    wall+=actual;mono+=actual;
  }};
  const ready=await waitForQuietCheckpoint(anchor,delay,fake);
  assert.deepEqual(calls,[delay,1]);
  assert.equal(ready.wallAt,base+delay);
  assert.equal(ready.monotonicElapsedMs,delay);
  assert.equal(ready.timerWaits,2);
});
test('either early clock causes a recheck; a drifting or stuck clock refuses the checkpoint',async()=>{
  const anchor={wall:base,mono:55.125}, aim=CHECKPOINTS[0];
  let wall=base+aim,mono=anchor.mono+aim-.25,waits=[];
  const fake={wall:()=>wall,mono:()=>mono,wait:async ms=>{waits.push(ms);mono+=ms;wall+=ms;}};
  assert.equal((await waitForQuietCheckpoint(anchor,aim,fake)).timerWaits,1);
  assert.deepEqual(waits,[1]);
  assert((await waitForQuietCheckpoint(anchor,aim,fake)).monotonicElapsedMs>=aim);
  await assert.rejects(waitForQuietCheckpoint(anchor,aim,{...fake,wall:()=>base+aim+61,mono:()=>anchor.mono+aim}),/stepped/);
  let n=0;
  await assert.rejects(waitForQuietCheckpoint(anchor,aim,{...fake,wall:()=>base,mono:()=>anchor.mono,
    wait:async()=>{n++;}}),/bounded rechecks/);
  assert.equal(n,16);
});
test('bounded diagnostics identify an early request versus a late provider without leaking actual acquired bytes or identities',()=>{
  const aim=base+CHECKPOINTS[0];
  const early=quietTimingEvidence({requestedAt:aim-1,receivedAt:aim+88,
    providerMinUtcMs:aim+60,providerMaxUtcMs:aim+70,privateResidentBytes:987654321,rootBirth:1323070020n},aim,null);
  assert.deepEqual(early,{requestOffsetMs:-1,replyOffsetMs:88,providerOffsetMs:[60,70],
    collectorRoundTripMs:89,issues:['request_before_target']});
  const late=quietTimingEvidence({requestedAt:aim+5,receivedAt:aim+2550,providerMinUtcMs:aim+2501,
    providerMaxUtcMs:aim+2520},aim,null);
  assert.deepEqual(late.issues,['provider_after_target_bound']);
  const corrupt=quietTimingEvidence({requestedAt:aim+60001,receivedAt:Infinity,providerMaxUtcMs:NaN},
    aim,null);
  assert.deepEqual(corrupt,{requestOffsetMs:null,replyOffsetMs:null,providerOffsetMs:[null,null],
    collectorRoundTripMs:null,issues:['invalid_clock_field','request_after_bound','reply_over_budget']});
});
test('reports live document, actual reload, and persistent/unsaved state separately',()=>{
  const original={token:'first-token',origin:base+120},again={token:'second-token',origin:base+385000};
  const visible={visible:true,storage:'marker',textValue:'marker'};
  const keep=wakeEvidence(original,{...original,...visible},[original],'marker',true);
  const reload=wakeEvidence(original,{...again,...visible,textValue:''},[original,again],'marker',true);
  assert.deepEqual(keep,{document:'same live document',navigationRequests:0,persistentCookie:true,
    persistentLocalStorage:true,unsavedFixtureText:true,confirmedVisible:true});
  assert.deepEqual(reload,{document:'reloaded replacement document',navigationRequests:1,persistentCookie:true,
    persistentLocalStorage:true,unsavedFixtureText:false,confirmedVisible:true});
  assert.match(describeParity(keep,reload),/do not represent equivalent behavior/);
  assert.match(describeParity(keep,keep),/no general/);
  assert.match(describeParity(keep,null),/not determined/);
  assert.equal(wakeComparison(keep,keep).classification,'same-live-fixture-contract');
  assert.equal(wakeComparison(reload,reload).classification,'same-limited-fixture-outcome');
  assert.deepEqual(wakeComparison(keep,reload).differences,['document','navigationRequests','unsavedFixtureText']);
  assert.equal(wakeComparison(keep,{...keep,confirmedVisible:false}).classification,'unresolved');
  assert.throws(()=>wakeEvidence(original,{...again,...visible},[original],'marker',true),/bona fide/);
  assert.throws(()=>wakeEvidence(original,{...original,...visible,visible:false},[original],'marker',true),/visibility/);
  assert.throws(()=>wakeEvidence(original,{...again,...visible},[original,again,again],'marker',true),/one bona fide/);
  const negative=wakeEvidence(original,{...again,...visible,textValue:'',storage:null},[original,again],'marker',false);
  assert.equal(negative.persistentLocalStorage,false);
  assert.equal(negative.persistentCookie,false);
});

const http=require('node:http');
const {BrowserCdp,listenFixture}=require('./measure-long-idle.cjs');
class FakeBrowserSocket extends EventTarget {
  constructor(){super();this.readyState=1;this.messages=[];}
  send(raw) {
    const value=JSON.parse(raw);this.messages.push(value);
    const result=value.method==='Target.attachToTarget'?{sessionId:'temp-id'}:
      value.method==='Runtime.evaluate'?{result:{value:true}}:{};
    queueMicrotask(()=>this.dispatchEvent(new MessageEvent('message',{data:JSON.stringify({id:value.id,result})})));
  }
  close(){queueMicrotask(()=>{this.readyState=3;this.dispatchEvent(new Event('close'));});}
}
test('browser CDP attaches only on demand, detaches the explicit session, and closes entirely before measurements',async()=>{
  const fake=new FakeBrowserSocket(),client=new BrowserCdp(fake);
  const proof=await client.eval('active-fixture','true');
  assert.equal(proof,true);
  assert.deepEqual(fake.messages.map(m=>[m.method,m.sessionId??null]),[
    ['Target.attachToTarget',null],['Runtime.evaluate','temp-id'],['Target.detachFromTarget',null],
  ]);
  assert.equal(fake.messages[2].params.sessionId,'temp-id');
  await client.close();
  assert.equal(fake.readyState,3);
  assert.throws(()=>client.send('Browser.getVersion'),/not open/);
});
test('the real loopback fixture isolates both serial arms and observes document/cookie events without browser CDP',async()=>{
  const f=await listenFixture();
  const u=new URL(f.urls[4]);
  const request=(method,pathname,headers={},body='')=>new Promise((resolve,reject)=>{
    const req=http.request({hostname:'127.0.0.1',port:u.port,path:pathname,method,
      headers:{Host:u.host,...headers}},res=>{
      const chunks=[];res.on('data',x=>chunks.push(x));res.on('end',()=>resolve({
        status:res.statusCode,cookie:res.headers['set-cookie']?.[0],body:Buffer.concat(chunks).toString('utf8'),
      }));
    });
    req.on('error',reject);req.end(body);
  });
  try{
    const edge=f.reset();
    const doc=await request('GET','/tab/4');
    assert.equal(doc.status,200);
    assert.match(doc.cookie,/dexlong4=stock-fixture; .*HttpOnly/);
    const token=edge.loads[4][0].token;
    assert(doc.body.includes(token));
    assert.equal((await request('POST','/ready/4',{},JSON.stringify({slot:4,token:'unowned',origin:100,visible:'hidden',text:'',storage:null}))).status,422);
    const proof={slot:4,token,origin:100,visible:'hidden',text:'SYNTHETIC_UNSAVED_4',storage:'SYNTHETIC_UNSAVED_4'};
    assert.equal((await request('POST','/ready/4',{},JSON.stringify(proof))).status,204);
    assert.deepEqual(edge.loads[4][0].document,proof);
    assert.equal((await request('POST','/ready/4',{},JSON.stringify(proof))).status,422);
    assert.equal((await request('GET','/cookie/4',{Cookie:'dexlong4=stock-fixture'})).body,'true');
    const replaced=await request('GET','/tab/4',{Cookie:'dexlong4=stock-fixture'});
    assert.equal(replaced.cookie,undefined);
    assert.notEqual(edge.loads[4][1].token,token);
    const dex=f.reset();
    assert.equal(dex.loads[4].length,0);
    assert.equal((await request('GET','/tab/4',{Host:'wrong.localhost:'+u.port})).status,404);
    assert.equal((await request('GET','/tab/4')).status,200);
    assert.equal(dex.loads[4].length,1);
    assert.equal(edge.loads[4].length,2);
  }finally{f.server.closeAllConnections();await new Promise(r=>f.server.close(r));}
});
test('quiet mixed fixture protects exactly one draft and leaves other tabs eligible',()=>{
  const {shouldSeedDraft}=require('./measure-long-idle.cjs');
  const slots=Array.from({length:9},(_,i)=>i);
  assert.deepEqual(slots.filter(i=>shouldSeedDraft('mixed',i)),[4]);
  assert.equal(slots.filter(i=>shouldSeedDraft('protected',i)).length,9);
  assert.throws(()=>shouldSeedDraft('force-sleep',4),/unsupported fixture mode/);
});
test('untimed sampler warmup permits one transient provider issue but never hides an identity failure',async()=>{
  const {prewarmSampler}=require('./measure-long-idle.cjs');
  const samples=[new Error('working-set provider duration or wall/QPC alignment failed budget'),{qualification:'valid'}];
  const pauses=[];
  const get=async()=>{const r=samples.shift();if(r instanceof Error)throw r;return r;};
  const r=await prewarmSampler(get,async v=>{pauses.push(v);});
  assert.equal(r.measurement.qualification,'valid');
  assert.equal(r.rejected.length,1);
  assert.deepEqual(pauses,[250]);
  await assert.rejects(prewarmSampler(async()=>{throw Error('disposable root profile or launch command not proved');},
    async()=>{throw Error('unexpected retry');}),/profile or launch/);
  let attempts=0;
  await assert.rejects(prewarmSampler(async()=>{attempts++;throw Error('owned/native/PerfProc counts disagree');},async()=>{}),/counts disagree/);
  assert.equal(attempts,3);
});
