'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createRequire } = require('node:module');
const { syntheticKeyring } = require('./synthetic-keyring.cjs');
const storage = require('../../code/src/main/secret-storage');
const { createCredentialVault } = require('../../code/src/main/credential-vault');

function dir(t) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'dex-synthetic-secrets-'));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
}
function withElectron(name, electron) {
  const file = require.resolve('../../code/src/main/' + name);
  const local = createRequire(file);
  const m = { exports: {} };
  new Function('require', 'module', '__dirname', fs.readFileSync(file, 'utf8'))(
    id => id === 'electron' ? electron : local(id), m, path.dirname(file));
  return m.exports;
}
const login = { origin: 'https://example.test', username: 'tester', updatedAt: 2 };
const password = 'synthetic-🔐-password';
const legacyLogin = { ...login, secret: { enc: false, data: Buffer.from(password).toString('base64') } };

test('backend policy rejects basic/unknown Linux, unavailable and throwing APIs; Windows/macOS need no Linux API', () => {
  for (const backend of ['basic_text', 'unknown', '', 'not-recognised', undefined]) {
    assert.equal(storage.secureBackend({ isEncryptionAvailable: () => true, getSelectedStorageBackend: () => backend }, 'linux'), false);
  }
  assert.equal(storage.secureBackend({ isEncryptionAvailable() { throw Error(); } }, 'linux'), false);
  for (const backend of ['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6']) {
    assert.equal(storage.secureBackend({ isEncryptionAvailable: () => true, getSelectedStorageBackend: () => backend }, 'linux'), true);
  }
  for (const os of ['win32', 'darwin']) assert.equal(storage.secureBackend({ isEncryptionAvailable: () => true }, os), true);
});

test('ordinary profile saves leave locked legacy password bytes alone; unlock migrates, reopens and deletes durably', t => {
  const root = dir(t), keyring = syntheticKeyring();
  let unlocked = false;
  keyring.isEncryptionAvailable = () => unlocked;
  const { ProfileStore } = withElectron('profile', { safeStorage: keyring, app: { getPath: () => root } });
  const profile = new ProfileStore(), d = profile.accountDir('default');
  fs.mkdirSync(d, { recursive: true });
  const file = path.join(d, 'logins.json');
  const old = JSON.stringify([legacyLogin]);
  fs.writeFileSync(file, old);
  profile.load(); // Includes first-run seeding without overwriting logins.
  const a = profile.loadAccountData('default');
  const vault = createCredentialVault(keyring);
  assert.deepEqual(a.logins, [legacyLogin]);
  a.history.push({ url: 'https://example.test' });
  assert.equal(profile.saveAccountData('default', a), true);
  assert.equal(fs.readFileSync(file, 'utf8'), old);
  assert.equal(vault.importLegacyRows('default', a.logins), null);
  unlocked = true;
  const [r] = vault.importLegacyRows('default', a.logins);
  const scope = { profileId:'default', origin:r.origin, username:r.username };
  assert.equal(vault.open(scope, r.secret), password);
  assert.equal(vault.open({ ...scope, profileId:'other' }, r.secret), null);
  assert.ok(profile.saveAccountLogins('default', [r]));
  assert.equal(r.origin, login.origin);
  assert.equal(r.updatedAt, 2);
  const encrypted = fs.readFileSync(file, 'utf8');
  assert.ok(!encrypted.includes(password) && !encrypted.includes(legacyLogin.secret.data));
  const again = profile.loadAccountData('default');
  assert.deepEqual(again.logins, [r]);
  assert.equal(fs.readFileSync(file, 'utf8'), encrypted); // idempotent
  assert.deepEqual(profile.loadAccountData('other').logins, []);
  assert.ok(profile.saveAccountLogins('default', []));
  assert.deepEqual(profile.loadAccountData('default').logins, []);
});


test('loading malformed bookmark roots preserves intact roots and unrelated account records', t => {
  const root = dir(t);
  const { ProfileStore } = withElectron('profile', { app: { getPath: () => root } });
  const profile = new ProfileStore(), account = profile.accountDir('default');
  fs.mkdirSync(account, { recursive: true });
  const file = path.join(account, 'bookmarks.json');
  const history = [{url:'https://example.test', title:'Unaffected'}];
  fs.writeFileSync(path.join(account,'history.json'), JSON.stringify(history));
  for (const bad of [null, [], {roots:null}, {roots:['unexpected']}, {roots:'unexpected'}]) {
    const raw = JSON.stringify(bad);
    fs.writeFileSync(file, raw);
    const data = profile.loadAccountData('default');
    assert.deepEqual(data.bookmarks,{roots:{bar:[],other:[]}});
    assert.deepEqual(data.history, history);
    assert.equal(fs.readFileSync(file,'utf8'), raw, 'loading does not write to disk');
  }
  const valid = [{id:'retained',url:'https://example.test',title:'Retained'}];
  const legacy = {roots:{bar:valid,other:null,custom:valid}, legacy:true};
  fs.writeFileSync(file, JSON.stringify(legacy));
  assert.deepEqual(profile.loadAccountData('default').bookmarks,
    {roots:{bar:valid,other:[],custom:valid},legacy:true});
});

test('mixed or corrupt password records never partially migrate; encryption mismatch and write failure leave source untouched; retry succeeds', t => {
  const file = path.join(dir(t), 'logins.json'), keyring = syntheticKeyring();
  const put = v => fs.writeFileSync(file, JSON.stringify(v));
  const read = () => fs.readFileSync(file, 'utf8');
  for (const bad of [{ enc: false, data: 'bad%' }, { enc: true, data: 'dG9ybgo=' }, { enc: false, data: '/w==' }, {}]) {
    put([legacyLogin, { ...login, secret: bad }]);
    const before = read();
    assert.throws(() => storage.loadLogins(keyring, file));
    assert.equal(read(), before);
  }
  put([legacyLogin]);
  const before = read();
  assert.throws(() => storage.loadLogins({ ...keyring, decryptString: () => 'mismatch' }, file), /not save/);
  const rename = t.mock.method(fs, 'renameSync', () => { throw Error(password); });
  assert.throws(() => storage.loadLogins(keyring, file), err => !err.message.includes(password));
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['logins.json']);
  assert.equal(read(), before);
  rename.mock.restore();
  assert.equal(storage.open(keyring, storage.loadLogins(keyring, file)[0].secret), password);
});

test('AI public API: locked legacy/marked-encrypted/corrupt config cannot be cleared or overwritten; unlocking migrates original object', t => {
  const root = dir(t), file = path.join(root, 'ai-config.json'), keyring = syntheticKeyring();
  let unlocked = false;
  keyring.isEncryptionAvailable = () => unlocked;
  const { createAi } = withElectron('ai', { safeStorage: keyring });
  const ai = () => createAi({ profile: { dir: root } });
  const original = { key: 'fake-KEY-1234', model: 'model1', unused: 'old field' };
  for (const format of [original, { plain: JSON.stringify(original) }]) {
    unlocked = false;
    fs.writeFileSync(file, JSON.stringify(format));
    const before = fs.readFileSync(file, 'utf8'), app = ai();
    assert.throws(() => app.status(), /Unlock/);
    assert.throws(() => app.save({ key: '' }), /Unlock/);
    assert.equal(fs.readFileSync(file, 'utf8'), before);
    unlocked = true;
    assert.equal(app.status().hasKey, true);
    assert.deepEqual(storage.loadAiConfig(keyring, file), original);
    assert.ok(!fs.readFileSync(file, 'utf8').includes(original.key));
    assert.equal(ai().status().keyMasked.endsWith('1234'), true);
    unlocked = false;
    assert.throws(() => app.status(), /Unlock/); // cache cannot bypass a lock
    const encrypted = fs.readFileSync(file, 'utf8');
    assert.throws(() => ai().save({ key: 'different' }), /Unlock/);
    assert.equal(fs.readFileSync(file, 'utf8'), encrypted);
    unlocked = true;
    assert.equal(app.save({ key: '' }).hasKey, false);
  }
  for (const bad of ['{broken', '{"enc":true,"data":"bad"}', '{"plain":"bad"}']) {
    fs.writeFileSync(file, bad);
    assert.throws(() => ai().save({ key: '' }), /Could not read/);
    assert.equal(fs.readFileSync(file, 'utf8'), bad);
  }
});

test('old encrypted envelopes are rewrapped once and remain readable; no plaintext on an unavailable fresh profile', t => {
  const root = dir(t), file = path.join(root, 'ai-config.json'), keyring = syntheticKeyring();
  const ai = () => withElectron('ai', { safeStorage: keyring }).createAi({ profile: { dir: root } });
  const old = { providers: { nim: { key: 'fixture-not-real' } } };
  fs.writeFileSync(file, JSON.stringify({ enc: true, data: keyring.encryptString(JSON.stringify(old)).toString('base64') }));
  assert.equal(ai().status().hasKey, true);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).osKeychain, 1);
  fs.unlinkSync(file);
  keyring.isEncryptionAvailable = () => false;
  const fresh = ai();
  assert.equal(fresh.status().hasKey, false);
  assert.throws(() => fresh.save({ key: 'fixture-not-real' }), /Unlock/);
  assert.ok(!fs.existsSync(file));
});
