'use strict';

// Offline renderer regression. Run with a Playwright Chromium install or set
// CHROMIUM_EXECUTABLE to a compatible existing binary. DEX_LIBRARY_SHOTS saves
// screenshot evidence; set DEX_LIBRARY_BASELINE to a baseline checkout path
// to capture the same fixture there before running checks against this tree.
// DEX_LIBRARY_MEASURE=1 also measures 3 matched 240-record/32-tick rounds.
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
    bar:[{id:'b5',title:'Shared notes',url:'https://notebook.example/field/saved'},
      {id:'b1',title:'Field notes',url:'https://notebook.example/start'},
      {id:'b2',title:'Reading list',url:'https://www.coast.example/reading'}],
    other:[{id:'b6',title:'Shared notes',url:'https://notebook.example/field/draft'},
      {id:'b3',title:'Field records',url:'https://www.coast.example/field'},
      {id:'b4',title:'An unusually long bookmark naming every specimen found on the north coast during the spring survey',
        url:'https://reference.example/guide'}],
  },
  downloads: [
    {id:'d1',fileName:'Survey notes.pdf',url:'https://notebook.example/download/notes',path:'C:\\Downloads\\Survey notes.pdf',
      state:'progressing',received:512,total:1024,active:true,canResume:true},
    {id:'d2',fileName:'Coast atlas.png',url:'https://coast.example/archive/atlas',state:'completed',received:512,total:512},
    {id:'d3',fileName:'Reference bundle.zip',url:'https://reference.example/archive.zip',state:'interrupted',error:'Transfer ended early.'},
    {id:'d4',fileName:'Field recording.wav',url:'https://audio.example/recording',state:'paused',active:true,canResume:true},
    {id:'d5',fileName:'Deferred sample.bin',url:'https://lab.example/bin',state:'progressing',received:10,active:true,canResume:false},
    {id:'d6',fileName:'Cancelled local.bin',state:'cancelled'},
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
    window.failBookmarks=false;
    window.deferBookmarkReads=false;
    window.bookmarkReads=[];
    window.confirmDelete=false;
    window.failDelete=false;
    window.emit=(topic,...args)=>(listeners[topic]||[]).forEach(fn=>fn(...args));
    window.dexerion={
      on(topic,fn){(listeners[topic]||=([])).push(fn);},
      async invoke(topic,...args){
        calls.push([topic,...args]);
        const clone=x=>structuredClone(x);
        switch(topic){
          case 'dex:get-state':
            if(window.deferBookmarkReads)return new Promise((resolve,reject)=>bookmarkReads.push({resolve,reject}));
            if(window.failBookmarks)throw new Error('Bookmarks read failed');
            return {ui:{theme,accent:'#1F6F6B'},bookmarks:{roots:clone(data.bookmarks)}};
          case 'dex:bookmark-library-mutate': {
            const [operation, target]=args;
            const {folder,id,url}=target;
            const source=data.bookmarks[folder];
            const i=source.findIndex(b=>b.id===id&&b.url===url);
            if(i<0)return {ok:false,reason:'stale'};
            const [b]=source.splice(i,1);
            if(operation==='move')data.bookmarks[folder==='bar'?'other':'bar'].push(b);
            return {ok:true};
          }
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
            item.canResume=item.state==='paused';
            return true;
          }
          case 'dex:download-delete':
            if(window.sharedDownload)return {ok:false,reason:'shared-path'};
            if(window.failDelete)return {ok:false,error:'Could not trash the file.'};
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
  const scope=p.locator('#scope'), sort=p.locator('#sort');
  const titles=folder=>p.locator('#'+folder+' .dx-item b').allTextContents();
  await p.locator('#bar .dx-item').first().waitFor();
  assert.deepEqual(await titles('bar'),['Shared notes','Field notes','Reading list']);
  await sort.selectOption('title');
  assert.deepEqual(await titles('bar'),['Field notes','Reading list','Shared notes']);
  await sort.selectOption('host');
  assert.deepEqual(await titles('bar'),['Reading list','Field notes','Shared notes']);
  assert.ok(await p.evaluate(()=>libraryData.bookmarks.bar[0].id==='b5'&&!calls.some(c=>c[0]==='dex:bookmark-library-mutate')));
  await sort.selectOption('');
  assert.deepEqual(await titles('bar'),['Shared notes','Field notes','Reading list']);
  await q.fill('Shared notes');
  await p.getByText('2 bookmarks found').waitFor();
  const contexts=await p.locator('.folder-context:visible').allTextContents();
  assert.deepEqual(contexts,['· Bookmarks bar','· Other bookmarks']);
  assert.deepEqual(await p.locator('.bookmark-address:visible').allTextContents(),
    ['notebook.example/field/saved','notebook.example/field/draft']);
  await p.getByRole('button',{name:'Remove bookmark: Shared notes · notebook.example/field/saved · Bookmarks bar',exact:true}).waitFor();
  await p.getByRole('button',{name:'Remove bookmark: Shared notes · notebook.example/field/draft · Other bookmarks',exact:true}).waitFor();
  await p.getByRole('button',{name:'Move to Other: Shared notes · notebook.example/field/saved · Bookmarks bar',exact:true}).waitFor();
  await p.getByRole('button',{name:'Pin to bar: Shared notes · notebook.example/field/draft · Other bookmarks',exact:true}).waitFor();
  await capture(p,'bookmarks-duplicate-folders'+(p.viewportSize().width<600?'-narrow':''));
  await scope.selectOption('other');
  assert.equal(await q.inputValue(),'Shared notes');
  await p.locator('#bar').waitFor({state:'hidden'});
  assert.deepEqual(await p.locator('.folder-context:visible').allTextContents(),['· Other bookmarks']);
  await p.getByRole('button',{name:'Clear bookmark search'}).click();
  assert.equal(await q.inputValue(),'');
  assert.equal(await scope.inputValue(),'other');
  await focus(p,q);
  await q.fill('https://notebook.example/field/saved');
  await p.getByText('No matching bookmarks').waitFor();
  await p.getByRole('button',{name:'Clear search and folder'}).focus();await p.keyboard.press('Enter');
  assert.equal(await scope.inputValue(),'');
  await focus(p,q);
  await q.fill('https://notebook.example/field/saved');
  await p.getByText('1 bookmark found').waitFor();
  assert.deepEqual(await p.locator('.bookmark-address:visible').allTextContents(),['notebook.example/field/saved']);
  await q.fill('reading WWW.COAST.example');
  await p.getByText('1 bookmark found').waitFor();
  await q.dispatchEvent('keydown',{key:'Escape',isComposing:true,keyCode:229,bubbles:true});
  assert.equal(await q.inputValue(),'reading WWW.COAST.example');
  await q.press('Escape');
  assert.equal(await q.inputValue(),'');
  await q.fill('WWW.COAST.example');
  await p.getByText('2 bookmarks found').waitFor();
  assert.equal(await p.locator('#bar .dx-item').count(),1);
  assert.equal(await p.locator('#other .dx-item').count(),1);
  await capture(p,'bookmarks-filtered'+(p.viewportSize().width<600?'-narrow':''));
  await q.fill('reading');
  await p.locator('#other').waitFor({state:'hidden'});
  await p.locator('#bar .main').focus();await p.keyboard.press('Enter');
  await call(p,'dex:navigate',[null,'https://www.coast.example/reading']);
  await p.locator('#bar').getByRole('button',{name:'Move to Other'}).click();
  await p.locator('#other .dx-item').waitFor();
  await call(p,'dex:bookmark-library-mutate',['move',{folder:'bar',id:'b2',url:'https://www.coast.example/reading'}]);
  await p.getByText('Bookmark moved to Other bookmarks.').waitFor();
  assert.equal(await q.inputValue(),'reading');
  await p.locator('#other').getByRole('button',{name:'Remove'}).click();
  await p.getByText('No matching bookmarks').waitFor();
  await capture(p,'bookmarks-no-results'+(p.viewportSize().width<600?'-narrow':''));
  await call(p,'dex:bookmark-library-mutate',['remove',{folder:'other',id:'b2',url:'https://www.coast.example/reading'}]);
  await p.getByText('Bookmark removed from Other bookmarks.').waitFor();
  await q.fill('');
  assert.equal(await p.locator('#bar .dx-item').count(),2);
  await p.evaluate(()=>{deferBookmarkReads=true;void load();void load();void load();});
  await p.waitForFunction(()=>bookmarkReads.length===3);
  await p.evaluate(()=>{
    deferBookmarkReads=false;
    bookmarkReads[2].resolve({bookmarks:{roots:structuredClone(libraryData.bookmarks)}});
    bookmarkReads[1].reject(new Error('Stale bookmark load failed'));
    bookmarkReads[0].resolve({bookmarks:{roots:{bar:[],other:[]}}});
  });
  assert.equal(await p.getByText('Stale bookmark load failed').count(),0);
  assert.equal(await p.getByText('Nothing pinned yet').count(),0);
  await p.evaluate(()=>{failBookmarks=true;void load();});
  await p.getByText('Bookmarks read failed').waitFor();
  await p.evaluate(()=>{failBookmarks=false;});
  await p.getByRole('button',{name:'Try again'}).focus();await p.keyboard.press('Enter');await focus(p,q);
  await p.getByText('Bookmarks read failed').waitFor({state:'hidden'});
  await p.evaluate(()=>{libraryData.bookmarks={bar:[],other:[]};});
  await p.locator('#bar').getByRole('button',{name:'Move to Other'}).first().click();
  await p.getByText('That bookmark changed.',{exact:false}).waitFor();
  await p.getByText('Nothing pinned yet').waitFor();
  await p.getByText('Nothing saved here yet').waitFor();
}

async function downloads(p){
  await goto(p,'downloads');await p.getByText('Survey notes.pdf').waitFor();
  const q=p.getByRole('searchbox'), status=p.locator('#status');
  await p.getByText('3 active · 1 retryable · 1 complete').waitFor();
  const initialNames=await p.locator('.dl-title').allTextContents();
  assert.deepEqual(initialNames,['Reference bundle.zip','Field recording.wav','Survey notes.pdf','Deferred sample.bin','Coast atlas.png','Cancelled local.bin']);
  const unknown=p.getByRole('progressbar',{name:'Deferred sample.bin progress'});
  assert.equal(await unknown.getAttribute('aria-valuenow'),null);
  assert.equal(await unknown.getAttribute('aria-valuetext'),'Total size unknown');
  const known=p.getByRole('progressbar',{name:'Survey notes.pdf progress'});
  assert.equal(await known.getAttribute('aria-valuenow'),'50');
  await status.selectOption('active');
  assert.deepEqual(await p.locator('.dl-title').allTextContents(),['Field recording.wav','Survey notes.pdf','Deferred sample.bin']);
  await status.selectOption('retryable');
  assert.deepEqual(await p.locator('.dl-title').allTextContents(),['Reference bundle.zip']);
  await capture(p,'downloads-retryable'+(p.viewportSize().width<600?'-narrow':''));
  await status.selectOption('');
  await q.fill('COAST.example');await p.getByText('1 download found').waitFor();
  await status.selectOption('progress');await p.getByText('No matching downloads').waitFor();
  await status.selectOption('done');await p.getByText('Coast atlas.png').waitFor();
  await p.getByRole('button',{name:'Open',exact:true}).click();await call(p,'dex:download-open',['d2']);
  await q.fill('survey');await status.selectOption('progress');
  await p.getByText('Survey notes.pdf').waitFor();
  await capture(p,'downloads-filtered'+(p.viewportSize().width<600?'-narrow':''));
  await status.selectOption('');
  const pause=p.getByRole('button',{name:'Pause',exact:true});
  await pause.focus();
  await p.evaluate(()=>{
    window.liveMutations=0;
    window.liveObserver=new MutationObserver(changes=>{window.liveMutations+=changes.length;});
    liveObserver.observe(document.getElementById('totals'),{subtree:true,childList:true,characterData:true});
    window.savedRow=document.querySelector('.dl-row');
    window.savedButton=document.querySelector('.dl-actions button');
    libraryData.downloads[0].received=768;emit('dex:downloads-updated');
  });
  await p.getByText('75%').waitFor();
  await focus(p,pause);
  await p.evaluate(()=>{libraryData.downloads[0].bytesPerSecond=2*1024*1024;emit('dex:downloads-updated');});
  await p.getByText('2.0 MB/s',{exact:true}).waitFor();
  const metrics=await p.evaluate(()=>{
    const row=document.querySelector('.dl-row');
    const amount=row.querySelector('.dl-byte-count');
    const rate=row.querySelector('.dl-rate');
    const percentage=row.querySelector('.dl-percent');
    const bounds=row.getBoundingClientRect();
    const boxes=[amount,rate,percentage].map(el=>el.getBoundingClientRect());
    return {byteText:amount.textContent,percent:percentage.textContent,
      readable:boxes.every(r=>r.width>0&&r.left>=bounds.left&&r.right<=bounds.right),
      singleLine:boxes[0].height<20,rateAndPercentageClear:boxes[1].right<=boxes[2].left
        ||boxes[1].top>=boxes[2].bottom,
      focused:row.querySelector('.dl-actions button')===document.activeElement};
  });
  assert.deepEqual(metrics,{byteText:'768 B of 1.0 KB',percent:'75%',readable:true,
    singleLine:true,rateAndPercentageClear:true,focused:true});
  await capture(p,'downloads-live-focus'+(p.viewportSize().width<600?'-narrow':''));
  assert.ok(await p.evaluate(()=>savedRow===document.querySelector('.dl-row')&&savedButton===document.activeElement));
  assert.equal(await p.evaluate(()=>liveMutations),0);
  await p.evaluate(()=>{libraryData.downloads[0].canResume=false;emit('dex:downloads-updated');});
  await p.keyboard.press('Enter');await call(p,'dex:download-pause',['d1']);
  const resume=p.getByRole('button',{name:'Resume',exact:true});
  await resume.waitFor();
  assert.equal(await p.locator('.dl-rate').textContent(),'');
  await focus(p,resume);
  assert.ok(await p.evaluate(()=>savedButton===document.activeElement));
  // Chromium's canResume is false while a transfer is progressing, but governs
  // Resume when paused. A refresh must not replace the focused button.
  await p.evaluate(()=>{libraryData.downloads[0].canResume=false;emit('dex:downloads-updated');});
  await p.waitForFunction(()=>document.activeElement?.getAttribute('aria-disabled')==='true');
  await p.keyboard.press('Enter');
  assert.ok(await p.evaluate(()=>!calls.some(c=>c[0]==='dex:download-resume')));
  await p.evaluate(()=>{libraryData.downloads[0].canResume=true;emit('dex:downloads-updated');});
  await p.waitForFunction(()=>!document.activeElement?.hasAttribute('aria-disabled'));
  await p.keyboard.press('Enter');await call(p,'dex:download-resume',['d1']);
  await p.getByRole('button',{name:'Cancel',exact:true}).click();await call(p,'dex:download-cancel',['d1']);
  await p.getByText('2 active · 2 retryable · 1 complete').waitFor();
  assert.equal(await p.evaluate(()=>liveMutations),1);
  await p.getByRole('button',{name:'Retry',exact:true}).click();await call(p,'dex:download-retry',['d1']);
  await p.getByRole('button',{name:'Delete',exact:true}).click();
  assert.ok(await p.evaluate(()=>!calls.some(c=>c[0]==='dex:download-delete')));
  await p.evaluate(()=>{window.confirmDelete=true;window.failDelete=true;});
  await p.getByRole('button',{name:'Delete',exact:true}).click();await call(p,'dex:download-delete',['d1']);
  await p.getByText('Delete is unavailable for this download. Try again.').waitFor();
  assert.ok(await p.getByText('Survey notes.pdf').isVisible());
  assert.ok(await p.evaluate(()=>calls.some(([name,args])=>name==='dex:confirm'&&args.intent==='download-delete'&&/remove it from Downloads.*move it to the trash/.test(args.message))));
  await p.evaluate(()=>{window.failDelete=false;window.sharedDownload=true;});
  const remove=p.getByRole('button',{name:'Delete',exact:true});
  await remove.focus();
  await p.keyboard.press('Enter');
  await p.getByRole('status').filter({hasText:'File kept: another download record uses the same destination.'}).waitFor();
  assert.ok(await p.getByText('Survey notes.pdf').isVisible());
  await focus(p,remove);
  await p.evaluate(()=>{window.sharedDownload=false;});
  await remove.click();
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
  await capture(p,'history-grouped'+(p.viewportSize().width<600?'-narrow':''));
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

async function measureProgress(browser,root){
  const records=Array.from({length:240},(_,i)=>({
    id:'large-'+i,fileName:'Sample file '+i+'.bin',url:'https://source.example/files/'+i,
    state:i?'completed':'progressing',active:i===0,canResume:i===0,received:i?8192:100,total:8192,
  }));
  const {p,ctx,errors}=await start(browser,root,{...fixtures,downloads:records});
  try{
    await goto(p,'downloads');await p.getByText('Sample file 0.bin',{exact:true}).waitFor();
    const result=await p.evaluate(async()=>{
      const list=document.getElementById('list');
      const initial=[...list.children];
      const button=initial[0].querySelector('.dl-actions button');
      button.focus();
      let rowsMoved=0,mutations=0;
      const count=records=>{
        mutations+=records.length;
        for(const m of records)if(m.type==='childList'&&m.target===list)
          rowsMoved+=m.addedNodes.length+m.removedNodes.length;
      };
      const observer=new MutationObserver(count);
      observer.observe(list,{attributes:true,characterData:true,childList:true,subtree:true});
      const start=performance.now();
      // The same renderer load path that debounced native notifications call,
      // excluding the intentional 50ms input delay and native I/O.
      for(let i=0;i<32;i++){
        libraryData.downloads[0].received+=103;
        await load();
      }
      const elapsedMs=performance.now()-start;
      count(observer.takeRecords());
      observer.disconnect();
      return {elapsedMs,rowsMoved,mutations,retained:initial.filter((row,i)=>row===list.children[i]).length,
        focused:document.activeElement===button};
    });
    assert.deepEqual(errors,[]);
    return result;
  }finally{await ctx.close();}
}

async function benchmark(browser){
  const sources=[['candidate',checkout]];
  if(process.env.DEX_LIBRARY_BASELINE)sources.unshift(['baseline',path.resolve(process.env.DEX_LIBRARY_BASELINE)]);
  if(process.env.DEX_LIBRARY_FOUNDATION)sources.splice(-1,0,['foundation',path.resolve(process.env.DEX_LIBRARY_FOUNDATION)]);
  const measurements=Object.fromEntries(sources.map(([tag])=>[tag,[]]));
  for(let i=0;i<3;i++){
    for(const [tag,root] of (i%2?[...sources].reverse():sources)){
      measurements[tag].push(await measureProgress(browser,root));
    }
  }
  for(const check of measurements.candidate){
    assert.equal(check.rowsMoved,0);
    assert.equal(check.retained,240);
    assert.equal(check.focused,true);
    assert.ok(check.mutations<=32*5,JSON.stringify(check));
  }
  for(const [tag,rows] of Object.entries(measurements)){
    const medianMs=rows.map(r=>r.elapsedMs).sort((a,b)=>a-b)[1];
    console.log('240 rows / 32 byte ticks ('+tag+'): '+JSON.stringify({medianMs,rounds:rows}));
  }
}

async function largeBookmarks(browser,root,compareOnly=false){
  const data=structuredClone(fixtures);
  data.bookmarks={bar:Array.from({length:1500},(_,i)=>({
    id:'bulk'+i,title:'Field record '+i,url:'https://'+(i%5)+'.fixture.example/path/'+i
  })),other:[{id:'other',title:'Other record',url:'https://other.fixture.example/'}]};
  const {p,ctx,errors}=await start(browser,root,data,{width:390,height:630,dpr:1.25,theme:'dark'});
  try{
    await goto(p,'bookmarks');
    await p.locator('#bar .dx-item').first().waitFor();
    const evidence=await p.evaluate(()=>{
      const rows=()=>document.querySelectorAll('#bar .dx-item').length;
      const query=document.getElementById('q');
      const initial=rows();
      const samples=[];
      for(let i=0;i<7;i++){
        query.value='record 1499';
        query.dispatchEvent(new Event('input',{bubbles:true}));
        const start=performance.now();
        query.value='';
        query.dispatchEvent(new Event('input',{bubbles:true}));
        samples.push(performance.now()-start);
      }
      return {initial,medianReopenMs:samples.sort((a,b)=>a-b)[3],samples};
    });
    if(compareOnly)return evidence;
    assert.equal(evidence.initial,100);
    const show=p.getByRole('button',{name:'Show 100 more in Bookmarks bar'});
    const total=await p.evaluate(()=>(1500).toLocaleString());
    await p.locator('#barMore').getByText('Showing 100 of '+total).waitFor();
    await p.locator('#barHeading').getByText(total+' bookmarks').waitFor();
    await show.scrollIntoViewIfNeeded();
    await capture(p,'bookmarks-1500-show-more');
    await show.press('Enter');
    assert.equal(await p.locator('#bar .dx-item').count(),200);
    assert.equal(await p.evaluate(()=>document.activeElement.querySelector('b')?.textContent),'Field record 100');
    await p.getByRole('searchbox').fill('record 1499');
    assert.equal(await p.locator('#bar .dx-item').count(),1);
    assert.equal(await p.locator('#bar .dx-item b').textContent(),'Field record 1499');
    assert.equal(await show.count(),0);
    await p.getByRole('button',{name:'Clear bookmark search'}).click();
    assert.equal(await p.locator('#bar .dx-item').count(),100);
    await p.locator('#sort').selectOption('host');
    assert.equal(await p.locator('#bar .dx-item').count(),100);
    assert.equal(await p.evaluate(()=>libraryData.bookmarks.bar.length),1500);
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    assert.deepEqual(errors,[]);
    return evidence;
  }finally{await ctx.close();}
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
    const large=await largeBookmarks(b,checkout);
    if(process.env.DEX_BOOKMARK_WINDOW_BEFORE){
      const before=await largeBookmarks(b,path.resolve(process.env.DEX_BOOKMARK_WINDOW_BEFORE),true);
      console.log('1500 bookmarks, renderer-only repeated clear: '+JSON.stringify({before,candidate:large}));
    }
    if(process.env.DEX_LIBRARY_MEASURE)await benchmark(b);
  }finally{await b.close();}
  console.log('Library renderer: cross-section bookmark search/actions, download filters/live focus/actions, history date grouping/race/failure/delete, and narrow/light/forced-colors checks passed.');
}
main().catch(err=>{console.error(err);process.exitCode=1;});
