// Preload: controlled bridge for the shell UI + future AI hook point.
// contextIsolated; the shell never gets raw Node access. Future Dexerion
// Assist/Agent/Vision systems will call window.dexerion.* which routes
// through permission checks in the main process.
const { contextBridge, ipcRenderer } = require('electron');

// This function lives only in Electron's isolated preload world, not in the
// contextBridge. The main process queries it only for background sleep candidates.
// Remember edits even for SPAs that replace the input node. Never copy, send,
// log or persist a field's contents. Losing track of an editor means keep awake.
if (process.isMainFrame) {
  let edited = false;
  for (const event of ['beforeinput', 'input', 'change', 'compositionstart', 'paste', 'cut', 'drop']) {
    window.addEventListener(event, () => { edited = true; }, { capture: true, once: true });
  }
  globalThis.__dexerionSafeToDiscard = () => {
    if (edited || document.readyState !== 'complete' || document.designMode === 'on') return false;
    const walk = document.createTreeWalker(document, NodeFilter.SHOW_ELEMENT);
    let count = 0;
    for (let el = walk.nextNode(); el; el = walk.nextNode()) {
      // Bound work on very large documents. Don't inspect frames/shadow trees
      // or try to infer whether rich/custom editors have saved their contents.
      const tag = el.localName;
      if (++count > 4096 || tag.includes('-') || el.shadowRoot ||
          el.isContentEditable || (el.hasAttribute('contenteditable') && el.getAttribute('contenteditable') !== 'false') || el.hasAttribute('is') ||
          /^(iframe|frame|embed|object|canvas)$/.test(tag) ||
          (el.getAttribute('role') === 'textbox' && tag !== 'input' && tag !== 'textarea')) return false;
      if (tag === 'textarea' && el.value !== el.defaultValue) return false;
      if (tag === 'input') {
        if (el.type === 'file') { if (el.files?.length !== 0) return false; continue; }
        // Never read a password or a file path. An explicit visible placeholder
        // proves an empty password; without that signal stay conservative.
        if (el.type === 'password') {
          if (!el.hasAttribute('placeholder') || !el.matches(':placeholder-shown')) return false;
          continue;
        }
        if (el.type === 'checkbox' || el.type === 'radio') {
          if (el.checked !== el.defaultChecked || el.indeterminate) return false;
        } else if (!['button', 'submit', 'image', 'reset', 'hidden'].includes(el.type)
                   && el.value !== el.defaultValue) return false;
      }
      if (tag === 'select') {
        // With no explicit default, single-selects start at the first enabled
        // option, not at 'none'. Check selection flags, never option values.
        if (el.options.length > 4096) return false;
        let lastDefault = -1, firstEnabled = -1;
        for (let i = 0; i < el.options.length; i++) {
          const o = el.options[i];
          if (el.multiple && o.selected !== o.defaultSelected) return false;
          if (o.defaultSelected) lastDefault = i;
          if (firstEnabled < 0 && !o.matches(':disabled')) firstEnabled = i;
        }
        if (!el.multiple && el.selectedIndex !== (lastDefault >= 0 ? lastDefault : (el.size <= 1 ? firstEnabled : -1))) return false;
      }
    }
    return true;
  };
}

// Dexerion's own renderers may call any channel: the shell (file://) and the
// internal pages (dexerion://) are first-party code, and every privileged
// handler re-checks the sender in the main process (needChrome/chromeSender)
// before it acts.
//
// A page on the WEB is different. It runs in the same preload, so without a
// rule here a hostile site could call window.dexerion.invoke() with any
// channel name it liked and let the main process decide. Only three channels
// are actually injected into web pages: the password manager's save prompt
// and its autofill, and the "continue with Google" email detector. Everything
// else is refused in the page itself, before it reaches the main process.
const WEB_CHANNELS = new Set([
  'dex:login-capture',   // password manager: offer to save
  'dex:login-query',     // password manager: autofill
  'dex:google-detected', // the Google sign-in email detector
]);

function isWebPage() {
  try {
    const proto = String(window.location.protocol || '').toLowerCase();
    return proto !== 'file:' && proto !== 'dexerion:';
  } catch {
    // If the protocol cannot be read, treat the page as untrusted.
    return true;
  }
}

// Main-process -> renderer events have their own allowlist. They are one-way
// notifications for first-party pages only; web pages keep the WEB_CHANNELS
// restriction above and cannot subscribe here.
const RENDERER_EVENTS = new Set([
  'dex:overlay-fullscreen-changed', // preview overlay button label/aria-pressed
]);

function refused(ch) {
  return new Error('Dexerion: "' + ch + '" is not available to this page.');
}

contextBridge.exposeInMainWorld('dexerion', {
  invoke: (ch, ...args) => {
    if (isWebPage() && !WEB_CHANNELS.has(ch)) return Promise.reject(refused(ch));
    return ipcRenderer.invoke(ch, ...args);
  },
  on: (ch, fn) => {
    if (isWebPage() && !WEB_CHANNELS.has(ch)) return;
    ipcRenderer.on(ch, (e, ...a) => fn(...a));
  },
  // Allowlisted, one-way renderer events. Kept separate from `on` so adding a
  // main->renderer notification never widens the web-page channel set.
  onRendererEvent: (ch, fn) => {
    if (isWebPage() || !RENDERER_EVENTS.has(ch)) return;
    ipcRenderer.on(ch, (e, ...a) => fn(...a));
  },
  // Namespaced future-AI capability API (deny-by-default, see permissions.js).
  ai: {
    request: (perm) => {
      if (isWebPage()) return Promise.reject(refused('dex:ai-request'));
      return ipcRenderer.invoke('dex:ai-request', perm);
    },
  },
});
