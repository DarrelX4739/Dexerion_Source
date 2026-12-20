'use strict';
// Synthetic controller and Response injection as in test-updater.cjs.
// No keys generated, no signed release selection, process launch or real fetch.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { setImmediate: tick } = require('node:timers/promises');
const { createUpdater } = require('../../code/src/main/updater');
const { downloadInstaller, checkRelease, FILES } = require('../../code/src/main/update-feed');

// RFC 8032 section 7.1 test 1, public bytes only, for the in-memory fixture.
const publicBytes = Buffer.from('302a300506032b6570032100d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a','hex');
const info = { build: 1, source: 'a'.repeat(40),
  publicKey: '-----BEGIN PUBLIC KEY-----\n'+publicBytes.toString('base64')+'\n-----END PUBLIC KEY-----' };
async function fixture(t, platform='win32-x64') {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'dex-restart-'));
  t.after(()=>fs.rm(root,{force:true,recursive:true}));
  const app = new EventEmitter(), calls = [];
  const state = { mode:'ok', consent:true };
  const image = path.join(root,'Dexerion.AppImage');
  if (platform==='linux-x64') {
    const prior=process.env.APPIMAGE;
    process.env.APPIMAGE=image;
    t.after(()=>{if(prior===undefined)delete process.env.APPIMAGE;else process.env.APPIMAGE=prior;});
  }
  const profile = path.join(root,'profile.json');
  await fs.writeFile(profile,'fixture');
  app.isPackaged=true;
  app.getPath=()=>root;
  app.quit=()=>{
    calls.push('quit');
    if(state.mode==='quit-error')throw Error('fixture could not start shutdown');
    app.emit('before-quit');
  };
  app.relaunch=opts=>calls.push(opts?.execPath||'relaunch');
  const update={name:FILES[platform],url:'https://release-assets.githubusercontent.com/fixture',
    expiresAt:Date.now()+60000,size:3,sha256:createHash('sha256').update('exe').digest('hex')};
  const updater=createUpdater({app,platform,info,profile:{data:{settings:{}}},
    check:async()=>update,
    openPrompt:async()=>{
      const c=state.prompt=new AbortController();
      return {consent:Promise.resolve(state.consent),signal:c.signal,close:()=>c.abort(),
        error:()=>calls.push('prompt error'),progress(){}};
    },
    download:(u,base,unused,options)=>downloadInstaller(u,base,async()=>{
      calls.push('download');
      return state.mode==='offline'?new Response('unavailable',{status:503}):new Response('exe');
    },options),
    launch:async(_app,_platform,prepared)=>{
      calls.push('launch');
      if(state.mode==='launch-error')throw Error('fixture launch unavailable');
      state.prepared=prepared;
    },
    showRecovery:async()=>{calls.push('recovery');}
  });
  const check=()=>updater.checkAndOffer({isDestroyed:()=>false},true);
  async function clean(){
    assert.equal(await fs.readFile(profile,'utf8'),'fixture');
    assert.deepEqual(await fs.readdir(path.join(root,'updater-cache')),[]);
    assert.equal(app.listenerCount('before-quit'),0);
    assert.equal(app.listenerCount('will-quit'),0);
    assert.equal(updater.status().busy,false);
  }
  async function close(){
    let held=false;
    app.emit('will-quit',{preventDefault(){held=true;}});
    assert.ok(held);
    for(let n=0;n<100&&app.listenerCount('will-quit');n++)await new Promise(r=>setTimeout(r,5));
    assert.equal(app.listenerCount('will-quit'),0);
  }
  return {updater,app,state,check,calls,clean,close,image};
}
test('shutdown request throws, reports error, cleans staging and allows one fresh retry',async t=>{
  const f=await fixture(t);
  f.state.mode='quit-error';
  assert.equal((await f.check()).state,'error');
  await f.clean();
  assert.equal(f.updater.status().restart,undefined);
  f.state.mode='ok';
  assert.equal((await f.check()).state,'restarting');
  await f.close();
  assert.equal(f.calls.filter(v=>v==='launch').length,1);
  assert.equal(await fs.readFile(f.state.prepared.file,'utf8'),'exe');
});
test('decline, HTTP 503, explicit dismissal and retry retain ownership until dismissal',async t=>{
  const f=await fixture(t);
  f.state.consent=false;
  assert.equal((await f.check()).state,'dismissed');
  assert.deepEqual(f.calls,[]);
  f.state.consent=true;f.state.mode='offline';
  assert.equal((await f.check()).state,'error');
  assert.equal((await f.check()).state,'busy');
  assert.deepEqual(f.calls,['download','prompt error']);
  f.state.prompt.abort();
  await f.clean();
  f.state.mode='ok';
  assert.equal((await f.check()).state,'restarting');
  await f.close();
  assert.equal(f.calls.filter(v=>v==='launch').length,1);
});
for(const platform of ['win32-x64','linux-x64'])test(platform+' launch failure cleans files and requests unchanged app relaunch',async t=>{
  const f=await fixture(t,platform);
  f.state.mode='launch-error';
  assert.equal((await f.check()).state,'restarting');
  await f.close();
  await f.clean();
  assert.deepEqual(f.calls,['download','quit','launch','recovery',platform==='linux-x64'?f.image:'relaunch','quit']);
});
test('missing manifest response reports absence, not current version',async()=>{
  await assert.rejects(checkRelease(null,'win32-x64',async()=>new Response('',{status:404})),/No signed update channel/);
});
test('once will-quit owns the installer, an exception cannot remove its files early',async t=>{
  const f=await fixture(t);
  const quit=f.app.quit;
  f.app.quit=()=>{
    f.app.quit=quit;
    f.app.emit('before-quit');
    f.app.emit('will-quit',{preventDefault(){}});
    throw Error('fixture late quit error');
  };
  assert.equal((await f.check()).state,'restarting');
  await tick();
  assert.equal(await fs.readFile(f.state.prepared.file,'utf8'),'exe');
  assert.deepEqual(f.calls,['download','launch','quit']);
  assert.equal(f.app.listenerCount('will-quit'),0);
});
test('unenrolled package returns unsupported before requesting any release',async()=>{
  const updater=createUpdater({app:{isPackaged:true},platform:'win32-x64',info:null,
    check:async()=>assert.fail('unenrolled build checked for updates')});
  assert.equal(updater.status().supported,false);
  assert.deepEqual(await updater.checkAndOffer({},true),{state:'unsupported'});
});
