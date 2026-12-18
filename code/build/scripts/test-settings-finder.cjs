'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {JSDOM}=require('jsdom');
const src=fs.readFileSync(path.join(__dirname,'../../code/assets/settings-finder.js'),'utf8');
const html=fs.readFileSync(path.join(__dirname,'../../code/src/renderer/pages/settings.html'),'utf8');
test('search filters the real sections without mutating values or turning hidden cards on', t => {
  const dom=new JSDOM(html,{runScripts:'outside-only'});t.after(()=>dom.window.close());const d=dom.window.document;
  const search=d.getElementById('settings-query'), hidden=d.getElementById('auto-update');
  assert(search && hidden);
  hidden.hidden=true;
  dom.window.scrollTo=()=>{};
  const select=d.getElementById('se'); select.value='bing';
  dom.window.eval(src);
  const query=q=>{search.value=q;search.dispatchEvent(new dom.window.Event('input'));};
  query('default search engine');
  assert.equal(select.closest('.dx-card').hasAttribute('data-settings-inactive'),false);
  assert.equal(hidden.hasAttribute('data-settings-inactive'),true);
  assert.equal(hidden.hidden,true);assert.equal(select.value,'bing');
  query('zz no matching setting');
  assert.match(d.getElementById('settings-search-status').textContent,/No settings match/);
  d.getElementById('settings-search-clear').click();
  assert.equal(search.value,'');
  assert.deepEqual([...d.querySelectorAll('.settings-cards > :not([data-settings-inactive])')].map(c=>c.id),['search']);
  assert.equal(hidden.hidden,true);
});

test('every category links to an existing Beta card; legacy URLs and nested anchors survive filtering', t => {
  const dom = new JSDOM(html,{url:'https://dexerion.example/settings?section=search-settings',runScripts:'outside-only'});
  t.after(()=>dom.window.close());
  const w=dom.window,d=w.document,scrolled=[];
  w.scrollTo=()=>scrolled.push('top');
  w.HTMLElement.prototype.scrollIntoView=function(){scrolled.push(this.id);};
  w.eval(src);
  const links=[...d.querySelectorAll('.settings-links a')],cards=[...d.querySelectorAll('.settings-cards > .dx-card')];
  assert.deepEqual(links.map(a=>a.hash.slice(1)),cards.map(c=>c.id));
  assert.equal(d.querySelector('.settings-links a[aria-current]').hash,'#search');
  assert.equal(scrolled.length,0);
  const query=d.getElementById('settings-query');
  query.value='memory saver';query.dispatchEvent(new w.Event('input'));
  assert.deepEqual(links.filter(a=>!a.hidden).map(a=>a.hash),['#performance']);
  w.location.hash='#search-shortcuts';w.dispatchEvent(new w.Event('hashchange'));
  assert.equal(query.value,'');
  assert.equal(scrolled.at(-1),'search-shortcuts');
  assert.equal(d.querySelector('.settings-links a[aria-current]').hash,'#search');
  w.location.hash='#assistant';w.dispatchEvent(new w.Event('hashchange'));
  assert.equal(d.querySelector('.settings-links a[aria-current=page]').hash,'#assistant');
  assert.equal(scrolled.at(-1),'top');
  assert.deepEqual(cards.filter(c=>!c.hasAttribute('data-settings-inactive')).map(c=>c.id),['assistant']);
  w.location.hash='#about';w.dispatchEvent(new w.Event('hashchange'));
  assert.deepEqual(cards.filter(c=>!c.hasAttribute('data-settings-inactive')).map(c=>c.id),['about']);
  w.location.hash='#search';w.dispatchEvent(new w.Event('hashchange'));
  assert.deepEqual(cards.filter(c=>!c.hasAttribute('data-settings-inactive')).map(c=>c.id),['search']);
  assert.equal(d.querySelector('#assistant h3').textContent,'Dexerion Assistant');
});

test('Finder status remains in the accessibility tree while idle and announces only changed text', async t=>{
  const dom=new JSDOM(html,{runScripts:'outside-only'});
  const w=dom.window,d=w.document;
  t.after(()=>w.close());
  w.scrollTo=()=>{};
  w.eval(src);
  const field=d.getElementById('settings-query'), status=d.getElementById('settings-search-status');
  const texts=[], observer=new w.MutationObserver(()=>texts.push(status.textContent));
  observer.observe(status,{childList:true});
  t.after(()=>observer.disconnect());
  const input=(value,isComposing=false)=>{
    field.value=value;field.dispatchEvent(new w.InputEvent('input',{isComposing}));
  };
  const settle=()=>new Promise(resolve=>setImmediate(resolve));
  assert.equal(status.getAttribute('role'),'status');
  assert.equal(w.getComputedStyle(status).display,'block');
  assert.equal(w.getComputedStyle(status).position,'absolute');
  assert.equal(status.getAttribute('aria-atomic'),'true');
  assert.equal(status.textContent,'');
  field.focus();input('qzx first miss');await settle();
  assert.deepEqual(texts,['No settings match. Try a different search.']);
  input('qzx second miss');await settle();
  assert.equal(texts.length,1);
  input('default search engine',true);await settle();
  assert.equal(texts.length,1);
  field.dispatchEvent(new w.CompositionEvent('compositionend'));await settle();
  assert.equal(texts.at(-1),'1 matching section');
  assert.equal(w.getComputedStyle(status).position,'static');
  field.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Escape'}));await settle();
  assert.equal(texts.at(-1),'');
  assert.equal(w.getComputedStyle(status).position,'absolute');
  assert.equal(d.activeElement,field);
  input('qzx new miss');await settle();
  assert.equal(texts.filter(x=>x.startsWith('No settings match')).length,2);
});

async function downloadRuleFixture(t) {
  const dom=new JSDOM(html,{url:'https://dexerion.example/settings#downloads',runScripts:'outside-only',pretendToBeVisual:true});
  const w=dom.window,d=w.document;
  t.after(()=>w.close());
  w.scrollTo=()=>{};
  const calls=[],pending=[];
  w.dexerion={invoke(channel,...args){
    if(channel==='dex:download-rule')return Promise.resolve({extension:'pdf',folder:'/owned-fixture/mail'});
    assert.ok(['dex:download-rule-choose','dex:download-rule-remove'].includes(channel));
    calls.push([channel,...args]);
    return new Promise((resolve,reject)=>pending.push({resolve,reject}));
  }};
  w.eval(src);
  // Windows can check out Settings HTML with CRLF.
  const initializer=html.match(/async function initDownloadRule\(\) \{[\s\S]*?\r?\n\}\r?\ninitDownloadRule\(\);/)?.[0];
  assert.ok(initializer,'expected inline Download Rule initializer');
  w.eval(initializer);
  const settle=()=>new Promise(resolve=>setImmediate(resolve));
  await settle();
  const byId=id=>d.getElementById(id);
  return {w,d,calls,pending,settle,choose:byId('download-rule-choose'),remove:byId('download-rule-remove'),
    input:byId('download-rule-ext'),finder:byId('settings-query'),status:byId('download-rule-status'),
    card:byId('downloads'),current:byId('download-rule-current')};
}

test('a slow Download Rule result never takes a newer Finder focus or a newer focus that has since blurred',async t=>{
  for (const [op,failed,blurred] of [['choose',false,false],['choose',true,true],['remove',false,false],['remove',true,true]]) {
    const f=await downloadRuleFixture(t);
    f.d.hasFocus=()=>true; // Chromium keeps document focus after the current element is detached or blurred.
    const start=f[op];
    start.focus();start.click();
    assert.equal(f.pending.length,1);
    assert.ok(f.input.disabled&&f.choose.disabled&&f.remove.disabled);
    f.finder.focus();f.finder.value='download';
    f.finder.dispatchEvent(new f.w.Event('input'));
    f.finder.setSelectionRange(3,3);
    if(blurred)f.finder.blur();
    if(failed)f.pending[0].reject(Error('Owned action failed'));
    else f.pending[0].resolve(op==='choose'?{extension:'pdf',folder:'/owned-fixture/reports'}:null);
    await f.settle();
    assert.equal(f.d.activeElement,blurred?f.d.body:f.finder);
    assert.equal(f.finder.value,'download');
    assert.equal(f.finder.selectionStart,3);
    assert.deepEqual(f.calls,op==='choose'?[['dex:download-rule-choose','pdf']]:[['dex:download-rule-remove']]);
    assert.equal(f.status.hasAttribute('data-error'),failed);
    assert.equal(f.input.disabled,false);
  }
});

test('the owned Download Rule action retains its original focus fallback on success, cancel, and error',async t=>{
  for (const [op,outcome] of [['choose','save'],['choose','cancel'],['choose','error'],['remove','save'],['remove','error']]) {
    const f=await downloadRuleFixture(t);
    let foreground=true;
    f.d.hasFocus=()=>foreground;
    if(op==='choose'&&outcome==='save'){
      f.input.focus();f.input.form.requestSubmit(f.choose);
    }else{f[op].focus();f[op].click();}
    assert.equal(f.pending.length,1);
    f.d.activeElement.blur();
    if(op==='choose'){
      foreground=false;f.w.dispatchEvent(new f.w.Event('blur'));
      foreground=true;f.w.dispatchEvent(new f.w.Event('focus'));
    }
    if(outcome==='error')f.pending[0].reject(Error('Owned action failed'));
    else f.pending[0].resolve(op==='choose'&&outcome==='save'?{extension:'pdf',folder:'/owned-fixture/reports'}:null);
    await f.settle();
    assert.equal(f.d.activeElement,op==='choose'?f.choose:outcome==='save'?f.input:f.remove);
    assert.equal(f.remove.hidden,op==='remove'&&outcome==='save');
    assert.equal(f.status.hasAttribute('data-error'),outcome==='error');
    assert.equal(f.status.textContent,outcome==='cancel'?'No change.':outcome==='error'?(op==='choose'?'Owned action failed':'Could not remove the download rule.'):
      op==='choose'?'Download rule saved.':'Download rule removed.');
    assert.equal(f.current.textContent,op==='choose'&&outcome==='save'?'.pdf → /owned-fixture/reports':
      op==='remove'&&outcome==='save'?'No file type rule set.':'.pdf → /owned-fixture/mail');
  }
});

test('Download Rule completion does not focus an inactive, re-entered, or background Settings view',async t=>{
  for (const caseName of ['inactive','away-and-back','hidden-tab','unfocused-choose','blurred-remove']) {
    const f=await downloadRuleFixture(t);
    let foreground=true,hidden=false;
    f.d.hasFocus=()=>foreground;
    Object.defineProperty(f.d,'hidden',{get:()=>hidden});
    const changed=caseName==='blurred-remove'?f.remove:f.choose;
    changed.focus();changed.click();
    // Model Chromium dropping the disabled control rather than JSDOM keeping it active.
    f.d.body.tabIndex=-1;f.d.body.focus();f.d.body.removeAttribute('tabindex');
    assert.equal(f.d.activeElement,f.d.body,caseName);
    if(caseName==='inactive'||caseName==='away-and-back'){
      f.w.location.hash='#appearance';f.w.dispatchEvent(new f.w.Event('hashchange'));
      assert.equal(f.card.hasAttribute('data-settings-inactive'),true);
      if(caseName==='away-and-back'){
        f.w.location.hash='#downloads';f.w.dispatchEvent(new f.w.Event('hashchange'));
        assert.equal(f.card.hasAttribute('data-settings-inactive'),false);
      }
    }else if(caseName==='hidden-tab'){
      hidden=true;f.d.dispatchEvent(new f.w.Event('visibilitychange'));
      hidden=false;f.d.dispatchEvent(new f.w.Event('visibilitychange'));
    }else{
      foreground=false;f.w.dispatchEvent(new f.w.Event('blur'));
      if(caseName==='blurred-remove')foreground=true;
    }
    f.pending[0].resolve(caseName==='blurred-remove'?null:{extension:'pdf',folder:'/owned-fixture/reports'});
    await f.settle();
    assert.equal(f.d.activeElement,f.d.body,caseName);
    foreground=true;f.w.dispatchEvent(new f.w.Event('focus'));
    assert.equal(f.d.activeElement,f.d.body,'no later window-focus callback may retake focus');
    assert.equal(f.choose.disabled,false);
    assert.equal(f.calls.length,1);
  }
});

test('Download Rule blocks only repeated activation keys on its own controls, not a new gesture',async t=>{
  const f=await downloadRuleFixture(t);
  const key=(target,key,repeat,isComposing=false)=>target.dispatchEvent(new f.w.KeyboardEvent('keydown',
    {key,repeat,isComposing,bubbles:true,cancelable:true}));
  for(const target of [f.choose,f.remove]){
    assert.equal(key(target,'Enter',true),false);
    assert.equal(key(target,' ',true),false);
    assert.equal(key(target,'Enter',false),true);
    assert.equal(key(target,' ',false),true);
  }
  assert.equal(key(f.input,'Enter',true),false,'a repeated Enter must not submit the form');
  assert.equal(key(f.input,'Enter',true,true),true,'leave composing text alone');
  assert.equal(key(f.input,' ',true),true,'Space in the text field is editing, not activation');
  assert.equal(key(f.input,'Backspace',true),true);
  assert.equal(key(f.finder,' ',true),true);
  assert.deepEqual(f.calls,[]);
  f.choose.focus();f.choose.click();
  assert.deepEqual(f.calls,[['dex:download-rule-choose','pdf']]);
  f.pending[0].resolve(null);await f.settle();
  assert.equal(f.status.textContent,'No change.');
});

test('Settings memory labels refresh with compact reads at mount, every 10 seconds and after saves, then stop on rejection',async t=>{
  const dom=new JSDOM(html,{url:'https://dexerion.example/settings#performance',runScripts:'outside-only'});
  const w=dom.window,d=w.document,byId=id=>d.getElementById(id);
  t.after(()=>w.close());
  t.mock.timers.enable({apis:['setTimeout','setInterval']});
  Object.assign(w,{setTimeout,clearTimeout,setInterval,clearInterval});
  let nativeFrames=true,frameId=0;
  const frames=new Map();
  w.requestAnimationFrame=fn=>{frames.set(++frameId,fn);return frameId;};
  w.cancelAnimationFrame=id=>frames.delete(id);
  const presentFrame=()=>{
    if(!nativeFrames)return;
    const pending=[...frames.values()];
    frames.clear();
    for(const fn of pending)fn(0);
  };
  w.scrollTo=()=>{};

  const settings={searchEngine:'google',theme:'light',accent:'#1f6f6b',memorySaver:true,memoryCapMB:1536};
  const startup=new Map([
    ['dex:download-rule',null],['dex:release-info',null],['dex:update-status',{supported:false}],
    ['dex:logins',[]],['dex:default-status',{supported:false}],['dex:ai-status',{hasKey:false}],['dex:ai-memory-list',[]],
  ]);
  const reads=[],saves=[],unexpected=[];
  let settingsReads=0;
  w.dexerion={on(){},invoke(channel,...args){
    if(channel==='dex:memory')return new Promise((resolve,reject)=>reads.push({args,resolve,reject}));
    if(channel==='dex:settings') { settingsReads++;return Promise.resolve({...settings}); }
    if(channel==='dex:settings-save')return new Promise((resolve,reject)=>{
      const patch=structuredClone(args[0]);
      saves.push({patch,resolve:()=>resolve({...Object.assign(settings,patch)}),reject});
    });
    if(startup.has(channel))return Promise.resolve(startup.get(channel));
    unexpected.push(channel);
    return Promise.reject(Error('Unexpected fixture IPC: '+channel));
  }};

  const labels=()=>[byId('memstat').textContent,byId('memline').textContent];
  const settle=()=>new Promise(resolve=>setImmediate(resolve));
  const tick=async ms=>{t.mock.timers.tick(ms);presentFrame();await settle();};
  const show=async (workingSetMB,processes,capMB,asleep,saverOn,line)=>{
    reads.at(-1).resolve({workingSetMB,processes,capMB,asleep,saverOn});
    await settle();
    assert.deepEqual(labels(),['Using ~'+workingSetMB+' MB across '+processes+' processes',line]);
  };
  const setCap=value=>{
    byId('memcap').value=value;byId('memcap').dispatchEvent(new w.Event('change',{bubbles:true}));
  };

  // Run the actual Settings entry point, not an extracted poller or test copy.
  w.eval(src);
  for(const script of d.querySelectorAll('script:not([src])'))w.eval(script.textContent);
  await settle();
  assert.equal(d.querySelector('.settings-links a[aria-current=page]').hash,'#performance');
  assert.deepEqual(labels(),['Measuring memory…','Measuring…']);
  assert.equal(settingsReads,1);
  assert.equal(reads.length,1,'opening the page reads once immediately');
  await show(1535,5,1536,1,true,'Using 1535 MB of 1.5 GB — 1 tab asleep');
  await tick(9999);
  assert.equal(reads.length,1);
  await tick(1);
  assert.equal(reads.length,2);
  await show(1600,11,1536,0,true,
    'Using 1.6 GB of 1.5 GB — 0 tabs asleep · This cap is below what Dexerion needs — try a higher value.');

  await tick(100);
  setCap('1024');
  assert.deepEqual(saves.map(x=>x.patch),[{memoryCapMB:1024}]);
  assert.equal(reads.length,2,'cap refresh waits for its save');
  saves[0].resolve();await settle();
  assert.equal(reads.length,3);
  await show(1800,10,1024,2,true,'Using 1.8 GB of 1024 MB — 2 tabs asleep');

  await tick(100);
  byId('memsaver').click();
  assert.deepEqual(saves[1]?.patch,{memorySaver:false});
  assert.equal(reads.length,3,'Memory Saver refresh waits for its save');
  saves[1].resolve();await settle();
  assert.equal(reads.length,4);
  await show(1536,8,1024,2,false,'Using 1.5 GB — Memory Saver is off');

  await tick(100);
  setCap('2048');
  assert.deepEqual(saves[2]?.patch,{memoryCapMB:2048});
  assert.equal(reads.length,4,'a pending save does not preempt the measurement');
  saves[2].reject(Error('Owned write refused'));await settle();
  assert.equal(reads.length,5,'an explicit refresh uses the committed settings even after a save error');
  assert.equal(settingsReads,2);
  assert.equal(byId('memcap').value,'1024');
  assert.equal(byId('saved').textContent,'Owned write refused');
  await show(1420,6,1024,0,false,'Using 1420 MB — Memory Saver is off');

  w.location.hash='#about';w.dispatchEvent(new w.Event('hashchange'));
  assert.equal(d.querySelector('.settings-links a[aria-current=page]').hash,'#about');
  const last=labels();
  await tick(9699);
  assert.equal(reads.length,5,'manual refreshes do not move the next scheduled tick');
  await tick(1);
  assert.equal(reads.length,6);
  reads[5].resolve(null);await settle();
  assert.deepEqual(labels(),last,'an absent snapshot leaves the latest visible text intact');
  // Electron's detached child can still report visible. Only the frame
  // scheduler (not a mocked visibility flag) distinguishes this interval.
  nativeFrames=false;
  Object.defineProperty(d,'visibilityState',{configurable:true,value:'visible'});
  for(let i=0;i<3;i++) await tick(10000);
  assert.equal(reads.length,6,'no hidden periodic IPC even with stale-visible DOM');
  assert.equal(frames.size,1,'only one deferred render, with no timer rearm while hidden');
  nativeFrames=true;
  presentFrame();await settle();
  assert.equal(reads.length,7,'returning to Settings samples once without catching up');
  nativeFrames=false;
  await tick(10000);
  assert.equal(frames.size,1);
  reads[6].reject(Error('Owned view closed'));await settle();
  assert.equal(frames.size,0,'a rejection cancels even a pending hidden frame');
  nativeFrames=true;
  await tick(30000);
  assert.equal(reads.length,7,'a rejected snapshot stops subsequent scheduled calls');
  assert.deepEqual(labels(),last);
  assert.equal(saves.length,3);
  assert.deepEqual(unexpected,[]);
  assert.deepEqual(reads.map(x=>x.args),Array.from({length:7},()=>['summary']),
    'every Settings read opts in to the compact wire result, never full details');
  assert.equal(byId('memsaver').getAttribute('aria-label'),'Memory Saver','both checkbox states have the same name');
  assert.equal(byId('memsaver').checked,false);
  byId('memsaver').checked=true;
  assert.equal(byId('memsaver').getAttribute('aria-label'),'Memory Saver');
});

function memoryCapInitializationFixture(t){
  const w=new JSDOM(html,{url:'https://settings.invalid/settings#performance',runScripts:'outside-only',
    pretendToBeVisual:true}).window;
  t.after(()=>w.close());
  const d=w.document,cap=d.getElementById('memcap'),card=d.getElementById('performance');
  const initial=Promise.withResolvers(),handled=[],writes=[];
  let store={searchEngine:'google',theme:'light',accent:'#1f6f6b',memorySaver:true,memoryCapMB:1536};
  const settle=()=>new Promise(resolve=>setImmediate(resolve));
  w.scrollTo=()=>{};
  w.dexerion={on(){},async invoke(channel,patch){
    if(channel==='dex:settings')return initial.promise;
    if(channel==='dex:settings-save'){
      writes.push(structuredClone(patch));
      store={...store,...patch};
      return {...store};
    }
    if(channel==='dex:memory')return {workingSetMB:1024,processes:4,capMB:store.memoryCapMB,asleep:1,saverOn:true};
    return ({'dex:download-rule':null,'dex:release-info':null,'dex:update-status':{supported:false},
      'dex:logins':[],'dex:default-status':{supported:false},'dex:ai-status':{hasKey:false},'dex:ai-memory-list':[]})[channel]??null;
  }};
  w.eval(src);
  for(const script of d.querySelectorAll('script:not([src])')){
    const result=w.eval(script.textContent);
    // The Settings document's pre-existing init failure aborts its async
    // startup. Own that rejection in the fixture rather than hide it globally.
    if(typeof result?.then==='function')handled.push(result.catch(error=>error.message));
  }
  return {cap,card,writes,handled,initial,settle,profile:()=>({...store}),choose(value){
    if(cap.disabled)return false;
    cap.value=value;
    cap.dispatchEvent(new w.Event('input',{bubbles:true}));
    cap.dispatchEvent(new w.Event('change',{bubbles:true}));
    return true;
  }};
}
test('visible Memory Cap does not advertise an action before its save handler is ready',async t=>{
  const f=memoryCapInitializationFixture(t);
  await f.settle();
  assert.equal(f.card.hasAttribute('data-settings-inactive'),false);
  const before={disabled:f.cap.disabled,hasSaveHandler:typeof f.cap.onchange==='function',accepted:f.choose('3072')};
  assert.deepEqual(f.writes,[]);
  f.initial.resolve(f.profile());
  await f.settle();
  assert.equal(f.cap.disabled,false);
  assert.equal(typeof f.cap.onchange,'function');
  assert.equal(f.cap.value,'1536');
  assert.equal(f.choose('3072'),true);
  await f.settle();
  assert.deepEqual(f.writes,[{memoryCapMB:3072}]);
  assert.equal(f.cap.value,'3072');
  assert.deepEqual(before,{disabled:true,hasSaveHandler:false,accepted:false});
});
test('failed Settings initialization leaves Memory Cap disabled; a fresh load can save it',async t=>{
  const broken=memoryCapInitializationFixture(t);
  broken.initial.reject(Error('Fixture Settings unavailable'));
  assert.deepEqual(await Promise.all(broken.handled),['Fixture Settings unavailable']);
  assert.equal(broken.cap.disabled,true);
  assert.equal(broken.choose('3072'),false);
  assert.deepEqual(broken.writes,[]);

  const reloaded=memoryCapInitializationFixture(t);
  reloaded.initial.resolve(reloaded.profile());
  await reloaded.settle();
  assert.equal(reloaded.cap.disabled,false);
  assert.equal(reloaded.cap.value,'1536');
  assert.equal(reloaded.choose('3072'),true);
  await reloaded.settle();
  assert.deepEqual(reloaded.writes,[{memoryCapMB:3072}]);
});

// Search engine selector in concurrent Settings documents.
const tick=require('node:timers/promises').setImmediate;
function engineFixture(t){
  const store={searchEngine:'google',downloadDir:'/fixture/old'}, writes=[];
  function open(){
    const w=new JSDOM(html,{url:'https://settings.invalid/',pretendToBeVisual:true,runScripts:'outside-only'}).window;
    t.after(()=>w.close());
    const d=w.document, se=d.getElementById('se'), saved=d.getElementById('saved'), dl=d.getElementById('dl');
    let focus=false,hidden=false;
    d.hasFocus=()=>focus;
    Object.defineProperty(d,'hidden',{get:()=>hidden});
    const reads=[],saves=[],folderSaves=[];
    w.dexerion={on(){},async invoke(k,patch){
      if(k==='dex:settings'){
        const request=Promise.withResolvers();
        reads.push(request);
        return request.promise;
      }
      if(k==='dex:settings-save'){
        if('showBookmarksBar' in patch)return {...store,...patch};
        if('downloadDir' in patch){
          const request=Promise.withResolvers();
          folderSaves.push({...request,commit(){store.downloadDir=patch.downloadDir;request.resolve({...store});}});
          return request.promise;
        }
        assert.deepEqual(Object.keys(patch),['searchEngine']);
        const request=Promise.withResolvers();
        saves.push({...request,commit(){
          store.searchEngine=patch.searchEngine;
          writes.push(store.searchEngine);
          request.resolve({...store});
        }});
        return request.promise;
      }
      return ({'dex:logins':[],'dex:default-status':{supported:false},'dex:ai-status':{hasKey:false},'dex:ai-memory-list':[],'dex:update-status':{supported:false},'dex:memory':new Promise(()=>{})})[k]??null;
    }};
    for(const script of d.querySelectorAll('script:not([src])'))w.eval(script.textContent);
    return {se,dl,saved,reads,saves,folderSaves,close:()=>w.close(),
      async reply(index=-1,value=store.searchEngine,downloadDir=store.downloadDir){reads.at(index).resolve({searchEngine:value,downloadDir});await tick();},
      typeFolder(value){dl.value=value;dl.dispatchEvent(new w.Event('input'));},
      saveFolder(){dl.dispatchEvent(new w.Event('change'));},
      focus(value=true){focus=value;w.dispatchEvent(new w.Event(value?'focus':'blur'));},
      visible(value){hidden=!value;d.dispatchEvent(new w.Event('visibilitychange'));},
      page(value){w.dispatchEvent(new w.Event(value?'pageshow':'pagehide'));},
      select(value){se.value=value;se.dispatchEvent(new w.Event('change'));},
      async commit(value){this.select(value);saves.at(-1).commit();await tick();}
    };
  }
  return {store,writes,open};
}
test('two windows, rapid peer commits, no background or duplicate reads, reopen',async t=>{
  const f=engineFixture(t),a=f.open(),b=f.open();
  await a.reply();await b.reply();
  await a.commit('bing');await a.commit('duckduckgo');
  b.visible(false);b.focus();b.focus(false);b.visible(true);b.visible(true);
  assert.equal(b.reads.length,1);
  b.focus();b.visible(true);b.focus();await b.reply();b.focus();
  assert.equal(b.reads.length,2);
  assert.equal(b.se.value,'duckduckgo');assert.equal(b.saved.textContent,'');
  b.close();a.close();const c=f.open();await c.reply();
  assert.equal(c.se.value,'duckduckgo');assert.deepEqual(f.writes,['bing','duckduckgo']);
});
test('reversed visits, delayed mount and pagehide cannot replay an older value',async t=>{
  const b=engineFixture(t).open();
  b.focus();b.focus(false);b.focus();assert.equal(b.reads.length,1);
  await b.reply(0,'google');await b.reply(1,'duckduckgo');assert.equal(b.se.value,'duckduckgo');
  b.focus(false);b.focus();b.page(false);await b.reply(2,'google');
  assert.equal(b.se.value,'duckduckgo');
  b.focus();assert.equal(b.reads.length,3);b.page(true);await b.reply(3,'bing');
  assert.equal(b.se.value,'bing');assert.equal(b.saves.length,0);
});
test('local pending edit retires stale reads and coalesces activation until settled',async t=>{
  const f=engineFixture(t),a=f.open(),b=f.open();await a.reply();await b.reply();
  b.focus();b.select('bing');b.focus(false);b.focus();b.focus();
  await b.reply(1,'google');assert.equal(b.se.value,'bing');assert.equal(b.reads.length,2);
  b.saves[0].commit();await a.commit('duckduckgo');await tick();
  assert.equal(b.reads.length,3);assert.equal(b.saved.textContent,'Saved');
  await b.reply();assert.equal(b.se.value,'duckduckgo');assert.equal(b.saved.textContent,'Saved');
  assert.deepEqual(f.writes,['bing','duckduckgo']);
});
test('failed recovery read restores peer commit and preserves error through refresh',async t=>{
  const f=engineFixture(t),a=f.open(),b=f.open();await a.reply();await b.reply();
  await a.commit('bing');b.focus();await b.reply();
  b.select('google');b.saves[0].reject(Error('Could not save'));await tick();
  b.focus(false);b.focus();assert.equal(b.reads.length,3);
  b.reads[2].reject(Error('unavailable'));await tick();
  assert.equal(b.se.value,'bing');assert.equal(b.saved.textContent,'Could not save');
  await b.reply();assert.equal(b.saved.textContent,'Could not save');assert.deepEqual(f.writes,['bing']);
});
test('superseded recovery and save replies cannot replace current feedback or selection',async t=>{
  const f=engineFixture(t),b=f.open();await b.reply();b.focus();await b.reply();
  b.select('bing');b.saves[0].reject(Error('obsolete'));await tick();
  await b.commit('duckduckgo');await b.reply(2,'google');
  assert.equal(b.se.value,'duckduckgo');assert.equal(b.saved.textContent,'Saved');
  b.select('bing');b.select('google');b.saves[3].reject(Error('current'));await tick();
  assert.equal(b.reads.length,3);b.saves[2].resolve({searchEngine:'bing'});await tick();
  await b.reply(3,'duckduckgo');
  assert.equal(b.se.value,'duckduckgo');assert.equal(b.saved.textContent,'current');
});
test('page restoration ignores feedback from a retired save and reads the committed engine',async t=>{
  const f=engineFixture(t),b=f.open();await b.reply();b.focus();await b.reply();
  b.select('bing');b.page(false);b.page(true);b.saves[0].commit();await tick();
  assert.equal(b.saved.textContent,'');assert.equal(b.reads.length,3);
  await b.reply();assert.equal(b.se.value,'bing');
});
test('failed activation read is silent and another profile remains independent',async t=>{
  const f=engineFixture(t),other=engineFixture(t),a=f.open(),b=other.open();await a.reply();await b.reply();
  await a.commit('bing');b.focus();b.reads[1].reject(Error('offline'));await tick();
  b.focus();assert.equal(b.reads.length,2);assert.equal(b.saved.textContent,'');
  b.focus(false);b.focus();await b.reply();assert.equal(b.se.value,'google');
  assert.deepEqual(other.writes,[]);
});
test('100 returns while stalled keep one request and at most one foreground catch-up',async t=>{
  const f=engineFixture(t),b=f.open();await b.reply();b.focus();
  for(let i=0;i<100;i++){b.focus(false);b.focus();b.visible(true);b.focus();}
  assert.equal(b.reads.length,2);
  await b.reply(1,'bing');assert.equal(b.se.value,'google');assert.equal(b.reads.length,3);
  await b.reply(2,'duckduckgo');assert.equal(b.se.value,'duckduckgo');
  b.focus(false);b.focus();b.focus(false);b.focus();b.visible(false);
  await b.reply(3,'google');assert.equal(b.reads.length,4);assert.equal(b.se.value,'duckduckgo');
  assert.deepEqual(f.writes,[]);
});
test('older committed Bing reply remains available after newer failure and unavailable read',async t=>{
  const f=engineFixture(t),b=f.open();await b.reply();b.focus();await b.reply();
  b.select('bing');f.store.searchEngine='bing';b.select('duckduckgo');
  b.saves[1].reject(Error('Could not save'));await tick();
  for(let i=0;i<100;i++){b.focus(false);b.focus();}
  assert.equal(b.reads.length,2);assert.equal(b.saved.textContent,'Could not save');
  b.saves[0].resolve({...f.store});await tick();
  assert.equal(b.reads.length,3);b.reads[2].reject(Error('unavailable'));await tick();
  assert.equal(b.se.value,'bing');assert.equal(b.saved.textContent,'Could not save');
  assert.equal(b.saves.length,2);
});
test('newest success survives old accepted reply or rejection',async t=>{
  for(const reject of [false,true]){
    const b=engineFixture(t).open();await b.reply();
    b.select('bing');await b.commit('duckduckgo');
    if(reject)b.saves[0].reject(Error('old'));else b.saves[0].resolve({searchEngine:'bing'});
    await tick();assert.equal(b.se.value,'duckduckgo');assert.equal(b.saved.textContent,'Saved');
    assert.equal(b.reads.length,1);
  }
});
test('bookmarks bar owns its message during both delayed save and error recovery',async t=>{
  for(const timing of ['pending','recovering','success']){
    const b=engineFixture(t).open();await b.reply();b.focus();await b.reply();b.select('bing');
    if(timing==='recovering'){b.saves[0].reject(Error('old'));await tick();}
    const bar=b.se.ownerDocument.getElementById('bar');bar.click();await tick();
    assert.equal(b.saved.textContent,'Saved');assert.equal(bar.checked,true);
    const timer=b.saved._x;
    if(timing==='pending')b.saves[0].reject(Error('late'));
    if(timing==='success')b.saves[0].commit();
    await tick();
    if(timing!=='success')await b.reply(2,'google');
    assert.equal(b.saved.textContent,'Saved');assert.equal(b.saved._x,timer);
    assert.equal(b.se.value,timing==='success'?'bing':'google');
    assert.equal(b.saves.length,1);
  }
});
test('closed or hidden pages do not start recovery or catch-up',async t=>{
  for(const close of [false,true]){
    const b=engineFixture(t).open();await b.reply();b.focus();await b.reply();
    b.select('bing');b.focus(false);b.focus();b.visible(false);
    if(close){b.page(false);b.close();}
    b.saves[0].reject(Error('unavailable'));await tick();assert.equal(b.reads.length,2);
    if(!close){
      b.visible(true);assert.equal(b.reads.length,3);assert.equal(b.se.value,'google');
      b.reads[2].reject(Error('unavailable'));await tick();
      assert.equal(b.se.value,'google');assert.equal(b.saved.textContent,'');
    }
  }
});
test('peer commits during uninterrupted focus are sampled on next return only',async t=>{
  const f=engineFixture(t),a=f.open(),b=f.open();await a.reply();await b.reply();
  b.focus();await a.commit('bing');await b.reply(1,'google');
  for(let i=0;i<100;i++){b.focus();b.visible(true);}
  assert.equal(b.reads.length,2);assert.equal(b.se.value,'google');
  b.focus(false);b.focus();await b.reply();assert.equal(b.se.value,'bing');
  assert.equal(b.reads.length,3);assert.deepEqual(f.writes,['bing']);
});

test('Download location shares the existing foreground pull without disturbing an active draft',async t=>{
  const f=engineFixture(t),a=f.open(),b=f.open();
  await a.reply();await b.reply();
  a.typeFolder('/fixture/new');a.saveFolder();a.folderSaves[0].commit();await tick();
  b.focus();await b.reply();
  assert.equal(b.dl.value,'/fixture/new');
  assert.equal(b.reads.length,2);
  b.focus(false);b.focus();b.dl.focus();
  b.typeFolder('/fixture/draft');
  await b.reply(-1,'bing','/fixture/elsewhere');
  assert.equal(b.dl.value,'/fixture/draft');
  assert.equal(b.se.value,'bing');
  assert.equal(b.folderSaves.length,0);
});

test('Download location ignores a stale foreground response across a local save',async t=>{
  const f=engineFixture(t),a=f.open();await a.reply();
  a.focus();
  a.typeFolder('/fixture/local');a.saveFolder();a.folderSaves[0].commit();await tick();
  await a.reply(-1,'google','/fixture/stale');
  assert.equal(a.dl.value,'/fixture/local');
  a.focus(false);a.focus();await a.reply(-1,'google','/fixture/later');
  assert.equal(a.dl.value,'/fixture/later');
  assert.equal(a.reads.length,3);
});

test('a pending folder recovery never repaints text typed after the save started',async t=>{
  const f=engineFixture(t),a=f.open();await a.reply();a.focus();
  a.typeFolder('/fixture/rejected');a.saveFolder();
  a.typeFolder('/fixture/new-draft');
  a.folderSaves[0].reject(Error('Fictional rejected write'));
  await tick();
  assert.equal(a.reads.length,3);
  await a.reply(2,'google','/fixture/committed');
  assert.equal(a.dl.value,'/fixture/new-draft');
  await a.reply(1,'bing','/fixture/stale');
  assert.equal(a.dl.value,'/fixture/new-draft');
  assert.equal(a.se.value,'bing');
});

test('a focus read begun while a folder save is pending never owns the folder display',async t=>{
  const f=engineFixture(t),a=f.open();await a.reply();
  a.typeFolder('/fixture/local');a.saveFolder();
  a.focus();
  a.folderSaves[0].commit();await tick();
  await a.reply(-1,'bing','/fixture/stale');
  assert.equal(a.dl.value,'/fixture/local');
  assert.equal(a.se.value,'bing');
  assert.equal(a.reads.length,2);
});

test('the focus read leaves an untouched but focused folder field alone',async t=>{
  const f=engineFixture(t),a=f.open();await a.reply();
  a.focus();a.dl.focus();
  await a.reply(-1,'bing','/fixture/elsewhere');
  assert.equal(a.dl.value,'/fixture/old');
  assert.equal(a.se.value,'bing');
  a.dl.blur();a.focus(false);a.focus();
  await a.reply(-1,'bing','/fixture/elsewhere');
  assert.equal(a.dl.value,'/fixture/elsewhere');
});
