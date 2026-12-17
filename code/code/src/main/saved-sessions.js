'use strict';

// Named snapshots are deliberately independent of startup/crash restore. Only
// the caller's account list is accepted; these pure helpers own no shared state.
const { randomUUID } = require('node:crypto');
const MAX_SESSIONS = 24;
const MAX_TABS = 50;
const MAX_NAME_LENGTH = 80;
const MAX_URL_LENGTH = 2048;
const MAX_TITLE_LENGTH = 200;
const MAX_ROWS_INSPECTED = 4096;
const MAX_DATE = 8640000000000000;
const ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const SECRET_KEYS = new Set([
  'token', 'authtoken', 'accesstoken', 'refreshtoken', 'idtoken', 'oauthtoken', 'sessiontoken', 'sessionid',
  'clientsecret', 'apikey', 'password', 'passwd', 'authorization', 'bearertoken',
  'samlresponse', 'oauthverifier', 'jwt',
  'xamzcredential', 'xamzsignature', 'xgoogcredential', 'xgoogsignature'
]);

function cleanText(value, max) {
  if (typeof value !== 'string') return '';
  return value.slice(0, max).replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu, ' ').trim();
}

function normalizeName(value) {
  if (typeof value !== 'string' || value.length > MAX_NAME_LENGTH + 128) return '';
  const trimmed = value.trim();
  return trimmed.length <= MAX_NAME_LENGTH ? cleanText(trimmed, MAX_NAME_LENGTH) : '';
}

function hasCredentialParameter(params) {
  const keys = new Set();
  for (const key of params.keys()) {
    const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (SECRET_KEYS.has(normalized)) return true;
    keys.add(normalized);
  }
  // Recognisable combinations avoid rejecting ordinary standalone fields
  // like a gift code, request state or an application-specific signature.
  return (keys.has('code') && (keys.has('state') || keys.has('sessionstate'))) ||
    (keys.has('signature') && keys.has('keypairid')) ||
    (keys.has('sig') && keys.has('sv') && keys.has('se'));
}

function normalizeTab(raw) {
  if (!raw || typeof raw.url !== 'string') return null;
  const url = raw.url;
  // Require an absolute HTTP(S) authority. Do not infer a target from malformed
  // input or store URL userinfo, recognizable OAuth secrets, or signed URLs.
  if (url.length > MAX_URL_LENGTH || !/^https?:\/\/[^/?#]+/i.test(url) || /[\u0000-\u0020\u007f\\]/u.test(url)) return null;
  const authority = url.match(/^https?:\/\/([^/?#]+)/i)[1];
  if (authority.includes('@')) return null;
  let target;
  try { target = new URL(url); } catch { return null; }
  if (!target.hostname || target.username || target.password || !['http:', 'https:'].includes(target.protocol) ||
      target.href.length > MAX_URL_LENGTH || hasCredentialParameter(target.searchParams)) return null;
  const fragment = target.hash.slice(1);
  for (const value of fragment ? [fragment, fragment.split('?').at(-1)] : []) {
    if (hasCredentialParameter(new URLSearchParams(value))) return null;
  }
  return { url, title: cleanText(raw.title, MAX_TITLE_LENGTH) || target.hostname };
}

function snapshot(tabs, rawActiveIndex) {
  const source = Array.isArray(tabs) ? tabs : [];
  const normalized = [];
  let activeIndex = 0;
  if (source.length > MAX_ROWS_INSPECTED) return { ok: false, code: 'too-many-tabs' };
  for (let index = 0; index < source.length; index++) {
    const tab = normalizeTab(source[index]);
    if (!tab) continue;
    if (normalized.length === MAX_TABS) return { ok: false, code: 'too-many-tabs' };
    if (index === rawActiveIndex) activeIndex = normalized.length;
    normalized.push(tab);
  }
  return normalized.length
    ? { ok: true, tabs: normalized, activeIndex }
    : { ok: false, code: 'no-web-tabs' };
}

const validId = (id) => typeof id === 'string' && ID.test(id);
const validTime = (value) => Number.isSafeInteger(value) && value >= 0 && value <= MAX_DATE;
const time = (value) => validTime(value) ? value : Date.now();

function all(raw) {
  const seen = new Set();
  const result = [];
  for (const row of Array.isArray(raw) ? raw.slice(0, MAX_SESSIONS * 2) : []) {
    if (!row || !validId(row.id) || seen.has(row.id) || !validTime(row.createdAt)) continue;
    const name = normalizeName(row.name);
    if (!name) continue;
    const clean = snapshot(row.tabs, row.activeIndex);
    if (!clean.ok) continue;
    seen.add(row.id);
    result.push({
      id: row.id, name, createdAt: row.createdAt,
      updatedAt: validTime(row.updatedAt) && row.updatedAt >= row.createdAt ? row.updatedAt : row.createdAt,
      tabCount: clean.tabs.length, tabs: clean.tabs, activeIndex: clean.activeIndex
    });
  }
  // Array order is the tie-break when two snapshots share a clock tick.
  return result.sort((a,b) => b.createdAt - a.createdAt).slice(0, MAX_SESSIONS);
}

function list(raw) {
  return all(raw).map(({ id, name, createdAt, updatedAt, tabCount }) => ({ id, name, createdAt, updatedAt, tabCount }));
}

function detail(raw, id) {
  return validId(id) ? all(raw).find(row => row.id === id) || null : null;
}

function save(raw, input, now = Date.now()) {
  const name = normalizeName(input?.name);
  if (!name) return { ok: false, code: 'invalid-name' };
  const clean = snapshot(input.tabs, input.activeIndex);
  if (!clean.ok) return clean;
  const sessions = all(raw);
  if (sessions.length >= MAX_SESSIONS) return { ok: false, code: 'capacity' };
  const timestamp = time(now);
  const session = {
    id: randomUUID(), name, createdAt: timestamp, updatedAt: timestamp,
    tabCount: clean.tabs.length, tabs: clean.tabs, activeIndex: clean.activeIndex
  };
  return { ok: true, sessions: [session, ...sessions], session };
}

function rename(raw, id, value, now = Date.now(), expectedName) {
  if (!validId(id)) return { ok: false, code: 'invalid-id' };
  const name = normalizeName(value);
  if (!name) return { ok: false, code: 'invalid-name' };
  const sessions = all(raw);
  const index = sessions.findIndex(row => row.id === id);
  if (index < 0) return { ok: false, code: 'not-found' };
  const existing = sessions[index];
  if (expectedName !== undefined) {
    if (typeof expectedName !== 'string') return { ok: false, code: 'invalid-name' };
    // Scoped editors can verify a no-op, including a peer's identical rename.
    if (name === existing.name) return { ok: true, unchanged: true, session: existing };
    if (expectedName !== existing.name) return { ok: false, code: 'name-conflict' };
  }
  const session = name === existing.name ? existing : {
    ...existing, name, updatedAt: Math.max(existing.updatedAt, time(now))
  };
  sessions[index] = session;
  return { ok: true, sessions, session };
}

function remove(raw, id) {
  if (!validId(id)) return { ok: false, code: 'invalid-id' };
  const sessions = all(raw);
  const index = sessions.findIndex(row => row.id === id);
  if (index < 0) return { ok: false, code: 'not-found' };
  const [session] = sessions.splice(index, 1);
  return { ok: true, sessions, session };
}

function restore(raw, id) {
  const session = detail(raw, id);
  return session ? { tabs: session.tabs, activeIndex: session.activeIndex } : null;
}

module.exports = { MAX_SESSIONS, MAX_TABS, MAX_NAME_LENGTH, snapshot, list, detail, save, rename, remove, restore };
