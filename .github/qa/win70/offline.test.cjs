'use strict';
const a=require('node:assert/strict'),test=require('node:test'),fs=require('node:fs'),p=require('node:path'),os=require('node:os');
const {EventEmitter}=require('node:events'),{createHash}=require('node:crypto'),{Readable}=require('node:stream');
const asar=require('../../../code/build/node_modules/@electron/asar');
const container='./inspect/payload/resources/app.asar',root='./win-probe/code';
const hash=b=>createHash('sha256').update(b).digest('hex');
a.equal(hash(fs.readFileSync(container)),require('./build-provenance.json').appAsarSha256);
for(const name of ['main.js','src/main/updater.js','src/main/graphics-restart.js','src/main/update-feed.js']){
 const bytes=asar.extractFile(container,name);
 a.ok(bytes.equals(fs.readFileSync(p.join(root,name))));
 a.equal(bytes.toString().replaceAll('\r\n','\n'),fs.readFileSync('../../../code/code/'+name,'utf8'));
}
const {createUpdater}=require(root+'/src/main/updater'),feed=require(root+'/src/main/update-feed');
const {identity}=require('../../../.github/updates/release.cjs');
const {verifyWindowsDownloadAlias}=require('../../../.github/updates/windows-download-alias.cjs');
const source='70d46ba4baf310747de845b6126f70f0045477c0',name=feed.FILES['win32-x64'];
const pkg=JSON.parse(asar.extractFile(container,'package.json'));
const actual='./'+name,sha256=require('./build-provenance.json').artifactSha256;
const fx=fs.readFileSync('../../../code/build/scripts/test-update-restart-recovery.cjs','utf8');
const bytes=Buffer.from(fx.match(/publicBytes = Buffer.from\('([0-9a-f]+)'/)[1],'hex');
const pub='-----BEGIN PUBLIC KEY-----\n'+bytes.toString('base64')+'\n-----END PUBLIC KEY-----';
const info=identity(12,3,source,pub,'1.0.0');
const meta={name,url:'https://release-assets.githubusercontent.com/fixture',expiresAt:Date.now()+300000,size:3,sha256:hash('exe')};
let network=0;
global.fetch=async()=>{network++;throw Error('unexpected request')};
test.after(()=>a.equal(network,0));
function trial(t,stamp,platform='win32-x64',version=pkg.version){
 const home=fs.mkdtempSync(p.join(os.tmpdir(),'dxqa-'));
 const profile=p.join(home,'profile.json');fs.writeFileSync(profile,'fixture');
 const app=new EventEmitter(),s={accept:true,mode:'ok',clock:Date.now(),calls:[],launches:0,downloads:0,errors:0};
 const record=v=>s.calls.push(v);
 app.isPackaged=true;app.getPath=()=>home;app.getVersion=()=>version;
 app.quit=()=>{record('quit');app.emit('before-quit')};app.relaunch=()=>record('relaunch');
 const u=createUpdater({app,info:stamp,profile:{data:{settings:{}}},platform,now:()=>s.clock,
 check:async()=>{record('check');return meta},
 openPrompt:async()=>{const c=s.ctrl=new AbortController();return {consent:Promise.resolve(s.accept),signal:c.signal,close:()=>c.abort(),error:()=>s.errors++,progress:()=>{if(s.mode==='cancel')c.abort()}}},
 download:(m,base,_,opts)=>feed.downloadInstaller(m,base,async()=>{
  s.downloads++;
  if(s.mode==='drop')return new Response(Readable.toWeb(Readable.from((async function*(){yield Buffer.from('e');throw Error('interrupted')})())));
  return new Response(({bad:'exx',short:'ex',long:'exee'})[s.mode]||'exe');
 },opts),
 launch:async(_,pl,obj)=>{s.launches++;a.equal(pl,'win32-x64');a.equal(fs.readFileSync(obj.file,'utf8'),'exe');record('launch');if(s.mode==='fail')throw Error('fixture')},
 showRecovery:async()=>record('recovery')});
 s.run=async()=> (await u.checkAndOffer({isDestroyed:()=>false},true)).state;
 s.status=u.status;
 s.empty=()=>a.deepEqual(fs.readdirSync(p.join(home,'updater-cache')) ,[]);
 s.close=async()=>{let held=0;const e={preventDefault(){held++}};app.emit('will-quit',e);app.emit('will-quit',e);a.equal(held,2);
 for(let i=0;i<100&&app.listenerCount('will-quit');i++)await new Promise(r=>setTimeout(r,5));
 a.equal(app.listenerCount('will-quit'),0);a.equal(app.listenerCount('before-quit'),0)};
 t.after(()=>{a.equal(fs.readFileSync(profile,'utf8'),'fixture');fs.rmSync(home,{recursive:true,force:true})});
 return s;
}
test('actual ASAR has no enrollment, manual check unsupported before transport',async t=>{
 a.equal(pkg.version,'1.0.0');a.ok(!asar.listPackage(container).some(x=>x.endsWith('update-build-info.json')));
 const f=trial(t,null);a.deepEqual(f.status(),{supported:false,build:null,busy:false});a.equal(await f.run(),'unsupported');a.deepEqual(f.calls,[]);
});
test('offline alias contract distinguishes historical bytes from QA',()=>{
 const digest='sha256:'+sha256,size=require('./build-provenance.json').artifactBytes;
 const pair=[name,'Main_Exe_Dexerion.exe'].map(name=>({name,digest,size,state:'uploaded'}));
 verifyWindowsDownloadAlias(pair,digest,size);
 const legacy=fs.readFileSync('../../../installer/FINAL_HASHES.txt','utf8');
 pair[1].digest='sha256:'+legacy.match(/SHA-256: ([0-9A-F]{64})/)[1].toLowerCase();
 pair[1].size=130900405;
 a.throws(()=>verifyWindowsDownloadAlias(pair,digest,size),/incorrect Windows download bytes/);
});
test('public fixture identity arithmetic, tag, exact version and bounds',t=>{
 a.equal(info.build,3075);a.equal(feed.releaseTag(info.build,source),'dexerion-build-3075-70d46ba4baf3');
 a.deepEqual(trial(t,info).status(),{supported:true,busy:false,version:'1.0.0',build:3075});
 for(const params of [[0,0,source],[1,256,source],[1,0,source.slice(1)]])a.throws(()=>identity(...params,pub,'1.0.0'));
 for(const v of ['01.0.0','1.2','1.2.3-beta','1.0.0 '])a.equal(feed.parseReleaseVersion(v),null);
});
for(const [label,stamp,pl,ver] of [['missing public metadata',{...info,publicKey:null}],['bad build',{...info,build:0}],['bad source',{...info,source:'abc'}],['version mismatch',info,'win32-x64','1.0.1'],['unsupported architecture',info,'win32-arm64']])
 test('in-memory identity refused: '+label,async t=>{const f=trial(t,stamp,pl,ver);a.equal(await f.run(),'unsupported');a.deepEqual(f.calls,[])});
test('real QA bytes through offline download pipeline, exact length and digest; never launch',async t=>{
 const dir=fs.mkdtempSync(p.join(os.tmpdir(),'dx-bytes-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 let progress=0;
 const result=await feed.downloadInstaller({...meta,size:require('./build-provenance.json').artifactBytes,sha256},dir,async()=>new Response(Readable.toWeb(fs.createReadStream(actual))),{onProgress:v=>{a.ok(v>=progress&&v<=1);progress=v}});
 a.equal(progress,1);a.equal(hash(fs.readFileSync(result.file)),sha256);a.equal(p.basename(result.file),name)
});
test('refusal before download',async t=>{const f=trial(t,info);f.accept=false;a.equal(await f.run(),'dismissed');a.equal(f.downloads,0);a.equal(f.launches,0)});
for(const mode of ['bad','short','long','drop','cancel'])test('clean staging and one fresh retry after '+mode,async t=>{
 const f=trial(t,info);f.mode=mode;
 a.equal(await f.run(),mode==='cancel'?'dismissed':'error');a.equal(f.launches,0);f.empty();
 if(mode!=='cancel'){a.equal(f.errors,1);a.equal(await f.run(),'busy');f.ctrl.abort()}
 a.equal(f.status().busy,false);f.mode='ok';a.equal(await f.run(),'restarting');a.equal(f.launches,0);
 a.equal(await f.run(),'busy');await f.close();a.equal(f.launches,1);a.equal(f.downloads,2);a.deepEqual(f.calls.slice(-3),['quit','launch','quit']);
});
for(const mode of ['expire','fail'])test('pre-install recovery with repeated quit notification: '+mode,async t=>{
 const f=trial(t,info);f.mode=mode;a.equal(await f.run(),'restarting');if(mode==='expire')f.clock=meta.expiresAt;
 await f.close();f.empty();a.equal(f.launches,mode==='fail'?1:0);
 a.deepEqual(f.calls.slice(-3),['recovery','relaunch','quit']);a.equal(f.status().busy,false);
});
