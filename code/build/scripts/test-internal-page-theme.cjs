'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { JSDOM } = require('jsdom');
const script = readFileSync(join(__dirname, '../../code/assets/page-theme.js'), 'utf8');
const dark = 'dexerion://assets/logo.png', light = 'dexerion://assets/logo-light.png';
const flush = () => new Promise(resolve => setImmediate(resolve));

function fixture(t, nativeLight) {
  const dom = new JSDOM(`<img id="brand" src="${dark}"><img id="external" src="https://site.example/logo.png">`,
    { url: 'https://example.invalid/', runScripts: 'outside-only' });
  t.after(() => dom.window.close());
  let changed, resolve, reject;
  const snapshot = new Promise((yes, no) => { resolve = yes; reject = no; });
  const { window } = dom, doc = window.document;
  window.matchMedia = () => ({ matches: nativeLight });
  window.dexerion = {
    on: (name, fn) => { assert.equal(name, 'dex:ui-theme'); changed = fn; },
    invoke: name => { assert.equal(name, 'dex:get-state'); return snapshot; },
  };
  window.eval(script);
  return { doc, root: doc.documentElement, changed, resolve, reject };
}

test('native first paint, late snapshot and partial live settings agree without a theme rollback', async t => {
  const f = fixture(t, true);
  assert.equal(f.root.dataset.theme, 'light');
  assert.equal(f.doc.querySelector('#brand').src, light);
  f.changed({ theme: 'dark', accent: '#888888' });
  f.resolve({ ui: { theme: 'light', accent: '#112244', fontSize: 'large' } });
  await flush();
  assert.equal(f.root.dataset.theme, 'dark');
  assert.equal(f.root.dataset.textSize, 'large');
  assert.equal(f.root.style.getPropertyValue('--accent'), '#888888');
  assert.equal(f.doc.querySelector('#brand').src, dark);
});

test('a failed initial read does not undo a live theme change', async t => {
  const f = fixture(t, false);
  f.changed({ theme: 'light', accent: '#1f6f6b', fontSize: 'medium' });
  f.reject(new Error('Profile temporarily unavailable'));
  await flush();
  assert.equal(f.root.dataset.theme, 'light');
  assert.equal(f.root.dataset.textSize, 'medium');
  assert.equal(f.doc.querySelector('#brand').src, light);
});

test('switches and inserted markup recolour only Dexerion’s own logo', async t => {
  const f = fixture(t, true);
  f.resolve({ ui: { theme: 'light' } });
  await flush();
  const section = f.doc.createElement('section');
  section.innerHTML = `<div><img src="${dark}"></div><img src="https://site.example/logo-light.png">`;
  f.doc.body.append(section);
  const direct = f.doc.createElement('img');
  direct.src = dark;
  f.doc.body.append(direct);
  await flush();
  const nested = section.querySelector('div img');
  assert.equal(nested.src, light);
  assert.equal(direct.src, light);
  assert.equal(f.doc.querySelector('#external').src, 'https://site.example/logo.png');
  // Settings may set its root optimistically before the committed event.
  f.root.dataset.theme = 'dark';
  f.changed({ theme: 'dark' });
  assert.equal(nested.src, dark);
  assert.equal(direct.src, dark);
  assert.equal(section.lastChild.src, 'https://site.example/logo-light.png');
});

test('small secondary labels remain legible on neutral rest, hover and active surfaces in both modes', () => {
  const css = readFileSync(join(__dirname, '../../code/assets/tokens.css'), 'utf8');
  // Check the actual shipped palette, independently of DOM emulators’ CSS colour support.
  const lum = hex => {
    const [r,g,b] = hex.match(/../g).map(x => parseInt(x,16) / 255)
      .map(x => x <= 0.04045 ? x/12.92 : ((x+0.055)/1.055)**2.4);
    return 0.2126*r + 0.7152*g + 0.0722*b;
  };
  for (const [scheme, selector] of [['light', ':root {'], ['dark', '[data-theme="dark"] {']]) {
    const body = css.slice(css.indexOf(selector) + selector.length).split('}')[0];
    const colors = Object.fromEntries(Array.from(body.matchAll(/--dx-([\w-]+):\s*#([\da-f]{6});/gi), match => [match[1], lum(match[2])]));
    for (const name of ['text-faint','text-ghost']) for (const surface of ['bg','surface','field','surface-hover','surface-active']) {
      const a=colors[name], b=colors[surface], ratio=(Math.max(a,b)+0.05)/(Math.min(a,b)+0.05);
      assert.ok(ratio >= 4.5, `${scheme} ${name} on ${surface}: ${ratio.toFixed(2)}:1`);
    }
  }
});
