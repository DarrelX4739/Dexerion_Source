'use strict';
// Exercise the production async deletion transaction with an inert OS-trash
// seam. The actual OS/file behavior remains a separate desktop test.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {test}=require('node:test');
const source=fs.readFileSync(path.join(__dirname,'../../code/src/main/browser.js'),'utf8');
const begin=source.indexOf('  function downloadPathKey(value)');
const end=source.indexOf('  function resolveDownloadDir()',begin);
assert(begin>=0&&end>begin,'download deletion transaction present');

function fixture() {
  let settle, reject, notifications=0, saves=0;
  const awaiting=new Promise((ok,error)=>{settle=ok;reject=error;});
  const pathA='/test/download/a.txt';
  const S={downloads:[{id:'a',path:pathA},{id:'b',path:'/test/download/b.txt'}]};
  const downloadItems=new Map([['a',{}],['b',{}]]);
  const pendingDownloadDeletes=new Set(['a']);
  const trash=[];
  const remove=vm.runInNewContext(source.slice(begin,end)+'\nremoveDownload;',{
    S,downloadItems,pendingDownloadDeletes,path:path.posix,process:{platform:'linux'},fs:{existsSync:()=>true},
    shell:{trashItem(file){trash.push(file); return awaiting;}}, profile:{saveSoon(){saves++;}},
    notifyDownloads(){notifications++;},
  });
  return {S,remove,downloadItems,pendingDownloadDeletes,settle,reject,trash,pathA,counts:()=>({notifications,saves})};
}
test('an arriving download during an async trash operation cannot lose the wrong record',async()=>{
  const f=fixture(), op=f.remove('a',true);
  f.S.downloads.unshift({id:'c',path:'/test/download/c.txt'});
  f.settle();
  assert.equal(await op,true);
  assert.deepEqual(f.trash,[f.pathA]);
  assert.deepEqual(f.S.downloads.map(r=>r.id),['c','b']);
  assert.equal(f.downloadItems.has('a'),false);
  assert.equal(f.downloadItems.has('b'),true);
  assert.equal(f.pendingDownloadDeletes.has('a'),false);
  assert.deepEqual(f.counts(),{notifications:1,saves:1});
});
test('a rejected OS trash leaves every transfer record and reports the selected failure',async()=>{
  const f=fixture(),op=f.remove('a',true);
  f.S.downloads.unshift({id:'c'});
  f.reject(new Error('Locked file fixture'));
  const result=await op;
  assert.equal(result.ok,false);
  assert.equal(result.error,'Locked file fixture');
  assert.deepEqual(f.S.downloads.map(x=>x.id),['c','a','b']);
  assert.equal(f.S.downloads[1].error,'Locked file fixture');
  assert.equal(f.S.downloads[2].error,undefined);
});

test('legacy shared destination is not trashed, cancelled or removed',async()=>{
  const f=fixture();
  f.S.downloads.unshift({id:'newer',path:'/test/download/work/../a.txt',state:'completed'});
  const result=await f.remove('a',true);
  assert.equal(result.reason,'shared-path');
  assert.equal(result.ok,false);
  assert.deepEqual(f.trash,[]);
  assert.deepEqual(f.S.downloads.map(row=>row.id),['newer','a','b']);
});

function allocate(platform,paths,existing=[]) {
  const from=source.indexOf('  function uniqueSavePath(dir, fileName)');
  const until=source.indexOf('  function setupDownloadHandling',from);
  const stablePath=platform==='win32'?path.win32:path.posix;
  const dir=platform==='win32'?'C:/Downloads':'/test/download';
  const helper=vm.runInNewContext(source.slice(begin,source.indexOf('  function sharedDownloadPath',begin))+source.slice(from,until)+'\nuniqueSavePath;', {
    path:stablePath,process:{platform},S:{downloads:paths.map(path=>({path,active:false}))},fs:{existsSync:p=>existing.includes(p)},
  });
  return helper(dir,'report.txt');
}
test('retries reserve terminal record destinations, including Windows case equivalence',()=>{
  assert.equal(allocate('linux',['/test/download/report.txt']),'/test/download/report (1).txt');
  assert.equal(allocate('win32',['C:/Downloads/REPORT.TXT']),path.win32.join('C:/Downloads','report (1).txt'));
});
test('bounded name exhaustion never hands an occupied path to Electron',()=>{
  const taken=Array.from({length:1001},(_,i)=>'/test/download/report'+(i?' ('+i+')':'')+'.txt');
  assert.equal(allocate('linux',taken),null);
});
