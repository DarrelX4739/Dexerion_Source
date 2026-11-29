'use strict';
// Real first-party page in sandboxed Chromium with a fixture-only clipboard
// and theme preload. No network or real profile, no keystroke simulation by page.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { parseArgs } = require('node:util');
const vm = require('node:vm');
const os = require('node:os');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { chromium } = require('playwright');
const root = path.resolve(__dirname, '../../code');
const url = 'https://dex.test/src/renderer/pages/shortcuts.html';
const args = parseArgs({options: {browser: {type: 'string'}, electron: {type: 'string'}, output: {type: 'string'}}}).values;

async function registeredChords(){
  const menuSrc=await fs.readFile(path.join(root,'src/main/menu.js'),'utf8');
  const shellSrc=await fs.readFile(path.join(root,'src/renderer/shell.js'),'utf8');
  const native=new Map();
  let action;
  const module={exports:{}};
  const electron={
    BrowserWindow:{getFocusedWindow:()=>({webContents:{send:(_channel,id)=>{action=id;}}})},
    Menu:{
      buildFromTemplate:template=>template,
      setApplicationMenu:template=>{
        for(const group of template){
          for(const item of group.submenu||[]){
            if(!item.accelerator)continue;
            action=null;
            item.click?.();
            const id=action||item.role;
            if(!id)continue;
            native.set(id,item.accelerator);
          }
        }
      },
    },
  };
  vm.runInNewContext(menuSrc,{require(id){
    if(id==='electron')return electron;
    assert.equal(id,'../../assets/browser-shortcuts');
    return require('../../code/assets/browser-shortcuts');
  },module});
  module.exports.buildAppMenu({browser:{newWindow(){action='new-window';}}});
  const shellAliases=[
    ['ai-new-chat-chrome','CmdOrCtrl+Shift+N',/if\s*\(e\.shiftKey && k === 'n'\)\s*\{[^}]*menuAction\('ai-new-chat'\)/],
    ['ai-history','CmdOrCtrl+Shift+H',/if\s*\(e\.shiftKey && k === 'h'\)\s*\{[^}]*menuAction\('ai-history'\)/],
  ];
  assert.match(shellSrc,/const mod = e\.ctrlKey \|\| e\.metaKey;/);
  for(const [key,accel,regex] of shellAliases){assert.match(shellSrc,regex);native.set(key,accel);}
  const tabRange=[];
  for(let n=1;n<=8;n++){
    tabRange.push(native.get('tab-'+(n-1)));
    native.delete('tab-'+(n-1));
  }
  assert.deepEqual(tabRange,Array.from({length:8},(_,i)=>'CmdOrCtrl+'+(i+1)));
  native.set('tab-number','CmdOrCtrl+1–8');
  return native;
}

async function setup(browser, options){
  const context=await browser.newContext({
    viewport:{width:options.width,height:options.height},hasTouch:options.touch||false,
    deviceScaleFactor:options.scale||1,forcedColors:options.forced?'active':'none',reducedMotion:'reduce',
  });
  const blocked=[];
  const requests=[];
  await context.route('**/*',async route=>{
    const link=new URL(route.request().url());
    if(link.hostname!=='dex.test'){blocked.push(link.hostname);return route.abort();}
    requests.push(link.pathname);
    const target=path.resolve(root,'.'+link.pathname);
    if(!target.startsWith(root+path.sep))return route.abort();
    let data=await fs.readFile(target).catch(()=>null);
    if(!data)return route.fulfill({status:404,body:''});
    const ext=path.extname(target);
    if(ext==='.html'||ext==='.css')data=data.toString().replaceAll('dexerion://assets/','https://dex.test/assets/');
    return route.fulfill({contentType:{'.html':'text/html','.css':'text/css','.js':'text/javascript','.woff2':'font/woff2'}[ext]||'application/octet-stream',body:data});
  });
  await context.addInitScript(({theme,textSize,host,clipboard})=>{
    const accent='#1f6f6b';
    window.fixture={writes:[],legacy:[],channels:[],syntheticKeys:[]};
    window.dexerion={on(_name,cb){fixture.themeEvent=cb;},async invoke(channel){
      fixture.channels.push(channel);
      if(channel==='dex:get-state')return {ui:{theme,fontSize:textSize,accent}};
      return null;
    }};
    Object.defineProperty(navigator,'platform',{value:host==='mac'?'MacIntel':'Linux x86_64'});
    Object.defineProperty(navigator,'userAgentData',{value:undefined});
    Object.defineProperty(navigator,'clipboard',{value:clipboard==='legacy'?undefined:{
      async writeText(text){
        if(clipboard==='denied')throw new Error('Denied');
        fixture.writes.push(text);
      },
    }});
    document.execCommand=command=>{
      if(command!=='copy'||clipboard!=='legacy')return false;
      fixture.legacy.push(document.activeElement.value);
      return true;
    };
    document.addEventListener('keydown',event=>{if(!event.isTrusted)fixture.syntheticKeys.push(event.key);},true);
  },options);
  const page=await context.newPage();
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  return {page,context,blocked,requests,errors};
}
const row=(page,id)=>page.locator('#'+id+'.sc-row');
const copy=(page,id)=>row(page,id).getByRole('button',{name:/^Copy shortcut:/});
const visibleRows=page=>page.locator('.sc-row:visible');
const focusId=page=>page.evaluate(()=>document.activeElement.id);
const activeInView=page=>page.evaluate(()=>{
  const box=document.activeElement.getBoundingClientRect();
  return box.top>=0&&box.bottom<=innerHeight&&box.left>=0&&box.right<=innerWidth;
});
const snap=(page,name)=>args.output&&page.screenshot({path:path.join(args.output,name+'.png'),animations:'disabled'});

async function test(b,options,native){
  const {context,page,blocked,requests,errors}=await setup(b,options);
  try{
    const query=page.getByRole('searchbox',{name:'Find a shortcut'});
    const platforms=page.getByRole('combobox',{name:'Show keys for'});
    const groupNav=page.getByRole('navigation',{name:'Shortcut sections'});
    const feedback=page.locator('#sc-feedback');
    await page.goto(url);
    await page.evaluate(()=>document.fonts.ready);
    const host=options.host==='mac'?'mac':'desktop';
    const other=host==='mac'?'desktop':'mac';
    assert.equal(await platforms.inputValue(),host);
    assert.deepEqual(await groupNav.getByRole('link').allTextContents(),['Tabs and windows','Browsing','Assistant','Page tools']);
    assert.equal(await visibleRows(page).count(),native.size+1);
    assert.equal(await page.locator('h1').textContent(),'Keyboard shortcuts');
    assert.equal(await page.locator('#sc-preview').isHidden(),true);
    assert.equal(await row(page,'shortcuts').getByText('No shortcut assigned').isVisible(),true);
    assert.equal(await copy(page,'shortcuts').count(),0);
    await snap(page,options.name+'-catalogue');

    // Cross-check each live row independently against the downloaded source
    // used to build the app menu, not a duplicate list of hardcoded answers.
    for(const [id,source] of native){
      if(id==='quit'&&host==='mac'){
        assert.match(await row(page,id).innerText(),/Windows \/ Linux binding/);
        assert.equal(await copy(page,id).count(),0);
        continue;
      }
      let expected=source.replace('CmdOrCtrl',host==='mac'?'Command':'Ctrl').replaceAll('+',' + ');
      if(id==='tab-number'){const head=host==='mac'?'Command':'Ctrl';expected=head+' + 1 through '+head+' + 8';}
      assert.equal(await row(page,id).locator('.sc-chord > .sc-sr').textContent(),expected,id);
    }
    assert.equal(await row(page,'ai-history').getByText('When browser controls have focus.').isVisible(),true);
    assert.match(await row(page,'reload').locator('kbd').first().innerText(),host==='mac'?/⌘/:/^Ctrl$/);

    await query.fill('recover tab');
    assert.deepEqual(await visibleRows(page).evaluateAll(r=>r.map(x=>x.id)),['reopen-tab']);
    await query.fill('mod+t');
    assert.deepEqual(await visibleRows(page).evaluateAll(r=>r.map(x=>x.id)),['new-tab']);
    const count=groupNav.getByRole('link',{name:'Tabs and windows (1 match)'});
    assert.equal(await count.locator('.sc-group-count').textContent(),'1');
    await query.fill('mod+tab');
    assert.deepEqual(await visibleRows(page).evaluateAll(r=>r.map(x=>x.id)),['next-tab']);
    await query.fill('mod+5');
    assert.deepEqual(await visibleRows(page).evaluateAll(r=>r.map(x=>x.id)),['tab-number']);
    await query.fill('mod shift');
    assert.ok(await visibleRows(page).count()>3);
    const exact=host==='mac'?'⌘ ⇧ T':'control shift t';
    await query.fill(exact);
    assert.deepEqual(await visibleRows(page).evaluateAll(r=>r.map(x=>x.id)),['reopen-tab']);
    await query.dispatchEvent('keydown',{key:'ArrowDown',isComposing:true,keyCode:229,bubbles:true});
    assert.equal(await focusId(page),'sc-query');
    await query.dispatchEvent('keydown',{key:'Escape',isComposing:true,keyCode:229,bubbles:true});
    assert.equal(await query.inputValue(),exact);
    await query.press('ArrowDown');
    assert(await row(page,'reopen-tab').getByRole('link').evaluate(n=>n===document.activeElement));
    assert(await activeInView(page));
    await page.keyboard.press('Escape');
    assert.equal(await focusId(page),'sc-query');
    assert(await activeInView(page));
    assert.equal(await query.inputValue(),'');
    assert.equal(await visibleRows(page).count(),native.size+1);
    await query.fill('<not a real chord>');
    assert.equal(await page.locator('#sc-empty').isVisible(),true);
    assert.equal(await page.locator('not').count(),0);
    const clear=page.getByRole('button',{name:'Clear shortcut search'});
    if(options.touch)await clear.tap();else await clear.press('Space');
    assert.equal(await query.inputValue(),'');
    assert.equal(await focusId(page),'sc-query');
    assert.equal(await platforms.inputValue(),host);
    assert.equal(await clear.count(),0);

    await platforms.selectOption(other);
    assert.equal(await page.locator('#sc-preview').isVisible(),true);
    await query.fill('alt+f4');
    assert.deepEqual(await visibleRows(page).evaluateAll(r=>r.map(x=>x.id)),['quit']);
    if(other==='mac'){
      assert.match(await row(page,'quit').innerText(),/Windows \/ Linux binding/);
      assert.equal(await copy(page,'quit').count(),0);
    }
    await query.press('Escape');
    await platforms.selectOption(host);

    const browsing=groupNav.getByRole('link',{name:'Browsing',exact:true});
    if(options.touch)await browsing.tap();
    else await browsing.press('Enter');
    await page.waitForFunction(()=>location.hash==='#browsing'&&document.activeElement.id==='sc-heading-browsing');
    assert.equal(await focusId(page),'sc-heading-browsing');
    assert(await activeInView(page));
    assert.equal(await browsing.getAttribute('aria-current'),'location');
    const reloadLink=row(page,'reload').getByRole('link',{name:'Reload page',exact:true});
    await reloadLink.press('Enter');
    await page.waitForURL(url=>url.hash==='#reload');
    // Browser fragment navigation focuses the containing <li> immediately.
    // The asynchronous hashchange handler then moves focus to its link.
    await reloadLink.and(page.locator(':focus')).waitFor({state:'visible'});
    assert(await activeInView(page));
    await page.goBack();
    await page.waitForFunction(()=>document.activeElement.id==='sc-heading-browsing');
    assert.equal(new URL(page.url()).hash,'#browsing');
    assert.equal(await focusId(page),'sc-heading-browsing');
    assert(await activeInView(page));

    await page.goto(url+'#reopen-tab');
    // A freshly loaded fragment may be focused by Chromium or the renderer.
    await page.waitForFunction(()=>document.activeElement.closest('.sc-row')?.id==='reopen-tab');
    const priorSynthetic=await page.evaluate(()=>fixture.syntheticKeys.slice());
    const copied=host==='mac'?'Command + Shift + T':'Ctrl + Shift + T';
    const button=copy(page,'reopen-tab');
    if(options.touch)await button.tap();
    else await button.press('Enter');
    if(options.clipboard==='legacy'){
      assert.deepEqual(await page.evaluate(()=>fixture.legacy),[copied]);
      assert.match(await feedback.innerText(),/Copied /);
    }else if(options.clipboard==='denied'){
      const manual=page.getByRole('textbox',{name:'Copy this text manually'});
      assert.equal(await manual.inputValue(),copied);
      assert.equal(await focusId(page),'sc-manual-text');
      assert(await activeInView(page));
      const selected=await manual.evaluate(n=>n.value.slice(n.selectionStart,n.selectionEnd));
      assert.equal(selected,copied);
      await snap(page,options.name+'-manual-copy');
      await manual.press('Escape');
      assert(await button.evaluate(n=>n===document.activeElement));
    }else{
      assert.deepEqual(await page.evaluate(()=>fixture.writes),[copied]);
      assert.match(await feedback.innerText(),/Copied /);
    }
    assert.deepEqual(await page.evaluate(()=>fixture.syntheticKeys),priorSynthetic);
    assert.deepEqual(new Set(await page.evaluate(()=>fixture.channels)),new Set(['dex:get-state']));
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    await query.fill('tab');
    await page.evaluate(()=>scrollTo(0,0));
    await snap(page,options.name+'-filtered');
    const geometry=await page.locator('.sc-controls :is(input,select)').evaluateAll(items=>items.map(node=>{
      const r=node.getBoundingClientRect();return [r.left,r.right,r.top,r.bottom,innerWidth];
    }));
    assert(geometry.every(([left,right,top,bottom,width])=>left>=0&&right<=width&&bottom-top>=32));
    if(options.theme==='light'){
      await page.evaluate(()=>fixture.themeEvent({theme:'dark',fontSize:'small',accent:'#1f6f6b'}));
      assert.equal(await page.locator('html').getAttribute('data-theme'),'dark');
      assert.equal(await page.locator('html').getAttribute('data-text-size'),'small');
    }
    assert.deepEqual(blocked,[]);
    assert(requests.every(p=>p.endsWith('/shortcuts.html')||p.startsWith('/assets/')));
    assert.deepEqual(errors,[]);
    console.log(options.name+': V17 source parity, grouping, platform, search; V18 links, copy, unavailable, focus/geometry passed');
  }finally{await context.close();}
}

// Optional Linux cloud smoke in actual Electron's opaque first-party scheme.
// A separate temp app gives us native clipboard and fragment behavior without
// touching a Dexerion profile, running the product, or disabling the sandbox.
async function smokeElectron(executable){
  const work=await fs.mkdtemp(path.join(os.tmpdir(),'dex-shortcut-native-'));
  const fixture=String.raw`
const assert=require('node:assert/strict');
const {app,protocol,BrowserWindow,clipboard}=require('electron');
const fs=require('node:fs/promises');
const path=require('node:path');
app.setPath('userData',path.join(__dirname,'profile'));
protocol.registerSchemesAsPrivileged([{scheme:'dexerion',privileges:{secure:true,supportFetchAPI:true,corsEnabled:true}}]);
const ready=(wc,expression)=>wc.executeJavaScript(
  'new Promise((resolve,reject)=>{const end=performance.now()+4000;function check(){'+
  'if('+expression+')return resolve();if(performance.now()>=end)return reject(new Error("Timed out waiting for native focus or clipboard"));'+
  'requestAnimationFrame(check);}check();})',
);
app.whenReady().then(async()=>{
  const types={'.html':'text/html','.css':'text/css','.js':'text/javascript','.woff2':'font/woff2'};
  protocol.handle('dexerion',async ({url})=>{
    const clean=url.split(/[?#]/)[0];
    const target=clean==='dexerion://shortcuts'?'src/renderer/pages/shortcuts.html':
      clean.startsWith('dexerion://assets/')?clean.split('://')[1]:'';
    const local=path.resolve(ROOT,target);
    if(!target||(!local.startsWith(path.join(ROOT,'assets')+path.sep)&&local!==path.join(ROOT,'src/renderer/pages/shortcuts.html'))){
      return new Response(null,{status:404});
    }
    try{return new Response(await fs.readFile(local),{headers:{
      'Content-Type':types[path.extname(local)]||'application/octet-stream','Access-Control-Allow-Origin':'*',
    }});}catch{return new Response(null,{status:404});}
  });
  const window=new BrowserWindow({width:920,height:680,show:true,webPreferences:{sandbox:true,contextIsolation:true}});
  const wc=window.webContents;
  wc.session.webRequest.onBeforeRequest(({url},done)=>done({cancel:!url.startsWith('dexerion://')}));
  await window.loadURL('dexerion://shortcuts#reopen-tab');
  await ready(wc,'document.activeElement.closest(".sc-row")?.id==="reopen-tab"');
  assert.equal(await wc.executeJavaScript('location.origin'),'null');
  await wc.executeJavaScript('document.querySelector(".sc-nav").children[1].click()',true);
  await ready(wc,'location.hash==="#browsing"&&document.activeElement.id==="sc-heading-browsing"');
  assert.equal(wc.getURL(),'dexerion://shortcuts#browsing');
  await wc.executeJavaScript('document.querySelector("#new-tab button").click()',true);
  await ready(wc,'document.getElementById("sc-feedback").textContent==="Copied Ctrl + T."');
  assert.equal(await clipboard.readText(),'Ctrl + T');
  console.log('Electron opaque-origin deep links, focus, and real clipboard round trip passed');
  app.quit();
}).catch(error=>{console.error(error);app.exit(1);});
`;
  try{
    const main=path.join(work,'main.cjs');
    await fs.writeFile(main,'const ROOT='+JSON.stringify(root)+';\n'+fixture);
    const {stdout}=await promisify(execFile)(path.resolve(executable),[
      '--ozone-platform=headless','--disable-gpu','--disable-background-networking',main,
    ],{timeout:15000,env:{...process.env,XDG_RUNTIME_DIR:work}});
    console.log(stdout.trim());
  }finally{await fs.rm(work,{recursive:true,force:true});}
}

(async()=>{
  if(args.output)await fs.mkdir(args.output,{recursive:true});
  const native=await registeredChords();
  const browser=await chromium.launch({chromiumSandbox:true,...(args.browser?{executablePath:args.browser}:{})});
  try{
    for(const options of [
      {name:'desktop-dark',width:1200,height:840,theme:'dark',textSize:'medium',host:'desktop',clipboard:'api'},
      {name:'desktop-light-macos',width:1080,height:720,theme:'light',textSize:'small',host:'mac',clipboard:'api'},
      {name:'narrow-large-touch',width:390,height:455,theme:'dark',textSize:'large',scale:1.25,touch:true,host:'desktop',clipboard:'legacy'},
      {name:'short-forced-colors',width:360,height:300,theme:'dark',textSize:'large',forced:true,host:'desktop',clipboard:'denied'},
    ])await test(browser,options,native);
  }finally{await browser.close();}
  if(args.electron)await smokeElectron(args.electron);
})().catch(error=>{console.error(error);process.exitCode=1;});
