'use strict';
// Disposable synthetic-only checker. With no compiled, exact native binary
// this covers stock/host transfer and packet controls, not Rust.
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const fs=require('node:fs');
const fsp=require('node:fs/promises');
const path=require('node:path');
const {createRequire}=require('node:module');
const {version,platform}=process;
const [repoPath,binaryName]=process.argv.slice(2);
const base=path.resolve(repoPath);
const dir=path.join(base,'code/code/src/main');
const STOCK=path.join(dir,'bookmark-html.js');
const STOCK_SHA='6f67b45451271a95b9b8051aaf0ff1589a1380fd';
const sourceBytes=Buffer.from(fs.readFileSync(STOCK,'utf8').replace(/\r\n/g,'\n'));
assert.equal(createHash('sha1').update('blob '+sourceBytes.length+'\0').update(sourceBytes).digest('hex'),STOCK_SHA);
const {parseBookmarkFile:P,BOOKMARK_FILE_LIMIT:LIMIT}=require(STOCK);
const {mergeBookmarkLibrary:M}=require(path.join(dir,'browser-parity.js'));
const {registerBookmarkTransfer}=require(path.join(dir,'bookmark-transfer.js'));

// Evaluate the immutable candidate *harness* only, never HTML input.
// Contains exactly its own checked record decoder, transport, fallback gate.
let source=fs.readFileSync(path.join(base,'experiments/rust-bookmark-import/verify-bookmark-structure.cjs'),'utf8').replace(/\r\n/g,'\n');
const exp=path.join(base,'experiments/rust-bookmark-import');
const at=(s)=>{const offset=source.indexOf(s);assert.ok(offset>0);return offset;};
const verifierSha=createHash('sha256').update(source).digest('hex');
const {inspect,selectPacket,nativePacket}=new Function('require','__dirname',
 source.slice(0,at('function any('))+
 source.slice(at('function selectPacket('),at('function syntheticPacketControls('))+
 '\nreturn {inspect,selectPacket,nativePacket};')(require,exp);

const A=(href,t)=>'<a href="'+href+'">'+t+'</a>';
const L=(p,t=p)=>A('https://qa.invalid/'+p,t);
const F=(n,b='',attrs='')=>'<dt><h3 '+attrs+'>'+n+'</h3><dl>'+b+'</dl>';
const result=(links=[],folders=[])=>({folders,links});
const row=(p,title=p,parent=null)=>({href:'https://qa.invalid/'+p,title,parent});
const folder=(name,root=null,parent=null)=>({name,root,parent});
const baseWrapper=F('Bookmarks bar',L('first'))+F('Other bookmarks',L('second'));
const labelsWithTrim='\ufeff\u00a0';
const invalidFilenameBytes=Buffer.concat([Buffer.from('<A href="https://qa.invalid/got">'),Buffer.from([0xff,0xe2,0x82,0x41]),Buffer.from('</a>')]);
const rawMalformedWhole=Buffer.alloc(Math.floor(LIMIT/3)+1,0xff);
const controls=[
 ['implicit-wrappers+empty-href',baseWrapper+A('&nbsp;','no row'),result([row('first','first',0),row('second','second',1)],[folder('Bookmarks bar','bar'),folder('Other bookmarks','other')])],
 ['provisional FTP row suppresses roots',baseWrapper+A('ftp://qa.invalid/','not a web URL'),result([row('first','first',0),row('second','second',1),{href:'ftp://qa.invalid/',title:'not a web URL',parent:null}],[folder('Bookmarks bar'),folder('Other bookmarks')])],
 ['explicit priority on same folder',F('N',L('b'),'UNFILED_BOOKMARKS_FOLDER="TrUe" PERSONAL_TOOLBAR_FOLDER="true"'),result([row('b','b',0)],[folder('N','bar')])],
 ['control collapsed after entity decode but before NFC',F(' Cafe&#769;\u0001 Shelf ',L('c'))+F('CAFÉ SHELF',''),result([row('c','c',0)],[folder('Café  Shelf'),folder('CAFÉ SHELF')])],
 ['quoted delimiter, raw entity, and same-name priority',`<A title='href="https://qa.invalid/no" >' HREF="https://qa.invalid/a?x=1>0&amp;y=2" href=https://qa.invalid/later> A<em>B</em> &AMP; &copy; &amp &#x1F680; &#0; &#xD800; &#1114112; </A>`,
    result([{href:'https://qa.invalid/a?x=1>0&y=2',title:'AB & &copy; &amp 🚀 � � �',parent:null}])],
 ['literal gap and title trim',L('white',labelsWithTrim+'A< 2<i> B</i>'+labelsWithTrim),result([row('white','A< 2 B')])],
 ['lone UTF-16 independent contract',L('surrogate','A\ud800Z'),result([row('surrogate','A\ud800Z')])],
 ['bounded title shares astral leading surrogate only',L('astral','c'.repeat(499)+'🚀z'),result([row('astral','c'.repeat(499)+'\ud83d')])],
 ['quoted span early limit exact','<a'+' href="https://qa.invalid/last"'+' '.repeat(32768-' href="https://qa.invalid/last"'.length)+'>last</a>',result([row('last')])],
 ['quoted span early limit one over','<a'+' href="https://qa.invalid/first"'+' '.repeat(32769-' href="https://qa.invalid/first"'.length)+'>cut</a>',result()],
 ['decoded invalid selected bytes',invalidFilenameBytes.toString('utf8'),result([row('got','��A')])],
 ['selected bytes safely small yet replacement UTF8 re-encoding too long',rawMalformedWhole.toString('utf8'),null,'input'],
 ['exact multibyte size counts bytes not UTF16','é'.repeat(LIMIT/2),result()],
 ['same UTF16 count as below cap but by byte too large','🚀'.repeat(LIMIT/4)+'x',null,'input'],
 ['parse all positive cap folders, then merge refuses deep tree',Array.from({length:25},(_,i)=>'<h3>level '+i+'</h3><dl>').join('')+L('deep')+'</dl>'.repeat(25),
   result([row('deep','deep',24)],Array.from({length:25},(_,i)=>folder('level '+i,null,i?i-1:null)))],
 ['same history quotes left open',L('ok')+"<a href='open>"+L('unreachable'),result([row('ok')])],
 ['multi-inert matching top only','<a href="https://qa.invalid/top">before<template><object></template>hidden</object>hidden2</template>after</a>',result([row('top','beforeafter')])],
 ['raw closes on NBSP not NEL','<sCrIpT></SCRIPT\u0085>'+L('no')+'</sCrIpT\u00a0>'+L('yes'),result([row('yes')])],
 ['nonascii pseudo-tag fallback does not discard result',L('before')+'<aK>'+L('after'),result([row('before'),row('after')]),'scanner'],
 ['line endings and decoded emoji before first attribute','\ufeff\r\n<!-- 🚀 -->\r\n'+L('crlf'),result([row('crlf')])],
];

function makePacket(text,captures){
  const b=Buffer.alloc(32+captures.length*36+captures.length*8);
  const u=(v,at)=>b.writeUInt32LE(v,at);
  [0x53425844,1,0,text.length,captures.length,captures.length,0,0].forEach((x,i)=>u(x,4*i));
  captures.forEach(({start,open,close},i)=>{
    [2,start+2,open-1,i,1,0xffffffff,open,close,close].forEach((x,j)=>u(x,32+36*i+4*j));
    u(open,32+captures.length*36+8*i);u(close-open,36+captures.length*36+8*i);
  });
  return b;
}
function findOpening(text,name){
  const start=text.indexOf('<a href="https://qa.invalid/'+name+'">');
  const open=text.indexOf('>',start)+1,close=text.indexOf('</a>',open);
  assert.ok(start>=0&&open>start&&close>open);
  return {start,open,close};
}
function packetChecks(){
  const input=L('first')+L('middle')+L('last');
  const captures=['first','middle','last'].map(s=>findOpening(input,s));
  const valid=makePacket(input,captures);
  assert.deepEqual(inspect(input,valid),P(input));
  const failures=[];
  for (const [label,at,value] of [
    ['input-size',12,input.length-1],['record-count',16,3+177004],['replay-span',32+36+12,0],
    ['not-earlier-parent',32+36+20,0],['broken-emit',32+36+32,captures[0].close],['span-outside-input',32+3*36+8+4,0xffff_ffff],
    ['inverted-attr',32+4,captures[0].open],['incorrect-span-total',20,99999],
  ]){
    const bad=Buffer.from(valid);bad.writeUInt32LE(value,at);
    let calls=0;
    const z=selectPacket(input,()=>bad,raw=>{assert.strictEqual(raw,input);calls++;return P(raw);});
    assert.deepEqual(z,{route:'packet',result:P(input)});assert.equal(calls,1);
    failures.push(label);
  }
  const badRoutes=[];
  for(const [label,producer,expected] of [
      ['truncated',()=>valid.subarray(0,valid.length-3),'packet'],['scanner-decline',()=>Buffer.alloc(0),'scanner'],
      ['transport-failed',()=>{throw Error('synthetic failure')},'transport']]){
    let calls=0;
    const v=selectPacket(input,producer,raw=>{assert.strictEqual(raw,input);calls++;return P(raw);});
    assert.deepEqual(v,{route:expected,result:P(input)});assert.equal(calls,1);
    badRoutes.push(label);
  }
  const gaps=[];
  // These are intentional limits of the detached reader, not production
  // faults: the syntactically valid corrupted packet can omit valid rows.
  const omitted=selectPacket(input,()=>makePacket(input,[captures[0],captures[2]]));
  assert.equal(omitted.route,'rust');
  assert.notDeepEqual(omitted.result,P(input));
  gaps.push('shape cannot prove a middle record was not omitted');
  const two=L('left','before')+L('more','after');
  const stale=makePacket(two,['left','more'].map(s=>findOpening(two,s)));
  const moved='<!-- place -->'+L('less','before')+L('end','after');
  const padded=moved.length>two.length ? two+' '.repeat(moved.length-two.length) : two;
  const sameLength=moved+' '.repeat(padded.length-moved.length);
  assert.equal(sameLength.length,padded.length);
  const oldValid=makePacket(padded,['left','more'].map(s=>findOpening(padded,s)));
  assert.notDeepEqual(P(sameLength),P(padded));
  // Distinct owner/request, equal UTF-16 count, same punctuation in spots,
  // but the old result covered only its first synthetic record.
  const simpleOld=L('left','before')+' '.repeat(L('more','after').length);
  const simpleNew=L('next','second')+L('more','after');
  assert.equal(simpleOld.length,simpleNew.length);
  const staleForNew=makePacket(simpleOld,[findOpening(simpleOld,'left')]);
  const z=selectPacket(simpleNew,()=>staleForNew);
  assert.equal(z.route,'rust');
  assert.notDeepEqual(z.result,P(simpleNew));
  assert.notDeepEqual(selectPacket(sameLength,()=>oldValid),{route:'rust',result:P(padded)});
  assert.deepEqual(inspect(two,stale),P(two));
  gaps.push('same-unit-count response from a different request must be transport-correlated; offset validation alone is insufficient');
  return {rejectRegistered:failures,routes:badRoutes,observableScopeGaps:gaps};
}

const seed=()=>({roots:{bar:[{id:'bar-identity',title:'Keep title',url:'HTTPS://QA.INVALID:443/duplicate',at:10}],
  other:[{id:'other-identity',title:'Original shelf URL',url:'https://qa.invalid/existing',tabFolderId:'existing-cafe',at:20}]},
  tabFolders:[{id:'existing-cafe',name:'Café',kind:'custom',parentId:null}]});
const appInput=F('Root',L('duplicate','replacement refused')+L('start','Start')+F('Empty'), 'PERSONAL_TOOLBAR_FOLDER=true')+
  F('Café',L('incoming','Incoming')+L('start','cross-folder duplicate refused')+F('Shelf',L('nested','Nested')))+A('file:///synthetic','Not HTTP');
const pinnedParsed=P(appInput);
const mergeSourcePath=path.join(dir,'browser-parity.js');
const mergeSource=fs.readFileSync(mergeSourcePath,'utf8');
const prodRequire=createRequire(mergeSourcePath);
function mergeParsed(input,parsed,bookmarks,now){
 const wanted=(in0)=>{assert.strictEqual(in0,input);return parsed;};
 const shim=specifier=>specifier==='./bookmark-html'?{...prodRequire(specifier),parseBookmarkFile:wanted}:prodRequire(specifier);
 const m={exports:{}};
 new Function('require','module','exports',mergeSource)(shim,m,m.exports);
 return m.exports.mergeBookmarkLibrary(input,bookmarks,now);
}
function shape(value){
 if(value===null)return null;
 const {bookmarks,added,foldersAdded}=value;
 const dict=new Map(bookmarks.tabFolders.map(f=>[f.id,f]));
 function name(id,depth=0){
   if(id==null)return [];
   assert.ok(depth<24&&dict.has(id));
   const f=dict.get(id);return [...name(f.parentId,depth+1),f.name];
 }
 return {added,foldersAdded,folders:bookmarks.tabFolders.map(f=>[f.root??null,name(f.id)]),
   bar:bookmarks.roots.bar.map(b=>[b.title,b.url,name(b.tabFolderId)]),
   other:bookmarks.roots.other.map(b=>[b.title,b.url,name(b.tabFolderId)])};
}
function mergeChecks(parsed){
 const saved=seed();
 const first=M(appInput,saved,123);
 const second=mergeParsed(appInput,parsed,saved,123);
 const expected={added:3,foldersAdded:2,folders:[[null,['Café']],['bar',['Empty']],[null,['Café','Shelf']]],
   bar:[['Keep title','HTTPS://QA.INVALID:443/duplicate',[]],['Start','https://qa.invalid/start',[]]],
   other:[['Original shelf URL','https://qa.invalid/existing',['Café']],['Incoming','https://qa.invalid/incoming',['Café']],
    ['Nested','https://qa.invalid/nested',['Café','Shelf']]]};
 for(const z of [first,second]){
   assert.deepEqual(shape(z),expected);
   assert.strictEqual(z.bookmarks.roots.bar[0],saved.roots.bar[0]);
   assert.strictEqual(z.bookmarks.roots.other[0],saved.roots.other[0]);
   assert.strictEqual(z.bookmarks.tabFolders[0],saved.tabFolders[0]);
   assert.equal(z.bookmarks.roots.other[1].tabFolderId,'existing-cafe');
   assert.strictEqual(M(appInput,z.bookmarks,999).bookmarks,z.bookmarks);
   assert.strictEqual(mergeParsed(appInput,parsed,z.bookmarks,999).bookmarks,z.bookmarks);
 }
 assert.equal(M(controls.find(x=>x[0].startsWith('parse all'))[1],seed()),null);
 return shape(first);
}
async function transferChecks(tmp){
 const filename=path.join(tmp,'literal-selected-file.html');
 const bad=path.join(tmp,'bounded-but-reencoding-fails.html');
 const oversized=path.join(tmp,'stat-too-large.html');
 await fsp.writeFile(filename,invalidFilenameBytes);
 await fsp.writeFile(bad,rawMalformedWhole);
 await fsp.writeFile(oversized,Buffer.alloc(0));await fsp.truncate(oversized,LIMIT+1);
 const event={}, profileA={accountId:'A',win:{}}, profileB={accountId:'B',win:{}};
 const data=new Map([['A',{bookmarks:seed()}],['B',{bookmarks:seed()}]]);
 let selected=filename,current=profileA,call,authorizations=0,reads=0,writes=0,revoke=-1,failSave=false,selection=undefined;
 registerBookmarkTransfer({
   ipcMain:{handle(ch,fn){assert.equal(ch,'dex:bookmark-transfer');call=fn;}},
   dialog:{showOpenDialog(){return selection||Promise.resolve({filePaths:[selected]});}},
   authorize(value){assert.strictEqual(value,event);authorizations++;if(authorizations===revoke)return profileB;return current;},
   read(state){reads++;return data.get(state.accountId);},
   commit(state,record,next){
     assert.strictEqual(data.get(state.accountId),record);
     if(record.bookmarks===next)return; // mirrors unchanged saveBookmarkChanges identity guard.
     if(failSave)throw Error('Could not save your bookmarks.');
     record.bookmarks=next;writes++;
   },
 });
 const invoke=()=>call(event,'import');
 const invReads=(readCount,writeCount)=>assert.deepEqual([reads,writes],[readCount,writeCount]);
 let finish;
 selection=new Promise(r=>{finish=r;});
 const pending=invoke();
 await assert.rejects(invoke(),/already open for this profile/);
 current={accountId:'A',win:{}}; // another window with the same account is still not the owner
 finish({filePaths:[filename]});await assert.rejects(pending,/page or profile changed/);
 current=profileA;selection=undefined;
 invReads(0,0);
 revoke=authorizations+3; // post-read authorize; any later read/save is a test failure
 await assert.rejects(invoke(),/page or profile changed/);
 invReads(0,0);revoke=-1;
 selected=oversized; await assert.rejects(invoke(),/file no larger than 10 MB/);invReads(0,0);
 selected=bad;await assert.rejects(invoke(),/could not be read or is nested too deeply/);invReads(1,0);
 selected=filename;failSave=true;await assert.rejects(invoke(),/Could not save your bookmarks/);invReads(2,0);
 const before=data.get('A').bookmarks;
 assert(!before.roots.other.some(r=>r.url==='https://qa.invalid/got'));
 failSave=false;
 assert.deepEqual(await invoke(),{added:1,foldersAdded:0});invReads(3,1);
 const after=data.get('A').bookmarks;
 assert.equal(after.roots.other.at(-1).title,'��A');
 assert.strictEqual(after.roots.other[0],before.roots.other[0]);
 assert.deepEqual(await invoke(),{added:0,foldersAdded:0});invReads(4,1);assert.strictEqual(data.get('A').bookmarks,after);
 assert.deepEqual(data.get('B').bookmarks,seed()); // distinct profile never mutated.
 assert.deepEqual(await fsp.readFile(filename),invalidFilenameBytes);
 assert.deepEqual((await fsp.readdir(tmp)).sort(),['bounded-but-reencoding-fails.html','literal-selected-file.html','stat-too-large.html']);
 return {authChecks:authorizations,isolatedReads:reads,successWrites:writes,
   covered:['same-profile wrong window after picker','same transaction lock released','profile mismatch after file read',
   'selected-byte hard cap','distinct decoded-byte guard','save failure no in-memory change','malformed-byte replacement',
   'idempotent replay no save','other account untouched','original selected file unchanged']};
}
(async()=>{
 const domain={stock:0,rust:0,scanner:0,input:0};
 const binary=binaryName?path.resolve(binaryName):null;
 for(const [label,raw,want,expectedRoute='rust'] of controls){
  try{
    const wire=Buffer.from(raw,'utf16le');
    assert.equal(wire.length,raw.length*2);assert.strictEqual(wire.toString('utf16le'),raw);
    assert.deepEqual(P(raw),want);domain.stock++;
    if(binary){
      const z=selectPacket(raw,html=>nativePacket(binary,html));
      assert.equal(z.route,expectedRoute);
      assert.deepEqual(z.result,want);
      domain[z.route]++;
    }
  }catch(e){e.message=label+': '+e.message;throw e;}
 }
 assert.deepEqual(domain,binary?{stock:20,rust:17,scanner:1,input:2}:{stock:20,rust:0,scanner:0,input:0});
 const projected=binary?selectPacket(appInput,x=>nativePacket(binary,x)):{route:'stock',result:pinnedParsed};
 if(binary)assert.equal(projected.route,'rust','merge graph corpus must execute the exact compiled scanner');
 assert.deepEqual(projected.result,pinnedParsed);
 const binarySha256=binary?createHash('sha256').update(fs.readFileSync(binary)).digest('hex'):null;
 const transferTemp=await fsp.mkdtemp(path.join(__dirname,'bookmark-stock-transfer-'));
 try{
   const msg={schema:1,stockGitBlob:STOCK_SHA,verifierSha,platform,node:version,binarySha256,fixtureSummary:domain,
    packet:packetChecks(),mergeRoute:projected.route,merge:mergeChecks(projected.result),
    transfer:await transferChecks(transferTemp),
    scope:binary?'standalone scanner/stock parser primitive parity and stock mocked-owner transfer; no browser path or speed':
      'source-only bookmark stock/experimental guard and real selected synthetic files with mocked owner; Rust binary not used'};
   console.log(JSON.stringify(msg,null,2));
 }finally{await fsp.rm(transferTemp,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1});
