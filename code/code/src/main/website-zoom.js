'use strict';

const fs = require('node:fs');
const path = require('node:path');
const uiZoom = require('./ui-zoom');
const { webUrl: webAddress } = require('./browser-parity');

const STORE_LIMIT = 256 * 1024;
const OVERRIDE_LIMIT = 2000;
const USE_DEFAULT = null;

function siteDocument(raw) {
  const url = webAddress(raw);
  if (!url) return null;
  let name;
  try { name = decodeURIComponent(url.pathname); } catch { return null; }
  if (/\.pdf\/?$/i.test(name)) return null;
  url.hash = '';
  return { key: url.href, origin: url.origin };
}

function allowsZoom(headers) {
  let type;
  for (const [name, values] of Object.entries(headers || {})) {
    if (!Array.isArray(values)) continue;
    if (name.toLowerCase() === 'content-disposition' && values.some(v => /^\s*attachment(?:\s*;|\s*$)/i.test(v))) return false;
    if (name.toLowerCase() !== 'content-type') continue;
    for (const value of values) {
      if (typeof value !== 'string') return false;
      const mime = value.split(';', 1)[0].trim().toLowerCase();
      if (type && type !== mime) return false;
      type = mime;
    }
  }
  return type === 'text/html' || type === 'application/xhtml+xml';
}

function usableFactor(factor) {
  return Number.isFinite(factor) && factor >= .25 && factor <= 5;
}

function sameFactor(a, b) { return Math.abs(a - b) < .0001; }

function readOverrides(file) {
  let stat;
  try { stat = fs.lstatSync(file); }
  catch (error) { return error.code === 'ENOENT' ? new Map() : null; }
  if (!stat.isFile() || stat.size > STORE_LIMIT) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    if (raw?.version !== 1 || !Array.isArray(raw.entries) || raw.entries.length > OVERRIDE_LIMIT) return null;
    const rows = new Map();
    for (const row of raw.entries) {
      if (!Array.isArray(row) || row.length !== 2 || typeof row[0] !== 'string' ||
          webAddress(row[0])?.origin !== row[0] || (row[1] !== USE_DEFAULT && !usableFactor(row[1]))) return null;
      rows.set(row[0], row[1]);
    }
    return rows;
  } catch { return null; }
}

// Uses only native zoom APIs. In Electron 44 the isolated mode survives
// commits, including cross-origin navigation. Setting "default" directly
// can publish the old isolated factor to a new host. First switch through
// "disabled", whose temporary level is the partition's native default.
function restoreNativeZoom(contents) {
  if (contents.getZoomMode() !== 'isolated') return;
  contents.setZoomMode('disabled');
  contents.setZoomMode('default');
}

function createWebsiteZoom({ responses, accountDir, writeJsonAtomic, uiSizing, isAccount }) {
  const views = new WeakMap();
  const accounts = new Map();
  const subscriptions = new Map();
  function store(accountId) {
    if (!accounts.has(accountId)) {
      const file = path.join(accountDir(accountId), 'website-zoom.json');
      accounts.set(accountId, { file, rows: readOverrides(file) });
    }
    return accounts.get(accountId);
  }
  function save(accountId, origin, value) {
    const record = store(accountId);
    // Don't replace a malformed/unreadable existing preferences file.
    if (!record.rows || (!record.rows.has(origin) && record.rows.size >= OVERRIDE_LIMIT)) return false;
    if (record.rows.has(origin) && record.rows.get(origin) === value) return true;
    const rows = new Map(record.rows).set(origin, value);
    const next = { version: 1, entries: [...rows] };
    if (Buffer.byteLength(JSON.stringify(next, null, 2)) > STORE_LIMIT) return false;
    try {
      fs.mkdirSync(path.dirname(record.file), { recursive: true });
      writeJsonAtomic(record.file, next, { requireFlush: true });
      record.rows = rows;
      return true;
    } catch { return false; }
  }
  function active(state) {
    return !state.contents.isDestroyed() && isAccount(state.accountId) && state.isCurrent();
  }
  function matches(state) {
    const frame = state.contents.mainFrame, document = state.document;
    return active(state) && document?.eligible && frame && frame === document.frame &&
      webAddress(frame.url)?.origin === document.origin;
  }
  function effective(state, sizing = uiSizing()) {
    const doc = state.document;
    const choice = store(state.accountId).rows?.get(doc.origin);
    return choice === USE_DEFAULT ? uiZoom.scale(sizing) : choice ?? doc.legacy ?? uiZoom.scale(sizing);
  }
  function apply(state, sizing) {
    try {
      if (!matches(state)) return;
      const contents = state.contents;
      const mode = contents.getZoomMode();
      if (mode !== 'default' && (mode !== 'isolated' || !state.ownsZoom)) return;
      const factor = effective(state, sizing);
      if (sameFactor(contents.getZoomFactor(), factor)) return;
      if (mode === 'default') {
        contents.setZoomMode('isolated');
        state.ownsZoom = true;
      }
      contents.setZoomFactor(factor);
    } catch { /* document was replaced while Chromium was reconfiguring it */ }
  }
  function approve(state, doc) {
    if (state.document !== doc || !active(state) || state.contents.mainFrame !== doc.frame ||
        webAddress(doc.frame?.url)?.origin !== doc.origin) return;
    try {
      // Existing Dexerion used Chromium's native per-host zoom store. Read
      // the committed effective factor before taking any isolated control.
      const mode = state.contents.getZoomMode();
      if (mode !== 'default') return;
      const legacy = state.contents.getZoomFactor();
      if (usableFactor(legacy) && !sameFactor(legacy, 1)) doc.legacy = legacy;
      doc.eligible = true;
      state.confirmed.set(doc.frame, doc.key);
      apply(state);
    } catch { /* no established ordinary top-level document to resize */ }
  }
  function observe(session, details) {
    if (details.resourceType !== 'mainFrame') return;
    const state = details.webContents ? views.get(details.webContents) : subscriptions.get(session)?.tabs.get(details.webContentsId);
    if (!state || state.session !== session) return;
    const key = siteDocument(details.url)?.key;
    if (!key) return;
    const doc = state.document;
    const req = [state.pending, doc?.request].find(item => item?.id === details.id && item.key === key);
    if (!req) return;
    req.html = details.statusCode >= 200 && details.statusCode < 300 && allowsZoom(details.responseHeaders);
    if (doc?.request === req && req.html) approve(state, doc);
  }
  function allowedRequest(contents, details) {
    const state = views.get(contents);
    if (!state || !Number.isSafeInteger(details.id)) return;
    const key = siteDocument(details.url)?.key;
    state.pending = key ? { key, id: details.id, html: false } : null;
  }
  function commit(state, raw, status) {
    if (!active(state)) return;
    const { contents } = state;
    // Do not let a previous site's temporary value bleed into PDF, chrome,
    // local documents, or the next website while classification catches up.
    if (state.ownsZoom) {
      try { restoreNativeZoom(contents); } catch { return; }
      state.ownsZoom = false;
    }
    const url = siteDocument(raw);
    const pending = state.pending;
    state.pending = null;
    const frame = contents.mainFrame;
    const doc = url && frame ? { ...url, frame, request: pending?.key === url.key ? pending : null } : null;
    state.document = doc;
    state.previewFromNative = null;
    // Chromium restores a proven BFCache document with its original frame
    // and no network response. Ordinary network commits need their own MIME,
    // and reuse of a frame must not carry old proof to a different document.
    const cached = doc && !doc.request && status === -1 && state.confirmed.get(frame) === doc.key;
    if (frame) state.confirmed.delete(frame);
    if (doc && (doc.request?.html || cached)) approve(state, doc);
  }
  function bind(contents, accountId, isCurrent) {
    if (!isAccount(accountId) || typeof contents.setZoomMode !== 'function' || views.has(contents)) return;
    const session = contents.session, contentsId = contents.id;
    let subscription = subscriptions.get(session);
    if (!subscription) {
      const unsubscribe = responses.subscribe(session, details => observe(session, details));
      if (!unsubscribe) return;
      subscriptions.set(session, subscription = { tabs: new Map(), unsubscribe });
    }
    const state = { contents, accountId, session, isCurrent, document: null, pending: null, ownsZoom: false, previewFromNative: null, confirmed: new WeakMap() };
    views.set(contents, state);
    subscription.tabs.set(contentsId, state);
    contents.on('did-navigate', (_event, url, status) => commit(state, url, status));
    contents.on('did-start-navigation', (event, _url, same, main) => {
      if (!(event.isMainFrame ?? main) || (event.isSameDocument ?? same)) return;
      // In Chromium 152 this notification happens before the new main-frame
      // URL loader starts. Missing metadata on the next commit must never be
      // filled using an abandoned request, even at an identical URL.
      state.pending = null;
      if (state.document) state.document.request = null; // reject a delayed response for the previous commit
    });
    contents.on('did-navigate-in-page', (_event, raw, main) => {
      try {
        if (!main || !matches(state)) return;
        const url = siteDocument(raw), doc = state.document;
        // The same top-level HTML document can change its history entry.
        // Keep BFCache proof for that exact frame, never for an embed.
        if (url?.origin === doc.origin) {
          doc.key = url.key;
          state.confirmed.set(doc.frame, url.key);
        }
      } catch {}
    });
    contents.on('did-fail-load', (_event, _code, raw, main) => {
      if (main && siteDocument(raw)?.key === state.pending?.key) state.pending = null;
      // Native error documents do not emit did-navigate.
      try {
        if (main && /^chrome-error:/i.test(contents.mainFrame?.url || '')) commit(state, '', -1);
      } catch {}
    });
    contents.once('destroyed', () => {
      subscription.tabs.delete(contentsId);
      views.delete(contents);
      if (!subscription.tabs.size) {
        subscriptions.delete(session);
        subscription.unsubscribe();
      }
    });
  }
  function manual(contents, action) {
    const state = views.get(contents);
    try {
      if (!state || !matches(state)) return null; // the previous manual zoom route handles non-website documents
      const mode = contents.getZoomMode();
      if (mode !== 'default' && (mode !== 'isolated' || !state.ownsZoom)) return null;
      const current = effective(state);
      const override = action === 'zoom-reset' ? USE_DEFAULT :
        Math.min(3, Math.max(.5, Math.round((current + (action === 'zoom-in' ? .1 : -.1)) * 10) / 10));
      if (!save(state.accountId, state.document.origin, override)) return { ok: false, error: 'Could not save this site’s zoom.' };
      for (const candidate of subscriptions.get(state.session).tabs.values()) {
        if (candidate.accountId === state.accountId && candidate.document?.origin === state.document.origin) apply(candidate);
      }
      return { ok: true, message: 'Zoom: ' + Math.round((override ?? uiZoom.scale(uiSizing())) * 100) + '%' };
    } catch { return { ok: false, error: 'Could not set this site’s zoom.' }; }
  }
  // Only windows which can actually show a preview are nominated by the
  // trusted browser. Keep this transient: no per-site or profile writes and
  // never apply an unauthenticated document, override or private view.
  function preview(contents, level) {
    if (level !== null && !uiZoom.validLevel(level)) return;
    const state = views.get(contents);
    if (!state) return;
    try {
      if (level === null) {
        const wasNative = state.previewFromNative === state.document;
        state.previewFromNative = null;
        apply(state);
        if (wasNative && state.ownsZoom && matches(state) && sameFactor(effective(state), 1)) {
          restoreNativeZoom(contents);
          state.ownsZoom = false;
        }
      } else if (matches(state)) {
        if (contents.getZoomMode() === 'default' && sameFactor(contents.getZoomFactor(), 1))
          state.previewFromNative = state.document;
        apply(state, level);
      }
    } catch { /* a different document owns this view now */ }
  }
  function refresh() {
    for (const { tabs } of subscriptions.values()) for (const state of tabs.values()) apply(state);
  }
  return { bind, allowedRequest, manual, preview, refresh, clearAccount: id => accounts.delete(id) };
}

module.exports = { createWebsiteZoom, siteDocument, allowsZoom };
