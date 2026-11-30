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
