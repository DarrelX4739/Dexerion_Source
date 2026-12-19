'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {JSDOM}=require('jsdom');
const sessions=require('../../code/src/main/saved-sessions');
const closed=require('../../code/src/main/recently-closed');
const flush=()=>new Promise(resolve=>setImmediate(resolve));
async function page(t,name,invoke,state={ui:{}}) {
  const dir=path.resolve(__dirname,'../../code');
  const dom=new JSDOM(fs.readFileSync(path.join(dir,'src/renderer/pages',name+'.html'),'utf8'),
    {url:'dexerion://'+name,runScripts:'outside-only',pretendToBeVisual:true});
  t.after(()=>dom.window.close());
  const {document}=dom.window;
  const listeners=new Map();
  document.sendFixtureEvent=(name,...args)=>listeners.get(name)?.(...args);
  dom.window.dexerion={invoke:(channel,...args)=>channel==='dex:get-state'?Promise.resolve(state):invoke(channel,...args),
    on:(name,handler)=>listeners.set(name,handler)};
  dom.window.eval(fs.readFileSync(path.join(dir,'assets/page-theme.js'),'utf8'));
  if(name==='newtab')dom.window.eval(fs.readFileSync(path.join(dir,'assets/quotes.js'),'utf8'));
  if(name==='files')dom.window.eval(fs.readFileSync(path.join(dir,'assets/ai-artifacts.js'),'utf8'));
  for(const script of document.querySelectorAll('script:not([src])'))dom.window.eval(script.textContent);
  await flush();
  return document;
}
async function accountCreateFixture(t) {
  const accounts=[{id:'default',name:'Fixture profile',color:'#1f6f6b'}],calls=[],notices=[];
  const d=await page(t,'accounts',async(channel,data)=>{
    if(channel==='dex:account-list')return {accounts:accounts.map(a=>({...a})),defaultAccountId:'default'};
    if(channel==='dex:notice'){notices.push(data);return;}
    assert.equal(channel,'dex:account-create');
    return new Promise((resolve,reject)=>calls.push({data,reject,accept(){
      const row={id:'new-'+accounts.length,name:data.name,email:data.email,color:'#1f6f6b'};
      accounts.push(row);resolve({...row});
    }}));
  });
  const button=d.getElementById('add');
  const fields=['nm','em','gm'].map(id=>d.getElementById(id));
  const type=values=>values.forEach((value,i)=>{
    fields[i].value=value;
    fields[i].dispatchEvent(new d.defaultView.InputEvent('input',{bubbles:true}));
  });
  const key=(key,repeat)=>button.dispatchEvent(new d.defaultView.KeyboardEvent('keydown',
    {key,repeat,bubbles:true,cancelable:true}));
  const draft=()=>fields.map(field=>field.value);
  return {d,button,fields,type,key,draft,calls,notices,accounts};
}

test('Accounts Create ignores held and concurrent requests and never erases a later three-field draft',async t=>{
  const f=await accountCreateFixture(t);
  const first=['  First fixture  ',' first@example.test ',' '];
  const newer=['Later fixture','later@example.test','later-google@example.test'];
  f.type(first);
  f.button.focus();f.button.click();
  assert.equal(f.key('Enter',true),false);
  assert.equal(f.key(' ',true),false);
  f.type(newer);f.fields[2].focus();f.button.click();
  assert.equal(f.calls.length,1);
  assert.deepEqual({...f.calls[0].data},{name:'First fixture',email:'first@example.test',googleEmail:''});
  f.calls[0].accept();await flush();
  assert.equal(f.accounts.length,2);
  assert.equal(f.d.querySelectorAll('#list .acct').length,2);
  assert.deepEqual(f.draft(),newer);
  assert.equal(f.d.activeElement,f.fields[2]);
  assert.equal(f.key('Enter',false),true);
  f.button.click();
  assert.deepEqual({...f.calls[1].data},{name:newer[0],email:newer[1],googleEmail:newer[2]});
  f.calls[1].accept();await flush();
  assert.deepEqual(f.draft(),['','','']);
  assert.equal(f.accounts.length,3);
});

test('Accounts Create keeps the validated draft on failure and permits a separate retry with the normal default',async t=>{
  const f=await accountCreateFixture(t);
  const invalid=['','optional@example.test','not a Google address'];
  f.type(invalid);f.button.click();
  assert.equal(f.calls[0].data.name,'Account');
  f.calls[0].reject(Error('Enter a valid Google email.'));await flush();
  assert.deepEqual(f.notices,['Enter a valid Google email.']);
  assert.deepEqual(f.draft(),invalid);
  assert.equal(f.accounts.length,1);
  f.type(['','optional@example.test','']);
  f.button.click();
  f.calls[1].accept();await flush();
  assert.equal(f.accounts[1].name,'Account');
  assert.deepEqual(f.draft(),['','','']);
});

for(const scenario of ['empty','failed refresh','reappears','later input','search','blur','window blur',
  'hidden document','hidden search','throw active','throw hasFocus','throw focus','focus getter',
  'late search','missing hasFocus','missing focus','visible','newer row','success']){
  test('Recently Closed Reopen latest respects '+scenario,async t=>{
    const rows=['a','b'].map(id=>({id,title:'Same',url:'https://fixture.test/same',closedAt:1700000000000}));
    const survivor=['visible','newer row','success'].includes(scenario);
    const calls=[],write=Promise.withResolvers(),refresh=Promise.withResolvers();
    const d=await page(t,'recently-closed',(...args)=>{
      calls.push(args);
      if(args[0]==='dex:recently-closed-list')return calls.length===1?rows.slice(0,survivor?2:1):refresh.promise;
      return write.promise;
    });
    const latest=d.querySelector('#reopen-latest'),q=d.querySelector('#q'),list=d.querySelector('#list');
    const newer=()=>list.querySelector('[data-entry-id="b"] [data-action="remove"]');
    latest.focus();
    for(const key of ['Enter',' '])assert.equal(latest.dispatchEvent(new d.defaultView.KeyboardEvent(
      'keydown',{key,repeat:true,bubbles:true,cancelable:true})),false);
    latest.click();latest.click();
    if(scenario==='search')q.focus();
    if(scenario==='newer row')newer().focus();
    const fail=()=>{throw Error('optional focus API');};
    const focus=q.focus.bind(q);
    let attempts=0;
    q.focus=()=>{attempts++;if(scenario==='throw focus')fail();focus();};
    if(scenario==='focus getter')Object.defineProperty(q,'focus',{get:fail});
    if(scenario==='missing focus')q.focus=undefined;
    const replace=list.replaceChildren.bind(list);
    list.replaceChildren=(...nodes)=>{
      replace(...nodes);
      if(scenario==='late search')focus();
      if(scenario==='missing hasFocus')d.hasFocus=undefined;
      if(scenario==='blur'){d.hasFocus=()=>true;latest.blur();}
      if(scenario==='window blur')d.hasFocus=()=>false;
      if(scenario==='hidden document')Object.defineProperty(d,'hidden',{configurable:true,value:true});
      if(scenario==='hidden search')q.hidden=true;
      if(scenario==='throw active')Object.defineProperty(d,'activeElement',{configurable:true,get:fail});
      if(scenario==='throw hasFocus')d.hasFocus=fail;
    };
    const success=scenario==='success';
    write.resolve(success?{ok:true}:{reason:'stale'});
    await flush();
    if(scenario==='throw active')delete d.activeElement;
    const fallback=['empty','failed refresh','reappears','later input'].includes(scenario);
    const expected=()=>fallback||['search','late search'].includes(scenario)?q:scenario==='newer row'?newer():
      scenario==='blur'?d.body:latest;
    assert.equal(latest.hidden,!survivor);
    assert.equal(list.querySelector('[data-entry-id="a"]'),null);
    assert.equal(d.activeElement,expected());
    const attempted=Number(fallback||scenario==='throw focus');
    assert.equal(attempts,attempted);
    const read=['dex:recently-closed-list'];
    assert.deepEqual(calls,[read,['dex:recently-closed-restore','a'],...(success?[]:[read])]);
    if(!success){
      assert.equal(latest.getAttribute('aria-disabled'),'true');
      latest.click();
      if(scenario==='later input'){
        q.value='different';
        q.dispatchEvent(new d.defaultView.Event('input'));
        d.querySelector('#clear-search').focus();
      }
      if(scenario==='failed refresh')refresh.reject(Error('offline'));
      else refresh.resolve(survivor||scenario==='reappears'||scenario==='later input'||
        scenario.startsWith('throw')||scenario==='focus getter'?rows.slice(1):[]);
      await flush();
      if(scenario==='throw active')delete d.activeElement;
      assert.equal(Boolean(d.querySelector('#error button')),scenario==='failed refresh');
      const shown=survivor||scenario==='reappears'||scenario.startsWith('throw')||scenario==='focus getter';
      assert.equal(latest.hidden,!shown);
      assert.equal(Boolean(newer()),shown);
      assert.equal(q.value,scenario==='later input'?'different':'');
      assert.equal(d.activeElement,scenario==='later input'?d.querySelector('#clear-search'):expected());
      assert.equal(attempts,attempted);
      assert.deepEqual(calls,[read,['dex:recently-closed-restore','a'],read]);
    }
    assert.equal(latest.hasAttribute('aria-disabled'),false);
    assert.equal(d.querySelector('#message').dataset.error,String(!success));
    assert.equal(d.querySelector('#message').textContent,success?'Tab reopened.':'That closed tab is no longer available.');
  });
}

// Simulate a synchronous focus drop as part of hiding the button. jsdom
// normally leaves it active, so exercise the same stale replies both ways.
for(const drop of [false,true]){
  for(const scenario of ['refresh','failed refresh','selection','selection then blur','window blur',
    'hidden search','restored','inspection failure','focus getter moves','reentrant input','hidden getter',
    'listener failure','setter failure','pre-hide inspection']){
    test('Recently Closed stale Latest '+(drop?'drops':'retains')+' focus during hide, '+scenario,async t=>{
      const calls=[],refresh=Promise.withResolvers();
      const row={id:'one',title:'Fiction',url:'https://fixture.test/story',closedAt:1700000000000};
      const d=await page(t,'recently-closed',(...args)=>{
        calls.push(args);
        if(args[0]==='dex:recently-closed-list')return calls.length===1?[row]:refresh.promise;
        return {reason:'stale'};
      });
      const latest=d.querySelector('#reopen-latest'),q=d.querySelector('#q');
      d.hasFocus=()=>true; // The document remains active even when focus drops to body.
      const other=d.body.appendChild(d.createElement('button'));
      const focus=q.focus.bind(q);
      let attempts=0,transition=false;
      q.focus=()=>{attempts++;focus();};
      if(scenario==='focus getter moves'){
        const attempt=q.focus;
        Object.defineProperty(q,'focus',{get(){other.focus();return attempt;}});
      }
      const fail=()=>{throw Error('transition unavailable');};
      if(scenario==='listener failure'){
        const listen=d.addEventListener.bind(d);
        d.addEventListener=(type,...args)=>type==='focusin'?fail():listen(type,...args);
      }
      if(scenario==='pre-hide inspection')latest.closest=fail;
      const hidden=Object.getOwnPropertyDescriptor(d.defaultView.HTMLElement.prototype,'hidden');
      Object.defineProperty(latest,'hidden',{configurable:true,get(){
        if(transition&&scenario==='hidden getter')throw Error('optional observation');
        return hidden.get.call(this);
      },set(value){
        // jsdom ignores blur() on an already hidden button.
        if(value&&!transition&&drop&&d.activeElement===this)this.blur();
        if(scenario==='setter failure'&&value){transition=true;fail();}
        hidden.set.call(this,value);
        if(!value||transition)return;
        transition=true;
        if(scenario==='selection'||scenario==='selection then blur')other.focus();
        if(scenario==='selection then blur')other.blur();
        if(scenario==='window blur')d.defaultView.dispatchEvent(new d.defaultView.Event('blur'));
        if(scenario==='hidden search')q.hidden=true;
        if(scenario==='restored')hidden.set.call(this,false);
        if(scenario==='inspection failure')d.hasFocus=()=>{throw Error('optional observation');};
        if(scenario==='reentrant input'){
          q.value='new query';
          q.dispatchEvent(new d.defaultView.Event('input'));
        }
      }});
      latest.focus();latest.click();
      await flush();
      delete latest.hidden;
      const recover=scenario==='refresh'||scenario==='failed refresh';
      const expected=recover?q:['selection','focus getter moves'].includes(scenario)?other:
        drop||scenario==='selection then blur'?d.body:latest;
      assert.ok(transition);
      if(scenario!=='restored')assert.equal(latest.hidden,true);
      assert.equal(d.querySelector('#empty').hidden,false);
      assert.equal(d.activeElement,expected);
      assert.equal(attempts,Number(recover));
      other.focus();
      if(scenario==='failed refresh')refresh.reject(Error('offline'));
      else refresh.resolve([{...row,id:'two'}]);
      await flush();
      assert.equal(d.activeElement,other);
      assert.equal(attempts,Number(recover));
      assert.equal(q.value,scenario==='reentrant input'?'new query':'');
      assert.equal(latest.hidden,scenario==='failed refresh'||scenario==='reentrant input');
      assert.equal(latest.hasAttribute('aria-disabled'),false);
      assert.equal(d.querySelector('#message').textContent,'That closed tab is no longer available.');
      assert.deepEqual(calls,[['dex:recently-closed-list'],['dex:recently-closed-restore','one'],
        ['dex:recently-closed-list']]);
    });
  }
}

async function pendingClosedRemoval(t) {
  const ids=['a','b"] #opaque','c'];
  const rows=ids.map(id=>({id,title:'Same',url:'https://fixture.test/same',closedAt:1700000000000}));
  const calls=[],write=Promise.withResolvers(),refresh=Promise.withResolvers();
  const d=await page(t,'recently-closed',(...args)=>{
    calls.push(args);
    if(args[0]==='dex:recently-closed-list')return calls.length===1?rows:refresh.promise;
    return write.promise;
  });
  const q=d.querySelector('#q'),list=d.querySelector('#list');
  const button=(i,action='restore')=>Array.from(list.querySelectorAll('[data-entry-id]'))
    .find(row=>row.dataset.entryId===ids[i])?.querySelector('[data-action="'+action+'"]');
  q.value='Same';
  q.dispatchEvent(new d.defaultView.Event('input'));
  const start=button(0,'remove');
  start.focus();start.click();start.click();
  const check=(message,reads=1)=>{
    assert.equal(d.querySelector('#message').textContent,message);
    assert.equal(q.value,'Same');
    assert.deepEqual(calls,[['dex:recently-closed-list'],['dex:recently-closed-remove','a'],
      ...(reads===2?[['dex:recently-closed-list']]:[])]);
    assert.equal(list.querySelector('[aria-disabled=true]'),null);
  };
  return {d,q,list,button,rows,write,refresh,check};
}

for(const scenario of ['owned','owned throw','throw inspection','throw focus','no window focus']){
  test('Recently Closed stale recovery survives '+scenario,async t=>{
    const {d,q,list,button,rows,write,refresh,check}=await pendingClosedRemoval(t);
    const fail=()=>{throw Error('focus unavailable');};
    if(!scenario.startsWith('owned'))button(1).focus();
    if(scenario==='owned throw')q.focus=fail;
    if(scenario==='throw inspection')button(1).closest=fail;
    if(scenario==='no window focus')d.hasFocus=()=>false;
    if(scenario==='throw focus'){
      const replace=list.replaceChildren.bind(list);
      list.replaceChildren=(...nodes)=>{replace(...nodes);button(1).focus=fail;};
    }
    write.resolve({reason:'stale'});
    await flush();
    assert.equal(button(0),undefined);
    refresh.resolve([rows[1]]);
    await flush();
    check('That closed tab is no longer available.',2);
    assert.equal(button(2),undefined);
    assert.ok(button(1));
    assert.equal(d.activeElement,scenario==='owned'?q:d.body);
  });
}

for(const action of ['restore','remove']){
  for(const stale of [false,true]){
    test('Recently Closed keeps exact '+action+' across '+(stale?'stale and refresh':'success'),async t=>{
      const {d,button,rows,write,refresh,check}=await pendingClosedRemoval(t);
      button(1,action).focus();
      write.resolve(stale?{ok:false,reason:'stale'}:{ok:true});
      await flush();
      assert.equal(button(0),undefined);
      assert.equal(d.activeElement,button(1,action));
      if(stale){
        assert.equal(button(1,action).getAttribute('aria-disabled'),'true');
        button(1,action).click();
        refresh.resolve([rows[2],rows[1]]);
        await flush();
        assert.equal(d.activeElement,button(1,action));
      }
      const repeat=new d.defaultView.KeyboardEvent('keydown',{key:'Enter',repeat:true,bubbles:true,cancelable:true});
      assert.equal(d.activeElement.dispatchEvent(repeat),false);
      check(stale?'That closed tab is no longer available.':'Removed from Recently Closed.',stale?2:1);
    });
  }
}

for(const choice of ['search','another row','gone','filtered','refresh failed']){
  test('Recently Closed stale reread respects '+choice,async t=>{
    const {d,q,button,rows,write,refresh,check}=await pendingClosedRemoval(t);
    button(1).focus();
    write.resolve({reason:'stale'});
    await flush();
    const target=choice==='search'?q:button(2,'remove');
    target.focus();
    if(choice==='refresh failed')refresh.reject(Error('offline'));
    else refresh.resolve([rows[1],...(choice==='gone'?[]:[choice==='filtered'?
      {...rows[2],title:'Other',url:'https://fixture.test/other'}:rows[2]])]);
    await flush();
    check('That closed tab is no longer available.',2);
    assert.equal(d.activeElement,choice==='search'?q:button(2,'remove')||d.body);
    if(choice==='refresh failed')assert.match(d.querySelector('#error').textContent,/unavailable/);
  });
}

for(const outcome of ['failed','rejected']){
  test('Recently Closed '+outcome+' write leaves the surviving control intact',async t=>{
    const {d,button,write,check}=await pendingClosedRemoval(t);
    const old=button(1);
    old.focus();
    if(outcome==='failed')write.resolve({ok:false});
    else write.reject(Error('offline'));
    await flush();
    check('The entry could not be removed.');
    assert.ok(button(0));
    assert.equal(button(1),old);
    assert.equal(d.activeElement,old);
  });
}

for(const scenario of ['owned','search','late search','owned late search','late row','blur','hidden','inert','disabled','removed',
  'clone','source clone','different action','missing focus','throw focus','throw active','throw hasFocus',
  'missing hasFocus','throw inspection','owned throw']){
  test('Recently Closed repaint guards '+scenario,async t=>{
    const {d,q,list,button,write,check}=await pendingClosedRemoval(t);
    const fail=()=>{throw Error('optional focus API');};
    if(scenario==='search')q.focus();
    else if(!scenario.startsWith('owned')){
      if(scenario==='source clone')button(1).replaceWith(button(1).cloneNode(true));
      button(1).focus();
    }
    if(scenario==='throw active')Object.defineProperty(d,'activeElement',{configurable:true,get:fail});
    if(scenario==='throw hasFocus')d.hasFocus=fail;
    if(scenario==='missing hasFocus')d.hasFocus=undefined;
    const replace=list.replaceChildren.bind(list);
    let attempts=0;
    list.replaceChildren=(...nodes)=>{
      replace(...nodes);
      const next=button(1);
      if(scenario.endsWith('late search'))q.focus();
      if(scenario==='late row')button(2).focus();
      if(scenario==='blur')d.hasFocus=()=>false;
      if(scenario==='hidden')next.closest('li').hidden=true;
      if(scenario==='inert')next.parentNode.setAttribute('inert','');
      if(scenario==='disabled')next.disabled=true;
      if(scenario==='removed')next.remove();
      if(scenario==='clone')next.replaceWith(next.cloneNode(true));
      if(scenario==='different action')next.dataset.action='remove';
      if(scenario==='throw inspection')next.closest=fail;
      if(scenario==='missing focus')next.focus=undefined;
      if(scenario==='throw focus')next.focus=fail;
      if(scenario==='owned throw')button(1,'remove').focus=fail;
      if(['hidden','inert','disabled','removed','clone','different action','blur'].includes(scenario))
        next.focus=()=>attempts++;
    };
    write.resolve({ok:true});
    await flush();
    check('Removed from Recently Closed.');
    assert.equal(button(0),undefined);
    assert.equal(attempts,0);
    if(scenario==='throw active')delete d.activeElement;
    assert.equal(d.activeElement,scenario==='owned'?button(1,'remove'):
      scenario.includes('search')?q:scenario==='late row'?button(2):d.body);
  });
}

test('shipped Recently Closed page distinguishes repeated exact long URLs, removes one, and restores the other',async t=>{
  const url='https://journal.test/notes#'+'z'.repeat(8500);
  let rows=closed.appendClosedTab([], {url,title:'<strong>Journal</strong>'});
  rows=closed.appendClosedTab(rows,rows[0]);
  const [old,latest]=rows;const opened=[];
  const d=await page(t,'recently-closed',async(channel,id)=>{
    if(channel==='dex:recently-closed-list')return closed.recentWebTabs(rows);
    if(!['dex:recently-closed-remove','dex:recently-closed-restore'].includes(channel))throw Error(channel);
    const selected=closed.removeClosedWebTab(rows,id);if(!selected.entry)return {ok:false,reason:'stale'};
    if(channel.endsWith('restore'))opened.push(selected.entry.url);
    rows=selected.entries;return {ok:true};
  });
  const row=id=>d.querySelector('[data-entry-id="'+id+'"]');
  assert.equal(d.querySelectorAll('[data-entry-id]').length,2);
  assert.equal(row(latest.id).querySelector('.recent-url').textContent,url);
  assert.equal(row(latest.id).querySelector('.recent-title').textContent,'<strong>Journal</strong>');
  assert.equal(row(latest.id).querySelector('.recent-title strong'),null);
  row(old.id).querySelector('[data-action="remove"]').click();await flush();
  assert.equal(row(old.id),null);assert.equal(rows.length,1);
  row(latest.id).querySelector('[data-action="restore"]').click();await flush();
  assert.deepEqual(opened,[url]);assert.equal(d.querySelectorAll('[data-entry-id]').length,0);
});
test('shipped Sessions page submits, inspects, opens and confirms removal of a snapshot',async t=>{
  let rows=[],confirmed=false;const opened=[];
  const tab={url:'https://example.test/path',title:'<img>Reader'};
  const d=await page(t,'sessions',async(channel,...args)=>{
    switch(channel) {
      case 'dex:sessions-list': return {ok:true,sessions:sessions.list(rows)};
      case 'dex:sessions-save': {
        const r=sessions.save(rows,{name:args[0],tabs:[tab],activeIndex:0});rows=r.sessions;return {ok:r.ok,id:r.session.id,session:r.session};
      }
      case 'dex:sessions-detail': return {ok:true,session:sessions.detail(rows,args[0])};
      case 'dex:sessions-restore': opened.push(sessions.restore(rows,args[0]));return {ok:true};
      case 'dex:confirm': return confirmed;
      case 'dex:sessions-remove': rows=sessions.remove(rows,args[0]).sessions;return {ok:true};
      default: throw Error(channel);
    }
  });
  d.getElementById('save-window').click();
  d.getElementById('session-name').value='Current workspace';
  d.getElementById('save-session').requestSubmit();await flush();
  assert.equal(rows.length,1);assert.match(d.querySelector('.session-toggle').textContent,/Current workspace/);
  d.querySelector('.session-toggle').click();await flush();
  assert.equal(d.querySelector('.snapshot-title').textContent,'<img>Reader');
  assert.equal(d.querySelector('.snapshot-title img'),null);
  const find=name=>[...d.querySelectorAll('.session-actions button')].find(b=>b.textContent===name);
  find('Open in new window').click();await flush();assert.deepEqual(opened,[{tabs:[tab],activeIndex:0}]);
  find('Remove').click();await flush();assert.equal(rows.length,1);
  confirmed=true;find('Remove').click();await flush();assert.deepEqual(rows,[]);
  assert.equal(d.querySelector('.session-toggle'),null);
});
async function savedSessionRefreshFixture(t, {existing = false} = {}) {
  const tab = {url:'https://example.test/owned-session',title:'Fixture tab'};
  let rows = existing ? sessions.save([],{name:'Existing workspace',tabs:[tab],activeIndex:0}).sessions : [];
  const reads = [], opened = [], writes = [], pendingWrites = [];
  let initial = true, failName, failCode, holdName;
  const d = await page(t,'sessions',async (channel,arg) => {
    if(channel==='dex:sessions-list') {
      const snapshot = {ok:true,sessions:sessions.list(rows)};
      if(initial) { initial=false; return snapshot; }
      return new Promise((resolve,reject)=>reads.push({snapshot,resolve,reject}));
    }
    if(channel==='dex:sessions-save') {
      writes.push(arg);
      if(arg===holdName)return new Promise(resolve=>pendingWrites.push({name:arg,resolve}));
      if(arg===failName)return {ok:false,code:failCode};
      const result = sessions.save(rows,{name:arg,tabs:[tab],activeIndex:0});
      assert.equal(result.ok,true);
      rows=result.sessions;
      return {ok:true,id:result.session.id,session:result.session};
    }
    if(channel==='dex:sessions-detail')return {ok:true,session:sessions.detail(rows,arg)};
    if(channel==='dex:sessions-restore') {
      opened.push(sessions.restore(rows,arg));
      return {ok:true};
    }
    throw Error(channel);
  });
  const $ = id => d.getElementById(id);
  return {d,$,tab,reads,writes,opened,pendingWrites, rows:()=>rows,
    fail(name,code='io'){failName=name;failCode=code;},
    hold(name){holdName=name;},
    async save(name){
      const form=$('save-session');
      if(form.hidden)$('save-window').click();
      $('session-name').value=name;
      form.requestSubmit();
      await flush();
    },
    feedback:()=>$('session-feedback').textContent,
    names:()=>[...d.querySelectorAll('.session-name')].map(row=>row.textContent),
  };
}

test('Saved Sessions keeps the newer confirmed Save when an earlier shelf refresh resolves last', async t => {
  const f=await savedSessionRefreshFixture(t);
  await f.save('First'); await f.save('Second');
  assert.equal(f.reads.length,2);
  f.reads[1].resolve(f.reads[1].snapshot); await flush();
  assert.equal(f.feedback(),'Session saved.');
  assert.deepEqual(f.names().sort(),['First','Second']);
  f.reads[0].resolve(f.reads[0].snapshot); await flush();
  assert.deepEqual(f.writes,['First','Second']);
  assert.deepEqual(f.rows().map(row=>row.name).sort(),['First','Second']);
  assert.deepEqual(f.names().sort(),['First','Second']);
  assert.equal(f.feedback(),'Session saved.');
  assert.equal(f.$('retry-list').hidden,true);
});

test('Saved Sessions keeps the current failed Save and draft when an earlier confirmed Save refresh returns', async t => {
  const f=await savedSessionRefreshFixture(t);
  await f.save('First'); f.fail('Second'); await f.save('Second');
  assert.equal(f.$('session-feedback').textContent,'');
  assert.equal(f.$('session-error-message').textContent,'Dexerion could not update saved sessions.');
  assert.equal(f.$('session-name').value,'Second');
  f.reads[0].resolve(f.reads[0].snapshot); await flush();
  assert.equal(f.feedback(),'');
  assert.equal(f.$('session-error-message').textContent,'Dexerion could not update saved sessions.');
  assert.equal(f.$('session-name').value,'Second');
  assert.deepEqual(f.rows().map(row=>row.name),['First']);
  assert.deepEqual(f.names(),['First']);
});

test('Saved Sessions keeps a newer successful Open message and still lists an earlier confirmed Save',async t=>{
  const f=await savedSessionRefreshFixture(t,{existing:true});
  await f.save('First');
  f.d.querySelector('.session-toggle').click(); await flush();
  const open=[...f.d.querySelectorAll('.session-actions button')].find(button=>button.textContent==='Open in new window');
  open.click(); await flush();
  assert.deepEqual(f.opened,[{tabs:[f.tab],activeIndex:0}]);
  assert.equal(f.feedback(),'Session opened in a new window.');
  f.reads[0].resolve(f.reads[0].snapshot); await flush();
  assert.equal(f.feedback(),'Session opened in a new window.');
  assert.deepEqual(f.names().sort(),['Existing workspace','First']);
});

test('Saved Sessions preserves equivalent keyboard row focus through an earlier Save shelf repaint',async t=>{
  const f=await savedSessionRefreshFixture(t,{existing:true});
  await f.save('First');
  const prior=f.d.querySelector('.session-toggle');
  prior.focus(); prior.click(); await flush();
  const open=[...f.d.querySelectorAll('.session-actions button')].find(button=>button.textContent==='Open in new window');
  open.click(); await flush();
  assert.equal(f.feedback(),'Session opened in a new window.');
  assert.equal(f.d.activeElement,prior);
  assert.equal(f.d.hasFocus(),true);
  f.reads[0].resolve(f.reads[0].snapshot); await flush();
  const replacement=[...f.d.querySelectorAll('.session-toggle')].find(row=>row.textContent.includes('Existing workspace'));
  assert.ok(replacement);
  assert.notEqual(replacement,prior);
  assert.equal(prior.isConnected,false);
  assert.equal(f.d.activeElement,replacement);
  assert.equal(f.feedback(),'Session opened in a new window.');
});

test('Saved Sessions keeps a newer Open message while offering Retry for the still-current failed list',async t=>{
  const f=await savedSessionRefreshFixture(t,{existing:true});
  await f.save('First');
  f.d.querySelector('.session-toggle').click(); await flush();
  const open=[...f.d.querySelectorAll('.session-actions button')].find(button=>button.textContent==='Open in new window');
  open.click(); await flush();
  f.reads[0].reject(Error('fixture list read refused')); await flush();
  assert.equal(f.feedback(),'Session opened in a new window.');
  assert.equal(f.$('session-error').hidden,false);
  assert.equal(f.$('session-error-message').textContent,'Saved sessions could not be loaded.');
  assert.equal(f.$('retry-list').hidden,false);
  assert.equal(open.isConnected,true);
  f.$('retry-list').click();
  assert.equal(f.reads.length,2);
  f.reads[1].resolve(f.reads[1].snapshot); await flush();
  assert.deepEqual(f.names().sort(),['Existing workspace','First']);
  assert.equal(f.$('retry-list').hidden,true);
});

test('Saved Sessions does not replace a newer Save error with an older list failure result', async t=>{
  const f=await savedSessionRefreshFixture(t);
  await f.save('First'); f.fail('Second','no-web-tabs'); await f.save('Second');
  const error='There are no eligible websites in this workspace to save.';
  assert.equal(f.$('session-error-message').textContent,error);
  f.reads[0].resolve({ok:false,code:'io'}); await flush();
  assert.equal(f.feedback(),'');
  assert.equal(f.$('session-error-message').textContent,error);
  assert.equal(f.$('retry-list').hidden,false);
  assert.equal(f.$('session-name').value,'Second');
  f.$('retry-list').click();
  assert.equal(f.reads.length,2);
  f.reads[1].resolve(f.reads[1].snapshot); await flush();
  assert.deepEqual(f.names(),['First']);
  assert.equal(f.$('session-name').value,'Second');
  assert.equal(f.$('retry-list').hidden,true);
});

test('Saved Sessions ignores a rejected list read already superseded by a newer Save refresh',async t=>{
  const f=await savedSessionRefreshFixture(t);
  await f.save('First'); await f.save('Second');
  f.reads[1].resolve(f.reads[1].snapshot); await flush();
  f.reads[0].reject(Error('fixture outdated list failed')); await flush();
  assert.equal(f.feedback(),'Session saved.');
  assert.equal(f.$('session-error').hidden,true);
  assert.equal(f.$('retry-list').hidden,true);
  assert.deepEqual(f.names().sort(),['First','Second']);
});

test('Saved Sessions offers Retry after a failed current list read despite a later read-only Inspect', async t=>{
  const f=await savedSessionRefreshFixture(t,{existing:true});
  await f.save('First');
  const existing=f.d.querySelector('.session-toggle');
  existing.click(); await flush();
  assert.equal(existing.getAttribute('aria-expanded'),'true');
  assert.ok(f.d.querySelector('.session-actions'));
  f.reads[0].reject(Error('fixture list failed')); await flush();
  assert.equal(existing.getAttribute('aria-expanded'),'true');
  assert.ok(f.d.querySelector('.session-actions'));
  assert.equal(f.$('retry-list').hidden,false);
  assert.equal(f.$('session-error-message').textContent,'Saved sessions could not be loaded.');
  assert.equal(f.feedback(),'');
  f.$('retry-list').click();
  assert.equal(f.reads.length,2);
  f.reads[1].resolve(f.reads[1].snapshot); await flush();
  assert.deepEqual(f.names().sort(),['Existing workspace','First']);
  assert.equal(f.$('retry-list').hidden,true);
});

for (const readOutcome of ['rejection','failed result']) {
  test('Saved Sessions keeps genuine list Retry when its '+readOutcome+' precedes a newer Save failure', async t=>{
    const f=await savedSessionRefreshFixture(t);
    await f.save('First');
    f.hold('Second'); await f.save('Second');
    assert.deepEqual(f.pendingWrites.map(write=>write.name),['Second']);
    const read=f.reads[0];
    if(readOutcome==='rejection')read.reject(Error('fixture read refused'));
    else read.resolve({ok:false,code:'io'});
    await flush();
    assert.equal(f.$('retry-list').hidden,false);
    const listError=f.$('session-error-message').textContent;
    f.pendingWrites[0].resolve({ok:false,code:'capacity'}); await flush();
    assert.match(f.$('session-error-message').textContent,/already has 24 saved sessions/);
    assert.equal(f.$('retry-list').hidden,false);
    assert.equal(f.$('session-name').value,'Second');
    assert.equal(f.feedback(),'');
    assert.deepEqual(f.names(),[]);

    // Another explicit action clears the stale capacity error, not the real list failure.
    f.hold('Third'); await f.save('Third');
    assert.equal(f.$('session-error-message').textContent,listError);
    assert.equal(f.$('retry-list').hidden,false);
    f.pendingWrites[1].resolve({ok:false,code:'no-web-tabs'}); await flush();
    assert.match(f.$('session-error-message').textContent,/no eligible websites/);
    assert.equal(f.$('retry-list').hidden,false);
    f.$('retry-list').click();
    assert.equal(f.$('retry-list').hidden,true);
    assert.equal(f.reads.length,2);
    f.reads[1].resolve(f.reads[1].snapshot); await flush();
    assert.deepEqual(f.names(),['First']);
    assert.equal(f.$('session-name').value,'Third');
    assert.equal(f.$('retry-list').hidden,true);
    assert.equal(f.$('session-error').hidden,true);
  });
}

test('Saved Sessions still offers list Retry if its current confirmed Save cannot refresh', async t=>{
  const f=await savedSessionRefreshFixture(t);
  await f.save('First');
  f.reads[0].resolve({ok:false,code:'io'}); await flush();
  assert.deepEqual(f.rows().map(row=>row.name),['First']);
  assert.equal(f.feedback(),'Session saved. Retry to refresh the list.');
  assert.equal(f.$('retry-list').hidden,false);
  f.$('retry-list').click();
  assert.equal(f.reads.length,2);
  f.reads[1].resolve(f.reads[1].snapshot); await flush();
  assert.deepEqual(f.names(),['First']);
  assert.equal(f.$('retry-list').hidden,true);
});
async function filesSearchFixture(t,{deferInventory=false}={}) {
  const harbour={title:'Harbour report',kind:'report',chatId:'one',index:0,version:1};
  const robotics={title:'Robotics site',kind:'site',chatId:'two',index:1,version:1};
  const requests=[],openedChats=[],openedReports=[];
  let completeInventory;
  const d=await page(t,'files',async(channel,arg,second)=>{
    if(channel==='dex:ai-reports-list')return deferInventory
      ? new Promise(resolve=>completeInventory=()=>resolve([harbour,robotics])) : [harbour,robotics];
    if(channel==='dex:ai-chats-list')return [{id:'one',title:'Harbour briefing',messageCount:2},{id:'two',title:'Robotics chat',messageCount:3}];
    if(channel==='dex:ai-artifacts-search'){
      assert.equal(arg.limit,30);
      return new Promise((resolve,reject)=>requests.push({term:arg.q,resolve,reject}));
    }
    if(channel==='dex:ai-open-chat'){openedChats.push(arg);return true;}
    if(channel==='dex:new-tab'){openedReports.push([arg,second]);return true;}
    throw Error(channel);
  });
  let serial=0, scheduled=new Map();
  const w=d.defaultView, q=d.getElementById('q');
  // Advance only the existing 180 ms debounce by hand; reply order is
  // independent of the timer, including before another request is sent.
  w.setTimeout=(callback,delay)=>{
    assert.equal(delay,180);
    scheduled.set(++serial,callback);
    return serial;
  };
  w.clearTimeout=id=>scheduled.delete(id);
  return {d,q,requests,harbour,robotics,openedChats,openedReports,
    type(term){q.value=term;q.dispatchEvent(new w.InputEvent('input',{bubbles:true}));},
    async releaseInventory(){assert.ok(completeInventory);completeInventory();await flush();},
    async debounce(){
      assert.equal(scheduled.size,1);
      const callback=scheduled.values().next().value;
      scheduled=new Map();
      callback();
      await flush();
    },
    titles(section='reports'){return [...d.querySelectorAll('#'+section+' .dx-item b')].map(b=>b.textContent);},
  };
}
test('Files invalidates the old artifact response during the new query debounce',async t=>{
  const f=await filesSearchFixture(t);
  f.q.focus();
  f.type('harbour');await f.debounce();
  f.type('robotics');
  assert.deepEqual(f.requests.map(r=>r.term),['harbour'],'the newer request has not started');
  f.requests[0].resolve([{...f.harbour,snippet:'old result'}]);await flush();
  assert.deepEqual(f.titles(),[],'a stale success cannot appear under the new text');
  assert.deepEqual(f.titles('chats'),['Robotics chat']);
  assert.equal(f.d.activeElement,f.q);
  await f.debounce();
  assert.deepEqual(f.requests.map(r=>r.term),['harbour','robotics']);
  f.requests[1].resolve([{...f.robotics,snippet:'index hit'}]);await flush();
  assert.deepEqual(f.titles(),['Robotics site']);
  assert.match(f.d.getElementById('reports').textContent,/index hit/);
});
test('Files keeps only the newest artifact hits or failure across clear, duplicate text and late completion',async t=>{
  const f=await filesSearchFixture(t);
  f.type('harbour');await f.debounce();
  f.type('');
  f.requests[0].resolve([{...f.harbour,snippet:'expired after clear'}]);await flush();
  assert.deepEqual(f.titles(),['Harbour report','Robotics site']);
  await f.debounce();
  assert.equal(f.requests.length,1,'clearing search does not hit the index');
  f.type('harbour');await f.debounce();
  f.type('harbour');await f.debounce();
  assert.deepEqual(f.requests.map(r=>r.term),['harbour','harbour','harbour']);
  f.requests[2].resolve([{...f.harbour,snippet:'newest identical query'}]);await flush();
  f.requests[1].reject(Error('older request failed'));await flush();
  assert.match(f.d.getElementById('reports').textContent,/newest identical query/);
  assert.deepEqual(f.titles(),['Harbour report']);
  f.type('harbour');await f.debounce();
  f.type('robotics');await f.debounce();
  f.requests[4].resolve([{...f.robotics,snippet:'latest robotics result'}]);await flush();
  f.requests[3].resolve([{...f.harbour,snippet:'late success'}]);await flush();
  assert.deepEqual(f.titles(),['Robotics site']);
  f.type('harbour');await f.debounce();
  f.requests[5].reject(Error('the only current failure'));await flush();
  assert.match(f.d.getElementById('reports').textContent,/Nothing matches/);
  assert.deepEqual(f.titles('chats'),['Harbour briefing']);
});

test('an artifact-only search result keeps the focused chat button and exclusive action styles',async t=>{
  const f=await filesSearchFixture(t);
  for(const success of [true,false]){
    f.type(success?'robotics':'robot');await f.debounce();
    const chat=f.d.querySelector('#chats button');
    assert.equal(chat.className,'btn primary');
    chat.focus();
    const reply=f.requests.at(-1);
    if(success)reply.resolve([{...f.robotics,snippet:'match from within the site'}]);
    else reply.reject(Error('Owned artifact search failure'));
    await flush();
    assert.equal(f.d.querySelector('#chats button'),chat);
    assert.equal(f.d.activeElement,chat);
    assert.deepEqual(f.titles('chats'),['Robotics chat']);
    if(success){
      assert.match(f.d.getElementById('reports').textContent,/match from within the site/);
      assert.deepEqual([...f.d.querySelectorAll('#reports button')].map(b=>[b.textContent,b.className]),
        [['Open','btn primary'],['Chat','btn ghost']]);
    }else assert.match(f.d.getElementById('reports').textContent,/Nothing matches/);
    chat.click();
    await flush();
  }
  assert.deepEqual(f.openedChats,['two','two']);
});

test('late Files startup inventory leaves an accepted artifact result mounted and opens the same matched block once',async t=>{
  const f=await filesSearchFixture(t,{deferInventory:true});
  f.type('harbour');await f.debounce();
  const hit={...f.harbour,title:'Field guide',snippet:'Harbour reference',blockIndex:3};
  f.requests[0].resolve([hit]);await flush();
  assert.deepEqual(f.titles(),['Field guide']);
  assert.deepEqual(f.titles('chats'),[]);
  const open=f.d.querySelector('#reports button');
  open.focus();
  await f.releaseInventory();
  assert.equal(f.d.querySelector('#reports button'),open);
  assert.equal(f.d.activeElement,open);
  assert.match(f.d.getElementById('reports').textContent,/Harbour reference/);
  assert.deepEqual(f.titles('chats'),['Harbour briefing']);
  assert.deepEqual(f.openedReports,[]);
  open.click();await flush();
  assert.deepEqual(f.openedReports,[['dexerion://report?chat=one&i=0&b=3',false]]);
  assert.deepEqual(f.openedChats,[]);
  f.q.focus();f.type('');await f.debounce();
  assert.deepEqual(f.titles(),['Harbour report','Robotics site']);
  assert.deepEqual(f.titles('chats'),['Harbour briefing','Robotics chat']);
  assert.equal(f.requests.length,1);
});

test('Files startup inventory still settles an empty query or the newest query waiting on lookup',async t=>{
  for(const nextTerm of ['','robotics']){
    const f=await filesSearchFixture(t,{deferInventory:true});
    f.q.focus();f.type('harbour');await f.debounce();
    f.requests[0].resolve([{...f.harbour,title:'Only the first query',snippet:'Old hit'}]);await flush();
    f.type(nextTerm);
    await f.releaseInventory();
    assert.equal(f.d.activeElement,f.q);
    assert.deepEqual(f.titles(),nextTerm?[]:['Harbour report','Robotics site']);
    assert.deepEqual(f.titles('chats'),nextTerm?['Robotics chat']:['Harbour briefing','Robotics chat']);
    await f.debounce();
    if(nextTerm){
      f.requests[1].resolve([{...f.robotics,title:'Newest result',snippet:'New hit'}]);await flush();
      assert.deepEqual(f.titles(),['Newest result']);
    }
    assert.deepEqual(f.requests.map(r=>r.term),nextTerm?['harbour','robotics']:['harbour']);
    assert.deepEqual(f.openedReports,[]);
  }
});

test('New Tab puts the single local clock and weekday on one line below Dexerion',async t=>{
  const d=await page(t,'newtab',async channel=>channel==='dex:tasks-list'?[]:{});
  assert.equal(d.querySelectorAll('#clock').length,1);
  const clockLine=d.querySelector('.mark h1 + .clockline');
  assert.ok(clockLine);
  const clock=clockLine.querySelector('#clock');
  assert.ok(clock);
  assert.equal(clockLine.previousElementSibling.textContent,'Dexerion');
  assert.equal(clock.nextElementSibling.getAttribute('aria-hidden'),'true');
  assert.match(clockLine.querySelector('#date').textContent,/\d/);
  assert.equal(d.querySelector('.daylight #date'),null);
  assert.match(clock.textContent,/\d/);
  assert.notEqual(clock.textContent,'--:--');
  assert.doesNotMatch(d.querySelector('.mark').textContent,/Search the web, or type any address/);
  assert.equal(d.body.firstElementChild.querySelector('#quote'),d.getElementById('quote'));
  assert.match(d.getElementById('quote').textContent,/^“.+”$/);
  assert(d.getElementById('author').textContent);
});

test('New Tab does not render or mutate a saved bookmark to fill the removed shelf',async t=>{
  const row={id:'fixture',title:'Saved reading',url:'https://saved.test/'};
  const state={ui:{},bookmarks:{roots:{bar:[row],other:[]}}};
  const before=structuredClone(state.bookmarks), requests=[];
  const d=await page(t,'newtab',async (channel,...args)=>{
    requests.push([channel,...args]);
    if(channel==='dex:tasks-list')return [];
    return {};
  },state);
  assert.equal(d.querySelector('#starred, #starred-title, .starred-shortcut'),null);
  await d.sendFixtureEvent('dex:bookmarks-changed');
  await d.sendFixtureEvent('dex:bookmark-icons-changed');
  assert.equal(requests.filter(([key])=>key.startsWith('dex:bookmark')).length,0);
  assert.deepEqual(state.bookmarks,before);
});

test('Tasks follow Search and the existing task action keeps its saved-state contract',async t=>{
  const requests=[], item={id:'notebook',title:'Pack notebook',notes:'Put it in the bag',dueMs:1796799000000,done:false};
  const d=await page(t,'newtab',async (channel,...args)=>{
    if(channel==='dex:tasks-list')return item.done?[]:[item];
    if(channel==='dex:tasks-toggle'){requests.push(args);item.done=true;return true;}
    return {};
  });
  assert.equal(d.querySelector('.cmd + #tasks-panel')?.id,'tasks-panel');
  assert.equal(d.getElementById('ai-btn'),null);
  assert.match(d.querySelector('.tk-desc').textContent,/Put it in the bag/);
  d.querySelector('.tk-exp').click();
  assert.equal(d.querySelector('.tk-exp').getAttribute('aria-expanded'),'true');
  d.querySelector('.tk-box').click();await flush();
  assert.deepEqual(requests,[['notebook',true]]);
  assert.match(d.getElementById('tasks-nt').textContent,/No open tasks/);
});

test('the browser toolbar has a distinct right-side profile and the existing bookmark action remains in the command palette',()=>{
  const renderer=path.resolve(__dirname,'../../code/src/renderer');
  const shell=new JSDOM(fs.readFileSync(path.join(renderer,'shell.html'),'utf8'));
  try{
    const d=shell.window.document;
    assert.equal(d.getElementById('bookmark-btn'),null);
    const account=d.querySelector('#toolbar > #menu-btn + #account-btn');
    assert.equal(account.getAttribute('aria-label'),'Dexerion account');
    assert.equal(account.nextElementSibling.id,'window-drag-handle');
    const menu=fs.readFileSync(path.join(renderer,'options-menu-content.js'),'utf8');
    assert.match(menu,/data-m="bookmark"[\s\S]*?<kbd>Ctrl D<\/kbd>/);
    assert.match(menu,/data-m="bookmarks"[\s\S]*?>Bookmarks<\/span>/);
    const handler=fs.readFileSync(path.join(renderer,'shell.js'),'utf8');
    assert.match(handler,/if \(m === 'bookmark'\) toggleBookmark\(\)/);
    assert.match(handler,/\$\('#account-btn'\)\.onclick = \(\) => window.dexerion.invoke\('dex:navigate', S && S.active, 'dexerion:\/\/accounts'\)/);
  }finally{shell.window.close()}
});

test('Reading List restores the same control, then the following or preceding visible row, then Show',async t=>{
  let items=['Coastal guide','Trail plan','Band timetable'].map((title,i)=>({
    id:'reading-'+i,title,url:'https://reading.test/'+i,read:false,
  }));
  const writes=[];
  const d=await page(t,'reading',async(channel,action,id,expected)=>{
    assert.equal(channel,'dex:reading-list');
    if(action==='toggle'||action==='remove'){
      const row=items.find(row=>row.id===id);
      assert.equal(expected.url,row.url);
      assert.equal(expected.read,row.read);
      writes.push([action,id]);
      if(action==='toggle')row.read=!row.read;
      else items=items.filter(row=>row.id!==id);
    }
    return items.map(item=>({...item}));
  });
  const label=()=>d.activeElement.getAttribute('aria-label');
  async function activate(name) {
    const button=[...d.querySelectorAll('#list button')].find(b=>b.getAttribute('aria-label')===name);
    assert.ok(button,name);
    button.focus();button.click();await flush();
  }
  await activate('Mark read: Coastal guide');
  assert.equal(label(),'Mark unread: Coastal guide');
  await activate('Remove: Trail plan');
  assert.equal(label(),'Remove: Band timetable','following visible row');
  await activate('Remove: Band timetable');
  assert.equal(label(),'Remove: Coastal guide','preceding visible row');
  const repeat=new d.defaultView.KeyboardEvent('keydown',{key:'Enter',repeat:true,cancelable:true});
  d.activeElement.dispatchEvent(repeat);
  assert.equal(repeat.defaultPrevented,true,'one held key cannot cascade to the next page');
  await activate('Remove: Coastal guide');
  assert.equal(d.activeElement,d.getElementById('filter'));
  assert.deepEqual(writes,[['toggle','reading-0'],['remove','reading-1'],['remove','reading-2'],['remove','reading-0']]);
});

test('a pending Reading List save keeps newer focus and uses the filtered result',async t=>{
  const items=['Coastal guide','Trail plan'].map((title,i)=>({id:'reading-'+i,title,url:'https://reading.test/'+i,read:false}));
  let finish=null;
  const d=await page(t,'reading',async(channel,action,id)=>{
    assert.equal(channel,'dex:reading-list');
    if(action==='toggle')await new Promise(resolve=>{finish=()=>{
      const item=items.find(row=>row.id===id);
      item.read=!item.read;resolve();
    };});
    return items.map(row=>({...row}));
  });
  const filter=d.getElementById('filter');
  const byLabel=name=>[...d.querySelectorAll('#list button')].find(b=>b.getAttribute('aria-label')===name);
  byLabel('Mark read: Coastal guide').focus();
  d.activeElement.click();
  byLabel('Remove: Trail plan').focus();
  finish();await flush();
  assert.equal(d.activeElement,byLabel('Remove: Trail plan'),'the newer list control owns focus');

  filter.value='unread';filter.focus();filter.dispatchEvent(new d.defaultView.Event('change'));
  assert.equal(byLabel('Mark unread: Coastal guide'),undefined);
  byLabel('Mark read: Trail plan').focus();d.activeElement.click();
  filter.focus();finish();await flush();
  assert.equal(d.activeElement,filter);
  assert.equal(d.querySelector('#list .dx-item'),null);
  assert.match(d.getElementById('list').textContent,/No pages to show/);
});

test('a same-account Reading List conflict offers a read-only retry without stealing newer focus', async t => {
  for(const moveFocus of [false,true]) {
    const rows=[{id:'one',title:'Coastal guide',url:'https://reading.test/one',read:false}];
    const attempts=[],deferred=[];
    const copy=()=>rows.map(row=>({...row}));
    const open=who=>page(t,'reading',async(channel,op,id,expected)=>{
      assert.equal(channel,'dex:reading-list');
      attempts.push([who,op]);
      if(op==='list')return copy();
      assert.equal(op,'toggle');
      assert.equal(id,rows[0].id);
      assert.equal(expected.url,rows[0].url);
      if(rows[0].read!==expected.read){
        await new Promise(resolve=>deferred.push(resolve));
        throw Error("Error invoking remote method 'dex:reading-list': Error: This reading-list item changed. Refresh and try again.");
      }
      rows[0].read=!rows[0].read;
      return copy();
    });
    const first=await open('first'),second=await open('second');
    const stale=second.querySelector('[data-reading-control="toggle"]');
    assert.equal(stale.textContent,'Mark read');
    first.querySelector('[data-reading-control="toggle"]').click();
    await flush();
    assert.equal(rows[0].read,true);
    stale.focus();stale.click();
    const filter=second.getElementById('filter'),retry=second.getElementById('retry-reading-list');
    if(moveFocus)filter.focus();
    deferred[0]();await flush();
    assert.equal(retry.hidden,false);
    assert.equal(second.activeElement,moveFocus?filter:retry);
    assert.match(second.getElementById('status').textContent,/Refresh and try again/);
    assert.deepEqual(attempts,[['first','list'],['second','list'],['first','toggle'],['second','toggle']]);
    assert.equal(retry.dispatchEvent(new second.defaultView.KeyboardEvent('keydown',
      {key:'Enter',repeat:true,cancelable:true})),false);
    filter.value='unread';
    filter.dispatchEvent(new second.defaultView.Event('change'));
    retry.click();await flush();
    assert.deepEqual(attempts.at(-1),['second','list']);
    assert.equal(attempts.length,5,'retry only reloads, never repeats the stale action');
    assert.equal(filter.value,'unread');
    assert.equal(second.querySelector('#list .dx-item'),null);
    assert.equal(second.activeElement,filter);
    assert.equal(retry.hidden,true);
    assert.equal(second.getElementById('status').textContent,'');
    assert.equal(rows[0].read,true);
  }
});

// Run the shipped synchronous handler with fixture data, delaying only IPC delivery.
async function pendingReadingList(t) {
  const source = fs.readFileSync(require.resolve('../../code/src/main/browser'), 'utf8');
  const ipc = source.match(/  ipcMain\.handle\('dex:reading-list',[\s\S]*?(?=  ipcMain\.handle\('dex:search-keywords',)/)?.[0];
  assert.ok(ipc);
  const data = {readingList:['one','two'].map(id=>({id,title:id,url:'https://reading.test/'+id,read:false}))};
  const calls = [], replies = [], saves = [];
  let handle;
  const profile = {canReadReadingList:()=>true, saveReadingList:(_,rows)=>{ saves.push(rows); return true; }};
  new Function('ipcMain','parityPage','getAccountMeta','accData','profile','parity',ipc)(
    {handle(name,fn){ assert.equal(name,'dex:reading-list'); handle=fn; }},
    event=>event, ()=>true, ()=>data, profile, require('../../code/src/main/browser-parity'));
  const d = await page(t,'reading',async(channel,action,id,expected)=>{
    assert.equal(channel,'dex:reading-list');
    calls.push([action,id]);
    const gate = calls.length > 1 && Promise.withResolvers();
    if (gate) replies.push(gate.resolve);
    try { return structuredClone(handle({accountId:'fixture'},action,id,expected)); }
    finally { if (gate) await gate.promise; }
  });
  const button = (id,action='toggle')=>d.querySelector(`[data-reading-id="${id}"] [data-reading-control="${action}"]`);
  const finish = async index=>{ replies[index](); await flush(); };
  return {d,button,finish,profile,data,calls,saves,retry:d.querySelector('#retry-reading-list'),
    status:d.querySelector('#status'),filter:d.querySelector('#filter')};
}

for (const action of ['toggle','remove']) test('Reading List coalesces pending '+action+' across repeated activation and repaint',async t=>{
  const {d,button,finish,calls,saves,retry,status,filter} = await pendingReadingList(t);
  const source = button('one',action);
  source.focus();
  source.click();
  source.click();
  for (const key of ['Enter',' ']) {
    assert.equal(source.dispatchEvent(new d.defaultView.KeyboardEvent('keydown',{key,repeat:true,cancelable:true})),false);
  }
  filter.dispatchEvent(new d.defaultView.Event('change'));
  assert.equal(d.activeElement,button('one',action));
  button('one').click();
  button('one','remove').click();
  assert.deepEqual(calls,[['list',undefined],[action,'one']]);
  await finish(0);
  assert.equal(saves.length,1);
  assert.equal(status.textContent,'');
  assert.ok(retry.hidden);
  assert.equal(d.activeElement,button(action==='toggle'?'one':'two',action));
  if (action==='toggle') {
    assert.equal(button('one').textContent,'Mark unread');
    button('one').click();
    await finish(1);
    assert.equal(button('one').textContent,'Mark read');
    assert.equal(saves.length,2);
  }
});

test('Reading List accepts parallel rows without painting an older acknowledgment over a newer one',async t=>{
  const {d,button,finish,calls,filter} = await pendingReadingList(t);
  button('one').click();
  button('two','remove').click();
  assert.deepEqual(calls.slice(1),[['toggle','one'],['remove','two']]);
  filter.focus();
  await finish(1);
  button('one').click();
  assert.equal(calls.length,3);
  await finish(0);
  assert.equal(button('two'),null);
  assert.equal(button('one').textContent,'Mark unread');
  assert.equal(d.activeElement,filter);
});

test('Reading List paints an earlier save without clearing a newer conflict or moving focus',async t=>{
  const {d,button,finish,data,status,retry,filter} = await pendingReadingList(t);
  button('one').click();
  data.readingList = data.readingList.filter(row=>row.id!=='two');
  const source = button('two','remove');
  source.focus();
  source.click();
  filter.dispatchEvent(new d.defaultView.Event('change'));
  await finish(1);
  assert.equal(d.activeElement,button('two','remove'));
  await finish(0);
  assert.equal(button('one').textContent,'Mark unread');
  assert.equal(d.activeElement,button('two','remove'));
  assert.match(status.textContent,/Refresh and try again/);
  assert.equal(retry.hidden,false);
  retry.click();
  await finish(2);
  assert.equal(button('two'),null);
  assert.equal(d.activeElement,button('one','remove'));
});

test('Reading List releases a failed save only for a deliberate new attempt',async t=>{
  const {button,finish,profile,calls,status,retry} = await pendingReadingList(t);
  profile.saveReadingList=()=>false;
  button('one').click();
  button('one').click();
  await finish(0);
  assert.equal(status.textContent,'Could not save the reading list.');
  assert.ok(retry.hidden);
  assert.equal(calls.length,2);
  profile.saveReadingList=()=>true;
  button('one').click();
  await finish(1);
  assert.equal(calls.length,3);
  assert.equal(button('one').textContent,'Mark unread');
  assert.equal(status.textContent,'');
});

test('Reading List ignores delayed refresh after a newer save and delayed conflict after a newer refresh',async t=>{
  const {d,button,finish,data,calls,status,retry} = await pendingReadingList(t);
  data.readingList[0].read=true;
  button('one').click();
  await finish(0);
  assert.match(status.textContent,/Refresh and try again/);
  retry.click();
  retry.click();
  button('two').focus();
  button('two').click();
  await finish(2);
  await finish(1);
  assert.equal(button('two').textContent,'Mark unread');
  assert.equal(d.activeElement,button('two'));
  data.readingList.forEach(row=>{row.read=false;});
  button('one').click();
  await finish(3);
  button('two').click();
  retry.click();
  await finish(5);
  await finish(4);
  assert.equal(status.textContent,'');
  assert.ok(retry.hidden);
  assert.equal(d.activeElement,button('two'));
  assert.equal(button('two').textContent,'Mark read');
  assert.deepEqual(calls.map(([action])=>action),['list','toggle','list','toggle','toggle','toggle','list']);
});

for (const successFirst of [true,false]) test('Reading List preserves an independent stale Remove when Toggle succeeds '+
  (successFirst?'first':'last'),async t=>{
  const {d,button,finish,data,calls,status,retry,filter,saves} = await pendingReadingList(t);
  data.readingList[0].read=true;
  button('one','remove').focus();
  button('one','remove').click();
  button('two').click();
  if (!successFirst) filter.focus();
  await finish(successFirst?1:0);
  await finish(successFirst?0:1);
  assert.equal(button('one').textContent,'Mark unread');
  assert.equal(button('two').textContent,'Mark unread');
  assert.match(status.textContent,/Refresh and try again/);
  assert.equal(retry.hidden,false);
  assert.equal(d.activeElement,successFirst?button('one','remove'):filter);
  retry.click();
  await finish(2);
  assert.equal(status.textContent,'');
  assert.ok(retry.hidden);
  assert.equal(saves.length,1);
  assert.deepEqual(calls.map(([action])=>action),['list','remove','toggle','list']);
});

test('Reading List refresh clears only earlier failures, even when delivered after a newer error',async t=>{
  const {button,finish,data,profile,status,retry,calls} = await pendingReadingList(t);
  data.readingList[0].read=true;
  button('one','remove').click();
  await finish(0);
  retry.click();
  profile.saveReadingList=()=>false;
  button('two').click();
  await finish(2);
  await finish(1);
  assert.equal(button('one').textContent,'Mark unread');
  assert.equal(status.textContent,'Could not save the reading list.');
  assert.ok(retry.hidden);
  profile.saveReadingList=()=>true;
  button('two').click();
  await finish(3);
  assert.equal(status.textContent,'');
  assert.equal(button('two').textContent,'Mark unread');
  assert.deepEqual(calls.map(([action])=>action),['list','remove','list','toggle','toggle']);
});

test('Reading List successful retry resolves only its own row and reveals an outstanding conflict',async t=>{
  const {button,finish,data,profile,status,retry} = await pendingReadingList(t);
  data.readingList[0].read=true;
  button('one','remove').click();
  profile.saveReadingList=()=>false;
  button('two').click();
  await finish(1);
  await finish(0);
  assert.equal(status.textContent,'Could not save the reading list.');
  assert.equal(retry.hidden,false,'the earlier conflict still permits a read-only refresh');
  profile.saveReadingList=()=>true;
  button('two').click();
  await finish(2);
  assert.match(status.textContent,/Refresh and try again/);
  assert.equal(retry.hidden,false);
  button('one','remove').click();
  await finish(3);
  assert.equal(button('one'),null);
  assert.equal(status.textContent,'');
  assert.ok(retry.hidden);
});

async function readingRetryFixture(t) {
  const calls = [];
  const d = await page(t, 'reading', (channel, action) => {
    assert.deepEqual([channel, action], ['dex:reading-list', 'list']);
    return new Promise((resolve, reject) => calls.push({resolve, reject}));
  });
  const filter = d.getElementById('filter');
  const list = d.getElementById('list');
  const retry = d.getElementById('retry-reading-list');
  const status = d.getElementById('status');
  const choose = value => {
    filter.value = value;
    filter.dispatchEvent(new d.defaultView.Event('change'));
  };
  return {d, calls, list, status, filter, retry, choose};
}

test('Reading List keeps an honest error through filter changes and a deliberate retry until a valid read', async t => {
  const f = await readingRetryFixture(t);
  const problem = 'Could not read your reading list. It was not changed.';
  f.choose('unread');
  assert.equal(f.list.hidden, true);
  assert.equal(f.retry.hidden, true);
  assert.doesNotMatch(f.list.textContent, /No pages/);
  assert.equal(f.calls.length, 1, 'filter must not request another list');
  f.calls[0].reject(Error(problem));
  await flush();
  f.choose('all');f.choose('unread');
  assert.equal(f.status.textContent, problem);
  assert.equal(f.retry.hidden, false);
  assert.equal(f.list.hidden, true);
  assert.equal(f.list.querySelectorAll('button').length, 0);
  assert.doesNotMatch(f.list.textContent, /No pages/);
  assert.equal(f.calls.length, 1);
  f.retry.focus();f.retry.click();f.retry.click();
  assert.equal(f.retry.getAttribute('aria-disabled'), 'true');
  assert.equal(f.calls.length, 2, 'allow only one in-flight read');
  const repeat = new f.d.defaultView.KeyboardEvent('keydown', {key:'Enter', repeat:true, cancelable:true});
  assert.equal(f.retry.dispatchEvent(repeat), false, 'a held Enter must not start another retry');
  f.calls[1].reject(Error(problem));
  await flush();
  assert.equal(f.retry.hidden, false);
  assert.equal(f.retry.hasAttribute('aria-disabled'), false);
  assert.equal(f.d.activeElement, f.retry);
  assert.equal(f.status.textContent, problem);
  assert.doesNotMatch(f.list.textContent, /No pages/);
  f.retry.click();
  f.calls[2].resolve([
    {id:'old', title:'Already read', url:'https://reading.test/old', read:true},
    {id:'new', title:'Found unread', url:'https://reading.test/new', read:false},
  ]);
  await flush();
  assert.equal(f.filter.value, 'unread');
  assert.equal(f.list.hidden, false);
  assert.deepEqual([...f.list.querySelectorAll('.dx-item')].map(row=>row.dataset.readingId), ['new']);
  assert.equal(f.retry.hidden, true);
  assert.equal(f.d.activeElement, f.filter);
  assert.equal(f.status.textContent, '');
  assert.equal(f.calls.length, 3);
});

test('Reading List shows a real empty result and leaves newer keyboard focus alone after recovery', async t => {
  const f = await readingRetryFixture(t);
  f.calls[0].reject(Error('Synthetic failed read'));
  await flush();
  f.retry.focus();f.retry.click();
  const back = f.d.querySelector('.dx-back');
  back.focus();
  f.choose('read');
  f.calls[1].resolve([]);
  await flush();
  assert.equal(f.d.activeElement, back);
  assert.equal(f.filter.value, 'read');
  assert.equal(f.list.hidden, false);
  assert.match(f.list.textContent, /No pages to show/);
  assert.equal(f.status.textContent, '');
  assert.equal(f.retry.hidden, true);
  assert.equal(f.calls.length, 2);
});

async function accountsRenameFixture(t) {
  const accounts=['Default fixture','Side fixture'].map((name,i)=>({id:i?'other':'default',name,color:'#1f6f6b'}));
  const calls=[], notices=[];
  let lists=0;
  const d=await page(t,'accounts',async(channel,arg)=>{
    if(channel==='dex:account-list'){
      lists++;
      return {accounts:accounts.map(a=>({...a})),defaultAccountId:'default'};
    }
    if(channel==='dex:notice'){notices.push(arg);return true;}
    assert.equal(channel,'dex:account-rename');
    return new Promise((resolve,reject)=>calls.push({arg,reject,accept(name=arg.name){
      const account=accounts.find(a=>a.id===arg.id);
      assert.ok(account);
      account.name=name;
      resolve({...account});
    }}));
  });
  const w=d.defaultView;
  const row=(i=0)=>d.querySelectorAll('.acct')[i];
  const field=(i=0)=>row(i).querySelector('.rename input');
  const named=(i=0)=>row(i).querySelector('.info b span').textContent;
  const submit=(control,repeat=false,key='Enter')=>control.dispatchEvent(
    new w.KeyboardEvent('keydown',{key,repeat,bubbles:true,cancelable:true}),
  );
  const type=(value,control=field())=>{
    control.value=value;
    control.dispatchEvent(new w.InputEvent('input',{bubbles:true}));
  };
  return {d,w,row,field,named,submit,type,calls,notices,listCount:()=>lists};
}
test('Accounts fixes held and pending Rename, preserves a newer draft and keeps the saved label canonical',async t=>{
  const f=await accountsRenameFixture(t);
  const input=f.field(),button=f.row().querySelector('.rename button');
  input.focus();
  f.type('  First submitted  ');
  f.submit(input);
  f.submit(input,true);f.submit(input,true);
  button.click();
  assert.equal(f.submit(button,true),false);
  assert.equal(f.submit(button,true,' '),false);
  assert.equal(f.submit(button,false),true,'a separate Enter retains ordinary activation');
  assert.deepEqual(f.calls.map(c=>c.arg.name),['First submitted']);
  f.type('Unsubmitted local draft');
  f.submit(input); // An overlapping explicit request does not save the draft implicitly.
  f.calls[0].accept('Canonical saved name');
  await flush();
  assert.equal(f.field(),input);
  assert.equal(f.d.activeElement,input);
  assert.equal(f.named(),'Canonical saved name');
  assert.equal(f.row().querySelector('.av').textContent,'C');
  assert.equal(input.value,'Unsubmitted local draft');
  assert.equal(f.listCount(),1,'renaming must not rebuild the account list');
  assert.equal(f.calls.length,1);
  f.submit(input);
  f.calls[1].accept();
  await flush();
  assert.deepEqual(f.calls.map(c=>c.arg.name),['First submitted','Unsubmitted local draft']);
  assert.equal(f.named(),'Unsubmitted local draft');
  assert.equal(f.d.activeElement,input);
});
test('Accounts rename failure keeps the newer draft for a deliberate retry and never takes newer focus',async t=>{
  const f=await accountsRenameFixture(t);
  const input=f.field(),other=f.d.getElementById('nm');
  f.type('First candidate');
  f.submit(input);
  f.type('Leave my newer draft');
  other.focus();
  f.calls[0].reject(Error('owned synthetic write error'));
  await flush();
  assert.match(f.notices[0],/Could not rename: owned synthetic write error/);
  assert.equal(f.named(),'Default fixture');
  assert.equal(f.field(),input);
  assert.equal(input.value,'Leave my newer draft');
  assert.equal(f.d.activeElement,other);
  assert.equal(f.calls.length,1);
  const button=f.row().querySelector('.rename button');
  button.focus();
  button.click();
  f.calls[1].accept();
  await flush();
  assert.equal(f.named(),'Leave my newer draft');
  assert.equal(f.d.activeElement,button);
  assert.equal(f.listCount(),1);
});
test('Accounts treats pending renames per profile and settles an acknowledged name into the current row',async t=>{
  const f=await accountsRenameFixture(t);
  const original=f.field();
  f.type('New default name');
  f.submit(original);
  await f.w.load(); // Another account action may refresh the list while Rename was in flight.
  const now=f.field(),other=f.field(1);
  assert.notEqual(original,now);
  f.type('Draft on current row',now);now.focus();
  f.submit(now);
  f.type('Other independent rename',other);f.submit(other);
  assert.deepEqual(f.calls.map(c=>c.arg.id),['default','other']);
  f.calls[0].accept();
  f.calls[1].accept();
  await flush();
  assert.equal(f.named(),'New default name');
  assert.equal(now.value,'Draft on current row');
  assert.equal(f.d.activeElement,now);
  assert.equal(f.named(1),'Other independent rename');
  assert.equal(f.listCount(),2);
});

test('Recently Closed reports the open side effect and keeps Remove available after a failed save',async t=>{
  const row={id:'00000000-0000-4000-8000-000000000001',url:'https://fixture.invalid/recent',title:'Fictional tab',closedAt:null};
  const calls=[];
  const d=await page(t,'recently-closed',async (key,...args)=>{
    calls.push([key,...args]);
    if(key==='dex:recently-closed-list')return [row];
    if(key==='dex:recently-closed-restore')return {ok:false,reason:'opened-not-consumed'};
    if(key==='dex:recently-closed-remove')return {ok:true};
    throw Error(key);
  });
  const selected=d.querySelector('[data-entry-id]');
  selected.querySelector('[data-action="restore"]').click();
  await flush();
  assert.match(d.querySelector('#message').textContent,/The tab reopened, but the Recently Closed entry couldn’t be removed/);
  assert.equal(d.querySelector('[data-entry-id]'),selected);
  const remove=selected.querySelector('[data-action="remove"]');
  assert.equal(remove.hasAttribute('aria-disabled'),false);
  remove.click();
  await flush();
  assert.equal(d.querySelector('[data-entry-id]'),null);
  assert.deepEqual(calls,[
    ['dex:recently-closed-list'],['dex:recently-closed-restore',row.id],['dex:recently-closed-remove',row.id],
  ]);
});
