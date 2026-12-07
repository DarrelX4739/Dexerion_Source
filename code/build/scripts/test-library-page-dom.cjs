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
  for(const script of document.querySelectorAll('script:not([src])'))dom.window.eval(script.textContent);
  await flush();
  return document;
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
async function filesSearchFixture(t) {
  const harbour={title:'Harbour report',kind:'report',chatId:'one',index:0,version:1};
  const robotics={title:'Robotics site',kind:'site',chatId:'two',index:1,version:1};
  const requests=[];
  const d=await page(t,'files',async(channel,arg)=>{
    if(channel==='dex:ai-reports-list')return [harbour,robotics];
    if(channel==='dex:ai-chats-list')return [{id:'one',title:'Harbour briefing',messageCount:2},{id:'two',title:'Robotics chat',messageCount:3}];
    if(channel==='dex:ai-artifacts-search'){
      assert.equal(arg.limit,30);
      return new Promise((resolve,reject)=>requests.push({term:arg.q,resolve,reject}));
    }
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
  return {d,q,requests,harbour,robotics,
    type(term){q.value=term;q.dispatchEvent(new w.InputEvent('input',{bubbles:true}));},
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
