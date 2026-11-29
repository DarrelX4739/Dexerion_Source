'use strict';
// Exact-pinned Electron smoke; no display, production account or external request.
// The production tab lifecycle and sizing functions are used unchanged.
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {once}=require('node:events'); const {spawnSync}=require('node:child_process');
const appRoot=process.env.DEX_TEXT_TEST_APP_ROOT||path.join(__dirname,'../../code');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
function parent(){
 const binary=process.env.DEX_TEXT_TEST_ELECTRON||require(path.join(appRoot,'../build/node_modules/electron'));
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'dex-text-test-'));
 try {
  for(const phase of ['seed','relaunch']){
   const argv=['--headless','--disable-gpu','--site-per-process','--user-data-dir='+dir];
   if(process.platform==='linux')argv.push('--ozone-platform=headless');
   const p=spawnSync(binary,[...argv,__filename,dir,phase],{encoding:'utf8',timeout:45000,windowsHide:true});
   if(p.stdout)process.stdout.write(p.stdout);
   if(p.status!==0&&p.stderr)process.stderr.write(p.stderr);
   if(p.error)throw p.error;assert.equal(p.status,0,phase+': electron exit '+p.status+' '+p.signal);
  }
 }finally{fs.rmSync(dir,{recursive:true,force:true,maxRetries:8,retryDelay:150});}
}
const base='https://alpha.example/';
const BODY='<main role="main"><p id=prose>DXPRINTPROFILE <a id=inline href=#section>inline phrase</a></p>'+
 '<p id=rtl dir=rtl>قراءة النص</p><p id=cjk>静かな文章</p><p id=site>Fixed site text</p><p id=relative>Authored relative</p>'+
 '<p id=layer>Hidden layered</p><p id=directzero>Hidden inline</p><section id=hidden><p id=inheritedzero>Hidden inherited</p></section>'+
 '<p id=pseudo>Generated zero</p><p id=emptyhost></p><div id=webapp>Application text</div>'+
 '<p id=media>Photo <img id=picture src=/i.svg alt=""></p><img id=rempicture src=/i.svg alt="">'+
 '<p id=withcontrol>Preface <input id=editor aria-label="Draft"></p><div contenteditable><p id=editing>Editable text</p></div>'+
 '<blockquote id=outer><p id=nested>Nested prose</p></blockquote><p id=decor>Icon <span></span></p></main>';
const STYLES='body{font:16px Arial;margin:0}p,blockquote{margin:2px 0;white-space:nowrap} '+
 '#site{font:20px Georgia} #relative{font:1.2em monospace} @layer legacy{#layer{font-size:0}} #hidden{font-size:0} '+
 '#pseudo::before,#pseudo::after{content:"Hidden";font-size:0;display:inline-block;width:1em}'+
 '#picture{width:3em;height:12px}#rempicture{width:3rem;height:12px} #rtl,#cjk{font-family:sans-serif} '+
 '#decor span::before{content:"";display:inline-block;width:3em}iframe{width:420px;height:85px}';
function route({url}) {
 const u=new URL(url);
 if(u.pathname==='/plain')return new Response('A raw plain text document for Dexerion.\nSecond line.',{headers:{'content-type':'text/plain;charset=utf-8'}});
 if(u.pathname==='/s.css')return new Response(STYLES,{headers:{'content-type':'text/css'}});
 if(u.pathname==='/i.svg')return new Response('<svg xmlns="http://www.w3.org/2000/svg" width="16" height="8"><rect width="16" height="8"/></svg>',{headers:{'content-type':'image/svg+xml'}});
 const head='<!doctype html><meta charset=utf-8><link rel="stylesheet" href="/s.css">';
 const children=u.pathname==='/'?'<iframe id=same src=/same></iframe><iframe id=cross src=https://beta.example/cross></iframe>'+
  '<iframe sandbox="allow-same-origin" id=limited src=/limited></iframe>':
  u.pathname==='/cross'?'<iframe src=/inside></iframe><iframe src=https://gamma.example/nested></iframe>':'';
 return new Response(head+BODY+children,{headers:{'content-type':'text/html;charset=utf-8',
  'content-security-policy':"default-src 'none'; img-src 'self'; style-src 'self'; script-src 'none'; frame-src https:;"}});
}
function sample(doc=document){
 const result={};for(const id of ['prose','inline','rtl','cjk','site','relative','layer','directzero','inheritedzero','pseudo','webapp','media','picture','rempicture','withcontrol','editing','nested','decor']){
  const node=doc.getElementById(id),cs=doc.defaultView.getComputedStyle(node),r=doc.createRange();r.selectNodeContents(node);
  const rect=node.tagName==='IMG'?node.getBoundingClientRect():r.getBoundingClientRect();
  result[id]={size:cs.fontSize,family:cs.fontFamily,w:Math.round(rect.width*64)/64,h:Math.round(rect.height*64)/64};
 }
 const pseudo=doc.getElementById('pseudo');
 result.pseudoZero=['::before','::after'].map(p=>doc.defaultView.getComputedStyle(pseudo,p).width);
 result.emPictureIntrinsic=doc.getElementById('picture').naturalWidth;
 return result;
}
const js='('+sample.toString()+')()';
async function electron(){
 const {app,WebContentsView,session}=require('electron');
 const {applyToTabs,bindTabDocuments}=require(path.join(appRoot,'src/main/text-size'));
 const {ProfileStore}=require(path.join(appRoot,'src/main/profile'));
 const pathArg=process.argv.at(-2),phase=process.argv.at(-1);
 assert.ok(['seed','relaunch'].includes(phase)&&path.basename(pathArg).startsWith('dex-text-test-'));assert.ok(!process.argv.includes('--no-sandbox'));
 app.setPath('userData',pathArg);const watchdog=setTimeout(()=>app.exit(124),34000);
 await app.whenReady();const store=new ProfileStore();store.load();const cfg=store.data.settings;
 const sessions=[session.defaultSession,session.fromPartition('persist:dexacc-reader-test')];
 for(const s of sessions)await s.protocol.handle('https',route);
 const pdfTool=spawnSync('pdftotext',['-v'],{encoding:'utf8',windowsHide:true});
 // Windows runners ship Xpdf under the same name. Only Poppler supports the
 // exact bbox output used here. Always exercise native PDF export regardless.
 const hasBbox=/\bpoppler\b/i.test(String(pdfTool.stdout)+String(pdfTool.stderr));
 if(process.platform==='linux'&&process.env.CI) assert.ok(hasBbox,'CI requires Poppler bbox diagnostics');
 const A={tabs:new Map()},B={tabs:new Map()},windows=new Map([[0,A],[1,B]]);
 async function open(owner,key,si,zoom){
  const view=new WebContentsView({webPreferences:{session:sessions[si],sandbox:true,contextIsolation:true,nodeIntegration:false,offscreen:true}});
  view.setBounds({x:0,y:0,width:1200,height:850});const wc=view.webContents;
  assert.equal(wc.getLastWebPreferences().sandbox,true);owner.tabs.set(key,{view});
  bindTabDocuments(wc,()=>cfg.fontSize);await wc.loadURL(base);wc.setZoomFactor(zoom);
  await wc.executeJavaScript('document.getElementById("directzero").style.fontSize="0px"');
  await wc.executeJavaScript('(()=>{const host=document.getElementById("emptyhost"),root=host.attachShadow({mode:"closed"}),s=new CSSStyleSheet();s.replaceSync("i{font-size:0}img{width:3em;height:12px}");root.adoptedStyleSheets=[s];root.innerHTML="<i>Hidden shadow text</i><img alt>";window.measureShadow=()=>{let r=document.createRange();r.selectNodeContents(root.querySelector("i"));return [r.getBoundingClientRect().width,root.querySelector("img").getBoundingClientRect().width]};})()');
  await wait(130);return wc;
 }
 function frameRows(wc){return wc.mainFrame.framesInSubtree.filter(f=>!f.url.endsWith('/limited'));}
 async function all(wc){
  const frames=frameRows(wc);assert.equal(frames.length,5);assert.equal(new Set(frames.map(f=>f.processId)).size,3);
  const out={};for(const f of frames)out[f.url]=await f.executeJavaScript(js);
  out.limited=await wc.executeJavaScript('('+sample.toString()+')(document.querySelector("#limited").contentDocument)');
  return out;
 }
 async function expectProse(wc,size){
  const target={small:16,medium:18.56,large:21.12}[size];let value;
  for(let i=0;i<30;i++){value=await wc.executeJavaScript('parseFloat(getComputedStyle(document.getElementById("prose")).fontSize)');if(Math.abs(value-target)<.05)return;await wait(20);}
  assert.fail('expected '+target+'px, actual '+value);
 }
 async function change(size,...views){
  cfg.fontSize=size;await applyToTabs(windows,size);
  for(const v of views){await expectProse(v,size);assert.equal(v.getZoomFactor(),v.session===sessions[0]?1.25:1);}
 }
 function compare(a,b,ratio){
  const main=a[base],other=b[base];const changes=['prose','inline','rtl','cjk','pseudo','nested'];
  for(const id of changes){assert.ok(Math.abs(other[id].w/main[id].w-ratio)<.035,'reading ratio '+id+' '+other[id].w+'/'+main[id].w);assert.equal(main[id].family,other[id].family);}
  for(const id of ['site','relative','layer','directzero','inheritedzero','webapp','media','picture','rempicture','withcontrol','editing','decor','emPictureIntrinsic','pseudoZero'])
    assert.deepEqual(other[id],main[id],id+' stays under site control');
  for(const id of ['layer','directzero','inheritedzero'])assert.equal(other[id].w,0,id+' must remain hidden');
  assert.deepEqual(other.pseudoZero,['0px','0px']);assert.equal(other.emPictureIntrinsic,16);
  for(const key of Object.keys(a))if(key!==base)assert.deepEqual(a[key],b[key],key+' is outside top-document USER origin');
 }
 async function pdfWords(wc){
  const pdf=await wc.printToPDF({printBackground:true});
  assert.equal(pdf.subarray(0,5).toString(),'%PDF-');
  if(!hasBbox)return null;
  const dir=fs.mkdtempSync(path.join(pathArg,'print-'));
  try {
   const input=path.join(dir,'sample.pdf'),output=path.join(dir,'boxes.html');
   fs.writeFileSync(input,pdf);
   const r=spawnSync('pdftotext',['-bbox',input,output],{encoding:'utf8',windowsHide:true});
   if(r.error?.code==='ENOENT')return null;
   if(r.error)throw r.error;
   assert.equal(r.status,0,r.stderr);return fs.readFileSync(output,'utf8').split('\n').filter(x=>x.includes('>DXPRINTPROFILE<')).sort();
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
 }
 async function close(owner,key){const wc=owner.tabs.get(key).view.webContents;owner.tabs.set(key,{view:null});const done=once(wc,'destroyed');wc.close();await done;}
 if(phase==='seed'){
  assert.equal(cfg.fontSize,'small');const a=await open(A,'a',0,1.25),b=await open(B,'b',1,1);
  const [baseA,baseB]=[await all(a),await all(b)];const print=await pdfWords(a);
  if(print)assert.ok(print.length>=3,'PDF includes root and child documents');
  await a.executeJavaScript('(()=>{const n=document.getElementById("editor");n.value="a draft";n.focus();n.setSelectionRange(2,4)})()');
  await close(B,'b');await change('medium',a);
  const ma=await all(a);compare(baseA,ma,1.16);
  const woke=await open(B,'b',1,1);await expectProse(woke,'medium');compare(baseB,await all(woke),1.16);
  await change('large',a,woke);const la=await all(a);compare(baseA,la,1.32);compare(baseB,await all(woke),1.32);
  assert.deepEqual(await a.executeJavaScript('measureShadow()'),[0,48],'empty closed shadow host is unstyled');
  assert.deepEqual(await a.executeJavaScript('(()=>{const n=document.activeElement;return[n.id,n.value,n.selectionStart,n.selectionEnd]})()'),['editor','a draft',2,4]);
  const dyn=await a.executeJavaScript('(()=>{const p=document.createElement("p");p.textContent="Dynamic article";document.querySelector("main").append(p);const before=getComputedStyle(p).fontSize;const img=document.createElement("img");img.style.width="3em";p.append(img);const out=[before,getComputedStyle(p).fontSize,img.getBoundingClientRect().width];p.remove();return out})()');
  assert.deepEqual(dyn,['21.12px','16px',48]);
  const afterPrint=await pdfWords(a);if(print)assert.deepEqual(afterPrint,print,'real PDF word boxes are unchanged across all frames');
  await change('small',a,woke);assert.deepEqual(await all(a),baseA);assert.deepEqual(await all(woke),baseB);
  const plain=new WebContentsView({webPreferences:{session:sessions[0],sandbox:true,contextIsolation:true,nodeIntegration:false,offscreen:true}});
  A.tabs.set('plain',{view:plain});bindTabDocuments(plain.webContents,()=>cfg.fontSize);await plain.webContents.loadURL(base+'plain');
  const plainSize=()=>plain.webContents.executeJavaScript('getComputedStyle(document.querySelector("pre")).fontSize');
  const plainRows=[await plainSize()];for(const sz of ['medium','large','small']){cfg.fontSize=sz;await applyToTabs(windows,sz);plainRows.push(await plainSize());}
  assert.deepEqual(plainRows,['13px','15.08px','17.16px','13px'],'renderer-owned text/plain Viewer scales without touching authored code editors');
  console.log('Electron '+process.versions.electron+' / Chromium '+process.versions.chrome+'; prose CSS px widths '+[baseA,ma,la,await all(a)].map(v=>v[base].prose.w).join(' → '));
  console.log('PASS: live mixed prose + link; author, hidden, media, frame, zoom, keyboard/input + Small restore. PDF: '+(print?print.length+' identical word boxes':'native exports verified; Poppler bbox unavailable'));
  await change('large',a,woke);assert.equal(store.saveNow(),true,store.lastError);
 }else{
  assert.equal(cfg.fontSize,'large');const a=await open(A,'restarted',0,1.25);await expectProse(a,'large');const large=await all(a);
  await change('small',a);const small=await all(a);compare(small,large,1.32);
  console.log('PASS: separate Electron process restores Large on a new tab; Small restores the original.');
 }
 clearTimeout(watchdog);for(const x of windows.values())for(const t of x.tabs.values())if(t.view)t.view.webContents.close();app.exit(0);
}
if(process.versions.electron)electron().catch(e=>{console.error(e);require('electron').app.exit(1);});else parent();
