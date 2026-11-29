'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const MAX_ITEMS = 250;
const MAX_URL = 2048;
const MAX_TITLE = 240;
const MAX_FILE_BYTES = 1024 * 1024;
const FILE_NAME = 'read-later.json';
const ID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const ACCOUNT_ID = /^[a-zA-Z0-9_-]{1,96}$/;
const URL_ERROR = 'Only HTTP or HTTPS pages without sign-in tokens or access keys can be saved.';
const READ_ERROR = 'Read Later could not load this profile’s list. Your saved pages were not changed.';
const WRITE_ERROR = 'Read Later could not save this change. Try again.';
const MISSING = 'This page is no longer in Read Later.';
const fail = error => ({ ok: false, error });
// Keep the recognizable credential keys in step with Saved Sessions. Also
// recognize common signed-link and OAuth callback parameter combinations.
const CREDENTIAL_KEYS = new Set([
  'token', 'authtoken', 'accesstoken', 'refreshtoken', 'idtoken', 'oauthtoken', 'sessiontoken', 'sessionid',
  'clientsecret', 'apikey', 'password', 'passwd', 'authorization', 'bearertoken',
  'xamzcredential', 'xamzsignature', 'xgoogcredential', 'xgoogsignature',
  'awsaccesskeyid', 'googleaccessid', 'sessionkey', 'jwt',
]);

function hasCredentialParameter(params) {
  const keys = new Set();
  for (const key of params.keys()) {
    const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (CREDENTIAL_KEYS.has(normalized)) return true;
    keys.add(normalized);
  }
  return (keys.has('code') && keys.has('state')) ||
    (keys.has('signature') && keys.has('keypairid')) ||
    (keys.has('sig') && keys.has('sv') && (keys.has('se') || keys.has('sp') || keys.has('srt')));
}

function webLink(value) {
  if (typeof value !== 'string' || value.length > MAX_URL || /[\\\u0000-\u0020\u007f]/.test(value)) return null;
  const authority = value.match(/^https?:\/\/([^/?#]+)/i)?.[1];
  if (!authority || authority.includes('@')) return null;
  try {
    const link = new URL(value);
    if (!link.hostname || link.hostname.length > 253 || link.username || link.password || link.href.length > MAX_URL ||
        hasCredentialParameter(link.searchParams)) return null;
    const fragment = link.hash.slice(1);
    if (fragment && [fragment, fragment.split('?').at(-1)]
      .some(value => hasCredentialParameter(new URLSearchParams(value)))) return null;
    // Let the platform normalize host spelling, default ports and dot segments.
    // Keep path, query and fragment: hashes can address different documents in
    // client-side apps, and removing them would silently change the destination.
    return { url: link.href, site: link.host };
  } catch {
    return null;
  }
}

function pageTitle(title, site) {
  const fallback = site.slice(0, MAX_TITLE);
  if (typeof title !== 'string') return fallback;
  // Titles are untrusted web text. Suppress control and bidi override
  // characters without transliterating legitimate international text.
  return title.slice(0, 4096).replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    .replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim()
    .slice(0, MAX_TITLE).replace(/[\uD800-\uDBFF]$/, '').trim() || fallback;
}

function readFile(file) {
  // A damaged, unsupported or oversized file is a failed load, not a blank
  // queue. Never overwrite it in response to a subsequent mutation.
  let stat;
  try { stat = fs.lstatSync(file); }
  catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  if (!stat.isFile() || stat.size > MAX_FILE_BYTES) throw new Error('Invalid Reading Queue file');
  const fd = fs.openSync(file, 'r');
  let parsed;
  try {
    const buffer = Buffer.allocUnsafe(stat.size);
    let offset = 0;
    while (offset < buffer.length) {
      const read = fs.readSync(fd, buffer, offset, buffer.length - offset, offset);
      if (!read) break;
      offset += read;
    }
    const extra = Buffer.allocUnsafe(1);
    if (offset !== buffer.length || fs.readSync(fd, extra, 0, 1, offset) !== 0) throw new Error('Queue changed during read');
    parsed = JSON.parse(buffer.toString('utf8').replace(/^\uFEFF/, ''));
  } finally {
    fs.closeSync(fd);
  }
  if (parsed?.version !== 1 || !Array.isArray(parsed.items) || parsed.items.length > MAX_ITEMS) {
    throw new Error('Unsupported Reading Queue format');
  }
  const urls = new Set();
  const ids = new Set();
  return parsed.items.map(item => {
    const link = webLink(item?.url);
    if (!link || !validId(item.id) || urls.has(link.url) || ids.has(item.id) ||
        typeof item.title !== 'string' || item.title.length > MAX_TITLE ||
        !Number.isSafeInteger(item.savedAt) || item.savedAt < 0 ||
        typeof item.finished !== 'boolean') throw new Error('Invalid Reading Queue entry');
    ids.add(item.id);
    urls.add(link.url);
    return { id: item.id, ...link, title: pageTitle(item.title, link.site), savedAt: item.savedAt, finished: item.finished };
  });
}

function validId(id) {
  return typeof id === 'string' && ID.test(id);
}

function createReadingQueue({ accountDir, write }) {
  // Resolve the profile inside the caller for every IPC. This store has no
  // shared queue or cache and doesn't participate in the bookmarks write path.
  function withQueue(accountId, action) {
    if (typeof accountId !== 'string' || !ACCOUNT_ID.test(accountId)) return fail(READ_ERROR);
    let file, items;
    try {
      file = path.join(accountDir(accountId), FILE_NAME);
      items = readFile(file);
    } catch {
      return fail(READ_ERROR);
    }
    const result = action(items);
    if (!result.next) return result.reply;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      write(file, { version: 1, items: result.next });
      return result.reply;
    } catch {
      return fail(WRITE_ERROR);
    }
  }
  function update(accountId, id, change) {
    if (!validId(id)) return fail(MISSING);
    return withQueue(accountId, items => {
      const index = items.findIndex(item => item.id === id);
      if (index < 0) return { reply: fail(MISSING) };
      const next = change(items, index);
      return { next, reply: { ok: true, items: next || items } };
    });
  }
  return {
    list: accountId => withQueue(accountId, items => ({ reply: { ok: true, items } })),
    save(accountId, page) {
      const link = webLink(page?.url);
      if (!link) return fail(URL_ERROR);
      return withQueue(accountId, items => {
        const current = items.find(item => item.url === link.url);
        if (current) return { reply: { ok: true, item: current, added: false } };
        if (items.length >= MAX_ITEMS) return { reply: fail('Read Later is full. Remove a saved page before adding another.') };
        const item = { id: randomUUID(), ...link, title: pageTitle(page.title, link.site), savedAt: Date.now(), finished: false };
        return { next: [item, ...items], reply: { ok: true, item, added: true } };
      });
    },
    mark(accountId, id, finished) {
      if (typeof finished !== 'boolean') return fail('Choose whether this page is finished or unread.');
      return update(accountId, id, (items, index) => {
        if (items[index].finished === finished) return null;
        const next = items.slice();
        next[index] = { ...items[index], finished };
        return next;
      });
    },
    remove: (accountId, id) => update(accountId, id, (items, index) => items.filter((_, i) => i !== index)),
    source(accountId, id) {
      if (!validId(id)) return fail(MISSING);
      return withQueue(accountId, items => {
        const item = items.find(item => item.id === id);
        return { reply: item ? { ok: true, url: item.url } : fail(MISSING) };
      });
    },
  };
}

module.exports = { createReadingQueue, webLink, pageTitle };
