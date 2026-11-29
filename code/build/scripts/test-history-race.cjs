'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const {JSDOM} = require('jsdom'), fs=require('node:fs'), path=require('node:path');
const html=fs.readFileSync(path.join(__dirname,'../../code/src/renderer/pages/history.html'),'utf8');
const drain=()=>new Promise(resolve => setImmediate(resolve));
function fixture() {
  const requests=[], failures=[];
  const dom=new JSDOM(html,{runScripts:'dangerously',beforeParse(win){
    win.dexerion={invoke(_channel, query){return new Promise((resolve,reject)=>requests.push({query,resolve,reject}));}};
    win.DexPage={fail(err){failures.push(err.message);}};
  }});
  const q=dom.window.document.getElementById('q'), list=dom.window.document.getElementById('list');
  return {requests,failures,list,search(value){q.value=value;q.dispatchEvent(new dom.window.Event('input'));},close:()=>dom.window.close()};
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
