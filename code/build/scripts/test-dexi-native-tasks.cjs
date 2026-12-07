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
  browser.indexOf('  // Reminder sweep: 30 minutes before due'));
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
