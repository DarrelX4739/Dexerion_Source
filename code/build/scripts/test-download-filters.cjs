'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {JSDOM}=require('jsdom');
const html=fs.readFileSync(path.join(__dirname,'../../code/src/renderer/pages/downloads.html'),'utf8');
const settle=()=>new Promise(resolve=>setImmediate(resolve));
test('filters live downloads using only local file names, host and state',async t=>{
  const invocations=[];
  const data=[
    {id:'a',fileName:'Research.pdf',url:'https://docs.example/file',state:'completed',path:'/private/downloads'},
    {id:'b',fileName:'Active.mov',url:'https://media.example/file',state:'progressing',active:true,total:1024},
    {id:'c',fileName:'Retry.txt',url:'https://docs.example/file',state:'interrupted',active:false},
  ];
  const dom=new JSDOM(html,{runScripts:'dangerously',beforeParse(w){
    w.dexerion={invoke(ch){invocations.push(ch);return Promise.resolve(data);},on(){}};
    w.DexPage={fail(err){throw err;}};
  }});
  t.after(()=>dom.window.close());await settle();
  const d=dom.window.document,q=d.getElementById('download-query'),select=d.getElementById('download-filter');
  const titles=()=>[...d.querySelectorAll('.dl-title')].map(x=>x.textContent);
  const query=term=>{q.value=term;q.dispatchEvent(new dom.window.Event('input'));};
  const status=filter=>{select.value=filter;select.dispatchEvent(new dom.window.Event('change'));};
  assert.deepEqual(titles(),['Research.pdf','Active.mov','Retry.txt']);
  query('docs.example');assert.deepEqual(titles(),['Research.pdf','Retry.txt']);
  status('retryable');assert.deepEqual(titles(),['Retry.txt']);
  status('active');assert.deepEqual(titles(),[]);assert.match(d.getElementById('list').textContent,/No downloads match/);
  query('');assert.deepEqual(titles(),['Active.mov']);
  status('');query('private/downloads');assert.deepEqual(titles(),[]);
  assert.deepEqual(invocations,['dex:downloads']);
});
