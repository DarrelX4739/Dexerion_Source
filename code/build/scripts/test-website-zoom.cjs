'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createWebsiteZoom, siteDocument, allowsZoom } = require('../../code/src/main/website-zoom');
const { createMainFrameResponses } = require('../../code/src/main/main-frame-responses');

const html = { 'Content-Type': ['text/html; charset=utf-8'] };
const pdf = { 'content-type': ['application/pdf'] };
const origin = 'https://example.test', other = 'https://elsewhere.test';
const key = event => ({ isMainFrame: true, isSameDocument: false, ...event });

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dex-website-zoom-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let level = 5, failWrite = false, id = 0, requestId = 0;
  const accountDir = owner => path.join(dir, owner);
  const file = owner => path.join(accountDir(owner), 'website-zoom.json');
  const writes = [], eligible = new Set(['personal', 'work']);
  const responses = createMainFrameResponses();
  const options = {
    accountDir, responses, uiSizing: () => level, isAccount: owner => eligible.has(owner),
    writeJsonAtomic(file, doc, options) {
      writes.push({ file, doc, options });
      if (failWrite) throw new Error('synthetic disk failure');
      fs.writeFileSync(file + '.tmp', JSON.stringify(doc));
      fs.renameSync(file + '.tmp', file);
    },
  };
  function session(enabled = true) {
    const s = { callback: null, registrations: 0, hosts: new Map(), defaultZoom: 1, hostMutations: [],
      webRequest: { onResponseStarted(_filter, fn) {
        s.callback = fn || null;
        s.registrations += 1;
      } },
    };
    if (enabled) responses.enable(s);
    return s;
  }
  function tab(controller, session, owner = 'personal', managed = true) {
    const wc = new EventEmitter();
    Object.assign(wc, {
      id: ++id, session, current: true, mode: 'default', temp: 1, destroyed: false, operations: [], mainFrame: { url: '' },
      isDestroyed() { return this.destroyed; },
      getZoomMode() { return this.mode; },
      getZoomFactor() { return this.mode === 'default' ? (session.hosts.get(this.host) ?? session.defaultZoom) : this.temp; },
      setZoomMode(mode) {
        if (mode === this.mode) return;
        const original = this.getZoomFactor();
        this.operations.push(mode);
        // Mirrors Electron 44's host default fallback: dropping isolated
        // directly publishes its temporary value if no native level exists.
        if (mode === 'default' && !session.hosts.has(this.host)) {
          session.hostMutations.push([this.host, original]);
          if (original !== session.defaultZoom) session.hosts.set(this.host, original);
        }
        this.temp = mode === 'disabled' ? session.defaultZoom : original;
        this.mode = mode;
      },
      setZoomFactor(factor) {
        this.operations.push(factor);
        if (this.mode === 'isolated') this.temp = factor;
        else if (factor === session.defaultZoom) session.hosts.delete(this.host);
        else session.hosts.set(this.host, factor);
      },
      start(raw, flags) { this.emit('did-start-navigation', key({ url: raw, ...flags })); },
      finish(raw, status = 200, frame = { url: raw }) {
        this.host = new URL(raw).hostname;
        this.mainFrame = frame;
        this.emit('did-navigate', {}, raw, status);
        return frame;
      },
      respond(raw, mime, { late = false, fromId = false, fromCache = false, type = 'mainFrame', status = 200, frame } = {}) {
        const response = { id: ++requestId, url: raw, resourceType: type, statusCode: status, responseHeaders: mime, fromCache,
          ...(fromId ? { webContentsId: this.id } : { webContents: this }),
        };
        this.start(raw);
        controller.allowedRequest(this, response);
        if (!late) session.callback?.(response);
        const page = this.finish(raw, status, frame);
        if (late) session.callback?.(response);
        return page;
      },
      destroy() {
        this.destroyed = true;
        Object.defineProperty(this, 'id', { get() { throw new Error('Object destroyed'); } });
        this.emit('destroyed');
      },
    });
    if (managed) controller.bind(wc, owner, () => wc.current);
    return wc;
  }
  return {
    newController: () => createWebsiteZoom(options), session, tab, eligible, file, writes,
    level(next) { level = next; },
    fail(next = true) { failWrite = next; },
  };
}

test('website eligibility is based on a proven outer HTML response; PDF, downloads and internal documents are excluded', t => {
  assert.equal(siteDocument(origin + '/file%2EPDF?download=0'), null);
  assert.equal(siteDocument(origin + '/main#anchor').key, origin + '/main');
  assert.equal(siteDocument('https://alice:secret@example.test/'), null);
  for (const raw of ['chrome-extension://aaa/index.html','dexerion://settings','dexsite://artifact/page.html','about:blank','file:///tmp/test.html','data:text/html,test','https://x.invalid/%zz']) {
    assert.equal(siteDocument(raw), null);
  }
  assert.equal(allowsZoom(html), true);
  assert.equal(allowsZoom({ 'content-type': ['application/xhtml+xml'] }), true);
  assert.equal(allowsZoom(pdf), false);
  assert.equal(allowsZoom({ 'content-type': ['text/html', 'application/pdf'] }), false);
  assert.equal(allowsZoom({ ...html, 'Content-Disposition': [' attachment; filename=page.html'] }), false);
  assert.equal(allowsZoom({}), false);

  const f = fixture(t), ctl = f.newController(), session = f.session();
  f.level(10);
  const page = f.tab(ctl, session);
  page.respond(origin + '/real', html, { fromId: true });
  assert.equal(page.getZoomFactor(), 1.32);
  for (const [raw, mime] of [[origin + '/opaque-file', pdf], [origin + '/literal.pdf', html], [origin + '/unknown', {}],
    ['dexerion://reader', html], ['file:///my-document.html', html], ['dexsite://artifact/page.html', html],
    ['chrome-extension://viewer/index.html', html]]) {
    page.respond(raw, mime);
    assert.equal(page.mode, 'default', raw);
    assert.equal(page.getZoomFactor(), 1, raw);
    assert.equal(ctl.manual(page, 'zoom-in'), null, raw);
  }
  assert.deepEqual(session.hostMutations.filter(([,factor]) => factor !== 1), []);
});

test('durable defaults update current and new views, while explicit 100%, Reset and named profile choices survive restart', t => {
  const f = fixture(t), ctl = f.newController(), solo = f.session(), work = f.session();
  const a = f.tab(ctl, solo), peer = f.tab(ctl, solo), another = f.tab(ctl, work, 'work');
  const privateSession = f.session(false), privateView = f.tab(ctl, privateSession);
  const popup = f.tab(ctl, solo, 'personal', false);
  for (const tab of [a, peer, another, privateView, popup]) tab.respond(origin + '/normal', html);
  assert.equal(solo.registrations, 1);
  assert.equal(privateSession.registrations, 0);
  f.level(7);
  ctl.refresh();
  assert(a.getZoomFactor() === 1.1 && peer.getZoomFactor() === 1.1 && another.getZoomFactor() === 1.1);
  assert(privateView.getZoomFactor() === 1 && popup.getZoomFactor() === 1);
  assert.equal(ctl.manual(a, 'zoom-out').message, 'Zoom: 100%');
  assert.equal(ctl.manual(another, 'zoom-in').message, 'Zoom: 120%');
  assert.equal(f.writes[0].options.requireFlush, true);
  assert.equal(a.getZoomFactor(), 1);
  assert.equal(peer.getZoomFactor(), 1);
  assert.equal(another.getZoomFactor(), 1.2);
  f.level(10);
  ctl.refresh();
  assert.equal(a.getZoomFactor(), 1);
  assert.equal(another.getZoomFactor(), 1.2);
  const crossOrigin = f.tab(ctl, solo);
  crossOrigin.respond('https://example.test:8080/normal', html);
  assert.equal(crossOrigin.getZoomFactor(), 1.32, 'scheme+host+port are part of an explicit override');
  assert.equal(ctl.manual(a, 'zoom-reset').message, 'Zoom: 132%');
  assert.equal(peer.getZoomFactor(), 1.32);
  assert.deepEqual(JSON.parse(fs.readFileSync(f.file('personal'),'utf8')).entries, [[origin, null]]);
  for (const tab of [a, peer, crossOrigin, another]) tab.destroy();
  assert.equal(solo.callback, null);
  const restart = f.newController();
  const resumed = f.tab(restart, solo), resumedWork = f.tab(restart, work, 'work'), slept = f.tab(restart, solo);
  resumed.respond(origin + '/again', html);
  resumedWork.respond(origin + '/again', html);
  slept.respond(other + '/woken', html);
  assert.equal(resumed.getZoomFactor(), 1.32);
  assert.equal(resumedWork.getZoomFactor(), 1.2);
  assert.equal(slept.getZoomFactor(), 1.32);
  assert.equal(ctl.manual(privateView, 'zoom-reset'), null);
});

test('older Chromium per-host choices win until Reset, and never bleed across navigation', t => {
  const f = fixture(t), ctl = f.newController(), session = f.session();
  f.level(8);
  session.hosts.set('elsewhere.test', 1.7);
  const tab = f.tab(ctl, session);
  const prior = tab.respond(origin + '/first', html);
  assert.equal(tab.getZoomFactor(), 1.16);
  tab.respond(other + '/second', html, { late: true });
  assert.equal(tab.getZoomFactor(), 1.7, 'legacy override read in native mode');
  ctl.manual(tab, 'zoom-reset');
  assert.equal(tab.getZoomFactor(), 1.16);
  tab.start(origin + '/first');
  tab.finish(origin + '/first', -1, prior);
  assert.equal(tab.getZoomFactor(), 1.16, 'a confirmed BFCache document regains the default');
  tab.respond(other + '/second', html);
  assert.equal(tab.getZoomFactor(), 1.16, 'the persisted Reset masks the legacy override');
  assert.equal(session.hosts.get('elsewhere.test'), 1.7, 'native legacy preferences were not overwritten');
  assert.equal(session.hosts.has('example.test'), false);
  const restarted = f.tab(f.newController(), f.session());
  restarted.session.hosts.set('elsewhere.test', 1.7);
  f.level(0);
  restarted.respond(other + '/second', html);
  assert.equal(restarted.getZoomFactor(), .8);
});

test('redirects and stale responses cannot apply an old zoom to a replacement page; subframes never select a factor', t => {
  const f=fixture(t), ctl=f.newController(), session=f.session(), page=f.tab(ctl, session);
  f.level(8);
  page.start(origin + '/old');
  const req=(id,url)=>({ id, url, statusCode:200, resourceType:'mainFrame', responseHeaders:html, webContents:page });
  ctl.allowedRequest(page,req(1,origin + '/old'));
  page.finish(origin + '/old');
  page.start(other + '/next');
  ctl.allowedRequest(page,req(2,other + '/next'));
  session.callback(req(1,origin + '/old'));
  assert.equal(page.getZoomFactor(),1);
  ctl.allowedRequest(page,req(2,other + '/final'));
  session.callback(req(2,other + '/next'));
  session.callback({...req(2,other + '/final'),resourceType:'subFrame'});
  page.finish(other + '/final');
  assert.equal(page.getZoomFactor(),1);
  session.callback(req(2,other + '/final'));
  assert.equal(page.getZoomFactor(),1.16);
  page.start(other + '/next#client',{isSameDocument:true});
  page.mainFrame.url=other + '/next#client';
  f.level(10);
  ctl.refresh();
  assert.equal(page.getZoomFactor(),1.32);
  page.current=false;
  f.level(5);
  ctl.refresh();
  assert.equal(page.getZoomFactor(),1.32,'a replaced native view is ignored');
});

test('failed or unreadable override writes do not change the zoom or original file', t => {
  const f=fixture(t), ctl=f.newController(), session=f.session(), page=f.tab(ctl,session);
  f.level(10);
  page.respond(origin,html);
  f.fail();
  assert.equal(ctl.manual(page,'zoom-out').ok,false);
  assert.equal(page.getZoomFactor(),1.32);
  assert.equal(fs.existsSync(f.file('personal')),false);
  f.fail(false);
  fs.writeFileSync(f.file('personal'), 'bad JSON');
  const secondary=f.tab(f.newController(),session);
  secondary.respond(origin,html);
  assert.equal(ctl.manual(secondary,'zoom-out'), null, 'the second controller owns its own view');
  const third=f.newController(), malformed=f.tab(third,session);
  malformed.respond(origin,html);
  assert.equal(third.manual(malformed,'zoom-out').ok,false);
  assert.equal(fs.readFileSync(f.file('personal'),'utf8'),'bad JSON');
});

test('an isolated mode owned by an extension is left alone', t => {
  const f=fixture(t), ctl=f.newController(), session=f.session(), page=f.tab(ctl,session);
  page.respond(origin,html);
  page.setZoomMode('isolated');
  page.setZoomFactor(1.5);
  f.level(10);
  ctl.refresh();
  assert.equal(page.getZoomFactor(),1.5);
  assert.equal(ctl.manual(page,'zoom-out'),null);
});

test('resource metadata does not survive a superseding document start, including reloads at the same URL', t => {
  const f = fixture(t), ctl = f.newController(), session = f.session(), page = f.tab(ctl, session);
  const raw = origin + '/document';
  const htmlReply = { id: 17, url: raw, statusCode: 200, resourceType: 'mainFrame', responseHeaders: html, webContents: page };
  f.level(10);
  page.start(raw);
  ctl.allowedRequest(page, htmlReply);
  session.callback(htmlReply);
  // A newer same-URL navigation is served without an observable network
  // response. The old provisional load never committed.
  page.start(raw);
  page.finish(raw, 200);
  assert.equal(page.getZoomFactor(), 1);
  session.callback(htmlReply);
  assert.equal(page.getZoomFactor(), 1);
  page.respond(raw, {}, { status: 304, fromCache: true });
  assert.equal(page.getZoomFactor(), 1, 'raw 304 headers are not document type evidence');
  page.respond(raw, pdf, { fromCache: true });
  assert.equal(page.getZoomFactor(), 1, 'cached PDF never inherits a previous HTML zoom');
  page.respond(raw, html, { fromCache: true });
  assert.equal(page.getZoomFactor(), 1.32, 'a full/revalidated cached HTML response remains eligible');
});

test('a BFCache restore keeps proof tied to the same frame after a top-level SPA changes path', t => {
  const f = fixture(t), ctl = f.newController(), session = f.session(), page = f.tab(ctl, session);
  const first = origin + '/base', route = origin + '/spa';
  f.level(8);
  const frame = page.respond(first, html);
  page.start(route, { isSameDocument: true });
  frame.url = route;
  page.emit('did-navigate-in-page', {}, route, true);
  page.respond(other + '/away', html);
  page.start(route);
  page.finish(route, -1, frame);
  assert.equal(page.getZoomFactor(), 1.16);
  // Reusing a frame for a real non-HTML commit revokes its old proof.
  page.respond(route, pdf, { frame });
  assert.equal(page.getZoomFactor(), 1);
  page.start(route);
  page.finish(route, -1, frame);
  assert.equal(page.getZoomFactor(), 1);
});

test('transient sizing previews leave fixed site zooms, document policy and profile writes alone', t => {
  const f=fixture(t), ctl=f.newController(), s=f.session();
  const normal=f.tab(ctl,s), pinned=f.tab(ctl,s), pdfDoc=f.tab(ctl,s), peer=f.tab(ctl,s);
  const privateDoc=f.tab(ctl,f.session(false));
  const legacy=f.tab(ctl,s);
  s.hosts.set('legacy.test',1.2);
  normal.respond(origin+'/html',html); peer.respond(origin+'/hidden',html);
  legacy.respond('https://legacy.test/page',html);
  pinned.respond(other+'/html',html);
  pdfDoc.respond(origin+'/hidden-pdf',pdf);
  privateDoc.respond(origin+'/html',html);
  assert.equal(ctl.manual(pinned,'zoom-in').ok,true);
  const writes=f.writes.length;
  ctl.preview(normal,0);
  assert.equal(normal.getZoomFactor(),.8);
  assert.equal(peer.getZoomFactor(),1,'no implicit update of a hidden peer');
  for (const doc of [pinned,legacy,pdfDoc,privateDoc]) ctl.preview(doc,10);
  assert.deepEqual([pinned,legacy,pdfDoc,privateDoc].map(w=>w.getZoomFactor()),[1.1,1.2,1,1]);
  ctl.preview(normal,'10'); assert.equal(normal.getZoomFactor(),.8);
  ctl.preview(normal,10); assert.equal(normal.getZoomFactor(),1.32);
  ctl.preview(normal,null); assert.equal(normal.getZoomMode(),'default','cancel restores the native mode, not just the factor');
  assert.equal(normal.getZoomFactor(),1);
  ctl.preview(normal,10); f.level(7); ctl.refresh(); ctl.preview(normal,null);
  assert.equal(normal.getZoomFactor(),1.1,'finishing at a new durable level does not apply the old native scale');
  assert.equal(f.writes.length,writes);
});
