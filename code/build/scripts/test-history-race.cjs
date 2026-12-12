'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const {JSDOM} = require('jsdom'), fs=require('node:fs'), path=require('node:path');
const html=fs.readFileSync(path.join(__dirname,'../../code/src/renderer/pages/history.html'),'utf8');
const drain=()=>new Promise(resolve => setImmediate(resolve));
function fixture() {
  const requests=[], failures=[];
  const dom=new JSDOM(html,{runScripts:'dangerously',beforeParse(win){
    win.dexerion={invoke(channel, query){return new Promise((resolve,reject)=>requests.push({channel,query,resolve,reject}));}};
    win.DexPage={fail(err){failures.push(err.message);}};
  }});
  const q=dom.window.document.getElementById('q'), list=dom.window.document.getElementById('list');
  return {requests,failures,list,q,document:dom.window.document,search(value){q.value=value;q.dispatchEvent(new dom.window.Event('input'));},close:()=>dom.window.close()};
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
