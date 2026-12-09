'use strict';
// Synthetic profiles only. Measure the actual in-process Wasm bridge, a
// cached JavaScript comparator using V8's includes(), and the checked-out
// source as-is. Nothing in this file is registered with the product.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {performance}=require('node:perf_hooks');
const ROOT=path.resolve(__dirname,'../..');
const MAX_HISTORY=500, MAX_UNITS=160000, MAX_QUERY=4096;
const ERASE=0xffffffff, BOOKMARKS={roots:{bar:[]}};
const source=fs.readFileSync(path.join(ROOT,'code/code/src/main/browser.js'),'utf8');
const start=source.indexOf('  function buildSuggestLocal(');
const end=source.indexOf('  async function enrichSuggestions(',start);
assert.ok(start>0&&end>start);
const stockSource=source.slice(start,end);
const stock=new Function('Aof',stockSource+'\nreturn buildSuggestLocal;')(e=>e);

const normalize=q=>String(q||'').trim();
const historyLabel=h=>h.title||h.url;
const historyText=h=>((h.title||'')+' '+h.url).toLowerCase();
const toUi=(q,selected)=>[{label:q,sub:'Search',icon:'⌕',kind:'search',phrase:q},
  ...selected.map(h=>({label:historyLabel(h),sub:h.url,icon:'◷',kind:'goto',url:h.url}))];
function stockFind(A,q,cap){return stock({A},q,cap);}
function snapshot(rows,withIds){
  const records=rows.slice(0,MAX_HISTORY);
  const texts=[];
  const ids=withIds?new Map():null;
  let units=0;
  for(const h of records){
    if(!h||typeof h.title!=='string'||typeof h.url!=='string'||
      h.title.length+1+h.url.length>MAX_UNITS-units)throw Error('outside candidate history domain');
    const text=historyText(h);
    units+=text.length;
    if(units>MAX_UNITS)throw Error('outside candidate normalized history domain');
    texts.push(text);
    if(ids&&!ids.has(h.url))ids.set(h.url,ids.size);
  }
  return {records,texts,ids,units};
}
function warmJS(rows){
  const {records,texts,units}=snapshot(rows,false);
  return {units, uses:0, search(q,cap){
    const query=normalize(q);
    if(!query)return [];
    this.uses++;
    const wanted=Math.min(5,cap)-1;
    const selected=[];
    const term=query.toLowerCase();
    for(let i=0;selected.length<wanted&&i<records.length;i++){
      const rec=records[i];
      if(rec.url===term || !texts[i].includes(term) || selected.some(item=>item.url===rec.url))continue;
      selected.push(rec);
    }
    return toUi(query,selected);
  }};
}
function placeWords(view,offset,s){
  for(let i=0;i<s.length;i++)view.setUint16(offset+i*2,s.charCodeAt(i),true);
}
function openWasm(module_,rows){
  const {records,texts,ids,units}=snapshot(rows,true);
  const owner=new WebAssembly.Instance(module_);
  const e=owner.exports;
  assert(e.memory instanceof WebAssembly.Memory);
  assert.equal(e.dx_history_abi_version(),1);
  function region(pos,length){
    if(!Number.isSafeInteger(pos)||!Number.isSafeInteger(length)||pos<0||length<0||pos+length>e.memory.buffer.byteLength||
      (length>0&&pos===0))throw Error('Rust history buffer is outside its own heap');
    return new DataView(e.memory.buffer,pos,length);
  }
  const tableSize=8*records.length;
  if(records.length){
    const v=region(e.dx_history_reserve_index(records.length,units), tableSize+units*2);
    let end=0;
    for(let i=0;i<records.length;i++){
      const text=texts[i];
      placeWords(v,tableSize+end*2,text);
      end+=text.length;
      v.setUint32(i*8,end,true);
      v.setUint32(i*8+4,ids.get(records[i].url),true);
    }
    assert.equal(e.dx_history_commit_index(),0);
  }
  return {uses:0, units, capacity:()=>e.memory.buffer.byteLength, search(q,cap){
    const query=normalize(q);
    if(!query)return [];
    const wanted=Math.min(5,cap)-1;
    if(!wanted||!records.length)return toUi(query,[]);
    const term=query.toLowerCase();
    if(!term.length||term.length>MAX_QUERY)throw Error('query outside candidate UTF-16 bounds');
    const buf=region(e.dx_history_reserve_query(term.length),term.length*2);
    placeWords(buf,0,term);
    const count=e.dx_history_match(wanted,ids.get(term)??ERASE);
    if(!Number.isInteger(count)||count<0||count>wanted)throw Error('Rust history returned invalid result count');
    const found=region(e.dx_history_result(),count*4);
    const selected=[];
    let prev=-1;
    for(let i=0;i<count;i++){
      const n=found.getUint32(i*4,true);
      if(n<=prev||n>=records.length)throw Error('Rust history returned an out-of-order or invalid index');
      const item=records[n];
      if(item.url===term||selected.some(row=>row.url===item.url)||!historyText(item).includes(term))
        throw Error('Rust returned a blocked, duplicate or unmatched result');
      prev=n;
      selected.push(item);
    }
    this.uses++;
    return toUi(query,selected);
  }};
}
function makeProfile(n,serial=0){
  const history=Array.from({length:n},(_,i)=>({
    title:i===n-2?'rare-fragment İ ö 🚀 at old position '+serial:
      'Notes and saved worksheet for the ordinary documentation, page '+i+' Punctuation & reference points',
    url:'https://fixture.invalid/archive/'+((i+serial)%Math.max(4,Math.ceil(n*0.85)))+'/article',
  }));
  return {history,bookmarks:BOOKMARKS};
}
const FAMILY={
  early:['n','no','not','note','notes','documentation','archive','page','ordina'],
  late:['rare-fragment','rare-f',' İ ','i\u0307','🚀',' ö ', 'old position','fragment'],
  miss:['z','zx','zxx','zxxx','zxxxx','zxxxy','neverseen','東京','\ud800'],
};
const median=x=>{const y=[...x].sort((a,b)=>a-b);return (y[(y.length-1)>>1]+y[y.length>>1])/2;};
const q95=x=>[...x].sort((a,b)=>a-b)[Math.ceil(x.length*0.95)-1];
let sink=0;
function time(f,repetitions){
  const t=performance.now();
  for(let i=0;i<repetitions;i++)sink+=f(i);
  return performance.now()-t;
}
const laneOrders=[['stock','js','rust'],['rust','js','stock'],['js','stock','rust'],
  ['rust','stock','js'],['js','rust','stock'],['stock','rust','js']];
function bench(f,loops){
  const stats={stock:[],js:[],rust:[]};
  for(const name of ['stock','js','rust'])time(f[name],Math.min(64,loops));
  for(let round=0;round<12;round++)for(const name of laneOrders[round%laneOrders.length])stats[name].push(time(f[name],loops));
  return {medianMs:Object.fromEntries(Object.entries(stats).map(([k,v])=>[k,median(v)])),
    p95blockMs:Object.fromEntries(Object.entries(stats).map(([k,v])=>[k,q95(v)])),
    samplesMs:stats,
    pairedRustVsCachedJsPctMedian:median(stats.rust.map((r,i)=>100*(r/stats.js[i]-1))),
    pairedRustVsStockPctMedian:median(stats.rust.map((r,i)=>100*(r/stats.stock[i]-1)))};
}
function verify(A,js,wasm,queries){
  for(const q of queries)for(const cap of [1,2,4,5,10]){
    const expect=stockFind(A,q,cap);
    assert.deepEqual(js.search(q,cap),expect);
    if(wasm)assert.deepEqual(wasm.search(q,cap),expect);
  }
}
const [payload,out]=process.argv.slice(2);
if(payload==='--source-controls'){
  for(const n of [9,100,500,501]){const A=makeProfile(n);verify(A,warmJS(A.history),null,[...Object.values(FAMILY).flat(),' ']);}
  console.log('Cached JS matched the exact stock options for all 4 x 27 x 5 synthetic controls.');
} else {
  assert.ok(payload&&out,'use: node benchmark-warm-history.cjs compiled.wasm report.json');
  const bytes=fs.readFileSync(payload);
  const t=performance.now();
  const m=new WebAssembly.Module(bytes);
  const compileMs=performance.now()-t;
  assert.deepEqual(WebAssembly.Module.imports(m),[]);
  const report={schema:1,commit:process.env.GITHUB_SHA||null,platform:process.platform,node:process.version,
    bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex'),
    referenceSha256:createHash('sha256').update(stockSource).digest('hex'), compileMs, cases:[]};
  for(const n of [9,100,500]) {
    const A=makeProfile(n), js=warmJS(A.history), wasm=openWasm(m,A.history);
    verify(A,js,wasm,[...Object.values(FAMILY).flat(),' ']);
    for(const [queryClass,queries] of Object.entries(FAMILY)){
      const warmCalls=480;
      const warm=bench({stock:i=>stockFind(A,queries[i%queries.length],10).length,
        js:i=>js.search(queries[i%queries.length],10).length,
        rust:i=>wasm.search(queries[i%queries.length],10).length},warmCalls);
      report.cases.push({rows:n,mode:'warm',queryClass,warmCalls,wasmLinearMemoryBytes:wasm.capacity(),
        retainedCodeUnits:js.units,...warm});
    }
    const first='rare-fragment';
    const coldCalls=24;
    const cold=bench({stock:()=>stockFind(A,first,10).length,js:()=>warmJS(A.history).search(first,10).length,
      rust:()=>openWasm(m,A.history).search(first,10).length},coldCalls);
    report.cases.push({rows:n,mode:'cold-index-and-first',queryClass:'late',coldCalls,...cold});
    const all=Object.values(FAMILY).flat(),updates=12,keysPerUpdate=20;
    const replacements=Array.from({length:updates},(_,i)=>makeProfile(n,i+1));
    const loop=(kind)=>i=>{
      const owner=replacements[i%replacements.length];
      const engine=kind==='rust'?openWasm(m,owner.history):kind==='js'?warmJS(owner.history):null;
      let hits=0;
      for(let j=0;j<keysPerUpdate;j++){
        const q=all[(i+j)%all.length];
        // The first query after a history mutation uses stock rather than
        // implying warm data is available. Index preparation is still timed.
        hits+=(engine&&j>0?engine.search(q,10):stockFind(owner,q,10)).length;
      }
      return hits;
    };
    const update=bench({stock:loop('stock'),js:loop('js'),rust:loop('rust')},updates);
    report.cases.push({rows:n,mode:'mutation-inclusive',queryClass:'mixed',updates,keysPerUpdate,...update});
    assert.ok(wasm.uses>0,'compiled route was not exercised');
  }
  assert.ok(sink>0);
  fs.writeFileSync(out,JSON.stringify(report,null,2)+'\n');
  console.log(JSON.stringify({host:report.platform,cases:report.cases.length,sha256:report.sha256,compileMs}));
}
