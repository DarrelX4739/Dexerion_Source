'use strict';

// Only an explicit media-dialog Allow is saved. Use an exact HTTPS origin
// (scheme, host and port), in this account only. Local development and
// extension documents retain their existing, document-scoped consent.
const MAX_MEDIA_SITES = 256;
const MAX_MEDIA_RULE_BYTES = 160 * 1024;
const keyKinds = ['media:audio', 'media:video'];
function mediaSiteOrigin(value) {
  if (typeof value !== 'string' || value.length > 512) return '';
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname && value === url.origin ? value : '';
  } catch { return ''; }
}
function parseRules(raw) {
  if (!Array.isArray(raw) || raw.length > MAX_MEDIA_SITES) return null;
  const rules = new Map();
  for (const r of raw) {
    if (!r || typeof r !== 'object' || !mediaSiteOrigin(r.origin) || rules.has(r.origin) ||
        typeof r.camera !== 'boolean' || typeof r.microphone !== 'boolean' ||
        (!r.camera && !r.microphone)) return null;
    const keys = new Set();
    if (r.camera) keys.add('media:video');
    if (r.microphone) keys.add('media:audio');
    rules.set(r.origin, keys);
  }
  return rules;
}
function rows(rules) {
  return [...rules].map(([origin, keys]) => ({
    origin, camera: keys.has('media:video'), microphone: keys.has('media:audio'),
  })).sort((a, b) => a.origin.localeCompare(b.origin));
}
function createMediaSitePermissions({ read, write }) {
  let rules;
  const state = () => {
    if (rules === undefined) {
      try { rules = parseRules(read()); } catch { rules = null; }
    }
    return rules;
  };
  function commit(next) {
    if (write(rows(next)) !== true) return false;
    rules = next;
    return true;
  }
  return {
    allows(origin, key) { return state()?.get(origin)?.has(key) === true; },
    remember(origin, keys) {
      if (!mediaSiteOrigin(origin) || !keys.length || keys.some(key => !keyKinds.includes(key))) return false;
      const current = state();
      if (!current || (!current.has(origin) && current.size >= MAX_MEDIA_SITES)) return false;
      if (keys.every(key => current.get(origin)?.has(key))) return true;
      const next = new Map(current);
      next.set(origin, new Set([...(current.get(origin) || []), ...keys]));
      return commit(next);
    },
    list() {
      const current = state();
      if (!current) throw new Error('Could not read saved camera and microphone access. No settings were changed.');
      return rows(current);
    },
    reset(origin) {
      if (!mediaSiteOrigin(origin)) throw new Error('Invalid site origin.');
      const current = state();
      if (!current) throw new Error('Could not read saved camera and microphone access. No settings were changed.');
      if (current.has(origin)) {
        const next = new Map(current);
        next.delete(origin);
        if (!commit(next)) throw new Error('Could not save the change. Access was not reset.');
      }
      return rows(state());
    },
    disable() { rules = null; },
  };
}
module.exports = { createMediaSitePermissions, mediaSiteOrigin, MAX_MEDIA_RULE_BYTES };
