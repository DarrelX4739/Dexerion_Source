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
  const profile={data:{settings:{pomoBlocklist:['example.test']}},
    saveSoon(){assert.fail('use the acknowledged Settings write for saved Dexi edits');},
    saveSettingsPatch(patch,options){
      assert.deepEqual(options,{requireFlush:true});
      Object.assign(this.data.settings,patch);saves++;return true;
    },
  };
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
  assert.equal(saves,3); // Multi-site removal commits once, along with one configure and one block.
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
  profile.saveSettingsPatch = (patch, options) => {
    if (!options.requireFlush) return false;
    Object.assign(profile.data.settings, patch);
    return true;
  };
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

function delayedFocus(t) {
  let now = 500;
  const pending = new Set();
  t.mock.method(Date, 'now', () => now);
  t.mock.method(global, 'setTimeout', callback => {
    const handle = { fire() { pending.delete(handle); callback(); } };
    pending.add(handle);
    return handle;
  });
  t.mock.method(global, 'clearTimeout', handle => pending.delete(handle));
  const log = [];
  const settings = { pomoBlocklist: ['example.test'] };
  const profile = { data: { settings }, saveSoon: () => log.push('save'), saveSettingsPatch: () => log.push('patch') };
  const timer = createPomodoro({
    profile,
    notify: title => log.push(title),
    onChange: (kind, state) => log.push([kind, state]),
  });
  t.after(() => assert.deepEqual(settings, { pomoBlocklist: ['example.test'] }));
  return { timer, log, pending, advance(ms) { now += ms; } };
}

for (const phase of ['work', 'break']) {
  for (const action of ['pause', 'toggle']) {
    for (const delta of [-1, 0, 1]) {
      test(`Focus ${action} at ${phase} deadline ${delta}ms with callback still queued`, t => {
        const { timer, log, pending, advance } = delayedFocus(t);
        const start = timer.start(phase, { workMs: 60000, breakMs: 60000 });
        const approved = timer.captureControlApproval();
        const [old] = pending;
        advance(60000 + delta);
        const result = timer[action]();
        const work = phase === 'work';
        const early = delta < 0;
        const expected = {
          ...start, running: false, endsAt: 0,
          phase: early ? phase : work ? 'break' : 'work',
          remainMs: early ? 1000 : work ? 300000 : 1500000,
          blocking: early ? work : !work,
        };
        assert.deepEqual(result, expected);
        assert.equal(timer.blocks('https://example.test/'), expected.blocking);
        assert.equal(approved(), false);
        assert.equal(pending.size, 0);
        timer.pause();
        old.fire();
        const notices = early ? [] : [work ? 'Work done' : 'Break over'];
        assert.deepEqual(log, [['event', start], ...notices, ['event', expected]]);
      });
    }
  }
}

test('Focus ignores buffered callbacks across same-deadline restart, pause/resume and completion', t => {
  const { timer, log, pending, advance } = delayedFocus(t);
  const dexi = createDexiPomodoro(timer);
  const first = timer.start('work', { workMs: 60000 });
  const [original] = pending;
  timer.reset();
  assert.equal(timer.startSession('work', { workMin: 1, breakMin: 7 }).endsAt, first.endsAt);
  const [paused] = pending;
  advance(1234);
  assert.equal(timer.pause().remainMs, 59000);
  assert.equal(timer.toggle().endsAt, first.endsAt);
  const [active] = pending;
  advance(58766);
  original.fire();
  paused.fire();
  assert.deepEqual([...pending], [active]);
  assert.equal(log.length, 5);
  assert.equal(dexi('pause').state.remainMs, 420000);
  assert.equal(timer.state().running, false);
  timer.toggle();
  const [rest] = pending;
  active.fire();
  assert.deepEqual([...pending], [rest]);
  advance(420000);
  rest.fire();
  assert.equal(timer.state().workMin, 25);
  assert.equal(timer.state().remainMs, 1500000);
  timer.toggle();
  const [next] = pending;
  rest.fire();
  assert.deepEqual([...pending], [next]);
  assert.deepEqual(log.map(item => typeof item === 'string' ? item : item[0]), [
    'event', 'event', 'event', 'event', 'event', 'Work done', 'event', 'event', 'Break over', 'event', 'event',
  ]);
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

test('a connected Focus Timer proposal never starts immediately for a deferred start', async t=>{
  const {createTurn}=require('../../code/src/main/dexi-conversation-turn');
  const {decision}=require('../../code/src/main/dexi-natural-request');
  const {toolDefinitions}=require('../../code/src/main/ai-skills');
  const schema=toolDefinitions().find(tool=>tool.function.name==='control_pomodoro').function;
  assert.deepEqual(schema.parameters.properties.startTiming.enum,['now','scheduled','unclear']);
  assert.equal(schema.parameters.required.includes('startTiming'),false,'older providers still work with typed grounding');
  assert.match(schema.description,/does not schedule the timer|cannot schedule a start/i);
  const {validatePomodoroSkill:validate,executePomodoroSkill:execute}=require('../../code/src/main/dexi-pomodoro-skill');
  const request=(input)=>({toolCalls:[{name:'control_pomodoro',input}],text:'Unverified model claim: countdown started.'});
  const at=new Date(2032,4,1,20).getTime();
  let changes=0,saves=0;
  const timer=createPomodoro({profile:{data:{settings:{}},saveSoon(){saves++;}},onChange(){changes++;}});
  const basic=createDexiPomodoro(timer);
  t.after(()=>timer.reset());
  const start=(config={})=>({action:'start',workMin:20,...config});
  const prompts=[
    'Start a 20-minute Focus Timer tomorrow at 7am.',
    'Start a 20-minute Focus Timer whenever I get home.',
    'Could you start the 20-minute timer at 7 a.m. tomorrow?',
    'Tomorrow at seven, please start my 20-minute timer.',
    'Tomorrow at seven please start my 20-minute timer.',
    'In two hours I want a 20-minute study session.',
    'At 7pm I’d like 20 minutes of focus.',
    'Start a 20-minute focus timer at the end of lunch.',
    'Start a 20-minute Focus Timer, but not until tomorrow.',
    'Not until tomorrow, please start a 20-minute Focus Timer.',
    'At the end of lunch, could I get a 20-minute work session?',
    'On 8 December at midday, start a 20-minute Focus Timer.',
    'Start a 20-minute Focus Timer on Friday.',
    'Start a 20-minute Focus Timer on 2032-05-02.',
    'Start a 20-minute Focus Timer in half an hour.',
    'After rehearsal, start my timer for 20 minutes.',
    'Start a 20-minute Focus Timer during tomorrow’s rehearsal.',
    'At our next rehearsal, start a 20-minute Focus Timer.',
    'Start a 20-minute Focus Timer in 2 hours.',
    'Start a 20-minute Focus Timer in a few minutes.',
    'Start a 20-minute Focus Timer this evening.',
    'Start a 20-minute Focus Timer tonight, maybe.',
    'Could I get a 20-minute focus session when I get home?',
    'Start a 20-minute Focus Timer later please.',
    'Start the Focus Timer for 20 minutes at 19:30.',
    'Start a 20-minute Focus Timer now, tomorrow at 7am.',
  ];
  for (const [text, input, isUnclear] of [
    ...prompts.flatMap(text=>[undefined,'now','scheduled'].map(timing=>[
      text,start(timing===undefined?{}:{startTiming:timing}),false])),
    ['I’ll need to focus for 20 minutes around the next rehearsal',start({startTiming:'scheduled'}),false],
    ['I’m not sure when I need the 20-minute session',start({startTiming:'unclear'}),true],
    // Explicit compound grounding may correct durations and domains, but not
    // silently discard a scheduled/unclear marker from the selected tool.
    ['Start a 40-minute Focus Timer with a 10-minute break',start({startTiming:'scheduled'}),false],
    ['Start a 40-minute Focus Timer with a 10-minute break',start({startTiming:'unclear'}),true],
    ['Start a 40-minute Focus Timer with a 10-minute break, but not until tomorrow.',
      start({workMin:40,breakMin:10,startTiming:'now'}),false],
  ]) {
    const message={id:'owned',role:'user',text,createdAt:at};
    let cards=0,events=0;
    const turn=createTurn({
      owner:{},account:'fixture',chat:'scope',messageId:message.id,allowed:true,live:()=>true,
      now:()=>at,turns:()=>[message],timer,basic,browser:{},confirm:async()=>{cards++;return true;},
      tasks:()=>assert.fail('a timer rejection is not permission to add a task or reminder'),
      emit:()=>{events++;},
    });
    const r=await turn.localTool(request(input));
    assert.match(r.text,isUnclear ? /Should I start.*now\?.*No timer was started/i : /can’t schedule.*No timer was started/i,text);
    assert.deepEqual([cards,events,changes,saves],[0,0,0,0],text);
    assert.deepEqual([timer.state().phase,timer.state().running,timer.state().endsAt],['idle',false,0],text);
  }
  const conservative=decision(prompts[0],request(start()),new Date(at));
  assert.equal(conservative.command,undefined);
  assert.match(conservative.text,/can’t schedule/);
  for(const startTiming of ['scheduled','unclear']) assert.equal(execute(validate(start({startTiming})),timer,basic).ok,false);
  for(const startTiming of ['',null,{},20,'in the morning']) assert.equal(validate(start({startTiming})),null);
  assert.equal(validate({action:'pause',startTiming:'now'}),null);
  assert.deepEqual([changes,saves],[0,0]);
});

test('an immediate connected Focus Timer keeps its settings, purpose and explicit approval',async t=>{
  const {createTurn}=require('../../code/src/main/dexi-conversation-turn');
  const at=new Date(2032,4,1,20).getTime();
  const options=[
    ['I have twenty minutes to concentrate',{workMin:20},20,5],
    ['Start a 20-minute Focus Timer now.',{workMin:20,startTiming:'now'},20,5],
    ['For tomorrow’s rehearsal, start now.',{startTiming:'now'},25,5],
    ['Start my twenty-minute Focus Timer now for tomorrow’s rehearsal at 7am.',{workMin:20},20,5],
    ['Start my 20-minute Focus Timer now. At 7am my rehearsal begins.',{workMin:20,startTiming:'now'},20,5],
    ['I have a rehearsal at 7am tomorrow. Could I get a 20-minute focus session now?',{workMin:20},20,5],
    ['Start a 20-minute Focus Timer now so I can prepare tomorrow.',{workMin:20},20,5],
    ['Start a 20-minute Focus Timer now so I can relax whenever I get home.',{workMin:20},20,5],
    ['At 7pm I’d like to plan rehearsals for our focus session. Start the 20-minute Focus Timer now.',{workMin:20},20,5],
    ['At 7pm I’d like to pack. Start the 20-minute Focus Timer now.',{workMin:20},20,5],
    ['Start the 20-minute Focus Timer. Block tomorrow.test during work.',{workMin:20,sites:'tomorrow.test'},20,5],
    ['Start a 20-minute Focus Timer while I read about our next rehearsal at noon.',{workMin:20},20,5],
    ['Start the 20-minute Focus Timer and play Drizzlo at 25% volume.',{workMin:20,sound:'drizzlo',volume:25},20,5],
    ['Start a 20-minute Focus Timer now to work until my rehearsal at 7pm.',{workMin:20,startTiming:'now'},20,5],
    ['can you start my timer for 40 min work 10 min break block facebook isntagram and youtube play drizzlo or gidelo',
      {workMin:40,breakMin:10,sound:'drizzlo',sites:'facebook.com,instagram.com,youtube.com',startTiming:'now'},40,10],
  ];
  for (const [text,input,work,rest] of options) {
    for (const approved of [true,false]) {
      let saves=0,changed=0;
      const timer=createPomodoro({profile:{data:{settings:{}},saveSoon(){saves++;}},
        onChange(kind){if (kind==='event') changed++;}});
      t.after(()=>timer.reset());
      const cards=[],events=[], msg={id:'owned',role:'user',text,createdAt:at};
      const turn=createTurn({owner:{},account:'fixture',chat:'scope',messageId:msg.id,allowed:true,
        live:()=>true,now:()=>at,turns:()=>[msg],timer,basic:createDexiPomodoro(timer),browser:{},
        confirm:async(name,proposal)=>{
          assert.equal(timer.state().phase,'idle','confirmation precedes start');
          assert.equal(changed,0);
          cards.push([name,proposal.title,proposal.detail]);return approved;
        },
        emit:(...e)=>events.push(e),
        tasks:()=>assert.fail('unrelated task action'),
      });
      const reply=await turn.localTool({toolCalls:[{name:'control_pomodoro',input:{action:'start',...input}}]});
      assert.equal(saves,0);
      assert.equal(cards.length,1,text);
      assert.deepEqual(cards[0].slice(0,2),['control_pomodoro','Start the Focus Timer?']);
      assert.match(cards[0][2],/starts now when you approve, not on a schedule/i);
      const state=timer.state();
      if (!approved) {
        assert.equal(reply.text,'Timer unchanged.');
        assert.deepEqual([changed,events.length,state.phase,state.running],[0,0,'idle',false]);
      } else {
        assert.match(reply.text,/work phase is running/);
        assert.deepEqual([changed,events.length,state.phase,state.running,state.workMin,state.breakMin],[1,2,'work',true,work,rest]);
        if(input.sound) assert.equal(state.sound,input.sound);
        if(input.volume) assert.equal(state.volume,input.volume);
        if(input.sites) assert.deepEqual(state.blocklist,input.sites.split(','));
      }
    }
  }
});

test('Dexi saved Focus preferences acknowledge a real settings commit before publishing changes',t=>{
  const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
  const {createRequire}=require('node:module');
  const source=path.resolve(__dirname,'../../code/src/main/profile.js');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'dex-focus-explicit-settings-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const disk=path.join(dir,'settings.json');
  const original={pomoWorkMin:25,pomoBlocklist:['existing.test'],showBookmarksBar:true};
  fs.writeFileSync(disk,JSON.stringify(original));
  let fails=true, confirms=0, changes=0;
  const realRequire=createRequire(source), module={exports:{}};
  const injected={...fs,fsyncSync(fd){
    if(fails) throw Error('Owned fixture refused settings flush');
    return fs.fsyncSync(fd);
  }};
  Function('require','module','__dirname',fs.readFileSync(source,'utf8'))(name=>{
    if(name==='fs' || name==='node:fs') return injected;
    if(name==='electron') return {app:{getPath:()=>dir}};
    return realRequire(name);
  },module,path.dirname(source));
  const profile=new module.exports.ProfileStore();
  profile.dir=dir;
  Object.assign(profile.data.settings,original);
  const commit=profile.saveSettingsPatch.bind(profile);
  profile.saveSettingsPatch=(patch,options)=>{confirms++;return commit(patch,options);};
  profile.saveSoon=()=>assert.fail('saved Dexi changes should not use the deferred profile flush');
  const timer=createPomodoro({profile,onChange:()=>changes++}),basic=createDexiPomodoro(timer);
  const {validatePomodoroSkill:validate,executePomodoroSkill:run}=require('../../code/src/main/dexi-pomodoro-skill');
  const apply=input=>run(validate(input),timer,basic);
  t.after(()=>timer.reset());
  assert.equal(apply({action:'start',workMin:40,breakMin:10,sound:'rain',sites:'temporary.test'}).ok,true);
  assert.equal(confirms,0);
  const before=timer.state(), beforeChanges=changes;
  for(const proposal of [
    {action:'configure',workMin:35,volume:15},
    {action:'block',sites:'target.test,second.test'},
    {action:'unblock',sites:'existing.test,temporary.test'},
  ]) {
    const result=apply(proposal);
    assert.equal(result.ok,false,JSON.stringify(proposal));
    assert.match(result.error,/couldn’t save.*Nothing changed/);
    assert.deepEqual(timer.state(),before);
    assert.equal(changes,beforeChanges);
    assert.deepEqual(JSON.parse(fs.readFileSync(disk,'utf8')),original);
    assert.deepEqual(fs.readdirSync(dir),['settings.json'],'failed owned temporary settings write is cleaned up');
  }
  assert.equal(confirms,3);
  fails=false;
  const blocking=apply({action:'block',sites:'target.test,second.test'});
  assert.equal(blocking.ok,true);
  assert.equal(confirms,4,'multi-site command writes once');
  assert.deepEqual(JSON.parse(fs.readFileSync(disk,'utf8')),
    {...original,pomoBlocklist:['existing.test','target.test','second.test']});
  assert.deepEqual(timer.state().blocklist,['existing.test','temporary.test','target.test','second.test']);
  assert.equal(timer.state().endsAt,before.endsAt);
  assert.equal(timer.state().sound,'rain');
});
