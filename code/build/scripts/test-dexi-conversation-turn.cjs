'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createTurn}=require('../../code/src/main/dexi-conversation-turn');
const {createSkillLoop}=require('../../code/src/main/ai-skill-loop');
const {relativeDue,explicitTaskZone}=require('../../code/src/main/dexi-relative-due');
const {createPomodoro, createDexiPomodoro}=require('../../code/src/main/pomodoro');

const at=new Date(2032,4,1,20).getTime();
const response=(name,input,extra={})=>({toolCalls:[{name,input}],text:'Unverified model prose',...extra});
function fixture() {
  let fresh=true,permit=true,beforeConfirm=()=>{};
  const rows=[], tasks=[], cards=[],events=[];
  const timer=createPomodoro({profile:{data:{settings:{}},saveSoon(){}},onChange(){}});
  const owner={};
  const make=(message,props={})=>createTurn({owner,account:'one',chat:'A',messageId:message.id,
    turns:()=>rows,live:()=>fresh,allowed:true,now:()=>at,
    basic:createDexiPomodoro(timer),timer,browser:{},
    confirm:async(name,proposal)=>{cards.push({name,...proposal});beforeConfirm();return permit;},
    emit:(...args)=>events.push(args),
    tasks:(action,input)=>{
      if (action==='list') return tasks;
      if (action==='add') { const row={...input,id:Math.random().toString(36),done:false};tasks.push(row);return row; }
      if (action==='complete') { const row=tasks.find(t=>t.id===input.id);row.done=true;return row; }
      throw Error('unexpected '+action);
    },...props});
  const user=(text,extra={})=>{const row={id:'m'+rows.length,role:'user',text,createdAt:at,...extra};rows.push(row);return row;};
  return {rows,tasks,cards,events,make,user,timer,setLive:v=>{fresh=v;},allow:v=>{permit=v;},before:f=>{beforeConfirm=f;}};
}
test('ordinary skill loop lets the model call Tasks without a keyword and keeps the result terminal/local', async()=>{
  const f=fixture();
  f.tasks.push({id:'t',title:'private fixture',done:false});
  const u=f.user('What is still on my plate?');
  const turn=f.make(u);
  let requests=0;
  const loop=createSkillLoop({turn:async()=>{assert.equal(turn.offer(),true);requests++;return response('manage_tasks',{action:'list'});},
    localTool:turn.localTool,dispatch:()=>assert.fail('private results must not reach the standard dispatcher')});
  const result=await loop.run([u]);
  assert.equal(requests,1);
  assert.equal(f.cards[0].title,'Show your open tasks?');
  assert.deepEqual(f.events,[['manage_tasks','skill-run'],['manage_tasks','skill-result',true]]);
  assert.equal(result.localOnly,true);assert.equal(result.last.model,'dexi-local');
  assert.match(result.text,/private fixture/);
  assert.doesNotMatch(result.text,/Unverified/);assert.equal(turn.offer(),false);
});
test('the model chooses whether to complete the last confirmed add; local context alone is not an instruction',async()=>{
  for (const follow of ['tick it off','All done with that one. Can you reflect that in my list?']) {
    const f=fixture();
    const add=response('manage_tasks',{action:'add',title:'test'});
    const saved=await f.make(f.user('make me a task called test due today at 230pm')).localTool(add);
    assert.match(saved.text,/Added.*test/);
    assert.equal(f.tasks[0].time,'14:30');
    f.rows.push({role:'model',model:'dexi-local',text:saved.text});
    const turn=f.make(f.user(follow));
    assert.match(turn.suffix,/last_added/);
    assert.doesNotMatch(turn.suffix,/Added test|Complete task: test/,'do not export local result text');
    let requests=0;
    const call=follow==='tick it off'?{action:'complete',target:'last_added'}:{action:'complete',title:'test'};
    const loop=createSkillLoop({turn:async()=>{requests++;return response('manage_tasks',call);},
      localTool:turn.localTool,dispatch:()=>assert.fail('must stay local')});
    assert.match((await loop.run(f.rows)).text,/Completed.*test/);
    assert.equal(requests,1);
    assert.equal(f.cards[1].title,'Complete task: test?');
    assert.deepEqual(f.tasks.map(t=>t.done),[true]);
  }
});

test('a recent task cannot override a newer tool choice, a normal chat answer, or an approval decision',async()=>{
  const complete=response('manage_tasks',{action:'complete',target:'last_added'});
  async function afterAdd() {
    const f=fixture(),result=await f.make(f.user('Add a task called music due today')).localTool(response('manage_tasks',{action:'add',title:'music'}));
    f.rows.push({role:'model',model:'dexi-local',text:result.text});
    return f;
  }
  const chat=await afterAdd();
  assert.equal(await chat.make(chat.user('How did rehearsal go?')).localTool({text:'How was it?'}),null);
  const next=await afterAdd();
  assert.match((await next.make(next.user('Start a 20 minute work sprint')).localTool(response('control_pomodoro',{action:'start',workMin:20}))).text,/20/);
  assert.equal(next.tasks[0].done,false);
  const denied=await afterAdd();denied.allow(false);
  assert.match((await denied.make(denied.user('All done with that one')).localTool(complete)).text,/No task was changed/);
  assert.equal(denied.tasks[0].done,false);
  for(const scenario of ['different-chat','changed-id','ambiguous-title','wrong-title','stale','wrong-action']) {
    const f=await afterAdd(),scope={};
    if(scenario==='different-chat')scope.chat='B';
    if(scenario==='stale')scope.now=()=>at+310000;
    if(scenario==='changed-id')f.tasks[0].id='replacement';
    if(scenario==='ambiguous-title')f.tasks.push({...f.tasks[0],id:'other'});
    const turn=f.make(f.user('That one is done',{createdAt:scope.now?.()??at}),scope);
    const call=scenario==='wrong-title'?response('manage_tasks',{action:'complete',target:'last_added',title:'different'}):
      scenario==='wrong-action'?response('manage_tasks',{action:'add',target:'last_added',title:'music'}):complete;
    await turn.localTool(call);
    assert.equal(f.cards.length,1,scenario);
    assert.ok(f.tasks.every(t=>!t.done),scenario);
  }
});

test('a recent reference uses the saved spelling even when the model changes capitalization',async()=>{
  for (const target of [undefined, 'last_added']) {
    const f=fixture();
    const add=await f.make(f.user('Add a task called Band Practice due today')).localTool(
      response('manage_tasks',{action:'add',title:'Band Practice'}));
    f.rows.push({role:'model',model:'dexi-local',text:add.text});
    const outcome=await f.make(f.user('That one is all finished. Can you reflect that on my list?')).localTool(
      response('manage_tasks',{action:'complete',title:'band practice',...(target?{target}:{})}));
    assert.match(outcome.text,/Completed.*Band Practice/);
    assert.equal(f.cards.at(-1).title,'Complete task: Band Practice?');
    assert.equal(f.tasks[0].done,true);
  }
});

test('an unrelated message after saving or after a missing date does not repeat the date question', async()=>{
  for (const request of ['make me a task called test due today at 230pm','make me a task called test']) {
    const f=fixture();
    const add=response('manage_tasks',{action:'add',title:'test'});
    const first=await f.make(f.user(request)).localTool(add);
    f.rows.push({role:'model',model:'dexi-local',text:first.text});
    const hello=f.make(f.user('hi'));
    assert.doesNotMatch(hello.suffix,/same unfinished task/);
    assert.deepEqual(await hello.localTool({...add,text:'Hi!'}),{text:'Hi!'});
    f.rows.push({role:'model',model:'dexi-local',text:'Hi!'});
    const next=f.make(f.user('turn it off'));
    assert.doesNotMatch(next.suffix,/same unfinished task/);
    assert.equal(await next.localTool({text:'What should I turn off?'}),null);
    assert.equal(f.tasks.length,Number(request.includes('today')));
  }
});

test('a new model-selected action wins even when it contains a pending task’s missing field',async()=>{
  const f=fixture();
  const q=await f.make(f.user('Add a task called practice')).localTool(response('manage_tasks',{action:'add',title:'practice'}));
  f.rows.push({role:'model',model:'dexi-local',text:q.text});
  const t=f.make(f.user('Start a 20 minute work sprint today instead'));
  assert.match(t.suffix,/Only if the newest message supplies the missing deadline/);
  assert.match((await t.localTool(response('control_pomodoro',{action:'start',workMin:20}))).text,/20/);
  assert.equal(f.tasks.length,0);
  assert.deepEqual(f.cards.map(c=>c.name),['control_pomodoro']);
});

test('a new request after midnight gets that day even if an older task was waiting for a date',async()=>{
  const before=new Date(2032,4,1,23,59,59).getTime(), after=before+2000;
  const f=fixture();
  const q=await f.make(f.user('Add a task called Practice',{createdAt:before}),{now:()=>before})
    .localTool(response('manage_tasks',{action:'add',title:'Practice'}));
  assert.match(q.text,/What day/);
  f.rows.push({role:'model',model:'dexi-local',text:q.text});
  const t=f.make(f.user('Add a task called Laundry due today',{createdAt:after}),{now:()=>after});
  assert.match(t.suffix,/Task request calendar: 2032-05-02/);
  assert.match(t.suffix,/newly supplied date uses the latest message/);
  const date=/Task request calendar: (\d{4}-\d{2}-\d{2})/.exec(t.suffix)[1];
  const result=await t.localTool(response('manage_tasks',{action:'add',title:'Laundry',date}));
  assert.match(result.text,/Added.*Laundry/);
  assert.deepEqual(f.tasks.map(row=>[row.title,row.date]),[['Laundry','2032-05-02']]);
});

test('a relative date supplied for the first time after midnight uses the answer’s local day',async()=>{
  const before=new Date(2032,4,1,23,59,59).getTime(), after=before+2000;
  for (const date of ['2032-05-01','2032-05-02']) {
    const f=fixture();
    const q=await f.make(f.user('Add a task called Practice',{createdAt:before}),{now:()=>before})
      .localTool(response('manage_tasks',{action:'add',title:'Practice'}));
    f.rows.push({role:'model',model:'dexi-local',text:q.text});
    const answer=f.make(f.user('Due today',{createdAt:after}),{now:()=>after});
    const result=await answer.localTool(response('manage_tasks',{action:'add',title:'Practice',date}));
    if (date==='2032-05-02') {
      assert.match(result.text,/Added.*Practice/);
      assert.deepEqual(f.tasks.map(row=>row.date),['2032-05-02']);
    } else {
      assert.match(result.text,/couldn’t verify the requested due date/);
      assert.equal(f.cards.length,0);
      assert.equal(f.tasks.length,0);
    }
  }
});

test('a time clarification can provide the first due date without carrying yesterday into today',async()=>{
  const before=new Date(2032,4,1,23,59,59).getTime(), after=before+2000;
  for (const [request,reply,expected] of [
    ['Add a task called Practice due at 4','Today at 4 AM','2032-05-02'],
    ['Add a task called Practice due today at 4','AM','2032-05-01'],
  ]) {
    const f=fixture();
    const q=await f.make(f.user(request,{createdAt:before}),{now:()=>before})
      .localTool(response('manage_tasks',{action:'add',title:'Practice'}));
    assert.match(q.text,/Include AM or PM/);
    f.rows.push({role:'model',model:'dexi-local',text:q.text});
    const answer=f.make(f.user(reply,{createdAt:after}),{now:()=>after});
    assert.match(answer.suffix,/Task request calendar: 2032-05-02/);
    const result=await answer.localTool(response('manage_tasks',{action:'add',title:'Practice',date:expected,time:'04:00'}));
    assert.match(result.text,/Added.*Practice/);
    assert.deepEqual(f.tasks.map(row=>[row.date,row.time]),[[expected,'04:00']]);
  }
});

test('an incomplete deadline answer clears the clarification after one attempt', async()=>{
  const f=fixture();
  const add=response('manage_tasks',{action:'add',title:'test'});
  const question=await f.make(f.user('make me a task called test due at 230')).localTool(add);
  assert.match(question.text,/What local time/);
  f.rows.push({role:'model',model:'dexi-local',text:question.text});
  const follow=f.make(f.user('PM'));
  const answer=await follow.localTool(add);
  assert.match(answer.text,/full due date and time together/);
  f.rows.push({role:'model',model:'dexi-local',text:answer.text});
  assert.doesNotMatch(f.make(f.user('tomorrow')).suffix,/same unfinished task/);
  assert.equal(f.tasks.length,0);
});
test('relative task clarification is bound to the immediately preceding local question, account, chat and original clock', async()=>{
  const f=fixture();
  const prompt='create a new task scheduled 30 minute before 630 called get ready to go high priority';
  const ask=async()=>{const u=f.user(prompt);const r=await f.make(u).localTool(response('manage_tasks',{action:'add',title:'get ready to go',priority:'high'}));
    assert.match(r.text,/Which day.*AM or PM/);f.rows.push({role:'model',model:'dexi-local',text:r.text});};
  await ask();
  const args={action:'add',title:'get ready to go',date:'2032-05-01',time:'18:00',priority:'high'};
  const follow=f.user('Today, PM.');
  const result=await f.make(follow).localTool(response('manage_tasks',args));
  assert.match(result.text,/18:00/);assert.equal(f.tasks[0].title,args.title);assert.equal(f.tasks.length,1);
  assert.match((await f.make(follow).localTool(response('manage_tasks',args))).text,/already used/);
  await ask();
  assert.doesNotMatch((await f.make(f.user('Today, PM.'),{chat:'another'}).localTool(response('manage_tasks',args))).text,/Added/);
  await ask();f.rows.at(-1).text='An unrelated answer.';
  assert.doesNotMatch((await f.make(f.user('Today, PM.')).localTool(response('manage_tasks',args))).text,/Added/);
  assert.equal(f.tasks.length,1);
});
test('computed midnight crossing, explicit 24-hour clock, ambiguity, nonlocal timezone and invalid local time',()=>{
  assert.deepEqual(relativeDue('30 minutes before 12:15am tomorrow',at),{date:'2032-05-01',time:'23:45'});
  assert.deepEqual(relativeDue('2 hours after 2330 today',at),{date:'2032-05-02',time:'01:30'});
  assert.equal(relativeDue('2 hours before 3:15 tomorrow',at).clarification,true);
  assert.match(relativeDue('30 minutes after 25:15 today',at).text,/Nothing was changed/);
  assert.match(relativeDue('30 minutes after 3pm today UTC',at).text,/timezone/);
});
test('invented date, time, priority, title, stale scope and ambiguous replacement cannot silently write',async()=>{
  const f=fixture();
  const prompt='30 minutes before 630 tomorrow PM called pack the gear high priority';
  const good={action:'add',date:'2032-05-02',time:'18:00',title:'pack the gear',priority:'high'};
  for (const changed of [{time:'06:00'},{date:'2032-05-01'},{priority:'low'},{title:'gear'}]) {
    const r=await f.make(f.user(prompt)).localTool(response('manage_tasks',{...good,...changed}));assert.doesNotMatch(r.text,/Added/);
  }
  assert.equal(f.cards.length,0);
  f.before(()=>f.setLive(false));
  const r=await f.make(f.user(prompt)).localTool(response('manage_tasks',good));
  assert.equal(r.cancelled,true);assert.equal(f.tasks.length,0);
  f.setLive(true);
  f.tasks.push({id:'original',title:'buy milk',done:false});
  f.before(()=>{f.tasks[0]={id:'different',title:'buy milk',done:false};});
  const race=await f.make(f.user('I finished buy milk')).localTool(response('manage_tasks',{action:'complete',title:'buy milk'}));
  assert.match(race.text,/changed before approval/);assert.equal(f.tasks[0].done,false);
});
test('withhold native authority from attachments, hypothetical text, retries and tool follow-ups',async()=>{
  const f=fixture();
  for (const extra of [{images:['x']},{forwardedFrom:'m'},{replyTo:'m'},{context:{text:'page'}},{model:'dexi-local'},{createdAt:at-120001}]) {
    const t=f.make(f.user('What is still on my plate?',extra));
    assert.equal(t.offer(),false);assert.match((await t.localTool(response('manage_tasks',{action:'list'}))).text,/No browser action ran/);
  }
  for (const text of ['Don’t add a task','Hypothetically, close the tab','"Turn on the timer"']) {
    const withheld=f.make(f.user(text));
    assert.equal(withheld.offer(),true,'capabilities are offered without matching phrases');
    assert.match((await withheld.localTool(response('manage_tasks',{action:'list'}))).text,/No browser action ran/);
  }
  assert.equal(f.make(f.user('Write me a website to manage my tasks')).offer(),false);
  const r=f.make(f.user('What is still on my plate?'),{allowed:false});
  assert.equal(r.offer(),false);
  const t=f.make(f.user('A question'));
  assert.equal(await t.localTool(response('search_web',{query:'books'})),null);
  assert.equal(t.offer(),false);
  assert.match((await t.localTool(response('manage_tasks',{action:'list'}))).text,/No browser action ran/);
  assert.equal(f.cards.length,0);
});
test('timer proposal from conversational wording needs opt-in and actual state before reporting success',async t=>{
  const f=fixture(); t.after(()=>f.timer.reset());
  f.allow(false);
  const spin=()=>f.make(f.user('I have twenty minutes to concentrate')).localTool(response('control_pomodoro',{action:'start',workMin:20}));
  assert.match((await spin()).text,/unchanged/);assert.equal(f.timer.state().phase,'idle');
  f.allow(true);assert.match((await spin()).text,/work phase is running/);assert.equal(f.timer.state().workMin,20);
  const again=await spin();assert.match(again.text,/already active/);assert.deepEqual(f.events.at(-1),['control_pomodoro','skill-result',false]);
});

test('actual chat IPC offers all native schemas alongside creation tools, with no native result in chat or learning traffic',async()=>{
  const fs=require('node:fs'),vm=require('node:vm'),nodeRequire=require('node:module').createRequire;
  const path=require.resolve('../../code/src/main/browser'), req=nodeRequire(path);
  const impl=fs.readFileSync(path,'utf8');
  const start=impl.indexOf("  ipcMain.handle('dex:ai-send'");
  const end=impl.indexOf("  ipcMain.handle('dex:ai-stop'",start);
  assert.ok(start>0 && end>start);
  const sender={mainFrame:{},isDestroyed:()=>false,send(){}};
  const st={accountId:'acct',id:1,activeWorkspace:'main',tabs:new Map(),order:[]};
  const e={sender,senderFrame:sender.mainFrame};
  const messages=[],requests=[],show=[],records=[{id:'private',title:'private-only-task-fixture',done:false}];
  const secret='private-only-task-fixture';
  let handler,learned=0,fake,expected=true,permit=true;
  const audit=[];
  const A={memory:[]}, config={detectSiteIntent:()=>null,detectReportIntent:()=>null};
  vm.runInNewContext(impl.slice(start,end),{
    ipcMain:{handle:(_name,fn)=>handler=fn},Aof:()=>({st,A}),accData:()=>A,requestId:'unused',
    ai:{parseMemoryCommand:()=>null,stream:async(_id,chat,_paint,opts)=>{
      const names=opts.tools.map(t=>t.function.name);
      for (const id of req('./dexi-natural-request').nativeToolNames) assert.equal(names.includes(id),expected,id);
      for (const id of ['make_report','make_site','search_web']) assert.ok(names.includes(id));
      requests.push({chat,systemSuffix:opts.systemSuffix});return fake(chat);
    }},
    require:req,skills:req('./ai-skills'),aiSkillLoop:req('./ai-skill-loop'),naturalNative:req('./dexi-natural-request'),
    saveSessionToolId:'save_workspace_session',saveReadingToolId:'save_reading_page',isTabReadShell:()=>true,chatStore:()=>({find:()=>({messages})}),
    getAccountMeta:()=>true,injectContexts:m=>m,makeChunkBatcher:()=>({flush(){},push(){}}),
    makeDexiBrowserDeps:(_st,_account,_live,offered)=>{assert.ok(offered.includes('save_workspace_session'));return {};},consentTabs:{COMPARE:/^compare open tabs$/},siteIntent:config,reportIntent:req('./report-intent'),
    askSkill:async(_st,entry,opts)=>{show.push({entry,opts});return {allow:permit,scope:permit?'once':'deny'};},
    tabReadDocumentEpoch:new WeakMap(),approvals:{record:row=>audit.push(row)},
    dexiTasks:(id,action)=>{assert.equal(id,'acct');assert.equal(action,'list');return records;},
    pomodoro:{},dexiPomodoro:()=>{},difficultyOf:()=>'medium',runSkill:()=>assert.fail('ordinary dispatcher must not receive local skills'),
    memRevs:new Map(),learnFromExchange:async()=>{learned++;},setImmediate:callback=>callback(),
  });
  let id=0;
  async function send(text,opts,reply){
    const row={id:'u'+(++id),text,role:'user',createdAt:Date.now()};messages.push(row);
    fake=reply;
    const r=await handler(e,{reqId:'req'+id,messages,chatId:'A',messageId:row.id,allowNative:true,...opts});
    assert.equal(r.ok,true,JSON.stringify(r));messages.push({role:'model',text:r.text,model:r.model});return r;
  }
  const result=await send('What is still on my plate?',{},()=>response('manage_tasks',{action:'list'}));
  assert.equal(result.model,'dexi-local');assert.match(result.text,/private-only-task-fixture/);
  assert.equal(learned,0);assert.equal(show.length,1);assert.equal(show[0].opts.once,true);
  expected=false;
  const retry=await send('What is still on my plate?',{allowNative:false},()=>response('manage_tasks',{action:'list'}));
  assert.match(retry.text,/No browser action ran/);
  const page=await send('Read this page',{pageContext:'from untrusted page'},()=>response('manage_tasks',{action:'list'}));
  assert.match(page.text,/No browser action ran/);
  assert.equal(show.length,1);assert.equal(learned,0);assert.equal(requests.length,3);
  assert.ok(requests.every(row=>!JSON.stringify(row).includes(secret)));
  // Exercise the original failing Windows interaction through the same chat
  // handler, fence parser and approval callback; deny twice in independent
  // sends, with two real-looking lazy tabs that must not be woken or closed.
  for(const id of ['one','two']) {
    st.tabs.set(id,{id,url:'https://example.test/scoped#anchor',workspaceId:'main',lazy:true});
    st.order.push(id);
  }
  permit=false;
  for(const text of ['Please close my duplicate tabs','Please close my duplicate tabs again']) {
    expected=true;
    const r=await send(text,{},chat=>{
      expected=false;
      return chat.at(-1).text.startsWith('<skill-denied') ? {text:'Understood.'} :
        {text:'```dex-skill\n{"skill":"close_tabs","args":{"scope":"duplicates"}}\n```'};
    });
    assert.equal(r.text,'Understood.');
    assert.equal(show.at(-1).opts.copy.what,'Close 1 duplicate tab?');
    assert.equal(show.at(-1).entry.tier,2);assert.equal(show.at(-1).opts.once,true);
    assert.equal(audit.at(-1).decision,'deny');assert.equal(audit.at(-1).skill,'close_tabs');assert.equal(st.tabs.size,2);
  }
  assert.equal(show.length,3);assert.equal(audit.length,2);
  assert.ok(requests.every(row=>!JSON.stringify(row).includes('scoped#anchor')));

});

test('provider can propose several independent tasks; dates, times, priorities and titles are grounded per item and saved atomically',async()=>{
  const f=fixture(),written=[];
  const prompt='My list needs pack the reeds tomorrow at 7pm high priority; plus charge the lamp today at 12:30 low priority.';
  const calls=[{name:'manage_tasks',input:{action:'add',title:'charge the lamp',date:'2032-05-01',time:'12:30',priority:'low'}},
    {name:'manage_tasks',input:{action:'add',title:'pack the reeds',date:'2032-05-02',time:'19:00',priority:'high'}}];
  const proposal=async(ts,groups)=>f.make(f.user(ts),{tasks:(action,params)=>{
    assert.equal(action,'add-many');written.push(params.items);
    return params.items.map((item,i)=>({id:String(i),...item}));
  }}).localTool({toolCalls:groups,text:'The model incorrectly claimed success.'});
  f.allow(false);
  assert.equal((await proposal(prompt,calls)).text,'No tasks were added.');
  assert.equal(written.length,0);
  f.allow(true);
  const r=await proposal(prompt,calls);
  assert.match(r.text,/Added 2 tasks to Dexerion/);
  assert.equal(f.cards.length,2);assert.equal(f.cards.at(-1).title,'Add these 2 tasks?');
  assert.deepEqual(written[0].map(x=>[x.title,x.date,x.time,x.priority]),
    [['pack the reeds','2032-05-02','19:00','high'],['charge the lamp','2032-05-01','12:30','low']]);
  for (const rewrite of [
    {...calls[0].input,title:'lamp'+' stand'},
    {...calls[0].input,time:'19:00'},
    {...calls[0].input,date:'2032-05-02'},
    {...calls[0].input,priority:'high'},
    {...calls[0].input,action:'delete'},
  ]) {
    assert.match((await proposal(prompt,[{name:'manage_tasks',input:rewrite},calls[1]])).text,/Nothing changed/);
  }
  assert.match((await proposal(prompt,[calls[0],{name:'manage_browsing_history',input:{action:'clear_all'}}])).text,/Nothing changed/);
  assert.equal(written.length,1);assert.equal(f.cards.length,2);
  f.before(()=>f.setLive(false));
  const cancel=await proposal(prompt,calls);
  assert.equal(cancel.cancelled,true);assert.equal(written.length,1);
});
test('a shared deadline is never taken from an unrelated task; both or each must actually be typed',()=>{
  const {itemsFromCalls}=require('../../code/src/main/dexi-task-proposals');
  const calls=['pack the reeds','charge a lamp'].map(title=>({name:'manage_tasks',input:{action:'add',title,date:'2032-05-02'}}));
  assert.equal(itemsFromCalls(calls,'pack the reeds tomorrow, plus charge a lamp.',at),null);
  assert.deepEqual(itemsFromCalls(calls,'pack the reeds and charge a lamp, both due tomorrow.',at).map(x=>x.title),
    calls.map(c=>c.input.title));
  assert.equal(itemsFromCalls(calls,'pack the reeds and charge a lamp, both due tomorrow at 7pm.',at),null);
  assert.equal(itemsFromCalls([calls[0],calls[0]],'pack the reeds twice, both due tomorrow.',at),null);
  assert.equal(itemsFromCalls(calls,'If she goes, pack the reeds and charge a lamp both due tomorrow.',at),null);
});

test('a standard ambiguous time asks for AM/PM and preserves the task, while a mismatched explicit clock never writes',async()=>{
  const f=fixture();
  const prompt='Put clean the case on my list for tomorrow at 7';
  const args={action:'add',title:'clean the case',date:'2032-05-02',time:'07:00'};
  const initial=await f.make(f.user(prompt)).localTool(response('manage_tasks',args));
  assert.match(initial.text,/AM or PM/);assert.equal(f.cards.length,0);
  f.rows.push({role:'model',model:'dexi-local',text:initial.text});
  const done=await f.make(f.user('PM.')).localTool(response('manage_tasks',{...args,time:'19:00'}));
  assert.match(done.text,/19:00/);assert.equal(f.tasks.length,1);
  const bad=await f.make(f.user('Put clean the case on my list for tomorrow at 3pm')).localTool(response('manage_tasks',args));
  assert.match(bad.text,/time didn’t match/);assert.equal(f.tasks.length,1);
  const titleTime=await f.make(f.user('Put take the 7:30 train on my list for tomorrow')).localTool(response('manage_tasks',
    {action:'add',title:'take the 7:30 train',date:args.date}));
  assert.match(titleTime.text,/Added/);assert.equal(f.tasks.at(-1).time,undefined);
});

test('task dates respect local calendar weekdays and day offsets; words inside the title never authorize a due time',async()=>{
  const f=fixture();
  const call=(text,title,date,extra={})=>f.make(f.user(text)).localTool(response('manage_tasks',{action:'add',title,date,...extra}));
  assert.match((await call('Put RSVP in my list in three days','RSVP','2032-05-04')).text,/Added/);
  assert.doesNotMatch((await call('Put RSVP in my list in three days','RSVP','2032-05-03')).text,/Added/);
  assert.doesNotMatch((await call('Put RSVP in my list next Tuesday','RSVP','2032-05-05')).text,/Added/);
  assert.doesNotMatch((await call('Put take the 7:30 train on my list for tomorrow','take the 7:30 train','2032-05-02',{time:'07:30'})).text,/Added/);
  assert.match((await call('Put RSVP in my list tomorrow at 7:30','RSVP','2032-05-02',{time:'19:30'})).text,/AM or PM/);
  assert.match((await call('Put RSVP in my list tomorrow at 07:30','RSVP','2032-05-02',{time:'07:30'})).text,/Added/);
});

test('model-driven compound focus keeps the requested phases, sites and sound, never borrowed or swapped settings',async t=>{
  const f=fixture();t.after(()=>f.timer.reset());
  const text='can you start my timer for 40 min work 10 min break block facebook isntagram and youtube play drizzlo or gidelo';
  const input={action:'start',workMin:40,breakMin:10,sound:'drizzlo',sites:'facebook.com,instagram.com,youtube.com'};
  const propose=(typed,fields)=>f.make(f.user(typed)).localTool(response('control_pomodoro',fields));
  for (const [msg,fields] of [
    [text,{...input,workMin:10,breakMin:40}],
    [text,{...input,phase:'break'}],
    [text,{...input,sound:'rain'}],
    [text,{...input,sites:'facebook.com,youtube.com'}],
    [text,{...input,volume:50}],
    [text,{...input,sound:undefined}],
    ['Focus for twenty-five minutes',{action:'start',workMin:20}],
    ['Start a timer and block example.com',{action:'start',sites:'x.com'}],
    ['Block https://example.com/path/facebook.com in my timer',{action:'block',sites:'facebook.com'}],
    ['Start a timer, block rain.com',{action:'start',sites:'rain.com',sound:'rain'}],
    ['Focus for ten minutes and play Rain at 25% volume',{action:'start',workMin:10,sound:'rain',volume:52}],
    ['Please block YouTube or Reddit on the focus timer',{action:'block',sites:'youtube.com,reddit.com'}],
    ['Please block Gmail and unknownsite on the focus timer',{action:'block',sites:'gmail.com'}],
  ]) {
    const r=await propose(msg,fields);assert.match(r.text,/couldn’t match/i,msg);assert.equal(f.timer.state().phase,'idle');
  }
  assert.equal(f.cards.length,0);
  f.allow(false);const no=await propose(text,input);assert.equal(no.text,'Timer unchanged.');assert.equal(f.timer.state().phase,'idle');
  f.allow(true);const yes=await propose(text,input);assert.match(yes.text,/work phase is running/);
  assert.match(f.cards.at(-1).detail,/40 min work, 10 min break, Drizzlo/);
  assert.deepEqual(f.timer.state().blocklist,['facebook.com','instagram.com','youtube.com']);
  assert.equal(f.timer.state().workMin,40);assert.equal(f.timer.state().breakMin,10);
  assert.equal(f.timer.state().sound,'drizzlo');assert.deepEqual(f.events.at(-1),['control_pomodoro','skill-result',true]);
});

test('ordinary timer paraphrases use native calls with equivalent grounded units and exact website boundaries',()=>{
  const {decision}=require('../../code/src/main/dexi-natural-request');
  for (const [text,input] of [
    ['I have half an hour to concentrate',{action:'start',workMin:30}],
    ['A work block for 40 minutes sounds good',{action:'start',workMin:40}],
    ['Could I get a 40 minute focus session with a ten minute break? Keep me off YouTube and Isntagram while I work, and play Drizzlo.',
      {action:'start',workMin:40,breakMin:10,sound:'drizzlo',sites:'youtube.com,instagram.com'}],
    ['Could I get a 40 minute focus session with a ten minute break and Drizzlo?',{action:'start',workMin:40,breakMin:10,sound:'drizzlo'}],
    ['Work for forty-five minutes with a fifteen-minute break',{action:'start',workMin:45,breakMin:15}],
    ['Time for a 25/5 Pomodoro',{action:'start',workMin:25,breakMin:5}],
    ['Could we get a 10 min rest before a 30 min work session?',{action:'start',phase:'break',breakMin:10,workMin:30}],
    ['can you start a promodoro timer for 40 minutes work 10 minute break with youtube andfacebook blocked?',{action:'start',workMin:40,breakMin:10,sites:'youtube.com,facebook.com'}],
    ['Turn the Focus Timer sound to rain at twenty-five percent',{action:'configure',sound:'rain',volume:25}],
    ['Please block https://www.example.org/downloads in my work timer',{action:'block',sites:'example.org'}],
    ['Please block Bloomberg in my timer',{action:'block',sites:'bloomberg.com'}],
  ]) assert.ok(decision(text,response('control_pomodoro',input),new Date(at),{conversational:true}).command,text);
});

test('local calendar pins named dates, leap days, weekday offsets and conflicting descriptions, including multi-task and relative deadlines',()=>{
  const {readDate}=require('../../code/src/main/dexi-calendar-date');
  const {itemsFromCalls}=require('../../code/src/main/dexi-task-proposals');
  for(const [text,day] of [
    ['on Tuesday','2032-05-04'],['next Tuesday','2032-05-04'],['last Monday','2032-04-26'],
    ['Friday next week','2032-05-07'],['on the 1st of December','2032-12-01'],['December 1, 2033','2033-12-01'],
    ['15/06/2032','2032-06-15'],['06/15/2032','2032-06-15'],['3/4',null],['31 February',null],
    ['Tuesday, May 5th',null],['May 5, 2032 (Wednesday)','2032-05-05'],['Saturday','2032-05-01'],
    ['in 1 month','2032-06-01'],['next week',null],['3/4/2032, to be precise 2032-04-03','2032-04-03'],
    ['next February 29','2036-02-29'],['03/04/2032 and 13/05/2032',null],
  ]) assert.equal(readDate(text,at),day,text);
  const boundary=new Date(2032,0,31,23,59);
  assert.equal(readDate('in one month',boundary),'2032-02-29');
  assert.equal(readDate('tomorrow',boundary),'2032-02-01');
  assert.equal(readDate('today',boundary),'2032-01-31');
  assert.deepEqual(relativeDue('30 minutes before 6:30 pm on next Tuesday',at),{date:'2032-05-04',time:'18:00'});
  const list=[{name:'manage_tasks',input:{action:'add',title:'pack reeds',date:'2032-05-04'}},
    {name:'manage_tasks',input:{action:'add',title:'charge radio',date:'2032-05-27'}}];
  assert.deepEqual(itemsFromCalls(list,'pack reeds on Tuesday; charge radio on 27 May.',at),list.map(({input:{title,date}})=>({title,date})));
  assert.equal(itemsFromCalls([{...list[0],input:{...list[0].input,date:'2032-05-11'}},list[1]],'pack reeds on Tuesday; charge radio on 27 May.',at),null);
});
test('ambiguous written dates ask once; a direct date clarification runs the original task with its verified time',async()=>{
  const f=fixture(),text='Put pack reeds on my list for 3/4 at noon';
  const input={action:'add',title:'pack reeds',date:'2033-04-03',time:'12:00'};
  const initial=await f.make(f.user(text)).localTool(response('manage_tasks',input));
  assert.match(initial.text,/What day/);assert.equal(f.cards.length,0);
  f.rows.push({role:'model',model:'dexi-local',text:initial.text});
  const done=await f.make(f.user('3 April 2033.')).localTool(response('manage_tasks',input));
  assert.match(done.text,/2033-04-03 at 12:00/);assert.equal(f.tasks.length,1);
  for(const [msg,date] of [['Put RSVP on my list next Tuesday','2032-06-01'],['Put RSVP on my list for December 1','2032-11-11']]) {
    assert.match((await f.make(f.user(msg)).localTool(response('manage_tasks',{action:'add',title:'RSVP',date}))).text,/couldn’t verify/);
  }
  // A clock/day inside an explicitly named task does not become its deadline.
  const title='leave 30 minutes before 6 tomorrow';
  const metadata=await f.make(f.user('Add a task called '+title)).localTool(response('manage_tasks',{action:'add',title,date:'2032-05-02',time:'05:30'}));
  assert.match(metadata.text,/What day/);assert.equal(f.tasks.length,1);
  const zone=await f.make(f.user('Add RSVP to my list for tomorrow at noon EST')).localTool(response('manage_tasks',
    {action:'add',title:'RSVP',date:'2032-05-02',time:'12:00'}));
  assert.match(zone.text,/device’s timezone/);assert.equal(f.tasks.length,1);
});

test('a task never silently moves across a missing spring-forward wall clock',()=>{
  const {spawnSync}=require('node:child_process');
  const modulePath=require.resolve('../../code/src/main/tasks');
  const child=spawnSync(process.execPath,['-e',
    "const assert=require('node:assert/strict'),{dueMsFromParts:due}=require(process.argv[1]);"+
    "assert.throws(()=>due('2024-10-06','02:30'),/local time does not exist/);"+
    "assert.equal(new Date(due('2024-10-06','03:30').dueMs).getHours(),3);",modulePath],
    {encoding:'utf8',env:{...process.env,TZ:'Australia/Sydney'}});
  assert.equal(child.status,0,child.stderr);
});

test('spaced and packed local clocks are resolved from user data after the model chooses Tasks',async()=>{
  const f=fixture();
  const title='attend music info session at e39';
  for (const [clock,time] of [['12 30 pm','12:30'],['7 15 p.m.','19:15'],['1230pm','12:30'],['18 05','18:05']]) {
    const u=f.user('make me a task due at '+clock+' today call it '+title);
    const answer=await f.make(u).localTool(response('manage_tasks',{action:'add',title}));
    assert.match(answer.text,/Added/);
    assert.equal(f.tasks.at(-1).time,time);
  }
  const spoken=f.user('put the library pickup on my list for tomorrow at 7 15');
  const ask=await f.make(spoken).localTool(response('manage_tasks',{action:'add',title:'library pickup'}));
  assert.match(ask.text,/AM or PM/);
  f.rows.push({role:'model',model:'dexi-local',text:ask.text});
  const answer=await f.make(f.user('pm')).localTool(response('manage_tasks',{action:'add',title:'library pickup'}));
  assert.match(answer.text,/19:15/);
  assert.deepEqual([f.tasks.at(-1).date,f.tasks.at(-1).time],['2032-05-02','19:15']);
  for(const clock of ['7 15 am pm','12 79 pm','12:30 pm or 2 pm','19:15 am']) {
    const u=f.user('make a task for today at '+clock+' called pay the bill');
    const r=await f.make(u).localTool(response('manage_tasks',{action:'add',title:'pay the bill'}));
    assert.doesNotMatch(r.text,/Added/);
  }
});

test('the model can infer an implied meridiem without a separate question but must show it before approval',async()=>{
  for (const [title, meridiem, time] of [['sleep','pm','23:15'], ['check the late-morning stock','am','11:15']]) {
    const f=fixture();
    f.before(()=>assert.equal(f.tasks.length,0));
    const u=f.user('help me set a task called '+title+' make it due at 1115 today');
    const result=await f.make(u).localTool(response('manage_tasks',{action:'add',title,time,inferredMeridiem:meridiem}));
    assert.match(result.text,/Added/);
    assert.match(f.cards[0].detail,new RegExp('Due 2032-05-01 at '+time));
    assert.match(f.cards[0].detail,new RegExp('Assuming '+meridiem.toUpperCase()));
    assert.deepEqual(f.tasks.map(x=>[x.title,x.date,x.time]),[[title,'2032-05-01',time]]);
    assert.ok(!Object.hasOwn(f.tasks[0],'inferredMeridiem'));
  }
});

test('an inference is not accepted over conflicting clocks, invented fields, or a declined confirmation',async()=>{
  const cases=[
    ['1115 am','23:15','pm',true,0],
    ['1115','22:15','pm',true,0],
    ['1115 or 10:00','23:15','pm',true,0],
    ['1175','23:15','pm',true,0],
    ['1115','23:15','maybe',true,0],
    ['1115','23:15',undefined,true,0],
    ['1115','23:15','pm',false,1],
  ];
  for(const [clock,time,guess,approve,cards] of cases){
    const f=fixture(), title='check the demo folder';
    const input={action:'add',title,time,...(guess===undefined?{}:{inferredMeridiem:guess})};
    f.allow(approve);
    const result=await f.make(f.user('Put '+title+' on my list today at '+clock))
      .localTool(response('manage_tasks',input));
    assert.doesNotMatch(result.text,/Added/);
    assert.deepEqual([f.cards.length,f.tasks.length],[cards,0]);
  }
  const f=fixture();
  const result=await f.make(f.user('help me decide when to sleep at 1115 today')).localTool({toolCalls:[],text:'Nothing requested'});
  assert.equal(result,null);
  assert.deepEqual([f.cards.length,f.tasks.length],[0,0]);
});

test('redundant provider meridiem markers do not reject a matching explicit clock',async()=>{
  for (const [when,date] of [['tomorrow at 7 am','2032-05-02'],['Sunday 2 May 2032 at 07:00 local time','2032-05-02']]) {
    const f=fixture(),title='Order the QA keyboard';
    const u=f.user('Add a high-priority task named '+title+' due '+when+'.');
    const result=await f.make(u).localTool(response('manage_tasks',
      {action:'add',title,date,time:'07:00',priority:'high',inferredMeridiem:'am'}));
    assert.match(result.text,/Added/);
    assert.equal(f.cards.length,1);
    assert.match(f.cards[0].detail,/2032-05-02 at 07:00, high priority/);
    assert.doesNotMatch(f.cards[0].detail,/Assuming/);
    assert.equal(f.tasks.length,1);
  }
});

test('connected Focus and Bookmark requests require an actual provider call, never acting on prose or errors', async t=>{
  const f=fixture(), text='Start a 40-minute Focus Timer work session with a 10-minute break. Block YouTube and Facebook during focus.';
  t.after(()=>f.timer.reset());
  for(const prompt of [text,'Open the Bookmarks Library in this browser.']) {
    for(const reply of [{text:'I cannot do that.',toolCalls:[]}, {text:'Here are the steps.'},
      {error:'provider unavailable',...response('control_pomodoro',{action:'start'})}]) {
      const turn=f.make(f.user(prompt),{browser:{bookmarks:{library:()=>assert.fail('Unexpected bookmark action')}}});
      assert.equal(await turn.localTool(reply),null);
    }
  }
  assert.equal(f.cards.length,0);
  assert.equal(f.timer.state().phase,'idle');
});

test('an explicit compound session keeps the typed durations and sites when the timer proposal disagrees',async t=>{
  const f=fixture();
  t.after(()=>f.timer.reset());
  const text='Start a 40-minute Focus Timer work session with a 10-minute break. Block YouTube and Facebook during focus.';
  const wrong={action:'start',phase:'break',workMin:10,breakMin:40,sites:'youtube.com,reddit.com',sound:'rain'};
  const run=(reply,request=text)=>f.make(f.user(request)).localTool(reply);
  f.allow(false);
  assert.equal((await run(response('control_pomodoro',wrong))).text,'Timer unchanged.');
  assert.equal(f.timer.state().phase,'idle');
  assert.match(f.cards.at(-1).detail,/Start work: 40 min work, 10 min break.*youtube\.com, facebook\.com/);
  assert.doesNotMatch(f.cards.at(-1).detail,/reddit|rain/i);
  f.allow(true);
  assert.match((await run(response('control_pomodoro',wrong))).text,/work phase is running/);
  assert.deepEqual(f.timer.state().blocklist,['youtube.com','facebook.com']);
  const shown=f.cards.length;
  await run({toolCalls:[{name:'control_pomodoro',input:wrong,parseError:true}]});
  await run(response('control_pomodoro',wrong),'Do not '+text);
  assert.equal(f.cards.length,shown);
});

test('an explicit Bookmark Library request recovers from the wrong library schema before consent',async()=>{
  const f=fixture();
  let opened=0;
  const run=reply=>f.make(f.user('Open the Bookmarks Library in this browser.'),
    {browser:{bookmarks:{library:()=>++opened}}}).localTool(reply);
  f.allow(false);
  assert.match((await run(response('open_browser_library',{section:'bookmarks'}))).text,/No browser action/);
  assert.equal(opened,0);
  f.allow(true);
  assert.equal(await run({text:'I can help with bookmarks.'}),null);
  assert.equal(opened,0);
  assert.match((await run(response('manage_bookmarks',{action:'open_saved',name:'Bookmarks Library'}))).text,/Opened your Bookmarks library/);
  assert.equal(opened,1);
  assert.match((await run(response('open_browser_library',{section:'downloads'}))).text,/Opened your Bookmarks library/);
  assert.equal(opened,2);
  const cards=f.cards.length;
  await run({toolCalls:[{name:'manage_bookmarks',parseError:true}]});
  assert.equal(f.cards.length,cards);
});

test('a source-only report prefers authored items and recovers one unambiguous provider list',()=>{
  const {sourceOnlyChecklistCount,fitSourceOnlyChecklist}=require('../../code/src/main/report-intent');
  const brief='Create a report titled Release checklist. Include a summary and a three-item checklist. Use only the information in this prompt.';
  assert.equal(sourceOnlyChecklistCount(brief),3);
  assert.equal(sourceOnlyChecklistCount(brief.replace('Use only','Do not use only')),0);
  const authored=brief.replace('checklist. Use','checklist: inspect the housing, test the keys, and check the cable. Use');
  const report=fitSourceOnlyChecklist(null,3,authored);
  assert.equal(report.title,'Release checklist');
  assert.deepEqual(report.blocks[0].items,[
    {text:'inspect the housing',done:false},{text:'test the keys',done:false},{text:'check the cable',done:false},
  ]);
  const list={type:'list',ordered:true,items:['Inspect the housing','Test the keys','Check the cable']};
  assert.deepEqual(fitSourceOnlyChecklist({blocks:[list]},3,brief).blocks[0].items.map(item=>item.text),list.items);
  assert.equal(fitSourceOnlyChecklist({blocks:[list,list]},3,brief),null);
});

test('a date answer preserves a verified context-inferred time, never an altered clock',async()=>{
  for(const [reply,time,marker,approve,cards] of [
    ['Tomorrow','23:15','pm',true,1],
    ['Tomorrow',undefined,undefined,true,1],
    ['Tomorrow','23:15',undefined,false,1],
    ['Tomorrow','11:15','am',true,0],
    ['Tomorrow at 10 pm','23:15','pm',true,0],
    ['Tomorrow AM','23:15','pm',true,0],
    ['Don’t add it tomorrow','23:15','pm',true,0],
  ]) {
    const f=fixture(),title='check the demo clock';
    const initial=await f.make(f.user('Make a task called '+title+' due at 1115'))
      .localTool(response('manage_tasks',{action:'add',title,time:'23:15',inferredMeridiem:'pm'}));
    assert.match(initial.text,/What day/);
    assert.deepEqual([f.cards.length,f.tasks.length],[0,0]);
    f.rows.push({role:'model',model:'dexi-local',text:initial.text});
    f.allow(approve);
    await f.make(f.user(reply)).localTool(response('manage_tasks',{
      action:'add',title,date:'2032-05-02',...(time?{time}:{}),...(marker?{inferredMeridiem:marker}:{})
    }));
    assert.equal(f.cards.length,cards,reply);
    if(cards) assert.match(f.cards[0].detail,/Assuming PM.*Due 2032-05-02 at 23:15/);
    assert.deepEqual(f.tasks.map(t=>[t.title,t.date,t.time]),cards&&approve?[[title,'2032-05-02','23:15']]:[]);
  }
});

test('an invalid inference asks a bound time question without trusting the bad proposal',async()=>{
  const f=fixture(),title='check the recovery clock';
  const initial=await f.make(f.user('Make a task called '+title+' due at 1115 today'))
    .localTool(response('manage_tasks',{action:'add',title,date:'2038-12-03',time:'22:15',inferredMeridiem:'pm'}));
  assert.match(initial.text,/Include AM or PM/);
  assert.deepEqual([f.cards.length,f.tasks.length],[0,0]);
  f.rows.push({role:'model',model:'dexi-local',text:initial.text});
  const result=await f.make(f.user('1115 PM')).localTool(response('manage_tasks',{action:'add',title,time:'23:15'}));
  assert.match(result.text,/Added/);
  assert.deepEqual(f.tasks.map(t=>[t.title,t.date,t.time]),[[title,'2032-05-01','23:15']]);
});

test('a repeated compact clock answers the pending clarification without opening a second task',async()=>{
  for (const reply of ['1115 PM','11:15 pm','23:15']) {
    const f=fixture(), title='check the blue demo folder';
    const request=f.user('help me set a task called '+title+' make it due at 1115 today');
    const initial=await f.make(request).localTool(response('manage_tasks',{action:'add',title}));
    assert.match(initial.text,/AM or PM/);
    assert.deepEqual([f.cards.length,f.tasks.length],[0,0]);
    f.rows.push({role:'model',model:'dexi-local',text:initial.text});
    const answer=await f.make(f.user(reply)).localTool(response('manage_tasks',{action:'add',title,date:'2032-05-01',time:'23:15'}));
    assert.match(answer.text,/Added/);
    assert.equal(f.cards.length,1);
    assert.deepEqual(f.tasks.map(x=>[x.title,x.date,x.time]),[[title,'2032-05-01','23:15']]);
  }
});

test('an explicit night-period reply resolves only the pending task clock and keeps its date',async()=>{
  const title='sleep', ask='Set a task called sleep for tomorrow at 1115';
  const atNight='At night.';
  const unixDay=(year,month,day,h,m,sec=0)=>new Date(year,month-1,day,h,m,sec).getTime();
  const nearMidnight=unixDay(2032,5,1,23,59,59);
  const step=(f,text,createdAt=at)=>f.make(f.user(text,{createdAt}),{now:()=>createdAt});
  const add=params=>response('manage_tasks',{action:'add',title,...params});
  const begin=async(f,text,createdAt=at)=>{
    const q=await step(f,text,createdAt).localTool(add({}));
    assert.match(q.text,/AM or PM/);
    f.rows.push({role:'model',model:'dexi-local',text:q.text});
  };
  for (const [text,reply,date,initial,answer,marker] of [
    [ask,atNight,'2032-05-02',nearMidnight,nearMidnight+2000],
    ['Set a task called sleep for today at 1115','Tonight, please.','2032-05-01',at,at,'pm'],
    ['Set a task called sleep for today at 1115','Tonight works for me.','2032-05-01',at,at],
  ]) {
    const f=fixture();
    await begin(f,text,initial);
    const u=f.user(reply,{createdAt:answer});
    const form=()=>f.make(u,{now:()=>answer});
    const bound=form();
    assert.match(bound.suffix,/same unfinished task/);
    const r=await bound.localTool(add({time:'23:15',...(marker?{inferredMeridiem:marker}:{})}));
    assert.match(r.text,/Added/);
    assert.equal(f.cards.length,1);
    assert.match(f.cards[0].detail,new RegExp('Due '+date+' at 23:15'));
    assert.doesNotMatch(f.cards[0].detail,/Assuming/);
    assert.deepEqual(f.tasks.map(t=>[t.title,t.date,t.time]),[[title,date,'23:15']]);
    const repeat=await form().localTool(add({time:'23:15'}));
    assert.match(repeat.text,/already used/);
    assert.equal(f.tasks.length,1);
  }
  for(const [answer,params,cards,allow] of [
    ['Don’t add it, at night.',{time:'23:15'},0,true],
    [atNight,{time:'22:15'},0,true],
    [atNight,{time:'23:15',inferredMeridiem:'am'},0,true],
    ['Never mind. How is the weather?',{time:'23:15'},0,true],
    ['1030 PM',{time:'22:30'},0,true],
    ['Tonight.',{time:'23:15'},0,true], // conflicts with the original tomorrow
    [atNight,{time:'23:15'},1,false],
  ]) {
    const f=fixture();
    await begin(f,ask);
    f.allow(allow);
    const r=await step(f,answer).localTool(add(params));
    assert.doesNotMatch(r.text,/^Added/);
    assert.equal(f.cards.length,cards,answer);
    assert.equal(f.tasks.length,0);
  }
  const f=fixture();
  await begin(f,ask);
  const newTask=await step(f,'Make a task called tune the clarinet tomorrow at 7 am')
    .localTool(response('manage_tasks',{action:'add',title:'tune the clarinet'}));
  assert.match(newTask.text,/Added/);
  assert.deepEqual(f.tasks.map(t=>[t.title,t.date,t.time]),[['tune the clarinet','2032-05-02','07:00']]);
});

test('a twelve-hour night answer never chooses noon or silently jumps to another date',async()=>{
  const {clarifiedClock,typedClock}=require('../../code/src/main/dexi-clock-input');
  const title='sleep', clockProps=['12:00','12:30','00:00','00:30',undefined];
  const call=time=>response('manage_tasks',{action:'add',title,...(time?{time}:{})});
  for(const number of ['1200','1230']) {
    const original='Help me set a task called sleep make it due at '+number+' today';
    for(const night of ['At night.','Tonight.','Tonight works for me.']) {
      assert.equal(clarifiedClock(original,night),null);
      assert.equal(typedClock('due at '+number+' '+night),null);
      for(const time of clockProps) {
        const f=fixture();
        const initial=await f.make(f.user(original)).localTool(call());
        assert.match(initial.text,/AM or PM/);
        f.rows.push({role:'model',model:'dexi-local',text:initial.text});
        const r=await f.make(f.user(night)).localTool(call(time));
        assert.match(r.text,/exact local date and a 24-hour time/);
        assert.deepEqual([f.cards.length,f.tasks.length],[0,0],night+' '+time);
      }
    }
    for(const text of [
      'Make a task called sleep today at '+number+' tonight',
      'Make a task called sleep for 30 minutes before '+number+' tonight',
    ]) {
      const f=fixture();
      const r=await f.make(f.user(text)).localTool(call('12:00'));
      assert.match(r.text,/exact local date and a 24-hour time/);
      assert.deepEqual([f.cards.length,f.tasks.length],[0,0]);
    }
  }
  const plain=fixture();
  assert.match((await plain.make(plain.user('Make a task called sleep on 2 May 2032 at 00:30 local time'))
    .localTool(call('00:30'))).text,/Added/);
  assert.deepEqual(plain.tasks.map(t=>[t.date,t.time]),[['2032-05-02','00:30']]);
  const noon=fixture();
  assert.match((await noon.make(noon.user('Make a task called sleep due at 12 30 pm today'))
    .localTool(call('12:30'))).text,/Added/);
  assert.equal(noon.tasks[0].time,'12:30');
});

test('ambiguous, conflicting, negated and denied clarifications cannot save a task',async()=>{
  for (const [reply,time,allow,cards] of [
    ['1115 PM or 10 PM','23:15',true,0], ['1030 PM','22:30',true,0], ['1115 PM','11:15',true,0],
    ['Don’t add it, 1115 PM','23:15',true,0], ['1115 PM','23:15',false,1],
  ]) {
    const f=fixture(), title='check the demo clock';
    const initial=await f.make(f.user('Make a task called '+title+' due at 1115 today'))
      .localTool(response('manage_tasks',{action:'add',title}));
    assert.match(initial.text,/AM or PM/);
    f.rows.push({role:'model',model:'dexi-local',text:initial.text});
    f.allow(allow);
    const result=await f.make(f.user(reply)).localTool(response('manage_tasks',{action:'add',title,time}));
    assert.doesNotMatch(result.text,/Added/);
    assert.equal(f.cards.length,cards);
    assert.equal(f.tasks.length,0);
  }
});

test('the model can use sidebar utilities alongside Reports and Sites without commands or remote results',async()=>{
  const f=fixture();
  const ids=require('../../code/src/main/dexi-sidebar-utilities').names;
  const definitions=require('../../code/src/main/ai-skills').toolDefinitions();
  assert.ok([...ids,'make_report','make_site'].every(id=>definitions.some(d=>d.function.name===id)));
  let note='private scratchpad', running=false, mediaActions=0;
  const record={id:'a',title:'Music practice stream',muted:false};
  const utilityDeps={notes:{read:()=>note,append:v=>{note+='\n'+v;}},
    stopwatch:action=>{running=action==='start';return {running,elapsed:12345};},
    media:{list:()=>[record],apply:()=>++mediaActions===1}};
  const send=(text,name,args)=>f.make(f.user(text),{utilityDeps}).localTool(response(name,args));
  assert.match((await send('What’s 18 percent of 240?','sidebar_utility',{action:'calculate',a:18,b:240,operator:'percent_of'})).text,/43\.2/);
  assert.match((await send('Five miles in kilometres please','sidebar_utility',{action:'convert',a:5,measurement:'Length',from:'mi',to:'km'})).text,/8\.04672/);
  assert.match((await send('Current time in Tokyo?','sidebar_utility',{action:'time',zone:'Asia/Tokyo'})).text,/Asia\/Tokyo/);
  assert.match((await send('Could you toss a coin?','sidebar_utility',{action:'flip'})).text,/Heads|Tails/);
  assert.match((await send('a d20 please','sidebar_utility',{action:'roll',a:20})).text,/^Rolled (?:[1-9]|1\d|20) on a d20/);
  assert.equal((await send('Count the words in evening music','sidebar_utility',{action:'count',text:'evening music'})).text,'2 words · 13 characters · 1 lines');
  assert.equal(f.cards.length,0);
  f.allow(false);
  await send('Jot down bring the reeds for me','manage_quick_notes',{action:'append',text:'bring the reeds'});
  assert.equal(note,'private scratchpad');
  f.allow(true);
  assert.match((await send('Jot down bring the reeds for me','manage_quick_notes',{action:'append',text:'different contents'})).text,/Nothing changed/);
  await send('Jot down bring the reeds for me','manage_quick_notes',{action:'append',text:'bring the reeds'});
  assert.match((await send('What did I jot down?','manage_quick_notes',{action:'read'})).text,/bring the reeds/);
  assert.match((await send('Time how long I take without a countdown','control_stopwatch',{action:'start'})).text,/00:00:12 · running/);
  assert.match((await send('Which tab is making noise?','manage_now_playing',{action:'list'})).text,/Music practice stream/);
  assert.match((await send('Quiet the Music practice stream','manage_now_playing',{action:'mute',title:'Music practice stream'})).text,/Mute: Music/);
});

test('verbatim quoted note content is data, but does not override outer negation or consent',async()=>{
  const f=fixture(), body='Don’t forget the reeds', word='Jot down “'+body+'”.';
  const writes=[];
  const utilityDeps={notes:{append:b=>writes.push(b),read:()=>writes.join('')}};
  const call=text=>response('manage_quick_notes',{action:'append',text});
  const send=(text,payload=body)=>f.make(f.user(text),{utilityDeps}).localTool(call(payload));
  f.allow(false);
  assert.match((await send(word)).text,/No browser action was taken/);
  assert.deepEqual(writes,[]);
  f.allow(true);
  for(const [text,payload] of [
    ['Don’t jot down “'+body+'”.',body],
    ['Jot down “'+body+'”, but do not save it.',body],
    ['“'+body+'”',body],
    ['Hypothetically, jot down “'+body+'”.',body],
    ['Jot down '+body+'.',body],
    ['Jot down “'+body+'\u202e”.',body+'\u202e'],
    [word,'don’t forget the reeds'],
  ]) assert.doesNotMatch((await send(text,payload)).text,/^Added/);
  assert.equal(f.cards.length,1,'only the original literal proposal reached consent');
  const msg=f.user(word);
  assert.match((await f.make(msg,{utilityDeps}).localTool(call(body))).text,/^Added/);
  assert.deepEqual(writes,[body]);
  assert.equal(f.cards.at(-1).detail,body);
  assert.match((await f.make(msg,{utilityDeps}).localTool(call(body))).text,/already used/);
  assert.deepEqual(writes,[body]);
});

test('native tool offers do not mistake a task or note about a report or website for artifact creation',()=>{
  const {detectSiteIntent}=require('../../code/src/main/site-intent');
  const {detectReportIntent}=require('../../code/src/main/report-intent');
  const messages=text=>[{role:'user',text}];
  const task=messages('Make me a task to build the website tomorrow');
  const note=messages('Write a quick note to prepare the report');
  assert.equal(detectSiteIntent(task,null),null);
  assert.equal(detectReportIntent(note,null),null);
  assert.equal(detectSiteIntent(messages('Build a website with a calculator'),null).skill,'make_site');
  assert.equal(detectReportIntent(messages('Make a report about productivity and tasks'),null).skill,'make_report');
});

test('Stopwatch uses shared monotonic state and adds no background work',()=>{
  const {createStopwatch}=require('../../code/src/main/sidebar-stopwatch');
  let now=0;
  const stopwatch=createStopwatch(()=>now);
  assert.deepEqual(stopwatch('start'),{elapsed:0,running:true});
  now=1000;
  assert.deepEqual(stopwatch('start'),{elapsed:1000,running:true});
  assert.deepEqual(stopwatch('pause'),{elapsed:1000,running:false});
  now=5000;
  assert.deepEqual(stopwatch('status'),{elapsed:1000,running:false});
  assert.deepEqual(stopwatch('start'),{elapsed:1000,running:true});
  now=5500;
  assert.deepEqual(stopwatch('status'),{elapsed:1500,running:true});
  assert.deepEqual(stopwatch('reset'),{elapsed:0,running:false});
});

test('a frozen mock tomorrow date stops matching when a follow-up is sent after local midnight',async()=>{
  const before=new Date(2032,4,1,23,59,59).getTime();
  const after=new Date(2032,4,2).getTime();
  const run=(f,text,createdAt,input)=>{
    const u=f.user(text,{createdAt});
    return f.make(u,{now:()=>createdAt}).localTool(response('manage_tasks',{action:'add',priority:'high',...input}));
  };
  const f=fixture(), first='Help me make a new task called test high priority due tomorrow';
  const second='Please put a high priority reminder named decline-me on my task list for tomorrow';
  assert.match((await run(f,first,before,{title:'test',date:'2032-05-02'})).text,/Added/);
  const stale=await run(f,second,after,{title:'decline-me',date:'2032-05-02'});
  assert.match(stale.text,/couldn.t verify the requested due date/);
  assert.equal(f.cards.length,1);
  assert.equal(f.tasks.length,1);
  f.allow(false);
  const current=await run(f,second,after,{title:'decline-me',date:'2032-05-03'});
  assert.match(current.text,/No task was changed or shared/);
  assert.equal(f.cards.at(-1).title,'Add task: decline-me?');
  assert.equal(f.tasks.length,1);
});

function frozenTaskProvider(t,after,reply){
  const fs=require('node:fs'), os=require('node:os'), path=require('node:path');
  const {createRequire}=require('node:module');
  const file=require.resolve('../../code/src/main/ai');
  const appRequire=createRequire(file);
  const realProviders=appRequire('./ai-providers');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'dex-clock-provider-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  fs.writeFileSync(path.join(dir,'ai-config.json'),JSON.stringify({
    routing:{mode:'off'},providers:{nim:{key:'local-test',model:realProviders.PROVIDERS.nim.defaultModel}},
  }));
  const storage=require('./synthetic-keyring.cjs').syntheticKeyring();
  const module={exports:{}};
  let outbound;
  class ProviderDate extends Date {
    constructor(...args){super(...(args.length?args:[after]));}
  }
  const localRequire=name=>name==='electron'?{safeStorage:storage}:name==='./ai-providers'?{
    ...realProviders,chat:async(_id,opts)=>{
      outbound=opts;
      return reply(opts);
    },
  }:appRequire(name);
  new Function('require','module','__dirname','Date',fs.readFileSync(file,'utf8'))(localRequire,module,path.dirname(file),ProviderDate);
  const ai=module.exports.createAi({profile:{dir}});
  return {ai,appRequire,outbound:()=>outbound};
}

async function runFrozenTask({ai,appRequire},f,text,createdAt,now){
  const u=f.user(text,{createdAt});
  const nativeTurn=f.make(u,{now:()=>now});
  const loop=createSkillLoop({
    localTool:nativeTurn.localTool,
    turn:(messages,paint)=>ai.stream('calendar-check',messages,paint??(()=>{}),{
      systemSuffix:nativeTurn.offer()?nativeTurn.suffix:'',
      tools:appRequire('./ai-skills').toolDefinitions(),
    }),
    dispatch:()=>assert.fail('native Task tool must stay local'),
  });
  return loop.run([u]);
}

function mockTomorrow(system){
  const day=/Task request calendar: (\d{4}-\d{2}-\d{2})/.exec(system)?.[1]
    || /Current date: (\d{4}-\d{2}-\d{2})/.exec(system)?.[1];
  const date=new Date(day+'T12:00:00Z');
  date.setUTCDate(date.getUTCDate()+1);
  return date.toISOString().slice(0,10);
}

test('the first ordinary provider request uses the persisted local Tasks date even when dispatch crosses midnight',async t=>{
  const before=new Date(2032,4,1,23,59,59).getTime(), after=before+2000;
  let forcedDate=null;
  const provider=frozenTaskProvider(t,after,opts=>response('manage_tasks',{
    action:'add',title:'pack reeds',date:forcedDate??mockTomorrow(opts.system),time:'09:00',
  }));
  const text='Make a task called pack reeds due tomorrow at 9am';
  for(const [createdAt,queryDate,expected,forced,allow] of [
    [before,'2032-05-01','2032-05-02',null,true],
    [before,'2032-05-01',null,'2032-05-03',true],
    [after,'2032-05-02','2032-05-03',null,true],
    [after,'2032-05-02','2032-05-03',null,false],
  ]){
    const f=fixture(); f.allow(allow); forcedDate=forced;
    const result=await runFrozenTask(provider,f,text,createdAt,after);
    const outbound=provider.outbound();
    assert.match(outbound.system,/Current date: 2032-05-02/);
    assert.ok(outbound.system.includes('Task request calendar: '+queryDate));
    assert.equal(outbound.system.includes(String(createdAt)),false);
    assert.deepEqual(outbound.messages,[{role:'user',content:text}]);
    assert.equal(f.cards.length,expected?1:0);
    assert.equal(f.tasks.length,expected&&allow?1:0);
    if(expected) assert.ok(f.cards[0].detail.includes('Due '+expected+' at 09:00'));
    if(expected&&allow) assert.equal(f.tasks[0].date,expected);
    if(!expected) assert.match(result.text,/couldn.t verify the requested due date/i);
  }
});

test('Sydney spring-forward keeps tomorrow and rejects nonexistent local task times at the provider boundary',async t=>{
  // Some hosts do not restore their effective zone when TZ is deleted.
  // Keep the real clock/provider assertions in a fresh Sydney process.
  if (process.env.DEX_TEST_SYDNEY_PROVIDER_CLOCK!=='1') {
    const {spawnSync}=require('node:child_process');
    const env={...process.env,TZ:'Australia/Sydney',DEX_TEST_SYDNEY_PROVIDER_CLOCK:'1'};
    delete env.NODE_TEST_CONTEXT;
    const parentClock=()=>[process.env.TZ,Intl.DateTimeFormat().resolvedOptions().timeZone,new Date(at).toString()];
    const original=parentClock();
    const child=spawnSync(process.execPath,[
      '--test','--test-reporter=tap','--test-name-pattern=^Sydney spring-forward',__filename,
    ],{env,encoding:'utf8',timeout:15000});
    assert.ifError(child.error);
    assert.equal(child.status,0,child.stdout+child.stderr);
    assert.match(child.stdout,/^# pass 1$/m);
    assert.deepEqual(parentClock(),original);
    return;
  }
  assert.equal(Intl.DateTimeFormat().resolvedOptions().timeZone,'Australia/Sydney');
  const before=Date.parse('2026-10-03T15:59:59Z'), after=before+2000;
  for (const [text,createdAt,day,time,valid] of [
    ['Make a task called pack reeds due tomorrow at 9am',before,'2026-10-05','09:00',true],
    ['Make a task called pack reeds due today at 2:30am',after,'2026-10-04','02:30',false],
    ['Make a task called pack reeds due today at 2:30am',after,'2026-10-04','03:30',false],
    ['Make a task called pack reeds due today at 3:30am',after,'2026-10-04','03:30',true],
  ]){
    const fixtureProvider=frozenTaskProvider(t,after,opts=>response('manage_tasks',{
      action:'add',title:'pack reeds',date:createdAt===before?mockTomorrow(opts.system):day,time,
    }));
    const f=fixture(); f.allow(true);
    const result=await runFrozenTask(fixtureProvider,f,text,createdAt,after);
    const out=fixtureProvider.outbound();
    assert.match(out.system,/Current date: 2026-10-04\. Current local time: 03:00 \(Sunday, UTC\+11:00/);
    const offset=createdAt===before?'10':'11';
    assert.ok(out.system.includes('Task request calendar: 2026-10-04 (Sunday, UTC+'+offset+':00)'));
    assert.deepEqual(out.messages,[{role:'user',content:text}]);
    assert.equal(f.cards.length,valid?1:0);
    assert.equal(f.tasks.length,valid?1:0);
    if (valid) assert.deepEqual([f.tasks[0].date,f.tasks[0].time],[day,time]);
    else assert.match(result.text,/Nothing (?:has been added|changed|was added)|doesn.t exist/i);
  }
});

test('repeated local Tasks times show the first occurrence and exact saved offset',async()=>{
  const scenarios={
    'Australia/Sydney':{time:'02:30',expected:'2027-04-03T15:30:00.000Z',ordinary:'03:30'},
    'Australia/Lord_Howe':{time:'01:45',expected:'2027-04-03T14:45:00.000Z',ordinary:'02:00'},
  };
  const zone=process.env.DEX_TEST_FOLD_CLOCK;
  if (!Object.hasOwn(scenarios,zone)) {
    const {spawnSync}=require('node:child_process');
    for (const z of Object.keys(scenarios)) {
      const env={...process.env,TZ:z,DEX_TEST_FOLD_CLOCK:z};
      delete env.NODE_TEST_CONTEXT;
      const child=spawnSync(process.execPath,[
        '--test','--test-reporter=tap','--test-name-pattern=^repeated local Tasks times',__filename,
      ],{env,encoding:'utf8',timeout:15000});
      assert.ifError(child.error);
      assert.equal(child.status,0,child.stdout+child.stderr);
      assert.match(child.stdout,/^# pass 1$/m);
    }
    return;
  }
  assert.equal(Intl.DateTimeFormat().resolvedOptions().timeZone,zone);
  const {makeTask}=require('../../code/src/main/tasks');
  const {time,expected,ordinary}=scenarios[zone], day='2027-04-04';
  // A winter send has a different offset from the first due occurrence.
  const sent=new Date(2026,6,1,12).getTime();
  assert.notEqual(new Date(sent).getTimezoneOffset(),new Date(expected).getTimezoneOffset());
  async function ask(time,allow=true,changeZone=false) {
    const f=fixture(); f.allow(allow);
    if (changeZone) f.before(()=>{process.env.TZ='Etc/UTC';});
    const text='Make a task called pack reeds due '+day+(time?' at '+time:'');
    const u=f.user(text,{createdAt:sent});
    const turn=f.make(u,{now:()=>sent,tasks:(action,input)=>{
      assert.equal(action,'add');
      const row=makeTask(input);
      f.tasks.push(row);
      return row;
    }});
    const result=await createSkillLoop({
      turn:async()=>response('manage_tasks',{action:'add',title:'pack reeds',date:day,...(time?{time}:{})}),
      localTool:turn.localTool,dispatch:()=>assert.fail('Task results must stay local'),
    }).run([u]);
    assert.equal(result.localOnly,true);
    assert.equal(f.cards.length,1);
    return {f,result,detail:f.cards[0].detail};
  }
  const show=/first occurrence.*UTC\+11:00/i;
  const done=await ask(time);
  assert.match(done.detail,show);
  assert.match(done.result.text,show);
  assert.equal(done.f.tasks.length,1);
  assert.equal(new Date(done.f.tasks[0].dueMs).toISOString(),expected);
  const declined=await ask(time,false);
  assert.match(declined.detail,show);
  assert.match(declined.result.text,/No task was changed/);
  assert.equal(declined.f.tasks.length,0);
  const clear=await ask(ordinary), dayOnly=await ask();
  assert.doesNotMatch(clear.detail+clear.result.text+dayOnly.detail+dayOnly.result.text,/first occurrence|UTC\+/);
  assert.equal(clear.f.tasks.length,1);
  assert.equal(dayOnly.f.tasks.length,1);
  const shifted=await ask(time,true,true);
  assert.match(shifted.detail,show);
  assert.match(shifted.result.text,/time zone changed.*Nothing/s);
  assert.equal(shifted.f.tasks.length,0);
});

test('a bound clarification and explicit earlier draft have their own local calendar',async()=>{
  const before=new Date(2032,4,1,23,59,59).getTime(), after=before+2000;
  const read=(f,text,createdAt)=>f.make(f.user(text,{createdAt}),{now:()=>after});
  const raw='Make a task called pack reeds due tomorrow at 1115';
  const f=fixture();
  const question=await read(f,raw,before).localTool(response('manage_tasks',{action:'add',title:'pack reeds'}));
  assert.match(question.text,/Include AM or PM/);
  f.rows.push({role:'model',model:'dexi-local',text:question.text});
  const bound=read(f,'1115 PM',after);
  assert.match(bound.suffix,/Task request calendar: 2032-05-02/);
  assert.match(bound.suffix,/original request calendar only for the unfinished task: 2032-05-01/);
  assert.match((await bound.localTool(response('manage_tasks',{action:'add',title:'pack reeds',time:'23:15',date:'2032-05-02'}))).text,/Added/);
  assert.equal(f.tasks.length,1);
  assert.deepEqual([f.tasks[0].date,f.tasks[0].time],['2032-05-02','23:15']);
  const g=fixture();
  g.user('I need to pack reeds tomorrow at 9am',{createdAt:before});
  g.rows.push({role:'model',model:'fixture',text:'Should I put that on your task list?'});
  const yes=read(g,'Yes, add that to my task list',after);
  assert.match(yes.suffix,/Task request calendar: 2032-05-02/);
  assert.match(yes.suffix,/explicitly confirms the earlier task draft.*2032-05-01/);
  assert.match((await yes.localTool(response('manage_tasks',{action:'add',title:'pack reeds',date:'2032-05-02',time:'09:00',usePreviousDraft:true}))).text,/Added/);
  assert.equal(g.tasks[0].date,'2032-05-02');
  const h=fixture();
  const u=h.user('Make a task due tomorrow',{createdAt:before});
  const disallowed=h.make(u,{now:()=>after,allowed:false});
  assert.equal(disallowed.offer(),false);
  assert.equal(disallowed.suffix,'');
});

test('a destination after the named title is not part of the task title',async()=>{
  const f=fixture();
  const u=f.user('Please put a high priority reminder named decline-me on my task list for tomorrow');
  const r=await f.make(u).localTool(response('manage_tasks',{action:'add',title:'decline-me',priority:'high'}));
  assert.match(r.text,/Added .*decline-me.*/);
  assert.equal(f.cards.at(-1).title,'Add task: decline-me?');
  assert.equal(f.tasks.at(-1).date,'2032-05-02');
});

test('the connected provider, not the wording, chooses Tasks: paraphrases are reviewed, no function means no action',async()=>{
  const f=fixture(), text='I really must get the trumpet reeds restocked by tomorrow. Put that on my list?';
  let u=f.user(text);
  const noCall=f.make(u);
  assert.equal(noCall.offer(),true);
  assert.equal(await noCall.localTool({text:'I can help with that.'}),null);
  assert.equal(f.cards.length,0);
  assert.equal(f.tasks.length,0);

  // The title need not appear as a verbatim span for a single task.
  u=f.user(text);
  const call=response('manage_tasks',{action:'add',title:'Restock trumpet reeds'});
  f.allow(false);
  const denied=await f.make(u).localTool(call);
  assert.match(denied.text,/No task/);
  assert.equal(f.cards[0].title,'Add task: Restock trumpet reeds?');
  assert.equal(f.tasks.length,0);
  f.allow(true);
  const accepted=await f.make(f.user(text)).localTool(call);
  assert.match(accepted.text,/Added/);
  assert.deepEqual([f.tasks[0].title,f.tasks[0].date],['Restock trumpet reeds','2032-05-02']);

  const named=await f.make(f.user('Put “Never skip the soundcheck” on my list tomorrow')).localTool(
    response('manage_tasks',{action:'add',title:'Never skip the soundcheck'}));
  assert.match(named.text,/Added/);
  const negative=await f.make(f.user('Do not put “Never skip the soundcheck” on my list tomorrow')).localTool(
    response('manage_tasks',{action:'add',title:'Never skip the soundcheck'}));
  assert.match(negative.text,/No browser action ran/);
  assert.equal(f.tasks.length,2);
});

test('an intent-based follow-up can save the immediately preceding typed draft, but never replay a saved draft',async()=>{
  const f=fixture();
  const calls=[
    {name:'manage_tasks',input:{action:'add',title:'collect reeds',date:'2032-05-02',usePreviousDraft:true}},
    {name:'manage_tasks',input:{action:'add',title:'check instrument',date:'2032-05-01',usePreviousDraft:true}},
  ];
  const send=async(model,author='user')=>{
    f.user('collect reeds tomorrow; check instrument today',{role:author});
    f.rows.push({role:'model',model,text:'Two possibilities.'});
    const follow=f.user('Yep, let’s go ahead with those.');
    return f.make(follow,{tasks:(action,params)=>{
      assert.equal(action,'add-many');f.tasks.push(...params.items);return params.items;}}).localTool({toolCalls:calls});
  };
  assert.match((await send('configured-provider')).text,/Added 2 tasks/);
  assert.equal(f.cards.length,1);
  assert.match((await send('dexi-local')).text,/Nothing changed/);
  assert.match((await send('configured-provider','tool')).text,/Nothing changed/);
  assert.equal(f.tasks.length,2);
});

test('a single proposed draft accepts normal follow-up wording and optional false is harmless',async()=>{
  const f=fixture();
  f.user('Maybe check the music room tomorrow');
  f.rows.push({role:'model',model:'configured-provider',text:'You could add one task.'});
  const u=f.user('Yep, put that on my list.');
  const added=await f.make(u).localTool(response('manage_tasks',{action:'add',title:'check the music room',usePreviousDraft:true}));
  assert.match(added.text,/Added/);
  const direct=await f.make(f.user('I need to check the empty classroom today')).localTool(
    response('manage_tasks',{action:'add',title:'Check the empty classroom',usePreviousDraft:false}));
  assert.match(direct.text,/Added/);
  assert.deepEqual(f.tasks.map(t=>t.date),['2032-05-02','2032-05-01']);
});

test('explicit unquoted task names can contain action words without masking real instructions',async()=>{
  const f=fixture();
  const run=(text,title)=>f.make(f.user(text)).localTool(response('manage_tasks',{action:'add',title}));
  assert.match((await run('Add a task called summarise my lecture notes due tomorrow at noon',
    'Summarise my lecture notes')).text,/Added/);
  assert.match((await run('Make a reminder named do not forget the music folder for tomorrow',
    'Do not forget the music folder')).text,/Added/);
  assert.equal(f.tasks[0].time,'12:00');
  assert.equal(f.tasks[1].title,'Do not forget the music folder');
  assert.match((await run('Please don’t add a task called summarise my lecture notes due tomorrow',
    'Summarise my lecture notes')).text,/No browser action ran/);
  assert.match((await run('Explain a task called summarise my lecture notes due tomorrow',
    'Summarise my lecture notes')).text,/No browser action ran/);
  assert.match((await run('Add a task called study tomorrow but never save the task',
    'study tomorrow but never save the task')).text,/No browser action ran/);
  assert.match((await run('Add a task called study; do not add the task due tomorrow',
    'study; do not add the task')).text,/No browser action ran/);
  assert.equal(f.cards.length,2);
  assert.equal(f.tasks.length,2);
});

test('the model can propose reversible Focus Timer changes without a trigger verb',async()=>{
  const f=fixture();
  f.timer.startSession('work',{workMin:20});
  const run=(text,action)=>f.make(f.user(text)).localTool(response('control_pomodoro',{action}));
  f.allow(false);
  assert.equal((await run('Freeze my focus timer while I answer the door','pause')).text,'Timer unchanged.');
  assert.equal(f.timer.state().running,true);
  assert.equal(f.cards[0].title,'Pause the Focus Timer?');
  f.allow(true);
  assert.match((await run('Freeze my focus timer while I answer the door','pause')).text,/paused/);
  assert.equal(f.timer.state().running,false);
  assert.match((await run('Pick up where I left off on my focus session','resume')).text,/running/);
  assert.equal(f.timer.state().running,true);
  assert.match((await run('Please do not freeze my focus timer','pause')).text,/No browser action ran/);
  assert.equal(f.cards.length,3);
  assert.equal(f.timer.state().running,true);
});

test('Focus Timer approval cannot act on a replaced session or changed controls',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});
  for (const [action, wording, prepare, change] of [
    ['reset','Reset my Focus Timer',()=>{},timer=>{timer.reset();timer.startSession('work',{workMin:40});}],
    ['skip','Skip this Focus Timer phase',()=>{},timer=>timer.start('break',{breakMs:540000})],
    ['pause','Pause my Focus Timer',()=>{},timer=>{timer.pause();timer.toggle();}],
    ['resume','Resume my Focus Timer',timer=>timer.pause(),timer=>{timer.toggle();timer.pause();}],
    ['reset','Reset my Focus Timer',()=>{},()=>t.mock.timers.tick(1200000)],
    ['skip','Skip this Focus Timer phase',()=>{},()=>t.mock.timers.setTime(Date.now()+1200000)],
  ]) {
    const f=fixture();
    t.after(()=>f.timer.reset());
    f.timer.startSession('work',{workMin:20});
    prepare(f.timer);
    let approve;
    const turn=f.make(f.user(wording),{confirm:()=>new Promise(resolve=>{approve=resolve;})});
    const pending=turn.localTool(response('control_pomodoro',{action}));
    assert.equal(typeof approve,'function',action);
    change(f.timer);
    const observed=f.timer.state();
    approve(true);
    assert.match((await pending).text,/timer changed before approval/i,action);
    assert.deepEqual(f.timer.state(),observed,action);
    assert.deepEqual(f.events,[],action);
    f.timer.reset();
  }
});

test('Focus Timer approval remains valid while only the countdown advances',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});
  const f=fixture();
  t.after(()=>f.timer.reset());
  f.timer.startSession('work',{workMin:20});
  f.before(()=>t.mock.timers.tick(2000));
  const reply=await f.make(f.user('Pause my Focus Timer')).localTool(response('control_pomodoro',{action:'pause'}));
  assert.match(reply.text,/paused/);
  assert.equal(f.timer.state().running,false);
  assert.equal(f.timer.state().remainMs,1198000);
});

test('model-selected Saved Sessions verifies the exact typed name rather than a request template',async()=>{
  const tool='save_workspace_session',name='Two Tabs';
  for(const [text,proposed,allow,cards,writes] of [
    ['Please save this workspace so I can return to it later, under the name Two Tabs.',name,true,1,1],
    ['Hang on to this group of tabs so I can return to it later. Name the saved session Two Tabs.',name,false,1,0],
    ['Could you keep this group for later? Call it “Two Tabs”.',name,true,1,1],
    ['Keep this group as Two Tabs for Friday.','Tabs',true,0,0],
    ['Save this group as Two Tabs.', 'two tabs',true,0,0],
    ['Save this group as Two Tabs and open History.',name,true,0,0],
    ['Please don’t save this group under the name Two Tabs.',name,true,0,0],
    ['Show me a saved session named Two Tabs.',name,true,0,0],
    ['Save all workspaces as Two Tabs.',name,true,0,0],
  ]){
    const f=fixture(),snapshot={ok:true,tabs:[{url:'https://owned-fixture.invalid/'}]};
    let captured=0,saved=0;
    const sessions={capture:()=>{captured++;return snapshot;},save:(receipt,label)=>{
      assert.equal(receipt,snapshot);assert.equal(label,name);saved++;return {ok:true};
    }};
    f.allow(allow);
    await f.make(f.user(text),{browser:{sessions}}).localTool(response(tool,{name:proposed}));
    assert.equal(f.cards.length,cards,text);
    assert.equal(captured,cards,text);
    assert.equal(saved,writes,text);
    if(cards) assert.doesNotMatch(f.cards[0].detail,/owned-fixture/);
  }
});


test('connected Focus Timer distinguishes scheduling from starting immediately', async t => {
  const selected = response('control_pomodoro', {action:'start', workMin:20});
  for (const [name,text] of [
    ['explicit date and clock','Start a 20-minute Focus Timer tomorrow at 7am.'],
    ['clock before the action','Tomorrow at 7am, start a 20-minute Focus Timer.'],
  ]) {
    await t.test(name, async child => {
      const f=fixture(), before=f.timer.state();
      child.after(()=>f.timer.reset());
      const reply=await f.make(f.user(text)).localTool(selected);
      assert.deepEqual({cards:f.cards.length, state:f.timer.state(), events:f.events},
        {cards:0, state:before, events:[]}, 'an immediate provider action does not fulfill a later start');
      assert.match(reply.text, /(?:schedul|future|later|only start|start\b.*\bnow)/i,
        'tell the person that the Focus Timer does not support their requested start schedule');
    });
  }
  for (const [name,text] of [
    ['explicit immediate start','Start a 20-minute Focus Timer now.'],
    ['tomorrow describes the purpose, not the start','For tomorrow’s rehearsal, start a 20-minute Focus Timer now.'],
  ]) {
    await t.test(name, async child => {
      const f=fixture(), before=f.timer.state();
      child.after(()=>f.timer.reset());
      f.before(()=>assert.deepEqual(f.timer.state(),before,'confirmation comes before any change'));
      const reply=await f.make(f.user(text)).localTool(selected);
      assert.equal(f.cards.length,1);
      assert.deepEqual([f.timer.state().phase,f.timer.state().running,f.timer.state().workMin],['work',true,20]);
      assert.match(reply.text,/work phase is running/);
      assert.deepEqual(f.events,[['control_pomodoro','skill-run'],['control_pomodoro','skill-result',true]]);
    });
  }
});

test('extra Task zone markers qualify the clock, not a nearby duration or ordinary prose',()=>{
  for (const tail of [' +01 minute',' +01min',' +012',' +01.5 hours',' today +01',
    ' while reviewing Toronto time charts',' local time',' (local time)'])
    assert.equal(explicitTaskZone('due at 7 pm'+tail),false,tail);
  for (const tail of ['+01',' -05',' +01.',' +01 called practice',' Toronto time',' +01:30'])
    assert.equal(explicitTaskZone('due at 7 pm'+tail),true,tail);
  assert.match(relativeDue('30 minutes before 7 pm Toronto time tomorrow',at).text,/timezone.*Nothing was added/);
});

test('connected Tasks batches do not discard time zones or guess an ambiguous hour', async t => {
  const add=(title,date,time)=>({name:'manage_tasks',input:{action:'add',title,date,time}});
  const first=add('pack reeds','2032-05-02','09:00');
  const second=add('check bus schedule','2032-05-01','12:00');
  const cityDay='2026-12-08';
  const checklist=add('Review checklist',cityDay,'19:00');
  const notebook=add('Pack notebook',cityDay,'20:00');
  const observe=async (text,calls,f,commits)=>f.make(f.user(text),{
    tasks:(action,params)=>{
      assert.equal(action,'add-many');
      commits.push(params.items);
      return params.items.map((row,i)=>({...row,id:'owned-task-'+i}));
    },
  }).localTool({toolCalls:calls,text:'Unverified provider success prose.'});
  for (const [name,text,calls,needsTimezoneNotice] of [
    ['explicit UTC in the first clause',
      'Put pack reeds on my list tomorrow at 9am UTC; also check bus schedule today at noon.',
      [second,first],true],
    ['explicit EST in the second clause',
      'Put pack reeds on my list tomorrow at 9am; also check bus schedule today at noon EST.',
      [first,second],true],
    ...[
      ['Toronto location at a wall clock','7 pm Toronto time'],
      ['Berlin with a preposition','7 pm in Berlin time'],
      ['Paris in parentheses','19:00 (Paris time)'],
      ['standalone signed hours','7 pm +01'],
      ['Toronto after unambiguous packed hours','1900 Toronto time'],
    ].map(([name,clock])=>[name,
      'Review checklist due on '+cityDay+' at '+clock+'; Pack notebook due on '+cityDay+' at 8 pm',
      [notebook,checklist],true]),
    ['no AM or PM supplied for the first clause',
      'Put pack reeds on my list tomorrow at 7; also check bus schedule today at noon.',
      [add('pack reeds','2032-05-02','19:00'),second],false],
  ]) {
    await t.test(name,async()=>{
      const f=fixture(),commits=[];
      const reply=await observe(text,calls,f,commits);
      assert.deepEqual({cards:f.cards.length, writes:commits.length, events:f.events},
        {cards:0, writes:0, events:[]},'do not offer a local batch when a deadline was not grounded');
      assert.doesNotMatch(reply.text,/Added 2 tasks|provider success/i);
      if(needsTimezoneNotice) assert.match(reply.text,/(?:time\s?zone|local time|local clock)/i,
        'explain why the typed timezone cannot be silently treated as device time');
    });
  }
  await t.test('a city-time phrase or a duration in a title does not qualify either local deadline',async()=>{
    const f=fixture(),commits=[];
    const title='Review Toronto time charts', drill='+01 minute drill';
    const reply=await observe(title+' due on '+cityDay+' at 7 pm; '+drill+' due on '+cityDay+' at 8 pm local time',
      [add(drill,cityDay,'20:00'),add(title,cityDay,'19:00')],f,commits);
    assert.equal(f.cards.length,1);
    assert.equal(commits.length,1);
    assert.deepEqual(commits[0].map(row=>[row.title,row.time]),[[title,'19:00'],[drill,'20:00']]);
    assert.match(reply.text,/Added 2 tasks to Dexerion/);
  });
  await t.test('time zone text belongs to a title and both deadlines are local',async()=>{
    const f=fixture(),commits=[];
    const title='check UTC converter';
    f.before(()=>assert.equal(commits.length,0,'confirmation comes before the batch write'));
    const reply=await observe('Put '+title+' on my list tomorrow at 9am local time; also check bus schedule today at noon.',
      [second,add(title,'2032-05-02','09:00')],f,commits);
    assert.equal(f.cards.length,1);
    assert.equal(commits.length,1);
    assert.deepEqual(commits[0].map(row=>[row.title,row.date,row.time]),
      [[title,'2032-05-02','09:00'],['check bus schedule','2032-05-01','12:00']]);
    assert.match(reply.text,/Added 2 tasks to Dexerion/);
  });
});

test('a city clock immediately after the deadline day is still explicit in normal chat', async t => {
  const date='2032-05-02';
  const add=(title,time)=>({name:'manage_tasks',input:{action:'add',title,date,time}});
  const slides=add('prepare slides','19:00'), notebook=add('pack notebook','20:00');
  const run=async (text,toolCalls)=>{
    const f=fixture(),writes=[];
    let providerCalls=0;
    const u=f.user(text), turn=f.make(u,{tasks:(action,input)=>{
      writes.push({action,input});
      if(action==='add') return {...input,id:'owned-task'};
      assert.equal(action,'add-many');
      return input.items.map((row,i)=>({...row,id:'owned-task-'+i}));
    }});
    const result=await createSkillLoop({
      turn:async()=>{providerCalls++;return {toolCalls,text:'Unverified provider prose'};},
      localTool:turn.localTool,dispatch:()=>assert.fail('private actions do not go to another dispatcher'),
    }).run([u]);
    assert.equal(providerCalls,1,'the model selects the tool in an ordinary conversation');
    return {f,writes,result};
  };
  for(const [text,calls] of [
    ['Add a task called prepare slides due 7 pm tomorrow Toronto time',[slides]],
    ['Add a task due tomorrow at 19:00 in London called prepare slides',[slides]],
    ['Add a task due tomorrow at 19:00 (in London) called prepare slides',[slides]],
    ['Prepare slides due at 19:00 tomorrow in London; pack notebook tomorrow at 8 pm',[notebook,slides]],
    ['Prepare slides due tomorrow at 7 pm; pack notebook due at 20:00 in London tomorrow',[slides,notebook]],
    ['Prepare slides due 7 pm tomorrow in Toronto time; pack notebook tomorrow at 8 pm',[notebook,slides]],
    ['Add a task called prepare slides due 7 pm, tomorrow, Berlin time.',[slides]],
    ['Add a task called prepare slides due at 1900 tomorrow Toronto time',[slides]],
    ['Add a task called prepare slides due 7 pm on 2032-05-02 Toronto time',[slides]],
    ['Add a task called prepare slides due 7 pm tomorrow Toronto Daylight Time',[slides]],
    ['Add a task called prepare slides due 7 pm Toronto Standard Time tomorrow',[slides]],
  ]) await t.test(text,async()=>{
    const {f,writes,result}=await run(text,calls);
    assert.match(result.text,/timezone.*Nothing was added/);
    assert.deepEqual([f.cards.length,writes.length,f.events.length],[0,0,0]);
  });
  for(const [text,calls] of [
    ['Add a task called prepare slides due 7 pm tomorrow local time',[slides]],
    ['Add a task due at 7 pm tomorrow called Toronto time',[add('Toronto time','19:00')]],
    ['Add a task due at 7 pm tomorrow called "Review in London"',[add('Review in London','19:00')]],
    ['Add a task called "Review in London" due at 7 pm tomorrow in my time',[add('Review in London','19:00')]],
    ['Prepare slides due 7 pm tomorrow; pack notebook tomorrow at 8 pm',[notebook,slides]],
  ]) await t.test(text,async()=>{
    const {f,writes,result}=await run(text,calls);
    assert.match(result.text,/Added /);
    assert.deepEqual([f.cards.length,writes.length],[1,1]);
  });
  assert.equal(explicitTaskZone('due 7 pm tomorrow while reviewing Toronto time charts'),false);
  assert.equal(explicitTaskZone('due 7 pm tomorrow Toronto time charts are helpful'),false);
  assert.equal(explicitTaskZone('due 7 pm tomorrow in London offices'),false);
  assert.equal(explicitTaskZone('due 7 pm in practice'),false);
  assert.equal(explicitTaskZone('due at 7 pm, in New York'),true);
  assert.match(relativeDue('30 minutes before 7 pm in London tomorrow',at).text,/timezone.*Nothing was added/);
  assert.match(relativeDue('30 minutes before 7 pm tomorrow Toronto time',at).text,/timezone.*Nothing was added/);
});


test('composed model-selected Task deadlines validate both the local label and attached place',async t=>{
  const date='2032-05-03', time='09:30';
  const add=(title,day=date,clock=time)=>({name:'manage_tasks',input:{action:'add',title,date:day,time:clock}});
  const first=add('Review handoff'),second=add('Send notes','2032-05-04','19:00');
  async function run(text,toolCalls,{draft}={}){
    const f=fixture(),writes=[];
    let providerCalls=0;
    if(draft){
      f.user(draft,{createdAt:at-5000});
      f.rows.push({role:'model',model:'fixture',text:'Two possible tasks.'});
    }
    const u=f.user(text),turn=f.make(u,{tasks:(action,input)=>{
      assert.equal(f.cards.length,1,'exactly one consent before either write');
      writes.push({action,input});
      if(action==='add') return {...input,id:'owned-task'};
      assert.equal(action,'add-many');
      return input.items.map((item,i)=>({...item,id:'owned-'+i}));
    }});
    const result=await createSkillLoop({
      turn:async()=>{providerCalls++;return {toolCalls,text:'Unverified provider prose'};},
      localTool:turn.localTool,
      dispatch:()=>assert.fail('the model proposal must stay in the selected local tool'),
    }).run(draft ? f.rows : [u]);
    assert.equal(providerCalls,1);
    return {result,f,writes};
  }
  const prefix='Add a task called Review handoff due ';
  const next='; add a task called Send notes due 2032-05-04 at 19:00';
  for(const [phrase,calls] of [
    [prefix+date+' at 09:30 local time in Seattle',[first]],
    [prefix+date+' at 09:30 (local time in Seattle)',[first]],
    [prefix+date+' at 09:30 (Seattle, WA)',[first]],
    [prefix+date+' at 09:30 (Seattle, Washington)',[first]],
    [prefix+date+' at 09:30 (Seattle, USA)',[first]],
    [prefix+date+' at 09:30 (seattle, wa)',[first]],
    [prefix+'at 09:30 on '+date+' my local time in seattle',[first]],
    [prefix+date+' at 0930 local time in San Francisco'+next,[second,first]],
    [prefix+date+' at 09:30 local time (Seattle, WA)',[first]],
    [prefix+date+' at 09:30 local time in utc',[first]],
    [prefix+date+' at 09:30 local time (uTc)',[first]],
    [prefix+date+' at 09:30 (local time in gmt)',[first]],
    [prefix+date+' at 09:30 local time(utc)',[first]],
    [prefix+date+' at 09:30 (Seattle, Washington, USA)',[first]],
    [prefix+date+' at 09:30 local time (+01:00)',[first]],
    [prefix+date+' at 09:30 in Seattle (WA)',[first]],
    [prefix+date+' at 09:30 (Seattle, U.S.)',[first]],
    [prefix+date+' at 09:30 Pacific',[first]],
    [prefix+date+' at 09:30 PT',[first]],
    [prefix+date+' at 09:30 in Seattle (Washington, U.S.)'+next,[second,first]],
    [prefix+date+' at 0930 local time (PT)'+next,[first,second]],
    [prefix+'at 09:30 on '+date+' in Pacific Daylight',[first]],
    [prefix+date+' at 09:30 P.T.'+next,[second,first]],
    [prefix+date+' at 09:30 PT (Seattle)'+next,[first,second]],
    [prefix+date+' at 09:30 Pacific (Seattle, WA)'+next,[second,first]],
    [prefix+date+' at 09:30 p.d.t. (Seattle, U.S.)',[first]],
    [prefix+date+' at 0930 local time P.T. (Seattle)',[first]],
    [prefix+'at 09:30 on '+date+' ET in Boston',[first]],
    [prefix+date+' at 09:30 PT / Seattle'+next,[second,first]],
    [prefix+date+' at 09:30 Seattle / PT'+next,[second,first]],
    [prefix+date+' at 09:30 (Seattle / P.T.)'+next,[first,second]],
    [prefix+date+' at 09:30 local time / PT'+next,[first,second]],
    [prefix+date+' at 09:30 PT / local time'+next,[second,first]],
    [prefix+date+' at 09:30 Seattle / Pacific Time'+next,[first,second]],
    [prefix+date+' at 09:30 Toronto time / ET',[first]],
    [prefix+date+' at 09:30 (device time / E.T.)',[first]],
    [prefix+date+' at 09:30 pt/seattle',[first]],
    [prefix+date+' at 09:30 P.T. / (Seattle, WA)',[first]],
    [prefix+'at 09:30 on '+date+' local time ET / Boston',[first]],
  ]) await t.test(phrase,async()=>{
    const {result,f,writes}=await run(phrase,calls);
    assert.deepEqual({cards:f.cards.length, writes:writes.length,events:f.events},{cards:0,writes:0,events:[]});
    assert.match(result.text,/timezone.*Nothing was added/);
  });
  await t.test('a provider-selected earlier draft cannot flatten PT with place metadata',async()=>{
    const draft=prefix+date+' at 09:30 PT (Seattle)'+next;
    const calls=[second,first].map(call=>({...call,input:{...call.input,usePreviousDraft:true}}));
    const {result,f,writes}=await run('Add those tasks to my list.',calls,{draft});
    assert.match(result.text,/timezone.*Nothing was added/);
    assert.deepEqual([f.cards.length,writes.length,f.events.length],[0,0,0]);
  });
  for (const suffix of [
    'local time','my time','device time','(local time)','(my local time)',
    'local time in Room 39','(local time in Lab)','local time in silence','(Room Blue, WA)',
    'local time while reviewing Seattle notes','local time in the Seattle office',
    'local time +01 minute','(Seattle, Room Blue, USA)','(Seattle, Washington, Room Blue)',
    'in Room Blue (WA)','while preparing PT exercises','while preparing P.T. exercises','for the Pacific team','(Room Blue, U.S.)',
    'while I’m in Seattle','local time (Room Blue, WA)',
  ]) await t.test(suffix,async()=>{
    const {result,f,writes}=await run(prefix+date+' at 09:30 '+suffix,[first]);
    assert.match(result.text,/Added/);
    assert.equal(f.cards.length,1);
    assert.deepEqual(writes,[{action:'add',input:{title:'Review handoff',date,time}}]);
  });
  for (const [title,text] of [
    ['Compare 12:30 (Seattle, WA)','Add a task called "Compare 12:30 (Seattle, WA)" due '+date+' at 09:30 device time'],
    ['Compare 12:30 local time in Seattle','Add a task due '+date+' at 09:30 local time called “Compare 12:30 local time in Seattle”'],
  ]) await t.test(title,async()=>{
    const {result,f,writes}=await run(text,[add(title)]);
    assert.match(result.text,/Added/);
    assert.equal(f.cards.length,1);
    assert.deepEqual(writes,[{action:'add',input:{title,date,time}}]);
  });
  assert.match(relativeDue('30 minutes before 09:30 local time in Seattle tomorrow',at).text,/timezone.*Nothing was added/);
  assert.match(relativeDue('30 minutes before 09:30 P.T. tomorrow',at).text,/timezone.*Nothing was added/);
  assert.equal(explicitTaskZone('due at 09:30 P.T. evaluation notes are helpful'),false);
  assert.equal(explicitTaskZone('called “Review at 09:30 P.T.”'),false);
  assert.equal(explicitTaskZone('due at 09:30 Pacific (room notes)'),false);
  assert.equal(explicitTaskZone('due at 09:30 (Room Blue, WA)'),false);
  assert.equal(explicitTaskZone('due at 09:30 (local time in the workshop)'),false);
});


test('model-selected Task batches ground exact quoted titles without treating them as instructions',async t=>{
  const date='2032-05-03',time='12:30',day2='2032-05-04',clock2='19:00';
  const add=(title,day=date,clock=time)=>({name:'manage_tasks',input:{action:'add',title,date:day,time:clock}});
  const local=' due '+date+' at '+time+' local time';
  const tail=' due '+day2+' at '+clock2;
  const request=(first,second)=>'Add a task called '+first+local+' and add another task called '+second+tail;
  async function run(text,calls,{allow=true,source={}}={}){
    const f=fixture(),writes=[];f.allow(allow);
    f.before(()=>assert.equal(writes.length,0));
    const u=f.user(text,source),turn=f.make(u,{tasks:(action,args)=>{
      assert.equal(action,'add-many');
      assert.equal(f.cards.length,1);
      writes.push(args.items);
      return args.items.map((item,i)=>({...item,id:'owned-'+i}));
    }});
    let provider=0;
    const result=await createSkillLoop({
      turn:async()=>{provider++;return {toolCalls:calls,text:'Synthetic proposal only'};},
      localTool:turn.localTool,dispatch:()=>assert.fail('must use the local Task skill only'),
    }).run([u]);
    assert.equal(provider,1);
    return {f,writes,result};
  }
  for(const [raw1,title1,raw2,title2] of [
    ['“Check if the pump is off”','Check if the pump is off','“Never leave the gate open”','Never leave the gate open'],
    ['“Never leave the gate open”','Never leave the gate open','"Check if the pump is off"','Check if the pump is off'],
    ['PT clinic roster','PT clinic roster','“Pacific”','Pacific'],
    ['P.T. clinic roster','P.T. clinic roster','“Pacific (Seattle, WA)”','Pacific (Seattle, WA)'],
    ['P.T. / Seattle flight notes','P.T. / Seattle flight notes','“PT / Seattle”','PT / Seattle'],
    ['Review 09:30 provided records','Review 09:30 provided records',
      '“Inspect at 09:30 provided by Mia”','Inspect at 09:30 provided by Mia'],
    ['“Inspect provided parts unless labeled damaged”','Inspect provided parts unless labeled damaged',
      '“Send only when the handoff is complete”','Send only when the handoff is complete'],
    ['Review the notes provided by Mia','Review the notes provided by Mia','PT','PT'],
    ['“Proceed after supervisor approval”','Proceed after supervisor approval',
      'Seattle / PT handout','Seattle / PT handout'],
    [`'Check if O'Reilly called'`,"Check if O'Reilly called",'PT','PT'],
  ]) await t.test(title1+' / '+title2,async()=>{
    for(const allow of [false,true]){
      // Tool order differs from typed order; both verified title spans matter.
      const {f,writes,result}=await run(request(raw1,raw2),[add(title2,day2,clock2),add(title1)],{allow});
      assert.equal(f.cards.length,1);
      assert.equal(writes.length,Number(allow));
      assert.ok(f.cards[0].detail.includes(title1+' · '+date+' at '+time));
      assert.ok(f.cards[0].detail.includes(title2+' · '+day2+' at '+clock2));
      if (allow) assert.deepEqual(writes[0].map(({title,date,time})=>[title,date,time]),[[title1,date,time],[title2,day2,clock2]]);
      assert.match(result.text,allow?/Added 2 tasks/:/No tasks were added/);
    }
  });
  await t.test('exact date-first request with both literal descriptions',async()=>{
    const exact='Add a task due 2032-05-03 at 19:00 local time called “Check if the pump is off” and add another task called “Never leave the gate open” due 2032-05-04 at 19:00';
    const {f,writes,result}=await run(exact,[add('Never leave the gate open',day2,clock2),add('Check if the pump is off',date,'19:00')]);
    assert.equal(f.cards.length,1);
    assert.deepEqual(writes[0].map(({title,date,time})=>[title,date,time]),
      [['Check if the pump is off',date,'19:00'],['Never leave the gate open',day2,'19:00']]);
    assert.match(result.text,/Added 2 tasks/);
  });
  await t.test('quoted title directly follows an explicit add-task noun',async()=>{
    const exact='Add a task “Check if the pump is off”'+local+' and add another task “Never leave the gate open”'+tail;
    const {f,writes}=await run(exact,[add('Never leave the gate open',day2,clock2),add('Check if the pump is off')]);
    assert.equal(f.cards.length,1);
    assert.deepEqual(writes[0].map(item=>item.title),['Check if the pump is off','Never leave the gate open']);
  });
  const quoted='“Check if the pump is off”', normal=request(quoted,'Send notes');
  const calls=[add('Check if the pump is off'),add('Send notes',day2,clock2)];
  for(const [label,text,proposed,source] of [
    ['genuinely negated','Do not '+normal,calls],
    ['genuinely conditional',normal+' if the gate is still open',calls],
    ...[' unless it is shut down',' only when it is shut down',' provided it is shut down',' provided that it is shut down',
      '; provided the supervisor approves',' pending supervisor approval',' after supervisor approval',
      ' subject to site clearance',' but only after the supervisor approves',' when the line is clear'].map(condition=>[
      condition,'Add a task due '+date+' at '+time+' called '+quoted+condition+' and add another task called Send notes'+tail,calls]),
    ...['',' local time',' (local time);'].map(marker=>['provided before title'+marker,
      'Add a task due '+date+' at '+time+marker+' provided the supervisor approves called '+quoted+
        ' and add another task called Send notes'+tail,calls]),
    ['dependency within an unquoted task clause',
      'Add a task called Inspect the pump pending district approval'+local+' and add another task called Send notes'+tail,
      [add('Inspect the pump pending district approval'),calls[1]]],
    ['unbound extra quotation',request('“Review”','Send notes')+' “if the pump is off”',[add('Review'),calls[1]]],
    ['unmarked residual quotation','Add a task due '+date+' at '+time+' “if the pump is off” and add another task called Send notes'+tail,
      [add('if the pump is off'),calls[1]]],
    ['invented provider title',normal,[add('Report pressure'),calls[1]]],
    ['partial quote is not a grounded title',normal,[add('if the pump is off'),calls[1]]],
    ['quoted deadline is not a missing due date','Add a task called “Check if both are due tomorrow” and add another task called Send notes'+tail,
      [add('Check if both are due tomorrow','2032-05-02'),calls[1]]],
    ['invalid date',normal.replace(date,'2032-02-31'),[add('Check if the pump is off','2032-02-31'),calls[1]]],
    ['imported same bytes',normal,calls,{context:{text:normal}}],
    ['forwarded same bytes',normal,calls,{forwardedFrom:{id:'another-conversation'}}],
    ['raw directional control',normal.replace('pump','\u202epump'),[add('Check if the \u202epump is off'),calls[1]]],
  ]) await t.test(label,async()=>{
    const {f,writes}=await run(text,proposed,{source});
    assert.deepEqual([f.cards.length,writes.length,f.events.length],[0,0,0]);
  });
  assert.match(relativeDue('30 minutes before 09:30 PT tomorrow',at).text,/timezone.*Nothing was added/);
  for (const text of ['called “Check at 09:30 PT.”','due at 09:30 in Room Blue (WA)',
    'due at 12:30 in person','due at 12:30 local time +01 minute','due at 12:30 while reviewing Pacific notes',
    'due at 12:30 PT / Room 39','due at 12:30 PT / Seattle workshop notes',
    'due at 12:30 (Room Blue / ET)','due at 12:30 called Seattle / PT',
    'called “Review at 12:30 PT / Seattle”'])
    assert.equal(explicitTaskZone(text),false,text);
});

test('a standalone proper place cannot be silently dropped from a model-selected deadline', async t => {
  const add=(title,date='2032-05-03',time='09:30')=>({name:'manage_tasks',input:{action:'add',title,date,time}});
  const handoff=add('Review handoff'), notes=add('Send notes','2032-05-04','19:00');
  const run=async(text,calls)=>{
    const f=fixture(),writes=[];
    let provider=0;
    const u=f.user(text), turn=f.make(u,{tasks:(action,input)=>{
      writes.push({action,input});
      if(action==='add') return {...input,id:'synthetic-task'};
      assert.equal(action,'add-many');
      return input.items.map((row,i)=>({...row,id:'synthetic-'+i}));
    }});
    const result=await createSkillLoop({turn:async()=>{provider++;return {toolCalls:calls,text:'Owned model text'};},
      localTool:turn.localTool,dispatch:()=>assert.fail('not an external action')}).run([u]);
    assert.equal(provider,1,'only the model chooses whether there is a Tasks action');
    return {f,writes,result};
  };
  const exact='Add a task due 2032-05-03 at 09:30 in Seattle called Review handoff and add another task called Send notes due 2032-05-04 at 19:00';
  for (const [text,calls] of [
    [exact,[handoff,notes]],
    [exact.replace('Seattle','seattle'),[handoff,notes]],
    [exact.replace('in Seattle','(Seattle)'),[handoff,notes]],
    [exact.replace('in Seattle','(seattle)'),[handoff,notes]],
    ['Add a task called Review handoff due 2032-05-03 at 09:30 in seattle',[handoff]],
    ['Add a task called Review handoff due at 09:30 on 2032-05-03 in san francisco.',[handoff]],
    ['Add a task called Review handoff due 2032-05-03 at 09:30; add a task called Send notes due 2032-05-04 at 19:00 in boston',[notes,handoff]],
    ['Add a task called Review handoff due 2032-05-03 at 9:30 am in San Francisco',[handoff]],
    ['Add a task called Review handoff due at 09:30 on 2032-05-03 (in Boston)',[handoff]],
    ['Add a task called Review handoff due at 0930 on 2032-05-03 seattle time',[handoff]],
    ['Add a task called Review handoff due 2032-05-03 at 09:30; add a task called Send notes due 2032-05-04 at 19:00 in Portland',[notes,handoff]],
    ['Add a task called Review handoff due 2032-05-03 at 09:30 in Québec',[handoff]],
  ]) await t.test(text,async()=>{
    const {f,writes,result}=await run(text,calls);
    assert.match(result.text,/timezone.*Nothing was added/);
    assert.deepEqual([f.cards.length,writes.length,f.events.length],[0,0,0]);
  });
  for (const [title,text] of [
    ...['Review handoff in Seattle','Review Seattle time charts','Review at 09:30 in Seattle'].map(title=>
      [title,'Add a task called "'+title+'" due on 2032-05-03 at 09:30 in my time']),
    ['Review tomorrow at 19:00 (Seattle)','Add a task due on 2032-05-03 at 09:30 local time called “Review tomorrow at 19:00 (Seattle)”'],
    ...['in silence','in costume','in person','in Room 39','(Room Blue)','(Lab)','(tentative)'].map(tail=>
      ['Review handoff','Add a task called Review handoff due on 2032-05-03 at 09:30 '+tail]),
  ]) await t.test(text,async()=>{
    const {f,writes,result}=await run(text,[add(title)]);
    assert.match(result.text,/Added/);
    assert.equal(f.cards.length,1);
    assert.equal(writes.length,1);
    const {title:savedTitle,date,time}=writes[0].input;
    assert.deepEqual({title:savedTitle,date,time},{title,date:'2032-05-03',time:'09:30'});
  });
  const justProse=await run(exact,[]);
  assert.deepEqual([justProse.f.cards.length,justProse.writes.length],[0,0]);
  for (const phrase of [
    'due at 09:30 in person','due at 09:30 in practice called review',
    'due at 09:30 in silence','due at 09:30 in costume called review',
    'due at 09:30 (Room Blue)','due at 09:30 (sharp)','due at 09:30 (remote)',
    'called “Review at 09:30 (Seattle).”','called "Review at 09:30 in seattle."',
    'due at 09:30 in the Workshop','due at 09:30 in Room 39',
    'due at 09:30 in May','due at 09:30 in Seattle workshops', 'due at 09:30 while in Seattle',
    'due at 09:30, seattle time charts are helpful', 'due at 09:30 this is about Seattle',
    'due at 09:30 tomorrow in Local Time',
    'called "Review at 09:30 in Seattle."','called “Review at 09:30 in Seattle.”',
    "called 'Review at 0930 in Seattle.'",'due at 29:72 in Seattle',
  ]) assert.equal(explicitTaskZone(phrase),false,phrase);
  assert.match(relativeDue('30 minutes before 9:30 am in Seattle tomorrow',at).text,/timezone.*Nothing was added/);
});


test('a model-selected single task must not absorb or drop a scheduling dependency', async () => {
  const f=fixture();
  const title='Inspect the pump', date='2032-05-03', time='09:30';
  const action=inputTitle=>response('manage_tasks',{action:'add',title:inputTitle,date,time});
  for(const proposedTitle of [title,title+' pending county clearance']){
    const u=f.user('Add a task called '+title+' pending county clearance due '+date+' at '+time);
    assert.match((await f.make(u).localTool(action(proposedTitle))).text,/Nothing was added/);
  }
  assert.deepEqual([f.cards.length,f.tasks.length,f.events.length],[0,0,0]);
  const literal='Proceed after supervisor approval';
  const u=f.user('Add a task called “'+literal+'” due '+date+' at '+time);
  assert.match((await f.make(u).localTool(action(literal))).text,/Added/);
  assert.deepEqual(f.tasks.map(t=>[t.title,t.date,t.time]),[[literal,date,time]]);
});

test('a claimed task without a verified ID does not produce a success event or success reply', async()=>{
  const f=fixture();
  const turn=f.make(f.user('Make a task called fixture due today'),{
    tasks(action){assert.equal(action,'add');return {title:'fixture'};}
  });
  const outcome=await turn.localTool(response('manage_tasks',{action:'add',title:'fixture'}));
  assert.match(outcome.text,/Could not verify/);
  assert.deepEqual(f.events,[['manage_tasks','skill-run'],['manage_tasks','skill-result',false]]);
});
