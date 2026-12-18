'use strict';
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { test } = require('node:test');
const path = require('node:path');
const { restartOptions, createGraphicsRestart } = require('../../code/src/main/graphics-restart');

function fixture({ allow = true, finish = true, spawnThrows = false } = {}) {
  const app = new EventEmitter(), calls = [];
  let check, ownerAllows = allow;
  const event = () => ({ defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } });
  app.quit = () => {
    calls.push('quit');
    app.emit('before-quit', event());
    if (finish) app.emit('will-quit', event());
  };
  app.relaunch = options => {
    calls.push(['relaunch',options]);
    if (spawnThrows) throw new Error('not scheduled');
  };
  const ask = createGraphicsRestart(app, {
    options: () => ({ args: ['--user-data-dir=example'] }),
    allowed: () => ownerAllows, onFailure: () => calls.push('recover'),
    schedule: (f,ms) => { assert.equal(ms,90000); check=f; return 1; },
    clear: () => { check=null; },
  });
  return { app, ask, calls, event, expire:()=>check?.(), setAllow:(b)=>{ownerAllows=b;} };
}

test('normal restart schedules exactly one relaunch after the normal quit boundary', () => {
  const f=fixture();
  assert.equal(f.ask(),true);
  f.app.emit('will-quit',f.event());
  assert.deepEqual(f.calls,['quit',['relaunch',{args:['--user-data-dir=example']}]]);
  assert.equal(f.app.listenerCount('will-quit'),0);
});

test('OS close veto and a second unrelated quit never cause a stale relaunch', () => {
  const f=fixture({finish:false});
  assert.equal(f.ask(),true);
  assert.equal(f.ask(),false);
  f.app.emit('before-quit',f.event());
  f.app.emit('will-quit',f.event());
  assert.deepEqual(f.calls,['quit']);
});

test('an expired or prevented Quit attempt never relaunches', () => {
  const f=fixture({finish:false});
  assert.equal(f.ask(),true);
  f.expire();
  f.app.emit('will-quit',f.event());
  assert.deepEqual(f.calls,['quit']);
  const g=fixture({finish:false});
  g.ask();
  const ev=g.event(); ev.preventDefault();
  g.app.emit('will-quit',ev);
  assert.deepEqual(g.calls,['quit']);
});

test('another updater operation blocks restart and can later clear', () => {
  const f=fixture({allow:false});
  assert.equal(f.ask(),false);
  assert.deepEqual(f.calls,[]);
  f.setAllow(true);
  assert.equal(f.ask(),true);
  assert.equal(f.calls.at(-1)[0],'relaunch');
});

test('relaunch errors keep shutdown from silently completing', () => {
  const f=fixture({finish:false,spawnThrows:true});
  assert.equal(f.ask(),true);
  const ev=f.event();
  f.app.emit('will-quit',ev);
  assert.equal(ev.defaultPrevented,true);
  assert.equal(f.calls.at(-1),'recover');
});

test('restart keeps the profile but not earlier external navigation', () => {
  const profile=path.resolve('test profile');
  const options=restartOptions({packaged:true,profileDir:profile,devEntry:'https://example.test/',
    platform:'win32',appImage:'/wrong/Dexerion.AppImage'});
  assert.deepEqual(options,{args:['--user-data-dir='+profile]});
  const dev=restartOptions({packaged:false,profileDir:profile,devEntry:'.',platform:'win32'});
  assert.deepEqual(dev.args,['.','--user-data-dir='+profile]);
  const image=path.resolve('Dexerion.AppImage');
  assert.deepEqual(restartOptions({packaged:true,profileDir:profile,appImage:image,platform:'linux'}),
    {...options,execPath:image});
});

// Use the main-process choice handler, ProfileStore and early reader with
// fictional files. No menu rendering, app startup or native quit.
function graphicsChoiceFixture(t, { readFault=false, busy=false, saved='hardware', active }={}) {
  const fs=require('node:fs'), vm=require('node:vm');
  const root=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'gfx-choice-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const file=path.join(root,'settings.json');
  fs.writeFileSync(file,JSON.stringify({gpuMode:saved,opaque:'preserve'}));
  const app=new EventEmitter(), calls=[], dialogs=[];
  app.getPath=()=>root;
  let duringQuit=()=>{}, stopped=false;
  app.quit=()=>{
    calls.push('quit');app.emit('before-quit',{});duringQuit();
    app.emit('will-quit',{preventDefault(){stopped=true;}});
  };
  app.relaunch=()=>calls.push('relaunch');
  const filename=require.resolve('../../code/src/main/profile');
  const local=require('node:module').createRequire(filename), mod={exports:{}};
  const read=fs.readFileSync, rename=fs.renameSync;
  let fault=false, reads=0, writes=0, refuse=false, flushFault=false, failLater=false;
  const io={...fs,readFileSync(name,...args){
    if(name===file){reads++;if(fault)throw Error('fixture read unavailable');}
    return read(name,...args);
  },fsyncSync(fd){
    if(flushFault){flushFault=false;throw Error('fixture flush failure');}
    return fs.fsyncSync(fd);
  },renameSync(from,to){
    if(failLater && to===path.join(root,'bookmarks.json'))throw Error('later profile file');
    if(to===file){writes++;if(refuse)throw Error('fixture replacement rejected');}
    return rename(from,to);
  }};
  new Function('require','module','__dirname',read(filename,'utf8'))(
    id=>id==='electron'?{app}:id==='fs'?io:local(id),mod,path.dirname(filename));
  const profile=new mod.exports.ProfileStore(), adaptivePower=local('./adaptive-power');
  const main=read(path.join(__dirname,'../../code/main.js'),'utf8');
  const boot=()=>vm.runInNewContext(main.slice(main.indexOf('function gpuModeFromSettings()'),
    main.indexOf('const gpuArg ='))+'\ngpuModeFromSettings()', {require,path,app,adaptivePower});
  const bootGraphicsMode=active??boot();
  fault=readFault;profile.load();fault=false;
  const browser=read(local.resolve('./browser'),'utf8');
  const first=browser.indexOf('    const graphicsMode = adaptivePower.graphicsMenuChoice(action)');
  const last=browser.indexOf("    if (typeof action === 'string' && action.startsWith('graphics-'))",first);
  assert(first>0&&last>first);
  let confirm=()=>{};
  const bind=browser.indexOf('  const restartGraphics =');
  const end=browser.indexOf('  // Dexerion is vertical-tabs',bind);
  assert(bind>0 && end>bind);
  const choose=vm.runInNewContext(browser.slice(bind,end)+'\n(action)=>{'+browser.slice(first,last)+'}',{
    st:{win:{isDestroyed:()=>false}},profile,S:profile.data,adaptivePower,bootGraphicsMode,
    app,createGraphicsRestart,restartOptions,updater:{status:()=>({busy})},setImmediate,
    process:{argv:['fixture'],env:{},platform:process.platform},
    prepareGraphicsRestartSession:()=>true,
    closeOptionsMenu(){},showBrowserDialog:async(_,spec)=>{
      dialogs.push(spec);if(spec.buttons)confirm();return {response:0};
    }
  });
  reads=writes=0;
  return {profile,boot,calls,dialogs,io:()=>[reads,writes],reject:()=>{refuse=true;},
    failFlush:()=>{flushFault=true;},failLater:()=>{failLater=true;},
    duringQuit:fn=>{duringQuit=fn;},stopped:()=>stopped,
    onConfirm:fn=>{confirm=fn;},reloadFailed:()=>{fault=true;profile.load();fault=false;},
    async select(action){choose(action);await new Promise(resolve=>setImmediate(()=>setImmediate(resolve)));}};
}

for(const action of ['graphics-restart','graphics-adaptive'])for(const busy of [false,true]){
  test('unreadable saved graphics choice blocks '+action+', updater busy='+busy,async t=>{
    const f=graphicsChoiceFixture(t,{readFault:true,busy});
    await f.select(action);
    assert.deepEqual(f.calls,[]);
    assert.deepEqual(f.io(),[0,0]);
    assert.deepEqual(f.dialogs.map(d=>d.type),['error']);
    assert.doesNotMatch(f.dialogs[0].detail,/preference is saved/);
    assert.equal(f.boot(),'hardware');
  });
}
test('readable pending mode needs no new disk operation',async t=>{
  const f=graphicsChoiceFixture(t,{active:'adaptive'});
  await f.select('graphics-restart');
  assert.deepEqual(f.io(),[0,0]);assert.deepEqual(f.calls,['quit','relaunch']);
  assert.equal(f.boot(),'hardware');
});
test('one explicit flushed choice admits restart while replacement failure blocks it',async t=>{
  for(const fail of [true,false]){
    const f=graphicsChoiceFixture(t);if(fail)f.reject();
    await f.select('graphics-software');
    assert.deepEqual(f.io(),[1,1]);assert.deepEqual(f.calls,fail?[]:['quit','relaunch']);
    assert.equal(f.boot(),fail?'hardware':'software');
  }
});
test('confirmed choice while updater owns restart can truthfully report saved',async t=>{
  const f=graphicsChoiceFixture(t,{busy:true});
  await f.select('graphics-software');
  assert.deepEqual(f.calls,[]);assert.equal(f.boot(),'software');
  assert.match(f.dialogs.at(-1).detail,/preference is saved/);
});
test('unconfirmed fallback during confirmation blocks the still equal value',async t=>{
  const f=graphicsChoiceFixture(t,{saved:'adaptive',active:'hardware'});
  f.onConfirm(f.reloadFailed);await f.select('graphics-restart');
  assert.deepEqual(f.calls,[]);
});
test('unrelated saves cannot certify an in-memory only mode',async t=>{
  const f=graphicsChoiceFixture(t);
  f.profile.data.settings.gpuMode='software';
  assert.equal(f.profile.saveSettingsPatch({showBookmarksBar:true},{requireFlush:true}),true);
  await f.select('graphics-restart');
  assert.deepEqual(f.calls,[]);assert.equal(f.boot(),'hardware');
});
test('unrelated preference and stale error do not block a verified choice',async t=>{
  const f=graphicsChoiceFixture(t,{active:'adaptive'});
  assert.equal(f.profile.saveSettingsPatch({showBookmarksBar:true}),true);
  f.profile.lastError='unrelated fixture';
  await f.select('graphics-restart');
  assert.deepEqual(f.calls,['quit','relaunch']);assert.equal(f.boot(),'hardware');
});
test('a later settings load can restore valid evidence after a read fault',async t=>{
  const f=graphicsChoiceFixture(t,{active:'software',readFault:true});
  f.profile.load();
  await f.select('graphics-restart');
  assert.deepEqual(f.calls,['quit','relaunch']);assert.equal(f.boot(),'hardware');
});

const fs=require('node:fs'),vm=require('node:vm');
function settings(f){return path.join(f.profile.dir,'settings.json')}
test('consistent valid setting on both repeated choices when busy',async t=>{
  const f=graphicsChoiceFixture(t,{busy:true});
  await f.select('graphics-software');await f.select('graphics-software');
  assert.deepEqual(f.io(),[1,1]);assert.deepEqual(f.calls,[]);assert.equal(f.boot(),'software');
  assert.equal(f.dialogs.filter(d=>/preference is saved/.test(d.detail)).length,2);
});
test('failed explicit replacement retains prior confirmed value',async t=>{
  const f=graphicsChoiceFixture(t,{active:'adaptive'});f.reject();await f.select('graphics-software');
  assert.deepEqual(f.calls,[]);assert.equal(f.boot(),'hardware');await f.select('graphics-restart');
  assert.deepEqual(f.calls,['quit','relaunch']);
});
test('legacy modes migrate to early-reader default',async t=>{
 for (const saved of ['off','balanced','full','cap10']){
   const f=graphicsChoiceFixture(t,{saved,active:'hardware'});
   assert.equal(f.boot(),'adaptive');await f.select('graphics-restart');
   assert.deepEqual(f.calls,['quit','relaunch']);
 }
});
test('failed load followed by successful settings reload enables restart',async t=>{
 const f=graphicsChoiceFixture(t,{active:'adaptive'});f.reloadFailed();f.profile.load();
 await f.select('graphics-restart');assert.deepEqual(f.calls,['quit','relaunch']);
});
test('settings reset then successful full save of adaptive permits explicit Balanced',async t=>{
 const f=graphicsChoiceFixture(t);
 fs.renameSync(settings(f),settings(f)+'.old');f.profile.load();
 assert.equal(f.profile.saveNow(),true);assert.equal(f.boot(),'adaptive');
 await f.select('graphics-adaptive');assert.deepEqual(f.calls,['quit','relaunch']);
});
test('observed settings damage during failed patch must not claim saved',async t=>{
 const f=graphicsChoiceFixture(t,{busy:true,active:'adaptive'});
 fs.writeFileSync(settings(f),'{');
 assert.equal(f.profile.saveSettingsPatch({showBookmarksBar:false}),false);
 assert.equal(f.boot(),'adaptive');await f.select('graphics-restart');
 assert.equal(f.dialogs.some(d=>/preference is saved/.test(d.detail)),false);
});
test('successful profile-wide recovery after invalidation unblocks repeated saved selection',async t=>{
 const f=graphicsChoiceFixture(t,{active:'adaptive'});
 fs.renameSync(settings(f),settings(f)+'.old');
 assert.equal(f.profile.saveSettingsPatch({showBookmarksBar:true}),true);
 assert.equal(f.profile.saveNow(),true);assert.equal(f.boot(),'hardware');
 await f.select('graphics-hardware');assert.deepEqual(f.calls,['quit','relaunch']);
});
test('unknown mode read while choosing a different setting prevents stale retry after failed write',async t=>{
 const f=graphicsChoiceFixture(t,{active:'adaptive'});
 fs.writeFileSync(settings(f),'{');
 await f.select('graphics-software');assert.deepEqual(f.calls,[]);
 await f.select('graphics-restart');assert.deepEqual(f.calls,[]);
});
for(const platform of ['win32','linux'])test('boot fault, profile available, '+platform,async t=>{
 const src=fs.readFileSync(path.join(__dirname,'../../code/main.js'),'utf8');
 const pathApi=platform==='win32'?path.win32:path.posix;
 const dir=platform==='win32'?'C:\\fiction':'/fiction';
 const code=src.slice(src.indexOf('function gpuModeFromSettings()'),src.indexOf('const gpuArg ='));
 let sampled;
 const mode=vm.runInNewContext(code+'\ngpuModeFromSettings()',{
  require:()=>({readFileSync:file=>{sampled=file;throw Error('absent')}}),
  path:pathApi,app:{getPath:()=>dir},adaptivePower:require('../../code/src/main/adaptive-power')});
 assert.equal(sampled,pathApi.join(dir,'settings.json'));assert.equal(mode,'adaptive');
 const f=graphicsChoiceFixture(t,{active:mode});await f.select('graphics-restart');
 assert.deepEqual(f.calls,['quit','relaunch']);assert.equal(f.boot(),'hardware');
});
test('valid explicit software choice, temporary missing file and full recovery, existing actions remain usable',async t=>{
  const f=graphicsChoiceFixture(t);
  assert.equal(f.boot(),'hardware');
  assert.equal(f.profile.saveSettingsPatch({gpuMode:'software'},{requireFlush:true}),true);
  assert.equal(f.boot(),'software');
  fs.renameSync(settings(f),settings(f)+'.old');
  assert.equal(f.profile.saveSettingsPatch({showBookmarksBar:true}),true);
  assert.equal(f.profile.saveNow(),true);
  assert.equal(f.boot(),'software');
  await f.select('graphics-software');
  if(!f.calls.length)await f.select('graphics-restart');
  assert.deepEqual(f.calls,['quit','relaunch']);
});

test('failed required flush preserves the proven old file and blocks a new mode',async t=>{
  const f=graphicsChoiceFixture(t,{active:'adaptive'});
  f.failFlush();await f.select('graphics-software');
  assert.equal(f.boot(),'hardware');assert.deepEqual(f.calls,[]);assert.deepEqual(f.io(),[1,0]);
  await f.select('graphics-restart');assert.deepEqual(f.calls,['quit','relaunch']);
});
test('best effort settings replacement with failed flush cannot authorize restart',async t=>{
  const f=graphicsChoiceFixture(t,{active:'adaptive'});
  f.failFlush();assert.equal(f.profile.saveNow(),true);
  await f.select('graphics-restart');assert.deepEqual(f.calls,[]);
  assert.equal(f.profile.saveSettingsPatch({showBookmarksBar:false}),true);
  await f.select('graphics-restart');assert.deepEqual(f.calls,[]);
  assert.equal(f.profile.saveNow(),true);
  await f.select('graphics-restart');assert.deepEqual(f.calls,['quit','relaunch']);
});
test('a later profile file error does not undo a verified settings repair',async t=>{
  const f=graphicsChoiceFixture(t,{active:'adaptive'});
  f.failFlush();f.profile.saveNow();
  f.failLater();assert.equal(f.profile.saveNow(),false);
  assert.equal(f.boot(),'hardware');await f.select('graphics-restart');
  assert.deepEqual(f.calls,['quit','relaunch']);
});
test('unrelated setting cannot promote an externally changed mode',async t=>{
  const f=graphicsChoiceFixture(t,{active:'adaptive',busy:true});
  fs.writeFileSync(settings(f),JSON.stringify({gpuMode:'software'}));
  assert.equal(f.profile.saveSettingsPatch({showBookmarksBar:false}),true);
  assert.equal(f.boot(),'software');await f.select('graphics-restart');
  assert.deepEqual(f.calls,[]);assert.deepEqual(f.dialogs.map(d=>d.type),['error']);
});
test('no implicit reread of unobserved external edits',async t=>{
  const f=graphicsChoiceFixture(t,{active:'adaptive'});
  fs.writeFileSync(settings(f),JSON.stringify({gpuMode:'software'}));
  assert.equal(f.boot(),'software');assert.deepEqual(f.io(),[0,0]);
  f.profile.load();assert.equal(f.profile.data.settings.gpuMode,'software');
  await f.select('graphics-restart');assert.deepEqual(f.calls,['quit','relaunch']);
});
for(const change of ['failed flush','different mode','repair']){
  test('the final settings replacement matters before relaunch: '+change,async t=>{
    const f=graphicsChoiceFixture(t);
    f.duringQuit(()=>{
      if(change==='different mode'){
        assert(f.profile.saveSettingsPatch({gpuMode:'adaptive'},{requireFlush:true}));
      }else{
        f.failFlush();f.profile.saveNow();
        if(change==='repair')assert(f.profile.saveNow());
      }
    });
    await f.select('graphics-software');
    const repaired=change==='repair';
    assert.deepEqual(f.calls,repaired?['quit','relaunch']:['quit']);
    assert.equal(f.stopped(),!repaired);
    if(!repaired)assert.doesNotMatch(f.dialogs.at(-1).detail,/preference is saved/);
  });
}
test('a failed quit request cannot claim saved after losing flush confirmation',async t=>{
  const f=graphicsChoiceFixture(t);
  f.duringQuit(()=>{f.failFlush();f.profile.saveNow();throw Error('fixture quit failed');});
  await f.select('graphics-software');
  assert.deepEqual(f.calls,['quit']);
  assert.match(f.dialogs.at(-1).detail,/save the graphics preference/);
});

test('restart admission owns preparation; a refused preparation never quits or prevents a later attempt', () => {
  const app = new EventEmitter(), calls = [];
  app.quit = () => {
    calls.push('quit');
    app.emit('before-quit', {});
    app.emit('will-quit', {});
  };
  app.relaunch = () => calls.push('relaunch');
  let ready = false;
  const request = createGraphicsRestart(app, {
    options: () => ({}),
    prepare() {
      calls.push('prepare');
      assert.equal(request(), false);
      return ready;
    },
  });
  assert.equal(request(), false);
  assert.deepEqual(calls, ['prepare']);
  assert.equal(app.listenerCount('will-quit'), 0);
  ready = true;
  assert.equal(request(), true);
  assert.deepEqual(calls, ['prepare', 'prepare', 'quit', 'relaunch']);
});
