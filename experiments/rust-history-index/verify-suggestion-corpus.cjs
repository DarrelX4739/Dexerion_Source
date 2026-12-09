'use strict';
// Read the exact checked-out main-process implementation for a synthetic
// differential check. Does not read real browser history, disk or profiles.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');

const browserSource = fs.readFileSync(path.resolve(__dirname, '../../code/code/src/main/browser.js'), 'utf8');
const start = browserSource.indexOf('  function buildSuggestLocal(');
const end = browserSource.indexOf('  async function enrichSuggestions(', start);
assert.ok(start > 0 && end > start);
const stock = vm.runInNewContext(browserSource.slice(start, end) + '\n buildSuggestLocal;', {Aof:e=>e});
// Use a simple indexed loop to include lone UTF-16 surrogate code units.
function utf16Hex(s) {
  let out = '';
  for (let i=0;i<s.length;i++)out += s.charCodeAt(i).toString(16).padStart(4,'0');
  return out;
}
const needles=['a',' notes ','NEEDLE','i\u0307','İ','ö','e\u0301','🚀','\ud800','\ufffd','\ude80',
  '\u0000','αβ','ς','https://case.invalid/a','all ', '   ', 'no-match-zzz', 'last-boundary-unique'];
const topic=['A','notes','NEEDLE','É e\u0301','İstanbul İ i\u0307','Θ ΌΣ ς','🚀 seed','\ud800\ufffd','\u0000 hello','last-boundary-unique'];
function corpus() {
  const items=[];
  for(const len of [0,1,2,3,5,9,11,40,100,499,500,501,700]) {
    const maps=Array.from({length:len},(_,i)=>({
      title:topic[(i*7)%topic.length],
      url:i%9===0?'https://case.invalid/a':i%9===1?'HTTPS://CASE.INVALID/A':
        'https://fixture.invalid/'+((i%19)+1),
    }));
    for(const [k,q] of needles.entries())for(const cap of [1, 2+(k%4), 10])
      items.push({rows:maps,q,cap});
  }
  items.push({q:'https://case.invalid/a',cap:5,rows:[
    {title:'matching title',url:'https://case.invalid/a'},
    {title:'same compiled URL but distinct raw URL',url:'HTTPS://CASE.INVALID/A'},
  ]});
  items.push({q:'unique',cap:5,rows:[
    ...Array.from({length:499},(_,i)=>({title:'not a match',url:'https://edge.invalid/'+i})),
    {title:'unique newest admitted',url:'https://newest.invalid/'},
    {title:'unique just out of bounds',url:'https://older.invalid/'},
  ]});
  items.push({q:'hit',cap:5,rows:[
    {title:'not a match',url:'https://duplicates.invalid/a'},
    {title:'hit second',url:'https://duplicates.invalid/b'},
    {title:'hit data depending on old visit',url:'https://duplicates.invalid/a'},
    {title:'hit duplicate b excluded',url:'https://duplicates.invalid/b'},
    {title:'hit third',url:'https://duplicates.invalid/c'},
    {title:'hit fourth',url:'https://duplicates.invalid/d'},
    {title:'hit fifth should not be selected',url:'https://duplicates.invalid/e'},
  ]});
  return items;
}
function input(fixture) {
  const rows=fixture.rows.slice(0,500), query=String(fixture.q||'').trim().toLowerCase();
  const ids=new Map();
  const compiled=rows.map(({title,url})=>{
    if(!ids.has(url))ids.set(url,ids.size);
    return ids.get(url)+'|'+utf16Hex(((title||'')+' '+url).toLowerCase());
  });
  const wanted=Math.min(5,fixture.cap)-1;
  const excluded=ids.get(query) ?? '-';
  const header=rows.length+' '+wanted+' '+excluded+'\n'+utf16Hex(query)+'\n';
  return header+(compiled.length?compiled.join('\n')+'\n':'');
}
function expected(fixture) {
  const book=[{title: 'shared bookmark',url:'https://case.invalid/a'},{title: 'unrelated',url:'https://bookmark.invalid/'}];
  const rows=stock({A:{history:fixture.rows,bookmarks:{roots:{bar:book}}}},fixture.q,fixture.cap);
  return JSON.parse(JSON.stringify(rows.filter(row=>row.icon==='◷')));
}
function got(rows, items) {
  return items.map(i=>{
    assert.ok(Number.isSafeInteger(i) && i>=0 && i<Math.min(500,rows.length),'native index outside fixture');
    const {title,url}=rows[i];
    return {label:title||url,sub:url,icon:'◷',kind:'goto',url};
  });
}
const cases=corpus();
let cases600=0, totalRows=0;
for(const f of cases) {
  totalRows+=Math.min(f.rows.length,500);
  if(f.rows.length>500)cases600++;
}
if(process.argv[2]==='--describe') {
  // Source-only check the synthetic cases really exercise their reference.
  assert.equal(expected(cases.at(-3)).length, 1);
  assert.equal(expected(cases.at(-2))[0].label,'unique newest admitted');
  assert.equal(expected(cases.at(-1)).length,4);
  console.log(JSON.stringify({cases:cases.length, totalRows, cutoffCases:cases600}));
} else {
  assert.ok(process.argv[2],'path to the compiled parity executable');
  const payload=cases.map(input).join('');
  const p=spawnSync(path.resolve(process.argv[2]),[],{input:payload,encoding:'utf8',maxBuffer:1024*1024});
  if(p.error)throw p.error;
  assert.equal(p.status,0,p.stderr);
  const lines=p.stdout.split(/\r?\n/);
  assert.equal(lines.pop(),'');
  assert.equal(lines.length,cases.length);
  for(const [i,line] of lines.entries()) {
    const indices = line.trim() ? line.trim().split(/\s+/).map(Number) : [];
    assert.deepEqual(got(cases[i].rows,indices),expected(cases[i]),'history suggestion fixture '+i);
  }
  console.log(JSON.stringify({cases:cases.length,totalRows,cutoffCases:cases600,mismatches:0}));
}
