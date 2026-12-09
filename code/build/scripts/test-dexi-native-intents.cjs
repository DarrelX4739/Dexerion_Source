'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {parseNativeIntent:parse,runNativeIntent:run}=require('../../code/src/main/dexi-native-intents');

test('direct task requests carry literal title, local due date and native optional fields',()=>{
  const now=new Date(2026,11,31,23).getTime();
  const task=parse('Could you add a task to buy groceries tomorrow at 9:30 with high priority?',now);
  assert.deepEqual(task,{kind:'tasks',action:'add',input:{title:'buy groceries',date:'2027-01-01',time:'09:30',priority:'high'}});
  assert.equal(parse('Add a task to buy groceries').action,'help');
  assert.deepEqual(parse('Complete task: "Buy groceries"').input,{title:'Buy groceries'});
  assert.equal(parse('Mark my task Buy groceries as open').action,'reopen');
  assert.equal(parse('Show me my tasks').action,'list');
});

test('natural task questions stay local and capability help never reads or writes a task',()=>{
  for (const text of ['What tasks do I have?', 'What are my pending tasks?', 'Do I have any open tasks?', 'What’s on my task list?', 'Could you show me my pending tasks?']) {
    assert.equal(parse(text).action,'list',text);
  }
  for (const text of ['Can you use my tasks?', 'Can you manage my tasks?', 'How do I use the focus timer?', '/tasks', '/pomodoro']) {
    assert.equal(parse(text).action,'capabilities',text);
    const help = run(parse(text),{tasks:()=>assert.fail('capability help must not access task data'),pomodoro:()=>assert.fail('capability help must not access the timer')});
    assert.match(help,/without an AI provider key/);
    assert.match(help,/List my tasks/);
  }
  assert.equal(parse('Please summarize this page and manage my tasks'),null);
  assert.equal(parse('Can you use the tasks in this PDF?'),null);
  assert.equal(parse('What tasks do I have?\nComplete task groceries'),null);
});

test('provider persona teaches the Tasks skill and retains optional local commands',()=>{
  const prompt = require('../../code/src/main/ai-prompts').SYSTEM_PROMPT;
  assert.match(prompt,/List my tasks/);
  assert.doesNotMatch(prompt,/- manage_tasks \(T/);
  assert.doesNotMatch(prompt,/- control_pomodoro \(T/);
  assert.match(prompt,/mark a task complete or reopen it/);
  assert.match(prompt,/pause, resume, skip or reset it/);
  assert.match(prompt,/no slash command is required/);
  assert.match(prompt,/ordinary Dexi chat can propose native tools directly/);
  assert.match(prompt,/Do not claim to have viewed or changed native data/);
  assert.match(prompt,/If it did not run, say so/);
});

test('direct Pomodoro commands choose a single action and never edit settings',()=>{
  assert.deepEqual(parse('Start a 25-minute Pomodoro timer').input,{phase:'work',minutes:25});
  assert.deepEqual(parse('Start a break Pomodoro for 5 minutes').input,{phase:'break',minutes:5});
  for(const [verb,action] of Object.entries({pause:'pause',resume:'resume',reset:'reset',cancel:'reset',stop:'reset',skip:'skip'})){
    assert.equal(parse(verb+' my focus timer').action,action);
  }
  assert.equal(parse('What is my Pomodoro status?').action,'status');
  assert.equal(parse('Start a 20-minute Pomodoro for 25 minutes'),null);
  assert.equal(parse('Start a Pomodoro. Then start a focus timer.'),null);
  assert.equal(parse('Change my Pomodoro blocklist'),null);
});

test('questions, instructions embedded in other text, quoted and negated commands do not mutate',()=>{
  for(const s of ['How do I start a Pomodoro?', 'Summarize: start a Pomodoro', 'Do not start a Pomodoro', 'Create a task manager due tomorrow',
    '"Start a Pomodoro"', 'Start a Pomodoro\nStop a Pomodoro', 'Delete all tasks', 'Forwarded: Add a task: note due today',
    ['Start a Pomodoro'], {text:'Start a Pomodoro'}]){
    assert.equal(parse(s),null);
  }
});
test('task matching is exact and ambiguous titles cannot be changed',()=>{
  const entries=[{id:'x',title:'Book tickets',done:false},{id:'y',title:'Book tickets',done:false}];
  let calls=0;const tasks=(action,input)=>{if(action==='list')return entries;calls++;return {...entries.find(x=>x.id===input.id),done:true};};
  assert.match(run(parse('Complete task Book tickets'),{tasks}),/More than one/);
  assert.match(run(parse('Complete task Book'),{tasks}),/couldn’t find/);
  assert.equal(calls,0);
  entries.pop();
  assert.match(run(parse('Complete task BOOK TICKETS'),{tasks}),/^Completed/);
  assert.equal(calls,1);
});

test('Tasks skill validates action-specific details and does not permit bulk actions',()=>{
  const {validateTaskSkill}=require('../../code/src/main/dexi-native-intents');
  assert.deepEqual(validateTaskSkill({action:'add',title:'test',date:'2032-02-29',priority:'high'}),
    {kind:'tasks',action:'add',input:{title:'test',date:'2032-02-29',priority:'high'}});
  assert.deepEqual(validateTaskSkill({action:'list'}),{kind:'tasks',action:'list',input:{}});
  assert.deepEqual(validateTaskSkill({action:'complete',title:'test'}),{kind:'tasks',action:'complete',input:{title:'test'}});
  for(const args of [{action:'delete',title:'test'},{action:'list',title:'test'},
    {action:'complete',title:'test',date:'2032-02-29'},{action:'add',title:'test',date:'2031-02-29'},
    {action:'add',title:'test',date:'tomorrow'},{action:'add',title:'test',date:'2032-02-29',time:'25:00'}]) {
    assert.equal(validateTaskSkill(args),null,JSON.stringify(args));
  }
});

const natural = require('../../code/src/main/dexi-natural-request');
const skills = require('../../code/src/main/ai-skills');
const {createPomodoro,createDexiPomodoro}=require('../../code/src/main/pomodoro');
const one = (name,input) => ({toolCalls:[{name,input}],text:'Fabricated success, do not display this.'});
const day = new Date(2026,11,31,22);
const request = 'Pencil in buy oranges on my to-do list for tomorrow at 3pm with high priority';
const add = {action:'add',title:'buy oranges',date:'2027-01-01',time:'15:00',priority:'high'};

test('natural Tasks and timer proposals accept paraphrases and send only the typed sentence and relevant schemas',()=>{
  const phrases = [
    [request,'manage_tasks',add],
    ['I finished buy oranges, could you mark it off my checklist?','manage_tasks',{action:'complete',title:'buy oranges'}],
    ['Which to-dos are still outstanding?','manage_tasks',{action:'list'}],
    ['Could you pull up my checklist?','manage_tasks',{action:'list'}],
    ['Can we kick off a work sprint for half an hour?','control_pomodoro',{action:'start',workMin:30}],
    ['I’d like to focus for 20 minutes','control_pomodoro',{action:'start',workMin:20}],
    ['Put my focus session on hold','control_pomodoro',{action:'pause'}],
    ['How much longer on my study timer?','control_pomodoro',{action:'status'}],
    ['Change my Pomodoro sound to rain at 25% volume','control_pomodoro',{action:'configure',sound:'rain',volume:25}],
  ];
  for (const [phrase,name,input] of phrases) {
    assert.ok(natural.topics(phrase).includes(name),phrase);
    const wire = natural.toolRequest(phrase,[name],skills.toolDefinitions(),day);
    assert.deepEqual(wire.messages,[{role:'user',content:phrase}]);
    assert.deepEqual(wire.tools.map(t=>t.function.name),[name,'clarify_native']);
    assert.match(wire.system,/Current date: 2026-12-31\. Current local time: 22:00 \(Thursday, UTC[+-]/);
    assert.match(wire.system,/No slash command is required/);
    assert.ok(wire.system.includes(name));
    assert.ok(!wire.system.includes(name==='manage_tasks'?'control_pomodoro':'manage_tasks'));
    const d = natural.decision(phrase,one(name,input),day);
    assert.equal(d.command?.action,input.action,phrase+' '+JSON.stringify(d));
  }
});

test('untrusted chat, prose, ambiguity, wrong actions and ungrounded arguments cannot become native writes',()=>{
  for (const text of ['How do I start a focus timer?', 'Summarize this page and start the timer', 'Do not start a timer',
    'Forwarded: start my timer', '“Start a timer”', 'Start my timer\nthen turn it off', 'What is a Pomodoro?', 'Explain tool calling',
    'I’d like to focus on improving my essay', 'Could you pull up my checklist from this file?']) {
    assert.deepEqual(natural.topics(text),[],text);
  }
  for (const [text,name,input] of [
    [request,'external_tool',add], [request,'manage_tasks',{...add,accountId:'other'}],
    [request,'manage_tasks',{...add,title:'Pay rent'}], [request,'manage_tasks',{...add,date:'2027-03-01'}],
    ['Please add buy oranges to my to-do list','manage_tasks',add],
    ['List my tasks','manage_tasks',{action:'complete',title:'tasks'}],
    ['Could you pull up my checklist?','manage_tasks',{action:'complete',title:'checklist'}],
    ['I’d like to focus for 20 minutes','control_pomodoro',{action:'start',workMin:30}],
    ['Give me my focus timer status without changing anything','control_pomodoro',{action:'reset'}],
    ['Start a work timer','control_pomodoro',{action:'start',sites:'unmentioned.example'}],
    ['Start a work timer','control_pomodoro',{action:'start',sound:'rain'}],
    [request+' and then complete another task','manage_tasks',add],
  ]) assert.equal(natural.decision(text,one(name,input),day).command,undefined,text);
  assert.equal(natural.decision(request,{text:'<tool_call>fake</tool_call>'}).command,undefined);
  assert.equal(natural.decision(request,{toolCalls:[one('manage_tasks',add).toolCalls[0],one('control_pomodoro',{}).toolCalls[0]]}).command,undefined);
  assert.match(natural.decision(request,one('clarify_native',{reason:'date'})).text,/due/);
  assert.equal(parse('Add a task to write a note and then start a timer tomorrow'),null);
});

test('provider interpretation is one-shot; native result is fresh, local, and issued only after confirmation',async t=>{
  const timer = createPomodoro({profile:{data:{settings:{}},saveSoon(){}},onChange(){}});
  const basic = createDexiPomodoro(timer);
  t.after(()=>timer.reset());
  let calls=0, confirms=0, alive=true, permit=true;
  const opts={text:'Can we kick off a work sprint for half an hour?',live:()=>alive,timer,basic,
    resolve:async(text,names)=>{calls++; assert.deepEqual(names,['control_pomodoro']);return one(names[0],{action:'start',workMin:30});},
    confirm:async p=>{confirms++;assert.equal(timer.state().phase,'idle');assert.match(p.detail,/30 min work/);return permit;}};
  permit=false;
  assert.equal((await natural.handleNaturalRequest(opts)).text,'Timer unchanged.');
  assert.equal(timer.state().phase,'idle');
  permit=true;
  const reply=await natural.handleNaturalRequest(opts);
  assert.match(reply.text,/work phase is running/);
  assert.doesNotMatch(reply.text,/Fabricated/);
  assert.equal(timer.state().workMin,30);
  assert.equal(calls,2);assert.equal(confirms,2);
  const racing=await natural.handleNaturalRequest({...opts,confirm:async()=>{alive=false;return true;}});
  assert.equal(racing.cancelled,true);
});

test('the natural Tasks route reports a verified outcome, not a tick for a missing or failed task',async()=>{
  const events=[];
  const common={live:()=>true,confirm:async()=>true,onBrowserTool:(...row)=>events.push(row)};
  const result=await natural.handleNaturalRequest({...common,
    text:'Please complete task pack socks',
    resolve:async()=>one('manage_tasks',{action:'complete',title:'pack socks'}),
    tasks:action=>{assert.equal(action,'list');return [];},
  });
  assert.match(result.text,/couldn’t find a task/);
  assert.deepEqual(events,[['manage_tasks','run'],['manage_tasks','result',false]]);
  events.length=0;
  await assert.rejects(natural.handleNaturalRequest({...common,
    text:'Put pack socks on my to-do list for 2031-01-01',
    resolve:async()=>one('manage_tasks',{action:'add',title:'pack socks',date:'2031-01-01'}),
    tasks:()=>{throw Error('fixture storage rejected the write');},
  }),/storage rejected/);
  assert.deepEqual(events,[['manage_tasks','run'],['manage_tasks','result',false]]);
});

test('the alternate Focus proposal route also rejects a stale approval',async t=>{
  const timer=createPomodoro({profile:{data:{settings:{}},saveSoon(){}}});
  t.after(()=>timer.reset());
  timer.startSession('work',{workMin:20});
  const result=await natural.handleNaturalRequest({
    text:'Please reset the Focus Timer',live:()=>true,timer,basic:createDexiPomodoro(timer),
    resolve:async()=>one('control_pomodoro',{action:'reset'}),
    confirm:async()=>{
      timer.reset();
      timer.startSession('work',{workMin:40});
      return true;
    },
  });
  assert.match(result.text,/timer changed before approval/i);
  assert.equal(timer.state().running,true);
  assert.equal(timer.state().workMin,40);
});

// Exercise the shipped IPC wiring, rather than a second hand-written mock
// handler. Only the process boundaries (window, storage, provider, consent)
// are replaced; proposal parsing and dispatch are the actual implementation.
function ipcFixture() {
  const {readFileSync}=require('node:fs'), vm=require('node:vm');
  const filename=require.resolve('../../code/src/main/browser');
  const source=readFileSync(filename,'utf8');
  const lo=source.indexOf('  const naturalNative ='), hi=source.indexOf('  // Streams the reply',lo);
  assert.ok(lo>0 && hi>lo);
  const events=[];
  const frame={url:'file:///shell.html'}, sender={mainFrame:frame,isDestroyed:()=>false,
    send:(channel,body)=>events.push([channel,body.type,body.skill,body.ok])}, e={sender,senderFrame:frame};
  const st={accountId:'darrel',id:1,win:{webContents:sender}}, chat={messages:[]}, writes=[],requests=[],cards=[];
  const controls={allow:true,beforeConsent(){}};
  const historyClears=[];
  let focusStarts=[];
  const timer={savedConfig:()=>({blocklist:['example.test']}),startSession:(phase,plan)=>(focusStarts.push({phase,plan}),{})};
  const text='Put pack socks on my to-do list for 2031-01-01';
  let handler;
  vm.runInNewContext(source.slice(lo,hi),{
    ipcMain:{handle:(name,fn)=>{assert.equal(name,'dex:ai-native-action');handler=fn;}},
    needChrome:()=>({st,shell:true}),isTabReadShell:event=>event.senderFrame===frame,
    nativeShellUrl:frame.url,crypto:require('node:crypto'),AbortController,
    require:require('node:module').createRequire(filename),skills,accData:()=>({}),chatStore:()=>({find:id=>id==='chat'?chat:null}),
    dexiTasks:(who,action,input)=>{writes.push({who,action,input});return {title:input.title,id:'local-task'};},
    pomodoro:timer,dexiPomodoro(){},clearSkillAsks(){},
    getAccountMeta: id => id==='darrel' ? {} : null, windows:new Map(),
    profile:{clearAccountHistory:id=>(historyClears.push(id),{ok:true})},
    ai:{status:()=>({hasKey:true}),cancel(){},proposeNative:async wire=>{requests.push(wire);
      return one('manage_tasks',{action:'add',title:'pack socks',date:'2031-01-01'});}},
    askSkill:async(state,entry,card)=>{cards.push({entry,card});controls.beforeConsent();return {allow:controls.allow};},
  });
  const prep=async (extra={},typed=text,hasTicket=true)=>{
    const p=await handler(e,{text:typed,preview:true});
    if (hasTicket) assert.ok(p.ticket); else assert.equal(p.ticket,undefined);
    chat.messages.push({id:'u',role:'user',model:'dexi-local',text:typed,createdAt:Date.now(),...extra});
    return {...p,text:typed,chatId:'chat',messageId:'u',reqId:'sidebar-r',preview:false};
  };
  return {e,st,chat,writes,requests,cards,controls,prep,historyClears,focusStarts,events,send:params=>handler(e,params)};
}

test('main IPC: fresh bound confirmation performs exactly one account-scoped write and no provider sees native results',async()=>{
  const f=ipcFixture(), params=await f.prep();
  const reply=await f.send(params);
  assert.match(reply.text,/Added \*\*pack socks\*\*/);
  assert.equal(f.requests.length,1);assert.equal(f.requests[0].messages.length,1);
  assert.equal(f.cards.length,1);assert.equal(f.cards[0].card.once,true);
  assert.equal(f.writes.length,1);assert.equal(f.writes[0].who,'darrel');
  assert.deepEqual(f.events,[['dex:ai-skill','skill-run','manage_tasks',undefined],
    ['dex:ai-skill','skill-result','manage_tasks',true]]);
  assert.equal((await f.send(params)).ok,false);
  assert.equal(f.writes.length,1);
});

test('main IPC: no storage access/confirmation on attachments, forwarded messages, stale messages and substituted requests',async()=>{
  for (const extra of [{context:{text:'start timer'}},{images:[{}]},{replyTo:'other'},{forwardedFrom:'other'},
    {createdAt:Date.now()-120001},{createdAt:Date.now()+100000},{model:'provider'},{artifact:{}},{search:{}},
    {text:'A different user request'}]) {
    const f=ipcFixture(),p=await f.prep(extra);
    assert.equal((await f.send(p)).ok,false);
    assert.equal(f.requests.length+f.cards.length+f.writes.length,0);
  }
  const f=ipcFixture(),p=await f.prep();
  assert.equal((await f.send({...p,ticket:'forged'})).ok,false);
  await assert.rejects((async()=>{f.e.senderFrame={url:'https://example.test'};return f.send(p);})(),/denied/);
  assert.equal(f.writes.length+f.requests.length,0);
});

test('main IPC: decline, Stop, last-message change and account switch during confirmation cannot change native state',async()=>{
  for (const race of ['decline','stop','new turn','new account']) {
    const f=ipcFixture(),p=await f.prep();
    f.controls.beforeConsent=()=>{
      if(race==='decline') f.controls.allow=false;
      if(race==='stop') f.st.nativeAbort.abort();
      if(race==='new turn') f.chat.messages.push({text:'follow up',role:'user'});
      if(race==='new account') f.st.accountId='other';
    };
    const result=await f.send(p);
    if(race==='decline') assert.match(result.text,/No task was changed/);else assert.equal(result.cancelled,true);
    assert.equal(f.writes.length,0);
    assert.deepEqual(f.events,[]);
  }
});

test('isolated proposal round-trips the actual NIM/OpenAI and Gemini wire adapters using an in-memory fixture',async()=>{
  const providers=require('../../code/src/main/ai-providers');
  const typed='Can we kick off a work sprint for half an hour?';
  const opts=natural.toolRequest(typed,['control_pomodoro'],skills.toolDefinitions(),day);
  const input={action:'start',workMin:30};
  for(const provider of ['nim','openai','gemini']) {
    let networkCalls=0;
    const output=await providers.chat(provider,{...opts,stream:false,apiKey:'fixture-only',model:'fixture-model',
      maxTokens:400,temperature:0,fetch:async(_url,init)=>{
        networkCalls++;
        const body=JSON.parse(init.body);
        if(provider==='gemini') {
          assert.deepEqual(body.contents,[{role:'user',parts:[{text:typed}]}]);
          assert.deepEqual(body.tools[0].functionDeclarations.map(f=>f.name),['control_pomodoro','clarify_native']);
        } else {
          assert.deepEqual(body.messages,[{role:'system',content:opts.system},{role:'user',content:typed}]);
          assert.deepEqual(body.tools.map(t=>t.function.name),['control_pomodoro','clarify_native']);
        }
        const result = provider==='gemini' ? {candidates:[{content:{parts:[{functionCall:{name:'control_pomodoro',args:input}}]}}]} :
          {choices:[{message:{role:'assistant',tool_calls:[{type:'function',function:{name:'control_pomodoro',arguments:JSON.stringify(input)}}]}}]};
        return new Response(JSON.stringify(result),{status:200,headers:{'content-type':'application/json'}});
      }});
    assert.equal(networkCalls,1);
    assert.deepEqual(natural.decision(typed,output,day).command.patch,{workMin:30});
  }
});

test('main IPC: explicit history requires a live one-time confirmation and keeps history out of the model',async()=>{
  const text='ok can you go into my history and clear everything?';
  for(const change of ['decline','old-account','new-message','private','approve']) {
    const f=ipcFixture(),params=await f.prep({},text,false);
    f.st.private=change==='private';
    f.controls.allow=change!=='decline';
    if(change==='old-account') f.controls.beforeConsent=()=>{f.st.accountId='changed';};
    if(change==='new-message') f.controls.beforeConsent=()=>{f.chat.messages.push({text:'changed'});};
    await f.send(params);
    await f.send(params);
    assert.deepEqual(f.historyClears,change==='approve'?['darrel']:[],change);
    assert.equal(f.requests.length,0,change);
    assert.equal(f.cards.length,change==='private'?0:1,change);
    if(f.cards.length) assert.equal(f.cards[0].card.once,true);
  }
});

test('main IPC: compound Focus stays keyless and separate from the natural proposal path',async()=>{
  const text='can you start my timer for 40 min work 10 min break block facebook isntagram and youtube play drizzlo or gidelo';
  const f=ipcFixture(), params=await f.prep({},text,false);
  const result=await f.send(params);
  assert.match(result.text,/40-minute work timer with a 10-minute break/);
  assert.equal(f.requests.length+f.cards.length,0);
  assert.equal((await f.send(params)).ok,false);
  assert.equal(f.focusStarts.length,1);
  assert.equal(f.focusStarts[0].phase,'work');
  assert.deepEqual([...f.focusStarts[0].plan.blocklist],['example.test','facebook.com','instagram.com','youtube.com']);
  const invalid=ipcFixture(),p=await invalid.prep({context:{text}},text,false);
  assert.equal((await invalid.send(p)).ok,false);
  assert.equal(invalid.focusStarts.length+invalid.requests.length,0);
});
