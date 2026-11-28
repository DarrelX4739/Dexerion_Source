'use strict';
// Launch with Node. This starts two independent exact-version sandboxed
// Electron processes using the same disposable ProfileStore directory.
// Uses real WebContentsViews but no BrowserWindow/display or network.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { spawnSync } = require('node:child_process');
const appRoot = process.env.DEX_TEXT_TEST_APP_ROOT || path.join(__dirname, '../../code');
const url = 'https://alpha.example/';
const selector = ['fixed', 'relative', 'authored', 'cjk', 'rtl'];
const closeEnough = (a, b, epsilon = 0.8) => Math.abs(a - b) <= epsilon;
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

function runParent() {
  const electron = process.env.DEX_TEXT_TEST_ELECTRON || require(path.join(appRoot, '../build/node_modules/electron'));
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'dex-text-test-'));
  try {
    for (const stage of ['seed', 'relaunch']) {
      const args = ['--headless', '--disable-gpu', '--site-per-process', `--user-data-dir=${profile}`];
      if (process.platform === 'linux') args.push('--ozone-platform=headless');
      const p = spawnSync(electron, [...args, __filename, profile, stage], {
        encoding: 'utf8', timeout: 30000, windowsHide: true,
      });
      if (p.stdout) process.stdout.write(p.stdout);
      if (p.status !== 0 && p.stderr) process.stderr.write(p.stderr);
      if (p.error) throw p.error;
      assert.equal(p.status, 0, `${stage}: Electron exited ${p.status} (${p.signal || 'no signal'})`);
    }
  } finally {
    // Only the unique directory made immediately above, never an app profile.
    if (fs.existsSync(profile)) fs.rmSync(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
  }
}

const htmlEscape = s => s.replaceAll('&', '&amp;').replaceAll('"', '&quot;');
const documentHTML = '<!doctype html><meta charset="utf-8"><title>Type fixture</title><link rel="stylesheet" href="/styles.css">';
const samples = '<main><span id="fixed">Fixed pixels</span> <span id="relative">Relative units</span> ' +
  '<span id="authored">Explicit font-size-adjust</span> <span id="cjk">漢字假名交じり</span> ' +
  '<span id="rtl">قراءة النص</span><img id="image" src="/sample.svg" alt=""></main>';
const typeCSS = 'body{font:16px Arial}span{display:inline-block;white-space:nowrap}' +
  '#fixed{font:20px Georgia}#relative{font:1.2em monospace}#authored{font-size-adjust:ex-height .5!important}' +
  '#cjk{font:20px "Noto Sans CJK SC",sans-serif}#rtl{font:20px "Noto Naskh Arabic",sans-serif}' +
  '#image{width:3em;height:12px}';
const CSP = "default-src 'none'; frame-src https: about:; img-src 'self'; style-src 'self'; script-src 'none'";

function routeFixture({ url: requestURL }) {
  const u = new URL(requestURL);
  if (u.pathname === '/styles.css') return new Response(typeCSS, { headers: { 'content-type': 'text/css' } });
  if (u.pathname === '/sample.svg') {
    return new Response('<svg xmlns="http://www.w3.org/2000/svg" width="16" height="8"><rect width="16" height="8" fill="teal"/></svg>',
      { headers: { 'content-type': 'image/svg+xml' } });
  }
  const frames = u.pathname === '/'
    ? '<iframe id="same" src="/same"></iframe><iframe id="cross" src="https://beta.example/cross"></iframe>' +
      '<iframe id="limited" sandbox="allow-same-origin" src="/limited"></iframe>' +
      `<iframe id="srcdoc" srcdoc="${htmlEscape(documentHTML + samples)}"></iframe><iframe id="blank" src="about:blank"></iframe>`
    : u.pathname === '/cross'
      ? '<iframe id="nested-same" src="/same"></iframe><iframe id="nested-cross" src="https://gamma.example/nested"></iframe>'
      : '';
  return new Response(documentHTML + samples + frames,
    { headers: { 'content-type': 'text/html;charset=utf-8', 'content-security-policy': CSP } });
}

function sample(doc = document) {
  return Object.fromEntries([...doc.querySelectorAll('span,img')].map(node => {
    const rect = node.getBoundingClientRect();
    const s = doc.defaultView.getComputedStyle(node);
    return [node.id, { width: rect.width, height: rect.height, font: s.fontFamily,
      declaredSize: s.fontSize, adjust: s.fontSizeAdjust, naturalWidth: node.naturalWidth ?? null }];
  }));
}
const sampleScript = `(${sample.toString()})()`;
const limitedScript = `(${sample.toString()})(document.querySelector('#limited').contentDocument)`;

async function runElectron() {
  const stage = process.argv.at(-1);
  const folder = process.argv.at(-2);
  assert.ok(['seed', 'relaunch'].includes(stage), 'run under the Node driver, not against a real app profile');
  assert.equal(path.basename(folder).startsWith('dex-text-test-'), true);
  assert.equal(process.argv.some(x => x === '--no-sandbox'), false);
  const { app, WebContentsView, webFrameMain, session } = require('electron');
  const { applyToFrame, applyToTabs } = require(path.join(appRoot, 'src/main/text-size'));
  const { ProfileStore } = require(path.join(appRoot, 'src/main/profile'));
  app.setPath('userData', folder);
  const timeout = setTimeout(() => app.exit(124), 25000);
  await app.whenReady();
  const store = new ProfileStore();
  store.load();
  const S = store.data.settings;
  const winA = { tabs: new Map([['sleeping', { view: null }]]) };
  const winB = { tabs: new Map() };
  const windows = new Map([[1, winA], [2, winB]]);
  const partitions = [session.defaultSession, session.fromPartition('persist:dexacc-independent')];
  assert.notEqual(partitions[0], partitions[1], 'independent account session');
  for (const ses of partitions) await ses.protocol.handle('https', routeFixture);
  const owner = new Map();

  function wire(wc) {
    // Match the application lifecycle without creating a top-level window.
    // Reading S here catches new navigations after a settings change.
    wc.on('dom-ready', () => {
      if (S.fontSize !== 'small') void applyToFrame(wc.mainFrame, S.fontSize);
    });
    wc.on('did-frame-finish-load', (_event, isMain, pid, rid) => {
      if (!isMain && S.fontSize !== 'small') {
        const frame = webFrameMain.fromId(pid, rid);
        if (frame) void applyToFrame(frame, S.fontSize);
      }
    });
  }

  async function open(win, tab, ses, zoom = 1.25) {
    const view = new WebContentsView({ webPreferences: {
      session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false,
    } });
    const wc = view.webContents;
    assert.equal(wc.getLastWebPreferences().sandbox, true);
    owner.set(wc.id, view);
    win.tabs.set(tab, { view });
    wire(wc);
    await wc.loadURL(url);
    wc.setZoomFactor(zoom);
    // about:blank inherits its parent's origin. Give it actual text from
    // the parent fixture, not by changing the blank frame's permissions.
    const blankHTML = documentHTML + samples;
    await wc.executeJavaScript(`(() => {
      const d = document.getElementById('blank').contentDocument;
      const parsed = new DOMParser().parseFromString(${JSON.stringify(blankHTML)},'text/html');
      d.head.replaceChildren(...parsed.head.childNodes);
      d.body.replaceChildren(...parsed.body.childNodes);
    })()`);
    // Host zoom propagation to independently scheduled OOPIFs is asynchronous.
    await delay(250);
    return wc;
  }

  async function snap(wc) {
    const fns = wc.mainFrame.framesInSubtree.filter(f => !f.url.endsWith('/limited'));
    assert.equal(fns.length, 7, 'main, direct same/cross, nested same/cross, srcdoc and blank');
    const data = new Map();
    for (const f of fns) {
      let key = f.url;
      if (key === 'about:blank') key = 'about:blank';
      assert.ok(!data.has(key), `duplicate frame url: ${key}`);
      data.set(key, { pid: f.processId, samples: await f.executeJavaScript(sampleScript) });
    }
    assert.equal(new Set([...data.values()].map(v => v.pid)).size, 3, 'verify real out-of-process frames');
    data.set('limited', { samples: await wc.executeJavaScript(limitedScript) });
    for (const [key, { samples: s }] of data) {
      assert.ok(s?.fixed?.width > 0, `fixture has content in ${key}`);
      assert.ok(closeEnough(s.image.width, 48) && closeEnough(s.image.height, 12), `unchanged image bounds in ${key}`);
      assert.equal(s.image.naturalWidth, 16, `fixture image loaded in ${key}`);
    }
    return data;
  }

  function scales(before, after, ratio, { same = false } = {}) {
    assert.deepEqual([...after.keys()].sort(), [...before.keys()].sort());
    for (const [key, { samples: row }] of before) {
      const expectedSame = same || key === 'limited';
      const cand = after.get(key).samples;
      for (const id of selector) {
        if (expectedSame) {
          assert.ok(closeEnough(cand[id].width, row[id].width), `width restored: ${key} ${id}`);
          assert.ok(closeEnough(cand[id].height, row[id].height), `height restored: ${key} ${id}`);
          assert.equal(cand[id].adjust, row[id].adjust, `author font adjustment restored: ${key} ${id}`);
        } else {
          assert.ok(cand[id].width > row[id].width * ratio, `text grew: ${key} ${id}: ${row[id].width} → ${cand[id].width}`);
        }
        assert.equal(cand[id].font, row[id].font);
        assert.equal(cand[id].declaredSize, row[id].declaredSize);
      }
      assert.ok(closeEnough(cand.image.width, row.image.width) && closeEnough(cand.image.height, row.image.height));
      assert.equal(cand.image.naturalWidth, row.image.naturalWidth);
    }
  }

  async function change(size, ...contents) {
    S.fontSize = size;
    await applyToTabs(windows, size);
    for (const wc of contents) {
      const expected = wc.session === partitions[0] ? 1.25 : 1;
      assert.ok(closeEnough(wc.getZoomFactor(), expected, 0.001), 'font picker does not alter independent per-site zoom');
    }
  }

  async function sleep(win, key) {
    const { view } = win.tabs.get(key);
    const wc = view.webContents;
    win.tabs.set(key, { view: null });
    const id = wc.id;
    owner.delete(id);
    const closed = once(wc, 'destroyed');
    wc.close();
    await closed;
    assert.equal(wc.isDestroyed(), true);
    return id;
  }

  async function checkPrint(wc) {
    wc.debugger.attach('1.3');
    try {
      await wc.debugger.sendCommand('Emulation.setEmulatedMedia', { media: 'print' });
      const print = await wc.mainFrame.executeJavaScript(sampleScript);
      assert.equal(print.fixed.adjust, 'none', 'screen typography must not affect print');
      assert.equal(print.authored.adjust, '0.5', 'author print adjustment left intact');
    } finally {
      await wc.debugger.sendCommand('Emulation.setEmulatedMedia', { media: '' });
      wc.debugger.detach();
    }
  }

  if (stage === 'seed') {
    assert.equal(S.fontSize, 'small', 'fresh profile is Small');
    const a = await open(winA, 'live', partitions[0]);
    const b = await open(winB, 'separate', partitions[1], 1);
    const base = [await snap(a), await snap(b)];
    const oldId = await sleep(winB, 'separate');
    await change('medium', a);
    const ma = await snap(a);
    scales(base[0], ma, 1.09);
    const woke = await open(winB, 'separate', partitions[1], 1);
    assert.notEqual(woke.id, oldId);
    const mb = await snap(woke);
    scales(base[1], mb, 1.09);
    await change('large', a, woke);
    const large = [await snap(a), await snap(woke)];
    scales(ma, large[0], 1.08);
    scales(mb, large[1], 1.08);
    await checkPrint(a);
    await change('small', a, woke);
    const restored = [await snap(a), await snap(woke)];
    scales(base[0], restored[0], 1, { same: true });
    scales(base[1], restored[1], 1, { same: true });
    const widths = [base[0], ma, large[0], restored[0]].map(frames => frames.get(url).samples.fixed.width.toFixed(2));
    console.log(`Electron ${process.versions.electron} / Chromium ${process.versions.chrome}: fixed text widths ${widths.join(' → ')} CSS px at 125% zoom.`);
    await change('large', a, woke);
    assert.equal(store.saveNow(), true, store.lastError);
    console.log('PASS Small → Medium → Large → Small across real frames, isolated accounts, recreated view, strict CSP, unchanged zoom/images, and print exclusion.');
  } else {
    assert.equal(S.fontSize, 'large', 'ProfileStore restores Large in a second process');
    const fresh = await open(winA, 'fresh', partitions[0]);
    const large = await snap(fresh);
    for (const [key, { samples: d }] of large) {
      if (key !== 'limited') assert.notEqual(d.fixed.adjust, 'none', `restored preference reaches fresh ${key}`);
    }
    await change('small', fresh);
    const small = await snap(fresh);
    scales(small, large, 1.2);
    console.log('PASS reloaded profile in a distinct Electron process and applied Large to a new WebContentsView before resetting to Small.');
  }
  clearTimeout(timeout);
  for (const view of owner.values()) {
    if (!view.webContents.isDestroyed()) view.webContents.close();
  }
  app.exit(0);
}

if (!process.versions.electron) {
  runParent();
} else {
  runElectron().catch(err => {
    console.error(err);
    require('electron').app.exit(1);
  });
}
