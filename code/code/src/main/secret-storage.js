// Only this module knows how to import the former plaintext/base64 formats.
// Use the checked synchronous backend used by existing Dexerion credentials:
// Electron 44's asynchronous Linux API also has a fallback key provider.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const LOCKED = 'Secure storage is unavailable. Unlock your system keychain and try again.';
const UNREADABLE = 'Could not read the saved credentials. The original file has been kept.';
const UNSAVED = 'Could not save the credentials securely. The original file has been kept.';
const linuxBackends = new Set(['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6']);

function secureBackend(storage, platform = process.platform) {
  try {
    return Boolean(storage.isEncryptionAvailable()) &&
      (platform !== 'linux' || linuxBackends.has(storage.getSelectedStorageBackend()));
  } catch { return false; }
}

function requireBackend(storage) {
  if (!secureBackend(storage)) throw new Error(LOCKED);
}

function bytes(value) {
  if (typeof value !== 'string' || !value.length) throw new Error(UNREADABLE);
  const b = Buffer.from(value, 'base64');
  if (b.toString('base64') !== value) throw new Error(UNREADABLE);
  return b;
}

function open(storage, record) {
  requireBackend(storage);
  try {
    if (record.enc !== true) throw new Error();
    return storage.decryptString(bytes(record.data));
  } catch { throw new Error(UNREADABLE); }
}

function seal(storage, plain) {
  requireBackend(storage);
  try {
    const b = storage.encryptString(plain);
    if (!Buffer.isBuffer(b) || !b.length || storage.decryptString(b) !== plain) throw new Error();
    return { enc: true, data: b.toString('base64'), osKeychain: 1 };
  } catch { throw new Error(UNSAVED); }
}

function read(file, missing) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); }
  catch (err) {
    if (err.code === 'ENOENT') return missing;
    throw new Error(UNREADABLE);
  }
}

// Commit only ciphertext. Leave the original file untouched until the entire
// candidate has been flushed, closed, and read back unchanged.
function commit(file, value) {
  const tmp = file + '.' + randomUUID() + '.tmp';
  let fd;
  let created = false;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const text = JSON.stringify(value);
    fd = fs.openSync(tmp, 'wx', 0o600);
    created = true;
    fs.writeFileSync(fd, text);
    fs.fsyncSync(fd);
    fs.closeSync(fd); fd = undefined;
    if (fs.readFileSync(tmp, 'utf8') !== text) throw new Error();
    fs.renameSync(tmp, file);
    created = false;
  } catch { throw new Error(UNSAVED); }
  finally {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch {} }
    if (created) { try { fs.unlinkSync(tmp); } catch {} }
  }
}

function loadLogins(storage, file) {
  const rows = read(file, []);
  if (!Array.isArray(rows)) throw new Error(UNREADABLE);
  let changed = false;
  const next = rows.map(row => {
    const s = row && row.secret;
    if (!s || typeof s.enc !== 'boolean') throw new Error(UNREADABLE);
    requireBackend(storage);
    if (s.enc && s.osKeychain === 1) {
      // Leave a damaged or unavailable file intact rather than replacing it
      // with an empty list on a later save.
      open(storage, s);
      return row;
    }
    const plain = s.enc ? open(storage, s) : bytes(s.data).toString('utf8');
    if (!s.enc && Buffer.from(plain).toString('base64') !== s.data) throw new Error(UNREADABLE);
    changed = true;
    return { ...row, secret: seal(storage, plain) };
  });
  if (changed) commit(file, next);
  return next;
}

function saveLogins(storage, file, rows) {
  requireBackend(storage);
  if (!Array.isArray(rows) || rows.some(row => !row?.secret?.enc || row.secret.osKeychain !== 1)) {
    throw new Error(UNSAVED);
  }
  commit(file, rows);
}

function loadAiConfig(storage, file) {
  const missing = Symbol();
  const raw = read(file, missing);
  if (raw === missing) return null;
  requireBackend(storage);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(UNREADABLE);
  let cfg;
  try {
    if (raw.enc === true) cfg = JSON.parse(open(storage, raw));
    else if (typeof raw.plain === 'string') cfg = JSON.parse(raw.plain);
    else if ('key' in raw || 'model' in raw || 'providers' in raw) cfg = raw;
    else throw new Error();
    if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) throw new Error();
  } catch { throw new Error(UNREADABLE); }
  // Preserve the complete original object during migration, even provider
  // rows and fields that this version doesn't currently use.
  if (raw.enc !== true || raw.osKeychain !== 1) saveAiConfig(storage, file, cfg);
  return cfg;
}

function saveAiConfig(storage, file, cfg) {
  commit(file, seal(storage, JSON.stringify(cfg)));
}

module.exports = { secureBackend, requireBackend, open, seal, loadLogins, saveLogins, loadAiConfig, saveAiConfig };
