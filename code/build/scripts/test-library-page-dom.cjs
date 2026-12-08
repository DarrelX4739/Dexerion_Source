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

test('New Tab removes only the chosen duplicate tile and leaves the tile intact on a failed save',async t=>{
  const url='https://duplicates.test/', target={id:'same',url,tabFolderId:'subfolder',title:'One copy'};
  const state={ui:{},bookmarks:{roots:{bar:[{...target,tabFolderId:undefined}],other:[target]}}};
  const calls=[];let reject=true;
  const d=await page(t,'newtab',async(channel,...args)=>{
    if(channel==='dex:bookmark-entry-remove'){
      calls.push(JSON.parse(JSON.stringify(args[0])));
      if(reject)throw Error('Could not save your bookmarks.');
      return true;
    }
    assert.notEqual(channel,'dex:bookmark-remove');
    if(channel==='dex:tasks-list')return [];
    return {};
  },state);
  const tiles=()=>d.querySelectorAll('#starred .tile');
  assert.equal(tiles().length,2);
  const x=tiles()[1].querySelector('button.x');
  x.click();await flush();
  assert.equal(tiles().length,2);assert.equal(x.disabled,false);
  assert.match(d.querySelector('[data-bookmark-error]').textContent,/Could not save/);
  assert.deepEqual(calls[0],{id:target.id,url,root:'other',folderId:'subfolder'});
  reject=false;x.click();await flush();
  assert.equal(tiles().length,1);assert.equal(d.getElementById('starred-n').textContent,'1');
  assert.equal(d.querySelector('[data-bookmark-error]'),null);
});

test('open New Tab shows fresh stars and removed bookmarks on the account-scoped notification',async t=>{
  const state={ui:{},bookmarks:{roots:{bar:[],other:[]}}};
  const d=await page(t,'newtab',async channel=>channel==='dex:tasks-list'?[]:{},state);
  const tile=()=>d.querySelector('#starred .tile');
  assert.equal(tile(),null);
  state.bookmarks.roots.other=[{url:'https://later.test/',id:'later',title:'Starred after opening'}];
  d.sendFixtureEvent('dex:bookmarks-changed');await flush();
  assert.equal(tile().dataset.url,'https://later.test/');
  assert.match(tile().textContent,/Starred after opening/);
  state.bookmarks.roots.other=[];
  d.sendFixtureEvent('dex:bookmarks-changed');await flush();
  assert.equal(tile(),null);
  assert.match(d.getElementById('starred').textContent,/Nothing starred/);
});

test('keyboard Starred removal keeps retry focus, advances once after account notification, and falls back on empty',async t=>{
  const starred=['Field guide','Music notes','Lab plans'].map((title,i)=>({id:String(i),title,url:'https://star.test/'+i}));
  const state={ui:{},bookmarks:{roots:{bar:starred,other:[]}}};
  const requests=[];
  const d=await page(t,'newtab',async(channel,...args)=>{
    if(channel==='dex:bookmark-entry-remove')return new Promise((resolve,reject)=>requests.push({target:args[0],resolve,reject}));
    if(channel==='dex:tasks-list')return [];
    return {};
  },state);
  const buttons=()=>[...d.querySelectorAll('#starred .tile .x')];
  const title=()=>d.activeElement.closest('.tile')?.querySelector('b')?.textContent;
  const key=(button,repeat,key='Enter')=>button.dispatchEvent(new d.defaultView.KeyboardEvent('keydown',
    {key,repeat,bubbles:true,cancelable:true}));
  const loseDisabledFocus=()=>{d.body.tabIndex=-1;d.body.focus();d.body.removeAttribute('tabindex');};
  const remove=button=>{button.focus();button.click();loseDisabledFocus();};
  const succeed=async (index,notification)=>{
    const request=requests[index];
    const found=starred.findIndex(b=>b.id===request.target.id);
    assert.ok(found>=0);
    starred.splice(found,1);
    if(notification==='before'){await d.sendFixtureEvent('dex:bookmarks-changed');await flush();}
    request.resolve(true);await flush();
    if(notification==='after'){
      const activeTitle=title();
      await d.sendFixtureEvent('dex:bookmarks-changed');await flush();
      assert.equal(title(),activeTitle,'a notification after the reply retains the same focus');
    }
  };
  remove(buttons()[0]);requests[0].reject(Error('Synthetic retry'));await flush();
  assert.equal(d.activeElement,buttons()[0]);assert.equal(title(),'Field guide');
  assert.equal(key(d.activeElement,true),false);
  assert.equal(key(d.activeElement,true,' '),false);
  assert.equal(requests.length,1);
  remove(buttons()[0]);await succeed(1,'before');
  assert.equal(title(),'Music notes');
  assert.equal(key(d.activeElement,true),false);
  assert.equal(key(d.activeElement,false),true);
  assert.equal(requests.length,2);
  remove(buttons()[1]);await succeed(2,'after');
  assert.equal(title(),'Music notes','when the last visible slot is removed, choose the preceding slot');
  remove(buttons()[0]);await succeed(3,'before');
  assert.equal(d.activeElement,d.querySelector('#starred-title h2'));
  assert.equal(d.activeElement.tabIndex,-1);
  assert.match(d.getElementById('starred').textContent,/Nothing starred/);
  assert.deepEqual(requests.map(r=>r.target.id),['0','0','2','1']);
  assert.equal(d.querySelector('[data-bookmark-error]'),null);
});

test('Starred does not repeat a pending write after repaint or take newer omnibox focus',async t=>{
  const star={id:'fixture',title:'Field guide',url:'https://star.test/'};
  const state={ui:{},bookmarks:{roots:{bar:[star],other:[]}}};
  const requests=[];
  const d=await page(t,'newtab',async(channel,...args)=>{
    if(channel==='dex:bookmark-entry-remove')return new Promise((resolve,reject)=>requests.push({target:args[0],resolve,reject}));
    if(channel==='dex:tasks-list')return [];
    return {};
  },state);
  const btn=()=>d.querySelector('#starred .tile .x');
  const q=d.getElementById('q');
  const first=btn();first.focus();first.click();q.focus();
  await d.sendFixtureEvent('dex:bookmarks-changed');await flush();
  assert.notEqual(btn(),first);
  assert.equal(btn().disabled,true);
  btn().click();
  assert.equal(requests.length,1);
  requests[0].reject(Error('Synthetic retry'));await flush();
  assert.equal(btn().disabled,false);
  assert.equal(d.activeElement,q);
  btn().focus();btn().click();q.focus();q.blur();
  requests[1].resolve(true);await flush();
  assert.equal(d.activeElement,d.body,'do not take focus back after the user moves away');
  assert.equal(btn(),null);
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
