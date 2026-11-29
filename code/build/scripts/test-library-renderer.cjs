'use strict';

// Offline renderer regression. Run with a Playwright Chromium install or set
// CHROMIUM_EXECUTABLE to a compatible existing binary. DEX_LIBRARY_SHOTS saves
// screenshot evidence; set DEX_LIBRARY_BASELINE to a baseline checkout path
// to capture the same fixture there before running checks against this tree.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require('playwright');

const site = 'https://library.dex.test';
const pages = ['bookmarks', 'downloads', 'history'];
const checkout = path.resolve(__dirname, '../../..');
const types = { '.html':'text/html', '.css':'text/css', '.js':'text/javascript', '.woff2':'font/woff2' };
const fixtures = {
  bookmarks: {
    bar:[{id:'b1',title:'Field notes',url:'https://notebook.example/start'},
      {id:'b2',title:'Reading list',url:'https://www.coast.example/reading'}],
    other:[{id:'b3',title:'Field records',url:'https://www.coast.example/field'},
      {id:'b4',title:'An unusually long bookmark naming every specimen found on the north coast during the spring survey',
        url:'https://reference.example/guide'}],
  },
  downloads: [
    {id:'d1',fileName:'Survey notes.pdf',url:'https://notebook.example/download/notes',path:'C:\\Downloads\\Survey notes.pdf',
      state:'progressing',received:512,total:1024,active:true,canResume:true},
    {id:'d2',fileName:'Coast atlas.png',url:'https://coast.example/archive/atlas',state:'completed',received:512,total:512},
    {id:'d3',fileName:'Reference bundle.zip',url:'https://reference.example/archive.zip',state:'interrupted',error:'Transfer ended early.'},
    {id:'d4',fileName:'Field recording.wav',url:'https://audio.example/recording',state:'paused',active:true,canResume:true},
  ],
  history: [
    {url:'https://notebook.example/tide',title:'Tide journal',at:Date.parse('2026-11-29T07:55:00Z')},
    {url:'https://coast.example/coast',title:'Coast observations',at:Date.parse('2026-11-29T01:05:00Z')},
    {url:'https://reference.example/maps',title:'Reference atlas',at:Date.parse('2026-11-28T05:30:00Z')},
    {url:'https://archive.example/expired',title:'Imported archive',at:null},
  ],
};

async function start(browser, root, data, opt={}) {
  const ctx=await browser.newContext({
    viewport:{width:opt.width||1120,height:opt.height||780},
    deviceScaleFactor:opt.dpr||1,
    reducedMotion:'reduce',timezoneId:'America/Los_Angeles',
    forcedColors:opt.forced?'active':'none',
  });
  await ctx.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin!==site)return route.abort();
    const file=path.resolve(root,'code/code','.'+url.pathname);
    if(!file.startsWith(path.join(root,'code/code')+path.sep))return route.abort();
    try{
      const ext=path.extname(file);
      let body=await fs.readFile(file);
      if(ext==='.html'||ext==='.css')body=body.toString().replaceAll('dexerion://assets/',site+'/assets/');
      return route.fulfill({status:200,contentType:types[ext]||'application/octet-stream',body});
    }catch{return route.fulfill({status:404,body:''});}
  });
  await ctx.addInitScript(({theme,data})=>{
    const listeners={};
    window.libraryData=data;
    window.calls=[];
    window.requests={};
    window.failHistory=false;
    window.failDownloads=false;
    window.confirmDelete=false;
    window.emit=(topic,...args)=>(listeners[topic]||[]).forEach(fn=>fn(...args));
    window.dexerion={
      on(topic,fn){(listeners[topic]||=([])).push(fn);},
      async invoke(topic,...args){
        calls.push([topic,...args]);
        const clone=x=>structuredClone(x);
        switch(topic){
          case 'dex:get-state':return {ui:{theme,accent:'#1F6F6B'},bookmarks:{roots:clone(data.bookmarks)}};
          case 'dex:bookmark-move': {
            const [id,to]=args;
            const from=to==='bar'?'other':'bar';
            const i=data.bookmarks[from].findIndex(b=>b.id===id);
            if(i>=0)data.bookmarks[to].push(...data.bookmarks[from].splice(i,1));
            return true;
          }
          case 'dex:bookmark-remove':
            for(const k of ['bar','other'])data.bookmarks[k]=data.bookmarks[k].filter(b=>b.url!==args[0]);
            return true;
          case 'dex:history': {
            const term=args[0].toLowerCase();
            if(term.startsWith('pending'))return new Promise((resolve,reject)=>{requests[term]={resolve,reject};});
            if(window.failHistory)throw new Error('History read failed');
            return clone(data.history.filter(h=>(h.title+' '+h.url).toLowerCase().includes(term)));
          }
          case 'dex:history-delete':
            data.history=data.history.filter(h=>h.url!==args[0]);
            return true;
          case 'dex:downloads':
            if(window.failDownloads)throw new Error('Downloads read failed');
            return clone(data.downloads);
          case 'dex:download-pause':case 'dex:download-resume':case 'dex:download-cancel': {
            const item=data.downloads.find(d=>d.id===args[0]);
            item.state=topic.endsWith('pause')?'paused':topic.endsWith('resume')?'progressing':'cancelled';
            item.active=item.state!=='cancelled';
            return true;
          }
          case 'dex:download-delete':
            data.downloads=data.downloads.filter(d=>d.id!==args[0]);
            return true;
          case 'dex:confirm':return window.confirmDelete;
          default:return true;
        }
      }
    };
  },{theme:opt.theme||'dark',data});
  const p=await ctx.newPage();p.setDefaultTimeout(5500);
  const errors=[];p.on('pageerror',err=>errors.push(err.message));
  return {ctx,p,errors};
}
async function goto(p,page){
  await p.goto(site+'/src/renderer/pages/'+page+'.html');
  await p.evaluate(()=>document.fonts.ready);
  assert.ok(await p.evaluate(()=>getComputedStyle(document.body).fontFamily.includes('Geist')&&
    [...document.fonts].some(f=>f.family.includes('Geist')&&f.status==='loaded')),'vendored theme font did not load');
}
async function capture(p,tag){
  if(process.env.DEX_LIBRARY_SHOTS)await p.screenshot({path:path.join(process.env.DEX_LIBRARY_SHOTS,tag+'.png')});
}
async function call(p,name,args=[]){
  await p.waitForFunction(([name,args])=>calls.some(c=>c[0]===name&&args.every((v,i)=>JSON.stringify(v)===JSON.stringify(c[i+1]))),[name,args]);
}
async function focus(p,locator){assert.ok(await locator.evaluate(e=>document.activeElement===e));}

async function bookmarks(p){
  await goto(p,'bookmarks');
  const q=p.getByRole('searchbox');
  await p.locator('#bar .dx-item').first().waitFor();
  await q.fill('WWW.COAST.example');
  await p.getByText('2 bookmarks found').waitFor();
  assert.equal(await p.locator('#bar .dx-item').count(),1);
  assert.equal(await p.locator('#other .dx-item').count(),1);
  await capture(p,'bookmarks-filtered');
  await q.fill('reading');
  await p.locator('#other').waitFor({state:'hidden'});
  await p.locator('#bar .main').focus();await p.keyboard.press('Enter');
  await call(p,'dex:navigate',[null,'https://www.coast.example/reading']);
  await p.locator('#bar').getByRole('button',{name:'Move to Other'}).click();
  await p.locator('#other .dx-item').waitFor();
  await call(p,'dex:bookmark-move',['b2','other']);
  assert.equal(await q.inputValue(),'reading');
  await p.locator('#other').getByRole('button',{name:'Remove'}).click();
  await p.getByText('No matching bookmarks').waitFor();
  await capture(p,'bookmarks-no-results');
  await call(p,'dex:bookmark-remove',['https://www.coast.example/reading']);
  await q.fill('');
  assert.equal(await p.locator('#bar .dx-item').count(),1);
  await p.evaluate(()=>{libraryData.bookmarks={bar:[],other:[]};window.bookmarkEmpty=true;});
  await p.locator('#bar').getByRole('button',{name:'Move to Other'}).click();
  await p.getByText('Nothing pinned yet').waitFor();
  await p.getByText('Nothing saved here yet').waitFor();
}

async function downloads(p){
  await goto(p,'downloads');await p.getByText('Survey notes.pdf').waitFor();
  const q=p.getByRole('searchbox'), status=p.locator('#status');
  await q.fill('COAST.example');await p.getByText('1 download found').waitFor();
  await status.selectOption('progress');await p.getByText('No matching downloads').waitFor();
  await status.selectOption('done');await p.getByText('Coast atlas.png').waitFor();
  await p.getByRole('button',{name:'Open',exact:true}).click();await call(p,'dex:download-open',['d2']);
  await q.fill('survey');await status.selectOption('progress');
  await p.getByText('Survey notes.pdf').waitFor();
  await capture(p,'downloads-filtered');
  await status.selectOption('');
  const pause=p.getByRole('button',{name:'Pause',exact:true});
  await pause.focus();
  await p.evaluate(()=>{
    window.savedRow=document.querySelector('.dl-row');
    window.savedButton=document.querySelector('.dl-actions button');
    libraryData.downloads[0].received=768;emit('dex:downloads-updated');
  });
  await p.getByText('75%').waitFor();
  await focus(p,pause);
  await capture(p,'downloads-live-focus');
  assert.ok(await p.evaluate(()=>savedRow===document.querySelector('.dl-row')&&savedButton===document.activeElement));
  await p.evaluate(()=>{libraryData.downloads[0].canResume=false;emit('dex:downloads-updated');});
  await p.waitForFunction(()=>document.activeElement?.getAttribute('aria-disabled')==='true');
  await p.keyboard.press('Enter');
  assert.ok(await p.evaluate(()=>!calls.some(c=>c[0]==='dex:download-pause')));
  await p.evaluate(()=>{libraryData.downloads[0].canResume=true;emit('dex:downloads-updated');});
  await p.waitForFunction(()=>!document.activeElement?.hasAttribute('aria-disabled'));
  await p.keyboard.press('Enter');
  const resume=p.getByRole('button',{name:'Resume',exact:true});
  await resume.waitFor();
  await focus(p,resume);
  assert.ok(await p.evaluate(()=>savedButton===document.activeElement));
  await p.keyboard.press('Enter');await call(p,'dex:download-resume',['d1']);
  await p.getByRole('button',{name:'Cancel',exact:true}).click();await call(p,'dex:download-cancel',['d1']);
  await p.getByRole('button',{name:'Retry',exact:true}).click();await call(p,'dex:download-retry',['d1']);
  await p.getByRole('button',{name:'Delete',exact:true}).click();
  assert.ok(await p.evaluate(()=>!calls.some(c=>c[0]==='dex:download-delete')));
  await p.evaluate(()=>{window.confirmDelete=true;});
  await p.getByRole('button',{name:'Delete',exact:true}).click();await call(p,'dex:download-delete',['d1']);
  await p.getByText('No matching downloads').waitFor();
  await q.fill('');
  await p.getByRole('button',{name:'Open download folder'}).click();await call(p,'dex:download-folder');
  await p.evaluate(()=>{window.failDownloads=true;emit('dex:downloads-updated');});
  await p.getByText('Downloads read failed').waitFor();
  await p.getByText('Coast atlas.png').waitFor();
  await p.evaluate(()=>{window.failDownloads=false;});
  await p.getByRole('button',{name:'Try again'}).click();
  await p.getByText('Downloads read failed').waitFor({state:'hidden'});
  await status.selectOption('paused');
  await p.getByRole('button',{name:'Resume',exact:true}).focus();
  await p.evaluate(()=>{libraryData.downloads.find(d=>d.id==='d4').state='progressing';emit('dex:downloads-updated');});
  await p.getByText('No matching downloads').waitFor();
  await focus(p,q);
}

async function history(p){
  await goto(p,'history');
  const q=p.getByRole('searchbox');
  await p.getByText('Tide journal').waitFor();
  const days=await p.locator('.history-day').allTextContents();
  assert.deepEqual(days,['Saturday, November 28, 2026','Friday, November 27, 2026','Unknown date']);
  assert.deepEqual(await p.locator('.dx-item .main b').allTextContents(),fixtures.history.map(h=>h.title));
  await capture(p,'history-grouped');
  await q.fill('pending success');
  await p.waitForFunction(()=>requests['pending success']);
  await q.fill('coast');await p.getByText('Coast observations').waitFor();
  await p.evaluate(()=>requests['pending success'].resolve([{title:'Stale row',url:'https://stale.example'}]));
  assert.equal(await p.getByText('Stale row').count(),0);
  await q.fill('pending error');
  await p.waitForFunction(()=>requests['pending error']);
  await q.fill('reference');
  await p.getByText('Reference atlas').waitFor();
  await p.evaluate(()=>requests['pending error'].reject(new Error('Stale failure')));
  assert.equal(await p.getByText('Stale failure').count(),0);
  await p.evaluate(()=>{window.failHistory=true;});
  await q.fill('archive');
  await p.getByText('History read failed').waitFor();
  await p.evaluate(()=>{window.failHistory=false;});
  await p.getByRole('button',{name:'Try again'}).click();await p.getByText('Imported archive').waitFor();
  await p.locator('.dx-item .main').click();await call(p,'dex:navigate',[null,'https://archive.example/expired']);
  await p.getByRole('button',{name:'Delete',exact:true}).click();await call(p,'dex:history-delete',['https://archive.example/expired']);
  await p.getByText('No matches').waitFor();
  await q.fill('');await p.getByText('Tide journal').waitFor();
}

async function main(){
  if(process.env.DEX_LIBRARY_SHOTS)await fs.mkdir(process.env.DEX_LIBRARY_SHOTS,{recursive:true});
  const b=await chromium.launch({chromiumSandbox:true,executablePath:process.env.CHROMIUM_EXECUTABLE,headless:true});
  try{
    if(process.env.DEX_LIBRARY_BASELINE){
      const {p,ctx}=await start(b,path.resolve(process.env.DEX_LIBRARY_BASELINE),fixtures);
      for(const page of pages){await goto(p,page);await p.locator('.dx-item').first().waitFor();await capture(p,'before-'+page);}
      await ctx.close();
    }
    for(const options of [{},{theme:'light',width:390,height:600,dpr:1.5},{width:480,height:610,forced:true}]){
      const {p,ctx,errors}=await start(b,checkout,fixtures,options);
      for(const page of pages){
        await goto(p,page);await p.locator('.dx-item').first().waitFor();
        assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),page+' overflows');
        await capture(p,(options.forced?'forced-':options.theme?'light-narrow-':'after-')+page);
      }
      if(!options.forced){await bookmarks(p);await downloads(p);await history(p);}
      assert.deepEqual(errors,[]);
      await ctx.close();
    }
  }finally{await b.close();}
  console.log('Library renderer: cross-section bookmark search/actions, download filters/live focus/actions, history date grouping/race/failure/delete, and narrow/light/forced-colors checks passed.');
}
main().catch(err=>{console.error(err);process.exitCode=1;});
