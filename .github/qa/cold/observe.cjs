'use strict';
const fs=require('node:fs'),path=require('node:path');
module.exports=async function observe(app,win,label,phase){
 const dir=process.env.CAPTURE_OUT;
 const base=path.join(dir,label+'-'+phase);
 const doc={};
 try{
  Object.assign(doc,await win.evaluate(async()=>{
   const state=await window.dexerion.invoke('dex:get-state');
   const tab=state.tabs.find(t=>t.id===state.active);
   return {active:!!tab,settings:/^dexerion:\/\/settings(?:[/?#]|$)/.test(tab?.url||''),loading:!!tab?.loading,tabs:state.tabs.length};
  }));
  const owner=await app.browserWindow(win);
  const ownerId=await owner.evaluate(w=>w.id);
  await owner.dispose();
  Object.assign(doc,await app.evaluate(async({BrowserWindow,webContents},id)=>{
   const known=url=>/^dexerion:\/\/(settings|welcome|newtab|onboarding|bookmarks|privacy|sessions|reading|recently-closed|task-references)(?:[/?#]|$)/.exec(url)?.[1]||
     (/options-menu\.html/.test(url)?'options':/shell\.html/.test(url)?'shell':'other');
   const windows=BrowserWindow.getAllWindows();
   const children=windows.flatMap(w=>w.contentView.children.map(c=>({w,c})));
   const views=[];
   for(const wc of webContents.getAllWebContents().slice(0,12)){
    const child=children.find(v=>v.c.webContents===wc);
    const route=known(wc.getURL());
    const v={route,id:wc.id,attached:!!child,owned:child?.w.id===id,
     visible:child?.c.getVisible(),bounds:child?.c.getBounds(),loading:wc.isLoadingMainFrame(),busy:wc.isLoading(),crashed:wc.isCrashed()};
    views.push(v);
    if(route==='settings'&&!v.crashed){
     try{
      v.dom=await Promise.race([wc.executeJavaScript(`(()=>{
       const s=document.querySelector('.settings-links');
       const section=id=>{const el=document.getElementById(id);return {canonical:[...(s?.querySelectorAll('a')||[])].some(a=>['dexerion://settings#'+id,'dexerion://settings/#'+id].includes(a.getAttribute('href'))),link:!!s?.querySelector('a[href="#'+id+'"]'),exists:!!el,shown:!!el?.getClientRects().length}};
       return {ready:document.readyState,hidden:document.hidden,links:s?.children.length||0,
        about:section('about'),library:section('library-tools'),hasTitle:!!document.title,
        settingsTitle:/settings/i.test(document.title),err:!!document.querySelector('#main-frame-error'),
        nodes:document.body?.childElementCount,index:!!document.querySelector('.settings-index'),width:innerWidth,height:innerHeight}
      })()`),new Promise(r=>setTimeout(()=>r('pending'),1200))]);
     }catch{v.dom='unavailable'}
    }
   }
   return {count:windows.length,owner:id,children:children.length,views};
  },ownerId));
 }catch{doc.incomplete=true}
 if(label==='settings-library' && phase==='menu'){
  const previous=fs.existsSync(base+'.json')?JSON.parse(fs.readFileSync(base+'.json','utf8')).choices:[];
  const elapsed=await win.evaluate(()=>lastAct==='settings'?Math.min(60000,Math.max(0,Date.now()-lastActT)):null);
  doc.choices=[...previous,{elapsed,insideGuard:elapsed!==null && elapsed<350}].slice(-6);
 }
 fs.writeFileSync(base+'.json',JSON.stringify(doc));
 if(phase==='end')require('child_process').execFileSync('python3',['-B',process.env.SHOT,base+'.png']);
};
