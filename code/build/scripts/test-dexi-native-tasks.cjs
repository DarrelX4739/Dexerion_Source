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


// Execute the real scheduler, including its first sweep and task-change rearm,
// with only timers, account access and notification delivery replaced.
function reminderFixture(accounts, { legacy = false, unreadable = [], notify, persist } = {}) {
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
  let now = start, wallOffset = 0;
  const enqueue = (fn, delay, interval = false) => {
    const token = { unref() {} };
    timers.set(token, { fn, at: now + delay, delay, interval });
    return token;
  };
  const { taskChanged } = vm.runInNewContext([
    source('  function ensureTasks(A)', '  function tasksPublic(accountId)'),
    source('  function taskChanged(accountId)', '  // Directly requested Dexi actions'),
    source('  // Reminder ', '  // ---------- snip tool'),
    '({ taskChanged });',
  ].join('\n'), {
    tasks, BUDGETS: OPTIMIZED, Date: { now: () => now + wallOffset },
    performance: { now: () => now - start },
    process: { env: legacy ? { DEX_TASK_HEARTBEAT: 'legacy' } : {} },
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
      constructor({ title, body }) { super(); this.notice = { title, body, at: now - start }; }
      show() {
        attempts.push(this.notice);
        const accept = () => {
          notifications.push(this.notice);
          this.emit('show');
        };
        if (notify) return notify(this.notice, { accept, fail: () => this.emit('failed'), enqueue });
        accept();
      }
    },
    setTimeout: enqueue,
    setInterval: (fn, delay) => enqueue(fn, delay, true),
    clearTimeout: token => timers.delete(token),
  });
  return {
    start, store, notifications, attempts, saves, written, broadcasts, taskChanged,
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
