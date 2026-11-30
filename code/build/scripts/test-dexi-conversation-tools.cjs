'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {prepare,relativeDue,runTimer,ids}=require('../../code/src/main/dexi-conversation-tools');
const {createSkillLoop}=require('../../code/src/main/ai-skill-loop');
const skills=require('../../code/src/main/ai-skills');
const exact='create  a new task scheduled 30 minute before 630 called get ready to go high priority';
const now=new Date(2026,10,30,12).getTime();
const proposal = overrides => ({name:'manage_tasks',input:{action:'add',title:'get ready to go',priority:'high',
  date:'2026-11-30', time:'18:00', ...overrides}});

test('the regular tool accepts natural phrasing, but requests the clock period and date before writing',()=>{
  const ambiguous=prepare(proposal(),exact,null,now);
  assert.equal(ambiguous.clarification,true);
  assert.match(ambiguous.text,/Which day.*AM or PM/);
  const approved=prepare(proposal(),'Today, PM.',exact,now);
  assert.deepEqual(approved.cmd.input,{title:'get ready to go',date:'2026-11-30',time:'18:00',priority:'high'});
  assert.match(approved.detail,/18:00, high priority/);
  assert.match(prepare(proposal({time:'06:00'}),'Today, PM.',exact,now).text,/Nothing has been added/);
  assert.equal(prepare(proposal({title:'get ready'}),'Today, PM.',exact,now).cmd,undefined);
  assert.equal(prepare(proposal({title:'not in the request'}),'Today, PM.',exact,now).cmd,undefined);
  assert.equal(prepare(proposal(), 'Don’t add this task', exact, now).cmd,undefined);
  assert.equal(prepare(proposal(),'PM.',null,now).cmd,undefined);
  assert.equal(prepare(proposal(),'Today, PM.',exact+' do not add this',now).cmd,undefined);
});
test('relative due calculation crosses midnight and rejects ambiguous or invalid clocks',()=>{
  assert.deepEqual(relativeDue('30 minutes before 12:15 am tomorrow',now),{date:'2026-11-30',time:'23:45'});
  assert.deepEqual(relativeDue('2 hours after 23:00 today',now),{date:'2026-12-01',time:'01:00'});
  assert.equal(relativeDue('30 minutes after 06:30 tomorrow',now).time,'07:00');
  assert.equal(relativeDue('0 minutes after 0630 tomorrow',now).date,undefined);
  assert.equal(relativeDue('25 minutes after 17:70 tomorrow',now).date,undefined);
});
test('local tool calls are terminal and no result returns to the provider',async()=>{
  let calls=0, invoked=0;
  const loop=createSkillLoop({turn:async()=>{calls++;return {toolCalls:[proposal()]};},
    localTool:async reply=>{invoked++;assert.equal(reply.toolCalls[0].name,'manage_tasks');return {text:'Sensitive local fixture'};},
    ask:()=>assert.fail('generic approval must not handle local result'),
    dispatch:()=>assert.fail('generic dispatch must not handle local result')});
  const out=await loop.run([{role:'user',text:exact}]);
  assert.equal(calls,1);assert.equal(invoked,1);assert.equal(out.localOnly,true);
  assert.equal(out.last.model,'dexi-local');
  assert.equal(out.text,'Sensitive local fixture');
});
test('actual schemas coexist with reports and sites; reject unsafe and unsupported inputs',()=>{
  const schema=skills.toolDefinitions().map(x=>x.function.name);
  for(const name of [...ids,'make_report','make_site','search_web','read_tabs']) assert.ok(schema.includes(name),name);
  const no=(name,input,text)=>assert.equal(prepare({name,input},text,null,now).cmd,undefined);
  no('clear_browser_history',{},'Clear my browsing history from today');
  no('clear_browser_history',{},'Clear cookies and history');
  no('set_browser_theme',{theme:'dark',other:true},'Switch the browser to dark mode');
  no('manage_browser_bookmarks',{action:'unstar',title:'Drive'},'Could you remove the Google Doc star?');
  no('manage_browser_tabs',{action:'duplicate_current',url:'https://example.com'},'Duplicate this browser tab');
  no('open_browser_library',{page:'javascript:alert(1)'},'Open the browser settings');
  no('list_browser_extensions',{},'Disable all my extensions');
  assert.equal(prepare({name:'list_browser_extensions',input:{}},'What extensions are installed?',null,now).name,'list_browser_extensions');
  assert.equal(prepare({name:'open_browser_library',input:{page:'downloads'}},'Can you pull up my downloads?',null,now).name,'open_browser_library');
});
test('focus start uses the native temporary session and preserves unspecified defaults',()=>{
  const input={action:'start',workMin:40,breakMin:10,sound:'drizzlo',sites:'facebook.com,youtube.com'};
  const p=prepare({name:'control_pomodoro',input},'Can I get a 40 minute focus session with a 10 minute break and Drizzlo, and keep Facebook and YouTube away?',null,now);
  assert.match(p.detail,/40 min work, 10 min break, Drizzlo/);
  const state={phase:'idle',workMin:25,breakMin:5,blocklist:['example.com']};
  const timer={state:()=>state,startSession:plan=>{assert.deepEqual(plan,{workMin:40,breakMin:10,sound:'drizzlo',blocklist:['facebook.com','youtube.com']});return state;}};
  assert.match(runTimer(p.cmd,timer,()=>assert.fail(),require('../../code/src/main/dexi-focus-session')).text,/Started a 40-minute work timer/);
  assert.deepEqual(state,{phase:'idle',workMin:25,breakMin:5,blocklist:['example.com']});
});

test('actual main-only chat tool handler binds clarification, approval and writes to the active stored request',async()=>{
  const vm=require('node:vm'),fs=require('node:fs'),file=require.resolve('../../code/src/main/browser');
  const source=fs.readFileSync(file,'utf8');
  const from=source.indexOf('    const nativeAccount = st.accountId;');
  const to=source.indexOf('    // Read-only comparison',from);
  assert.ok(from>0 && to>from);
  const makeScope=vm.runInNewContext('opts=>{const {st,e,sender,lastUser,messageId,allowNative,pageContext,chatId,id,tabReadLive,isTabReadShell,getAccountMeta,chatStore,accData,conversationTools,taskClarifications,attemptedConversationTools,localStarTarget,skills,safeMessages,nativeTaskBatch,siteIntent,reportIntent,askSkill,dexiTasks,require,Date}=opts;'+
    source.slice(from,to)+';return {localTool,consentFromUser};}');
  const effects=[], convo=[], tabRead={live:true};
  const frame={}, st={accountId:'default'}, sender={mainFrame:frame,send:()=>{}};
  const common={st,e:{senderFrame:frame},sender,allowNative:true,chatId:'chat',id:'send',
    tabReadLive:()=>tabRead.live,isTabReadShell:()=>true,getAccountMeta:()=>true,
    chatStore:()=>({find:()=>({messages:convo})}),accData:()=>({}),conversationTools:require('../../code/src/main/dexi-conversation-tools'),
    taskClarifications:new WeakMap(),attemptedConversationTools:new WeakMap(),localStarTarget:()=>null,skills,safeMessages:[],
    nativeTaskBatch:require('../../code/src/main/dexi-task-batch'),siteIntent:{detectSiteIntent:()=>null},reportIntent:{detectReportIntent:()=>null},
    askSkill:async()=>({allow:true}),dexiTasks:(account,action,args)=>{effects.push({account,action,args});return {title:args.title};},
    require:require('node:module').createRequire(file),Date:class extends Date {static now(){return now;}}
  };
  function reflect(text,id,override={}) {
    const entry={role:'user',id,text,createdAt:now};
    convo.push(entry);
    return makeScope({...common,lastUser:entry,messageId:id,...override});
  }
  const first=reflect(exact,'initial');
  assert.equal(first.consentFromUser,true);
  const question=await first.localTool({toolCalls:[proposal()]});
  assert.match(question.text,/AM or PM/);
  assert.deepEqual(effects,[]);
  convo.push({role:'model',model:'dexi-local',text:question.text});
  const after=reflect('Today, PM.','reply');
  assert.equal(after.consentFromUser,true);
  assert.match((await after.localTool({toolCalls:[proposal()]})).text,/18:00/);
  assert.equal(effects.length,1);
  assert.deepEqual(effects[0],{account:'default',action:'add',args:
    {title:'get ready to go',date:'2026-11-30',time:'18:00',priority:'high'}});
  const blocked=reflect(exact,'replay',{allowNative:false});
  assert.equal(blocked.consentFromUser,false);
  assert.match((await blocked.localTool({toolCalls:[proposal()]})).text,/No browser action ran/);
  assert.equal(effects.length,1);
  const stopped=reflect(exact.replace('before 630','before 6:30 pm today'),'stop',{
    askSkill:async()=>{tabRead.live=false;return {allow:true};},
  });
  assert.equal((await stopped.localTool({toolCalls:[proposal()]})).cancelled,true);
  assert.equal(effects.length,1);
});
