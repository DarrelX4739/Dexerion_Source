'use strict';

const { randomUUID } = require('node:crypto');

// The disk format stays an oldest-first array in the existing per-account
// closed-tabs.json. The web page projects a recent subset; the legacy undo
// shortcut can still pop legitimate internal entries and older records.
const MAX_CLOSED_TABS = 25;
const VISIBLE_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const MAX_TITLE_LENGTH = 512;

function validDate(value) {
  return Number.isSafeInteger(value) && value > 0 && value <= 8.64e15;
}

function parseClosedURL(url) {
  // S1 can navigate to URLs longer than 8 KiB. Preserve the exact URL here:
  // this validator feeds both the profile's undo stack and the Library view.
  if (typeof url !== 'string' || !url || url !== url.trim() || /[\u0000-\u001f\u007f]/.test(url)) return null;
  try {
    const parsed = new URL(url);
    if (['javascript:', 'data:', 'blob:'].includes(parsed.protocol)) return null;
    // Do not turn malformed or non-navigable stored strings into a search
    // when the older Reopen Last Closed Tab shortcut passes them to newTab.
    if (!/^(?:about:|[a-z][a-z\d+.-]*:\/\/)/i.test(url)) return null;
    if (parsed.protocol === 'dexerion:' &&
        ['newtab', 'welcome'].includes(parsed.hostname.toLowerCase())) return null;
    return parsed;
  } catch {
    return null;
  }
}

function makeID(used) {
  let id;
  do { id = randomUUID(); } while (used.has(id));
  used.add(id);
  return id;
}

function normaliseClosedTabs(rows) {
  if (!Array.isArray(rows)) return { entries: [], changed: true };
  const retained = rows.slice(-MAX_CLOSED_TABS).filter(row =>
    row && typeof row === 'object' && !Array.isArray(row) && parseClosedURL(row.url));
  const idCounts = new Map();
  for (const row of retained) {
    if (typeof row.id === 'string' && ID.test(row.id)) {
      idCounts.set(row.id, (idCounts.get(row.id) || 0) + 1);
    }
  }
  const used = new Set(idCounts.keys());
  const entries = retained.map(row => {
    // Reject both copies of a reused identifier: a stale renderer that knows
    // the old id must never accidentally mutate whichever duplicate is first.
    const id = idCounts.get(row.id) === 1 ? row.id : makeID(used);
    const title = typeof row.title === 'string' ? row.title.slice(0, MAX_TITLE_LENGTH) : '';
    return { id, url: row.url, title, closedAt: validDate(row.closedAt) ? row.closedAt : null };
  });
  const changed = entries.length !== rows.length || entries.some((entry, i) =>
    entry.id !== rows[i].id || entry.url !== rows[i].url ||
    entry.title !== rows[i].title || entry.closedAt !== rows[i].closedAt);
  return { entries, changed };
}

function appendClosedTab(rows, entry, now = Date.now()) {
  const { entries } = normaliseClosedTabs(rows);
  if (!entry || !parseClosedURL(entry.url)) return entries;
  const used = new Set(entries.map(row => row.id));
  const title = typeof entry.title === 'string' ? entry.title.slice(0, MAX_TITLE_LENGTH) : '';
  return [...entries, { id: makeID(used), url: entry.url, title, closedAt: validDate(now) ? now : null }]
    .slice(-MAX_CLOSED_TABS);
}

function isWebRow(row, now) {
  if (!row || typeof row.id !== 'string' || !ID.test(row.id) ||
      typeof row.url !== 'string' || !/^https?:\/\//i.test(row.url)) return false;
  const url = parseClosedURL(row.url);
  if (!url || !url.hostname || url.username || url.password) return false;
  // Unknown legacy timestamps are not guessed or expired. Clock skew cannot
  // artificially expire a future record; stack order is authoritative.
  return row.closedAt === null || (validDate(row.closedAt) && row.closedAt >= now - VISIBLE_AGE_MS);
}

function recentWebTabs(entries, now = Date.now()) {
  if (!Array.isArray(entries)) return [];
  const bounded = entries.slice(-MAX_CLOSED_TABS);
  return bounded.filter((row, i) => isWebRow(row, now) &&
    bounded.findIndex(other => other?.id === row.id) === i &&
    bounded.findLastIndex(other => other?.id === row.id) === i)
    .reverse().map(({ id, url, title, closedAt }) => ({ id, url, title, closedAt }));
}

function removeClosedWebTab(entries, id, now = Date.now()) {
  if (!Array.isArray(entries) || typeof id !== 'string' || !ID.test(id)) {
    return { entry: null, entries };
  }
  const index = entries.findIndex(row => row?.id === id);
  if (index < Math.max(0, entries.length - MAX_CLOSED_TABS) ||
      entries.findLastIndex(row => row?.id === id) !== index ||
      !isWebRow(entries[index], now)) return { entry: null, entries };
  return { entry: entries[index], entries: entries.filter((_, i) => i !== index) };
}

module.exports = { MAX_CLOSED_TABS, VISIBLE_AGE_MS, normaliseClosedTabs, appendClosedTab, recentWebTabs, removeClosedWebTab };
