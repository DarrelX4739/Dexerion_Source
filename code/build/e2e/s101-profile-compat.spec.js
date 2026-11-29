'use strict';
// Upgrade a real throwaway S1 profile under the candidate without an updater,
// installer, image of a personal profile, external requests or changed trust.
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const http=require('node:http');
const {once}=require('node:events');
const {execFileSync}=require('node:child_process');
const {_electron:electron,test,expect}=require('@playwright/test');
const {waitForShell,closeFixtureApp}=require('./app');

const S1='2f28f88dd7c63db868aae31d6512b13b4ec26f45';
const LATEST=path.resolve(__dirname,'..');
const POMODORO={workMin:43,breakMin:8,volume:22};
const SETTINGS={fontSize:'medium',theme:'light',accent:'#1f6f6b',restoreSession:true,welcomeDaily:false};

const invoke=(win,ch,...args)=>win.evaluate(({ch,args})=>window.dexerion.invoke(ch,...args),{ch,args});
const getState=win=>invoke(win,'dex:get-state');

async function launch(build,profile){
  const app=await electron.launch({
    cwd:build,executablePath:require('electron'),chromiumSandbox:true,
    args:['.','--user-data-dir='+profile,'--gpu=off'],
    env:{...process.env,NODE_PATH:path.join(LATEST,'node_modules'),DEX_AI_TEST:'1'},
    timeout:45000,
  });
  try {
    const win=await waitForShell(app,30000);
    const actual=await app.evaluate(({app},{build,profile})=>{
      const path=process.getBuiltinModule('node:path');
      return {
        source:path.relative(build,app.getAppPath())==='',
        profile:path.relative(profile,app.getPath('userData'))==='',
        electron:process.versions.electron,
        sandbox:!app.commandLine.hasSwitch('no-sandbox')&&!app.commandLine.hasSwitch('disable-web-security'),
      };
    },{build,profile});
    expect(actual).toEqual({source:true,profile:true,sandbox:true,
      electron:require('../package-lock.json').packages['node_modules/electron'].version});
    await expect.poll(async()=> (await getState(win)).account?.id).toBe('default');
    return {app,win};
  }catch(err){
    try{await closeFixtureApp(app,'Compatibility fixture launch cleanup');}catch{}
    throw err;
  }
}

async function pageAction(app,url,expression){
  return app.evaluate(async({webContents,session},{url,expression})=>{
    const wc=webContents.getAllWebContents().find(w=>w.session===session.defaultSession
      &&w.getURL()===url&&!w.isLoadingMainFrame());
    if(!wc)return null;
    if(url.startsWith('http:')&&!wc.getLastWebPreferences().sandbox)throw new Error('Fixture web content lost its sandbox.');
    return wc.executeJavaScript(expression);
  },{url,expression});
}

async function captureTaskFold({app,win},phase,testInfo){
  const route='dexerion://newtab?compatibility='+phase;
  await invoke(win,'dex:new-tab',route,false);
  const sample=()=>pageAction(app,route,`(() => {
    const list=document.getElementById('tasks-nt');
    const items=Array.from(list?.querySelectorAll('.tk-todo')||[]);
    if(items.length!==5)return null;
    const floor=list.getBoundingClientRect().bottom;
    return {
      order:items.map(item=>item.querySelector('.tx b').textContent),
      firstThree:items.slice(0,3).every(item=>item.getBoundingClientRect().bottom<=floor+2),
      fourthClipped:items[3].getBoundingClientRect().top>=floor-2,
      scrollable:list.scrollHeight>list.clientHeight,
    };
  })()`);
  let result;
  await expect.poll(async()=>(result=await sample())?.firstThree).toBe(true);
  expect(result.fourthClipped).toBe(true);
  expect(result.scrollable).toBe(true);
  const png=await app.evaluate(async({webContents},url)=>{
    const wc=webContents.getAllWebContents().find(w=>w.getURL()===url);
    await wc.executeJavaScript(`(async()=>{
      const panel=document.getElementById('tasks-panel');
      const list=document.getElementById('tasks-nt');
      // Let the shipping entrance animation complete, and scroll the page,
      // not the inner list. Its default three-task reading position is evidence.
      await Promise.allSettled(panel.getAnimations({subtree:true})
        .filter(a=>Number.isFinite(a.effect.getComputedTiming().endTime)).map(a=>a.finished));
      panel.scrollIntoView({block:'center',behavior:'instant'});
      if(list.scrollTop!==0)throw new Error('The task list did not start at the top');
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    })()`);
    return (await wc.capturePage()).toDataURL();
  },route);
  await fs.writeFile(testInfo.outputPath('profile-'+phase+'-newtab.png'),Buffer.from(png.split(',')[1],'base64'));
  return result.order;
}

test('exact S1 profile keeps website state, grouped tabs, bookmarks, task fold and preferences on upgrade',async({},testInfo)=>{
  const source=process.env.DEX_S101_BASELINE_PATH;
  test.skip(!source,'Requires an explicitly pinned S1 checkout');
  const baselineRoot=path.resolve(source);
  const baseline=path.join(baselineRoot,'code','build');
  expect(execFileSync('git',['-C',baselineRoot,'rev-parse','HEAD'],{encoding:'utf8'}).trim()).toBe(S1);
  expect(execFileSync('git',['-C',baselineRoot,'status','--porcelain'],{encoding:'utf8'}).trim()).toBe('');
  expect(await fs.readFile(path.join(baseline,'package-lock.json'),'utf8'))
    .toBe(await fs.readFile(path.join(LATEST,'package-lock.json'),'utf8'));
  const profile=await fs.mkdtemp(path.join(os.tmpdir(),'dex-s1-profile-compat-'));
  const server=http.createServer((req,res)=>{
    res.setHeader('content-type','text/html; charset=utf-8');
    res.setHeader('cache-control','no-store');
    res.end('<!doctype html><title>S1 migration fixture</title><main>Local profile fixture</main>');
  });
  let opened;
  try {
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    const base='http://127.0.0.1:'+server.address().port;
    const first=base+'/chart',second=base+'/notes';
    opened=await launch(baseline,profile);
    const old=opened;
    expect(await invoke(old.win,'dex:settings-save',SETTINGS)).toMatchObject(SETTINGS);
    expect(await invoke(old.win,'dex:pomo-configure',POMODORO)).toMatchObject(POMODORO);
    const a=await invoke(old.win,'dex:new-tab',first,false);
    const b=await invoke(old.win,'dex:new-tab',second,false);
    await expect.poll(()=>pageAction(old.app,second,"(localStorage.setItem('dex-compat-fixture','S1 local value'),localStorage.getItem('dex-compat-fixture'))")).toBe('S1 local value');
    expect(await invoke(old.win,'dex:tab-group',a,b)).toBe(true);
    const group=(await getState(old.win)).tabs.find(t=>t.id===b).groupId;
    expect(group).toBeTruthy();
    expect(await invoke(old.win,'dex:group-set',group,{name:'Baseline fieldwork'})).toBe(true);
    expect(await invoke(old.win,'dex:bookmark-add',{title:'Baseline chart',url:first})).toBe(true);
    const mark=(await getState(old.win)).bookmarks.roots.other.find(x=>x.url===first);
    expect(mark?.id).toBeTruthy();
    expect(await invoke(old.win,'dex:bookmark-move',mark.id,'bar')).toBe(true);

    const date=(d)=>new Date(Date.now()+d*86400000).toISOString().slice(0,10);
    const tasks=[{title:'Check fourth',priority:'medium',date:date(4)},
      {title:'Plan next',priority:'high',date:date(1)},{title:'Confirm details',priority:'high',date:date(2)},
      {title:'Send summary',priority:'medium',date:date(3)},{title:'Review fifth',priority:'low',date:date(5)}];
    for(const task of tasks)await invoke(old.win,'dex:tasks-add',task);
    const taskState=await invoke(old.win,'dex:tasks-list');
    expect(taskState).toHaveLength(5);
    const baselineOrder=await captureTaskFold(old,'s1',testInfo);
    const sourceState=await getState(old.win);
    const tabOrder=sourceState.tabs.filter(t=>[first,second].includes(t.url)).map(t=>t.url);
    expect(tabOrder).toHaveLength(2);
    await invoke(old.win,'dex:activate-tab',b);
    await expect.poll(async()=>(await getState(old.win)).active).toBe(b);
    await closeFixtureApp(old.app,'Exact S1 before compatibility launch');
    opened=null;
    console.log('[profile-compat] exact S1 created and flushed the isolated profile');

    opened=await launch(LATEST,profile);
    const next=opened;
    expect(await invoke(next.win,'dex:settings')).toMatchObject(SETTINGS);
    expect(await invoke(next.win,'dex:pomo-state')).toMatchObject(POMODORO);
    const nextState=await getState(next.win);
    expect(nextState.bookmarks.roots.bar.find(x=>x.id===mark.id)).toMatchObject(mark);
    expect(nextState.bookmarks.roots.other.some(x=>x.id===mark.id)).toBe(false);
    expect(nextState.tabs.find(t=>t.id===nextState.active)?.url).toBe(second);
    const restored=nextState.tabs.filter(t=>[first,second].includes(t.url));
    expect(restored.map(t=>t.url)).toEqual(tabOrder);
    expect(restored[0].groupId).toBeTruthy();
    expect(restored.map(t=>t.groupId)).toEqual([restored[0].groupId,restored[0].groupId]);
    expect(nextState.groups.find(g=>g.id===restored[0].groupId)?.name).toBe('Baseline fieldwork');
    await expect.poll(()=>pageAction(next.app,second,"localStorage.getItem('dex-compat-fixture')")).toBe('S1 local value');
    expect(await invoke(next.win,'dex:tasks-list')).toEqual(taskState);
    expect(await captureTaskFold(next,'candidate',testInfo)).toEqual(baselineOrder);
    console.log('[profile-compat] baseline state preserved: restored groups, bookmark, first-party controls, task order and same-origin data');
  }finally{
    try{
      if(opened&&opened.app.process().exitCode===null&&opened.app.process().signalCode===null)
        await closeFixtureApp(opened.app,'Compatibility test cleanup');
    }finally{
      const finished=new Promise(resolve=>server.close(()=>resolve()));
      server.closeAllConnections();
      await finished;
      await fs.rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:100});
    }
  }
});
