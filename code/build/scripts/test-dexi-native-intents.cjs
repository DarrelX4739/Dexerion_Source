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
  assert.match(prompt,/call manage_tasks in this turn/);
  assert.match(prompt,/Wait for the actual tool result/);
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
