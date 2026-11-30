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
  new Function('require', 'module', '__dirname', fs.readFileSync(file, 'utf8'))(
    id => id === 'electron' ? { app: { getPath: () => root } } : local(id), module, path.dirname(file));
  const profile = new module.exports.ProfileStore();
  const accountDir = profile.accountDir('default');
  return { profile, root, accountDir };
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

test('a sidebar theme change preserves unrelated disk settings and rejects corrupt or invalid input', t => {
  const {profile}=fixture(t);
  fs.mkdirSync(profile.dir,{recursive:true});
  const file=profile._path('settings');
  fs.writeFileSync(file,JSON.stringify({theme:'dark',accent:'#fff',custom:{a:1}}));
  assert.equal(profile.saveThemePreference('light'),true);
  assert.deepEqual(JSON.parse(fs.readFileSync(file,'utf8')),{theme:'light',accent:'#fff',custom:{a:1}});
  assert.equal(profile.data.settings.theme,'light');
  fs.writeFileSync(file,'{bad');
  assert.equal(profile.saveThemePreference('dark'),false);
  assert.equal(profile.saveThemePreference('invalid'),false);
  assert.equal(fs.readFileSync(file,'utf8'),'{bad');
  assert.equal(profile.data.settings.theme,'light');
});

test('Dexi stars only the bookmark store, preserves folder placement and fails closed on unreadable data', t=>{
  const {star}=require('../../code/src/main/dexi-bookmark-store');
  const {profile,accountDir}=fixture(t);fs.mkdirSync(accountDir,{recursive:true});
  const file=path.join(accountDir,'bookmarks.json'),misc=path.join(accountDir,'history.json');
  const before='[{"fixture":"untouched"}]';fs.writeFileSync(misc,before);
  fs.writeFileSync(file,JSON.stringify({roots:{bar:[bookmark],other:[]}}));
  const A=profile.loadAccountData('default'),notifications=[];
  const add=(A,url)=>star('default',A,{tab:{title:'Page'},url},profile,id=>notifications.push(id));
  assert.equal(add(A,bookmark.url),false);
  assert.equal(add(A,'https://example.test/new'),true);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)),A.bookmarks);
  assert.deepEqual(A.bookmarks.roots.bar,[bookmark]);assert.equal(fs.readFileSync(misc,'utf8'),before);
  fs.writeFileSync(file,'{broken');
  const broken=profile.loadAccountData('default'),memory=broken.bookmarks;
  assert.throws(()=>add(broken,'https://example.test/again'),/Could not save/);
  assert.equal(broken.bookmarks,memory);assert.equal(fs.readFileSync(file,'utf8'),'{broken');
  assert.deepEqual(notifications,['default']);
});
