
'use strict';
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const source={"newRegister":"// Private source experiment: leave off until installed parity and native measurements.\nconst experimentalFoldFindState = false;\nlet onFoldedFindState;\nwindow.dexerion.on('dex:state', experimentalFoldFindState\n  ? (s) => {\n      const activeTabId = s?.active; // Match the independent stock listener's input.\n      S = s;\n      render(s);\n      onFoldedFindState?.(activeTabId);\n    }\n  : (s) => { S = s; render(s); });","newFind":"if (experimentalFoldFindState) {\n  // Arm at the stock Find listener's registration point, after Find setup.\n  onFoldedFindState = (activeTabId) => {\n    if (activeTabId !== findTab) hidePageFind(false);\n  };\n} else {\n  window.dexerion.on('dex:state', state => {\n    if (state?.active !== findTab) hidePageFind(false);\n  });\n}","oldRegister":"window.dexerion.on('dex:state', (s) => { S = s; render(s); });","oldGuard":"window.dexerion.on('dex:state', state => {\n  if (state?.active !== findTab) hidePageFind(false);\n});","find":"const findBox = $('#page-find'), findQuery = $('#page-find-query'), findCount = $('#page-find-count');\nlet findRequest = null, findTimer, findSeq = 0, findTab, lastFindQuery = '';\nconst earlyFindResults = new Map();\nfunction paintFind(result) {\n  if (result?.finalUpdate) findCount.textContent = result.matches ? result.activeMatchOrdinal + ' / ' + result.matches : 'No matches';\n}\nwindow.dexerion.on('dex:find-result', result => {\n  if (findBox.hidden || result.tabId !== findTab || !result.finalUpdate) return;\n  const key = result.tabId + ':' + result.requestId;\n  if (findRequest === key) paintFind(result);\n  else {\n    earlyFindResults.set(key, result);\n    if (earlyFindResults.size > 12) earlyFindResults.delete(earlyFindResults.keys().next().value);\n  }\n});\nasync function findPage(direction = 'new') {\n  clearTimeout(findTimer);\n  const seq = ++findSeq;\n  const query = findQuery.value;\n  // Enter can beat the input debounce. Start a fresh native search before\n  // moving through results, so a changed query never continues the old one.\n  if (query !== lastFindQuery) direction = 'new';\n  lastFindQuery = query;\n  findRequest = null;\n  if (direction === 'new') findCount.textContent = '';\n  try {\n    const req = await window.dexerion.invoke('dex:find-page', query, direction);\n    if (seq !== findSeq || !req || findBox.hidden) return;\n    findRequest = req.tabId + ':' + req.requestId;\n    paintFind(earlyFindResults.get(findRequest));\n    earlyFindResults.delete(findRequest);\n  } catch (err) { commandStatus(err.message); }\n}\nfunction hidePageFind(stop = true) {\n  if (findBox.hidden) return;\n  clearTimeout(findTimer);\n  ++findSeq;\n  findBox.hidden = true;\n  findRequest = null;\n  lastFindQuery = '';\n  earlyFindResults.clear();\n  if (stop) window.dexerion.invoke('dex:find-page', '').catch(() => {});\n}\nfunction openPageFind() {\n  findTab = S.active;\n  findBox.hidden = false;\n  findQuery.focus();\n  findQuery.select();\n  if (findQuery.value) findPage();\n}\nfindQuery.addEventListener('input', () => {\n  clearTimeout(findTimer);\n  findTimer = setTimeout(() => findPage(), 120);\n});\nfindBox.addEventListener('keydown', e => {\n  if (e.key === 'Escape') { e.preventDefault(); hidePageFind(); }\n  if (e.key === 'Enter' && e.target === findQuery) { e.preventDefault(); findPage(e.shiftKey ? 'previous' : 'next'); }\n});\nfindBox.addEventListener('submit', e => { e.preventDefault(); findPage('next'); });\n$('#page-find-prev').onclick = () => findPage('previous');\n$('#page-find-close').onclick = () => hidePageFind();","refresh":"async function refresh() {\n  // A save or navigation can push newer state while this snapshot is in\n  // flight. Never repaint an old palette, tab or workspace over that push.\n  const atRequest = S, palette = window.DexShellAppearance.lastChange;\n  const latest = await window.dexerion.invoke('dex:get-state');\n  if (!latest || S !== atRequest) return;\n  const now = window.DexShellAppearance.lastChange;\n  S = now !== palette ? { ...latest, ui: { ...latest.ui, ...now } } : latest;\n  render(S);\n}","preload":"on: (ch, fn) => { ipcRenderer.on(ch, (_event, ...args) => fn(...args)); },","dexi":"  window.dexerion.on('dex:state', next => {\n    state = next;\n    if (state && state.account) accountChanged(state.account.id);\n    syncSiteContext(state);\n    if (state?.account && state.aiOpen && panel.hidden) setPanel(true);\n    // Ctrl+Shift+A, the toolbar button and the menu all toggle through main;\n    // this keeps the panel in step even when the close came from outside it.\n    if (state && state.aiOpen === false && !panel.hidden) setPanel(false);\n  });","pushState":"  function pushState(winId) {\n    const st = windows.get(winId); if (!st) return;\n    st.win.webContents.send('dex:state', serial(winId));\n  }","tabPatch":"  function tabPatch(winId, tabId, patch) {\n    const st = windows.get(winId); const t = st && st.tabs.get(tabId);\n    if (!t) return;\n    Object.assign(t, patch);\n    pushState(winId);\n  }"};
if(process.argv.length>2){
  assert.equal(process.argv.length,5,'optional argv order: stock.js folded-off.js folded-on.js');
  const fs=require('node:fs'), crypto=require('node:crypto');
  const expected=[
    ['stock', '89de4c2280f9e83ce6e2135892a39c33f13e4b1e', source.oldRegister, source.oldGuard],
    ['off', '6306e75a74736e9da355e8f22f83e24b237e982c', source.newRegister, source.newFind],
    ['on', '20d14283159f3ebe5733d9ccad2e3d74951ca04a', source.newRegister.replace('experimentalFoldFindState = false','experimentalFoldFindState = true'), source.newFind],
  ];
  expected.forEach(([mode,want,register,guard],i)=>{
    const raw=fs.readFileSync(process.argv[i+2]),sha=crypto.createHash('sha1').update(Buffer.from('blob '+raw.length+'\0')).update(raw).digest('hex');
    assert.equal(sha,want,mode+' whole-file blob');
    const text=raw.toString('utf8');new Function(text);
    for(const fragment of [register,guard,source.find,source.refresh])assert.equal(text.split(fragment).length,2,mode+' fixture fragment occurrence');
  });
}

function w(mode, role) {
  const scenarioCopies=[];
  const register=mode==='stock'?source.oldRegister:mode==='off'?source.newRegister:source.newRegister.replace('experimentalFoldFindState = false','experimentalFoldFindState = true');
  const guard=mode==='stock'?source.oldGuard:source.newFind;
  return new Function('EventEmitter','roles','structuredClone',[
    'const [source,role]=roles;',
    "\n    const bus=new EventEmitter(),events=[],calls=[],pending=[];\n    const metrics={callbacks:0,sends:0,marshalState:0};\n    let S=null, state, nextSnapshot, renderMode, throwClear=false, nextTimer=0, virtualMs=0;\n    const nodes=new Map(),pendingTimers=new Map();\n    const $=id=>{ if(!nodes.has(id))nodes.set(id,{\n      hidden:true,value:'',textContent:'',handlers:{},\n      addEventListener(name,fn){this.handlers[name]=fn;},\n      focus(){events.push(['focus',id]);},select(){events.push(['select',id]);}\n    });return nodes.get(id); };\n    const panel={hidden:true};\n    function commandStatus(msg){events.push(['status',msg]);}\n    function accountChanged(id){events.push(['dexi:account',id]);}\n    function syncSiteContext(next){events.push(['dexi:site',next?.active,next?.site]);}\n    function setPanel(show){panel.hidden=!show;events.push(['dexi:panel',show]);}\n    function render(s){\n      events.push(['render',s?.active]);\n      if(renderMode==='throw')throw Error('render sentinel');\n      if(renderMode==='mutate' && s)s.active='after-render-mutated';\n    }\n    const ipcRenderer=bus;\n    ",
    'const preloadBridge={'+source.preload+'};',
    "\n    const window={DexShellAppearance:{ lastChange:0 },dexerion:{\n      on(ch,fn){return preloadBridge.on(ch,(...args)=>{if(ch==='dex:state'){metrics.callbacks++;metrics.marshalState++;}\n        fn(...structuredClone(args));\n      });},\n      invoke(ch,...args){\n        calls.push([ch,...args]);\n        if(ch==='dex:get-state')return Promise.resolve(structuredClone(nextSnapshot));\n        if(ch==='dex:find-page' && args[0])return new Promise((resolve,reject)=>pending.push({resolve,reject,query:args[0],direction:args[1]}));\n        return Promise.resolve(null);\n      },\n    }};\n    function clearTimeout(id){\n      events.push(['clear',id]);\n      if(throwClear)throw Error('clear sentinel');\n      pendingTimers.delete(id);\n    }\n    function setTimeout(fn, ms){const token=++nextTimer;pendingTimers.set(token, {fn,due:virtualMs+ms});return token;}\n    function advance(ms){\n      const end=virtualMs+ms;\n      for(;;){let best=null;for(const [id,value] of pendingTimers){if(value.due<=end && (!best||value.due<best[1].due))best=[id,value];}\n        if(!best)break;virtualMs=best[1].due;pendingTimers.delete(best[0]);best[1].fn();}\n      virtualMs=end;\n    }\n    const windows=new Map([[role,{tabs:new Map([['a',{}],['b',{}]]),win:{webContents:{\n      send(ch,s){assertSafe(ch);metrics.sends++;bus.emit(ch,{},s);}\n    }}}]]);\n    function assertSafe(ch){if(ch!=='dex:state')throw Error('wrong channel');}\n    function serial(id){if(id!==role)throw Error('wrong owner');return nextSnapshot;}\n    ",
    source.refresh, source.pushState, source.tabPatch, register,
    "\n    function makeState(active,{aiOpen=false,account='fixture',site='local-fixture'}={}){return {active,account:{id:account},site,aiOpen,tabs:['a','b']};}\n    function emit(s){nextSnapshot=s;pushState(role);}\n    emit(makeState('a')); // private forced pre-Find registration Linux test\n    const emittedBeforeFind=metrics.callbacks;\n    ",
    source.find, guard, source.dexi,
    "\n    function take(){const v=events.splice(0),c=calls.splice(0);return {\n      events:v,calls:c, shellActive:S?.active,dexiActive:state?.active,dexiSite:state?.site,\n      findVisible:!findBox.hidden,findSeq,findTab,findRequest,count:findCount.textContent,\n      findQuery:findQuery.value,early:[...earlyFindResults.keys()],panelVisible:!panel.hidden,\n      pendingTimers:[...pendingTimers.keys()],\n    };}\n    function pub(active,options){emit(makeState(active,options));}\n    function finishAt(n,value){const p=pending[n];if(!p)throw Error('No such pending request');p.resolve(value);}\n    function rejectAt(n,err){const p=pending[n];if(!p)throw Error('No such pending request');p.reject(Error(err));}\n    function evt(key, shiftKey=false){findBox.handlers.keydown({key,shiftKey,target:findQuery,preventDefault(){events.push(['prevent',key]);}});}\n    function earlyResult(tabId, requestId, value, finalUpdate=true){bus.emit('dex:find-result',{}, {tabId,requestId,matches:value,activeMatchOrdinal:value?1:0,finalUpdate});}\n    function side(src){return {mainType:typeof pushState,callbackCount:bus.listenerCount('dex:state'),first:emittedBeforeFind, metrics:{...metrics}};}\n    return {pub, emit, take, open:openPageFind, find:findPage, hide:hidePageFind, selectQuery:(value)=>{findQuery.value=value;},\n       advance, key:evt, input:()=>findQuery.handlers.input(), earlyResult,finishAt,rejectAt,side,pending, refresh,\n       snapshot:(id,options)=>{nextSnapshot=makeState(id,options);},renderMode:(mode)=>{renderMode=mode;},\n       setClearThrow:(flag)=>{throwClear=flag;},\n       editTab:(id,p)=>{tabPatch(role,id,p);},\n    };\n    ",
  ].join('\n'))(EventEmitter, [source,role],structuredClone);
}
(async () => {
const cases=[];
const flush=async()=>{await Promise.resolve();await Promise.resolve();};
const pair=async (name,test)=>{
  const results=[];for(const mode of ['stock','off','on'])results.push(await test(w(mode,1),mode));
  assert.deepEqual(results[0],results[1],name+' OFF parity with stock');assert.deepEqual(results[0],results[2],name+' ON parity with stock');
  cases.push(name);
};
await pair('early original render occurs before Find is armed',async a=>{const r=a.take();assert.deepEqual(r.events,[['render','a']]);assert.equal(a.side().first,1);assert.equal(r.findVisible,false);return r;});
await pair('same tab publication preserves visible Find, timer and dexi visibility',async a=>{a.take();a.open();a.selectQuery('needle');a.input();a.pub('a',{aiOpen:true,site:'safe-fixture'});const b=a.take();assert.equal(b.findVisible,true);assert.equal(b.panelVisible,true);assert.equal(b.pendingTimers.length,1);assert.deepEqual(b.events.slice(0,2),[['focus','#page-find-query'],['select','#page-find-query']]);return b;});
await pair('switch invalidates timer and closes after render without explicit native stop',async a=>{a.take();a.open();a.input();a.take();a.pub('b');const b=a.take();assert.deepEqual(b.events,[['render','b'],['clear',1],['dexi:account','fixture'],['dexi:site','b','local-fixture']]);assert.equal(b.findVisible,false);assert.equal(b.pendingTimers.length,0);assert.equal(b.findSeq,1);assert.deepEqual(b.calls,[]);return b;});
await pair('mutating shell render cannot alter earlier active ID or Dexi input',async a=>{a.take();a.open();a.take();a.renderMode('mutate');a.pub('a',{account:'clone-spy',aiOpen:true});const b=a.take();assert.equal(b.shellActive,'after-render-mutated');assert.equal(b.dexiActive,'a');assert.equal(b.findVisible,true);return b;});
await pair('mutating render cannot hide a real active switch',async a=>{a.take();a.open();a.take();a.renderMode('mutate');a.pub('b');const b=a.take();assert.equal(b.shellActive,'after-render-mutated');assert.equal(b.dexiActive,'b');assert.equal(b.findVisible,false);return b;});
await pair('Node emitter render exception stops later Find and Dexi handlers',async a=>{a.take();a.open();a.take();a.renderMode('throw');assert.throws(()=>a.pub('b'),/render sentinel/);const b=a.take();assert.equal(b.shellActive,'b');assert.equal(b.dexiActive,undefined);assert.equal(b.findVisible,true);return b;});
await pair('Node emitter Find exception propagates after rendering and before Dexi',async a=>{a.take();a.open();a.take();a.setClearThrow(true);assert.throws(()=>a.pub('b'),/clear sentinel/);const b=a.take();assert.deepEqual(b.events,[['render','b'],['clear',undefined]]);assert.equal(b.dexiActive,undefined);assert.equal(b.findVisible,true);return b;});
await pair('refresh only repaints and does not trigger registered Find guard',async a=>{a.take();a.open();a.take();a.snapshot('b');await a.refresh();const b=a.take();assert.equal(b.shellActive,'b');assert.deepEqual(b.calls,[['dex:get-state']]);assert.equal(b.findVisible,true);return b;});
await pair('explicit Escape still requests clear on active native page once',async a=>{a.take();a.open();a.take();a.key('Escape');const b=a.take();assert.equal(b.findVisible,false);assert.deepEqual(b.calls,[['dex:find-page','']]);return b;});
await pair('hidden tab switch does not invalidate Find sequence again',async a=>{a.take();a.pub('b');a.pub('a');const b=a.take();assert.equal(b.findSeq,0);assert.equal(b.findVisible,false);assert.ok(!b.events.some(x=>x[0]==='clear'));return b;});
await pair('queued result cannot repaint Find after active switch',async a=>{a.take();a.open();a.selectQuery('needle');const old=a.find();a.earlyResult('a',4,2);assert.deepEqual(a.take().early,['a:4']);a.pub('b');a.finishAt(0,{tabId:'a',requestId:4});await old;a.earlyResult('a',4,2);const b=a.take();assert.equal(b.findVisible,false);assert.equal(b.count,'');assert.equal(b.findRequest,null);assert.deepEqual(b.early,[]);return b;});
await pair('newly active visible Find uses native request identity and early result',async a=>{a.take();a.open();a.selectQuery('needle');a.pub('b');a.open();a.earlyResult('b',75,3);a.finishAt(0,{tabId:'b',requestId:75});await flush();const b=a.take();assert.equal(b.count,'1 / 3');assert.equal(b.findRequest,'b:75');assert.equal(b.findTab,'b');assert.equal(b.findVisible,true);assert.deepEqual(b.calls,[['dex:find-page','needle','new']]);return b;});
await pair('normal Find dispatch preserves next and previous paging query',async a=>{a.take();a.open();a.selectQuery('needle');const first=a.find();a.finishAt(0,{tabId:'a',requestId:1});await first;const prev=a.find('previous');a.finishAt(1,{tabId:'a',requestId:2});await prev;const next=a.find('next');a.finishAt(2,{tabId:'a',requestId:3});await next;const b=a.take();assert.deepEqual(b.calls.map(c=>c[2]),['new','previous','next']);assert.equal(b.findRequest,'a:3');return b;});
await pair('native search invoke rejection surfaces unchanged status',async a=>{a.take();a.open();a.selectQuery('needle');const f=a.find();a.rejectAt(0,'native find failed');await f;const b=a.take();assert.ok(b.events.some(x=>x[0]==='status'&&x[1]==='native find failed'));assert.equal(b.findVisible,true);return b;});
await pair('separate normal windows do not cross-close Find',async(a,mode)=>{const b=w(mode,2);a.take();b.take();a.open();b.open();a.pub('b');const r=[a.take(),b.take()];assert.equal(r[0].findVisible,false);assert.equal(r[1].findVisible,true);return r;});

await pair('virtual time: typed Find waits through 119 ms and Enter pages a rendered result',async a=>{
  a.take();a.open();a.selectQuery('needle');a.input();a.advance(119);
  const before=a.take();assert.equal(before.pendingTimers.length,1);assert.deepEqual(before.calls,[]);
  a.advance(1);assert.deepEqual(a.pending.map(x=>[x.query,x.direction]),[['needle','new']]);
  a.finishAt(0,{tabId:'a',requestId:5});await flush();a.earlyResult('a',5,3);
  const rendered=a.take();assert.equal(rendered.count,'1 / 3');
  a.key('Enter');assert.equal(a.pending[1].direction,'next');a.finishAt(1,{tabId:'a',requestId:6});await flush();a.earlyResult('a',6,3);
  const after=a.take();assert.equal(after.pendingTimers.length,0);assert.equal(after.findVisible,true);assert.equal(after.findRequest,'a:6');
  return [before,rendered,after];
});
await pair('virtual time: repeated typing resets debounce to the most recent query',async a=>{
  a.take();a.open();a.selectQuery('first');a.input();a.advance(40);
  a.selectQuery('second');a.input();a.advance(119);
  assert.equal(a.pending.length,0);a.advance(1);
  assert.deepEqual(a.pending.map(x=>[x.query,x.direction]),[['second','new']]);
  a.finishAt(0,{tabId:'a',requestId:5});await flush();return a.take();
});
await pair('virtual time: tab switch before timer fires cancels old search and reopening starts on new tab',async a=>{
  a.take();a.open();a.selectQuery('needle');a.input();a.advance(80);a.pub('b');a.advance(200);
  const before=a.take();assert.equal(before.pendingTimers.length,0);assert.equal(before.findVisible,false);assert.equal(a.pending.length,0);
  a.open();assert.deepEqual(a.pending.map(x=>[x.query,x.direction]),[['needle','new']]);
  a.finishAt(0,{tabId:'b',requestId:9});await flush();a.earlyResult('b',9,4);
  const after=a.take();assert.equal(after.findTab,'b');assert.equal(after.count,'1 / 4');return [before,after];
});
await pair('virtual time: old result already in flight cannot overwrite Find reopened on the next tab',async a=>{
  a.take();a.open();a.selectQuery('needle');a.input();a.advance(120);
  assert.equal(a.pending.length,1);a.pub('b');a.open();assert.equal(a.pending.length,2);
  a.finishAt(0,{tabId:'a',requestId:8});await flush();a.earlyResult('a',8,12);
  const before=a.take();assert.equal(before.count,'');assert.equal(before.findRequest,null);
  a.finishAt(1,{tabId:'b',requestId:9});await flush();a.earlyResult('b',9,2);
  const after=a.take();assert.equal(after.count,'1 / 2');assert.equal(after.findRequest,'b:9');return [before,after];
});
const counts={};for(const mode of ['stock','off','on']){
 const a=w(mode,1),b=w(mode,2),prior=[a.side(),b.side()];
 for(let i=0;i<12;i++){a.editTab('a',{title:'a'+i});b.editTab('a',{title:'b'+i});}
 const after=[a.side(),b.side()];
 counts[mode]={mainSends:after.reduce((n,z,i)=>n+z.metrics.sends-prior[i].metrics.sends,0),
    modeledStateCallbackDeliveries:after.reduce((n,z,i)=>n+z.metrics.callbacks-prior[i].metrics.callbacks,0)};
}
assert.deepEqual(counts,{
 stock:{mainSends:24,modeledStateCallbackDeliveries:72},
 off:{mainSends:24,modeledStateCallbackDeliveries:72},
 on:{mainSends:24,modeledStateCallbackDeliveries:48},
});
console.log(JSON.stringify({pairedBehaviors:cases.length, testedArms:['stock','off','on'], namedCases:cases, countedCase:counts,node:process.version},null,2));
})().catch(e=>{console.error(e);process.exitCode=1;});
