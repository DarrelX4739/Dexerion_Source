'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const vm = require('node:vm');
const { syntheticPdf } = require('../e2e/synthetic-pdf.cjs');
const source = path.resolve(__dirname, '../../code/src/main/ai-pdf-attachment.js');
const pdf = syntheticPdf().toString('base64');
const origin = 'dexsite://pdf-text-extractor.invalid';
const response = { text: 'example', pages: 2 };

function fixture() {
  const open = [], data = {}, owner = new EventEmitter();
  owner.isDestroyed = () => data.ownerClosed === true;
  const session = {
    setPermissionCheckHandler: cb => data.check = cb,
    setPermissionRequestHandler: cb => data.permission = cb,
    webRequest: { onBeforeRequest: cb => data.before = cb },
    protocol: { handle: (scheme, fn) => { data.scheme = scheme; data.serve = fn; } },
  };
  class BrowserWindow {
    constructor(opts) {
      this.options = opts; open.push(this);
      this.webContents = new EventEmitter();
      this.webContents.setWindowOpenHandler = cb => data.popup = cb;
      this.webContents.executeJavaScript = code => {
        data.source = code;
        return data.parse ? data.parse() : Promise.resolve(response);
      };
    }
    loadURL(url) { data.url = url; return data.load ? data.load() : Promise.resolve(); }
    destroy() { this.closed = true; }
    isDestroyed() { return !!this.closed; }
  }
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(source, 'utf8'), {
    module, __dirname: path.dirname(source), Response,
    setTimeout: (cb, ms) => { data.timeout = cb; data.ms = ms; return 1; },
    clearTimeout: () => { data.timeout = null; },
    require: name => name === 'electron' ? {
      BrowserWindow, session: { fromPartition: (partition, options) => {
        data.partition = partition; data.sessionOptions = options; return session;
      } },
    } : require(name),
  }, { filename: source });
  return { open, data, owner, extract: module.exports.extractPdfAttachment };
}

test('dedicated disposable sandbox: no preload, network, permissions, navigation, or persistent session', async () => {
  const f = fixture();
  assert.deepEqual(await f.extract(f.owner, pdf), response);
  assert.equal(f.open.length, 1);
  const prefs = f.open[0].options.webPreferences;
  assert.equal(f.open[0].options.show, false);
  assert.equal(prefs.sandbox, true);
  assert.equal(prefs.contextIsolation, true);
  assert.equal(prefs.nodeIntegration, false);
  assert.equal(prefs.webSecurity, true);
  assert.equal(prefs.preload, undefined);
  assert.equal(f.data.partition.startsWith('persist:'), false);
  assert.equal(f.data.sessionOptions.cache, false);
  assert.equal(f.data.check(), false);
  f.data.permission(null, 'download', allowed => assert.equal(allowed, false));
  assert.equal(f.data.popup().action, 'deny');
  let prevented = false;
  f.open[0].webContents.emit('will-navigate', { preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(f.data.scheme, 'dexsite');
  for (const target of ['https://example.invalid/x', 'file:///x', origin + '/extra']) {
    f.data.before({ url: target }, info => assert.equal(info.cancel, true));
    assert.equal((await f.data.serve({ method: 'GET', url: target })).status, 404);
  }
  const document = await f.data.serve({ method: 'GET', url: f.data.url });
  assert.match(document.headers.get('Content-Security-Policy'), /connect-src 'none'/);
  assert.equal(document.headers.get('Cache-Control'), 'no-store');
  assert.match(f.data.source, /Uint8Array\.fromBase64/);
  assert.equal(f.open[0].closed, true);
  assert.equal(f.owner.listenerCount('destroyed'), 0);
});
test('malformed base64 or closing caller cannot start a process', async () => {
  const f = fixture();
  await assert.rejects(f.extract(f.owner, "'abc"), /Invalid PDF data/);
  await assert.rejects(f.extract(f.owner, '===='), /Invalid PDF data/);
  f.data.ownerClosed = true;
  await assert.rejects(f.extract(f.owner, pdf), /window closed/);
  assert.equal(f.open.length, 0);
});
test('one parse at a time; owner close and timeout discard the renderer and unlock the next job', async () => {
  const f = fixture();
  f.data.load = () => new Promise(() => {});
  const first = f.extract(f.owner, pdf);
  await assert.rejects(f.extract(f.owner, pdf), /current PDF/);
  assert.equal(f.open.length, 1);
  f.owner.emit('destroyed');
  await assert.rejects(first, /window closed/);
  assert.equal(f.open[0].closed, true);
  const second = f.extract(f.owner, pdf);
  assert.equal(f.data.ms, 30000);
  f.data.timeout();
  await assert.rejects(second, /took too long/);
  assert.equal(f.open[1].closed, true);
  assert.equal(f.data.timeout, null);
  delete f.data.load;
  assert.deepEqual(await f.extract(f.owner, pdf), response);
  assert.equal(f.open[2].closed, true);
});
test('parser crashes and out-of-range renderer output are safely rejected with teardown', async () => {
  const f = fixture();
  f.data.parse = () => Promise.reject(new Error('internal status that should not escape'));
  await assert.rejects(f.extract(f.owner, pdf), /Could not extract text/);
  assert.equal(f.open[0].closed, true);
  f.data.parse = () => Promise.resolve({ text: 'z'.repeat(20001), pages: 2 });
  await assert.rejects(f.extract(f.owner, pdf), /Invalid PDF extraction result/);
  assert.equal(f.open[1].closed, true);
});
