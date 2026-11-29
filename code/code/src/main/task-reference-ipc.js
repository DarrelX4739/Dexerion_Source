'use strict';

const fs = require('node:fs');
const path = require('node:path');
const PAGE = 'dexerion://task-references';
const FIELDS = new Set(['id', 'url', 'site', 'title', 'savedAt']);
const MAX_FILE = 2 * 1024 * 1024;
const MAX_STAGE_AGE = 10 * 60 * 1000;
const fail = reason => ({ ok: false, reason });

function isReferencesPage(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'dexerion:' && u.hostname === 'task-references' &&
      !u.username && !u.password && !u.port && ['', '/', '/task-references.html'].includes(u.pathname);
  } catch { return false; }
}

function loadIndex(file, model) {
  let stat;
  try { stat = fs.lstatSync(file); }
  catch (err) { if (err.code === 'ENOENT') return {}; throw err; }
  if (!stat.isFile() || stat.size > MAX_FILE) throw Error('Invalid references file');
  // Bound actual bytes, including if a concurrent external write changes size.
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const data = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < data.length) {
      const n = fs.readSync(fd, data, offset, data.length-offset, offset);
      if (!n) throw Error('Incomplete references file');
      offset += n;
    }
    if (fs.readSync(fd, Buffer.alloc(1), 0, 1, offset)) throw Error('Changed references file');
    const raw = JSON.parse(data.toString('utf8').replace(/^\uFEFF/, ''));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw Error('Invalid references index');
    const clean = model.sanitizeTaskReferences(raw);
    // An incompatible/corrupt record is not an empty list. Never discard a
    // malformed sibling as a side effect of a subsequent unrelated attachment.
    if (Object.keys(raw).some(id => !Object.hasOwn(clean, id) || !Array.isArray(raw[id]) ||
        clean[id].length !== raw[id].length || raw[id].some(row => Object.keys(row).some(key => !FIELDS.has(key))))) throw Error('Invalid saved references');
    return clean;
  } finally { fs.closeSync(fd); }
}

function registerTaskReferences({ ipcMain, chromeSender, isShell, getAccountMeta, accountDir, getTasks,
  writeJsonAtomic, newTab, now = Date.now }) {
  const stages = new WeakMap();
  const model = () => require('./task-references');
  function scope(e, shell) {
    const frame = e.senderFrame;
    if (!frame || frame !== e.sender.mainFrame) throw Error('denied');
    const k = chromeSender(e), st = k.st;
    if (!st || st.private || st.preview || typeof st.accountId !== 'string' ||
        !/^[A-Za-z0-9_-]{1,96}$/.test(st.accountId) || !getAccountMeta(st.accountId)) throw Error('denied');
    if (shell ? !(k.shell && isShell(e, st)) :
        !(k.internal && k.tab && k.tab === st.active && st.tabs.get(k.tab)?.view?.webContents === e.sender &&
          isReferencesPage(frame.url) && isReferencesPage(e.sender.getURL()))) throw Error('denied');
    return st;
  }
  ipcMain.handle('dex:task-references-stage', e => {
    const st = scope(e, true);
    const wc = st.tabs.get(st.active)?.view?.webContents;
    const source = wc && !wc.isDestroyed() && !wc.isLoadingMainFrame() &&
      model().normalizeTaskReferenceSource({ url: wc.getURL(), title: wc.getTitle() });
    if (!source) return fail('unavailable');
    const id = newTab(st.id, PAGE, false);
    if (!id) return fail('unavailable');
    stages.set(st, { id, accountId: st.accountId, source, until: now() + MAX_STAGE_AGE });
    return { ok: true };
  });
  function handle(channel, action) {
    ipcMain.handle(channel, (e, ...args) => {
      const st = scope(e, false);
      const m = model(), file = path.join(accountDir(st.accountId), 'task-references.json');
      let refs;
      try { refs = loadIndex(file, m); } catch { return fail('write-failed'); }
      const tasks = getTasks(st.accountId);
      if (!Array.isArray(tasks)) return fail('write-failed');
      const stage = stages.get(st);
      if (stage && (stage.until <= now() || stage.accountId !== st.accountId || !st.tabs.has(stage.id))) stages.delete(st);
      const source = stages.has(st) && stage.id === st.active ? stage.source : null;
      const state = index => ({ ok: true, tasks: m.listTaskReferences(tasks, index), source, maxPerTask: m.MAX_TASK_REFERENCES });
      const persist = result => {
        if (!result.ok) return fail(result.reason);
        try {
          fs.mkdirSync(path.dirname(file), { recursive: true });
          writeJsonAtomic(file, result.referencesByTask);
        } catch { return fail('write-failed'); }
        return state(result.referencesByTask);
      };
      return action({ st, m, refs, tasks, source, state, persist }, ...args);
    });
  }
  handle('dex:task-references-list', ({ state, refs }) => state(refs));
  handle('dex:task-reference-attach', ({ m, tasks, refs, source, persist }, id) =>
    source ? persist(m.attachTaskReference(tasks, refs, id, source)) : fail('unavailable'));
  handle('dex:task-reference-remove', ({ m, tasks, refs, persist }, taskId, id) =>
    persist(m.removeTaskReference(tasks, refs, taskId, id)));
  handle('dex:task-reference-open', ({ st, m, tasks, refs }, taskId, id) => {
    const ref = m.findTaskReference(tasks, refs, taskId, id);
    if (!ref) return fail('stale');
    return newTab(st.id, ref.url, false) ? { ok: true } : fail('unavailable');
  });
}

module.exports = { registerTaskReferences };
