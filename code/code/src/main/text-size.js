'use strict';

const { randomUUID } = require('node:crypto');
const sizes = Object.freeze({ small: 1, medium: 1.16, large: 1.32 });
function validSize(value) { return typeof value === 'string' && Object.hasOwn(sizes, value); }
function normalizeSize(value) { return validSize(value) ? value : 'small'; }

// Only ordinary reading blocks. An inline link should read with its sentence;
// an editor, nested list, custom element, control or figure should keep its
// site's layout. :empty skips decorative nodes and shadow-only hosts.
const blocks = 'p,li,dd,dt,blockquote,figcaption';
const phrasing = 'a,abbr,b,bdi,bdo,br,cite,code,data,del,dfn,em,i,ins,kbd,mark,q,rp,rt,ruby,s,samp,small,span,strong,sub,sup,time,u,var,wbr';
const widgetRoles = ['application','button','combobox','dialog','grid','listbox','menu','menubar','slider','spinbutton','tablist','textbox','toolbar','tree'];
const widgets = ['button','form','pre','code','nav','table','dialog','details','[contenteditable]',
  '[tabindex]:not([tabindex="-1"])','[aria-hidden="true"]', ...widgetRoles.map(role => `[role="${role}"]`)].join(',');
const selector = `:where(:is(${blocks}):not(:empty):not(:has(:not(:is(${phrasing})))):not(:has(:is(span,i,a,b,em):empty)):not(:is(${widgets})):not(:is(${widgets}) *):not(:has(:is(${widgets}))))`;

function userCSS(token) {
  // Normal USER origin, deliberately not !important: all author declarations,
  // including first-layer/inline font-size:0, take precedence. Unlike a root
  // font override, this does not enlarge every rem box on the site.
  const variants = ['medium','large'].map(size => {
    const percent = Math.round(sizes[size] * 100);
    return `@container style(${token}: ${size}) { ${selector} { font-size: ${percent}%; } }\n` +
      `@container style(${token}: ${size}-plain) { :where(body > pre) { font-size: ${percent}%; } }`;
  });
  return `@layer dexerion_reading { @media screen { ${variants.join('\n')} } }`;
}

// Set one private switch in this HTML document. No element inspection, DOM
// observer, author-node edits, privileged bridge, cross-origin access or reload.
// Removing the switch turns off the user rules even in Electron versions
// which do not reliably remove user-origin insertCSS. Print never matches.
function signalDocument(css, plainCSS) {
  if (!/^https?:$/.test(location.protocol)) return false;
  if (document.contentType === 'text/plain') css = plainCSS;
  else if (!['text/html','application/xhtml+xml'].includes(document.contentType)) return false;
  const key = Symbol.for('dexerion.appearance.readingPreference');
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
  if (!document.adoptedStyleSheets.includes(next)) document.adoptedStyleSheets = [...document.adoptedStyleSheets, next];
  if (!sheet) Object.defineProperty(document, key, { value: next, configurable: true });
  return true;
}

const documents = new WeakMap();
async function applyToContents(wc, value) {
  try {
    if (!wc || wc.isDestroyed() || !/^https?:\/\//i.test(wc.getURL())) return false;
    const size = normalizeSize(value);
    let doc = documents.get(wc);
    if (!doc && size === 'small') return true; // no work on stock pages
    if (!doc) {
      doc = { token: '--dexerion-reading-' + randomUUID(), revision: 0, install: null };
      documents.set(wc, doc);
    }
    const revision = ++doc.revision;
    if (!doc.install) doc.install = Promise.resolve(wc.insertCSS(userCSS(doc.token), { cssOrigin: 'user' }));
    try { await doc.install; } catch { if (documents.get(wc) === doc) documents.delete(wc); return false; }
    if (documents.get(wc) !== doc || revision !== doc.revision) return false;
    const css = size === 'small' ? '' : `@media screen { :root { ${doc.token}: ${size}; } }`;
    const plain = size === 'small' ? '' : `@media screen { :root { ${doc.token}: ${size}-plain; } }`;
    const script = `(${signalDocument.toString()})(${JSON.stringify(css)},${JSON.stringify(plain)})`;
    return (await wc.mainFrame.executeJavaScript(script)) === true;
  } catch {
    // A tab may have closed, navigated or declined scripts. Don't retry with
    // a debugger, page zoom, a weaker sandbox or a site-authority stylesheet.
    return false;
  }
}
function bindTabDocuments(wc, readSize) {
  wc.on('dom-ready', () => {
    documents.delete(wc);
    const size = readSize();
    if (size && size !== 'small') void applyToContents(wc, size);
  });
}
async function applyToTabs(windows, value) {
  const work = [];
  for (const st of windows.values()) {
    for (const tab of st.tabs.values()) {
      const wc = tab.view?.webContents;
      if (wc && !wc.isDestroyed()) work.push(applyToContents(wc, value));
    }
  }
  await Promise.all(work);
}

module.exports = { validSize, normalizeSize, applyToContents, applyToTabs, bindTabDocuments };
