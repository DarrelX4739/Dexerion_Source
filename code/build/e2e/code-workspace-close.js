'use strict';

const { randomUUID } = require('node:crypto');

// Every operation on the automation transport has its own Node-side deadline.
// An unsettled call is not retried, especially a potentially delivered click.
async function settle(promise, ms) {
  let timer;
  try {
    return await Promise.race([
      promise.then(value=>({status:'settled',value}),()=>({status:'rejected'})),
      new Promise(resolve=>{timer=setTimeout(()=>resolve({status:'deadline'}),ms);}),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function arm({ BrowserWindow }, { shell, id, token, input }) {
  const owner=BrowserWindow.getAllWindows().find(w=>!w.isDestroyed() && w.webContents.getURL()===shell);
  const view=owner?.contentView.children.find(v=>v.getVisible() && v.webContents?.id===id);
  const wc=view?.webContents;
  if(!owner?.isVisible() || !wc || wc.isDestroyed()) return 'owner-or-view-missing';
  const url=wc.getURL();
  if(!/^dexerion:\/\/artifact\?.*overlay=1.*edit=1/.test(url)) return 'wrong-document';
  const probe={owner,view,wc,url,input,trusted:false,dispatched:false,destroyed:false,crashed:false};
  const consoleWitness=event=>{if(event.message===token) probe.trusted=true;};
  const crashed=()=>{probe.crashed=true;};
  const destroyed=()=>{probe.destroyed=true;};
  wc.on('console-message',consoleWitness);
  wc.once('render-process-gone',crashed);
  wc.once('destroyed',destroyed);
  probe.cleanup=()=>{
    if(!wc.isDestroyed()){
      wc.removeListener('console-message',consoleWitness);
      wc.removeListener('render-process-gone',crashed);
      wc.removeListener('destroyed',destroyed);
    }
    delete globalThis[token];
  };
  globalThis[token]=probe;
  // Main retains the receipts after the renderer is destroyed.
  owner.focus();
  wc.focus();
  try {
    probe.point=await wc.executeJavaScript(input==='escape' ? `(() => {
      if(document.visibilityState!=='visible' || document.getElementById('actions')?.open) return null;
      document.addEventListener('keydown',event=>{
        if(event.key==='Escape' && event.isTrusted && !event.isComposing) console.info(${JSON.stringify(token)});
      },{once:true,capture:true});
      return { keyboard:true };
    })()` : `(() => {
      const el=document.getElementById('close');
      if(!el || el.disabled || document.visibilityState!=='visible') return null;
      const r=el.getBoundingClientRect();
      const x=Math.floor(r.x+r.width/2),y=Math.floor(r.y+r.height/2);
      if(!r.width || !r.height || !el.contains(document.elementFromPoint(x,y))) return null;
      el.addEventListener('click',event=>{
        if(event.isTrusted) console.info(${JSON.stringify(token)});
      },{once:true,capture:true});
      return {x,y};
    })()`);
  } catch {
    probe.cleanup();
    return 'renderer-arm-rejected';
  }
  if(!probe.point || wc.isDestroyed() || wc.getURL()!==url){
    probe.cleanup();
    return 'close-target-not-available';
  }
  return 'ready';
}

function dispatch(_electron, token) {
  const p=globalThis[token];
  if(!p?.point || p.owner.isDestroyed() || !p.owner.isVisible() || !p.owner.isFocused() ||
    p.wc.isDestroyed() || p.wc.getURL()!==p.url || !p.view.getVisible()) return 'target-changed';
  const children=p.owner.contentView.children;
  const index=children.indexOf(p.view);
  if(index<0) return 'view-detached-before-input';
  if(p.input==='escape'){
    p.wc.sendInputEvent({type:'keyDown',keyCode:'Escape'});
    if(!p.wc.isDestroyed()) p.wc.sendInputEvent({type:'keyUp',keyCode:'Escape'});
    p.dispatched=true;
    return 'submitted';
  }
  const bounds=p.view.getBounds(), zoom=p.wc.getZoomFactor();
  const point={x:Math.round(p.point.x*zoom),y:Math.round(p.point.y*zoom)};
  if(point.x<0 || point.y<0 || point.x>=bounds.width || point.y>=bounds.height)
    return 'outside-native-view';
  const absolute={x:point.x+bounds.x,y:point.y+bounds.y};
  if(children.slice(index+1).some(view=>{
    const {x,y,width,height}=view.getBounds();
    return view.getVisible() && absolute.x>=x && absolute.x<x+width && absolute.y>=y && absolute.y<y+height;
  })) return 'covered-native-view';
  p.wc.sendInputEvent({type:'mouseMove',...point});
  p.wc.sendInputEvent({type:'mouseDown',...point,button:'left',clickCount:1});
  p.wc.sendInputEvent({type:'mouseUp',...point,button:'left',clickCount:1});
  p.dispatched=true;
  return 'submitted';
}

async function observe(_electron, token) {
  const p=globalThis[token];
  if(!p) return null;
  const state=()=>({
    dispatched:p.dispatched,trusted:p.trusted,
    // Owner survival is required; application teardown cannot prove Close.
    detached:!p.owner.isDestroyed() && !p.owner.contentView.children.includes(p.view),
    destroyed:p.destroyed && p.wc.isDestroyed(),crashed:p.crashed,
  });
  const end=process.hrtime.bigint()+8_000_000_000n;
  let current=state();
  try {
    while(!(current.trusted && current.detached && current.destroyed) && process.hrtime.bigint()<end) {
      await new Promise(resolve=>setTimeout(resolve,35));
      current=state();
    }
    return current;
  } finally {
    p.cleanup();
  }
}

async function closeCodeWorkspace(app, shell, id, milestone, input='pointer') {
  if(!['pointer','escape'].includes(input)) throw new Error('Unsupported workspace Close input');
  const token='dex-close-receipt-'+randomUUID();
  const armed=await settle(app.evaluate(arm,{shell,id,token,input}),4000);
  milestone('overlay-close:arm:'+ (armed.value || armed.status));
  if(armed.value!=='ready') return null;
  const dispatched=await settle(app.evaluate(dispatch,token),2500);
  milestone('overlay-close:dispatch:'+ (dispatched.value || dispatched.status));
  // This reads surviving main/owner state, not the Close renderer's reply.
  const observed=await settle(app.evaluate(observe,token),9000);
  const s=observed.value;
  if(s) milestone('overlay-close:lifecycle:'+
    ['dispatched','trusted','detached','destroyed','crashed'].map(k=>k+'='+Number(s[k])).join(','));
  else milestone('overlay-close:lifecycle:'+observed.status);
  return s;
}

module.exports={closeCodeWorkspace};
