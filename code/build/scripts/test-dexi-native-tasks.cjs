'use strict';
// Use the real main-process Tasks closure and the real disk writer. Only
// Electron window delivery, account timers, and Electron's profile path are
// replaced; no production renderer IPC endpoint exposes the Dexi adapter.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const main = path.resolve(__dirname, '../../code/src/main');
const tasks = require(path.join(main, 'tasks.js'));
const browser = fs.readFileSync(path.join(main, 'browser.js'), 'utf8');
const taskSource = browser.slice(browser.indexOf('  // ---------- Tasks (per account, persisted)'),
  browser.indexOf('  // Reminder flags mean that the OS accepted a notice'));
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dexi-task-fixture-'));
  t.after(() => fs.rmSync(dir, { recursive:true, force:true }));
  const file = path.join(main, 'profile.js');
  const load = vm.compileFunction(fs.readFileSync(file, 'utf8'), ['require', 'module'], { filename:file });
  const mod = { exports:{} };
  load(name => name === 'electron' ? { app:{ getPath:() => dir } } : createRequire(file)(name), mod);
  const profile = new mod.exports.ProfileStore();
  const acc = new Map(['personal','work'].map(id => [id, profile.blankAccountData()]));
  const calls = [], ipc = new Map();
  const windows = new Map(['personal','work'].map(accountId => [accountId, {
    accountId, tabs:new Map(), win:{ isDestroyed:() => false,
      webContents:{ send:(channel, list) => calls.push({accountId, channel, list}) } },
  }]));
  const scope = vm.compileFunction(taskSource + '\nreturn dexiTasks;', [
    'tasks','profile','getAccountMeta','accData','windows','ipcMain','needChrome','Aof','saveAcc','armTaskHeartbeat','nativeTaskBatch',
  ]);
  const needChrome = e => { if (!e.trusted) throw Error('denied'); return {st:windows.get(e.accountId)}; };
  const dexiTasks = scope(tasks, profile, id => acc.has(id), id => acc.get(id), windows,
    {handle:(channel, handler) => ipc.set(channel, handler)}, needChrome,
    e => ({...needChrome(e), A:acc.get(e.accountId)}),
    id => calls.push({accountId:id, channel:'schedule-save'}),
    () => calls.push({channel:'arm-heartbeat'}), require(path.join(main,'dexi-task-batch.js')));
  return {profile, calls, ipc, dexiTasks,
    taskFile:id => path.join(profile.accountDir(id), 'tasks.json')};
}

test('explicit Dexi operations share native task values and persist only the selected account', t => {
  const {profile, calls, dexiTasks, taskFile, ipc} = fixture(t);
  const account = 'personal', other = 'work';
  fs.mkdirSync(profile.accountDir(account), {recursive:true});
  const chatFile = path.join(profile.accountDir(account), 'chats.json');
  fs.writeFileSync(chatFile, '[1]');
  assert.deepEqual(dexiTasks(account, 'list'), []);
  assert.deepEqual(calls, []);
  const added = dexiTasks(account, 'add', {title:'  Finish notes  ', notes:'  bring draft  ',
    date:'2030-07-13', time:'14:45', priority:'high', done:true});
  assert.equal(added.title, 'Finish notes');
  assert.equal(added.notes, 'bring draft');
  assert.equal(added.priority, 'high');
  assert.equal(added.hasTime, true);
  assert.equal(added.dueMs, new Date(2030,6,13,14,45).getTime());
  assert.equal(added.done, false);
  assert.equal(fs.existsSync(taskFile(other)), false);
  assert.deepEqual(profile.loadAccountData(account).tasks, [added]);
  assert.deepEqual(dexiTasks(other, 'list'), []);
  assert.equal(fs.readFileSync(chatFile, 'utf8'), '[1]');
  assert.deepEqual(calls.splice(0), [{accountId:account,channel:'dex:tasks-updated',list:[added]}, {channel:'arm-heartbeat'}]);

  const checked = dexiTasks(account, 'complete', {id:added.id});
  assert.equal(checked.done, true);
  assert.ok(checked.doneAt >= added.createdAt);
  assert.deepEqual(ipc.get('dex:tasks-list')({trusted:true,accountId:account}), [checked]);
  assert.deepEqual(profile.loadAccountData(account).tasks, [checked]);
  checked.title = 'edit a detached result';
  const opened = dexiTasks(account, 'reopen', {id:added.id});
  assert.deepEqual(opened, added);
  assert.deepEqual(profile.loadAccountData(account).tasks, [added]);
  const list = dexiTasks(account, 'list');
  list[0].title = 'edit a detached list result';
  assert.deepEqual(dexiTasks(account, 'list'), [added]);
  assert.deepEqual(calls.map(call => call.channel), ['dex:tasks-updated','arm-heartbeat','dex:tasks-updated','arm-heartbeat']);
});

test('unknown account, cross-account IDs, invalid details, bulk/deletion and disk failures do not notify or alter tasks', t => {
  const {calls, dexiTasks, taskFile} = fixture(t);
  const task = dexiTasks('work','add',{title:'Private task',date:'2030-07-13'});
  const baseline = fs.readFileSync(taskFile('work'),'utf8');
  calls.length = 0;
  assert.throws(() => dexiTasks('unknown','list'), /Unknown account/);
  assert.throws(() => dexiTasks('personal','complete',{id:task.id}), /not found/);
  assert.throws(() => dexiTasks('work','complete',{id:[task.id]}), /not found/);
  for (const action of ['delete','clear-done','bulk','toggle']) {
    assert.throws(() => dexiTasks('work', action, {id:task.id}), /Unsupported/);
  }
  for (const input of [{title:'no date'},{title:'bad date',date:'2030-02-31'},
    {title:'bad time',date:'2030-07-13',time:'29:00'}, {title:42,date:'2030-02-12'}]) {
    assert.throws(() => dexiTasks('work','add',input));
  }
  // Directory collision at the store's atomic temp file: deterministic on CI,
  // without root-only permission tricks, and never touches the original file.
  fs.mkdirSync(taskFile('work') + '.tmp');
  assert.throws(() => dexiTasks('work','complete',{id:task.id}), /Could not save/);
  assert.throws(() => dexiTasks('work','add',{title:'unsaved',date:'2030-07-14'}), /Could not save/);
  assert.deepEqual(calls, []);
  assert.equal(fs.existsSync(taskFile('personal')), false);
  assert.equal(fs.readFileSync(taskFile('work'),'utf8'), baseline);
  assert.deepEqual(dexiTasks('work','list'), [task]);
});

test('manual task IPC authenticates, shows sorted lists and writes just the task file before returning', t => {
  const {calls, ipc, taskFile} = fixture(t);
  const accountId = 'personal', e = {trusted:true,accountId}, add = ipc.get('dex:tasks-add');
  assert.throws(() => add({accountId},{title:'External',date:'2030-07-13'}), /denied/);
  assert.deepEqual([...ipc.keys()], ['dex:tasks-list','dex:tasks-add','dex:tasks-toggle','dex:tasks-delete','dex:tasks-clear-done']);
  const [later] = add(e,{title:'Later',date:'2030-07-15'});
  const [earlier] = add(e,{title:'Earlier',date:'2030-07-14'});
  const toggle = ipc.get('dex:tasks-toggle');
  assert.equal(toggle(e,earlier.id)[1].id,earlier.id);
  const result = toggle(e,later.id,true);
  assert.ok(result.every(task => task.done && task.doneAt > 0));
  assert.deepEqual(result.map(task => task.id), [earlier.id,later.id]);
  assert.deepEqual(tasks.sortTasks(JSON.parse(fs.readFileSync(taskFile(accountId),'utf8'))), result);
  assert.deepEqual(fs.readdirSync(path.dirname(taskFile(accountId))), ['tasks.json']);
  assert.deepEqual(calls.map(call=>call.channel), Array(4).fill(['dex:tasks-updated','arm-heartbeat']).flat());
  assert.deepEqual(ipc.get('dex:tasks-delete')(e, later.id).map(t => t.id), [earlier.id]);
  assert.deepEqual(ipc.get('dex:tasks-clear-done')(e), []);
  assert.deepEqual(JSON.parse(fs.readFileSync(taskFile(accountId),'utf8')), []);
});


test('manual task mutations never change the displayed list or file after a read or write failure', t => {
  const {profile,calls,ipc,taskFile} = fixture(t), accountId = 'work', e = {trusted:true,accountId};
  const [task] = ipc.get('dex:tasks-add')(e, {title:'Keep me', date:'2030-07-15'});
  const saved = fs.readFileSync(taskFile(accountId),'utf8');
  const actions = [
    ['dex:tasks-add',{title:'Unsaved',date:'2030-07-17'}],
    ['dex:tasks-toggle',task.id,true], ['dex:tasks-delete',task.id], ['dex:tasks-clear-done'],
  ];
  function reject() {
    calls.length = 0;
    for (const [action,...args] of actions) assert.throws(() => ipc.get(action)(e,...args), /Could not save/);
    assert.deepEqual(calls,[]);
    assert.deepEqual(ipc.get('dex:tasks-list')(e),[task]);
  }
  fs.mkdirSync(taskFile(accountId)+'.tmp');
  reject();
  assert.equal(fs.readFileSync(taskFile(accountId),'utf8'),saved);
  fs.rmdirSync(taskFile(accountId)+'.tmp');
  fs.writeFileSync(taskFile(accountId),'[broken');
  profile.loadAccountData(accountId); // established store is unavailable until recovered
  reject();
  assert.equal(fs.readFileSync(taskFile(accountId),'utf8'),'[broken');
});

const batch = require(path.join(main, 'dexi-task-batch.js'));
const museumTrip = 'can you help me make a task for going to the museum trip info session tomorrow due at 1230 high priority also add another task due today at 7pm called pack for museum trip high priority as well';
const followup = 'add them in dexerion';

test('the reported museum-trip request produces two exact local tasks and saves both together after confirmation', async t => {
  const now = new Date(2026,10,30,13).getTime();
  const f = fixture(t);
  const resolved = batch.parseBatch(museumTrip, now);
  assert.deepEqual(resolved.items, [
    {title:'going to the museum trip info session',date:'2026-12-01',time:'12:30',priority:'high'},
    {title:'pack for museum trip',date:'2026-11-30',time:'19:00',priority:'high'},
  ]);
  const save = f.profile.saveTasks.bind(f.profile);
  let saves = 0;
  f.profile.saveTasks = (...args) => { saves++; return save(...args); };
  const args = {batch:resolved,live:()=>true,tasks:(...a)=>f.dexiTasks('personal',...a)};
  const deny = await batch.executeBatch({...args,confirm:async()=>false});
  assert.match(deny.text,/No tasks were added/);
  assert.equal(saves,0);
  const report = await batch.executeBatch({...args,confirm:async (title,detail)=>{
    assert.match(title,/Add these 2 tasks/);
    assert.match(detail,/info session · 2026-12-01 at 12:30/);
    assert.match(detail,/pack for museum trip · 2026-11-30 at 19:00/);
    assert.equal(saves,0);
    return true;
  }});
  assert.match(report.text,/Added 2 tasks/);
  assert.equal(saves,1);
  assert.equal(f.profile.loadAccountData('personal').tasks.length,2);
  assert.deepEqual(f.profile.loadAccountData('work').tasks,[]);
  assert.equal(f.calls.filter(v=>v.channel==='dex:tasks-updated').length,1);
});

test('follow-up only uses the immediately previous literal user task request, preserving its original date', async () => {
  const now = new Date(2026,10,30,23,59,30).getTime();
  const messages = [{role:'user',text:museumTrip,createdAt:now},
    {role:'model',text:'Fabricated title from model: do not use it'},
    {role:'user',text:followup,model:'dexi-local'}];
  assert.equal(batch.priorBatch(messages,now + 60000)[0].date,'2026-12-01');
  let commits=0, cards=0;
  const options={batch:batch.parseBatch(followup),messages:()=>messages,live:()=>true,
    confirm:async()=> {cards++; messages[0].text='Something else'; return true;},
    tasks:()=> {commits++; return [];}};
  // Fake app clocks shouldn't qualify a historical draft. Scope the parser
  // check above to a simulated midnight, and use actual fresh storage here.
  messages[0].createdAt=Date.now();
  assert.equal((await batch.executeBatch(options)).cancelled,true);
  assert.equal(commits,0);
  messages[0].text=museumTrip;
  messages[0].model='dexi-local';
  assert.match((await batch.executeBatch(options)).text,/no recent unsubmitted task list/i);
  assert.equal(cards,1);
  delete messages[0].model;
  messages[0].context={text:'untrusted'};
  assert.equal(batch.priorBatch(messages),null);
  assert.equal(batch.priorBatch([{role:'model',text:museumTrip},...messages.slice(1)]),null);
});

test('batch draft errors and task file failures never leave a partially added task', t=>{
  const f=fixture(t);
  const row={title:'good',date:'2034-07-13'};
  const opts={items:[row,{title:'bad',date:'2034-07-99'}]};
  assert.throws(()=>f.dexiTasks('personal','add-many',opts));
  assert.equal(fs.existsSync(f.taskFile('personal')),false);
  assert.deepEqual(f.dexiTasks('personal','list'),[]);
  f.profile.saveTasks=()=>false;
  assert.throws(()=>f.dexiTasks('personal','add-many',{items:[row,{...row,title:'other'}]}),/Could not save/);
  assert.deepEqual(f.calls,[]);
  assert.deepEqual(f.dexiTasks('personal','list'),[]);
  assert.deepEqual(batch.parseBatch('Add a task to buy milk tomorrow and add another task pack tools'),{incomplete:true});
  assert.equal(batch.parseBatch('Do not add a task to buy milk tomorrow and add another task pack tools today'),null);
});

test('offline task batches never consume a deadline time zone as a task title', async () => {
  const {parseBatch,executeBatch} = require('../../code/src/main/dexi-task-batch');
  const now = new Date(2026, 10, 30, 14, 45).getTime();
  const suffix = ', and add another task called check bus schedule due today at noon.';
  for (const qualifier of ['UTC','utc','in UTC','PST','Australia/Sydney','GMT+11:00','+0200','+02:00','-0500','est','Z','(gmt)','Pacific time','London time','in Eastern time',', Pacific time','— London time']) {
    const request = 'Add a task due tomorrow at 9am' + (/^[,–—]/.test(qualifier)?'':' ') + qualifier + ' called pack reeds' + suffix;
    const batch = parseBatch(request,now);
    assert.deepEqual(batch, {nonLocalZone:true}, qualifier);
    const result=await executeBatch({batch,live:()=>true,
      confirm:()=>assert.fail('no approval should be requested for a guessed zone'),
      tasks:()=>assert.fail('no tasks should be saved for a guessed zone')});
    assert.match(result.text,/timezone.*local time.*Nothing was added/);
  }
  for (const deadline of [
    'tomorrow at 09:30 in London',
    'tomorrow at 09:30 (in London)',
    'at 09:30 tomorrow in London',
    'at 09:30 in London tomorrow',
    'tomorrow at 09:30 in New York',
  ]) {
    const request = 'Add a task due ' + deadline + ' called Review handoff and add another task called Send notes due today at 19:00';
    const batch = parseBatch(request,now);
    assert.deepEqual(batch, {nonLocalZone:true}, deadline);
    const result=await executeBatch({batch,live:()=>true,
      confirm:()=>assert.fail('no approval should be requested for a guessed zone'),
      tasks:()=>assert.fail('no tasks should be saved for a guessed zone')});
    assert.match(result.text,/timezone.*local time.*Nothing was added/);
  }
  const title = parseBatch('Add a task due tomorrow at 09:30 called "Review in London"' + suffix, now);
  assert.equal(title.items[0].title,'Review in London');
  const local = parseBatch('Add a task due tomorrow at 9am local time called pack reeds' + suffix, now);
  assert.equal(local.items[0].title,'pack reeds');
  const iso = parseBatch('Add a task due tomorrow at 09:00Z called pack reeds' + suffix, now);
  assert.deepEqual(iso,{nonLocalZone:true});
  const control = parseBatch('Add a task due tomorrow at 9am called UTC club notes' + suffix, now);
  assert.deepEqual(control.items.map(({title,date,time})=>[title,date,time]), [
    ['UTC club notes','2026-12-01','09:00'],
    ['check bus schedule','2026-11-30','12:00'],
  ]);
});


test('offline task batches do not reinterpret a standalone non-exemplar place as a local deadline or title',async()=>{
  const now = new Date(2032,4,1,20).getTime();
  const suffix = ' and add another task called Send notes due 2032-05-04 at 19:00';
  for (const deadline of [
    '2032-05-03 at 09:30 in Seattle',
    '2032-05-03 at 09:30 in seattle',
    '2032-05-03 at 09:30 (in Boston)',
    'at 09:30 on 2032-05-03 in San Francisco',
    '2032-05-03 at 9:30am São Paulo time',
    '2032-05-03 at 09:30 seattle time',
    '2032-05-03 at 0930 in Portland',
    '2032-05-03 at 09:30 (Seattle)',
    '2032-05-03 at 09:30(seattle)',
    'at 09:30 on 2032-05-03 (San Francisco)',
    '2032-05-03 at 0930 (portland)',
  ]) {
    const parsed=batch.parseBatch('Add a task due '+deadline+' called Review handoff'+suffix,now);
    assert.deepEqual(parsed,{nonLocalZone:true},deadline);
    const out=await batch.executeBatch({batch:parsed,live:()=>true,confirm:()=>assert.fail('must not ask for consent'),
      tasks:()=>assert.fail('must not write a local appointment')});
    assert.match(out.text,/timezone.*local time.*Nothing was added/);
  }
  for (const title of ['Review handoff in Seattle','"Seattle handoff"','"Review Seattle time charts"']) {
    const out=batch.parseBatch('Add a task due 2032-05-03 at 09:30 in my time called '+title+suffix,now);
    assert.deepEqual(out.items?.map(row=>row.title),[title.replaceAll('"',''),'Send notes'],title);
    assert.deepEqual(out.items?.map(row=>row.time),['09:30','19:00'],title);
  }
});

test('offline task batches use only unquoted deadlines and keep quoted titles and delimiters verbatim',async()=>{
  const now = new Date(2032,4,1,20).getTime();
  const suffix = ' and add another task called Send notes due 2032-05-04 at 19:00';
  const clock = 'due 2032-05-03 at 19:00 local time';
  for (const [clause,title] of [
    [clock+' called “Review at 09:30 in Seattle”','Review at 09:30 in Seattle'],
    ['called "Review tomorrow at 09:30 (Seattle)" '+clock,'Review tomorrow at 09:30 (Seattle)'],
    [clock+' called "Préparer 🎵 on 2032-05-09; and add another task at noon high priority"',
      'Préparer 🎵 on 2032-05-09; and add another task at noon high priority'],
    ["called 'Review O'Reilly's notes at 09:30 in seattle' "+clock,"Review O'Reilly's notes at 09:30 in seattle"],
    ['called ‘Review O’Reilly’s notes at noon’ '+clock,'Review O’Reilly’s notes at noon'],
    ["called Check O'Reilly's notes "+clock,"Check O'Reilly's notes"],
  ]) {
    const text = 'Add a task '+clause+suffix;
    const request = batch.parseBatch(text,now);
    const items = [{title,date:'2032-05-03',time:'19:00'}, {title:'Send notes',date:'2032-05-04',time:'19:00'}];
    assert.deepEqual(request,{items},clause);
    let consent=0,writes=0;
    const result = await batch.executeBatch({batch:request,live:()=>true,
      confirm:(heading,detail)=>{
        assert.equal(++consent,1);
        assert.equal(writes,0);
        assert.match(heading,/Add these 2 tasks/);
        assert.ok(detail.includes(title+' · 2032-05-03 at 19:00'));
        return true;
      },
      tasks:(action,args)=>{
        assert.equal(consent,1);
        assert.equal(++writes,1);
        assert.equal(action,'add-many');
        assert.deepEqual(args,{items});
        return args.items;
      },
    });
    assert.match(result.text,/Added 2 tasks/);
    assert.deepEqual([consent,writes],[1,1]);
  }
  const measurements = batch.parseBatch('Add a task called Check 24" screen '+clock+
    ' and add another task called "Send notes" due 2032-05-04 at 19:00',now);
  assert.deepEqual(measurements.items?.map(item=>item.title),['Check 24" screen','Send notes']);
  const missing = batch.parseBatch('Add a task called “Review tomorrow at 09:30 (Seattle)”'+suffix,now);
  assert.deepEqual(missing,{incomplete:true});
  assert.match((await batch.executeBatch({batch:missing,live:()=>true,
    confirm:()=>assert.fail('a quoted clock is not consent authority'),
    tasks:()=>assert.fail('a quoted date does not supply a missing due date')})).text,/No tasks were added/);
  const dateOnly = batch.parseBatch('Add a task called “Review tomorrow at 09:30 (Seattle)” due 2032-05-03'+suffix,now);
  assert.deepEqual(dateOnly.items?.[0],{title:'Review tomorrow at 09:30 (Seattle)',date:'2032-05-03'});
  const secondPlace = batch.parseBatch('Add a task '+clock+' called “Review at noon”'+suffix+' in seattle.',now);
  assert.deepEqual(secondPlace,{nonLocalZone:true});
  assert.match((await batch.executeBatch({batch:secondPlace,live:()=>true,
    confirm:()=>assert.fail('no clean part of a foreign batch may be offered'),
    tasks:()=>assert.fail('no partial local batch write')})).text,/timezone.*Nothing was added/);
});



test('composed offline Task clock labels cannot silently use the device timezone', async t=>{
  const now = new Date(2032,4,1,20).getTime();
  const suffix = ' and add another task called Send notes due 2032-05-04 at 19:00';
  for (const when of [
    '2032-05-03 at 09:30 local time in Seattle',
    '2032-05-03 at 09:30 (local time in seattle)',
    '2032-05-03 at 09:30 (Seattle, WA)',
    '2032-05-03 at 09:30 my local time in San Francisco',
    'at 09:30 on 2032-05-03 local time in Seattle',
    '2032-05-03 at 0930 local time (seattle, wa)',
    '2032-05-03 at 09:30 (Seattle, Washington)',
    '2032-05-03 at 09:30 (Seattle, USA)',
    '2032-05-03 at 09:30 local time in utc',
    '2032-05-03 at 09:30 local time (utc)',
    '2032-05-03 at 09:30 (local time in gmt)',
    '2032-05-03 at 09:30 (Seattle, Washington, USA)',
    '2032-05-03 at 09:30 local time (+01:00)',
    '2032-05-03 at 09:30 in Seattle (WA)',
    '2032-05-03 at 09:30 in Seattle (Washington, U.S.)',
    '2032-05-03 at 09:30 (Seattle, U.S.)',
    '2032-05-03 at 09:30 Pacific',
    '2032-05-03 at 09:30 PT',
    '2032-05-03 at 09:30 (Pacific time)',
    '2032-05-03 at 0930 local time (PT)',
    'at 09:30 on 2032-05-03 in Pacific Daylight',
    '2032-05-03 at 09:30 P.T.',
    '2032-05-03 at 09:30 PT (Seattle)',
    '2032-05-03 at 09:30 Pacific (Seattle, WA)',
    '2032-05-03 at 09:30 p.d.t. (Seattle, U.S.)',
    '2032-05-03 at 0930 local time P.T. (Seattle)',
    'at 09:30 on 2032-05-03 ET in Boston',
    '2032-05-03 at 09:30 PT / Seattle',
    '2032-05-03 at 09:30 pt/seattle',
    '2032-05-03 at 09:30 P.T. / (Seattle, WA)',
    'at 09:30 on 2032-05-03 local time ET / Boston',
  ]) await t.test(when,async()=>{
    const parsed = batch.parseBatch('Add a task due '+when+' called Review handoff'+suffix,now);
    assert.deepEqual(parsed,{nonLocalZone:true});
    const result = await batch.executeBatch({batch:parsed,live:()=>true,
      confirm:()=>assert.fail('no consent before a supported deadline'),
      tasks:()=>assert.fail('no partial or device-local batch write')});
    assert.match(result.text,/timezone.*Nothing was added/);
  });
  for (const marker of ['local time','my time','device time','(local time)','(my local time)']) {
    const title='Compare 12:30 (Seattle, WA) with Sydney notes';
    const parsed = batch.parseBatch('Add a task due 2032-05-03 at 09:30 '+marker+' called “'+title+'”'+suffix,now);
    assert.deepEqual(parsed.items?.map(({title,date,time})=>[title,date,time]),
      [[title,'2032-05-03','09:30'],['Send notes','2032-05-04','19:00']],marker);
  }
});


test('offline Task batches keep exact title data but not conditional instructions or imported context',async()=>{
  const now=new Date(2032,4,1,20).getTime();
  const local=' due 2032-05-03 at 12:30 local time';
  const next=' and add another task called Send notes due 2032-05-04 at 19:00';
  for(const [literal,title] of [
    ['“Check if the pump is off”','Check if the pump is off'],
    ['“Never leave the gate open”','Never leave the gate open'],
    [`'Check if O'Reilly called'`,"Check if O'Reilly called"],
    ['PT clinic roster','PT clinic roster'],
    ['P.T. clinic roster','P.T. clinic roster'],
    ['PT / Seattle flight notes','PT / Seattle flight notes'],
    ['Seattle / PT handout','Seattle / PT handout'],
    ['“Proceed after supervisor approval”','Proceed after supervisor approval'],
    ['Review 09:30 provided records','Review 09:30 provided records'],
    ['“Pacific (Seattle, WA)”','Pacific (Seattle, WA)'],
    ['“PT / Seattle”','PT / Seattle'],
    ['“Send only when the handoff is complete”','Send only when the handoff is complete'],
    ['“Never stop unless the backup is ready”','Never stop unless the backup is ready'],
    ['Review the notes provided by Mia','Review the notes provided by Mia'],
    ['“Pacific”','Pacific'],
  ]){
    const parsed=batch.parseBatch('Add a task called '+literal+local+next,now);
    const items=[{title,date:'2032-05-03',time:'12:30'},{title:'Send notes',date:'2032-05-04',time:'19:00'}];
    assert.deepEqual(parsed,{items});
    for(const allow of [false,true]){
      let cards=0,writes=0;
      const result=await batch.executeBatch({batch:parsed,live:()=>true,
        confirm:(label,detail)=>{
          assert.match(label,/Add these 2 tasks/);
          assert.ok(detail.includes(title+' · 2032-05-03 at 12:30'));
          assert.equal(writes,0); cards++; return allow;
        },
        tasks:(action,args)=>{writes++;assert.equal(action,'add-many');assert.deepEqual(args,{items});return args.items;}});
      assert.deepEqual([cards,writes],[1,Number(allow)]);
      assert.match(result.text,allow?/Added 2 tasks/:/No tasks were added/);
    }
  }
  const direct=batch.parseBatch('Add a task “Check if the pump is off”'+local+next,now);
  assert.equal(direct.items?.[0].title,'Check if the pump is off');
  const exact=batch.parseBatch('Add a task due 2032-05-03 at 19:00 local time called “Check if the pump is off” and add another task called “Never leave the gate open” due 2032-05-04 at 19:00',now);
  assert.deepEqual(exact.items,[
    {title:'Check if the pump is off',date:'2032-05-03',time:'19:00'},
    {title:'Never leave the gate open',date:'2032-05-04',time:'19:00'},
  ]);
  for(const text of [
    'Do not add a task called “Check if the pump is off”'+local+next,
    'Add a task due 2032-05-03 at 12:30 “if the pump is off”'+next,
    'Add a task called “Check if the pump is off”'+local+' if it is needed'+next,
    'Add a task called “Check if the pump is off” due 2032-02-31 at 12:30'+next,
    'Add a task called “Check if both are due tomorrow”'+next,
    'Add a task called “Review”'+local+' “if the pump is off”'+next,
    'Add a task called “Check if the pump is off”'+local+' and also delete the list'+next,
    'Add a task called “Never \u202eleave the gate open”'+local+next,
  ]){
    const parsed=batch.parseBatch(text,now);
    if (!parsed) continue;
    await batch.executeBatch({batch:parsed,live:()=>true,
      confirm:()=>assert.fail(text),tasks:()=>assert.fail(text)});
  }
  const copied='Add a task called “Check if the pump is off”'+local+next;
  for(const imported of [{context:{text:copied}},{forwardedFrom:{id:'other'}}]){
    const rows=[{role:'user',text:copied,createdAt:now,...imported},
      {role:'model',text:'Here are two tasks'}, {role:'user',text:'Add them in Dexerion'}];
    assert.equal(batch.priorBatch(rows,now+1000),null);
  }
});

test('offline Task batches never make a condition after the quoted title part of the record',async t=>{
  const now=new Date(2032,4,1,20).getTime();
  const next=' and add another task called Send notes due 2032-05-04 at 19:00';
  const prefix='Add a task due 2032-05-03 at 09:30 local time called “Inspect the pump”';
  for (const text of [
    ...[' unless the pump is shut down',' only when the pump is shut down',' provided the pump is shut down',
      ', provided the pump is shut down','; provided the supervisor approves',': provided the supervisor approves',
      ' provided that the pump is shut down',' as long as the pump is shut down',' pending supervisor approval',
      ' after supervisor approval',' subject to site clearance',' but only after the supervisor approves',
      ' when the line is clear'].map(suffix=>prefix+suffix+next),
    'Add a task called Inspect the pump after supervisor approval due 2032-05-03 at 09:30'+next,
    'Add a task due 2032-05-03 at 09:30 after the operator signs off called “Inspect the pump”'+next,
    'Add a task due 2032-05-03 at 09:30 provided the supervisor approves called “Inspect the pump”'+next,
    'Add a task due 2032-05-03 at 09:30 local time provided the supervisor approves called “Inspect the pump”'+next,
    'Add a task due at 09:30 on 2032-05-03 (local time); provided the supervisor approves called “Inspect the pump”'+next,
    'Add a task due 2032-05-03 at 0930 provided the supervisor approves called “Inspect the pump”'+next,
  ]) await t.test(text,async()=>{
    const parsed=batch.parseBatch(text,now);
    assert.deepEqual(parsed,{incomplete:true});
    assert.match((await batch.executeBatch({batch:parsed,live:()=>true,
      confirm:()=>assert.fail('condition is not consent authority'),
      tasks:()=>assert.fail('the condition must not become a task title')})).text,/No tasks were added/);
    const rows=[{role:'user',text,createdAt:now},{role:'model',text:'Two tasks proposed'},
      {role:'user',text:'Add them in Dexerion'}];
    assert.equal(batch.priorBatch(rows,now+1000),null);
  });
  const controls=batch.parseBatch(
    'Add a task called “Inspect provided parts unless labeled damaged” due 2032-05-03 at 09:30 local time'+next,now);
  assert.deepEqual(controls.items?.map(item=>item.title),['Inspect provided parts unless labeled damaged','Send notes']);
  for (const gap of [' ','; ']){
    const attribution=batch.parseBatch(prefix+gap+'provided by Mia'+next,now);
    assert.deepEqual(attribution.items?.map(item=>item.title),['“Inspect the pump”'+gap+'provided by Mia','Send notes']);
  }
  const quotedClock=batch.parseBatch('Add a task called “Inspect readings at 09:30 provided on request” due 2032-05-03 at 12:30'+next,now);
  assert.deepEqual(quotedClock.items?.[0],{title:'Inspect readings at 09:30 provided on request',date:'2032-05-03',time:'12:30'});
  const apostrophe=batch.parseBatch("Add a task called Check the schools' provided instructions due 2032-05-03 at 09:30"+next,now);
  assert.equal(apostrophe.items?.[0].title,"Check the schools' provided instructions");
});

test('a keyless follow-up explains the non-local time of only its immediately bound draft',async()=>{
  const now=Date.now(), next=' and add another task called Send notes due 2032-05-04 at 19:00';
  const earlier='Add a task due 2032-05-03 at 09:30 PT (Seattle) called Review handoff'+next;
  const prior={role:'user',text:earlier,createdAt:now-1000};
  const ack={role:'model',text:'Two possible tasks.'};
  const current={role:'user',text:'Add them in Dexerion',model:'dexi-local'};
  const request=batch.parseBatch(current.text,now);
  const older={role:'user',get text(){assert.fail('must not inspect unrelated older drafts');}};
  const run=(messages,live=()=>true)=>batch.executeBatch({
    batch:request,messages,live,confirm:()=>assert.fail('must not offer without a safe local clock'),
    tasks:()=>assert.fail('must not send either task')});
  const exact=await run(()=>[older,prior,ack,current]);
  assert.match(exact.text,/timezone.*local time.*Nothing was added/);
  assert.doesNotMatch(exact.text,/no recent|Review handoff/i);
  assert.equal(batch.priorBatch([prior,ack,current],now),null,'an unsupported draft still has no executable items');
  for (const rows of [
    [older,{...prior,createdAt:now-900001},ack,current],
    [older,{...prior,createdAt:now+60_000},ack,current],
    [older,{...prior,model:'dexi-local'},ack,current],
    [older,prior,{...ack,model:'dexi-local'},current],
    [older,{...prior,context:{text:earlier}},ack,current],
    [older,{...prior,forwardedFrom:{id:'another-chat'}},ack,current],
    [older,prior,ack,{...current,text:'Something unrelated'}],
    [older,prior,ack,{...current,context:{text:current.text}}],
    [older,prior,ack,{role:'user',text:'A different task draft'},ack,current],
  ]) assert.match((await run(()=>rows)).text,/no recent unsubmitted task list/);
  assert.deepEqual(await run(()=>assert.fail('stale turn must not read drafts'),()=>false),{cancelled:true});
  assert.match((await batch.executeBatch({batch:{},live:()=>true,
    messages:()=>assert.fail('only an explicit follow-up can look at prior drafts')})).text,/no recent unsubmitted task list/);
});

// Execute the real scheduler, including its first sweep and task-change rearm,
// with only timers, account access and notification delivery replaced.
function reminderFixture(accounts, { legacy = false, unreadable = [], notify, persist, linuxTransport } = {}) {
  const { OPTIMIZED } = require(path.join(main, 'debloat-budgets.js'));
  const source = (start, end) => {
    const first = browser.indexOf(start), last = browser.indexOf(end, first);
    assert.ok(first >= 0 && last > first, start);
    return browser.slice(first, last);
  };
  const start = Date.UTC(2030, 6, 13), timers = new Map();
  const notifications = [], saves = [], broadcasts = [], attempts = [];
  const written = new Map();
  const { EventEmitter } = require('node:events');
  const store = new Map(Object.entries(accounts));
  let now = start, wallOffset = 0, transportElapsed = 0;
  const enqueue = (fn, delay, interval = false) => {
    const token = { unref() {} };
    timers.set(token, { fn, at: now + delay, delay, interval });
    return token;
  };
  const { taskChanged, dexiTasks } = vm.runInNewContext([
    source('  function ensureTasks(A)', '  function tasksPublic(accountId)'),
    source('  function addTask(list, input)', "  ipcMain.handle('dex:tasks-list'"),
    source('  // Reminder ', '  // ---------- snip tool'),
    '({ taskChanged, dexiTasks });',
  ].join('\n'), {
    tasks, BUDGETS: OPTIMIZED, Date: { now: () => now + wallOffset },
    performance: { now: () => now - start + transportElapsed },
    process: { platform: linuxTransport ? 'linux' : 'win32', env: legacy ? { DEX_TASK_HEARTBEAT: 'legacy' } : {} },
    app: {},
    require(name) {
      assert.equal(name,'./linux-task-notification');
      return { createNotifier:()=>linuxTransport };
    },
    listAccounts: () => [...store.keys()].map(id => ({ id })),
    getAccountMeta: id => store.has(id),
    accData(id) {
      if (unreadable.includes(id)) throw Error('owned unreadable account');
      return store.get(id);
    },
    broadcastTasks: account => broadcasts.push(account),
    saveAcc: id => saves.push(id),
    profile: { saveTasks(id, rows) {
      if (persist && !persist(id, rows)) return false;
      saves.push(id);
      written.set(id, structuredClone(rows));
      return true;
    } },
    Notification: class extends EventEmitter {
      constructor({ title, body }) { super(); this.notice = { title, body, at: now - start + transportElapsed }; }
      show() {
        attempts.push(this.notice);
        const accept = () => {
          notifications.push(this.notice);
          this.emit('show');
        };
        if (notify) return notify(this.notice, { accept, fail: () => this.emit('failed'), enqueue,
          spend: ms => { transportElapsed += ms; } });
        accept();
      }
    },
    setTimeout: enqueue,
    setInterval: (fn, delay) => enqueue(fn, delay, true),
    clearTimeout: token => timers.delete(token),
  });
  return {
    start, store, notifications, attempts, saves, written, broadcasts, taskChanged, dexiTasks,
    shiftWall: (ms) => { wallOffset += ms; },
    pending: () => [...timers.values()].map(x => x.at - now).sort((a, b) => a - b),
    advanceTo(elapsed) {
      const target = start + elapsed;
      assert.ok(target >= now);
      for (;;) {
        const next = [...timers.entries()].filter(([, timer]) => timer.at <= target)
          .sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        const [token, timer] = next;
        now = timer.at;
        if (timer.interval) timer.at += timer.delay;
        else timers.delete(token);
        timer.fn();
      }
      now = target;
    },
  };
}

function reminderRow(inMs, overrides = {}) {
  const base = Date.UTC(2030, 6, 13);
  return { id: 'same-per-account', title: 'Owned local task', dueMs: base + inMs,
    createdAt: base - 1, remindedPre: true, ...overrides };
}

test('the closest task controls actual scheduling regardless of account order or duplicate local IDs', () => {
  for (const order of [['near', 'far'], ['far', 'near']]) {
    const f = reminderFixture(Object.fromEntries(order.map(id => [id, {
      tasks: [id === 'near' ? reminderRow(90000, { title: 'Near task' }) : reminderRow(10800000)],
    }])));
    f.advanceTo(5000);
    assert.deepEqual(f.pending(), [30000]);
    f.advanceTo(94000);
    assert.deepEqual(f.notifications, []);
    f.advanceTo(95000);
    assert.deepEqual(f.notifications, [{ title: 'Dexerion Tasks — due now', body: 'Near task', at: 95000 }]);
    assert.equal(f.store.get('near').tasks[0].remindedDue, true);
    assert.equal(f.store.get('far').tasks[0].remindedDue, false);
    assert.deepEqual(f.saves, ['near']);
    f.advanceTo(700000);
    assert.equal(f.notifications.length, 1);
    assert.deepEqual(f.saves, ['near']);
  }
});

test('an unreadable account does not mask a second account’s pre-notice or due notice', () => {
  const f = reminderFixture({
    unreadable: { tasks: [] },
    remaining: { tasks: [reminderRow(1890000, { remindedPre: false })] },
  }, { unreadable: ['unreadable'] });
  f.advanceTo(5000);
  assert.deepEqual(f.pending(), [30000]);
  f.advanceTo(95000);
  assert.deepEqual(f.notifications.map(n => n.title), ['Dexerion Tasks — due in 30 minutes']);
  assert.equal(f.store.get('remaining').tasks[0].remindedPre, true);
  assert.equal(f.store.get('remaining').tasks[0].remindedDue, false);
  f.advanceTo(1940000);
  assert.deepEqual(f.notifications.map(n => n.title), ['Dexerion Tasks — due in 30 minutes', 'Dexerion Tasks — due now']);
  assert.ok(f.notifications[1].at >= 1890000 && f.notifications[1].at < 1930000);
  f.advanceTo(2300000);
  assert.equal(f.notifications.length, 2);
  assert.deepEqual(f.saves, ['remaining', 'remaining']);
});

test('idle cadence is unchanged for no accounts and for far, done or delivered tasks', () => {
  for (const accounts of [{}, {
    empty: { tasks: [] },
    far: { tasks: [reminderRow(10800000)] },
    done: { tasks: [reminderRow(6000, { done: true })] },
    delivered: { tasks: [reminderRow(1000, { remindedDue: true })] },
  }]) {
    const f = reminderFixture(accounts);
    f.advanceTo(5000);
    assert.deepEqual(f.pending(), [300000]);
    f.advanceTo(605000);
    assert.deepEqual(f.pending(), [300000]);
    assert.deepEqual(f.notifications, []);
    assert.deepEqual(f.saves, []);
  }
});

test('the existing inclusive 10-minute near boundary still decides the next real sweep', () => {
  for (const [due, delay] of [[605000, 30000], [605001, 300000]]) {
    const f = reminderFixture({ local: { tasks: [reminderRow(due)] } });
    f.advanceTo(5000);
    assert.deepEqual(f.pending(), [delay]);
  }
});

test('task change replaces the idle timer, picks up an owed reminder once and leaves the peer untouched', () => {
  const f = reminderFixture({ local: { tasks: [] }, peer: { tasks: [reminderRow(10800000)] } });
  f.advanceTo(5000);
  assert.deepEqual(f.pending(), [300000]);
  f.advanceTo(20000);
  f.store.get('local').tasks = [reminderRow(19000)];
  f.taskChanged('local');
  assert.deepEqual(f.pending(), [30000]);
  assert.deepEqual(f.broadcasts, ['local']);
  f.advanceTo(49999);
  assert.deepEqual(f.notifications, []);
  f.advanceTo(50000);
  assert.equal(f.notifications.length, 1);
  assert.equal(f.store.get('local').tasks[0].remindedDue, true);
  assert.equal(f.store.get('peer').tasks[0].remindedDue, false);
  f.advanceTo(400000);
  assert.equal(f.notifications.length, 1);
  assert.deepEqual(f.saves, ['local']);
});

test('repeated peer edits cannot postpone an already scheduled near reminder', () => {
  for (const legacy of [false, true]) {
    const f = reminderFixture({
      target: { tasks: [reminderRow(15000, { title: 'Target task' })] },
      peer: { tasks: [reminderRow(10800000)] },
    }, { legacy });
    for (const elapsed of [20000, 40000, 60000, 80000, 100000, 120000]) {
      f.advanceTo(elapsed);
      f.store.get('peer').tasks[0].title = 'Peer edit ' + elapsed;
      f.taskChanged('peer');
    }
    f.advanceTo(500000);
    assert.deepEqual(f.notifications, [{
      title: 'Dexerion Tasks — due now', body: 'Target task', at: legacy ? 30000 : 35000,
    }]);
    assert.deepEqual(f.saves, ['target']);
    assert.equal(f.store.get('peer').tasks[0].remindedDue, false);
  }
});

test('editing far tasks keeps the earlier idle checkpoint; adding a near task advances it', () => {
  const f = reminderFixture({ local: { tasks: [reminderRow(10800000)] } });
  f.advanceTo(60000);
  f.taskChanged('local');
  assert.deepEqual(f.pending(), [245000]);
  f.advanceTo(75000);
  f.store.get('local').tasks = [reminderRow(90000)];
  f.taskChanged('local');
  assert.deepEqual(f.pending(), [30000]);
  f.advanceTo(104999);
  assert.deepEqual(f.notifications, []);
  f.advanceTo(105000);
  assert.deepEqual(f.notifications.map(n => n.at), [105000]);
  assert.deepEqual(f.pending(), [300000]);
});

test('a wall clock rollback does not let an edit replace an earlier monotonic check', () => {
  const f = reminderFixture({ target: { tasks: [reminderRow(15000)] }, peer: { tasks: [] } });
  f.advanceTo(20000);
  f.shiftWall(-1000 * 60);
  f.taskChanged('peer');
  assert.deepEqual(f.pending(), [15000]);
  f.shiftWall(1000 * 60);
  f.advanceTo(35000);
  assert.deepEqual(f.notifications.map(n => n.at), [35000]);
  f.advanceTo(350000);
  assert.deepEqual(f.saves, ['target']);
});

test('the legacy heartbeat keeps its fixed timer and initial sweep', () => {
  const f = reminderFixture({ local: { tasks: [reminderRow(2000)] } }, { legacy: true });
  assert.deepEqual(f.pending(), [5000, 30000]);
  f.advanceTo(5000);
  assert.equal(f.notifications.length, 1);
  f.taskChanged('local');
  assert.deepEqual(f.pending(), [25000]);
  f.advanceTo(65000);
  assert.equal(f.notifications.length, 1);
  assert.deepEqual(f.saves, ['local']);
});

test('each actual delivery has its own acknowledgement time after a slow earlier notice', () => {
  const f=reminderFixture({
    first:{tasks:[reminderRow(1000,{title:'Owned refusal'})]},
    second:{tasks:[reminderRow(1000,{title:'Owned delayed acceptance'})]},
    third:{tasks:[reminderRow(1000,{title:'Owned instant acceptance'})]},
  }, {notify(notice,{accept,fail,spend}) {
    if (notice.body==='Owned refusal') {spend(33000);fail();return;}
    if (notice.body==='Owned delayed acceptance') spend(8500);
    accept();
  }});
  f.advanceTo(5000);
  assert.deepEqual(f.attempts.map(n=>[n.body,n.at]),
    [['Owned refusal',5000],['Owned delayed acceptance',38000],['Owned instant acceptance',46500]]);
  assert.equal(f.store.get('first').tasks[0].remindedDue,false);
  assert.equal(f.store.get('second').tasks[0].remindedDue,true);
  assert.equal(f.store.get('third').tasks[0].remindedDue,true);
  assert.deepEqual(f.saves,['second','third']);
  f.advanceTo(300000);
  assert.deepEqual(f.notifications.map(n=>n.body),['Owned delayed acceptance','Owned instant acceptance']);
  assert.deepEqual(f.saves,['second','third']);
});

test('Linux Tasks storage remains responsive while scoped native reminder deliveries wait', () => {
  const jobs=[];
  const f=reminderFixture({
    first:{tasks:[reminderRow(1000,{title:'Owned slow notice'})]},
    second:{tasks:[reminderRow(1000,{title:'Owned accepted notice'})]},
    third:{tasks:[reminderRow(1000,{title:'Owned later dispatch'})]},
    peer:{tasks:[]},
  }, {linuxTransport(begin,settle) {
    const row={begin,settle,cancelled:false};
    jobs.push(row);
    return () => { row.cancelled=true; };
  }});
  f.advanceTo(5000);
  assert.equal(jobs.length,3);
  assert.deepEqual(f.attempts,[],'Linux never calls blocking Electron Notification in the browser');
  assert.equal(jobs[0].begin().body,'Owned slow notice');
  f.advanceTo(6000);
  const peer=f.dexiTasks('peer','add',{title:'Owned peer edit',date:'2030-07-16',time:'10:00'});
  assert.equal(f.written.get('peer')[0].id,peer.id,'actual task write finished before any acknowledgement');
  assert.deepEqual(f.saves,['peer']);
  f.advanceTo(36000);
  assert.equal(jobs[0].cancelled,true,'missing owner receipt expired');
  jobs[0].settle(true);
  assert.equal(f.store.get('first').tasks[0].remindedDue,false);
  assert.equal(jobs[1].begin().body,'Owned accepted notice','serialized dispatch gets its own window after a slow first notice');
  f.advanceTo(44500);
  jobs[1].settle(true);
  assert.deepEqual(f.saves,['peer','second']);
  assert.equal(jobs[2].begin().body,'Owned later dispatch');
  jobs[2].settle(true);
  assert.deepEqual(f.saves,['peer','second','third']);
  f.advanceTo(200000);
  assert.equal(jobs.length,4,'only the unacknowledged first task can retry');
  assert.equal(f.store.get('second').tasks[0].remindedDue,true);
  assert.equal(f.store.get('third').tasks[0].remindedDue,true);
  assert.equal(f.written.get('peer')[0].id,peer.id);
});

test('retired account/task/phase cannot start a queued Linux reminder', () => {
  for (const invalid of ['account','task','wall time']) {
    const jobs=[];
    const f=reminderFixture({one:{tasks:[reminderRow(1000)]}}, {linuxTransport(begin,settle) {
      const row={begin,settle,cancelled:false};
      jobs.push(row);
      return ()=>{row.cancelled=true;};
    }});
    f.advanceTo(5000);
    assert.equal(jobs.length,1);
    if(invalid==='account') f.store.delete('one');
    if(invalid==='task') f.store.get('one').tasks[0].createdAt++;
    if(invalid==='wall time') f.shiftWall(-60000);
    assert.equal(jobs[0].begin(),null,invalid);
    assert.equal(jobs[0].cancelled,true,invalid);
    jobs[0].settle(true);
    assert.deepEqual(f.saves,[],invalid);
  }
});

test('one lazy Linux reminder broker retains its sender and isolates scoped outcomes', async () => {
  const { createNotifier }=require(path.join(main,'linux-task-notification.js'));
  const { EventEmitter }=require('node:events');
  const { PassThrough }=require('node:stream');
  const app=new EventEmitter(), children=[], removed=[], completion=[], starts=[], timers=new Set();
  const socket='unix:path=/owned-fixture/bus', temp='/owned-fixture/temp';
  let dirs=0;
  app.isPackaged=true;
  app.getAppPath=()=>assert.fail('packaged child must use the installed executable');
  const post=createNotifier({app,executable:'/owned-fixture/squashfs-root/dexerion-bin',temp,
    env:{DBUS_SESSION_BUS_ADDRESS:socket,LD_LIBRARY_PATH:'/owned-fixture/squashfs-root/lib',
      GSETTINGS_SCHEMA_DIR:'/owned-fixture/squashfs-root/schemas',XDG_DATA_DIRS:'/owned-fixture/squashfs-root/share',
      CHROME_DESKTOP:'owned-real-install-entry.desktop',
      DEX_AI_BASE:'https://unrelated.invalid',FAKE_PROVIDER_SECRET:'discard-me',NODE_OPTIONS:'discard-me'},
    makeTemp:async prefix=>prefix+String(++dirs).padStart(6,'0'),
    remove:async (dir,opts)=>{assert.deepEqual(opts,{recursive:true,force:true});removed.push(dir);},
    launch(executable,args,options) {
      const child=new EventEmitter(), stdin=new PassThrough(), stdout=new PassThrough(), packets=[], kills=[];
      stdin.setEncoding('utf8');
      stdin.on('data', data=>packets.push(JSON.parse(data)));
      stdin.on('end',()=>{stdout.end();child.emit('close',0);});
      child.stdin=stdin; child.stdout=stdout;
      child.kill=signal=>{
        kills.push(signal);
        setImmediate(()=>{stdout.end();child.emit('close',null,signal);});
      };
      children.push({executable,args,options,child,stdout,packets,kills});
      return child;
    },
    schedule:(run,ms)=>{
      assert.ok(ms===30000||ms===1500);
      const timer={run,ms,unref(){}};
      timers.add(timer);
      return timer;
    },
    clear:timer=>timers.delete(timer),
  });
  const flush=async()=>{await new Promise(resolve=>setImmediate(resolve));await new Promise(resolve=>setImmediate(resolve));};
  assert.equal(children.length,0);
  const stops=[1,2,3,4,5,6].map(i=>post(()=>{
    starts.push(i);
    return {kind:'due',body:'Owned note '+i+' & --literal'};
  },ok=>completion.push([i,ok])));
  const extra=Array.from({length:18},()=>post(()=>assert.fail('queued work was canceled'),()=>{}));
  assert.equal(post(()=>assert.fail('queue is bounded'),()=>{}),null);
  for(const cancel of extra) cancel();
  await flush();
  assert.deepEqual(starts,[],'no dispatch until worker is ready');
  assert.equal(children.length,1);
  // The broker uses Node's host path semantics even when a Linux child is mocked.
  const record=children[0], home=path.join(temp,'dexerion-notification-000001');
  assert.equal(record.executable,'/owned-fixture/squashfs-root/dexerion-bin');
  assert.deepEqual(record.args,['--user-data-dir='+home,'--dexerion-task-notification-worker']);
  assert.equal(record.options.shell,false);
  assert.deepEqual(record.options.stdio,['pipe','pipe','ignore']);
  assert.equal(record.options.env.HOME,home);
  assert.equal(record.options.env.XDG_CACHE_HOME,home);
  assert.equal(record.options.env.DBUS_SESSION_BUS_ADDRESS,socket);
  assert.equal(record.options.env.CHROME_DESKTOP,'owned-real-install-entry.desktop','preserve parent desktop-entry metadata');
  for(const key of ['LD_LIBRARY_PATH','GSETTINGS_SCHEMA_DIR','XDG_DATA_DIRS']) assert.ok(record.options.env[key]);
  for(const key of ['DEX_AI_BASE','FAKE_PROVIDER_SECRET','NODE_OPTIONS']) assert.ok(!(key in record.options.env));

  stops[3](); // Canceled before the daemon even has a packet.
  record.stdout.write('ready\n');
  await flush();
  assert.deepEqual(starts,[1]);
  assert.deepEqual(record.packets,[{kind:'due',body:'Owned note 1 & --literal',ticket:1}]);
  record.stdout.write('1:1\n');
  await flush();
  assert.deepEqual(starts,[1,2]);
  assert.deepEqual(completion,[[1,true]]);
  record.stdout.write('2:0\n');
  await flush();
  assert.deepEqual(starts,[1,2,3]);
  assert.deepEqual(completion,[[1,true],[2,false]]);
  assert.equal(children.length,1,'normal success and refusal keep the original OS sender');
  assert.deepEqual(record.kills,[]);
  assert.deepEqual(removed,[]);
  assert.equal(timers.size,1);

  [...timers][0].run(); // A genuine missing result, not an ordinary refusal.
  record.stdout.write('3:1\n'); // Cannot revive a timed-out transport.
  await flush();
  assert.deepEqual(completion,[[1,true],[2,false],[3,false]]);
  assert.deepEqual(record.kills,['SIGKILL']);
  assert.deepEqual(removed,[home]);
  assert.equal(children.length,2,'restart only after the previous process closes');
  const newChild=children[1];
  newChild.stdout.write('ready\n');
  await flush();
  assert.deepEqual(starts,[1,2,3,5]);
  assert.equal(newChild.packets[0].ticket,4);
  stops[4](); // No ack write for canceled work, but let the same sender finish.
  newChild.stdout.write('4:1\n');
  await flush();
  assert.deepEqual(starts,[1,2,3,5,6]);
  assert.deepEqual(newChild.kills,[]);
  newChild.stdout.write('5:1\n');
  await flush();
  assert.deepEqual(completion,[[1,true],[2,false],[3,false],[6,true]]);
  assert.equal(timers.size,0,'quiescent broker has no poll or watchdog timer');
  assert.equal(children.length,2);

  let wait=false, resumed=0;
  app.quit=()=>{ assert.equal(removed.length,2,'temp cleanup completes before resuming host quit'); resumed++; };
  app.emit('will-quit',{preventDefault(){wait=true;}});
  assert.equal(wait,true);
  assert.equal(resumed,0);
  assert.equal(post(()=>assert.fail('quit rejects new work'),()=>{}),null);
  await flush();
  assert.equal(children.length,2);
  assert.deepEqual(newChild.kills,[],'healthy idle broker exits normally through stdin EOF');
  assert.deepEqual(removed,[home,path.join(temp,'dexerion-notification-000002')]);
  assert.equal(timers.size,0);
  assert.equal(resumed,1);
});

test('the private reminder broker only accepts its exact worker mode and validates each native reply', async () => {
  const {runWorker,workerRequested}=require(path.join(main,'linux-task-notification.js'));
  const {EventEmitter}=require('node:events');
  const {Readable}=require('node:stream');
  const home='/owned-fixture/tmp/dexerion-notification-abc123';
  const flag='--dexerion-task-notification-worker';
  const argv=['/owned-fixture/electron','/owned-fixture/app','--user-data-dir='+home,flag];
  const env={DEXERION_TASK_NOTIFICATION_HOME:home};
  assert.equal(workerRequested(argv,env,'linux'),true);
  assert.equal(workerRequested(argv,env,'win32'),false);
  assert.equal(workerRequested(argv,{},'linux'),false);
  assert.equal(workerRequested(argv,{DEXERION_TASK_NOTIFICATION_HOME:'/owned-fixture/live-profile'},'linux'),false);
  assert.equal(workerRequested(argv.slice(0,2).concat(flag),env,'linux'),false);
  const line=(ticket,kind,body)=>JSON.stringify({ticket,kind,body})+'\n';
  for(const [name,raw,wanted,exit,expected] of [
    ['two replies',line(1,'pre','Owned & literal task')+line(2,'due','Refused'),['ready\n','1:1\n','2:0\n'],0,2],
    ['repeated ticket',line(1,'due','Owned')+line(1,'due','No duplicate'),['ready\n','1:1\n'],1,1],
    ['malformed','{\n',['ready\n'],1,0],
    ['oversized','z'.repeat(2049)+'\n',['ready\n'],1,0],
  ]) {
    const created=[], writes=[], exits=[];
    let ready=false;
    const app={setPath:(key,value)=>{assert.equal(key,'userData');assert.equal(value,home);},
      setName:value=>assert.equal(value,'Dexerion'),disableHardwareAcceleration(){},
      whenReady:async()=>{ready=true;},exit:code=>exits.push(code)};
    const Native=class extends EventEmitter {
      constructor(notice){super();assert.equal(ready,true);created.push(notice);this.body=notice.body;}
      show(){this.emit(this.body==='Refused'?'failed':'show');this.emit('failed');}
    };
    const bytes=Buffer.from(raw);
    await runWorker(app,Native,{env,input:Readable.from([bytes.subarray(0,7),bytes.subarray(7)]),
      output:{write(value,finish){writes.push(value);finish();}}});
    assert.deepEqual(exits,[exit],name);
    assert.deepEqual(writes,wanted,name);
    assert.equal(created.length,expected,name);
    if(expected===2) assert.deepEqual(created,[{title:'Dexerion Tasks — due in 30 minutes',body:'Owned & literal task'},
      {title:'Dexerion Tasks — due now',body:'Refused'}]);
  }
});

test('a second will-quit owner is never bypassed by broker cleanup', async () => {
  const { createNotifier }=require(path.join(main,'linux-task-notification.js'));
  const { EventEmitter }=require('node:events');
  const { PassThrough }=require('node:stream');
  const app=new EventEmitter(), child=new EventEmitter(), removed=[];
  const home='/owned-fixture/temp/dexerion-notification-123abc';
  app.isPackaged=false;
  app.getAppPath=()=>'/owned-fixture/code/build';
  app.quit=()=>assert.fail('the updater owns the next quit');
  child.stdin=new PassThrough();
  child.stdout=new PassThrough();
  child.stdin.resume();
  child.stdin.on('end',()=>{child.stdout.end();child.emit('close',0);});
  child.kill=()=>assert.fail('idle broker can exit cleanly');
  const post=createNotifier({app, executable:'/owned-fixture/electron', temp:'/owned-fixture/temp', env:{},
    makeTemp:async()=>home,remove:async dir=>removed.push(dir),launch(executable,args,opts){
      assert.equal(executable,'/owned-fixture/electron');
      assert.deepEqual(args,['/owned-fixture/code/build','--user-data-dir='+home,'--dexerion-task-notification-worker']);
      assert.equal(opts.shell,false);
      assert.ok(!Object.hasOwn(opts.env,'CHROME_DESKTOP'),'do not invent a desktop entry');
      return child;
    }});
  let blocked=0;
  app.on('will-quit',ev=>ev.preventDefault());
  post(()=>({kind:'due',body:'Owned task'}),()=>{});
  const flush=async()=>{for(let i=0;i<3;i++) await new Promise(resolve=>setImmediate(resolve));};
  await flush();
  child.stdout.write('ready\n');
  await flush();
  child.stdout.write('1:1\n');
  await flush();
  app.emit('will-quit',{preventDefault(){blocked++;}});
  await flush();
  assert.equal(blocked,1,'only the other owner asked to delay quit');
  assert.deepEqual(removed,[home]);
});

test('the source reminder worker entry stays before normal app startup and routing', () => {
  const {workerRequested}=require(path.join(main,'linux-task-notification.js'));
  const source=fs.readFileSync(path.join(main,'../../main.js'),'utf8');
  const home='/owned-fixture/dexerion-notification-123abc';
  const args=['/owned-fixture/electron','/owned-fixture/code/build','--user-data-dir='+home,'--dexerion-task-notification-worker'];
  const env={DEXERION_TASK_NOTIFICATION_HOME:home};
  for(const childEnv of [env,{}]) {
    const calls=[], app={exit:code=>calls.push(code)}, Notification=function(){};
    vm.runInNewContext('(function(){\n'+source+'\n})()',{
      process:{platform:'linux',argv:args,env:childEnv},
      require(name) {
        if(name==='electron') return {app,Notification};
        if(name==='path') return path;
        if(name==='./src/main/linux-task-notification') return {
          workerRequested:()=>workerRequested(args,childEnv,'linux'),
          runWorker:(owner,notify)=>{calls.push('worker');assert.equal(owner,app);assert.equal(notify,Notification);},
        };
        assert.fail('worker reached normal main entry: '+name);
      },
    });
    assert.deepEqual(calls,childEnv===env?['worker']:[1]);
  }
});

test('refused and unacknowledged OS task notices never save a flag before a bounded, successful retry', () => {
  for (const cause of ['throw', 'async fail', 'no acknowledgement']) {
    let tries = 0, stale;
    const f = reminderFixture({
      one: {tasks:[reminderRow(1000,{title:'Retry me'})]},
      peer:{tasks:[reminderRow(1000,{title:'The peer'})]},
    }, {notify(notice, events) {
      if (notice.body === 'The peer' || ++tries > 1) { events.accept(); return; }
      stale = events;
      if (cause === 'throw') throw Error('Owned synthetic OS refusal');
      if (cause === 'async fail') events.enqueue(events.fail, 5000);
    }});
    f.advanceTo(5000);
    assert.deepEqual(f.notifications.map(n=>n.body),['The peer']);
    assert.deepEqual(f.saves,['peer']);
    assert.equal(f.store.get('one').tasks[0].remindedDue,false,cause);
    f.advanceTo(95000);
    assert.equal(f.attempts.filter(n=>n.body==='Retry me').length,1,'no early retry: '+cause);
    f.advanceTo(155000);
    assert.deepEqual(f.notifications.map(n=>n.body),['The peer','Retry me']);
    assert.deepEqual(f.saves,['peer','one']);
    assert.equal(f.written.get('one')[0].remindedDue,true);
    stale.fail(); // a superseded OS callback cannot change the successful flag
    f.advanceTo(800000);
    assert.deepEqual(f.saves,['peer','one']);
    const restarted = reminderFixture({one:{tasks:f.written.get('one')},peer:{tasks:f.written.get('peer')}});
    restarted.advanceTo(400000);
    assert.deepEqual(restarted.attempts,[]);
  }
});

test('an async OS acknowledgement follows the current task and retries persistence but not the displayed notice', () => {
  let allowWrite = false, events;
  const f = reminderFixture({one:{tasks:[reminderRow(1000)]}}, {
    notify(_notice, callbacks) { events=callbacks; },
    persist() { return allowWrite; },
  });
  f.advanceTo(5000);
  f.store.get('one').tasks = [reminderRow(1000,{notes:'Newer edit'})];
  f.taskChanged('one');
  f.advanceTo(20000);
  events.accept();
  assert.deepEqual(f.saves,[]);
  assert.equal(f.store.get('one').tasks[0].remindedDue,false);
  f.advanceTo(95000);
  assert.equal(f.attempts.length,1);
  allowWrite=true;
  f.shiftWall(-25*60*60*1000);
  f.advanceTo(450000);
  assert.equal(f.written.get('one')[0].notes,'Newer edit','a previously accepted receipt survives a later correction');
  assert.equal(f.written.get('one')[0].remindedDue,true);
  assert.equal(f.attempts.length,1,'a save retry must not show the reminder again');
});

test('a delayed acceptance cannot mutate a changed deadline or a removed account', () => {
  for(const remove of [false,true]) {
    let events;
    const f=reminderFixture({one:{tasks:[reminderRow(1000)]}}, {
      notify(_notice,callbacks) { events=callbacks; },
    });
    f.advanceTo(5000);
    if (remove) f.store.delete('one');
    else f.store.get('one').tasks = [reminderRow(900000)];
    events.accept();
    f.advanceTo(35000);
    assert.equal(f.attempts.length,1);
    assert.deepEqual(f.saves,[]);
    if(!remove) assert.equal(f.store.get('one').tasks[0].remindedDue,false);
  }
});

test('rollback prevents a stale in-flight pre or due receipt from settling the corrected deadline', () => {
  for (const kind of ['pre','due']) for (const when of [15000,185000]) {
    let stale;
    const pre=kind==='pre', row=reminderRow(pre?900000:1000,{remindedPre:!pre});
    const f=reminderFixture({one:{tasks:[row]}},{
      notify(_notice, callbacks) {
        if (!stale) stale=callbacks;
        else callbacks.accept();
      },
    });
    f.advanceTo(5000);
    assert.equal(f.attempts.length,1);
    f.shiftWall(-25*60*60*1000);
    f.advanceTo(when);
    stale.accept();
    const field=pre?'remindedPre':'remindedDue';
    assert.equal(f.store.get('one').tasks[0][field],false,kind+' at '+when);
    assert.deepEqual(f.saves,[]);
    f.shiftWall(25*60*60*1000);
    f.taskChanged('one');
    f.advanceTo(420000);
    assert.equal(f.attempts.length,2);
    assert.deepEqual(f.saves,['one']);
    assert.equal(f.written.get('one')[0][field],true);
  }
});

test('multiple synchronous acknowledgements commit one task-only snapshot for their account', () => {
  const f = reminderFixture({one:{tasks:[reminderRow(1000),reminderRow(1000,{id:'different',title:'Second'})]}});
  f.advanceTo(5000);
  assert.deepEqual(f.notifications.map(n=>n.body),['Owned local task','Second']);
  assert.deepEqual(f.saves,['one']);
  assert.deepEqual(f.written.get('one').map(row=>row.remindedDue),[true,true]);
});

test('a pre-notice already missed at boot does not keep a fast timer after Due is delivered once', () => {
  const f = reminderFixture({ local: { tasks: [reminderRow(4000, { remindedPre: false })] } });
  f.advanceTo(5000);
  assert.deepEqual(f.notifications, [{ title: 'Dexerion Tasks — due now', body: 'Owned local task', at: 5000 }]);
  assert.equal(f.store.get('local').tasks[0].remindedDue, true);
  assert.equal(f.store.get('local').tasks[0].remindedPre, false);
  assert.deepEqual(f.pending(), [300000]);
  f.advanceTo(40000);
  assert.deepEqual(f.pending(), [265000]);
  f.advanceTo(305000);
  assert.deepEqual(f.pending(), [300000]);
  assert.equal(f.notifications.length, 1);
  assert.deepEqual(f.saves, ['local']);
  assert.equal(f.store.get('local').tasks[0].remindedPre, false);
});

test('an already delivered Due flag stays idle when its pre-notice has expired, including at the deadline', () => {
  for (const due of [-1800000, 5000]) {
    const f = reminderFixture({ local: { tasks: [reminderRow(due, { remindedDue: true, remindedPre: false })] } });
    f.advanceTo(5000);
    assert.deepEqual(f.pending(), [300000]);
    f.advanceTo(305000);
    assert.deepEqual(f.pending(), [300000]);
    assert.deepEqual(f.notifications, []);
    assert.deepEqual(f.saves, []);
    assert.equal(f.store.get('local').tasks[0].remindedPre, false);
  }
});

test('a still-eligible pre-notice remains pending before due even with a restored Due flag', () => {
  // Models the same persistent flags viewed after the local clock moved
  // before the deadline; never change the actual system clock for this test.
  const row = reminderRow(90000, { remindedDue: true, remindedPre: false });
  const { OPTIMIZED } = require(path.join(main, 'debloat-budgets.js'));
  assert.equal(tasks.reminderHeartbeatMs([row], row.dueMs, OPTIMIZED), 300000);
  assert.equal(tasks.reminderHeartbeatMs([row], row.dueMs - 1000, OPTIMIZED), 30000);
  const f = reminderFixture({ local: { tasks: [row] } });
  f.advanceTo(5000);
  assert.deepEqual(f.notifications, [{ title: 'Dexerion Tasks — due in 30 minutes', body: 'Owned local task', at: 5000 }]);
  assert.equal(f.store.get('local').tasks[0].remindedPre, true);
  assert.equal(f.store.get('local').tasks[0].remindedDue, true);
  assert.deepEqual(f.pending(), [300000]);
  f.advanceTo(305000);
  assert.equal(f.notifications.length, 1);
  assert.deepEqual(f.saves, ['local']);
});


test('device-local Task batches reject reversed and contradictory slash qualifiers', async () => {
  const next = ' and add another task called Send notes due 2032-05-04 at 19:00';
  for (const label of [
    'Seattle / PT', '(Seattle / P.T.)', 'local time / PT', 'PT / local time',
    'Seattle / Pacific Time', '(device time / ET)', 'Toronto time / ET',
  ]) {
    const text = 'Add a task due 2032-05-03 at 09:30 '+label+' called Review handoff'+next;
    const parsed = batch.parseBatch(text);
    assert.deepEqual(parsed, {nonLocalZone:true}, label);
    const reply = await batch.executeBatch({batch:parsed, live:()=>true,
      confirm:()=>assert.fail(label), tasks:()=>assert.fail(label)});
    assert.match(reply.text, /timezone.*Nothing was added/i);
  }
});


test('a direct single-task command preserves literal titles and refuses dependencies', () => {
  const {parseNativeIntent,runNativeIntent}=require(path.join(main,'dexi-native-intents.js'));
  const date='2032-05-03', next=' due '+date+' at 09:30';
  const command=parseNativeIntent('Add a task called Inspect the pump pending county clearance'+next);
  assert.match(runNativeIntent(command,{tasks:()=>assert.fail('unsupported schedule cannot write')}),/Nothing was added/);
  for(const [raw,title] of [['“Proceed after supervisor approval”','Proceed after supervisor approval'],
    ['Review the procedures provided by Mia','Review the procedures provided by Mia']]){
    assert.deepEqual(parseNativeIntent('Add a task called '+raw+next),{kind:'tasks',action:'add',input:{title,date,time:'09:30'}});
  }
});

// Exercise main-process append, sidebar preview/submit and the disk-backed
// Tasks adapter together. Only the window, chat notifications and AI status
// are stand-ins. Advance the fake clock between the two IPC calls.
function offlineSidebar(t, approve = () => false) {
  const zone = process.env.TZ;
  process.env.TZ = 'Australia/Sydney';
  t.after(() => { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; });
  t.mock.timers.enable({apis:['Date'], now:Date.parse('2032-12-31T23:59:59+11:00')});
  const {profile, dexiTasks, calls} = fixture(t);
  const load = createRequire(path.join(main, 'browser.js'));
  const pomodoro = load('./pomodoro').createPomodoro({profile, onChange() {}});
  t.after(() => pomodoro.reset());
  const chat = {id:'A', messages:[]}, A = {chats:[chat]};
  const st = {accountId:'personal'}, frame = {url:'file:///fixture-shell'};
  const event = {senderFrame:frame, sender:{mainFrame:frame, isDestroyed:()=>false}};
  const ipc = new Map(), directSidebarActions = load('./dexi-direct-sidebar');
  const offers = [];
  const deps = {
    askSkill:async (_st, _skill, {copy}) => {
      offers.push(copy.desc);
      return {allow:await approve()};
    },
    require:load, ipcMain:{handle:(name, fn)=>ipc.set(name, fn)},
    Aof:()=>({st,A}), aiUiPrefs:()=>({}), saveAcc() {}, broadcastChats() {},
    needChrome:()=>({st,shell:true}), isTabReadShell:()=>true, nativeShellUrl:frame.url,
    accData:()=>A, getAccountMeta:id=>id===st.accountId, ai:{status:()=>({hasKey:false})},
    naturalNative:load('./dexi-natural-request'), directSidebarActions,
    directSidebar:directSidebarActions.createDirectSidebar({hasAccount:()=>true}),
    nativeTaskBatch:load('./dexi-task-batch'), directHistory:load('./dexi-history-action'),
    directFocus:load('./dexi-focus-session'), pomodoro, dexiTasks,
    dexiPomodoro:load('./pomodoro').createDexiPomodoro(pomodoro),
  };
  function section(start, end) {
    const i = browser.indexOf(start), j = browser.indexOf(end, i);
    assert.ok(i >= 0 && j > i);
    return browser.slice(i,j);
  }
  vm.compileFunction([
    section('  function chatFor(', '  function broadcastChats('),
    section("  ipcMain.handle('dex:ai-chat-append'", '  // Dedicated report generation'),
    section('  const nativePreviews =', '  // Streams the reply as'),
  ].join('\n'), Object.keys(deps))(...Object.values(deps));
  const invoke = args => ipc.get('dex:ai-native-action')(event,args);
  async function submit(text) {
    const preview = await invoke({text, preview:true, conversation:true});
    assert.equal(preview.accountId, st.accountId);
    const saved = ipc.get('dex:ai-chat-append')(event,{id:chat.id,
      message:{role:'user', model:'dexi-local', text, createdAt:1}});
    const message = saved.messages.at(-1);
    assert.equal(message.createdAt, Date.now());
    return {message, run:(extra={})=>invoke({...preview, text, preview:false, chatId:chat.id,
      messageId:message.id, reqId:'req', createdAt:1, ...extra})};
  }
  return {submit, pomodoro, calls, offers, profile, messages:chat.messages, read:()=>profile.loadAccountData(st.accountId).tasks};
}

const offlineAdd = 'Add a task to pack reeds tomorrow at 09:00 high priority';
for (const [label, at, day, offset] of [
  ['same day','2032-12-31T15:00:00+11:00','2033-01-01','+11:00'],
  ['year rollover','2032-12-31T23:59:59+11:00','2033-01-01','+11:00'],
  ['fresh after midnight','2033-01-01T00:00:01+11:00','2033-01-02','+11:00'],
  ['spring forward','2026-10-03T23:59:59+10:00','2026-10-04','+11:00'],
  ['fall back','2026-04-04T23:59:59+11:00','2026-04-05','+10:00'],
]) test('offline task uses the Sydney message calendar at '+label, async t => {
  const f = offlineSidebar(t);
  t.mock.timers.setTime(Date.parse(at));
  const request = await f.submit(offlineAdd);
  t.mock.timers.tick(2000);
  const result = await request.run();
  assert.equal(result.text, 'Added **pack reeds** to your tasks for '+day+' at 09:00.');
  assert.equal((await request.run()).ok, false);
  const rows = f.read();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].dueMs, Date.parse(day+'T09:00:00'+offset));
  assert.equal(rows[0].priority, 'high');
  assert.equal(rows[0].createdAt, Date.now());
  assert.deepEqual(f.calls.filter(c=>c.channel==='dex:tasks-updated').map(c=>c.list), [rows]);
});

for (const [when, due] of [
  ['today at 23:59','2032-12-31T23:59:00+11:00'],
  ['tomorrow at 00:00','2033-01-01T00:00:00+11:00'],
  ['2033-01-08 at 17:00','2033-01-08T17:00:00+11:00'],
]) test('offline task keeps its deadline across midnight for '+when, async t => {
  const f = offlineSidebar(t);
  const request = await f.submit('Add a task to pack reeds '+when);
  t.mock.timers.tick(2000);
  assert.equal((await request.run()).ok, true);
  const [row] = f.read();
  assert.equal(row.dueMs, Date.parse(due));
  assert.equal(tasks.reminderKind(row, Date.now()), when.startsWith('2033') ? null : 'due');
});

test('offline task rejects invalid, expired, displaced and out-of-scope messages', async t => {
  const f = offlineSidebar(t);
  for (const stamp of [undefined, NaN, Date.now()+1, Date.now()-120001, String(Date.now()), Date.now()-0.5]) {
    const request = await f.submit(offlineAdd);
    request.message.createdAt = stamp;
    assert.equal((await request.run()).ok, false, String(stamp));
  }
  const displaced = await f.submit(offlineAdd);
  const latest = await f.submit(offlineAdd);
  assert.equal((await displaced.run()).ok, false);
  for (const extra of [{accountId:'work'}, {chatId:'B'}, {text:offlineAdd.replace('09','10')}])
    assert.equal((await latest.run(extra)).ok, false);
  t.mock.timers.tick(120001);
  assert.equal((await latest.run()).ok, false);
  assert.deepEqual(f.read(), []);
  assert.deepEqual(f.calls, []);
});

test('offline non-action, ambiguous titles and one-off Focus remain independent', async t => {
  const f = offlineSidebar(t);
  assert.equal((await (await f.submit("Don't "+offlineAdd)).run()).text, 'No task was added.');
  assert.deepEqual(f.read(), []);
  for (let i=0; i<2; i++) await (await f.submit(offlineAdd)).run();
  const rows = f.read();
  assert.equal(rows.length, 2);
  assert.match((await (await f.submit('Complete task pack reeds')).run()).text, /More than one task/);
  assert.deepEqual(f.read(), rows);
  const saved = f.pomodoro.savedConfig();
  const request = await f.submit('Start Focus Timer for 40 minutes work and 10 minutes break, play rain and block video.test');
  t.mock.timers.tick(2000);
  assert.equal((await request.run()).ok, true);
  const p = f.pomodoro.state();
  assert.deepEqual([p.phase,p.running,p.workMin,p.breakMin,p.sound,p.blocklist],
    ['work',true,40,10,'rain',[...saved.blocklist,'video.test']]);
  assert.deepEqual(f.pomodoro.savedConfig(), saved);
  assert.deepEqual(f.read(), rows);
});

const offlineBatch = 'Add a task to pack reeds tomorrow at 09:00, and add another task to pack music today at 23:59.';
for (const [at, tomorrow, offset] of [
  ['2032-12-31T23:59:59+11:00','2033-01-01','+11:00'],
  ['2033-01-01T00:00:01+11:00','2033-01-02','+11:00'],
  ['2026-10-03T23:59:59+10:00','2026-10-04','+11:00'],
  ['2026-04-04T23:59:59+11:00','2026-04-05','+10:00'],
]) test('offline batch offers and saves the Sydney message dates at '+at, async t => {
  let before;
  const f = offlineSidebar(t, () => {
    before = [f.read(), f.calls.length];
    t.mock.timers.tick(30000);
    return true;
  });
  t.mock.timers.setTime(Date.parse(at));
  const request = await f.submit(offlineBatch);
  t.mock.timers.tick(2000);
  const result = await request.run();
  const today = at.slice(0,10);
  const rows = f.read();
  assert.deepEqual(before, [[],0]);
  assert.deepEqual([f.offers, rows.map(r=>[r.title,r.dueMs])], [
    ['1. pack reeds · '+tomorrow+' at 09:00  •  2. pack music · '+today+' at 23:59'],
    [['pack reeds', Date.parse(tomorrow+'T09:00:00'+offset)],
     ['pack music', Date.parse(today+'T23:59:00'+at.slice(-6))]],
  ]);
  assert.match(result.text, /Added 2 tasks/);
  assert.ok(rows.every(r=>r.createdAt===Date.now()));
  assert.equal(tasks.reminderKind(rows[1],Date.now()), today==='2033-01-01' ? null : 'due');
  assert.equal((await request.run()).ok,false);
  assert.equal(f.offers.length,1);
  assert.deepEqual(f.read(), rows);
});

test('offline batch rejects invalid, stale and displaced requests before offering', async t => {
  const f = offlineSidebar(t);
  for (const stamp of [undefined, NaN, Date.now()+1, Date.now()-120001, String(Date.now()), Date.now()-0.5]) {
    const request = await f.submit(offlineBatch);
    request.message.createdAt = stamp;
    assert.equal((await request.run()).ok,false,String(stamp));
  }
  const displaced = await f.submit(offlineBatch);
  const latest = await f.submit(offlineBatch);
  assert.equal((await displaced.run()).ok,false);
  for (const extra of [{accountId:'work'}, {chatId:'B'}, {text:offlineBatch.replace('09','10')}])
    assert.equal((await latest.run(extra)).ok,false);
  t.mock.timers.tick(120001);
  assert.equal((await latest.run()).ok,false);
  assert.deepEqual(f.offers,[]);
  assert.deepEqual(f.read(),[]);
  assert.deepEqual(f.calls,[]);
});

for (const outcome of ['decline','expire','replace','restamp','save failure'])
  test('offline batch cannot claim a write after '+outcome, async t => {
    const f = offlineSidebar(t, async () => {
      if (outcome==='expire') t.mock.timers.tick(120001);
      if (outcome==='replace') await f.submit(offlineBatch);
      if (outcome==='restamp') request.message.createdAt = Date.now();
      if (outcome==='save failure') f.profile.saveTasks = () => false;
      return outcome!=='decline';
    });
    const request = await f.submit(offlineBatch);
    t.mock.timers.tick(2000);
    const result = await request.run();
    if (outcome==='decline') assert.equal(result.text,'No tasks were added.');
    else if (outcome==='save failure') assert.equal(result.ok,false);
    else assert.equal(result.cancelled,true);
    assert.equal((await request.run()).ok,false);
    assert.deepEqual(f.offers,['1. pack reeds · 2033-01-01 at 09:00  •  2. pack music · 2032-12-31 at 23:59']);
    assert.deepEqual(f.read(),[]);
    assert.deepEqual(f.calls,[]);
  });

test('offline batch keeps the original draft calendar and literal dates on follow-up', async t => {
  const f = offlineSidebar(t, () => true);
  f.messages.push({role:'user',text:offlineBatch.replace('today','2033-01-08'),createdAt:Date.now()},
    {role:'model',text:'Two tasks proposed'});
  t.mock.timers.tick(2000);
  const request = await f.submit(followup);
  assert.equal((await request.run()).ok,true);
  assert.deepEqual(f.offers,['1. pack reeds · 2033-01-01 at 09:00  •  2. pack music · 2033-01-08 at 23:59']);
  assert.deepEqual(f.read().map(r=>r.dueMs),[Date.parse('2033-01-01T09:00:00+11:00'),Date.parse('2033-01-08T23:59:00+11:00')]);
});

for (const [at, valid] of [['2026-10-02',true],['2026-10-03',false]])
  test('offline batch validates the requested Sydney spring gap against '+at, async t => {
    const f = offlineSidebar(t, () => true);
    t.mock.timers.setTime(Date.parse(at+'T23:59:59+10:00'));
    const request = await f.submit(offlineBatch.replace('09:00','02:30').replace('today','2026-10-08'));
    t.mock.timers.tick(2000);
    const result = await request.run();
    if (valid) {
      assert.deepEqual(f.offers,['1. pack reeds · 2026-10-03 at 02:30  •  2. pack music · 2026-10-08 at 23:59']);
      assert.deepEqual(f.read().map(r=>r.dueMs),[Date.parse('2026-10-03T02:30:00+10:00'),Date.parse('2026-10-08T23:59:00+11:00')]);
    } else {
      assert.match(result.text,/No tasks were added/);
      assert.deepEqual(f.offers,[]);
      assert.deepEqual(f.read(),[]);
    }
  });

test('offline batch never reports success for a short write result', async () => {
  await assert.rejects(batch.executeBatch({batch:batch.parseBatch(offlineBatch, Date.parse('2032-12-31T12:00Z')),
    live:()=>true, confirm:()=>true, tasks:()=>[{title:'pack reeds'}]}), /Could not verify/);
});
