'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createRequire } = require('node:module');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dex-account-profile-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = require.resolve('../../code/src/main/profile');
  const local = createRequire(file);
  const module = { exports: {} };
  new Function('require', 'module', '__dirname', fs.readFileSync(process.env.DEX_PROFILE_SOURCE || file, 'utf8'))(
    id => id === 'electron' ? { app: { getPath: () => root } } : local(id), module, path.dirname(file));
  const profile = new module.exports.ProfileStore();
  const accountDir = profile.accountDir('default');
  return { profile, root, accountDir, profileExports:module.exports, reopen: () => new module.exports.ProfileStore() };
}

const bookmark = { id: 'fixture-bookmark', title: 'Saved page', url: 'https://example.test/bookmark' };
const bookmarks = { roots: { bar: [bookmark], other: [] } };
const page = { title: 'Visited page', url: 'https://example.test/history' };

test('an unrelated autosave preserves account data after a one-off read error', t => {
  const { profile, accountDir } = fixture(t);
  fs.mkdirSync(accountDir, { recursive: true });
  const file = path.join(accountDir, 'bookmarks.json');
  const original = JSON.stringify(bookmarks) + '\n';
  fs.writeFileSync(file, original);
  const realRead = fs.readFileSync;
  let injected = false;
  const mock = t.mock.method(fs, 'readFileSync', (candidate, ...args) => {
    if (candidate === file && !injected) {
      injected = true;
      throw Object.assign(new Error('temporary test read error'), { code: 'EIO' });
    }
    return realRead(candidate, ...args);
  });
  const account = profile.loadAccountData('default');
  mock.mock.restore();
  assert.equal(injected, true);
  assert.deepEqual(account.bookmarks.roots.bar, []);
  account.history.push(page);

  // The browser's debounced account autosave writes all account stores.
  const saved = profile.saveAccountData('default', account);
  assert.equal(fs.readFileSync(file, 'utf8'), original);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(accountDir, 'history.json'), 'utf8')), [page]);
  assert.equal(saved, false);
  assert.match(profile.lastError, /Could not read bookmarks\.json/);
  assert.equal(fs.existsSync(file + '.tmp'), false);
  assert.equal(profile.saveAccountData('default', account), false, 'keep protecting the cached account snapshot');
  assert.equal(fs.readFileSync(file, 'utf8'), original);

  const reloaded = profile.loadAccountData('default');
  assert.deepEqual(reloaded.bookmarks, bookmarks);
  reloaded.bookmarks.roots.other.push(bookmark);
  assert.equal(profile.saveAccountData('default', reloaded), true);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).roots.other, [bookmark]);
});

test('default account seeding never overwrites a partially restored profile', t => {
  const { profile, root, accountDir } = fixture(t);
  fs.mkdirSync(accountDir, { recursive: true });
  // Missing account bookmarks can be restored from the legacy global copy.
  fs.writeFileSync(path.join(root, 'bookmarks.json'), JSON.stringify(bookmarks));
  fs.writeFileSync(path.join(root, 'history.json'), JSON.stringify([{ title: 'Old global history' }]));
  const existing = {
    'history.json': JSON.stringify([page]) + '\n',
    'chats.json': '[{"id":"restored-chat"}]  ',
    'tasks.json': '[{"id":"restored-task"}]\n',
    'memory.json': 'unreadable-file-bytes-are-not-migration-input',
  };
  for (const [name, raw] of Object.entries(existing)) fs.writeFileSync(path.join(accountDir, name), raw);

  for (let i = 0; i < 2; i++) {
    profile.load();
    for (const [name, raw] of Object.entries(existing)) {
      assert.equal(fs.readFileSync(path.join(accountDir, name), 'utf8'), raw, name);
    }
    const account = profile.loadAccountData('default');
    assert.deepEqual(account.bookmarks, bookmarks);
    assert.deepEqual(account.history, [page]);
    assert.deepEqual(account.chats, [{ id: 'restored-chat' }]);
    assert.deepEqual(account.tasks, [{ id: 'restored-task' }]);
    assert.deepEqual(account.memory, []);
  }
});

test('new profiles still seed legacy account data and write initially missing stores normally', t => {
  const { profile, root, accountDir } = fixture(t);
  fs.writeFileSync(path.join(root, 'bookmarks.json'), JSON.stringify(bookmarks));
  fs.writeFileSync(path.join(root, 'history.json'), JSON.stringify([page]));
  profile.load();
  const account = profile.loadAccountData('default');
  assert.deepEqual(account.bookmarks, bookmarks);
  assert.deepEqual(account.history, [page]);

  fs.unlinkSync(path.join(accountDir, 'tasks.json'));
  const reloaded = profile.loadAccountData('default');
  assert.deepEqual(reloaded.tasks, []);
  assert.equal(profile.saveAccountData('default', reloaded), true);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(accountDir, 'tasks.json'), 'utf8')), []);
});

test('direct Dexi writes also preserve a task file that could not be read', t => {
  const { profile, accountDir } = fixture(t);
  fs.mkdirSync(accountDir, { recursive: true });
  const file = path.join(accountDir, 'tasks.json');
  const corrupt = '[{"id":"partial-task"}';
  fs.writeFileSync(file, corrupt);
  const account = profile.loadAccountData('default');
  assert.deepEqual(account.tasks, []);
  assert.equal(profile.saveTasks('default', [{ id: 'new' }]), false);
  assert.equal(fs.readFileSync(file, 'utf8'), corrupt);

  fs.writeFileSync(file, '[]');
  assert.deepEqual(profile.loadAccountData('default').tasks, []);
  assert.equal(profile.saveTasks('default', [{ id: 'new' }]), true);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), [{ id: 'new' }]);
});

test('explicit website saves only replace a readable chats file after a successful flush', t => {
  const { profile, accountDir } = fixture(t);
  fs.mkdirSync(accountDir, { recursive: true });
  const chats = path.join(accountDir, 'chats.json');
  const history = path.join(accountDir,'history.json');
  const original = '[{"id":"first","messages":[]}]  ';
  fs.writeFileSync(chats, original);
  fs.writeFileSync(history,'[{"title":"leave me alone"}]\n');
  const account = profile.loadAccountData('default');
  account.chats[0].messages.push({artifact:{kind:'site',title:'Exact source',files:[{path:'index.html',content:'  <main>saved</main>\n'}]}});
  const flush = t.mock.method(fs, 'fsyncSync', () => { throw Object.assign(new Error('disk flush failed'),{code:'EIO'}); });
  assert.equal(profile.saveAccountChats('default',account.chats),false);
  flush.mock.restore();
  assert.equal(fs.readFileSync(chats,'utf8'),original);
  assert.ok(!fs.readdirSync(accountDir).some(name=>name.startsWith('chats.json.explicit-')));
  const realRename=fs.renameSync;
  const rename=t.mock.method(fs,'renameSync',(from,to)=>{
    if (to === chats) throw Object.assign(new Error('replace denied'),{code:'EACCES'});
    return realRename(from,to);
  });
  assert.equal(profile.saveAccountChats('default',account.chats),false);
  rename.mock.restore();
  assert.equal(fs.readFileSync(chats,'utf8'),original);
  assert.ok(!fs.readdirSync(accountDir).some(name=>name.startsWith('chats.json.explicit-')));
  assert.equal(profile.saveAccountChats('default',account.chats),true);
  assert.deepEqual(JSON.parse(fs.readFileSync(chats,'utf8')),account.chats);
  assert.equal(fs.readFileSync(history,'utf8'),'[{"title":"leave me alone"}]\n');
});

test('a corrupted chats file is preserved even if a Code save started with a previously sound cached account', t => {
  const {profile,accountDir}=fixture(t);
  fs.mkdirSync(accountDir,{recursive:true});
  const file=path.join(accountDir,'chats.json'), original='[{"id":"old"}]';
  fs.writeFileSync(file,original);
  const account=profile.loadAccountData('default');
  for (const raw of ['{"id":"wrong top-level shape"}', '[null]', '[{"id":"truncated"}']) {
    fs.writeFileSync(file,raw);
    assert.equal(profile.saveAccountChats('default',account.chats),false);
    assert.equal(profile.saveAccountData('default',account),false);
    assert.equal(fs.readFileSync(file,'utf8'),raw);
    assert.deepEqual(profile.loadAccountData('default').chats,[]);
    fs.writeFileSync(file,original);
    assert.deepEqual(profile.loadAccountData('default').chats,[{id:'old'}]);
  }
  assert.equal(profile.saveAccountChats('default',account.chats),true);
});

const namedAccount = { id: 'work', name: 'Work' };
const registry = JSON.stringify({ accounts: [namedAccount], defaultAccountId: namedAccount.id }) + '\n';
const namedWindow = { accountId: namedAccount.id, tabs: [page], activeIndex: 0 };
const session = JSON.stringify({ windows: [namedWindow] }) + '\n';

test('an unreadable registry never opens or rewrites its session, even during GPU migration', t => {
  const { profile, root } = fixture(t);
  const accounts = path.join(root, 'accounts.json'), tabs = path.join(root, 'tabs.json');
  fs.writeFileSync(accounts, registry);
  fs.writeFileSync(tabs, session);
  fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({ gpuMode: 'balanced' }));
  const read = fs.readFileSync;
  const fail = t.mock.method(fs, 'readFileSync', (file, ...args) => {
    if (file === accounts) throw Object.assign(new Error('temporarily offline'), { code: 'EIO' });
    return read(file, ...args);
  });
  profile.load();
  fail.mock.restore();
  assert.deepEqual(profile.data.tabs, { windows: [] });
  assert.equal(profile.data.defaultAccountId, 'default');
  assert.throws(() => profile.requireAccountRegistry(), /restart Dexerion/);
  profile.data.tabs.windows = [{ accountId: 'default', tabs: [] }];
  profile.data.settings.homepage = 'https://example.test/changed';
  assert.equal(profile.saveNow(), false);
  assert.match(profile.lastError, /accounts.json/);
  assert.equal(fs.readFileSync(accounts, 'utf8'), registry);
  assert.equal(fs.readFileSync(tabs, 'utf8'), session);
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'settings.json'))).homepage, 'https://example.test/changed');
  profile.load();
  assert.equal(profile.data.defaultAccountId, 'work');
  assert.doesNotThrow(() => profile.requireAccountRegistry());
  assert.deepEqual(profile.data.tabs.windows, [namedWindow]);
  assert.equal(profile.saveNow(), true, profile.lastError);
});

function focusMigrationFixture(t) {
  const f = fixture(t);
  const settings = path.join(f.root, 'settings.json');
  const focus = path.join(f.root, 'focus.json');
  const schedule = path.join(f.root, 'schedule.json');
  fs.writeFileSync(settings, '{"gpuMode":"balanced","homepage":"about:blank"}');
  fs.writeFileSync(path.join(f.root, 'accounts.json'), '{"accounts":[{"id":"default"}],"defaultAccountId":"default"}');
  fs.writeFileSync(path.join(f.root, 'tabs.json'), '{"windows":[]}');
  const preserved = {version:4,modes:[{id:'fixture-focus',name:'Study'}],config:{enabled:true},legacyValue:'keep'};
  const raw = JSON.stringify(preserved) + '\n';
  return { ...f, settings, focus, schedule, preserved, raw };
}

test('GPU migration preserves existing Focus bytes after a transient read failure', t => {
  for (const code of ['EIO', 'ENOENT']) {
    const {profile,reopen,focus,settings,raw,preserved,profileExports} = focusMigrationFixture(t);
    fs.writeFileSync(focus, raw);
    const read = fs.readFileSync;
    let faults = 0;
    const fail = t.mock.method(fs,'readFileSync',(file,...args)=>{
      if (file === focus && faults === 0) {
        faults++;
        throw Object.assign(new Error('Fixture Focus read failed'), {code});
      }
      return read(file,...args);
    });
    try { profile.load(); }
    finally { fail.mock.restore(); }
    assert.equal(faults, 1);
    assert.equal(profile.data.settings.gpuMode, 'adaptive');
    assert.equal(JSON.parse(read(settings,'utf8')).gpuMode, 'adaptive');
    assert.deepEqual(profile.data.focus, profileExports.DEFAULT_FOCUS);
    assert.equal(read(focus,'utf8'), raw, code);
    assert.equal(profile.saveNow(), false, 'Unrelated autosave must still preserve Focus');
    assert.equal(read(focus,'utf8'), raw, code);
    const fresh = reopen();
    fresh.load();
    assert.deepEqual(fresh.data.focus, preserved);
    assert.equal(fresh.saveNow(), true);
  }
});

test('GPU migration does not overwrite malformed existing Focus data', t => {
  for (const raw of ['{"modes":', '[]']) {
    const {profile,focus,schedule,settings,profileExports} = focusMigrationFixture(t);
    fs.writeFileSync(focus, raw);
    fs.writeFileSync(schedule, '{"modes":[{"id":"older-schedule"}]}');
    profile.load();
    assert.equal(JSON.parse(fs.readFileSync(settings,'utf8')).gpuMode, 'adaptive');
    assert.deepEqual(profile.data.focus, profileExports.DEFAULT_FOCUS);
    assert.equal(fs.readFileSync(focus,'utf8'), raw);
    assert.equal(profile.saveNow(), false);
    assert.equal(fs.readFileSync(focus,'utf8'), raw);
  }
});

test('GPU migration keeps readable Focus, legacy Schedule seeding and truly absent defaults', t => {
  for (const source of ['focus','schedule','missing']) {
    const {profile,focus,schedule,settings,raw,preserved,profileExports} = focusMigrationFixture(t);
    if (source !== 'missing') fs.writeFileSync(source === 'focus' ? focus : schedule, raw);
    profile.load();
    const expected = source === 'missing' ? profileExports.DEFAULT_FOCUS : preserved;
    assert.equal(JSON.parse(fs.readFileSync(settings,'utf8')).gpuMode, 'adaptive');
    assert.deepEqual(profile.data.focus, expected);
    assert.deepEqual(JSON.parse(fs.readFileSync(focus,'utf8')), expected);
    if (source === 'schedule') assert.equal(fs.readFileSync(schedule,'utf8'), raw);
    assert.equal(profile.saveNow(), true);
  }
});

test('GPU migration retries a transient legacy Schedule copy on the next load', t => {
  for (const retryOn of ['same','fresh']) {
    const {profile,reopen,focus,schedule,settings,raw,preserved,profileExports} = focusMigrationFixture(t);
    fs.writeFileSync(schedule, raw);
    const originalCopy = fs.copyFileSync;
    let copies = 0;
    const fail = t.mock.method(fs, 'copyFileSync', (source, target, ...args) => {
      if (source === schedule && target === focus && ++copies === 1) {
        throw Object.assign(new Error('Fixture Schedule copy failed'), {code:'EIO'});
      }
      return originalCopy(source, target, ...args);
    });
    try {
      profile.load();
      assert.equal(copies, 1);
      assert.equal(JSON.parse(fs.readFileSync(settings,'utf8')).gpuMode, 'adaptive');
      assert.deepEqual(profile.data.focus, profileExports.DEFAULT_FOCUS);
      assert.equal(fs.existsSync(focus), false, retryOn);
      assert.equal(profile.saveNow(), false);
      assert.equal(fs.existsSync(focus), false);
      assert.equal(fs.readFileSync(schedule,'utf8'), raw);

      const recovering = retryOn === 'same' ? profile : reopen();
      recovering.load();
      assert.equal(copies, 2);
      assert.deepEqual(recovering.data.focus, preserved);
      assert.equal(fs.readFileSync(focus,'utf8'), raw);
      assert.equal(recovering.saveNow(), true);
      assert.equal(fs.readFileSync(schedule,'utf8'), raw);
    } finally {
      fail.mock.restore();
    }
  }
});

test('partial and malformed session files survive autosave and load again after repair', t => {
  const { profile, root } = fixture(t);
  const tabs = path.join(root, 'tabs.json');
  fs.writeFileSync(path.join(root, 'accounts.json'), registry);
  for (const raw of ['{"windows":', '{"windows":null}', 'null']) {
    fs.writeFileSync(tabs, raw);
    profile.load();
    assert.deepEqual(profile.data.tabs.windows, []);
    profile.data.tabs.windows = [namedWindow];
    assert.equal(profile.saveNow(), false);
    assert.match(profile.lastError, /tabs.json/);
    assert.equal(fs.readFileSync(tabs, 'utf8'), raw);
  }
  fs.writeFileSync(tabs, session);
  profile.load();
  assert.deepEqual(profile.data.tabs.windows, [namedWindow]);
  assert.equal(profile.saveNow(), true);
});

test('a missing registry on a restored multi-profile session is not seeded over; legacy single-account sessions still migrate', t => {
  const { profile, root } = fixture(t);
  const accounts = path.join(root, 'accounts.json'), tabs = path.join(root, 'tabs.json');
  fs.writeFileSync(tabs, session);
  profile.load();
  assert.deepEqual(profile.data.tabs.windows, []);
  assert.equal(profile.saveNow(), false);
  assert.equal(fs.existsSync(accounts), false);
  assert.equal(fs.readFileSync(tabs, 'utf8'), session);
  fs.writeFileSync(accounts, 'null');
  profile.load();
  assert.deepEqual(profile.data.tabs.windows, []);
  assert.equal(profile.saveNow(), false);
  assert.equal(fs.readFileSync(accounts, 'utf8'), 'null');
  assert.equal(fs.readFileSync(tabs, 'utf8'), session);
  fs.unlinkSync(accounts);
  const legacyWindow = { tabs: [page] };
  fs.writeFileSync(tabs, JSON.stringify({ windows: [legacyWindow] }));
  profile.load();
  assert.deepEqual(profile.data.tabs.windows, [legacyWindow]);
  assert.equal(profile.saveNow(), true);
  assert.equal(JSON.parse(fs.readFileSync(accounts)).accounts[0].id, 'default');
});

for (const settings of [{}, { gpuMode: 'balanced' }, { restoreSession: false }]) {
  test('a failed session read cannot seed a missing registry ' + JSON.stringify(settings), t => {
    const { profile, root, reopen } = fixture(t);
    const tabs = path.join(root, 'tabs.json'), accounts = path.join(root, 'accounts.json');
    const prefs = path.join(root, 'settings.json');
    fs.writeFileSync(prefs, JSON.stringify(settings));
    fs.writeFileSync(tabs, session);
    const original = fs.readFileSync(tabs);
    const read = fs.readFileSync;
    let failed = false;
    const fault = t.mock.method(fs, 'readFileSync', (file, ...args) => {
      if (file === tabs && !failed) {
        failed = true;
        throw Object.assign(new Error('temporary session read error'), { code: 'EIO' });
      }
      return read(file, ...args);
    });
    profile.load();
    fault.mock.restore();
    assert.equal(failed, true);
    if (settings.gpuMode) assert.equal(JSON.parse(read(prefs)).gpuMode, 'adaptive');
    const unchanged = () => {
      assert.equal(fs.existsSync(accounts), false);
      assert.deepEqual(read(tabs), original);
    };
    unchanged();
    runReorderCheckpoint(profile, () => {});
    unchanged();
    assert.equal(profile.saveNow(), false);
    assert.match(profile.lastError, /accounts\.json/);
    assert.match(profile.lastError, /tabs\.json/);
    assert.throws(() => profile.requireAccountRegistry(), /restart Dexerion/);
    unchanged();

    // The next boot can read the named row but still cannot establish its owner.
    const retry = reopen();
    retry.load();
    assert.deepEqual(retry.data.tabs.windows, []);
    assert.equal(retry.saveNow(), false);
    unchanged();

    // Repairing the registry on disk must survive a final fallback quit save.
    fs.writeFileSync(accounts, registry);
    retry.save();
    assert.equal(read(accounts, 'utf8'), registry);
    assert.deepEqual(read(tabs), original);
    const repaired = reopen();
    repaired.load();
    assert.doesNotThrow(() => repaired.requireAccountRegistry());
    assert.equal(repaired.data.settings.restoreSession, settings.restoreSession !== false);
    assert.deepEqual(repaired.data.tabs.windows, [namedWindow]);
    assert.equal(repaired.saveNow(), true, repaired.lastError);
    assert.deepEqual(JSON.parse(read(tabs)).windows, [namedWindow]);
  });
}

test('a malformed session cannot establish legacy Personal ownership until repaired', t => {
  const { profile, root } = fixture(t);
  const tabs = path.join(root, 'tabs.json'), accounts = path.join(root, 'accounts.json');
  fs.writeFileSync(tabs, '{"windows":');
  profile.load();
  assert.equal(profile.saveNow(), false);
  assert.equal(fs.existsSync(accounts), false);
  assert.equal(fs.readFileSync(tabs, 'utf8'), '{"windows":');
  fs.writeFileSync(tabs, JSON.stringify({ windows: [{ tabs: [page] }] }));
  profile.load();
  assert.equal(profile.saveNow(), true, profile.lastError);
  assert.equal(JSON.parse(fs.readFileSync(accounts)).accounts[0].id, 'default');
});

test('truly absent tabs allow first run and an existing account registry', t => {
  const { profile, root, reopen } = fixture(t);
  profile.load();
  assert.equal(profile.saveNow(), true, profile.lastError);
  const accounts = path.join(root, 'accounts.json');
  assert.equal(JSON.parse(fs.readFileSync(accounts)).accounts[0].id, 'default');
  fs.unlinkSync(path.join(root, 'tabs.json'));
  fs.writeFileSync(accounts, registry);
  const existing = reopen();
  existing.load();
  assert.equal(existing.data.defaultAccountId, namedAccount.id);
  assert.equal(existing.saveNow(), true, existing.lastError);
});

test('malformed closed-tab store is not overwritten by dedicated or ordinary account writes', t=>{
  const {profile,accountDir}=fixture(t);
  fs.mkdirSync(accountDir,{recursive:true});
  const file=path.join(accountDir,'closed-tabs.json'), raw='{"unknown":"format"}';
  fs.writeFileSync(file,raw);
  const account=profile.loadAccountData('default');
  assert.deepEqual(account.closedTabs,[]);
  assert.equal(profile.saveClosedTabs('default',[]),false);
  assert.equal(profile.saveAccountData('default',account),false);
  assert.equal(fs.readFileSync(file,'utf8'),raw);
});

test('Reading List writes only readingList.json, preserving unknown fields and unrelated profile failures',t=>{
  const {profile,accountDir}=fixture(t);
  fs.mkdirSync(accountDir,{recursive:true});
  const file=path.join(accountDir,'readingList.json'),other=path.join(accountDir,'history.json');
  const row={id:'legacy',url:'https://example.test/old',read:true,title:'Old',extra:{icon:1}};
  fs.writeFileSync(file,JSON.stringify([row]));fs.writeFileSync(other,'parse failed');
  const account=profile.loadAccountData('default');
  assert.equal(profile.canReadReadingList('default'),true);
  assert.equal(profile.saveReadingList('default',[{...account.readingList[0],read:false}]),true);
  assert.deepEqual(JSON.parse(fs.readFileSync(file,'utf8')),[{...row,read:false}]);
  assert.equal(fs.readFileSync(other,'utf8'),'parse failed');
  assert.equal(fs.existsSync(path.join(accountDir,'bookmarks.json')),false);
  for (const original of ['broken JSON','{}','[null]','[{"id":"123","url":"data:text/html,test"}]']) {
    fs.writeFileSync(file,original);
    const data=profile.loadAccountData('default');
    assert.equal(profile.canReadReadingList('default'),false);
    assert.equal(profile.saveReadingList('default',[]),false);
    assert.equal(profile.saveAccountData('default',data),false);
    assert.equal(fs.readFileSync(file,'utf8'),original);
  }
});

function readingListIpcFixture(profile) {
  const source = fs.readFileSync(require.resolve('../../code/src/main/browser'), 'utf8');
  const cacheSource = source.match(/  function accData\(id\) \{[\s\S]*?(?=  function keywordsFor)/)?.[0];
  const ipcSource = source.match(/  ipcMain\.handle\('dex:reading-list',[\s\S]*?(?=  ipcMain\.handle\('dex:search-keywords',)/)?.[0];
  assert.ok(cacheSource && ipcSource);
  const cache = new Map(), registered = new Map();
  const ipcMain = {handle: (name, handler) => registered.set(name, handler)};
  const sourcePage = (event, name) => { assert.equal(name, 'reading'); return event; };
  const accountMeta = id => ['default', 'fixture-other'].includes(id) ? {id} : null;
  const parity = require('../../code/src/main/browser-parity');
  new Function('profile', 'accountCache', 'ipcMain', 'parityPage', 'getAccountMeta', 'parity',
    cacheSource + '\n' + ipcSource)(profile, cache, ipcMain, sourcePage, accountMeta, parity);
  const handle = registered.get('dex:reading-list');
  return {cache, handle, list: () => handle({accountId:'default'}, 'list')};
}

test('Reading List IPC repairs only its cached store after an authoritative valid same-account read', t => {
  const {profile, accountDir} = fixture(t);
  const sideDir = profile.accountDir('fixture-other');
  fs.mkdirSync(accountDir, {recursive:true});
  fs.mkdirSync(sideDir, {recursive:true});
  const file = path.join(accountDir, 'readingList.json');
  const otherFile = path.join(sideDir, 'readingList.json');
  const closedFile = path.join(accountDir, 'closed-tabs.json');
  const body = [{id:'owned-row', url:'https://reading.test/page', title:'Recovery field guide',
    read:false, unknown:{preserve:true}}];
  const healed = '\uFEFF' + JSON.stringify(body, null, 2) + '\n';
  fs.writeFileSync(file, '[{"id":"interrupted"');
  fs.writeFileSync(otherFile, 'broken side account');
  fs.writeFileSync(closedFile, 'broken closed tabs');
  fs.writeFileSync(path.join(accountDir, 'tasks.json'), '[{"id":"owned-task"}]');

  const {cache, handle, list} = readingListIpcFixture(profile);
  const failure = /Could not read your reading list\. It was not changed\./;
  assert.throws(list, failure);
  assert.equal(fs.readFileSync(file, 'utf8'), '[{"id":"interrupted"');
  assert.throws(() => handle({accountId:'fixture-other'}, 'list'), failure);
  const cachedAccount = cache.get('default'), cachedTasks = cachedAccount.tasks;
  assert.deepEqual(cachedTasks, [{id:'owned-task'}]);
  assert.equal(profile.canReadReadingList('default'), false);

  const unsupported = '[{"id":"unsupported","url":"data:text/html,not-a-web-page"}]';
  fs.writeFileSync(file, unsupported);
  assert.throws(list, failure);
  assert.equal(profile.saveReadingList('default', []), false);
  assert.equal(fs.readFileSync(file, 'utf8'), unsupported);
  fs.unlinkSync(file);
  assert.throws(list, failure);
  assert.equal(profile.saveReadingList('default', []), false);
  assert.equal(fs.existsSync(file), false, 'retry after a known error cannot seed a missing store');

  fs.writeFileSync(file, healed);
  const reads = [];
  const read = fs.readFileSync;
  let blockReading = true;
  const probe = t.mock.method(fs, 'readFileSync', (wanted, ...args) => {
    reads.push(wanted);
    if (wanted === file && blockReading) {
      throw Object.assign(new Error('owned temporary read failure'), {code:'EIO'});
    }
    return read(wanted, ...args);
  });
  assert.throws(() => handle({accountId:'default'}, 'toggle', body[0].id), failure);
  assert.throws(() => handle({accountId:'default'}, 'remove', body[0].id), failure);
  for (const denied of [
    {accountId:'default', private:true}, {accountId:'default', preview:true}, {accountId:'unknown'},
  ]) assert.throws(() => handle(denied, 'list'), /denied/);
  assert.deepEqual(reads, [], 'a mutation or disallowed view never attempts recovery');
  assert.throws(list, failure);
  assert.deepEqual(reads.splice(0), [file]);
  assert.equal(profile.canReadReadingList('default'), false);
  assert.equal(profile.saveReadingList('default', []), false);

  blockReading = false;
  // The fixture itself is an ordinary file; only its metadata answer is mocked.
  const lstat = fs.lstatSync;
  const nonFile = t.mock.method(fs, 'lstatSync', (wanted, ...args) =>
    wanted === file ? {isFile: () => false} : lstat(wanted, ...args));
  assert.throws(list, failure);
  assert.deepEqual(nonFile.mock.calls.map(call => call.arguments[0]), [file]);
  assert.deepEqual(reads, [], 'non-file metadata must not trigger a byte read');
  assert.equal(profile.canReadReadingList('default'), false, 'non-file metadata is not recovery');
  nonFile.mock.restore();

  assert.deepEqual(list(), body);
  assert.deepEqual(list(), body);
  assert.deepEqual(reads, [file], 'one scoped read recovers; a healthy cached list does not keep rereading');
  probe.mock.restore();
  assert.equal(cache.get('default'), cachedAccount);
  assert.equal(cachedAccount.tasks, cachedTasks);
  assert.equal(profile.canReadReadingList('default'), true);
  assert.equal(profile.canReadReadingList('fixture-other'), false);
  assert.equal(profile.canReadClosedTabs('default'), false);
  assert.equal(fs.readFileSync(file, 'utf8'), healed);
  assert.equal(fs.readFileSync(otherFile, 'utf8'), 'broken side account');
  assert.equal(fs.readFileSync(closedFile, 'utf8'), 'broken closed tabs');
});

test('Reading List normal first-time missing file remains a healthy empty view; repaired empty is valid too', t => {
  const {profile, accountDir} = fixture(t);
  fs.mkdirSync(accountDir, {recursive:true});
  const file = path.join(accountDir, 'readingList.json');
  const first = readingListIpcFixture(profile);
  assert.deepEqual(first.list(), []);
  assert.equal(profile.canReadReadingList('default'), true);
  assert.equal(fs.existsSync(file), false);
  fs.writeFileSync(file, 'partial');
  const broken = readingListIpcFixture(profile);
  assert.throws(broken.list, /Could not read your reading list/);
  fs.writeFileSync(file, '[]' + '\n');
  assert.deepEqual(broken.list(), []);
  assert.equal(profile.canReadReadingList('default'), true);
  assert.equal(fs.readFileSync(file, 'utf8'), '[]' + '\n');
});

test('SC Teal is the default only when no valid saved accent exists', t => {
  const { profile, root } = fixture(t);
  const settings = path.join(root, 'settings.json');
  profile.load();
  assert.equal(profile.data.settings.accent, '#1f6f6b');
  for (const [input, expected] of [[undefined, '#1f6f6b'], ['unrecognised', '#1f6f6b'],
    ['#35c4ff', '#35c4ff'], ['#bEA603', '#bea603']]) {
    fs.writeFileSync(settings, JSON.stringify({ theme: 'light', accent: input }));
    const reopened = fixture(t);
    fs.copyFileSync(settings, path.join(reopened.root, 'settings.json'));
    reopened.profile.load();
    assert.equal(reopened.profile.data.settings.theme, 'light');
    assert.equal(reopened.profile.data.settings.accent, expected);
  }
});

test('restore preference defaults on and writes settings only; explicit off survives a new profile load', t => {
  const { profile, root } = fixture(t);
  const settings = path.join(root, 'settings.json'), tabs = path.join(root, 'tabs.json');
  const priorTabs = '{"windows":[{"tabs":[{"url":"https://fixture.invalid/old"}]}]}\n';
  fs.writeFileSync(tabs, priorTabs);
  fs.writeFileSync(settings, '{"welcomeDaily":false,"customMarker":"leave alone"}');
  profile.load();
  assert.equal(profile.data.settings.restoreSession,true);
  assert.equal(profile.saveSessionRestorePreference('false'),false);
  assert.equal(profile.saveSessionRestorePreference(false),true);
  assert.deepEqual(JSON.parse(fs.readFileSync(settings,'utf8')), {
    welcomeDaily:false, customMarker:'leave alone', restoreSession:false,
  });
  assert.equal(fs.readFileSync(tabs,'utf8'),priorTabs);
  profile.load();
  assert.equal(profile.data.settings.restoreSession,false);
  assert.equal(profile.saveSessionRestorePreference(true),true);
  profile.load();
  assert.equal(profile.data.settings.restoreSession,true);
  assert.equal(fs.readFileSync(tabs,'utf8'),priorTabs);
});

test('a failed restore preference cannot overwrite invalid preferences or pretend to be applied', t => {
  const { profile, root } = fixture(t);
  assert.equal(profile.saveSessionRestorePreference(false),true);
  const file = path.join(root,'settings.json');
  for (const invalid of ['partial settings file', '[]', 'null']) {
    fs.writeFileSync(file,invalid);
    assert.equal(profile.saveSessionRestorePreference(true),false);
    assert.equal(profile.data.settings.restoreSession,false);
    assert.equal(fs.readFileSync(file,'utf8'),invalid);
  }
});

test('saving general settings commits one field at a time without touching unreadable tabs', t => {
  const { profile, root } = fixture(t);
  const settings = path.join(root,'settings.json'), tabs = path.join(root,'tabs.json');
  fs.writeFileSync(settings,'{"opaque":42,"showBookmarksBar":false}');
  fs.writeFileSync(tabs,'partial-unreadable-session');
  profile.load();
  assert.equal(profile.saveSettingsPatch({showBookmarksBar:true}),true);
  assert.equal(profile.saveSettingsPatch({searchEngine:'duckduckgo'}),true);
  assert.equal(fs.readFileSync(tabs,'utf8'),'partial-unreadable-session');
  assert.deepEqual(JSON.parse(fs.readFileSync(settings,'utf8')),{
    opaque:42,showBookmarksBar:true,searchEngine:'duckduckgo',
  });
  const rename=fs.renameSync;
  const mock=t.mock.method(fs,'renameSync',(from,to)=>{
    if(to===settings)throw new Error('mock filesystem refused atomic replacement');
    return rename(from,to);
  });
  assert.equal(profile.saveSettingsPatch({downloadDir:'/cannot-save'}),false);
  assert.notEqual(profile.data.settings.downloadDir,'/cannot-save');
  assert.equal(JSON.parse(fs.readFileSync(settings,'utf8')).downloadDir,undefined);
  mock.mock.restore();
});

test('ordinary autosave continues without replacing an unreadable settings store', t => {
  const { profile, root } = fixture(t);
  const file = path.join(root,'settings.json');
  const partial = '{"restoreSession":false,';
  fs.writeFileSync(file,partial);
  profile.load();
  profile.data.downloads=[{id:'completed-fixture'}];
  assert.equal(profile.saveNow(),false);
  assert.match(profile.lastError,/kept settings\.json unchanged/);
  assert.equal(fs.readFileSync(file,'utf8'),partial);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root,'downloads.json'),'utf8')),[{id:'completed-fixture'}]);
  assert.equal(profile.saveSessionRestorePreference(true),false);

  fs.writeFileSync(file,'{"restoreSession":false,"opaque":"recovered"}');
  profile.load();
  assert.equal(profile.data.settings.restoreSession,false);
  assert.equal(profile.saveSettingsPatch({showBookmarksBar:true}),true);
  assert.equal(JSON.parse(fs.readFileSync(file,'utf8')).opaque,'recovered');
});

test('navigation saves 2 rather than 10 account files and leaves unrelated bytes intact', t => {
  const { profile, accountDir } = fixture(t);
  const account = profile.loadAccountData('default');
  account.bookmarks = bookmarks;
  account.history = [page];
  account.topSites = { 'example.test': 1 };
  const rename = fs.renameSync;
  const writes = [];
  t.mock.method(fs, 'renameSync', (a, b) => {
    writes.push(path.basename(b));
    return rename(a, b);
  });
  assert.equal(profile.saveAccountData('default', account), true);
  assert.equal(writes.length, 10);

  const tasks = path.join(accountDir, 'tasks.json');
  const exactBefore = ' [ ]\n';
  fs.writeFileSync(tasks, exactBefore);
  writes.length = 0;
  account.history.unshift({ title: 'Second visit', url: 'https://example.test/second' });
  account.topSites['example.test']++;
  assert.equal(profile.saveAccountData('default', account, { navigationOnly: true }), true);
  assert.deepEqual(writes.sort(), ['history.json', 'topsites.json']);
  assert.equal(fs.readFileSync(tasks, 'utf8'), exactBefore);
  const readBack = profile.loadAccountData('default');
  assert.deepEqual(readBack.history, account.history);
  assert.deepEqual(readBack.topSites, account.topSites);
  assert.deepEqual(readBack.bookmarks, bookmarks);
});

test('navigation preserves original bytes of unreadable history while writing usable top sites', t => {
  const { profile, accountDir } = fixture(t);
  fs.mkdirSync(accountDir, { recursive: true });
  const corrupt = '{partial-json';
  const bad = path.join(accountDir, 'history.json');
  fs.writeFileSync(bad, corrupt);
  const account = profile.loadAccountData('default');
  account.history.push(page);
  account.topSites = { 'example.test': 1 };
  assert.equal(profile.saveAccountData('default', account, { navigationOnly: true }), false);
  assert.match(profile.lastError, /Could not read history\.json/);
  assert.equal(fs.readFileSync(bad, 'utf8'), corrupt);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(accountDir, 'topsites.json'))), account.topSites);
});

function schedulerFixture(profile, cached) {
  const source = fs.readFileSync(require.resolve('../../code/src/main/browser'), 'utf8');
  const start = source.indexOf('  function saveAcc(');
  const end = source.indexOf('  const cleanUaString', start);
  assert(start >= 0 && end > start);
  const timers = new Map(), scheduled = new Map();
  let sequence = 0;
  const api = new Function('accountTimers', 'accountCache', 'profile', 'setTimeout', 'clearTimeout',
    source.slice(start, end) + '\nreturn { saveAcc, flushAccounts };')(timers, cached, profile,
  (fn, ms) => { assert.equal(ms, 400); scheduled.set(++sequence, fn); return sequence; },
  id => scheduled.delete(id));
  const runTimers = () => {
    for (const fn of scheduled.values()) fn();
    scheduled.clear();
    assert.equal(timers.size, 0);
  };
  return { ...api, runTimers, scheduled };
}

function reportFixture(t) {
  const { profile, reopen } = fixture(t);
  const id = 'work';
  const account = profile.loadAccountData(id);
  const artifact = { kind:'report', version:1, blocks:[{type:'heading',level:2,text:'Observation'}],
    references:[{title:'Source',url:'https://example.test'}] };
  const message = { artifact };
  const chat = { id:'fixture', messages:[message] };
  account.chats.push(chat);
  assert.equal(profile.saveAccountChats(id, account.chats), true);
  const file = path.join(profile.accountDir(id), 'chats.json');
  const timer = schedulerFixture(profile, new Map([[id, account]]));
  const main = require.resolve('../../code/src/main/browser');
  const source = fs.readFileSync(main, 'utf8');
  const part = (from, to) => {
    const start = source.indexOf(from), end = source.indexOf(to, start);
    assert(start >= 0 && end > start);
    return source.slice(start, end);
  };
  const notices = [];
  let handler;
  const st = { accountId:id };
  const bindings = {
    require:createRequire(main), artifactEdit:require('../../code/src/main/ai-artifact-edit'),
    ipcMain:{ handle(key, fn) { assert.equal(key, 'dex:ai-report-edit'); handler = fn; } },
    needChrome:() => ({st}), accData:key => { assert.equal(key,id); return account; },
    profile, saveAcc:timer.saveAcc, broadcastChats:key => {
      notices.push(key);
      if (account.aiUi?.saveChats !== false) assert.deepEqual(JSON.parse(fs.readFileSync(file)), account.chats);
    },
    uiZoom:{assistantSavedWidth:() => 400}, AI_SIDEBAR_W:400, AI_SIDEBAR_MIN_W:300, AI_SIDEBAR_MAX_W:600,
  };
  new Function(...Object.keys(bindings),
    part('  function Aof(', '  // The difficulty') +
    part('  function aiUiPrefs(', '  // The page view') +
    part('  function chatFor(', '  function newChat(') +
    part("  ipcMain.handle('dex:ai-report-edit'", '  // Undo:'))(...Object.values(bindings));
  const change = { group:'blocks', index:0, field:'text', before:'Observation', value:'New observations' };
  const save = (changes = [change]) => handler({}, {chatId:chat.id, index:0, changes});
  return {profile, reopen, id, account, chat, message, artifact, file, timer, notices, st, save, change};
}

test('structured report Save rolls back failed writes and commits one retry before notifying', t => {
  const {profile, reopen, id, account, chat, message, artifact, file, timer, notices, save, change} = reportFixture(t);
  const before = fs.readFileSync(file);
  const other = profile.accountDir('default');
  fs.mkdirSync(other, {recursive:true});
  fs.writeFileSync(path.join(other,'chats.json'), before);
  const dir = path.dirname(file);
  const foreign = path.join(dir, 'chats.json.tmp');
  fs.writeFileSync(foreign, 'unrelated');
  profile.data.settings.homepage = 'https://example.test/pending';
  profile.data.downloads.push({id:'pending-transfer'});
  account.tasks.push({id:'pending'});
  account.history.push(page);
  timer.saveAcc(id);
  const pending = [...timer.scheduled];
  const write = profile.saveAccountChats.bind(profile);
  const rename = fs.renameSync;
  let phase, attempts = 0;
  t.mock.method(profile, 'saveAccountChats', (key, chats) => {
    attempts++;
    assert.equal(key, id);
    assert.equal(chats, account.chats);
    if (phase === 'false') return false;
    if (phase === 'throw') throw Error('private path ' + file);
    return write(key, chats);
  });
  for (phase of ['false','throw','flush','rename']) {
    const fault = () => { throw Object.assign(Error('private path ' + file), {code:'EIO'}); };
    const mock = phase === 'flush' ? t.mock.method(fs,'fsyncSync',fault) :
      phase === 'rename' ? t.mock.method(fs,'renameSync',(src,dst) => dst === file ? fault() : rename(src,dst)) : null;
    const result = save();
    if (mock) {
      assert.equal(mock.mock.callCount(), 1);
      mock.mock.restore();
    }
    assert.equal(result.ok, false);
    assert.match(result.error, /try again/i);
    assert.ok(!result.error.includes(file));
    assert.equal(message.artifact, artifact);
    assert.deepEqual(chat, JSON.parse(before)[0]);
    assert.deepEqual(fs.readFileSync(file), before);
    assert.deepEqual(fs.readdirSync(dir).sort(), ['chats.json','chats.json.tmp']);
    assert.deepEqual(notices, []);
    assert.deepEqual([...timer.scheduled], pending);
  }
  assert.equal(attempts, 4);
  phase = 'success';
  t.mock.method(Date, 'now', () => 1700000000000);
  assert.equal(save([{...change,before:'stale'}]).ok, false);
  const result = save();
  assert.equal(result.ok, true);
  assert.equal(result.version, 2);
  assert.equal(result.artifact.sections[0].heading, change.value);
  assert.deepEqual(result.artifact.references, artifact.references);
  assert.equal(result.artifact.history.length, 1);
  assert.equal(result.artifact.history[0].artifact.blocks[0].text, change.before);
  assert.deepEqual(reopen().loadAccountData(id).chats, account.chats);
  assert.equal(save().ok, false);
  assert.equal(attempts, 5);
  assert.deepEqual(notices, [id]);
  assert.deepEqual([...timer.scheduled], pending);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['chats.json','chats.json.tmp']);
  assert.equal(fs.readFileSync(foreign,'utf8'), 'unrelated');
  assert.deepEqual(fs.readFileSync(path.join(other,'chats.json')), before);
  phase = 'throw';
  const saved = structuredClone(chat);
  assert.equal(save([{...change,before:change.value,value:'Another heading'}]).ok, false);
  assert.equal(message.artifact, result.artifact);
  assert.deepEqual(chat, saved);
  assert.deepEqual(notices, [id]);
  timer.runTimers();
  const disk = reopen().loadAccountData(id);
  assert.equal(profile.data.settings.homepage, 'https://example.test/pending');
  assert.deepEqual(profile.data.downloads, [{id:'pending-transfer'}]);
  for (const key of ['settings','downloads']) assert.equal(fs.existsSync(profile._path(key)), false);
  assert.deepEqual(disk.chats, [saved]);
  assert.deepEqual(disk.tasks, account.tasks);
  assert.deepEqual(disk.history, account.history);
});

test('structured report Save with conversations off edits the window copy only', t => {
  const {profile, id, account, file, timer, notices, st, save, change} = reportFixture(t);
  const before = fs.readFileSync(file);
  account.aiUi = {saveChats:false};
  const writes = t.mock.method(profile, 'saveAccountChats');
  assert.equal(save().ok, true);
  assert.equal(st.aiSessionChats[0].messages[0].artifact.blocks[0].text, change.value);
  assert.deepEqual(account.chats, JSON.parse(before));
  assert.deepEqual(fs.readFileSync(file), before);
  assert.equal(writes.mock.callCount(), 0);
  assert.equal(timer.scheduled.size, 0);
  assert.deepEqual(notices, [id]);
});

function runReorderCheckpoint(profile, flushAccounts) {
  const source = fs.readFileSync(require.resolve('../../code/src/main/browser'), 'utf8');
  const start = source.indexOf('  const CLOSE_GRACE_MS');
  const end = source.indexOf('  const layoutPending', start);
  assert(start >= 0 && end > start);
  const owner = {
    id: 1, accountId: 'default', active: 1, order: [1, 2],
    tabs: new Map([[1, page], [2, bookmark]]), groups: new Map(), workspaces: new Map()
  };
  let checkpoint;
  const persistSoon = new Function('windows', 'S', 'profile', 'flushAccounts', 'getAccountMeta',
    'isOnboardingUrl', 'setTimeout', source.slice(start, end) + '\nreturn persistSoon;')(
    new Map([[owner.id, owner]]), profile.data, profile, flushAccounts, id => id === owner.accountId,
    () => false, (fn, ms) => { assert.equal(ms, 800); checkpoint = fn; return 1; });
  owner.order.reverse();
  persistSoon();
  assert.equal(typeof checkpoint, 'function');
  checkpoint();
}

for (const store of ['history', 'settings']) {
  test(`a scheduled tab reorder recovers a failed ${store} replacement`, t => {
    const { profile, root, accountDir } = fixture(t);
    profile.load();
    const owner = profile.loadAccountData('default');
    const timer = schedulerFixture(profile, new Map([['default', owner]]));
    assert.equal(profile.saveAccountData('default', owner), true);
    assert.equal(profile.saveNow(), true);
    const file = store === 'history' ? path.join(accountDir, 'history.json') : path.join(root, 'settings.json');
    const before = fs.readFileSync(file);
    const showBar = !profile.data.settings.showBookmarksBar;
    const rename = fs.renameSync;
    let attempted;
    t.mock.method(fs, 'renameSync', (src, dest) => {
      if (dest === file && !attempted) {
        attempted = JSON.parse(fs.readFileSync(src));
        throw Error('fixture replacement failure');
      }
      return rename(src, dest);
    });

    if (store === 'history') {
      owner.history.unshift(page);
      timer.saveAcc('default', 'navigation');
      timer.runTimers(); // Also checks that the account timer entry is gone.
    } else {
      profile.data.settings.showBookmarksBar = showBar;
      assert.equal(profile.saveNow(), false);
    }
    if (store === 'history') assert.deepEqual(attempted, [page]);
    else assert.equal(attempted.showBookmarksBar, showBar);
    assert.deepEqual(fs.readFileSync(file), before);

    runReorderCheckpoint(profile, timer.flushAccounts);
    const [row] = JSON.parse(fs.readFileSync(path.join(root, 'tabs.json'))).windows;
    assert.equal(row.accountId, 'default');
    assert.deepEqual(row.tabs.map(tab => tab.url), [bookmark.url, page.url]);
    const recovered = JSON.parse(fs.readFileSync(file));
    if (store === 'history') assert.deepEqual(recovered, [page]);
    else assert.equal(recovered.showBookmarksBar, showBar);
  });
}

test('account save debounce unions narrow scopes and preserves full writes in either order', () => {
  const calls = [];
  const { saveAcc: save, runTimers, scheduled } = schedulerFixture({
    saveAccountData: (id, _data, opts) => calls.push([id, opts?.navigationOnly ? 'navigation' : 'full']),
    saveAccountBookmarks: (id) => calls.push([id, 'bookmarks']),
  }, new Map([['one', {}], ['two', {}]]));

  save('one', 'navigation');
  save('one', 'bookmarks');
  save('one', 'navigation');
  save('two', 'bookmarks');
  assert.equal(scheduled.size, 2);
  runTimers();
  assert.deepEqual(calls.splice(0), [['one', 'navigation'], ['one', 'bookmarks'], ['two', 'bookmarks']]);

  save('one');
  save('one', 'navigation');
  save('one', 'bookmarks');
  save('two', 'bookmarks');
  save('two', 'navigation');
  save('two');
  runTimers();
  assert.deepEqual(calls.splice(0), [['one', 'full'], ['two', 'full']]);
});

test('debounced icons write only bookmarks and a pre-timer synchronous flush saves latest data', t => {
  const { profile, accountDir } = fixture(t);
  const data = profile.loadAccountData('default');
  data.bookmarks.roots.bar.push({ ...bookmark });
  assert.equal(profile.saveAccountData('default', data), true);
  const history = path.join(accountDir, 'history.json');
  const exactHistory = ' [ ]\n';
  fs.writeFileSync(history, exactHistory);
  const rename = fs.renameSync, destinations = [];
  t.mock.method(fs, 'renameSync', (from, to) => {
    destinations.push(path.basename(to));
    return rename(from, to);
  });
  const { saveAcc, runTimers, flushAccounts } = schedulerFixture(profile, new Map([['default', data]]));
  data.bookmarks.roots.bar[0].favicon = 'data:image/png;base64,AA==';
  saveAcc('default', 'bookmarks');
  runTimers();
  assert.deepEqual(destinations, ['bookmarks.json']);
  assert.equal(fs.readFileSync(history, 'utf8'), exactHistory);
  assert.deepEqual(profile.loadAccountData('default').bookmarks, data.bookmarks);

  destinations.length = 0;
  data.bookmarks.roots.bar[0].favicon = 'data:image/png;base64,AQ==';
  saveAcc('default', 'bookmarks');
  data.history.push(page);
  saveAcc('default', 'navigation');
  flushAccounts();
  assert.equal(destinations.length, 10);
  const readBack = profile.loadAccountData('default');
  assert.deepEqual(readBack.bookmarks, data.bookmarks);
  assert.deepEqual(readBack.history, [page]);
});

test('unreadable bookmarks are not replaced by a scheduled icon save', t => {
  const { profile, accountDir } = fixture(t);
  const data = profile.loadAccountData('default');
  assert.equal(profile.saveAccountData('default', data), true);
  const file = path.join(accountDir, 'bookmarks.json');
  const damaged = '{"roots":{';
  fs.writeFileSync(file, damaged);
  const reloaded = profile.loadAccountData('default');
  reloaded.bookmarks.roots.bar.push({ ...bookmark, favicon: 'data:image/png;base64,AA==' });
  const { saveAcc, runTimers } = schedulerFixture(profile, new Map([['default', reloaded]]));
  saveAcc('default', 'bookmarks');
  runTimers();
  assert.equal(fs.readFileSync(file, 'utf8'), damaged);
});

test('Quick notes keeps the existing scratchpad when Dexi writes before migration, without duplication', t => {
  const {profile,accountDir}=fixture(t);
  assert.equal(profile.readQuickNotes('default'),'');
  profile.writeQuickNotes('default','new from chat');
  assert.equal(profile.importQuickNotes('default','old saved note'),true);
  assert.equal(profile.importQuickNotes('default','old saved note'),true);
  assert.equal(profile.readQuickNotes('default'),'old saved note\nnew from chat');
  assert.equal(profile.readQuickNotes('other'),'');
  profile.writeQuickNotes('default','edited note');
  assert.equal(profile.importQuickNotes('default','old saved note'),true);
  assert.equal(profile.readQuickNotes('default'),'edited note');
  const file=path.join(accountDir,'quick-notes.json');
  fs.writeFileSync(file,'corrupt bytes');
  assert.throws(()=>profile.writeQuickNotes('default','would overwrite'));
  assert.throws(()=>profile.importQuickNotes('default','old saved note'));
  assert.equal(fs.readFileSync(file,'utf8'),'corrupt bytes');
});

test('dedicated site AI pauses survive a new store, stay isolated, and clear only explicitly', t => {
  const { profile, accountDir, reopen } = fixture(t);
  const file = path.join(accountDir, 'ai-off-sites.json');
  let owner = profile.loadAccountData('default');
  const other = profile.loadAccountData('other-fixture');
  assert.deepEqual(owner.aiOffSites, []);
  assert.equal(fs.existsSync(file), false);
  assert.deepEqual(profile.setAccountAiSitePaused('default', owner, 'one.test', true), { ok: true, off: true });
  assert.deepEqual(profile.setAccountAiSitePaused('default', owner, 'two.test', true), { ok: true, off: true });
  assert.deepEqual(profile.setAccountAiSitePaused('other-fixture', other, 'other.test', true), { ok: true, off: true });
  const raw = fs.readFileSync(file, 'utf8');
  assert.equal(fs.existsSync(path.join(accountDir, 'history.json')), false, 'only the restriction is written');
  assert.equal(profile.saveAccountData('default', { ...owner, history: [page], aiOffSites: [], aiPage: { usePage: true }, aiCaps: { agent: true } }), true);
  assert.equal(fs.readFileSync(file, 'utf8'), raw, 'ordinary full save cannot overwrite dedicated pause data');
  const next = reopen();
  owner = next.loadAccountData('default');
  assert.deepEqual(owner.aiOffSites, ['two.test','one.test']);
  assert.deepEqual(next.setAccountAiSitePaused('default', owner, 'one.test', undefined).off, true, 'missing intent cannot unpause a site');
  assert.equal(next.setAccountAiSitePaused('default', owner, 'one.test', undefined).ok, false);
  assert.equal(owner.aiPage, undefined);
  assert.equal(owner.aiCaps, undefined);
  assert.deepEqual(next.loadAccountData('other-fixture').aiOffSites, ['other.test']);
  assert.deepEqual(next.setAccountAiSitePaused('default', owner, 'one.test', false), { ok: true, off: false });
  assert.deepEqual(reopen().loadAccountData('default').aiOffSites, ['two.test']);
  assert.deepEqual(reopen().loadAccountData('other-fixture').aiOffSites, ['other.test']);
});

for (const raw of ['not JSON', '{"one.test":true}', '["one.test",false]', JSON.stringify(['x'.repeat(121)]), ' '.repeat(33000)]) {
  test('unreadable site AI pause data is not overwritten or treated as missing: ' + raw.slice(0, 16), t => {
    const { profile, accountDir, reopen } = fixture(t);
    fs.mkdirSync(accountDir, { recursive: true });
    const file = path.join(accountDir, 'ai-off-sites.json');
    fs.writeFileSync(file, raw);
    const account = profile.loadAccountData('default');
    assert.equal(account.aiOffSites, null);
    assert.equal(profile.saveAccountData('default', account), true);
    const result = profile.setAccountAiSitePaused('default', account, 'one.test', false);
    assert.equal(result.ok, false);
    assert.equal(result.off, true, 'fail closed rather than guess the missing restrictions');
    assert.equal(fs.readFileSync(file, 'utf8'), raw);
    assert.equal(reopen().loadAccountData('default').aiOffSites, null);
  });
}

test('site AI pause capacity never silently unpauses an older host', t => {
  const { profile, accountDir, reopen } = fixture(t);
  fs.mkdirSync(accountDir, { recursive: true });
  const file = path.join(accountDir, 'ai-off-sites.json');
  const rows = Array.from({ length: 200 }, (_, i) => 'site-' + i + '.test');
  fs.writeFileSync(file, JSON.stringify(rows));
  const account = profile.loadAccountData('default');
  assert.equal(profile.setAccountAiSitePaused('default', account, 'extra.test', true).ok, false);
  assert.equal(profile.setAccountAiSitePaused('default', account, undefined, true).ok, false);
  assert.deepEqual(reopen().loadAccountData('default').aiOffSites, rows);
});

test('failed site AI pause write reports failure, retains the setting and original bytes', t => {
  const { profile, accountDir, reopen } = fixture(t);
  const account = profile.loadAccountData('default');
  assert.equal(profile.setAccountAiSitePaused('default', account, 'one.test', true).ok, true);
  const file = path.join(accountDir, 'ai-off-sites.json');
  const before = fs.readFileSync(file, 'utf8');
  const rename = fs.renameSync;
  t.mock.method(fs, 'renameSync', (tmp, dest) => {
    if (dest === file) throw Object.assign(new Error('synthetic failure'), { code: 'EIO' });
    return rename(tmp, dest);
  });
  for (const [host, off] of [['one.test',false], ['two.test',true]]) {
    const result = profile.setAccountAiSitePaused('default', account, host, off);
    assert.equal(result.ok, false);
    assert.equal(result.off, !off);
    assert.match(result.error, /Could not save/);
  }
  assert.deepEqual(account.aiOffSites, ['one.test']);
  assert.deepEqual(reopen().loadAccountData('default').aiOffSites, ['one.test']);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  assert.deepEqual(fs.readdirSync(accountDir), ['ai-off-sites.json']);
});

test('site pause notifications follow only a committed change to matching windows', t => {
  const { profile, reopen, accountDir } = fixture(t);
  const sourcePath = path.resolve(__dirname, '../../code/src/main/browser.js');
  const source = fs.readFileSync(process.env.DEX_BROWSER_SOURCE || sourcePath, 'utf8');
  const handlers = source.match(/  ipcMain\.handle\('dex:ai-site-get',[\s\S]*?(?=  \/\/ Reads the active tab)/)?.[0];
  assert.ok(handlers, 'the shipped preference handlers must be exercised');
  const received = [], ipc = new Map();
  const win = (name, accountId='default', host='one.test', closed=false) => ({
    accountId, url:'https://'+host+'/fixture',
    win:{ isDestroyed:()=>closed, webContents:{ send:(...args)=>{
      const disk = JSON.parse(fs.readFileSync(path.join(accountDir,'ai-off-sites.json'),'utf8'));
      received.push({name,args,disk});
    }}},
  });
  const owner=win('owner'), peer=win('peer'), data=profile.loadAccountData('default');
  const windows=new Map([owner,peer,win('other host','default','two.test'),
    win('other account','separate'),win('closed','default','one.test',true)].map((st,i)=>[i,st]));
  const factory=new Function('ipcMain','Aof','profile','windows','siteHost','activeTabUrl','siteAiPaused',
    handlers+'\nreturn typeof saveSiteAiPreference === "function" ? saveSiteAiPreference : null;');
  const approvedPath=factory({handle:(key,fn)=>ipc.set(key,fn)}, st=>({st,A:data}), profile, windows,
    url=>new URL(url).hostname, st=>st.url, (a,host)=>!!host && a.aiOffSites.includes(host));
  const get=ipc.get('dex:ai-site-get'), set=ipc.get('dex:ai-site-set');
  assert.equal(set(owner,{host:'two.test',off:true}).ok,false);
  assert.equal(set(owner,{host:'one.test',off:'true'}).ok,false);
  assert.equal(set(owner,{host:'one.test',off:false}).ok,true);
  assert.deepEqual(received,[]);
  assert.equal(set(owner,{host:'one.test',off:true}).ok,true);
  assert.deepEqual(get(peer),{host:'one.test',off:true});
  assert.deepEqual(received.splice(0),[{name:'peer',args:['dex:ai-site-updated'],disk:['one.test']}]);
  assert.equal(set(owner,{host:'one.test',off:true}).ok,true);
  const fail=t.mock.method(fs,'renameSync',()=>{throw new Error('Fixture disk write failed');});
  assert.equal(set(owner,{host:'one.test',off:false}).ok,false);
  fail.mock.restore();
  assert.deepEqual(received,[]);
  assert.equal(approvedPath(owner,data,'one.test',false).ok,true);
  assert.deepEqual(received.map(({name,args,disk})=>[name,args,disk]),[
    ['owner',['dex:ai-site-updated'],[]],['peer',['dex:ai-site-updated'],[]],
  ]);
  assert.deepEqual(reopen().loadAccountData('default').aiOffSites,[]);
});

test('the site-peer witness is source-test only, loopback-scoped, redacted and bounded', () => {
  const src = fs.readFileSync(process.env.DEX_BROWSER_SOURCE || path.resolve(__dirname,'../../code/src/main/browser.js'),'utf8');
  const handlers = src.match(/  ipcMain\.handle\('dex:ai-site-get',[\s\S]*?(?=  \/\/ Reads the active tab)/)?.[0];
  assert.ok(handlers);
  const install = new Function('ipcMain','Aof','profile','windows','siteHost','activeTabUrl','siteAiPaused',
    'process','app','globalThis',handlers);
  const session = (armed, packaged) => {
    const handlers = new Map(), witness = {}, sent = [];
    const url = 'http://127.0.0.1:41239/dex-site-peer-fixture';
    const owner = {accountId:'unused-owner-id',url};
    const peer = {accountId:owner.accountId,url};
    const external = {accountId:'unused-other-id',url:'https://private-fixture.invalid/read'};
    const windows = new Map([owner,peer,external].map((st,i)=>[i,st]));
    for(const st of windows.values()) st.win = {
      isDestroyed:()=>false,
      webContents:{send:(...args)=>{sent.push([st,...args]);}},
    };
    const data = {off:false};
    install({handle:(key,fn)=>handlers.set(key,fn)}, st=>({st,A:data}), {
      setAccountAiSitePaused:(_id,A,_host,off)=>{A.off=off;return {ok:true,off};},
    },windows,value=>new URL(value).hostname,st=>st.url,A=>A.off,
    {env:armed?{DEX_E2E_SITE_PEER_TRACE:'1'}:{}},{isPackaged:packaged},witness);
    return {witness,owner,peer,external,sent,
      get:handlers.get('dex:ai-site-get'),set:handlers.get('dex:ai-site-set')};
  };
  for(const s of [session(false,false),session(true,true)]) {
    s.get(s.owner); s.set(s.owner,{host:'127.0.0.1',off:true});
    assert.equal(s.witness.__dexSitePeerTrace,undefined);
    assert.deepEqual(s.sent,[[s.peer,'dex:ai-site-updated']]);
  }
  const s=session(true,false), trace=s.witness.__dexSitePeerTrace;
  s.get(s.external);
  assert.deepEqual(trace,[],'ordinary network hosts are not recorded');
  s.get(s.owner); s.set(s.owner,{host:'127.0.0.1',off:true}); s.get(s.peer);
  assert.deepEqual(trace,[
    {stage:'get',window:1,off:false},
    {stage:'write',window:1,ok:true,changed:true,off:true},
    {stage:'scope',window:1,excluded:'origin'},
    {stage:'scope',window:2,excluded:null},
    {stage:'send',window:2,ok:true},
    {stage:'scope',window:3,excluded:'account'},
    {stage:'get',window:2,off:true},
  ]);
  for(let i=0;i<150;i++)s.get(s.peer);
  assert.equal(trace.length,96);
  assert.doesNotMatch(JSON.stringify(trace),/127\.0|private-fixture|unused-owner|41239|dex-site-peer-fixture/);
});

const contextFile = dir => path.join(dir, 'ai-context-chars.json');

function pagePrefsIpc(profile, {DEFAULT_AI_CONTEXT_CHARS, isAiContextChars}) {
  const source = fs.readFileSync(process.env.DEX_BROWSER_SOURCE || path.resolve(__dirname, '../../code/src/main/browser.js'), 'utf8');
  const prefs = source.match(/  function pagePrefs\(A\) \{[\s\S]*?(?=  \/\/ ---------- per-site AI off)/)?.[0];
  const shell = source.match(/  function isTabReadShell\(e, st\) \{[\s\S]*?(?=  const naturalNative)/)?.[0];
  const handlers = source.match(/  ipcMain\.handle\('dex:ai-page-get',[\s\S]*?(?=  \/\/ User-owned capability switches)/)?.[0];
  assert.ok(prefs && shell && handlers, 'test uses the shipped preference path and exact shell guard');
  const ipc = new Map(), accounts = new Map(), writes = [], vision = [], broadcasts = [];
  const registered = new Set(['default','other-fixture']);
  const url = 'file:///owned-fixture/shell.html';
  const load = accountId => {
    if (!accounts.has(accountId)) accounts.set(accountId, profile.loadAccountData(accountId));
    return accounts.get(accountId);
  };
  const factory = new Function('ipcMain','Aof','profile','DEFAULT_AI_CONTEXT_CHARS','isAiContextChars',
    'nativeShellUrl','getAccountMeta','saveAcc','setAiCap','broadcastCaps','windows', prefs+shell+handlers);
  factory({handle:(key,fn)=>ipc.set(key,fn)}, e=>({st:e.st,A:load(e.st.accountId)}),
    profile, DEFAULT_AI_CONTEXT_CHARS, isAiContextChars, url,
    id=>registered.has(id) ? {id} : null, id=>writes.push(id),
    (_,cap,on)=>vision.push([cap,on]), id=>broadcasts.push(id), new Map());
  const caller = (accountId='default', attributes={}) => {
    const frame = {url}, wc = {mainFrame:frame};
    return {st:{accountId,win:{webContents:wc},...attributes},sender:wc,senderFrame:frame};
  };
  return {get:ipc.get('dex:ai-page-get'),set:ipc.get('dex:ai-page-set'),caller,load,writes,vision,broadcasts};
}

test('Dexi context cap IPC round trips numeric choices per account without saving page permissions', t => {
  const {profile,accountDir,reopen,profileExports} = fixture(t);
  const defaults = {usePage:false,fullPage:false,contextChars:12000,useSelection:true};
  const file = contextFile(accountDir);
  const one = pagePrefsIpc(profile, profileExports);
  const owner = one.caller(), second = one.caller('other-fixture');
  assert.deepEqual(one.get(owner), defaults);
  assert.deepEqual(one.set(owner,{contextChars:12000}), defaults);
  assert.equal(fs.existsSync(file),false, 'implicit default need not be written');

  const consent = {usePage:true,fullPage:true,useSelection:false};
  assert.deepEqual(one.set(owner,consent),{...defaults,...consent});
  assert.deepEqual(one.vision,[['vision',true]]);
  assert.deepEqual(one.writes,['default']);
  assert.deepEqual(one.broadcasts,['default']);
  assert.equal(fs.existsSync(file),false, 'permission-only writes must never create a numeric cap');
  assert.deepEqual(one.set(owner,{contextChars:4000}),{...defaults,...consent,contextChars:4000});
  assert.deepEqual(one.get(one.caller()),{...defaults,...consent,contextChars:4000});
  assert.deepEqual(one.get(second),defaults);
  assert.deepEqual(one.set(second,{contextChars:60000}),{...defaults,contextChars:60000});
  assert.equal(fs.readFileSync(file,'utf8'),'4000');
  assert.equal(fs.readFileSync(contextFile(profile.accountDir('other-fixture')),'utf8'),'60000');
  assert.deepEqual(fs.readdirSync(accountDir),['ai-context-chars.json']);
  assert.deepEqual(one.writes,['default'], 'cap writes do not enqueue ordinary account autosave');
  assert.deepEqual(one.vision,[['vision',true]]);
  assert.deepEqual(one.broadcasts,['default']);

  assert.equal(profile.saveAccountData('default', {
    ...one.load('default'), history:[page], aiPage:{contextChars:24000,...consent}, aiCaps:{vision:true},
  }),true);
  assert.equal(fs.readFileSync(file,'utf8'),'4000','ordinary account data flush cannot replace the standalone cap');
  const fresh = reopen(), two = pagePrefsIpc(fresh,profileExports);
  assert.deepEqual(two.get(two.caller()),{...defaults,contextChars:4000});
  assert.deepEqual(two.get(two.caller('other-fixture')),{...defaults,contextChars:60000});
  assert.deepEqual(fresh.loadAccountData('default').aiPage,{contextChars:4000});
  assert.equal(fresh.loadAccountData('default').aiCaps,undefined);
  assert.deepEqual(fresh.loadAccountData('default').history,[page]);
});

test('context-cap IPC rejects mixed, invalid, private, preview and unregistered requests without side effects', t => {
  const {profile,accountDir,profileExports} = fixture(t);
  const ipc = pagePrefsIpc(profile,profileExports), owner = ipc.caller(), defaults=ipc.get(owner);
  for (const request of [
    {contextChars:4000,usePage:true},
    {contextChars:8000,fullPage:true},
    {contextChars:12000,useSelection:undefined},
    {contextChars:24000,unknown:true},
    {contextChars:'4000'},
    {contextChars:1000},
    {contextChars:12001},
    {contextChars:Infinity},
    {contextChars:NaN},
    {contextChars:null},
    {contextChars:undefined},
  ]) {
    assert.deepEqual(ipc.set(owner,request),{...defaults,contextCharsSaveFailed:true});
  }
  const inherited = Object.create({contextChars:4000});
  inherited.usePage = true;
  assert.deepEqual(ipc.set(owner,inherited),{...defaults,contextCharsSaveFailed:true});
  const detached = {...owner,senderFrame:{url:owner.senderFrame.url}};
  const wrongUrl = ipc.caller();
  wrongUrl.senderFrame.url='dexerion://newtab';
  for (const caller of [ipc.caller('default',{private:true}),ipc.caller('default',{preview:true}),
    ipc.caller('unregistered'),detached,wrongUrl]) {
    assert.deepEqual(ipc.set(caller,{contextChars:4000}),{...defaults,contextCharsSaveFailed:true});
  }
  assert.deepEqual(ipc.get(owner),defaults);
  assert.deepEqual(ipc.writes,[]);
  assert.deepEqual(ipc.vision,[]);
  assert.deepEqual(ipc.broadcasts,[]);
  assert.equal(fs.existsSync(contextFile(accountDir)),false);
  assert.equal(fs.existsSync(contextFile(profile.accountDir('unregistered'))),false);
});

test('an idempotent cap write preserves exact bytes and checks availability before acknowledging', t => {
  const {profile,accountDir,reopen,profileExports} = fixture(t);
  const file = contextFile(accountDir);
  fs.mkdirSync(accountDir,{recursive:true});
  const original='\ufeff 8000\r\n';
  fs.writeFileSync(file,original);
  const ipc = pagePrefsIpc(profile,profileExports), owner=ipc.caller(), old=ipc.get(owner);
  assert.equal(old.contextChars,8000);
  const rename=fs.renameSync;
  let count=0;
  const noRename=t.mock.method(fs,'renameSync',(tmp,to)=>{
    if(to===file) count++;
    return rename(tmp,to);
  });
  assert.deepEqual(ipc.set(owner,{contextChars:8000}),old);
  assert.equal(count,0);
  assert.equal(fs.readFileSync(file,'utf8'),original);
  noRename.mock.restore();

  // Corruption after the initial read is still not overwritten, including
  // when the proposed edit happens to equal the prior in-memory value.
  const changed='{"contextChars":4000,"usePage":true}';
  fs.writeFileSync(file,changed);
  assert.deepEqual(ipc.set(owner,{contextChars:8000}),{...old,contextCharsSaveFailed:true});
  assert.deepEqual(ipc.get(owner),old);
  assert.equal(reopen().loadAccountData('default').aiPage,undefined);
  assert.equal(fs.readFileSync(file,'utf8'),changed);
});

for (const [label, raw] of [
  ['non-JSON','broken\u0000'],
  ['numeric string','"4000"'],
  ['unlisted value','60001'],
  ['object with consent','{"contextChars":4000,"usePage":true}'],
  ['large payload',' '.repeat(130)+'4000'],
]) {
  test('invalid context-cap file is preserved byte-for-byte: '+label, t => {
    const {profile,accountDir,reopen,profileExports} = fixture(t);
    const file=contextFile(accountDir);
    fs.mkdirSync(accountDir,{recursive:true});
    fs.writeFileSync(file,raw);
    const ipc=pagePrefsIpc(profile,profileExports), owner=ipc.caller(), before=ipc.get(owner);
    assert.equal(before.contextChars,12000);
    assert.deepEqual(ipc.set(owner,{contextChars:12000}),{...before,contextCharsSaveFailed:true});
    assert.deepEqual(ipc.set(owner,{contextChars:4000}),{...before,contextCharsSaveFailed:true});
    assert.equal(profile.saveAccountData('default',ipc.load('default')),true);
    assert.equal(fs.readFileSync(file,'utf8'),raw);
    assert.equal(reopen().loadAccountData('default').aiPage,undefined);
  });
}

test('failed cap reads never impersonate absent bytes or create a replacement', t => {
  const {profile,accountDir,reopen,profileExports} = fixture(t);
  const file=contextFile(accountDir);
  fs.mkdirSync(accountDir,{recursive:true});
  const raw=' 24000\n';
  fs.writeFileSync(file,raw);
  const read=fs.readFileSync;
  const inaccessible=t.mock.method(fs,'readFileSync',(wanted,...args)=>{
    if (wanted===file) throw Object.assign(new Error('synthetic unreadable cap'),{code:'EACCES'});
    return read(wanted,...args);
  });
  const ipc=pagePrefsIpc(profile,profileExports), owner=ipc.caller(), before=ipc.get(owner);
  assert.equal(before.contextChars,12000);
  assert.deepEqual(ipc.set(owner,{contextChars:4000}),{...before,contextCharsSaveFailed:true});
  inaccessible.mock.restore();
  assert.equal(fs.readFileSync(file,'utf8'),raw);
  assert.deepEqual(reopen().loadAccountData('default').aiPage,{contextChars:24000});
});

test('an obstructing cap file path is not removed or treated as an absent setting', t => {
  const {profile,accountDir,profileExports} = fixture(t);
  const capPath=contextFile(accountDir);
  fs.mkdirSync(capPath,{recursive:true});
  const exhibit=path.join(capPath,'unchanged');
  fs.writeFileSync(exhibit,'keep');
  const ipc=pagePrefsIpc(profile,profileExports), owner=ipc.caller(), before=ipc.get(owner);
  assert.deepEqual(ipc.set(owner,{contextChars:8000}),{...before,contextCharsSaveFailed:true});
  assert.deepEqual(fs.readdirSync(capPath),['unchanged']);
  assert.equal(fs.readFileSync(exhibit,'utf8'),'keep');
});

test('context cap only acknowledges after successful flush and rename, preserving previous bytes on failure', t => {
  const {profile,accountDir,reopen,profileExports} = fixture(t);
  const ipc=pagePrefsIpc(profile,profileExports), owner=ipc.caller();
  const initial=ipc.set(owner,{contextChars:4000});
  assert.equal(initial.contextChars,4000);
  const file=contextFile(accountDir);
  const raw=fs.readFileSync(file,'utf8');
  const fsync=fs.fsyncSync, rename=fs.renameSync;
  let phase='flush', flushes=0, renames=0;
  const flushing=t.mock.method(fs,'fsyncSync',fd=>{
    flushes++;
    if(phase==='flush') throw new Error('synthetic fsync failure');
    return fsync(fd);
  });
  const moving=t.mock.method(fs,'renameSync',(src,dst)=>{
    if(dst===file) {
      renames++;
      if(phase==='rename') throw new Error('synthetic rename failure');
    }
    return rename(src,dst);
  });
  for (const issue of ['flush','rename']) {
    phase=issue;
    assert.deepEqual(ipc.set(owner,{contextChars:60000}),{...initial,contextCharsSaveFailed:true});
    assert.deepEqual(ipc.get(owner),initial);
    assert.equal(fs.readFileSync(file,'utf8'),raw);
    assert.deepEqual(reopen().loadAccountData('default').aiPage,{contextChars:4000});
    assert.deepEqual(fs.readdirSync(accountDir),['ai-context-chars.json']);
  }
  assert.deepEqual([flushes,renames],[2,1]);
  phase='success';
  assert.deepEqual(ipc.set(owner,{contextChars:60000}),{...initial,contextChars:60000});
  assert.deepEqual(ipc.get(owner),{...initial,contextChars:60000});
  assert.deepEqual([flushes,renames],[3,2]);
  moving.mock.restore();
  flushing.mock.restore();
  assert.deepEqual(reopen().loadAccountData('default').aiPage,{contextChars:60000});
});

test('media permission persistence is account-scoped and does not overwrite unreadable data', t => {
  const { profile, accountDir, reopen } = fixture(t);
  const { createMediaSitePermissions } = require('../../code/src/main/media-site-permissions');
  const site = 'https://example.test:8843';
  function open(p, id = 'default') {
    return createMediaSitePermissions({
      read: () => p.loadAccountMediaPermissions(id),
      write: rows => p.saveAccountMediaPermissions(id, rows),
    });
  }
  const media = open(profile);
  assert.equal(media.allows(site,'media:video'), false);
  assert.equal(media.remember(site,['media:video']), true);
  assert.equal(open(reopen()).allows(site,'media:video'), true);
  assert.equal(open(reopen(),'different-account').allows(site,'media:video'), false);
  assert.equal(open(reopen()).allows('https://example.test','media:video'), false);
  assert.deepEqual(open(reopen()).reset(site), []);
  assert.equal(open(reopen()).allows(site,'media:video'), false);
  const file = path.join(accountDir,'media-permissions.json');
  const malformed = '{ malformed media settings\n';
  fs.writeFileSync(file, malformed);
  const unavailable = open(reopen());
  assert.equal(unavailable.remember(site,['media:audio']), false);
  assert.equal(unavailable.allows(site,'media:audio'), false);
  assert.throws(() => unavailable.reset(site), /Could not read/);
  assert.equal(fs.readFileSync(file,'utf8'), malformed);
});

function historyFixture(t, rows) {
  const {profile, reopen} = fixture(t);
  const id = 'reader', other = 'default';
  const file = path.join(profile.accountDir(id), 'history.json');
  const peer = path.join(profile.accountDir(other), 'history.json');
  for (const target of [file, peer]) {
    fs.mkdirSync(path.dirname(target), {recursive:true});
    fs.writeFileSync(target, typeof rows === 'string' ? rows : JSON.stringify(rows) + '\n');
  }
  const data = profile.loadAccountData(id);
  const cache = new Map([[id, data]]);
  const timer = schedulerFixture(profile, cache);
  const source = fs.readFileSync(require.resolve('../../code/src/main/browser'), 'utf8');
  const sender = {mainFrame:{url:'dexerion://history'}}, handlers = new Map();
  const tabs = new Map([[1, {view:{webContents:sender}}]]);
  const windows = new Map([[1, {accountId:id, win:{}, tabs}]]);
  const section = (start, end) => {
    const from = source.indexOf(start), to = source.indexOf(end, from);
    assert(from >= 0 && to > from);
    return source.slice(from, to);
  };
  new Function('ipcMain', 'windows', 'accountCache', 'profile', 'saveAcc',
    section('  function chromeSender(', '  // Unlike generic internal-page') +
    section('  function accData(', '  function keywordsFor(') +
    section('  function Aof(', '  // The difficulty preference') +
    section("  ipcMain.handle('dex:history',", "  ipcMain.handle('dex:history-clear',")
  )({handle:(name, fn)=>handlers.set(name, fn)}, windows, cache, profile, timer.saveAcc);
  const remove = (url, senderFrame=sender.mainFrame) =>
    handlers.get('dex:history-delete')({sender, senderFrame}, url);
  return {id, data, file, peer, remove, timer, read:()=>reopen().loadAccountData(id)};
}

const nearVisit = {...page, url:page.url + '?keep=1'};
const visits = [page, nearVisit, {...page, at:123}];

test('History Delete refuses a failed flush or replacement before changing the account', t => {
  const {file, data, remove, timer, read} = historyFixture(t, visits);
  const original = fs.readFileSync(file), cached = data.history;
  const sync = fs.fsyncSync, rename = fs.renameSync;
  let phase = 'rename', flushes = 0, attempts = 0;
  t.mock.method(fs, 'fsyncSync', fd => {
    flushes++;
    if (phase === 'flush') throw Error('fixture flush');
    sync(fd);
  });
  t.mock.method(fs, 'renameSync', (src, dest) => {
    attempts++;
    assert.equal(dest, file);
    assert.deepEqual(JSON.parse(fs.readFileSync(src)), [nearVisit]);
    if (phase === 'rename') throw Error('fixture refusal ' + file + page.url);
    rename(src, dest);
  });
  for (phase of ['rename', 'flush']) {
    const result = remove(page.url);
    assert.equal(timer.scheduled.size, 0);
    assert.equal(result, false);
    assert.equal(data.history, cached);
    assert.deepEqual(data.history, visits);
    assert.deepEqual(fs.readFileSync(file), original);
    assert.deepEqual(fs.readdirSync(path.dirname(file)), ['history.json']);
    assert.deepEqual(read().history, visits);
  }
  assert.deepEqual([flushes, attempts], [2,1]);
  phase = 'retry';
  assert.equal(remove(page.url), true);
  assert.deepEqual([flushes, attempts], [3,2]);
  assert.deepEqual(read().history, [nearVisit]);
});

test('History Delete commits exact visits once and keeps queued navigation and bookmarks scoped through quit', t => {
  const {id, file, peer, data, remove, timer, read} = historyFixture(t, visits);
  const originalPeer = fs.readFileSync(peer);
  const rename = fs.renameSync, writes = [];
  t.mock.method(fs, 'renameSync', (src, dest) => {
    writes.push(dest);
    rename(src, dest);
  });
  const navigation = {...page, url:'https://next.test/'};
  data.history.unshift(navigation);
  data.topSites = {[page.url]:{count:2}};
  data.bookmarks = bookmarks;
  timer.saveAcc(id, 'navigation');
  timer.saveAcc(id, 'bookmarks');
  const pending = [...timer.scheduled.keys()];
  assert.throws(()=>remove(page.url, {url:'dexerion://history'}), /denied/);
  assert.equal(remove('https://absent.test/'), true);
  assert.deepEqual(writes, []);
  assert.equal(remove(page.url), true);
  assert.equal(remove(page.url), true);
  assert.deepEqual(writes, [file]);
  assert.deepEqual([...timer.scheduled.keys()], pending);
  const expected = [navigation, nearVisit];
  assert.deepEqual(data.history, expected);
  assert.deepEqual(read().history, expected);
  timer.runTimers();
  assert.deepEqual(writes, [file, file, ...['topsites.json','bookmarks.json'].map(name=>path.join(path.dirname(file), name))]);
  assert.deepEqual(read().history, expected);
  assert.deepEqual(read().topSites, {[page.url]:{count:2}});
  assert.deepEqual(read().bookmarks, bookmarks);
  timer.flushAccounts();
  assert.deepEqual(read().history, expected);
  assert.deepEqual(fs.readFileSync(peer), originalPeer);
});

test('History Delete leaves pending saves intact on refusal and never retries the deletion', t => {
  const {id, file, data, remove, timer, read} = historyFixture(t, visits);
  data.bookmarks = bookmarks;
  timer.saveAcc(id, 'navigation');
  timer.saveAcc(id, 'bookmarks');
  const rename = fs.renameSync, writes = [];
  t.mock.method(fs, 'renameSync', (src, dest) => {
    writes.push(dest);
    if (writes.length === 1) throw Error('refused');
    rename(src, dest);
  });
  assert.equal(remove(page.url), false);
  assert.deepEqual(writes, [file]);
  timer.runTimers();
  assert.deepEqual(writes.map(dest=>path.basename(dest)), ['history.json','history.json','topsites.json','bookmarks.json']);
  assert.deepEqual(read().history, visits);
  assert.deepEqual(read().bookmarks, bookmarks);
});

test('History Delete cannot acknowledge even an absent visit when history was unreadable', t => {
  const {id, file, data, remove, timer} = historyFixture(t, '{broken');
  const rename = fs.renameSync, writes = [];
  t.mock.method(fs, 'renameSync', (src, dest) => {
    writes.push(dest);
    rename(src, dest);
  });
  assert.equal(remove(page.url), false);
  data.history.push(page);
  assert.equal(remove(page.url), false);
  assert.deepEqual(data.history, [page]);
  assert.deepEqual(writes, []);
  timer.saveAcc(id, 'navigation');
  timer.runTimers();
  assert.deepEqual(writes, [path.join(path.dirname(file), 'topsites.json')]);
  assert.equal(fs.readFileSync(file, 'utf8'), '{broken');
});

// Run the real default/list IPC and paired ProfileStore methods. No native
// window is needed: the fixture owns only a caller and the existing notice.
function defaultAccountFixture(t) {
  const f = fixture(t), {profile, root} = f, handlers = new Map(), effects = [];
  const file = path.join(root, 'accounts.json'), tabs = path.join(root, 'tabs.json');
  const saveSoon = t.mock.method(profile, 'saveSoon', () => {});
  const source = fs.readFileSync(require.resolve('../../code/src/main/browser'), 'utf8');
  const sender = {}, win = {}, S = profile.data;
  function select(first, last) {
    const a = source.indexOf(first), b = source.indexOf(last, a + first.length);
    assert(a >= 0 && b > a, 'expected production account IPC source');
    return source.slice(a, b);
  }
  new Function('ipcMain', 'needChrome', 'profile', 'getAccountMeta', 'broadcastState',
    'showBrowserDialog', 'S', 'listAccounts', 'accountPublic',
    select("  ipcMain.handle('dex:account-list',", "  ipcMain.handle('dex:account-create',") +
    select("  ipcMain.handle('dex:account-default',", "  ipcMain.handle('dex:account-delete',")
  )({handle:(name, cb)=>handlers.set(name, cb)}, e => {
      assert.equal(e, sender);
      return {st:{win}};
    }, profile, id => S.accounts.find(a => a.id === id),
    () => effects.push(['broadcast', S.defaultAccountId]),
    (owner, {message}, settings) => {
      assert.equal(owner, win); assert.equal(settings, S.settings);
      effects.push(['notice', message]);
      return Promise.resolve();
    }, S, () => S.accounts, id => ({id}));
  return {...f, file, tabs, effects, saveSoon, selectDefault:id=>handlers.get('dex:account-default')(sender,id),
    badge:()=>handlers.get('dex:account-list')(sender).defaultAccountId};
}
const defaultAccountRows = [{id:'default',name:'Personal'}, {id:'work-1',name:'Work'}];
const defaultAccountTabs = {windows:[{accountId:'work-1', tabs:[{url:'https://example.test/work'}]}]};
function seedDefaultRegistry(f) {
  fs.writeFileSync(f.file, '\uFEFF' + JSON.stringify({accounts:defaultAccountRows,defaultAccountId:'default'}) + '\n');
  fs.writeFileSync(f.tabs, JSON.stringify(defaultAccountTabs) + '\n');
  f.profile.load();
}

test('Make default acknowledges only a flushed registry replacement and leaves existing session files untouched', t => {
  const f = defaultAccountFixture(t);
  seedDefaultRegistry(f);
  const prior = fs.readFileSync(f.file), session = fs.readFileSync(f.tabs);
  const actualFlush = fs.fsyncSync, actualRename = fs.renameSync;
  let phase = 'flush', flushes = 0, renames = 0;
  t.mock.method(fs, 'fsyncSync', fd => {
    flushes++;
    if (phase === 'flush') throw Error('fixture flush refusal');
    actualFlush(fd);
  });
  t.mock.method(fs, 'renameSync', (from, to) => {
    ++renames; assert.equal(to, f.file);
    assert.deepEqual(JSON.parse(fs.readFileSync(from)), {accounts:defaultAccountRows,defaultAccountId:'work-1'});
    if (phase === 'rename') throw Error('fixture registry lock');
    actualRename(from,to);
  });
  for (phase of ['flush','rename']) {
    assert.equal(f.selectDefault('work-1'), false);
    assert.equal(f.badge(), 'default'); // Accounts reload obtains its Default badge here.
    assert.deepEqual(fs.readFileSync(f.file), prior);
    assert.deepEqual(fs.readFileSync(f.tabs), session);
    assert.equal(fs.readdirSync(f.root).some(n=>n.startsWith('accounts.json.') && n.endsWith('.tmp')), false);
  }
  assert.deepEqual(f.effects.map(([kind])=>kind), ['notice','notice']);
  assert.equal(f.saveSoon.mock.callCount(),0);
  assert.deepEqual([flushes,renames],[2,1]);
  phase = 'retry';
  assert.equal(f.selectDefault('work-1'), true);
  assert.equal(f.badge(), 'work-1');
  assert.deepEqual(f.effects.at(-1), ['broadcast','work-1']);
  assert.deepEqual([flushes,renames],[3,2]);
  assert.deepEqual(fs.readFileSync(f.tabs), session);
  const reopen = f.reopen(); reopen.load();
  assert.equal(reopen.data.defaultAccountId,'work-1');
  assert.deepEqual(reopen.data.tabs, defaultAccountTabs);
});

test('Make default refuses an unobserved registry edit, loss, or unreadable result and retains the current badge', t => {
  const f = defaultAccountFixture(t);
  seedDefaultRegistry(f);
  const before = fs.readFileSync(f.file);
  const session = fs.readFileSync(f.tabs);
  const otherBytes = Buffer.from(JSON.stringify({accounts:[...defaultAccountRows,{id:'third',name:'Trip'}],defaultAccountId:'default'}));
  for (const raw of [otherBytes, Buffer.from('{truncated registry')]) {
    fs.writeFileSync(f.file, raw);
    assert.equal(f.selectDefault('work-1'), false);
    assert.equal(f.badge(),'default');
    assert.deepEqual(fs.readFileSync(f.file),raw);
  }
  fs.unlinkSync(f.file);
  assert.equal(f.selectDefault('work-1'), false);
  assert.equal(fs.existsSync(f.file),false);
  fs.writeFileSync(f.file,before);
  const read = fs.readFileSync;
  const unavailable = t.mock.method(fs,'readFileSync',(target,...args)=>{
    if (target === f.file) throw Object.assign(Error('temporary fixture read lock'),{code:'EIO'});
    return read(target,...args);
  });
  assert.equal(f.selectDefault('work-1'),false);
  unavailable.mock.restore();
  assert.deepEqual(fs.readFileSync(f.file), before);
  assert.deepEqual(fs.readFileSync(f.tabs), session);
  assert.equal(f.badge(),'default');
  assert.deepEqual(f.effects.map(([kind])=>kind), ['notice','notice','notice','notice']);
  assert.equal(f.selectDefault('work-1'),true); // Explicit retry after restoration of exact observed registry.
});

test('Make default can persist a just-created account when the unpaired first-run registry was truly absent', t => {
  const f = defaultAccountFixture(t);
  f.profile.load();
  assert.equal(fs.existsSync(f.file),false);
  assert.equal(f.profile.accountRegistryNeedsRecovery,false);
  assert.throws(()=>f.selectDefault('unknown'),/unknown account/);
  f.profile.data.accounts.push(defaultAccountRows[1]); // In-memory create before the ordinary debounce.
  assert.equal(f.selectDefault('work-1'),true);
  assert.equal(fs.existsSync(f.tabs),false);
  const next = f.reopen(); next.load();
  assert.equal(next.data.defaultAccountId,'work-1');
  assert.deepEqual(next.data.accounts.map(a=>a.id),['default','work-1']);
});

test('Make default does not populate a missing registry over a restored named session', t => {
  const f = defaultAccountFixture(t);
  const raw = JSON.stringify(defaultAccountTabs);
  fs.writeFileSync(f.tabs,raw);
  f.profile.load();
  assert.equal(f.profile.accountRegistryNeedsRecovery,true);
  assert.throws(()=>f.selectDefault('default'),/could not be read/);
  assert.equal(fs.existsSync(f.file),false);
  assert.equal(fs.readFileSync(f.tabs,'utf8'),raw);
  assert.deepEqual(f.effects,[]);
});

// Activate exactly the Settings checkbox's production change binding. The
// elements are inert; the enrolled fixture below uses the real profile files.
function bookmarkBarTransactionFixture(t) {
  const f = fixture(t), { profile, root } = f, S = profile.data, handlers = new Map(), requests = [];
  const browser = fs.readFileSync(require.resolve('../../code/src/main/browser'), 'utf8');
  const settingsPage = fs.readFileSync(path.join(__dirname, '../../code/src/renderer/pages/settings.html'), 'utf8');
  const docFrame = {url:'dexerion://settings/'}, sender = {mainFrame:docFrame};
  const owner = {sender, senderFrame:docFrame};
  function select(source, start, stop) {
    const from=source.indexOf(start), to=source.indexOf(stop, from+start.length);
    assert(from>=0 && to>from, 'expected exact Settings code');
    return source.slice(from,to);
  }
  const scope = {
    ipcMain:{handle:(name,cb)=>handlers.set(name,cb)}, needChrome:()=>({}), S,
    profile:{saveSettingsPatch(change,opts){
      requests.push({change:{...change}, strict:opts.requireFlush});
      return profile.saveSettingsPatch(change,opts);
    }}, SEARCH_ENGINES:f.profileExports.SEARCH_ENGINES,
    textSize:require('../../code/src/main/text-size'), uiZoom:require('../../code/src/main/ui-zoom'),
    appearancePatch:require('../../code/src/main/appearance').appearancePatch, windows:new Map(),
  };
  new Function(...Object.keys(scope),
    select(browser,"  ipcMain.handle('dex:settings',","  function announceSessionRestore") +
    select(browser,"  ipcMain.handle('dex:settings-save',","  // ---------- Focus Timer")
  )(...Object.values(scope));
  const file = path.join(root,'settings.json'), initial = {...S.settings,
    showBookmarksBar:false, opaqueFixture:'keep'}; // Preserve unrelated settings as well as unrelated files.
  const baseline = JSON.stringify(initial) + '\n';
  fs.writeFileSync(file, baseline);
  Object.assign(S.settings,initial);
  const scopes = new Map([
    [path.join(root,'tabs.json'),'{"windows":[{"accountId":"default","tabs":[{"url":"about:blank"}]}]}\n'],
    [path.join(root,'focus.json'),'{"modes":[{"id":"owned-fixture"}]}\n'],
    [path.join(f.accountDir,'bookmarks.json'),'{"roots":{"bar":[],"other":[]}}\n'],
  ]);
  fs.mkdirSync(f.accountDir,{recursive:true});
  for(const [p, bytes] of scopes)fs.writeFileSync(p,bytes);
  const bar = {checked:false};
  const toast = {textContent:'', error:false, classList:{
    toggle(name, value){assert.equal(name,'err');toast.error=Boolean(value);},add(){},remove(){},
  }};
  const document = {getElementById(id){ if(id==='bar')return bar;assert.equal(id,'saved');return toast; }};
  const window = {dexerion:{invoke:async(name,...args)=>handlers.get(name)(owner,...args)}};
  new Function('document','window','s','setTimeout','clearTimeout',
    select(settingsPage,"function toast(msg,err,owner){","function paintTheme(){") +
    select(settingsPage,"  const settingsRevision=new Map();","  for(const [id,key,type] of [") +
    '\nbindField("bar","showBookmarksBar","flag");'
  )(document,window,S.settings,()=>1,()=>{});
  return {...f,file,baseline,scopes,bar,toast,requests,owner,
    invoke:(patch, event = owner)=>handlers.get('dex:settings-save')(event,patch)};
}

test('Show bookmarks bar reports Saved only after its settings flush and replacement', async t => {
  const f = bookmarkBarTransactionFixture(t);
  const open=fs.openSync, flush=fs.fsyncSync, rename=fs.renameSync, fds=new Set(), stages=[];
  let fault;
  t.mock.method(fs,'openSync',(p,...args)=>{
    const fd=open(p,...args);
    if(typeof p==='string' && p.startsWith(f.file) && p.endsWith('.tmp'))fds.add(fd);
    return fd;
  });
  const close=fs.closeSync;
  t.mock.method(fs,'closeSync',fd=>{fds.delete(fd);return close(fd);});
  t.mock.method(fs,'fsyncSync',fd=>{
    if(fds.has(fd)){
      stages.push('flush');
      if(fault==='flush')throw Object.assign(Error('fixture flush refusal'),{code:'EIO'});
    }
    return flush(fd);
  });
  t.mock.method(fs,'renameSync',(from,to)=>{
    if(to===f.file){
      stages.push('replace');
      if(fault==='rename')throw Object.assign(Error('fixture replace refusal'),{code:'EPERM'});
    }
    return rename(from,to);
  });
  assert.deepEqual(f.requests,[]);
  for(fault of ['flush','rename','healthy']){
    stages.length=0;
    f.bar.checked=true;
    await f.bar.onchange();
    const success=fault==='healthy';
    // On the stock flush-red arm this is exactly "Saved", not that readback failed.
    assert.equal(f.toast.error,!success,`unexpected acknowledgement after ${fault}: ${f.toast.textContent}`);
    assert.equal(f.toast.textContent,success?'Saved':'Could not save your settings.');
    assert.deepEqual(stages,fault==='flush'?['flush']:['flush','replace']);
    assert.equal(f.bar.checked,success);
    assert.equal(f.profile.data.settings.showBookmarksBar,success);
    const bytes=fs.readFileSync(f.file,'utf8');
    if(!success)assert.equal(bytes,f.baseline);
    assert.equal(JSON.parse(bytes).showBookmarksBar,success);
    assert.equal(JSON.parse(bytes).opaqueFixture,'keep');
    for(const [p, raw] of f.scopes)assert.equal(fs.readFileSync(p,'utf8'),raw);
    assert.deepEqual(fs.readdirSync(f.root).filter(name=>name.endsWith('.tmp')),[]);
  }
  assert.deepEqual(f.requests,[true,true,true].map(strict=>({change:{showBookmarksBar:true},strict})));
});

test('the bookmarks acknowledgement does not affect generic or non-Settings saves', t => {
  const f = bookmarkBarTransactionFixture(t);
  const other={url:'dexerion://newtab'};
  const shellLike={sender:{mainFrame:other},senderFrame:other};
  const childLike={...f.owner,senderFrame:{url:'dexerion://settings/'}};
  f.invoke({searchEngine:'duckduckgo'});
  f.invoke({showBookmarksBar:true, searchEngine:'bing'});
  f.invoke({showBookmarksBar:false},shellLike);
  f.invoke({showBookmarksBar:true},childLike);
  f.invoke({uiZoom:5});
  assert.deepEqual(f.requests.map(row=>row.strict),[false,false,false,false,true]);
});
