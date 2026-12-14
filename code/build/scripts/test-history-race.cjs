'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const {JSDOM} = require('jsdom'), fs=require('node:fs'), path=require('node:path');
const html=fs.readFileSync(path.join(__dirname,'../../code/src/renderer/pages/history.html'),'utf8');
const preload=fs.readFileSync(path.join(__dirname,'../../code/preload.js'),'utf8');
const drain=()=>new Promise(resolve => setImmediate(resolve));
function fixture() {
  const requests=[], failures=[], events=new Map();
  const dom=new JSDOM(html,{url:'dexerion://history/',runScripts:'dangerously',beforeParse(win){
    win.process={isMainFrame:true};
    win.require=()=>({
      contextBridge:{exposeInMainWorld(name,api){win[name]=api;}},
      ipcRenderer:{
        on:(name,fn)=>events.set(name,fn),
        invoke(channel,query){return new Promise((resolve,reject)=>requests.push({channel,query,resolve,reject}));},
      },
    });
    win.eval(preload);
    win.DexPage={fail(err,retry){win.retry=retry;failures.push(err.message);}};
  }});
  const q=dom.window.document.getElementById('q'), list=dom.window.document.getElementById('list');
  return {requests,failures,list,q,clear:()=>events.get('dex:settings-history-cleared')(),document:dom.window.document,search(value){q.value=value;q.dispatchEvent(new dom.window.Event('input'));},close:()=>dom.window.close()};
}
test('an older success or error cannot replace the newer search results', async t=>{
  const f=fixture();t.after(f.close);
  f.search('old');f.search('new');
  const at=new Date(2026,10,28,21).valueOf();
  f.requests[2].resolve([{title:'New hit',url:'https://new.example/',at}]);await drain();
  f.requests[1].reject(Error('Stale error'));f.requests[0].resolve([{title:'Stale hit',url:'https://old.example/',at}]);await drain();
  assert.equal(f.list.querySelector('.main').tagName,'BUTTON');
  assert.match(f.list.textContent,/New hit/);assert.doesNotMatch(f.list.textContent,/Stale hit/);
  assert.deepEqual(f.failures,[]);assert.equal(f.list.querySelectorAll('.history-day').length,1);
});
test('the current failed request still offers the error path',async t=>{
  const f=fixture();t.after(f.close);
  f.requests[0].reject(Error('Current error'));await drain();
  assert.deepEqual(f.failures,['Current error']);
});

const entry = title => ({title,url:`https://${title}.example/`,at:new Date(2026,10,28).valueOf()});
const buttons = f => [...f.list.querySelectorAll('.actions button')];
const focusedRow = f => f.document.activeElement.closest('.dx-item')?.querySelector('b')?.textContent;

test('keyboard deletion restores focus to the next, previous, then the search control', async t=>{
  const f=fixture();t.after(f.close);
  f.requests[0].resolve(['first','middle','last'].map(entry));await drain();
  async function remove(index,remaining){
    const button=buttons(f)[index];button.focus();button.click();
    const deletion=f.requests.at(-1);assert.equal(deletion.channel,'dex:history-delete');
    deletion.resolve(true);await drain();
    const refresh=f.requests.at(-1);assert.equal(refresh.channel,'dex:history');
    refresh.resolve(remaining.map(entry));await drain();
  }
  await remove(1,['first','last']);assert.equal(focusedRow(f),'last');
  await remove(1,['first']);assert.equal(focusedRow(f),'first');
  await remove(0,[]);assert.equal(f.document.activeElement,f.q);
});

test('a pending deletion does not take focus from a newer filter', async t=>{
  const f=fixture();t.after(f.close);
  f.requests[0].resolve(['first','second'].map(entry));await drain();
  const first=buttons(f)[0];first.focus();first.click();
  const deletion=f.requests.at(-1);
  f.q.focus();f.search('second');
  const filtered=f.requests.at(-1);
  deletion.resolve(true);await drain();
  f.requests.at(-1).resolve([entry('second')]);await drain();
  filtered.resolve([entry('old')]);await drain();
  assert.equal(f.document.activeElement,f.q);
  assert.match(f.list.textContent,/second/);assert.doesNotMatch(f.list.textContent,/old/);
});

test('focus moved during the refreshed query is not stolen', async t=>{
  const f=fixture();t.after(f.close);
  f.requests[0].resolve(['first','second'].map(entry));await drain();
  const first=buttons(f)[0];first.focus();first.click();
  f.requests.at(-1).resolve(true);await drain();
  f.q.focus();
  f.requests.at(-1).resolve([entry('second')]);await drain();
  assert.equal(f.document.activeElement,f.q);
});

test('pointer deletion does not start keyboard focus restoration', async t=>{
  const f=fixture();t.after(f.close);
  f.requests[0].resolve(['first','second'].map(entry));await drain();
  const first=buttons(f)[0];first.focus();
  first.dispatchEvent(new f.document.defaultView.MouseEvent('click',{bubbles:true,detail:1}));
  f.requests.at(-1).resolve(true);await drain();
  f.requests.at(-1).resolve([entry('second')]);await drain();
  assert.equal(f.document.activeElement,f.document.body);
});

test('pre-existing History status emits one message per committed empty transition', async t=>{
  const f=fixture();t.after(f.close);
  const status=f.document.getElementById('search-status');
  assert.equal(status.getAttribute('role'),'status');
  assert.equal(status.getAttribute('aria-atomic'),'true');
  assert.equal(status.textContent,'');
  const mutations=[];
  const observer=new f.document.defaultView.MutationObserver(()=>mutations.push(status.textContent));
  observer.observe(status,{childList:true});
  t.after(()=>observer.disconnect());
  f.requests[0].resolve([]);await drain();
  assert.equal(status.textContent,'','ordinary empty history is not filtered feedback');
  f.q.focus();
  f.search('stale');const stale=f.requests.at(-1);
  f.search('nothing');f.requests.at(-1).resolve([]);await drain();
  assert.equal(status.textContent,'No matches');
  stale.resolve([entry('stale')]);await drain();
  f.search('still nothing');f.requests.at(-1).resolve([]);await drain();
  assert.deepEqual(mutations,['No matches']);
  const count=f.requests.length;
  const win=f.document.defaultView;
  f.q.value='music';
  f.q.dispatchEvent(new win.InputEvent('input',{isComposing:true}));
  assert.equal(f.requests.length,count);
  f.q.dispatchEvent(new win.CompositionEvent('compositionend'));
  f.q.dispatchEvent(new win.InputEvent('input'));
  assert.equal(f.requests.length,count+1,'one query on composition commit');
  f.requests.at(-1).resolve([entry('music')]);await drain();
  f.search('none again');f.requests.at(-1).resolve([]);await drain();
  assert.deepEqual(mutations,['No matches','','No matches']);
  assert.equal(f.document.activeElement,f.q);
});

for (const detail of [0,1]) for (const refusal of ['false','reject']) {
  test('History Delete '+(detail?'mouse':'keyboard')+' '+refusal+' keeps the filtered row for deliberate retry',async t=>{
    const f=fixture();t.after(f.close);
    f.requests[0].resolve([]);await drain();
    f.search('match');
    f.requests.at(-1).resolve(['match1','match2'].map(entry));await drain();
    const first=buttons(f)[0], status=f.document.querySelector('[role="alert"]');
    const activate=()=>first.dispatchEvent(new f.document.defaultView.MouseEvent('click',{bubbles:true,detail}));
    first.focus();
    for(const key of ['Enter',' ']){
      const repeat=new f.document.defaultView.KeyboardEvent('keydown',{key,repeat:true,cancelable:true});
      assert.equal(first.dispatchEvent(repeat),false);
    }
    activate();
    const deletion=f.requests.at(-1);
    assert.equal(deletion.channel,'dex:history-delete');
    assert.equal(deletion.query,entry('match1').url);
    if(refusal==='false')deletion.resolve(false);
    else deletion.reject(Error('/private/path https://secret.test/'));
    await drain();
    assert.equal(f.requests.length,3);
    assert.equal(buttons(f)[0],first);
    assert.equal(f.document.activeElement,first);
    assert.match(status.textContent,/could not delete.*try again/i);
    assert.doesNotMatch(status.textContent,/private|secret/);
    activate();
    assert.equal(status.textContent,'');
    assert.equal(f.requests.length,4);
    assert.equal(f.requests.at(-1).channel,'dex:history-delete');
    f.requests.at(-1).resolve(true);await drain();
    assert.equal(f.requests.at(-1).query,'match');
    f.requests.at(-1).resolve([entry('match2')]);await drain();
    assert.equal(buttons(f).length,1);
    assert.equal(f.q.value,'match');
    assert.equal(focusedRow(f),detail?undefined:'match2');
    assert.equal(status.textContent,'');
  });
}

test('History Delete ignores stale refusal and keeps read errors separate after success',async t=>{
  const f=fixture();t.after(f.close);
  f.requests[0].resolve(['first','second'].map(entry));await drain();
  buttons(f)[0].click();
  const stale=f.requests.at(-1);
  f.q.focus();f.search('second');
  f.requests.at(-1).resolve([entry('second')]);await drain();
  f.search('');
  f.requests.at(-1).resolve(['first','second'].map(entry));await drain();
  stale.resolve(false);await drain();
  assert.equal(f.requests.length,4);
  assert.equal(f.document.activeElement,f.q);
  const status=f.document.querySelector('[role="alert"]');
  assert.equal(status.textContent,'');
  buttons(f)[0].click();
  f.requests.at(-1).resolve(true);await drain();
  f.requests.at(-1).reject(Error('refresh failed'));await drain();
  assert.deepEqual(f.failures,['refresh failed']);
  assert.equal(status.textContent,'');
});

for(const refusal of ['false','reject']){
  test('History Delete keeps '+refusal+' feedback across another row’s same-search refresh',async t=>{
    const f=fixture();t.after(f.close);
    f.search('match');
    f.requests.at(-1).resolve(['match1','match2'].map(entry));await drain();
    const status=f.document.querySelector('[role="alert"]');
    const writes=()=>f.requests.filter(r=>r.channel==='dex:history-delete');
    const [first,second]=buttons(f);
    first.click();second.click();
    f.q.focus();
    assert.deepEqual(writes().map(r=>r.query),['match1','match2'].map(title=>entry(title).url));
    writes()[0].resolve(true);await drain();
    const refresh=f.requests.at(-1);
    assert.equal(refresh.channel,'dex:history');
    assert.equal(refresh.query,'match');
    if(refusal==='false')writes()[1].resolve(false);
    else writes()[1].reject(Error('/private/path https://secret.test/'));
    await drain();
    refresh.resolve([entry('match2')]);await drain();
    assert.match(status.textContent,/could not delete.*try again/i);
    assert.doesNotMatch(status.textContent,/private|secret/);
    assert.equal(f.document.activeElement,f.q);
    assert.equal(f.q.value,'match');
    assert.equal(buttons(f).length,1);
    assert.equal(writes().length,2);
    buttons(f)[0].click();
    assert.equal(status.textContent,'');
    assert.equal(writes()[2].query,entry('match2').url);
    writes()[2].resolve(true);await drain();
    f.requests.at(-1).resolve([]);await drain();
    assert.equal(writes().length,3);
    assert.equal(buttons(f).length,0);
    assert.equal(status.textContent,'');
  });
}

test('Settings clear removes actions immediately and supersedes A-B-A results and errors', async t=>{
  const f=fixture();t.after(f.close);
  f.search('a');
  f.requests[1].resolve([entry('past')]);await drain();
  buttons(f)[0].focus();
  f.search('b');f.search('a');
  f.clear();
  assert.equal(f.document.activeElement,f.q);
  assert.equal(f.list.childElementCount,0);
  assert.equal(f.q.value,'a');
  assert.equal(f.requests.length,5);
  assert.equal(f.requests[4].query,'a');
  f.requests[4].resolve([entry('after')]);await drain();
  f.requests[0].reject(Error('late'));f.requests[2].reject(Error('late'));
  f.requests[3].resolve([entry('past')]);await drain();
  assert.deepEqual(f.failures,[]);
  assert.equal(f.list.querySelector('b').textContent,'after');
});

test('nested clear supersedes a pending refresh, preserves toolbar focus and permits retry', async t=>{
  const f=fixture();t.after(f.close);
  f.requests[0].resolve([entry('past')]);await drain();
  const toolbar=f.document.body.appendChild(f.document.createElement('button'));
  toolbar.focus();
  const win=f.document.defaultView, invoke=win.dexerion.invoke;
  win.dexerion.invoke=(...args)=>{
    win.dexerion.invoke=invoke;
    const old=invoke(...args);
    f.clear();
    return old;
  };
  f.clear();
  f.requests[2].reject(Error('failed'));await drain();
  assert.deepEqual(f.failures,['failed']);
  assert.equal(f.list.childElementCount,0);
  win.retry();
  f.requests[3].resolve([]);await drain();
  f.requests[1].resolve([entry('past')]);await drain();
  assert.match(f.list.textContent,/No history yet/);
  assert.equal(f.document.activeElement,toolbar);
});

test('clear does not take focus from outside the document', async t=>{
  const f=fixture();t.after(f.close);
  f.requests[0].resolve([entry('past')]);await drain();
  f.list.querySelector('.main').focus();
  f.document.hasFocus=()=>false;
  f.clear();
  f.requests[1].resolve([]);await drain();
  assert.notEqual(f.document.activeElement,f.q);
});
