'use strict';
const assert = require('node:assert/strict');
const {test}=require('node:test');
const {execFileSync}=require('node:child_process');
const clock=require.resolve('../../code/src/main/local-clock');
test('device calendar and clock use the local day, offset and half-hour zones',()=>{
  const instant='2026-11-30T13:30:00Z';
  for (const [zone,date,time,weekday,offset] of [
    ['Australia/Sydney','2026-12-01','00:30','Tuesday','UTC+11:00'],
    ['America/Los_Angeles','2026-11-30','05:30','Monday','UTC-08:00'],
    ['Asia/Kolkata','2026-11-30','19:00','Monday','UTC+05:30'],
  ]) {
    const got=JSON.parse(execFileSync(process.execPath,['-p',`JSON.stringify(require(${JSON.stringify(clock)}).localClock(new Date(${JSON.stringify(instant)})))`],
      {env:{...process.env,TZ:zone},encoding:'utf8'}));
    assert.deepEqual(got,{date,time,weekday,offset},zone);
  }
});
test('the ordinary chat receives device clock instructions separate from external fact lookup',()=>{
  const prompt=require('../../code/src/main/ai-prompts').currentDateLine(new Date(2026,10,30,23,50));
  assert.match(prompt,/Current date: 2026-11-30\. Current local time: 23:50 \(Monday, UTC[+-]/);
  assert.match(prompt,/“today”, “tomorrow” and times in this local calendar/);
  assert.match(prompt,/Do not look up the device’s local date or time/);
});

test('two-task approvals describe repeated local times and do not silently move an approved deadline',()=>{
  const executor=require.resolve('../../code/src/main/dexi-task-batch');
  const engine=require.resolve('../../code/src/main/tasks');
  const child=`
    const assert=require('node:assert/strict');
    const { executeBatch }=require(${JSON.stringify(executor)});
    const { makeTask }=require(${JSON.stringify(engine)});
    const cases=[
      ['Australia/Sydney','Australia/Sydney','02:30',true,true,1,'2027-04-03T15:30:00.000Z'],
      ['Australia/Lord_Howe','Australia/Lord_Howe','01:45',true,true,1,'2027-04-03T14:45:00.000Z'],
      ['Australia/Sydney','Australia/Melbourne','02:30',true,true,1,'2027-04-03T15:30:00.000Z'],
      ['Australia/Sydney','America/Los_Angeles','02:30',true,true,0],
      ['America/Los_Angeles','Australia/Sydney','02:30',false,true,0],
      ['Australia/Sydney','America/Los_Angeles','03:30',false,true,0],
      ['Australia/Sydney','Australia/Sydney','02:30',true,false,0],
      ['Australia/Sydney','Australia/Sydney','03:30',false,true,1,'2027-04-03T17:30:00.000Z'],
    ];
    (async()=>{
      for(const [from,to,clock,fold,accept,writes,utc] of cases){
        process.env.TZ=from;
        const items=[{title:'Pack reeds',date:'2027-04-04',time:clock},{title:'Check bus',date:'2027-04-04'}];
        let calls=0,card,rows;
        const result=await executeBatch({batch:{items},live:()=>true,
          confirm(_title,detail){card=detail;process.env.TZ=to;return accept;},
          tasks(action,input){++calls;assert.equal(action,'add-many');return rows=input.items.map(item=>makeTask(item));}});
        assert.equal(/first occurrence \\(UTC\\+11:00\\)/.test(card),fold,from+' '+clock);
        assert.equal(calls,writes,from+' to '+to+' '+clock);
        if(utc) {
          assert.equal(new Date(rows[0].dueMs).toISOString(),utc);
          assert.equal(/first occurrence \\(UTC\\+11:00\\)/.test(result.text),fold);
        } else {
          assert.doesNotMatch(result.text,/^Added /);
          if(accept) assert.match(result.text,/time zone changed.*Nothing/);
        }
      }
    })().catch(err=>{console.error(err);process.exitCode=1;});
  `;
  assert.doesNotThrow(()=>execFileSync(process.execPath,['-e',child],{timeout:15000,encoding:'utf8',env:{...process.env,TZ:'Australia/Sydney'}}));
});
