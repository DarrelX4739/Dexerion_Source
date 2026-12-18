'use strict';
// Exercise the actual integrated Settings document, without a network, native
// browser, production credentials, or downloads. The separate Chromium test
// checks layout and keyboard interaction.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { setImmediate: tick } = require('node:timers/promises');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const html = fs.readFileSync(path.join(__dirname, '../../code/src/renderer/pages/settings.html'), 'utf8');

async function setup(t, replies, configure) {
  const calls = [];
  const dom = new JSDOM(html, { url:'https://settings.invalid/', runScripts:'outside-only' });
  t.after(() => dom.window.close());
  const { window } = dom;
  configure?.(window);
  window.dexerion = { on() {}, async invoke(channel, ...args) {
    calls.push([channel, ...args]);
    if (Object.hasOwn(replies, channel)) return replies[channel](...args);
    if (channel === 'dex:settings') return { searchEngine:'google' };
    if (channel === 'dex:release-info') return { name:'Dexerion S1.0.0', version:'1.0.0' };
    return [];
  }};
  const { document } = window;
  // Evaluate only this checkout's inline Settings controller. No resource
  // loader fetches scripts, fonts, images, profiles, or release metadata.
  for (const script of document.querySelectorAll('script:not([src])')) window.eval(script.textContent);
  await tick();
  return { window, document, calls, auto:document.getElementById('update-auto'), check:document.getElementById('update-check'),
    status:document.getElementById('update-status'), toast:document.getElementById('saved'),
    about:document.getElementById('about-release') };
}

test('integrated Settings displays S1 identity, toggles startup checks and reports an actual manual check', async t => {
  const ui = await setup(t, {'dex:update-status':() => ({ supported:true, build:264 }),
    'dex:update-check':() => ({ state:'current' }) });
  assert.equal(ui.about.textContent,'Dexerion S1.0.0');
  assert.match(ui.status.textContent,/Dexerion S1\.0\.0 \(build 264\)/);
  assert.equal(ui.auto.checked,true);
  ui.auto.click(); await tick();
  assert.deepEqual(ui.calls.filter(([ch]) => ch === 'dex:update-preference'),[['dex:update-preference',false]]);
  assert.equal(ui.auto.checked,false);
  ui.check.click(); await tick();
  assert.equal(ui.status.textContent,'You’re up to date.');
});

test('unenrolled or unavailable update service keeps both controls disabled and does not start an update', async t => {
  for (const [status, message] of [[() => ({supported:false}), /aren’t available/],
    [() => { throw Error('offline'); }, /settings are unavailable/]]) {
    const ui = await setup(t, {'dex:update-status':status});
    assert.equal(ui.auto.disabled,true);
    assert.equal(ui.check.disabled,true);
    assert.match(ui.status.textContent,message);
    ui.check.click(); ui.auto.click(); await tick();
    assert.equal(ui.calls.some(([ch]) => ['dex:update-check','dex:update-preference'].includes(ch)),false);
  }
});

test('failed preference changes roll back, failed manual checks stay retryable and never claim success', async t => {
  const ui = await setup(t, {'dex:update-status':() => ({supported:true,build:264}),
    'dex:update-preference':() => { throw Error('Not saved'); }, 'dex:update-check':() => { throw Error('Unavailable'); }});
  ui.auto.click(); await tick();
  assert.equal(ui.auto.checked,true);
  assert.equal(ui.auto.disabled,false);
  assert.equal(ui.toast.textContent,'Not saved');
  ui.check.click(); await tick();
  assert.match(ui.status.textContent,/Could not check/);
  assert.equal(ui.check.disabled,false);
});

test('update controls return only their own lost keyboard focus, without a repeating activation', async t => {
  for (const [kind, failure, move] of [
    ['check',false,'none'], ['auto',true,'none'], ['check',false,'other'],
    ['auto',false,'other-then-body'], ['check',false,'window-blur'],
  ]) {
    const pending = Promise.withResolvers();
    const channel = kind === 'check' ? 'dex:update-check' : 'dex:update-preference';
    const ui = await setup(t, { 'dex:update-status':() => ({supported:true,build:264}),
      [channel]:() => pending.promise });
    const control = ui[kind];
    const other = kind === 'check' ? ui.auto : ui.check;
    control.focus();
    control.click();
    assert.equal(control.disabled,true);
    // JSDOM does not perform Chromium's native focus loss when disabled.
    ui.document.body.tabIndex=-1;
    ui.document.body.focus();
    if (move.startsWith('other')) other.focus();
    if (move === 'other-then-body') ui.document.body.focus();
    if (move === 'window-blur') ui.window.dispatchEvent(new ui.window.Event('blur'));
    if (failure) pending.reject(Error('Owned preference failure'));
    else pending.resolve({state:'current'});
    await tick();
    assert.equal(control.disabled,false);
    assert.equal(ui.document.activeElement,move === 'none' ? control : move === 'other' ? other : ui.document.body);
    assert.equal(ui.calls.filter(([name]) => name === channel).length,1);
    if (kind === 'auto') assert.equal(control.checked,failure);
    const key = kind === 'check' ? 'Enter' : ' ';
    const activation = repeat => control.dispatchEvent(new ui.window.KeyboardEvent(
      'keydown',{ key, repeat, bubbles:true, cancelable:true }));
    assert.equal(activation(true),false);
    assert.equal(activation(false),true);
  }
});

const installed = {supported:true,build:264};
const pending = {id:1,state:'pending'};
const canceled = {id:1,state:'canceled'};
const waitingText = 'Update verified. Close any tabs that are preventing the restart.';
const canceledText = 'Restart canceled. Check for updates again to retry.';

async function restartPage(t, status, check) {
  const timers = new Map(), expiry = new Map();
  let next = 0;
  const ui = await setup(t, {'dex:update-status':status,'dex:update-check':check}, window=>{
    Object.defineProperty(window.document,'hidden',{value:false,writable:true});
    const original = window.setTimeout.bind(window);
    window.setTimeout = (fn,ms)=>{
      if (ms === 105000) {
        expiry.set(--next,fn);
        return next;
      }
      if (ms !== 1000) return original(fn,ms);
      timers.set(--next,fn);
      return next;
    };
    const clear = window.clearTimeout.bind(window);
    window.clearTimeout = id=>{if (!timers.delete(id) && !expiry.delete(id)) clear(id);};
  });
  return {...ui,timers,expiry,async step(){
    assert.equal(timers.size,1);
    const [[id,fn]] = timers;
    timers.delete(id);
    fn();
    await tick();
  }};
}

test('Settings follows a verified restart through busy, cleanup, retry and stale responses', async t=>{
  let info = installed, result = {state:'restarting',restart:pending};
  const ui = await restartPage(t,()=>info,()=>result);
  assert.equal(ui.timers.size,0);
  assert.equal(ui.calls.filter(([name])=>name==='dex:update-status').length,1);
  info = {...installed,busy:true,restart:pending};
  ui.check.click(); await tick();
  assert.equal(ui.status.textContent,waitingText);
  await ui.step();
  result = {state:'busy',restart:pending};
  ui.check.click(); await tick();
  assert.equal(ui.status.textContent,waitingText);
  info = {...installed,busy:false,restart:canceled};
  await ui.step();
  assert.equal(ui.status.textContent,canceledText);
  assert.equal(ui.timers.size,0);
  result = {state:'restarting',restart:{...pending,id:2}};
  ui.check.click(); await tick();
  const late = Promise.withResolvers();
  info = late.promise;
  await ui.step();
  result = {state:'current'};
  ui.check.click(); await tick();
  late.resolve({...installed,restart:{...canceled,id:2}});
  await tick();
  assert.equal(ui.status.textContent,'You’re up to date.');
  assert.equal(ui.timers.size,0);
});

test('reopen observes only pending restarts and pagehide retires outstanding reads', async t=>{
  let info = {...installed,busy:true,restart:pending};
  const ui = await restartPage(t,()=>info);
  assert.equal(ui.status.textContent,waitingText);
  const late = Promise.withResolvers();
  info = late.promise;
  await ui.step();
  ui.window.dispatchEvent(new ui.window.Event('pagehide'));
  late.resolve({...installed,restart:canceled}); await tick();
  assert.equal(ui.status.textContent,waitingText);
  assert.equal(ui.timers.size,0);
  const reopened = await restartPage(t,()=>({...installed,restart:canceled}));
  assert.match(reopened.status.textContent,/^Installed/);
  assert.equal(reopened.timers.size,0);
});

test('late initialization cannot overwrite manual results or arm a stale observer', async t=>{
  const late = Promise.withResolvers();
  const ui = await restartPage(t,()=>late.promise,()=>({state:'current'}));
  await ui.check.onclick();
  late.resolve({...installed,restart:pending}); await tick();
  assert.equal(ui.status.textContent,'You’re up to date.');
  assert.equal(ui.timers.size,0);
});

test('observation stops on unrelated cancellation, idle, pagehide or budget without inferring cancellation', async t=>{
  for (const end of ['other','idle','hide','budget']) {
    let info = {...installed,restart:pending};
    const ui = await restartPage(t,()=>info);
    assert.equal(ui.timers.size,1);
    if (end==='hide') ui.window.dispatchEvent(new ui.window.Event('pagehide'));
    else if (end==='budget') for(let i=0;i<100;i++) await ui.step();
    else {
      info = end==='other' ? {...installed,restart:{...canceled,id:2}} : installed;
      await ui.step();
    }
    assert.equal(ui.expiry.size,0);
    assert.notEqual(ui.status.textContent,canceledText);
    assert.equal(ui.timers.size,0);
  }
});

test('hidden Settings pauses reads and a late cancellation cannot interrupt a newer check', async t=>{
  const late = Promise.withResolvers(), manual = Promise.withResolvers();
  let info = {...installed,restart:pending};
  const ui = await restartPage(t,()=>info,()=>manual.promise);
  for (const hidden of [true,false]) {
    ui.document.hidden = hidden;
    ui.document.dispatchEvent(new ui.window.Event('visibilitychange'));
    assert.equal(ui.timers.size,hidden ? 0 : 1);
  }
  info = late.promise;
  await ui.step();
  ui.check.click();
  late.resolve({...installed,restart:canceled}); await tick();
  assert.equal(ui.status.textContent,'Checking for updates…');
  manual.resolve({state:'busy'}); await tick();
  assert.equal(ui.status.textContent,busyText);
  assert.equal(ui.timers.size,1);
  info = installed;
  await ui.step();
  assert.match(ui.status.textContent,/^Installed/);
  assert.equal(ui.timers.size+ui.expiry.size,0);
});

test('expiry retires even a stalled read without guessing the outcome', async t=>{
  const late = Promise.withResolvers();
  let info = {...installed,restart:pending};
  const ui = await restartPage(t,()=>info);
  info = late.promise;
  await ui.step();
  assert.equal(ui.expiry.size,1);
  const [expire] = ui.expiry.values();
  expire();
  late.resolve({...installed,restart:canceled}); await tick();
  assert.equal(ui.status.textContent,'Update status unavailable.');
  assert.equal(ui.expiry.size,0);
  assert.equal(ui.timers.size,0);
});

const busyText = 'An update is in progress.';
const busySnapshot = 'An update was in progress. Check again for the latest status.';
const nextRestart = {...pending,id:2};
const visible = (ui,value)=>{
  ui.document.hidden=!value;
  ui.document.dispatchEvent(new ui.window.Event('visibilitychange'));
};

test('two Settings windows follow B when A completes between reads, without renewing the budget',async t=>{
  let info={...installed,busy:true,restart:pending};
  const first=await restartPage(t,()=>info);
  const [deadline]=first.expiry.keys();
  info={...installed,restart:canceled};
  const second=await restartPage(t,()=>info,()=>{
    info={...installed,busy:true,restart:nextRestart};
    return {state:'restarting',restart:nextRestart};
  });
  assert.match(second.status.textContent,/^Installed/);
  await second.check.onclick();
  await first.step();
  assert.equal(first.status.textContent,waitingText);
  assert.deepEqual([...first.expiry.keys()],[deadline]);
  info={...installed,restart:{...canceled,id:2}};
  for(const ui of [first,second]){
    await ui.step();
    assert.equal(ui.status.textContent,canceledText);
    assert.equal(ui.expiry.size+ui.timers.size,0);
  }
});

test('busy without a restart never claims installation on open, cross-window check or synchronous quit',async t=>{
  const info={...installed,busy:true};
  const ui=await restartPage(t,()=>info,()=>({state:'restarting'}));
  assert.equal(ui.status.textContent,busySnapshot);
  assert.equal(ui.timers.size,0);
  await ui.check.onclick();
  assert.equal(ui.status.textContent,busyText);
});

for(const [end,reply,expected] of [
  ['busy check or will-quit',{...installed,busy:true},busyText],
  ['unsupported',{supported:false},'Automatic updates aren’t available for this build.'],
  ['error',null,'Update status unavailable.'],
  ['idle',installed,'Installed: Dexerion S1.0.0 (build 264)'],
]){
  test('a restart observation distinguishes '+end,async t=>{
    let info={...installed,restart:pending};
    const ui=await restartPage(t,()=>{if(!info)throw Error('offline');return info;});
    info=reply;
    await ui.step();
    assert.equal(ui.status.textContent,expected);
    if(reply?.busy){
      info=installed;
      await ui.step();
      assert.match(ui.status.textContent,/^Installed/);
    }
    assert.equal(ui.timers.size+ui.expiry.size,0);
  });
}

for(const early of [false,true]){
  test('visibility invalidates an outstanding cancellation, return before reply = '+early,async t=>{
    let info={...installed,restart:pending}, reads=0;
    const ui=await restartPage(t,()=>{reads++;return info;});
    const [deadline]=ui.expiry.keys();
    const stale=Promise.withResolvers();
    info=stale.promise;
    await ui.step();
    visible(ui,false);
    info={...installed,restart:nextRestart};
    if(early)visible(ui,true);
    stale.resolve({...installed,restart:canceled});
    await tick();
    assert.equal(ui.status.textContent,waitingText);
    if(!early){
      assert.equal(reads,2);
      assert.equal(ui.timers.size,0);
      visible(ui,true);
    }
    await tick();
    assert.equal(reads,3);
    assert.deepEqual([...ui.expiry.keys()],[deadline]);
    assert.equal(ui.timers.size,1);
    info={...installed,restart:{...canceled,id:2}};
    await ui.step();
    assert.equal(ui.status.textContent,canceledText);
    assert.equal(ui.timers.size+ui.expiry.size,0);
  });
}

test('a busy retry does not extend the original restart observation',async t=>{
  const ui=await restartPage(t,()=>({...installed,restart:pending}),()=>({state:'busy',restart:pending}));
  const [deadline]=ui.expiry.keys();
  await ui.check.onclick();
  assert.equal(ui.status.textContent,waitingText);
  assert.deepEqual([...ui.expiry.keys()],[deadline]);
  assert.equal(ui.timers.size,1);
});

test('page restore owns one current read, stale initialization and manual replies cannot replace it',async t=>{
  const init=Promise.withResolvers(), manual=Promise.withResolvers();
  let info=init.promise;
  const ui=await restartPage(t,()=>info,()=>manual.promise);
  const checking=ui.check.onclick();
  ui.window.dispatchEvent(new ui.window.Event('pagehide'));
  info={...installed,busy:true,restart:nextRestart};
  ui.window.dispatchEvent(new ui.window.Event('pageshow'));
  await tick();
  init.resolve(installed);
  manual.resolve({state:'current'});
  await checking;
  await tick();
  assert.equal(ui.status.textContent,waitingText);
  assert.equal(ui.timers.size,1);
  assert.equal(ui.expiry.size,1);
});

test('cross-window busy gap relinquishes A and follows B within the same budget',async t=>{
  let info={...installed,restart:pending};
  const ui=await restartPage(t,()=>info);
  const [deadline]=ui.expiry.keys();
  info={...installed,busy:true};
  await ui.step();
  assert.equal(ui.status.textContent,busyText);
  info={...installed,busy:true,restart:nextRestart};
  await ui.step();
  assert.equal(ui.status.textContent,waitingText);
  assert.deepEqual([...ui.expiry.keys()],[deadline]);
  info={...installed,restart:canceled};
  await ui.step();
  assert.match(ui.status.textContent,/^Installed/);
  assert.equal(ui.timers.size+ui.expiry.size,0);
});

test('manual ownership survives observer expiry and delayed busy cannot restart the clock',async t=>{
  for(const result of [{state:'current'},{state:'busy',restart:pending},{state:'busy'}]){
    const manual=Promise.withResolvers();
    const ui=await restartPage(t,()=>({...installed,restart:pending}),()=>manual.promise);
    const [expire]=ui.expiry.values();
    const checking=ui.check.onclick();
    expire();
    assert.equal(ui.status.textContent,'Checking for updates…');
    manual.resolve(result);
    await checking;
    assert.equal(ui.status.textContent,result.state==='current'?'You’re up to date.':'Update status unavailable.');
    assert.equal(ui.timers.size+ui.expiry.size,0);
  }
});

test('cold busy snapshots invite retry without subscribing or losing control focus',async t=>{
  const ui=await restartPage(t,()=>({...installed,busy:true}),()=>({state:'busy'}));
  assert.equal(ui.status.textContent,busySnapshot);
  ui.check.focus();
  ui.check.click();
  ui.document.body.tabIndex=-1;
  ui.document.body.focus();
  await tick();
  assert.equal(ui.document.activeElement,ui.check);
  assert.equal(ui.check.disabled,false);
  assert.equal(ui.status.textContent,busySnapshot);
  visible(ui,false);
  visible(ui,true);
  assert.equal(ui.timers.size+ui.expiry.size,0);
  assert.equal(ui.calls.filter(([ch])=>ch==='dex:update-status').length,1);
});

test('manual busy between A and B keeps one deadline, forgets A and follows only observed B',async t=>{
  let info={...installed,busy:true,restart:pending};
  const ui=await restartPage(t,()=>info,()=>({state:'busy'}));
  const [deadline]=ui.expiry.keys();
  info={...installed,busy:true};
  for(let i=0;i<3;i++){
    await ui.check.onclick();
    assert.equal(ui.status.textContent,busyText);
    assert.equal(ui.timers.size,1);
    assert.deepEqual([...ui.expiry.keys()],[deadline]);
    await ui.step();
  }
  info={...installed,busy:true,restart:nextRestart};
  await ui.step();
  assert.equal(ui.status.textContent,waitingText);
  info={...installed,busy:false,restart:{...canceled,id:2}};
  await ui.step();
  assert.equal(ui.status.textContent,canceledText);
  assert.equal(ui.timers.size+ui.expiry.size,0);
});

test('unidentified manual busy clears cancellation authority for A',async t=>{
  let info={...installed,restart:pending};
  const ui=await restartPage(t,()=>info,()=>({state:'busy'}));
  await ui.check.onclick();
  info={...installed,restart:canceled};
  await ui.step();
  assert.match(ui.status.textContent,/^Installed/);
  assert.equal(ui.timers.size+ui.expiry.size,0);
});

test('hidden old poll after manual busy cannot publish A or duplicate fresh reads',async t=>{
  const old=Promise.withResolvers();
  let info={...installed,restart:pending}, reads=0;
  const ui=await restartPage(t,()=>{reads++;return info;},()=>({state:'busy'}));
  info=old.promise;
  await ui.step();
  await ui.check.onclick();
  visible(ui,false);
  old.resolve({...installed,restart:canceled});
  await tick();
  assert.equal(ui.status.textContent,busyText);
  assert.equal(reads,2);
  assert.equal(ui.timers.size,0);
  info={...installed,busy:true,restart:nextRestart};
  visible(ui,true);
  await tick();
  assert.equal(reads,3);
  assert.equal(ui.status.textContent,waitingText);
  assert.equal(ui.timers.size,1);
  ui.window.dispatchEvent(new ui.window.Event('pagehide'));
  visible(ui,false);
  visible(ui,true);
  assert.equal(reads,3);
  assert.equal(ui.timers.size+ui.expiry.size,0);
});

test('repeated manual busy consumes the original 100 reads and respects the 105-second deadline',async t=>{
  for(const end of ['reads','deadline']){
    let info={...installed,restart:pending};
    const ui=await restartPage(t,()=>info,()=>({state:'busy'}));
    const [expire]=ui.expiry.values();
    info={...installed,busy:true};
    for(let i=0;i<99;i++)await ui.step();
    await ui.check.onclick();
    await ui.check.onclick();
    if(end==='reads')await ui.step();
    else expire();
    assert.equal(ui.status.textContent,'Update status unavailable.');
    assert.equal(ui.timers.size+ui.expiry.size,0);
    assert.equal(ui.calls.filter(([ch])=>ch==='dex:update-status').length,end==='reads'?101:100);
  }
});

// Count only the temporary focus guards attached after Settings initialized.
function trackCheckFocus(ui){
  const listeners=[];
  for(const [target,event] of [[ui.document,'focusin'],[ui.window,'blur']]){
    const active=new Set();
    listeners.push(active);
    for(const method of ['addEventListener','removeEventListener']){
      const original=target[method].bind(target);
      target[method]=(name,fn,...args)=>{
        if(name===event){
          if(method==='addEventListener')active.add(fn);
          else active.delete(fn);
        }
        return original(name,fn,...args);
      };
    }
  }
  return count=>assert.deepEqual(listeners.map(set=>set.size),[count,count]);
}

function startFocusedCheck(ui){
  ui.check.focus();
  ui.check.click();
  assert.equal(ui.check.disabled,true);
  ui.document.body.tabIndex=-1;
  ui.document.body.focus();
}

async function restorePage(ui){
  for(const event of ['pagehide','pageshow'])ui.window.dispatchEvent(new ui.window.Event(event));
  await tick();
}

for(const failure of [false,true]){
  test('restored Check B keeps its own lock after A '+(failure?'rejects':'resolves'),async t=>{
    const a=Promise.withResolvers(), b=Promise.withResolvers();
    let calls=0;
    const ui=await restartPage(t,()=>installed,()=>++calls===1?a.promise:b.promise);
    const guards=trackCheckFocus(ui);
    startFocusedCheck(ui);
    guards(1);
    await restorePage(ui);
    assert.equal(ui.check.disabled,false);
    startFocusedCheck(ui);
    if(failure)a.reject(Error('old'));
    else a.resolve({state:'current'});
    await tick();
    assert.equal(ui.check.disabled,true);
    assert.equal(ui.document.activeElement,ui.document.body);
    assert.equal(ui.status.textContent,'Checking for updates…');
    guards(1);
    ui.check.click();
    assert.equal(calls,2);
    if(failure)b.resolve({state:'current'});
    else b.reject(Error('current'));
    await tick();
    guards(0);
    assert.equal(ui.check.disabled,false);
    assert.equal(ui.document.activeElement,ui.check);
    assert.match(ui.status.textContent,failure?/up to date/:/Could not check/);
  });
}

test('unsupported restore keeps Check disabled and stale focus guards cannot steal focus',async t=>{
  const a=Promise.withResolvers();
  let info=installed;
  const ui=await restartPage(t,()=>info,()=>a.promise);
  const guards=trackCheckFocus(ui);
  startFocusedCheck(ui);
  info={supported:false};
  await restorePage(ui);
  a.resolve({state:'current'});
  await tick();
  guards(0);
  assert.equal(ui.document.activeElement,ui.document.body);
  assert.equal(ui.check.disabled,true);
  assert.equal(ui.auto.disabled,true);
  assert.match(ui.status.textContent,/aren’t available/);
});

test('pagehide removes focus guards before a pending restore and late A cannot enable Check',async t=>{
  const a=Promise.withResolvers(), init=Promise.withResolvers();
  let info=installed;
  const ui=await restartPage(t,()=>info,()=>a.promise);
  const guards=trackCheckFocus(ui);
  startFocusedCheck(ui);
  info=init.promise;
  await restorePage(ui);
  guards(0);
  a.reject(Error('stale'));
  await tick();
  assert.equal(ui.check.disabled,true);
  assert.equal(ui.document.activeElement,ui.document.body);
  init.resolve(installed);
  await tick();
  assert.equal(ui.check.disabled,false);
});

test('current unsupported Check cleans listeners without enabling or restoring focus',async t=>{
  const ui=await restartPage(t,()=>installed,()=>({state:'unsupported'}));
  const guards=trackCheckFocus(ui);
  startFocusedCheck(ui);
  await tick();
  guards(0);
  assert.equal(ui.check.disabled,true);
  assert.equal(ui.document.activeElement,ui.document.body);
  assert.equal(ui.auto.disabled,false);
});

test('restored B unlocks after observer expiry even with a stale A reply still outstanding',async t=>{
  const a=Promise.withResolvers(), b=Promise.withResolvers();
  let calls=0;
  const ui=await restartPage(t,()=>({...installed,restart:pending}),()=>++calls===1?a.promise:b.promise);
  const guards=trackCheckFocus(ui);
  startFocusedCheck(ui);
  await restorePage(ui);
  startFocusedCheck(ui);
  const [expire]=ui.expiry.values();
  expire();
  assert.equal(ui.check.disabled,true);
  b.resolve({state:'current'});
  await tick();
  assert.equal(ui.check.disabled,false);
  assert.equal(ui.document.activeElement,ui.check);
  guards(0);
  a.resolve({state:'unsupported'});
  await tick();
  assert.equal(ui.status.textContent,'You’re up to date.');
  assert.equal(ui.check.disabled,false);
  assert.equal(ui.timers.size+ui.expiry.size,0);
});

test('late initialization cannot release the active manual lock',async t=>{
  const init=Promise.withResolvers(), manual=Promise.withResolvers();
  const ui=await restartPage(t,()=>init.promise,()=>manual.promise);
  const checking=ui.check.onclick();
  init.resolve(installed);
  await tick();
  assert.equal(ui.check.disabled,true);
  assert.equal(ui.status.textContent,'Checking for updates…');
  manual.resolve({state:'current'});
  await checking;
  assert.equal(ui.check.disabled,false);
});

test('graphics restart skip explains the missed check and leaves manual retry usable', async t => {
  let checks = 0;
  const ui = await setup(t, {
    'dex:update-status': () => ({ supported: true, build: 264 }),
    'dex:update-check': () => ({ state: ++checks === 1 ? 'graphics-restart' : 'current' }),
  });
  ui.check.focus();
  ui.check.click();
  await tick();
  assert.equal(ui.status.textContent, 'Check skipped while a graphics restart was pending. Try again later.');
  assert.equal(ui.check.disabled, false);
  assert.equal(ui.document.activeElement, ui.check);
  ui.check.click();
  await tick();
  assert.equal(ui.status.textContent, 'You’re up to date.');
  assert.equal(checks, 2);
});

function focusPreference(ui){
  ui.auto.focus(); ui.auto.click();
  assert.equal(ui.auto.disabled,true);
  ui.document.body.tabIndex=-1; ui.document.body.focus();
}

for(const seenOnRestore of [installed,{supported:false}]){
  test('a pending startup preference retains its lock and respects restored support '+seenOnRestore.supported,async t=>{
    const a=Promise.withResolvers(); let info=installed, writes=0;
    const ui=await setup(t,{'dex:update-status':()=>info,'dex:update-preference':()=>{writes++;return a.promise;}});
    focusPreference(ui);
    assert.equal(ui.auto.checked,false);
    info=seenOnRestore;
    await restorePage(ui);
    // The old private preference IPC is still live; this page must not start a competing write.
    const onRestore=ui.auto.disabled;
    if(onRestore)ui.auto.click();
    assert.equal(writes,1);
    if(seenOnRestore.supported) a.resolve(false);
    else a.reject(Error('stale preference failure'));
    await tick();
    assert.equal(onRestore,true);
    assert.equal(ui.auto.disabled,!seenOnRestore.supported);
    assert.equal(ui.auto.checked,!seenOnRestore.supported);
    assert.equal(ui.document.activeElement,ui.document.body);
    assert.notEqual(ui.toast.textContent,'stale preference failure');
  });
}
test('late startup preference result does not unlock before restored support is known',async t=>{
  const a=Promise.withResolvers(), init=Promise.withResolvers(); let info=installed;
  const ui=await setup(t,{'dex:update-status':()=>info,'dex:update-preference':()=>a.promise});
  focusPreference(ui);
  info=init.promise;
  await restorePage(ui);
  a.resolve(false);
  await tick();
  assert.equal(ui.auto.disabled,true);
  init.resolve(installed);
  await tick();
  assert.equal(ui.auto.disabled,false);
  assert.equal(ui.auto.checked,false);
});

test('manual check ownership cannot strand the restored startup control',async t=>{
  const init=Promise.withResolvers(), checking=Promise.withResolvers();
  let info=installed;
  const ui=await setup(t,{'dex:update-status':()=>info,'dex:update-check':()=>checking.promise,'dex:update-preference':()=>false});
  info=init.promise;
  await restorePage(ui);
  ui.check.click();
  assert.equal(ui.check.disabled,true);
  init.resolve(installed);
  await tick();
  assert.equal(ui.check.disabled,true);
  assert.equal(ui.auto.disabled,false);
  ui.auto.click(); await tick();
  assert.deepEqual(ui.calls.filter(([ch])=>ch==='dex:update-preference'),[['dex:update-preference',false]]);
  checking.resolve({state:'current'}); await tick();
  assert.equal(ui.check.disabled,false);
});


test('idle startup toggle with a previously supported status stays usable after one failed restore',async t=>{
  let reads=0;
  const ui=await setup(t,{'dex:update-status':()=>{
    if(++reads===1)return {supported:true,build:264};
    throw Error('transient status failure');
  },'dex:update-check':()=>({state:'current'}),'dex:update-preference':value=>value});
  assert.equal(ui.auto.disabled,false);
  assert.equal(ui.auto.checked,true);
  await restorePage(ui);
  assert.match(ui.status.textContent,/settings are unavailable/);
  assert.equal(ui.check.disabled,false);
  ui.check.click(); await tick();
  assert.equal(ui.status.textContent,'You’re up to date.');
  ui.auto.click(); await tick();
  assert.deepEqual({disabled:ui.auto.disabled,checked:ui.auto.checked,writes:ui.calls.filter(([ch])=>ch==='dex:update-preference')},
    {disabled:false,checked:false,writes:[['dex:update-preference',false]]});
});

test('late failed restore cannot override a newer unsupported status',async t=>{
  const stale=Promise.withResolvers(); let info=installed;
  const ui=await setup(t,{'dex:update-status':()=>info,'dex:update-preference':()=>false});
  info=stale.promise;
  await restorePage(ui);
  info={supported:false};
  await restorePage(ui);
  assert.equal(ui.auto.disabled,true);
  stale.reject(Error('stale failure')); await tick();
  assert.equal(ui.auto.disabled,true);
  ui.auto.click(); await tick();
  assert.equal(ui.calls.some(([ch])=>ch==='dex:update-preference'),false);
});
test('previous supported status must not unlock a live preference after a failed restore',async t=>{
  const save=Promise.withResolvers(); let hidden=false;
  const ui=await setup(t,{'dex:update-status':()=>{
    if(hidden)throw Error('restore failed');
    return installed;
  },'dex:update-preference':()=>save.promise});
  focusPreference(ui);
  hidden=true;
  await restorePage(ui);
  assert.equal(ui.auto.disabled,true);
  ui.auto.click();
  assert.equal(ui.calls.filter(([ch])=>ch==='dex:update-preference').length,1);
  save.resolve(false); await tick();
  assert.equal(ui.auto.disabled,false);
  assert.equal(ui.auto.checked,false);
});
