'use strict';

const fs = require('node:fs');
const path = require('node:path');

function extensionRule(value) {
  if (typeof value !== 'string' || value.length > 24) return null;
  const clean = value.trim().toLowerCase().replace(/^\./, '');
  return /^[a-z0-9]{1,12}$/.test(clean) ? clean : null;
}

function nativeDirectory(folder) {
  if (typeof folder !== 'string' || folder.length > 4096 || folder.includes('\0') || !path.isAbsolute(folder)) return null;
  try {
    const resolved = fs.realpathSync.native(folder);
    if (!fs.statSync(resolved).isDirectory()) return null;
    fs.accessSync(resolved, fs.constants.W_OK);
    return resolved;
  } catch { return null; }
}

const pathKey = (p) => process.platform === 'win32' ? p.toLowerCase() : p;

function storedRule(value) {
  if (!value || Object.keys(value).length !== 2 || !Object.hasOwn(value, 'extension') || !Object.hasOwn(value, 'folder')) return null;
  const extension = extensionRule(value.extension);
  const folder = value.folder;
  if (!extension || typeof folder !== 'string' || folder.length > 4096 || folder.includes('\0') || !path.isAbsolute(folder)) return null;
  return { extension, folder };
}

function routedDirectory(rule, safeFilename) {
  if (!rule || path.extname(safeFilename).slice(1).toLowerCase() !== rule.extension) return null;
  const resolved = nativeDirectory(rule.folder);
  // Do not recreate a removed directory or follow a new symlink/junction to
  // somewhere the user did not select. Unmatched/unavailable uses the default.
  return resolved && pathKey(resolved) === pathKey(rule.folder) ? resolved : null;
}

const MAX_SAVE_NUMBER = 1000;
const MAX_NAME_BYTES = 255 - Buffer.byteLength(` (${MAX_SAVE_NUMBER})`);
const MAX_NAME_UNITS = 180;
const reservedDevice = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?: *\.|$)/i;

function truncateName(value, bytes, units) {
  if (value.length <= units && Buffer.byteLength(value) <= bytes) return value;
  let end = 0;
  for (const point of value) {
    bytes -= Buffer.byteLength(point);
    if (bytes < 0 || end + point.length > units) break;
    end += point.length;
  }
  return value.slice(0, end);
}

function safeDownloadName(value) {
  let name = path.win32.basename(path.posix.basename(String(value || '').trim()));
  name = name.replace(/[<>:"/\\|?*\x00-\x1F]/g, '_').replace(/[. ]+$/, '');
  if (reservedDevice.test(name)) name = '_' + name;
  const ext = path.extname(name);
  // Keep a normal terminal extension (including its case) for download routing.
  // Pathological extensions must not consume the whole filename budget.
  const suffix = Buffer.byteLength(ext) <= 24 ? ext : '';
  const stem = suffix ? name.slice(0, -suffix.length) : name;
  const fit = prefix => {
    const base = truncateName(prefix + stem, MAX_NAME_BYTES - Buffer.byteLength(suffix), MAX_NAME_UNITS - suffix.length);
    return (suffix ? base : base.replace(/[. ]+$/, '')) + suffix;
  };
  const result = fit('');
  // Truncation must not turn a name into a Windows device name.
  return (reservedDevice.test(result) ? fit('_') : result) || 'download';
}

function savePathKeys(file, directories) {
  if (typeof file !== 'string' || !path.isAbsolute(file)) return [];
  const absolute = path.resolve(file);
  const dir = path.dirname(absolute);
  if (!directories.has(dir)) {
    let resolved = dir;
    try { resolved = fs.realpathSync.native(dir); } catch {}
    directories.set(dir, resolved);
  }
  const lexical = pathKey(absolute);
  const canonical = pathKey(path.join(directories.get(dir), path.basename(absolute)));
  return canonical === lexical ? [lexical] : [lexical, canonical];
}

function sameSavePath(first, second, directories = new Map()) {
  if (typeof first !== 'string' || typeof second !== 'string' ||
      pathKey(path.basename(first)) !== pathKey(path.basename(second))) return false;
  if (!path.isAbsolute(first) || !path.isAbsolute(second)) return false;
  if (pathKey(path.resolve(first)) === pathKey(path.resolve(second))) return true;
  const keys = savePathKeys(first, directories);
  return savePathKeys(second, directories).some(key => keys.includes(key));
}

function uniqueSavePath(dir, safeFilename, running) {
  const ext = path.extname(safeFilename);
  const stem = path.basename(safeFilename, ext);
  // Old records may retain a directory alias. Resolve each directory once
  // and reserve that filename even if its previous file is now missing.
  const directories = new Map();
  const exact = pathKey(safeFilename), prefix = pathKey(stem) + ' (', suffix = ')' + pathKey(ext);
  const taken = new Set(running.flatMap(file => {
    if (typeof file !== 'string') return [];
    const name = pathKey(path.basename(file));
    const numbered = name.startsWith(prefix) && name.endsWith(suffix) &&
      /^(?:[1-9][0-9]{0,2}|1000)$/.test(name.slice(prefix.length, -suffix.length));
    return name === exact || numbered ? savePathKeys(file, directories) : [];
  }));
  for (let n = 0; n <= MAX_SAVE_NUMBER; n++) {
    const candidate = path.join(dir, n ? `${stem} (${n})${ext}` : safeFilename);
    if (savePathKeys(candidate, directories).some(key => taken.has(key))) continue;
    try { fs.lstatSync(candidate); } catch (err) {
      // Dangling symlinks or inaccessible files are not available slots.
      if (err.code === 'ENOENT') return candidate;
      return null;
    }
  }
  return null;
}

module.exports = { extensionRule, nativeDirectory, storedRule, routedDirectory, safeDownloadName, uniqueSavePath, sameSavePath };
