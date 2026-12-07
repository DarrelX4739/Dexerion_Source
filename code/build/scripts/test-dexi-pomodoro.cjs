'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { createPomodoro, createDexiPomodoro } = require('../../code/src/main/pomodoro');

function fixture(t) {
  let saves = 0;
  const profile = {
    data: { settings: { pomoWorkMin: 37, pomoBreakMin: 8, pomoBlocklist: ['example.test'], pomoSound: 'off' } },
    saveSoon() { saves++; },
  };
  const original = structuredClone(profile.data.settings);
  const changes = [];
  const timer = createPomodoro({ profile, onChange: (kind, state) => changes.push({ kind, state }) });
  const dexi = createDexiPomodoro(timer);
  t.after(() => { timer.reset(); assert.equal(saves, 0); assert.deepEqual(profile.data.settings, original); });
  return { dexi, timer, changes };
}

test('Dexi and the existing native timer control the same clock and native blocking', t => {
  const { dexi, timer, changes } = fixture(t);
  const meta = dexi('status');
  assert.deepEqual(Object.keys(meta.state), ['phase', 'running', 'remainMs', 'endsAt']);
  assert.equal(meta.state.phase, 'idle');
  assert.equal(changes.length, 0);
  const start = dexi('start', { minutes: 19 });
  assert.equal(start.ok, true);
  assert.equal(start.state.phase, 'work');
  assert.equal(start.state.remainMs, 19 * 60000);
  assert.equal(timer.state().endsAt, start.state.endsAt);
  assert.equal(timer.blocks('https://example.test'), true);
  assert.equal(changes.at(-1).state.running, true);
  // Pause via the native control; see it from Dexi.
  timer.pause();
  const paused = dexi('status');
  assert.equal(paused.state.running, false);
  assert.equal(paused.state.endsAt, 0);
  assert.equal(dexi('resume').ok, true);
  assert.equal(timer.state().running, true);
  assert.equal(dexi('skip').state.phase, 'break');
  assert.equal(timer.state().remainMs, 8 * 60000);
  assert.equal(timer.blocks('https://example.test'), false);
  assert.equal(dexi('resume').state.running, true);
  assert.equal(dexi('reset').state.phase, 'idle');
  assert.equal(timer.state().remainMs, 37 * 60000);
});

test('defaults use current native preferences; a one-off duration does not persist', t => {
  const { dexi, timer } = fixture(t);
  assert.equal(dexi('start').state.remainMs, 37 * 60000);
  dexi('reset');
  const startBreak = dexi('start', { phase: 'break', minutes: 16 });
  assert.equal(startBreak.state.phase, 'break');
  assert.equal(startBreak.state.remainMs, 16 * 60000);
  assert.equal(timer.state().breakMin, 8);
});

test('start never replaces a running or paused phase; repeated commands cannot toggle a phase inadvertently', t => {
  const { timer, dexi, changes } = fixture(t);
  assert.equal(dexi('resume').ok, false, 'must not start an idle session');
  assert.equal(dexi('pause').state.phase, 'idle');
  assert.equal(dexi('skip').state.phase, 'idle');
  assert.equal(changes.length, 0, 'idle no-ops should not broadcast transitions');
  const first = dexi('start', { phase: 'work', minutes: 14 }).state;
  assert.equal(dexi('start', { phase: 'break' }).ok, false);
  assert.deepEqual(dexi('resume').state, first, 'resume must not pause a running phase');
  dexi('pause');
  assert.equal(dexi('start').ok, false);
  assert.equal(timer.state().phase, 'work');
  assert.equal(timer.state().running, false);
  assert.equal(changes.length, 2, 'only the successful start and pause caused transitions');
});

test('rejects invalid duration and unsupported commands/settings, without mutating native state', t => {
  const { timer, dexi, changes } = fixture(t);
  for (const options of [null, [], '1', { phase:'lunch' }, { minutes:0 }, { minutes:-1 },
    { minutes:1.1 }, { minutes:Infinity }, { minutes:NaN }, { minutes:'5' }, { minutes:181 },
    { phase:'break', minutes:61 }, { workMs:1000 }, { blocklist:[] }, { workMin:50 }]) {
    assert.equal(dexi('start', options).ok, false);
  }
  assert.equal(dexi('configure', {}).ok, false);
  assert.equal(dexi('reset', { blocklist: [] }).ok, false);
  assert.equal(timer.state().phase, 'idle');
  assert.equal(changes.length, 0);
});

test('AI session settings affect the existing timer and blocklist without writing defaults', t=>{
  const {timer,dexi}=fixture(t);
  const {validatePomodoroSkill:validate,executePomodoroSkill:run}=require('../../code/src/main/dexi-pomodoro-skill');
  const start=validate({action:'start',workMin:40,breakMin:10,sound:'cuphaze',volume:25,sites:'youtube.com, facebook.com'});
  assert.equal(run(start,timer,dexi).ok,true);
  assert.equal(timer.state().remainMs,2400000);
  assert.equal(timer.state().sound,'cuphaze');
  assert.equal(timer.state().volume,25);
  assert.equal(timer.blocks('https://m.facebook.com/'),true);
  assert.equal(timer.blocks('https://youtube.com/'),true);
  assert.equal(timer.blocks('https://notyoutube.com/'),false);
  assert.equal(timer.blocks('https://example.test/'),true);
  assert.equal(run(start,timer,dexi).ok,false);
  assert.equal(run(validate({action:'pause'}),timer,dexi).ok,true);
  assert.equal(timer.state().running,false);
  assert.equal(timer.blocks('https://youtube.com/'),true);
  assert.equal(run(validate({action:'resume'}),timer,dexi).ok,true);
  assert.equal(timer.state().running,true);
  run(validate({action:'skip'}),timer,dexi);
  assert.equal(timer.state().remainMs,600000);
  assert.equal(timer.blocks('https://youtube.com/'),false);
  run(validate({action:'skip'}),timer,dexi);
  assert.equal(timer.state().remainMs,37*60000);
  assert.deepEqual(timer.state().blocklist,['example.test']);
  assert.equal(timer.state().sound,'off');
});
test('Pomodoro skill refuses malformed controls before showing approval or starting a timer',()=>{
  const {validatePomodoroSkill:validate}=require('../../code/src/main/dexi-pomodoro-skill');
  for(const bad of [
    {action:'start',workMin:181},{action:'start',workMin:0},{action:'start',breakMin:61},
    {action:'start',volume:101},{action:'pause',workMin:40},{action:'configure',phase:'break'},
    {action:'configure'},{action:'configure',sound:'arbitrary url'},
    {action:'block',sites:'youtube.com, invalid'},{action:'block',sites:'*.test.com'},
    {action:'block',sites:'good.com@bad.com'},{action:'unblock',sites:''},{action:'start',extra:true}
  ]) assert.equal(validate(bad),null,JSON.stringify(bad));
});
test('saved timer edits do not copy temporary settings into defaults',t=>{
  let saves=0;
  const profile={data:{settings:{pomoBlocklist:['example.test']}},saveSoon(){saves++;}};
  const timer=createPomodoro({profile}), basic=createDexiPomodoro(timer);
  const {validatePomodoroSkill:validate,executePomodoroSkill:run}=require('../../code/src/main/dexi-pomodoro-skill');
  t.after(()=>timer.reset());
  run(validate({action:'start',workMin:40,breakMin:10,sound:'rain',sites:'youtube.com'}),timer,basic);
  assert.equal(saves,0);
  run(validate({action:'configure',workMin:45,volume:35}),timer,basic);
  run(validate({action:'block',sites:'facebook.com'}),timer,basic);
  assert.deepEqual(timer.state().blocklist,['example.test','youtube.com','facebook.com']);
  assert.deepEqual(profile.data.settings.pomoBlocklist,['example.test','facebook.com']);
  run(validate({action:'unblock',sites:'facebook.com,youtube.com'}),timer,basic);
  assert.deepEqual(timer.state().blocklist,['example.test']);
  assert.equal(timer.state().remainMs,2400000);
  assert.equal(timer.state().breakMin,10);
  timer.reset();
  assert.deepEqual(timer.savedConfig(),{workMin:45,breakMin:5,sound:'white',volume:35,blocklist:['example.test']});
});

test('a clearly spelled numeric focus duration cannot silently drift or disappear in the AI proposal',()=>{
  const {decision}=require('../../code/src/main/dexi-natural-request');
  const respond=input=>({toolCalls:[{name:'control_pomodoro',input:{action:'start',...input}}]});
  const text='Give me 12 minutes to focus';
  assert.match(decision(text,respond({workMin:12})).detail,/12 min work/);
  for(const input of [{workMin:120},{},{phase:'break',breakMin:12}]){
    const p=decision(text,respond(input));
    assert.equal(p.command,undefined); assert.match(p.text,/couldn’t match/);
  }
  assert.match(decision('Start a timer; rest for 12 minutes',respond({phase:'break',breakMin:12})).detail,/12 min break/);
  assert.equal(decision('Start a timer; rest for 12 minutes',respond({workMin:12})).command,undefined);
  assert.match(decision('Focus for 40 minutes then take a 10-minute break',respond({workMin:40,breakMin:10})).detail,/40 min work, 10 min break/);
  assert.match(decision('Give me twelve minutes to focus',respond({workMin:12})).detail,/12 min work/);
  assert.match(decision('Give me around 12 minutes to focus',respond({workMin:12})).detail,/12 min work/);
});

const focus = require('../../code/src/main/dexi-focus-session');
const reported = 'can you start my timer for 40 min work 10 min break block facebook isntagram and youtube play drizzlo or gidelo';

test('reported session configures the native clock, work-only blocklist and built-in sound without touching defaults', t => {
  const {timer,dexi,changes}=fixture(t);
  assert.deepEqual(focus.parse(reported), {workMin:40,breakMin:10,blocklist:['facebook.com','instagram.com','youtube.com'],sound:'drizzlo'});
  const reply = focus.execute(focus.parse(reported),timer);
  assert.match(reply,/40-minute work timer with a 10-minute break/);
  assert.match(reply,/Sound: Drizzlo/);
  assert.equal(changes.length,1);
  const start = timer.state();
  assert.equal(start.phase,'work');
  assert.equal(start.remainMs,40*60000);
  assert.equal(start.sound,'drizzlo');
  for(const site of ['m.facebook.com','www.instagram.com','youtube.com','example.test']) assert.equal(timer.blocks('https://'+site),true);
  assert.equal(timer.blocks('https://notyoutube.com'),false);
  assert.equal(timer.blocks('https://youtube.com.unrelated.test'),false);
  assert.match(focus.execute(focus.parse(reported),timer),/already active/);
  dexi('pause');
  assert.match(focus.execute(focus.parse(reported),timer),/already active/);
  assert.equal(timer.skip().remainMs,10*60000);
  assert.equal(timer.blocks('https://m.facebook.com'),false);
  assert.equal(timer.toggle().phase,'break');
  const next=timer.skip();
  assert.deepEqual([next.workMin,next.breakMin,next.sound,next.remainMs,next.blocklist],[37,8,'off',37*60000,['example.test']]);
});

test('one-off sound and site options are closed, atomic, and never execute quoted or negative instructions',t=>{
  const {timer,changes}=fixture(t);
  for (const invalid of [
    'say '+reported, "don't "+reported, 'if i say '+reported, '“'+reported+'”', 'dont start a 40-minute work / 10-minute break timer',
    'start a 40-minute work / 10-minute break timer\nplay drizzlo',
  ]) assert.equal(focus.parse(invalid),null);
  for(const [work,brk,options] of [
    [181,10,''],[0,10,''],[40,61,''],[40,0,''],[40,10,'block youtube and unknown'],[40,10,'block and youtube and not instagram'],
    [40,10,'play drizzlo and clear history'],[40,10,'play drizzlo or unlisted'],[40,10,'block *.com'],
    [40,10,'play drizzlo play white'],[40,10,'play drizzlo, and'],[40,10,'block youtube login@example.org'],
  ]){
    const intent=focus.parse('start my timer for '+work+' min work '+brk+' min break '+options);
    assert.equal(typeof intent.error,'string',options);
    assert.match(focus.execute(intent,timer),/No timer was started/);
  }
  assert.equal(changes.length,0);
  assert.deepEqual(focus.parse('Start a Pomodoro for 40 minutes of work, followed by a 10-minute break, blocking youtube and playing Drizzlo'),{workMin:40,breakMin:10,sound:'drizzlo',blocklist:['youtube.com']});
  assert.deepEqual(focus.parse('Please start a 40-minute work / 10-minute break focus timer play gidelo then block youtube.com, Instagram and facebook'),{workMin:40,breakMin:10,sound:'glidelo',blocklist:['youtube.com','instagram.com','facebook.com']});
});

test('explicit rail edits are honoured without writing other transient values into settings', t=>{
  const profile = {data:{settings:{pomoBreakMin:7,pomoBlocklist:['baseline.test']}}};
  const timer = createPomodoro({profile});
  t.after(()=>timer.reset());
  focus.execute(focus.parse(reported),timer);
  timer.configure({workMin:45});
  assert.equal(profile.data.settings.pomoWorkMin,45);
  assert.equal(profile.data.settings.pomoBreakMin,7);
  assert.deepEqual((timer.addBlock('new.test'),timer.state().blocklist).sort(),['baseline.test','facebook.com','instagram.com','new.test','youtube.com']);
  assert.deepEqual((timer.removeBlock('facebook.com'),timer.state().blocklist).sort(),['baseline.test','instagram.com','new.test','youtube.com']);
  timer.configure({sound:'rain'});
  const settings=timer.reset();
  assert.deepEqual([settings.workMin,settings.breakMin,settings.sound,settings.blocklist],[45,7,'rain',['baseline.test','new.test']]);
});

test('Focus sends one update per visible second and transitions at the deadline', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 50_000 });
  const notices = [];
  const updates = [];
  const timer = createPomodoro({
    profile: { data: { settings: { pomoBreakMin: 7, pomoBlocklist: ['example.test'] } } },
    notify: (title) => notices.push(title),
    onChange: (kind, state) => updates.push([kind, state.remainMs]),
  });

  timer.start('work', { workMs: 2500 });
  assert.deepEqual(updates, [['event', 3000]]);
  t.mock.timers.tick(499);
  assert.deepEqual(updates, [['event', 3000]]);
  t.mock.timers.tick(1);
  t.mock.timers.tick(999);
  assert.deepEqual(updates, [['event', 3000], ['tick', 2000]]);
  t.mock.timers.tick(1);
  assert.deepEqual(updates, [['event', 3000], ['tick', 2000], ['tick', 1000]]);
  assert.equal(timer.blocks('https://example.test/'), true);
  t.mock.timers.tick(1000);
  assert.equal(timer.state().phase, 'break');
  assert.equal(timer.state().remainMs, 7 * 60_000);
  assert.equal(timer.blocks('https://example.test/'), false);
  t.mock.timers.tick(60_000);
  assert.deepEqual(notices, ['Work done']);
  assert.deepEqual(updates.at(-1), ['event', 7 * 60_000]);
});

test('Focus cancels old ticks on pause and skips missed ticks after a late wake', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 500 });
  const notices = [];
  const updates = [];
  const timer = createPomodoro({
    profile: { data: { settings: {} } },
    notify: (title) => notices.push(title),
    onChange: (kind, state) => updates.push([kind, state.remainMs]),
  });
  timer.start('work', { workMs: 4500 });
  t.mock.timers.tick(150);
  timer.pause();
  t.mock.timers.tick(30_000);
  assert.deepEqual(updates, [['event', 5000], ['event', 5000]]);
  assert.deepEqual(notices, []);
  timer.toggle();
  t.mock.timers.setTime(Date.now() + 90_000);
  t.mock.timers.tick(1);
  assert.deepEqual(notices, ['Work done']);
  assert.equal(updates.some(([kind]) => kind === 'tick'), false);
  assert.equal(timer.state().running, false);
});

test('a brand-new idle Focus Timer and Dexi status reflect the same clamped saved work duration without writing', () => {
  for (const [saved,expected] of [[42,42],['75.9',75],[1000,180],[0,1],['not a duration',25],[undefined,25]]) {
    const settings={pomoWorkMin:saved,pomoBreakMin:9,pomoSound:'rain',pomoVolume:33,pomoBlocklist:['fixture.test']};
    const before=structuredClone(settings);
    let saves=0,changes=0;
    const timer=createPomodoro({profile:{data:{settings},saveSoon(){saves++;}},onChange(){changes++;}});
    const ready=timer.state(), fromDexi=createDexiPomodoro(timer)('status').state;
    assert.deepEqual([ready.phase,ready.remainMs,ready.workMin,ready.breakMin,ready.running,ready.endsAt],
      ['idle',expected*60000,expected,9,false,0]);
    assert.deepEqual(fromDexi,{phase:'idle',running:false,remainMs:expected*60000,endsAt:0});
    assert.equal(timer.blocks('https://fixture.test/'),false);
    assert.deepEqual(settings,before);
    assert.deepEqual([saves,changes],[0,0],'reading cold state never starts a timer, notifies or persists');
    assert.equal(timer.toggle().remainMs,ready.remainMs,'the first Start uses the duration Ready displayed');
    assert.equal(timer.reset().remainMs,ready.remainMs);
    assert.deepEqual(settings,before);
    assert.equal(saves,0);
  }
});
