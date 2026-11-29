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
