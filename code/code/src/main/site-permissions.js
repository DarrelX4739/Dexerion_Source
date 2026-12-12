'use strict';

const { mediaSiteOrigin } = require('./media-site-permissions');
// Ordinary website permissions remain document-scoped. Only explicit media
// Allows may be remembered in the corresponding browsing account.
const actions = Object.freeze(Object.assign(Object.create(null), {
  'geolocation': 'use your location', 'geolocation-approximate': 'use your approximate location',
  'notifications': 'show notifications', 'clipboard-read': 'read your clipboard',
  'pointerLock': 'capture the mouse pointer', 'keyboardLock': 'capture keyboard input',
  'mediaKeySystem': 'play protected media', 'screen-wake-lock': 'keep your screen awake',
  'persistent-storage': 'keep site data on this device', 'local-fonts': 'read installed font names',
  'local-network': 'connect to your local network', 'local-network-access': 'connect to your local network',
  'loopback-network': 'connect to services on this device',
}));
function origin(value) {
  try {
    const u = new URL(value);
    if (u.protocol === 'https:' || (u.protocol === 'http:' &&
        ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname))) return u.origin;
    if (u.protocol === 'chrome-extension:' && /^[a-p]{32}$/.test(u.host)) return u.protocol + '//' + u.host;
  } catch {}
  return '';
}
function capability(permission, details, check) {
  if (permission !== 'media') return actions[permission] ? { keys: [permission], label: actions[permission] } : null;
  const types = check ? [details.mediaType] : details.mediaTypes;
  if (!Array.isArray(types) || !types.length || types.some(t => t !== 'audio' && t !== 'video')) return null;
  const camera = types.includes('video'), mic = types.includes('audio');
  return { keys: [...new Set(types)].map(t => 'media:' + t), label: 'use your ' +
    (camera && mic ? 'camera and microphone' : camera ? 'camera' : 'microphone') };
}

function installSitePermissions(session, { currentWindow, isSnip, ask, mediaSitePermissions }) {
  const pendingMedia = new Set();
  const savedMedia = (permission, from) => permission === 'media' && mediaSiteOrigin(from)
    ? mediaSitePermissions : null;
  const documents = new WeakMap();
  // Chromium checks notification permission without supplying a WebContents.
  // Only this permission may consult a live consent in this same partition.
  const notificationGrants = new Map();
  function stateFor(wc) {
    let state = documents.get(wc);
    if (!state) {
      state = { decisions: new Map(), version: 0, asking: false };
      const revoke = () => {
        notificationGrants.delete(wc);
        state.decisions.clear();
        state.version++;
      };
      wc.on('did-start-navigation', e => { if (e.isMainFrame && !e.isSameDocument) revoke(); });
      wc.on('did-navigate', revoke);
      wc.on('render-process-gone', revoke);
      wc.once('destroyed', revoke);
      documents.set(wc, state);
    }
    return state;
  }
  function classify(wc, permission, d, checkOrigin) {
    if (!wc || wc.isDestroyed() || wc.session !== session || !d || !d.requestingUrl) return null;
    // These existing interactions remain gated by Chromium's own activation,
    // embedding and focus rules. Automatic fullscreen is a DIFFERENT capability.
    if (permission === 'fullscreen' || permission === 'clipboard-sanitized-write') return { simple: true };
    if (d.isMainFrame !== true) return null;
    if ((permission === 'media' || permission === 'display-capture') && isSnip(wc, d.requestingUrl) &&
        (!d.mediaTypes || !d.mediaTypes.includes('audio')) && d.mediaType !== 'audio') return { simple: true };
    const from = origin(d.requestingUrl);
    if (!from || from !== origin(wc.getURL()) || from !== origin(wc.mainFrame.origin) ||
        (d.embeddingOrigin !== undefined && from !== origin(d.embeddingOrigin)) ||
        (checkOrigin !== undefined && from !== origin(checkOrigin)) ||
        (d.securityOrigin !== undefined && from !== origin(d.securityOrigin))) return null;
    const cap = capability(permission, d, checkOrigin !== undefined);
    if (cap) return { from, ...cap };
    // An external application launch is a *single action*, never a reusable
    // origin grant. Name the protocol, not URL contents or credentials.
    if (permission === 'openExternal' && checkOrigin === undefined) {
      try {
        const protocol = new URL(d.externalURL).protocol;
        if (/^[a-z][a-z0-9+.-]{0,31}:$/.test(protocol)) {
          return { from, keys: [], label: 'open an external application for ' + protocol + ' links' };
        }
      } catch {}
    }
    return null;
  }

  session.setPermissionCheckHandler((wc, permission, requestingOrigin, d) => {
    try {
      if (!wc && permission === 'notifications' && d && !d.requestingUrl) {
        const from = origin(requestingOrigin);
        if (!from || (d.embeddingOrigin !== undefined && from !== origin(d.embeddingOrigin))) return false;
        for (const [owner, granted] of notificationGrants) {
          if (granted === from && !owner.isDestroyed() && origin(owner.mainFrame.origin) === from) return true;
        }
        return false;
      }
      if (!requestingOrigin) return false;
      const c = classify(wc, permission, d, requestingOrigin);
      if (!c || c.simple) return Boolean(c);
      const saved = savedMedia(permission, c.from);
      const decisions = documents.get(wc)?.decisions;
      return c.keys.every(key => {
        const local = decisions?.get(c.from + ' ' + key);
        return saved ? local !== false && saved.allows(c.from, key) : local === true;
      });
    } catch { return false; }
  });
  session.setPermissionRequestHandler((wc, permission, callback, d) => {
    async function decide() {
      const c = classify(wc, permission, d);
      if (!c || c.simple) return Boolean(c);
      const win = currentWindow(wc);
      if (!win || !win.isFocused()) return false;
      const s = stateFor(wc), version = s.version;
      const keys = c.keys.map(key => c.from + ' ' + key);
      const saved = savedMedia(permission, c.from);
      if (keys.some(key => s.decisions.get(key) === false)) return false;
      if (keys.length && (saved ? c.keys.every(key => saved.allows(c.from, key)) :
          keys.every(key => s.decisions.get(key) === true))) return true;
      if (s.asking || (saved && pendingMedia.has(c.from))) return false;
      s.asking = true;
      if (saved) pendingMedia.add(c.from);
      let allow = false;
      try { allow = await ask(win, c.from, c.label, { rememberMedia: Boolean(saved) }) === true; }
      finally {
        s.asking = false;
        if (saved) pendingMedia.delete(c.from);
      }
      if (s.version !== version || wc.isDestroyed() || currentWindow(wc) !== win ||
          !classify(wc, permission, d)) return false;
      if (saved) {
        if (allow) return saved.remember(c.from, c.keys);
        c.keys.forEach((key, i) => {
          if (!saved.allows(c.from, key)) s.decisions.set(keys[i], false);
        });
        return false;
      }
      for (const key of keys) if (!s.decisions.has(key)) s.decisions.set(key, allow);
      if (allow && permission === 'notifications') notificationGrants.set(wc, c.from);
      return allow;
    }
    decide().then(allow => callback(allow), () => callback(false));
  });
}

module.exports = { installSitePermissions };
