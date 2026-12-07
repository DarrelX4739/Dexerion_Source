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
