'use strict';

// Small leaves the author's document entirely alone. Medium/Large adjust glyphs,
// not the site's zoom or the CSS pixel. No element scan or mutation observer.
const factors = Object.freeze({ small: 1, medium: 1.16, large: 1.32 });
function validSize(value) { return typeof value === 'string' && Object.hasOwn(factors, value); }
function normalizeSize(value) { return validSize(value) ? value : 'small'; }

function htmlFrame(frame) {
  // about:blank/srcdoc inherit the enclosing document. Never style devtools,
  // extensions, PDF viewers or arbitrary local files.
  for (let f = frame; f; f = f.parent) {
    const u = f.url || '';
    if (/^https?:\/\//i.test(u)) return true;
    if (!/^about:(?:blank|srcdoc)(?:[?#].*)?$/i.test(u)) return false;
  }
  return false;
}

// Serialized into the document by Electron. No IPC, no user data and no
// cross-origin DOM access; each frame owns only its sheet. Privileged code
// doesn't use any page-supplied value. One constructed sheet, never a stack.
// Electron 44.4.5 cannot reliably remove a USER-origin insertCSS sheet.
function setDocumentType(css) {
  if (document.contentType !== 'text/html' && document.contentType !== 'application/xhtml+xml') return false;
  const key = Symbol.for('dexerion.appearance.typeSheet');
  const sheet = document[key];
  if (!css) {
    if (sheet) {
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter(s => s !== sheet);
      delete document[key];
    }
    return true;
  }
  const next = sheet || new CSSStyleSheet();
  next.replaceSync(css);
  if (!document.adoptedStyleSheets.includes(next)) {
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, next];
  }
  if (!sheet) Object.defineProperty(document, key, { value: next, configurable: true });
  return true;
}

const scripts = Object.freeze(Object.fromEntries(Object.entries(factors).map(([key, factor]) => {
  // A cascade layer gives this user choice priority over ordinary unlayered
  // author !important rules. An earlier author-important layer can still win.
  // In screen media only: don't change printed documents or generated PDFs.
  const css = key === 'small' ? '' :
    `@layer dexerion_type_preference { @media screen { *, *::before, *::after { font-size-adjust: ic-height ${factor} !important; } } }`;
  return [key, `(${setDocumentType.toString()})(${JSON.stringify(css)})`];
})));

async function applyToFrame(frame, value) {
  try {
    if (!frame || !htmlFrame(frame)) return false;
    return (await frame.executeJavaScript(scripts[normalizeSize(value)])) === true;
  } catch {
    // Detached frames, sandboxed no-script frames and non-HTML viewer surfaces
    // can decline styling. Never relax their sandbox or reload them to retry.
    return false;
  }
}

// Every newly created, restored or just-woken tab comes through this wire-up.
function bindTabDocuments(wc, readSize, frameForId) {
  wc.on('dom-ready', () => {
    const value=readSize();
    if(!value || value==='small')return;
    try { void applyToFrame(wc.mainFrame,value); } catch { /* view was destroyed */ }
  });
  wc.on('did-frame-finish-load', (_e,isMain,pid,rid) => {
    if(isMain)return;
    const value=readSize();
    if(!value || value==='small')return;
    try { void applyToFrame(frameForId(pid,rid),value); } catch { /* frame detached */ }
  });
}
async function applyToTabs(windows, value) {
  const work = [];
  for (const st of windows.values()) {
    for (const tab of st.tabs.values()) {
      try {
        const wc = tab.view?.webContents;
        if (!wc || wc.isDestroyed()) continue; // do not wake a discarded tab
        for (const frame of wc.mainFrame.framesInSubtree) work.push(applyToFrame(frame, value));
      } catch { /* a tab can disappear between enumeration and access */ }
    }
  }
  await Promise.all(work);
}

module.exports = { validSize, normalizeSize, applyToFrame, applyToTabs, bindTabDocuments };
