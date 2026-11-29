'use strict';

// Shared by account-local libraries that save an explicit page reference.
const MAX_URL = 2048;
const MAX_TITLE = 240;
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

// The established S1 Reading List supports longer links than task references.
function webLink(value, maxLength = MAX_URL) {
  if (typeof value !== 'string' || value.length > maxLength || /[\\\u0000-\u0020\u007f]/.test(value)) return null;
  const authority = value.match(/^https?:\/\/([^/?#]+)/i)?.[1];
  if (!authority || authority.includes('@')) return null;
  try {
    const link = new URL(value);
    if (!link.hostname || link.hostname.length > 253 || link.username || link.password || link.href.length > maxLength ||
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

module.exports = { webLink, pageTitle };
