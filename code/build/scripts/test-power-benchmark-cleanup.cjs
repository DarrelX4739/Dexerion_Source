'use strict';
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
// The CLI is evaluated only behind inert process, browser, file, and HTTP mocks.

function replay(source, fault = {}) {
  const trace = [], out = [], errors = [], fixtures = {edge:{},dexerion:{}};
  const path = require('node:path').posix;
  const made = new Set(), state = {};
  const take = kind => {
    if (!made.has(kind)) throw Error('not an owned profile');
    return kind;
  };
  const hits=(key,name)=>fault[key]===name&&(!fault.onlyScenario||fault.onlyScenario===state.scenario);
  const launch = name => {
    trace.push(['launch', name]);state.arm = name;
    if (hits('setup',name)) throw Error('inert setup refusal');
  };
  const close = name => async () => {
    trace.push(['close', name]);
    if (hits('close',name)) throw Error('fixture close refused');
  };
  const stubProc={env:{POWER_BENCH_OUT:'/fixture/evidence.json',POWER_SCENARIOS:fault.scenarios||'idle,browsing'},pid:1,exitCode:0};
  const fakeFs = {
    mkdirSync(p) { if(p!=='/fixture')throw Error('unexpected mkdir'); },
    mkdtempSync(prefix) {
      if(!prefix.startsWith('/fixture/')) throw Error('unexpected profile allocation');
      const owned=prefix+'owned-'+made.size;made.add(owned);return owned;
    },
    rmSync(p) {
      take(p); trace.push(['remove',state.arm]);
      if (hits('remove',state.arm)) throw Error('inert filesystem removal refused');
      made.delete(p);
    },
    readFileSync() { throw Error('use the simulated stdout'); },
    writeFileSync(p, data) { if(p!=='/fixture/evidence.json')throw Error('unexpected result path');out.push(JSON.parse(data)); },
  };
  const server={listen(port,ip,ready){if(port!==0||ip!=='127.0.0.1')throw Error('unexpected listener');ready();},address:()=>({port:123}),close(){trace.push(['server-close']);}};
  function edgePage(arm) {
    const page = {id:'edge-'+arm.tabs.length};
    arm.tabs.push(page);
    arm.active = page.id;
    return {
      async goto(url, opts) {
        assert.equal(opts.waitUntil,'domcontentloaded');
        if(hits('workload','edge'))throw Error('inert workload failure');
        page.url=url;
      },
      async bringToFront() { arm.active=page.id; },
    };
  }
  const sdk={
    'node:fs':fakeFs,'node:http':{createServer(){return server;}},'node:os':{tmpdir:()=>'/fixture'},'node:path':path,
    'node:child_process':{execFileSync(_file,args){
      const dest=args.at(-1);
      const label=/dex-power-1-(.*)\.json$/.exec(dest)?.[1];
      if(!label) throw Error('unexpected sample label');
      trace.push(['sample',label]);
      if(label.endsWith('-floor'))state.scenario=label.slice(label.indexOf('-')+1,-6);
      const floor=label.endsWith('-floor'), watts=floor?100:label.startsWith('edge')?320:210;
      return JSON.stringify({samplesMW:[watts,watts,watts],meanMW:watts,medianMW:watts,p10MW:watts-5,p90MW:watts+5,sampleCount:3});
    }},
    '@playwright/test':{chromium:{async launchPersistentContext(profile){
      take(profile);launch('edge');
      const arm = fixtures.edge[state.scenario] = {tabs:[]};
      const first = edgePage(arm);
      return {pages:()=>[first],newPage:async()=>edgePage(arm),close:close('edge')};
    }}},
    '../e2e/app':{async launchDexerion(opts){
      if(opts.profile)take(opts.profile);
      trace.push(['dex-options', opts.attempts, Boolean(opts.profile)]);
      launch('dexerion');
      const arm = fixtures.dexerion[state.scenario] = {tabs:[],reads:0,waits:[]};
      return {app:{close:close('dexerion')},win:{
        async evaluate(_fn,args) {
          const applies = !fault.onlyScenario || fault.onlyScenario === state.scenario;
          if(args){
            const id='dex-'+arm.tabs.length;
            arm.tabs.push({id,url:args.u,background:args.b});
            if(!args.b)arm.active=id;
            if(applies&&fault.badId==='missing')return null;
            if(applies&&fault.badId==='duplicate')return 'dex-0';
            return id;
          }
          arm.reads++;
          trace.push(['ready-read',state.scenario,arm.reads]);
          const startup = {id:'startup',url:'dexerion://newtab',loading:Boolean(fault.incidentalLoading)};
          const tabs = [startup,...arm.tabs.map((tab,i)=>({
            ...tab,loading:applies && i===0 && arm.reads<(fault.readyAt ?? 1),sleeping:false,
          }))];
          let active=arm.active, tabFailure=null;
          if(applies){
            if(fault.invalidState==='wrong route')tabs[1].url='http://127.0.0.1:123/wrong';
            if(fault.invalidState==='wrong active')active='startup';
            if(fault.invalidState==='missing tab')tabs[1].id='not-the-fixture-id';
            if(fault.invalidState==='duplicate tab')tabs.push({...tabs[1]});
            if(fault.invalidState==='unknown loading')tabs[1].loading=null;
            if(fault.invalidState==='failed active tab')tabFailure={kind:'navigation'};
            if(fault.invalidState==='sleeping background')tabs[2].sleeping=true;
          }
          return {tabs,active,tabFailure};
        },
        async waitForTimeout(ms) { arm.waits.push(ms); },
      }};
    }},
  };
  const requireMock=n=>{
    if(!Object.hasOwn(sdk,n))throw Error('unexpected boundary: '+n);
    return sdk[n];
  };
  const mark='\n(async () => {';
  if(source.split(mark).length!==2)throw Error('missing stock CLI entry');
  const done=new Function('require','process','__dirname','setTimeout','console',source.replace(mark,'\nreturn (async () => {'))(
    requireMock,stubProc,'/fixture',fn=>fn(),{log:(...a)=>{},error:(...a)=>errors.push(a.join(' '))});
  return done.then(()=>({trace,out,errors,fixtures,exitCode:stubProc.exitCode}));
}

const source = readFileSync(path.join(__dirname, 'power-benchmark.js'), 'utf8');
const index = (r, type, value) => r.trace.findIndex(row => row[0] === type && row[1] === value);
const seen = (r,type,value) => index(r,type,value) !== -1;
const report = r => {
  assert.equal(r.out.length,1);
  assert.deepEqual(r.trace.at(-1),['server-close']);
  return r.out[0];
};

test('two acknowledged arms keep paired math after cleaning owned profiles',async()=>{
  const r=await replay(source,{scenarios:'idle'});
  const x=report(r);
  assert.equal(r.exitCode,0);
  assert.deepEqual(x.errors,[]);
  assert.equal(x.meanReductionVsEdgePct,50);
  assert.equal(x.scenarios.idle.reductionVsEdgePct,50);
  assert.equal(x.scenarios.idle.edge.attributableMW,220);
  assert.equal(x.scenarios.idle.dexerion.attributableMW,110);
  assert(index(r,'close','edge')<index(r,'remove','edge'));
  assert(index(r,'remove','edge')<index(r,'sample','dexerion-idle-floor'));
  assert(seen(r,'remove','dexerion'));
  assert.deepEqual(r.trace.find(row=>row[0]==='dex-options'),['dex-options',1,true]);
});

for(const browser of ['edge','dexerion']) for(const failure of ['close','remove']){
  test(browser+' '+failure+' failure refuses the arm and prevents all later floors',async()=>{
    const r=await replay(source,{[failure]:browser});
    const x=report(r);
    const prefix=browser+'/idle cleanup: ';
    assert.equal(r.exitCode,1);
    assert.equal(x.meanReductionVsEdgePct,null);
    assert.equal(x.scenarios.idle.reductionVsEdgePct,undefined);
    assert.equal(x.scenarios.idle[browser],undefined);
    assert.equal(x.scenarios.browsing,undefined);
    assert.equal(seen(r,'sample',browser==='edge'?'dexerion-idle-floor':'edge-browsing-floor'),false);
    assert(seen(r,'sample',browser+'-idle'),'the collected sample was not admitted');
    assert.equal(x.errors.length,1);
    assert(x.errors[0].startsWith(prefix));
    assert.match(x.errors[0],failure==='close'?/close was not acknowledged/:/could not remove the throwaway profile/);
    assert.equal(seen(r,'remove',browser),failure==='remove','never remove a profile after its close failed');
    if(browser==='dexerion')assert.equal(x.scenarios.idle.edge.attributableMW,220);
  });
}

test('a launch refusal with no owned close handle stops rather than assuming the next floor is clean',async()=>{
  const r=await replay(source,{setup:'edge'});
  const x=report(r);
  assert.equal(r.exitCode,1);
  assert.deepEqual(x.scenarios,{idle:{}});
  assert.match(x.errors.at(-1),/cleanup is unverified/);
  assert.equal(seen(r,'remove','edge'),false);
  assert.equal(seen(r,'sample','dexerion-idle-floor'),false);
});

test('preparation failure after an owned handle is known closes that arm before continuing',async()=>{
  const r=await replay(source,{workload:'edge',scenarios:'idle'});
  const x=report(r);
  assert.equal(r.exitCode,0);
  assert.equal(x.scenarios.idle.edge,undefined);
  assert.equal(x.scenarios.idle.reductionVsEdgePct,undefined);
  assert(index(r,'close','edge')<index(r,'remove','edge'));
  assert(index(r,'remove','edge')<index(r,'sample','dexerion-idle-floor'));
  assert(x.errors[0].includes('inert workload failure'));
});

test('later cleanup refusal never turns earlier completed pairs into a successful overall result',async()=>{
  const r=await replay(source,{close:'edge',onlyScenario:'browsing',scenarios:'idle,browsing,video'});
  const x=report(r);
  assert.equal(r.exitCode,1);
  assert.equal(x.scenarios.idle.reductionVsEdgePct,50);
  assert.deepEqual(x.scenarios.browsing,{});
  assert.equal(x.scenarios.video,undefined);
  assert.equal(x.meanReductionVsEdgePct,null);
  assert.equal(seen(r,'sample','dexerion-browsing-floor'),false);
  assert.equal(seen(r,'sample','edge-video-floor'),false);
});

test('each named workload gives both browsers the same fixture routes, roles and active first page',async()=>{
  const scenarios=['idle','browsing','video','background','multitasking'];
  const r=await replay(source,{scenarios:scenarios.join(',')});
  const x=report(r);
  assert.equal(r.exitCode,0);assert.deepEqual(x.errors,[]);
  for(const scenario of scenarios){
    const first=scenario==='idle'||scenario==='background'?'/static':'/animated';
    const extras=scenario==='background'||scenario==='multitasking'?Array(8).fill('/animated'):[];
    for(const browser of ['edge','dexerion']){
      const arm=r.fixtures[browser][scenario];
      assert.deepEqual(arm.tabs.map(t=>new URL(t.url).pathname),[first,...extras],browser+'/'+scenario);
      assert.equal(arm.active,arm.tabs[0].id,browser+'/'+scenario+' foreground');
      assert(seen(r,'sample',browser+'-'+scenario));
      assert(x.scenarios[scenario][browser]);
    }
    const arm=r.fixtures.dexerion[scenario];
    assert.deepEqual(arm.tabs.map(t=>t.background),[false,...extras.map(()=>true)]);
  }
});

test('the final readiness poll can qualify the exact fixture without an unrelated startup tab blocking it',async()=>{
  const r=await replay(source,{scenarios:'background',readyAt:40,incidentalLoading:true});
  const x=report(r), arm=r.fixtures.dexerion.background;
  assert.equal(arm.reads,40);
  assert.deepEqual(arm.waits,Array(39).fill(150));
  const lastRead=r.trace.findIndex(row=>row[0]==='ready-read'&&row[1]==='background'&&row[2]===40);
  const sample=index(r,'sample','dexerion-background');
  assert(lastRead>=0&&lastRead<sample);
  assert.deepEqual(x.errors,[]);
  assert(x.scenarios.background.dexerion);
});

test('the 41st prospective readiness response is not read; an exhausted arm closes without sampling or pairing',async()=>{
  const r=await replay(source,{scenarios:'background',readyAt:41});
  const x=report(r), arm=r.fixtures.dexerion.background;
  assert.equal(arm.reads,40);
  assert.deepEqual(arm.waits,Array(39).fill(150));
  assert.equal(seen(r,'sample','dexerion-background'),false);
  assert.equal(x.scenarios.background.dexerion,undefined);
  assert.equal(x.scenarios.background.reductionVsEdgePct,undefined);
  assert.equal(x.meanReductionVsEdgePct,null);
  assert.match(x.errors[0],/workload did not become ready/);
  const close=index(r,'close','dexerion'), removed=index(r,'remove','dexerion');
  assert(close>=0&&close<removed);
});

test('wrong route, active tab, missing or duplicate ID, unknown loading and active failure do not qualify a workload',async()=>{
  for(const invalidState of ['wrong route','wrong active','missing tab','duplicate tab','unknown loading','failed active tab']){
    const r=await replay(source,{scenarios:'background,idle',invalidState,onlyScenario:'background'});
    const x=report(r);
    assert.equal(r.fixtures.dexerion.background.reads,40,invalidState);
    assert.equal(seen(r,'sample','dexerion-background'),false,invalidState);
    assert.equal(x.scenarios.background.reductionVsEdgePct,undefined,invalidState);
    assert.match(x.errors[0],/workload did not become ready/,invalidState);
    const removed=index(r,'remove','dexerion'), next=index(r,'sample','edge-idle-floor');
    assert(removed>=0&&removed<next,invalidState);
    assert(x.scenarios.idle.dexerion,'ordinary next scene can proceed after acknowledged cleanup');
  }
});

test('refused or duplicate Dexerion creation receipts cannot be replaced with an incidental idle tab',async()=>{
  for(const badId of ['missing','duplicate']){
    const r=await replay(source,{scenarios:'background',badId});
    const x=report(r);
    assert.equal(r.fixtures.dexerion.background.reads,0,badId);
    assert.equal(seen(r,'sample','dexerion-background'),false,badId);
    assert.equal(x.scenarios.background.reductionVsEdgePct,undefined,badId);
    assert.match(x.errors[0],/did not open each workload tab/,badId);
    const close=index(r,'close','dexerion'), removed=index(r,'remove','dexerion');
    assert(close>=0&&close<removed,badId);
  }
});

test('a retained background fixture tab that has gone to sleep cannot qualify the workload',async()=>{
  const r=await replay(source,{scenarios:'background',invalidState:'sleeping background'});
  const x=report(r);
  assert.equal(seen(r,'sample','dexerion-background'),false,'sleeping retained background row must never allow a sample');
  assert.equal(x.scenarios.background.dexerion,undefined);
  assert.equal(x.scenarios.background.reductionVsEdgePct,undefined);
  assert.equal(x.meanReductionVsEdgePct,null);
  assert.equal(r.fixtures.dexerion.background.reads,40);
  assert.match(x.errors[0],/workload did not become ready/);
  const close=index(r,'close','dexerion'), removed=index(r,'remove','dexerion');
  assert(close>=0&&close<removed);
});
