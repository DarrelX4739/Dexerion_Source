'use strict';
// Standalone disposable Windows integration, not part of the app or installer.
const assert = require('node:assert/strict');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const fs=require('node:fs');
const http=require('node:http');
const {once}=require('node:events');
const os=require('node:os');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {_electron:electron,expect}=require('@playwright/test');
const {extractFile}=require('@electron/asar');

const BODY='<!DOCTYPE html><meta charset=utf-8><title>Local fullscreen control</title><button id="fs" style="width:240px;height:120px">Full screen</button><script>const b=document.getElementById("fs");b.dataset.result="ready";b.onclick=async e=>{b.dataset.result=e.isTrusted?"clicked":"untrusted";if(!e.isTrusted)return;try{if(document.fullscreenElement)await document.exitFullscreen();else await document.documentElement.requestFullscreen();b.dataset.result="fulfilled";}catch{b.dataset.result="rejected";}};</script>';
const SHA=/^[a-f0-9]{64}$/;
const full=(browser,url,test)=>browser.evaluate(async ({BrowserWindow,webContents,screen},{url,test})=>{
  const shell = BrowserWindow.getAllWindows().filter(w=>!w.isDestroyed()&&w.webContents.getURL().includes('/renderer/shell.html'));
  if(shell.length!==1) throw Error('taskbar_shell_not_unique');
  const w=shell[0];
  if(test==='bounds'){
    const matched=screen.getDisplayMatching(w.getBounds());
    return {bounds:w.getBounds(),full:w.isFullScreen(),max:w.isMaximized(),
            display:matched.bounds,work:matched.workArea,scale:matched.scaleFactor};
  }
  const targets=webContents.getAllWebContents().filter(c=>c.getURL()===url);
  if(targets.length!==1)throw Error('taskbar_fixture_not_unique');
  const target=targets[0];
  if(test==='stale'){
    const display=screen.getDisplayMatching(w.getBounds());
    if(globalThis.__dxTaskbarFixture||w.isMaximized()||w.isFullScreen())throw Error('taskbar_fixture_wrong_state');
    const a=Object.getOwnPropertyDescriptor(w,'getNormalBounds');
    const b=Object.getOwnPropertyDescriptor(w,'setBounds');
    const prior=w.setBounds.bind(w);
    const rows=[];
    Object.defineProperty(w,'getNormalBounds',{configurable:true,value:()=>({...display.bounds})});
    Object.defineProperty(w,'setBounds',{configurable:true,value:(rect,...args)=>{
      rows.push({...rect});
      return prior(rect,...args);
    }});
    globalThis.__dxTaskbarFixture={a,b,rows};
    return true;
  }
  if(test==='finish'){
    const item=globalThis.__dxTaskbarFixture;
    if(!item)throw Error('taskbar_fixture_not_armed');
    for(const [key,value] of [['getNormalBounds',item.a],['setBounds',item.b]]){
      if(value)Object.defineProperty(w,key,value);
      else delete w[key];
    }
    delete globalThis.__dxTaskbarFixture;
    return item.rows;
  }
  if(test==='click' || test==='state' || test==='visible'){
    const views=w.contentView.children.filter(v=>v.webContents===target);
    const visible=views.length===1&&views[0].getVisible()&&!w.isMinimized()&&w.isVisible();
    if(test==='visible')return visible;
    if(!visible)throw Error('taskbar_fixture_not_visible');
    const hit=await target.executeJavaScript('(() => {const b=document.querySelector("#fs");const r=b.getBoundingClientRect();const x=Math.round(r.x+r.width/2),y=Math.round(r.y+r.height/2);return {x,y,top:document.elementFromPoint(x,y)===b,result:b.dataset.result}})()');
    if(test==='state')return ['ready','clicked','untrusted','fulfilled','rejected'].includes(hit?.result)?hit.result:'unknown';
    if(!hit?.top||hit.x<20||hit.x>275||hit.y<20||hit.y>175)throw Error('taskbar_click_out_of_bounds');
    w.focus();
    target.focus();
    if(BrowserWindow.getFocusedWindow()!==w||!w.isFocused())throw Error('taskbar_window_not_foreground');
    const r=views[0].getBounds(), hwnd=w.getNativeWindowHandle();
    if(!Buffer.isBuffer(hwnd)||hwnd.length!==8)throw Error('taskbar_native_handle');
    return {x:r.x+hit.x,y:r.y+hit.y,hwnd:hwnd.readBigUInt64LE().toString(),pid:process.pid};
  }
  throw Error('taskbar_invalid_fixture_operation');
},{url,test});

const fits=(v,a)=>v.x>=a.x&&v.y>=a.y&&v.x+v.width<=a.x+a.width&&v.y+v.height<=a.y+a.height;
const signature=p=>createHash('sha256').update(p).digest('hex');

let phase='admission';
async function run(){
  assert.equal(process.platform,'win32');
  assert.equal(process.env.GITHUB_ACTIONS,'true');
  assert.equal(process.env.GITHUB_REPOSITORY,'DarrelX4739/Dexerion_Source');
  assert.equal(process.env.GITHUB_REF,'refs/heads/E-dev');
  const exe=process.env.DEX_TASKBAR_REVIEW_EXE;
  assert(path.isAbsolute(exe||'')&&fs.statSync(exe).isFile()&&path.basename(exe)==='Dexerion.exe');
  const archive=path.join(path.dirname(exe),'resources','app.asar');
  const fileHash=process.env.DEX_TASKBAR_EXPECTED_BROWSER_SOURCE;
  assert(SHA.test(fileHash||''));
  phase='archive_readback';
  const packedHash=signature(extractFile(archive,path.join('src','main','browser.js')));
  assert.equal(packedHash,fileHash,'Unexpected packaged browser hash: '+packedHash);
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'dex-taskbar-private-'));
  fs.writeFileSync(path.join(root,'settings.json'),JSON.stringify({welcomeDaily:false,whatsNewSeenVersion:'1.0.0'}));
  let app=null,authority,armed=false,url,clickOutcome='not_checked';
  const srv=http.createServer((req,res)=>{
    if(req.method!=='GET'||req.headers.host!==authority||req.url!=='/fullscreen'){
      res.writeHead(404,{Connection:'close'}).end();return;
    }
    const digest=createHash('sha256').update(BODY.split('<script>')[1].split('</script>')[0]).digest('base64');
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store',
      'Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-"+digest+"'; connect-src 'none'; frame-ancestors 'none'",Connection:'close'}).end(BODY);
  });
  try {
    const listening=once(srv,'listening');srv.listen(0,'127.0.0.1');await listening;
    authority='127.0.0.1:'+srv.address().port;
    url='http://'+authority+'/fullscreen';
    phase='launch';
    app=await electron.launch({executablePath:exe,cwd:path.dirname(exe),chromiumSandbox:true,
           args:['--user-data-dir='+root,url],env:{...process.env},timeout:120000});
    phase='app_identity';
    const identity=await app.evaluate(({app},p)=>{
      const path=process.getBuiltinModule('path');
      return {packaged:app.isPackaged,archive:path.relative(p.archive,app.getAppPath()),
              profile:path.relative(p.root,app.getPath('userData')),version:process.versions.electron};
    },{archive,root});
    assert.deepEqual(identity,{packaged:true,archive:'',profile:'',version:'44.11.6'});
    phase='shell_ready';
    const win=await app.firstWindow();
    await expect.poll(()=>win.url(),{timeout:15000}).toMatch(/\/renderer\/shell\.html/);
    await expect.poll(()=>win.evaluate(()=>Boolean(window.dexerion)),{timeout:15000}).toBe(true);
    phase='local_fixture_ready';
    await expect.poll(()=>app.evaluate(({webContents},u)=>webContents.getAllWebContents().some(x=>x.getURL()===u&&!x.isLoading()),url),
       {timeout:15000}).toBe(true);
    // A preloaded renderer or loaded-but-background tab is insufficient.
    // Normal external-link startup selects the page after session restore.
    await expect.poll(()=>full(app,url,'visible'),{timeout:12000}).toBe(true);
    phase='desktop_work_area';
    const state=await full(app,url,'bounds');
    assert.equal(state.scale,1);
    assert.equal(state.full,false);
    assert.equal(state.max,false);
    assert.equal(state.work.x,state.display.x);
    assert.equal(state.work.width,state.display.width);
    assert.equal(state.work.y,state.display.y);
    assert(state.display.height>state.work.height+12);
    const x=state.work.x+Math.floor(state.work.width/2),y=state.work.y+state.work.height+
       Math.floor((state.display.height-state.work.height)/2);
    const observer=async()=>await promisify(execFile)('powershell.exe',['-NoProfile','-NonInteractive',
        '-File',path.join(__dirname,'taskbar-witness.ps1'),String(x),String(y)],{timeout:12000,windowsHide:true});
    phase='explorer_before';
    assert.equal(String((await observer()).stdout).trim(),'TASKBAR_HIT');
    phase='fullscreen_enter';
    const click=async()=>{
      const {x,y,hwnd,pid}=await full(app,url,'click');
      assert(Number.isInteger(x)&&x>=0&&x<=8192&&Number.isInteger(y)&&y>=0&&y<=8192);
      assert(Number.isInteger(pid)&&pid>4&&pid<=0x7fffffff&&/^[1-9][0-9]{0,19}$/.test(hwnd)&&BigInt(hwnd)<=0x7fffffffffffffffn);
      const ps=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
      const result=await promisify(execFile)(ps,['-NoLogo','-NoProfile','-NonInteractive','-File',
        path.join(__dirname,'taskbar-click.ps1')],{timeout:10000,windowsHide:true,maxBuffer:4096,
        env:{...process.env,DEX_TASKBAR_CLICK_PID:String(pid),DEX_TASKBAR_CLICK_HWND:hwnd,
          DEX_TASKBAR_CLICK_X:String(x),DEX_TASKBAR_CLICK_Y:String(y),DEX_TASKBAR_CLICK_ACTION:'click',
          DEX_TASKBAR_CLICK_IMAGE:exe}});
      assert.equal(String(result.stdout).trim(),'owned');
    };
    try {
      await full(app,url,'stale');
      armed=true;
      await click();
      await expect.poll(async()=>(await full(app,url,'bounds')).full,{timeout:8000}).toBe(true);
      phase='fullscreen_exit';
      await click();
      await expect.poll(async()=>(await full(app,url,'bounds')).full,{timeout:10000}).toBe(false);
    } catch (error) {
      clickOutcome=await full(app,url,'state').catch(()=> 'unknown');
      console.error('DEX_TASKBAR_FIXTURE '+clickOutcome);
      throw error;
    }
    // Let the original 400ms self-heal path settle before checking native bounds.
    await new Promise(r=>setTimeout(r,700));
    phase='bounds_check';
    const finished=await full(app,url,'bounds');
    const attempted=await full(app,url,'finish');armed=false;
    assert(attempted.length>0&&attempted.every(r=>fits(r,state.work)));
    assert(fits(finished.bounds,state.work));
    assert.equal(finished.max,false);
    phase='explorer_after';
    assert.equal(String((await observer()).stdout).trim(),'TASKBAR_HIT');
    phase='receipt';
    process.stdout.write('DEX_TASKBAR_NATIVE '+JSON.stringify({status:"qualified",nativeFullscreenEntered:true,
      savedWindowUsedStaleDisplayBounds:true,restoredWithinWorkArea:true,explorerTaskbarHitBefore:true,
      explorerTaskbarHitAfter:true,dpiScale:state.scale,siteFixtureOnly:true,
      browserSourceSha256:fileHash})+'\n');
  }finally{
    if(app&&armed) await full(app,url,'finish').catch(()=>{});
    if(app)await app.close().catch(()=>{});
    await new Promise(done=>srv.close(done));
    // Remove only this process's freshly made test directory.
    const base=fs.realpathSync(os.tmpdir()),actual=fs.realpathSync(root);
    if(path.dirname(actual)===base&&path.basename(actual).startsWith('dex-taskbar-private-'))
      fs.rmSync(actual,{recursive:true,force:true,maxRetries:4,retryDelay:300});
  }
}

run().catch(e=>{ console.error("HOLD: Windows taskbar native test did not qualify at "+phase+": "+
   String(e.message||"").split("\n")[0].replace(/[^a-zA-Z0-9 _.,:-]/g,"").slice(0,160)); process.exitCode=1; });
