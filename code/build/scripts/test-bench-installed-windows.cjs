'use strict';
const test=require('node:test'),a=require('node:assert/strict'),http=require('node:http'),vm=require('node:vm');
const {SCENES,TRIALS,PRODUCT,benchmarkSource,fixtureReady,collectAt,order,median,cpuSpan,frontProof,qualifyPair,summarize,serve}=require('./bench-installed-windows.cjs');
test('exact review benchmark never falls through to main, mismatched input revisions or other platforms',()=>{
 const sha='7e0f21aa34500d0e51393788ac860e83c224a9bc';
 const e={GITHUB_ACTIONS:'true',GITHUB_REF:'refs/heads/review/dec07-native-qa',ORBIT_BENCHMARK:'1',GITHUB_SHA:sha};
 a.equal(benchmarkSource('win32',e,'edge',sha,0),sha);
 a.equal(benchmarkSource('win32',e,'chrome',sha,0),sha);
 for(const env of [{GITHUB_REF:'refs/heads/main'},{ORBIT_BENCHMARK:'0'},{GITHUB_ACTIONS:'false'},{GITHUB_SHA:PRODUCT}]){
   a.throws(()=>benchmarkSource('win32',{...e,...env},'edge',sha,0));
 }
 for(const args of [['linux',e,'edge',sha,0],['win32',e,'edge','not-a-sha',0],['win32',e,'edge',sha,1],['win32',e,'firefox',sha,0]])a.throws(()=>benchmarkSource(...args));
 a.equal(benchmarkSource('win32',{...e,GITHUB_REF:'refs/heads/dev-V'},'firefox',PRODUCT,0),PRODUCT);
 a.throws(()=>benchmarkSource('win32',{...e,GITHUB_REF:'refs/heads/dev-V'},'edge',sha,0));
});
test('balanced orders across all four scenarios and three separate same-host comparators',()=>{
 for(const kind of ['chrome','firefox','edge'])for(const scene of Object.keys(SCENES)){
  const orders=Array.from({length:TRIALS},(_,r)=>order(kind,r,scene));a.equal(orders.filter(x=>x[0]===kind).length,2);
  a(orders.every(x=>x.length===2&&x.includes(kind)&&x.includes('dexerion')));
 }
});
function native(t,childCPU=100n,birth=3n,freq=10000000n){
 return {rootBirth:1n,clockFrequency:freq,minProviderQpc:BigInt(t)*freq,
 scopeOfGenerations:new Map([[10,{birth:1n,parent:0,cpu100ns:100n}],[11,{birth,parent:10,cpu100ns:childCPU}]])};
}
test('CPU counts require stable generations and positive observable ticks, one-core units',()=>{
 a.equal(cpuSpan(native(1),native(12,110000100n)).oneCorePercent,100);
 for(const y of [native(12),native(12,99n),native(12,200n,4n),native(100,200n),native(12,200n,3n,30n)])a.equal(cpuSpan(native(1),y).oneCorePercent,null);
});
const proof=t=>({slot:0,now:t,origin:123,visible:true,compiled:true,frameProofMs:20,area:'480x280',width:800,height:600,scale:1,animation:true,draft:true,frames:t*.06});
test('page proof checks actual foreground delivered frames/clock, identical document and fixed visible area',()=>{
 const x=proof(1000),y=proof(14000);a.equal(frontProof(x,y,'one-live-animated',13010).fps,60);
 for(const fix of [{origin:777},{frames:x.frames},{visible:false},{width:300},{scale:2},{draft:false},{frameProofMs:0}])a.throws(()=>frontProof(x,{...y,...fix},'one-live-animated',13000));
 a.throws(()=>frontProof(x,y,'one-live-animated',15000));
});
const ar=(kind,ram=100)=>({kind,valid:true,front:{fps:60,viewport:[800,600,1]},cpu:{oneCorePercent:20},samples:[{relativeMs:28100,privateMiB:ram},{relativeMs:39070,privateMiB:ram}]});
test('median of paired (not pooled) percent; no claim when a pair or CPU is missing',()=>{
 const d=ar('dexerion',75),c=ar('firefox'),got=qualifyPair(d,c,'one-live-animated');a.equal(got.privateRamChangePct,-25);
 a.equal(qualifyPair(d,{...c,cpu:{oneCorePercent:null}},'one-live-animated').cpuChangePct,null);
 for(const bad of [{valid:false},{front:{fps:30,viewport:[800,600,1]}},{front:{fps:60,viewport:[800,600,2]}},{samples:[{relativeMs:32400,privateMiB:100},{relativeMs:39000,privateMiB:100}]}])a.throws(()=>qualifyPair(d,{...c,...bad},'one-live-animated'));
 const rows=[-35,-25,-15,-5].map(n=>({scene:'one-live-animated',pair:{...got,privateRamChangePct:n}}));let s=summarize(rows)['one-live-animated'];a.equal(s.privateRamChangePct.median,-20);
 s=summarize(rows.slice(0,3))['one-live-animated'];a.equal(s.qualified,3);a.equal(s.privateRamChangePct,null);a.equal(median([2,1,8,5]),3.5);
});
function request(u,host){const p=new URL(u);return new Promise((ok,no)=>http.get({hostname:'127.0.0.1',port:+p.port,path:p.pathname,headers:{host:host||p.host}},r=>{
 let s='';r.on('data',d=>s+=d);r.on('end',()=>ok({code:r.statusCode,s}));
}).on('error',no));}
test('loopback fixture entry point: nine separately identified hosts, one paint surface, visible-only animation, no external page I/O',async()=>{
 const f=await serve('nine-live-animated');
 try{a.equal(f.urls.length,9);a.equal(new Set(f.urls.map(s=>new URL(s).host)).size,9);
 for(const [i,url] of f.urls.entries()){
  a.equal((await request(url,'example.invalid')).code,404);const {code,s}=await request(url);a.equal(code,200);
  a.doesNotMatch(s,/https?:\/\/|fetch\(|XMLHttpRequest|setInterval/);
  const handlers=[],ctx={fillRect(){}},canvas={getContext:()=>ctx},input={value:''},document={hidden:false,
    querySelector:s=>s==='canvas'?canvas:s==='#draft'?input:{getBoundingClientRect:()=>({width:480})}};
  const window={};vm.runInNewContext(s.match(/<script>([\s\S]*?)<\/script>/)[1],{document,window,requestAnimationFrame:cb=>handlers.push(cb),performance:{now:()=>10,timeOrigin:2},innerWidth:800,innerHeight:600,devicePixelRatio:1});
  a.equal(window.dxProbe().slot,i);a.equal(window.dxProbe().draft,true);
  if(i===0){handlers.shift()();a.equal(window.dxProbe().frames,1);document.hidden=true;handlers.shift()();a.equal(window.dxProbe().frames,1);}else a.equal(handlers.length,0);
 }
 a(f.loads.every(x=>x===1));
 }finally{await f.close();}
});

test('fixture waits for its script but never accepts a wrong slot or changed draft',async()=>{
 let n=0;
 const proof={slot:3,draft:true,compiled:true};
 const found=await fixtureReady(async expr=>{
  a.match(expr,/typeof window.dxProbe/);
  return ++n===1?null:proof;
 },3,750);
 a.equal(found,proof);a.equal(n,2);
 await a.rejects(fixtureReady(async()=>({...proof,slot:2}),3,750),/unexpected local fixture state/);
 await a.rejects(fixtureReady(async()=>({...proof,draft:false}),3,750),/unexpected local fixture state/);
 await a.rejects(fixtureReady(async()=>null,3,50),/not ready/);
 a.throws(()=>qualifyPair({},undefined,'one-live-idle'),/missing qualifying arms/);
});

test('only matched provider anomalies can retry, inside the original checkpoint',async()=>{
 const rejected=[];
 let n=0;
 const firstFailure=()=>new Error('owned/native/PerfProc counts disagree');
 const target={target:48000,willFit:()=>true,waitBetween:async()=>{},rejected};
 a.equal(await collectAt(()=>{if(++n===1)throw firstFailure();return 71;},target),71);
 a.equal(n,2);a.deepEqual(rejected,[{target:48000,attempt:1,reason:'Error: owned/native/PerfProc counts disagree'}]);
 let repeats=0;
 await a.rejects(collectAt(()=>{repeats++;throw firstFailure();},{...target,willFit:()=>false}),/counts disagree/);
 a.equal(repeats,1);
 await a.rejects(collectAt(()=>{throw Error('disposable root profile or launch command not proved');},target),/profile/);
 a.equal(rejected.length,2);
 await a.rejects(collectAt(()=>{throw firstFailure();},target),/counts disagree/);
 a.equal(rejected.length,5);
});
test('opt-in process role subtotals reconcile and retain unchanged default workloads',()=>{
 const {privateByRole,selectedScenes}=require('./bench-installed-windows.cjs');
 const proof={scopeOfGenerations:new Map([[10,{role:'browser',bytes:40}],[11,{role:'renderer',bytes:91}],[12,{role:'renderer',bytes:65}],[13,{role:'gpu-process',bytes:10}],[14,{role:'other',bytes:11}]]),privateResidentBytes:217};
 const r=privateByRole(proof);
 a.deepEqual(r.browser,{bytes:40,count:1});a.deepEqual(r.renderer,{bytes:156,count:2});
 a.deepEqual(r['gpu-process'],{bytes:10,count:1});a.deepEqual(r.other,{bytes:11,count:1});
 a.throws(()=>privateByRole({...proof,privateResidentBytes:215}),/reconcile/);
 const invalid=new Map(proof.scopeOfGenerations);
 invalid.set(12,{role:'renderer for arbitrary input',bytes:65});a.throws(()=>privateByRole({...proof,scopeOfGenerations:invalid}),/unclassified/);
 a.deepEqual(selectedScenes(true),['one-live-animated','nine-live-animated']);
 a.deepEqual(selectedScenes(false),Object.keys(SCENES));
 a.deepEqual(Object.keys(summarize([],selectedScenes(true))),selectedScenes(true));
});
