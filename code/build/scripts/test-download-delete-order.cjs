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

function fixture({fileAtDestination=true}={}) {
  let settle, reject, notifications=0, saves=0;
  const awaiting=new Promise((ok,error)=>{settle=ok;reject=error;});
  const pathA='/test/download/a.txt';
  const S={downloads:[{id:'a',path:pathA},{id:'b',path:'/test/download/b.txt'}]};
  const downloadItems=new Map([['a',{}],['b',{}]]);
  const pendingDownloadDeletes=new Set(['a']);
  const trash=[];
  const remove=vm.runInNewContext(source.slice(begin,end)+'\nremoveDownload;',{
    S,downloadItems,pendingDownloadDeletes,downloadRemovals:new Set(),path:path.posix,process:{platform:'linux'},fs:{existsSync:()=>true,lstatSync:()=>({isFile:()=>fileAtDestination})},
    downloadRouting:require('../../code/src/main/download-routing'),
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
test('a rejected OS trash retains the original row without reading native details',async()=>{
  const marker='SYNTHETIC_TRASH_DETAIL_Q7P39';
  const message='Could not remove this downloaded file. Close it if it is in use or check permissions, then try again.';
  let reads=0;
  for(const failure of [{get message(){reads++; return marker;}},marker]){
    const f=fixture(),row=f.S.downloads[0],op=f.remove('a',true);
    f.S.downloads.unshift({id:'c'});
    f.reject(failure);
    const result=await op;
    assert.deepEqual({...result},{ok:false,error:message});
    assert.equal(reads,0);
    assert.deepEqual(f.S.downloads.map(x=>x.id),['c','a','b']);
    assert.equal(f.S.downloads[1],row);
    assert.equal(row.error,message);
    assert.equal(f.S.downloads[2].error,undefined);
    assert.deepEqual(f.counts(),{notifications:1,saves:1});
  }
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


test('concurrent delete requests do not trash the same file twice',async()=>{
  const f=fixture(), op=f.remove('a',true);
  const duplicate=await f.remove('a',true);
  assert.equal(duplicate.ok,false);
  assert.equal(duplicate.reason,'busy');
  f.settle();
  assert.equal(await op,true);
  assert.deepEqual(f.trash,[f.pathA]);
});

test('an old download path that is now a folder is never sent to Trash',async()=>{
  const f=fixture({fileAtDestination:false});
  const result=await f.remove('a',true);
  assert.equal(result.reason,'not-a-file');
  assert.deepEqual(f.trash,[]);
  assert.deepEqual(f.S.downloads.map(row=>row.id),['a','b']);
});
