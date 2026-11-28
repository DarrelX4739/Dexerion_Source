'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { installSitePermissions } = require('../../code/src/main/site-permissions');
const url = 'https://example.test:8450/test';
const from = new URL(url).origin;
const top = { isMainFrame: true, requestingUrl: url };
function harness(answers = [], isSnip = () => false) {
  const ses = { setPermissionRequestHandler(h) { this.request = h; }, setPermissionCheckHandler(h) { this.check = h; } };
  const wc = Object.assign(new EventEmitter(), { session: ses, getURL: () => url, isDestroyed: () => false, mainFrame: { origin: from } });
  const win = { isFocused: () => true };
  const log = [];
  const api = { currentWindow: () => win, isSnip,
    async ask(_, site, action) { log.push({ site, action }); return await answers.shift(); } };
  installSitePermissions(ses, api);
  return { ses, wc, win, log, req: (p, d = top, w = wc) => new Promise(r => ses.request(w, p, r, d)),
    check: (p, d = top, f = from, w = wc) => ses.check(w, p, f, d) };
}
test('explicit decision belongs only to the requesting account, live document and capability', async () => {
  const a = harness([true, false]), b = harness();
  assert.equal(a.check('geolocation'), false);
  assert.equal(await a.req('geolocation'), true);
  assert.equal(a.check('geolocation'), true);
  assert.equal(b.check('geolocation'), false);
  assert.equal(a.check('geolocation', top, from, b.wc), false);
  assert.equal(await a.req('clipboard-read'), false);
  assert.equal(await a.req('clipboard-read'), false);
  assert.equal(a.check('clipboard-read'), false);
  assert.deepEqual(a.log.map(i => i.site), [from, from]);
  a.wc.emit('did-start-navigation', {isMainFrame:false,isSameDocument:false});
  a.wc.emit('did-start-navigation', {isMainFrame:true,isSameDocument:true});
  assert.equal(a.check('geolocation'), true);
  a.wc.emit('did-navigate');
  assert.equal(a.check('geolocation'), false);
});
test('negative grants and null/third-party/opaque/unknown inputs fail closed without asking', async () => {
  const a = harness([true]);
  for (const d of [{}, {...top,isMainFrame:false}, {...top,requestingUrl:'https://example.test/test'},
    {...top,securityOrigin:'null'}, {...top,requestingUrl:'file:///tmp/x'}, {...top,embeddingOrigin:'https://other.test'}]) {
    assert.equal(await a.req('geolocation', d), false);
    assert.equal(a.check('geolocation', d), false);
  }
  for (const p of ['unknown','__proto__','automatic-fullscreen','display-capture','deprecated-sync-clipboard-read','usb','fileSystem']) {
    assert.equal(await a.req(p), false); assert.equal(a.check(p), false);
  }
  a.wc.mainFrame.origin = 'null';
  assert.equal(await a.req('geolocation'), false);
  assert.equal(a.check('geolocation', top, from, null), false);
  assert.equal(a.log.length, 0);
  assert.equal(await a.req('fullscreen'), true);
  assert.equal(await a.req('clipboard-sanitized-write'), true);
});
test('camera and microphone decisions are distinct; unknown device categories never auto-grant', async () => {
  const a = harness([true, false]);
  assert.equal(await a.req('media', {...top,mediaTypes:['video']}), true);
  assert.equal(a.check('media', {...top,mediaType:'video'}), true);
  assert.equal(a.check('media', {...top,mediaType:'audio'}), false);
  assert.equal(await a.req('media', {...top,mediaTypes:['audio']}), false);
  assert.equal(await a.req('media', {...top,mediaTypes:['video','audio']}), false);
  for (const types of [[], ['unknown'], undefined]) assert.equal(await a.req('media', {...top,mediaTypes:types}), false);
  assert.equal(a.log.length, 2);
});
test('late consent is ignored after navigation; concurrent/failing prompts fail closed', async () => {
  let resolve;
  const a = harness([new Promise(r => { resolve = r; }), false]);
  const p = a.req('geolocation');
  assert.equal(await a.req('notifications'), false);
  a.wc.emit('did-start-navigation', {isMainFrame:true,isSameDocument:false});
  resolve(true);
  assert.equal(await p, false);
  assert.equal(a.check('geolocation'), false);
  const b = harness([Promise.reject(Error('dialog unavailable'))]);
  assert.equal(await b.req('geolocation'), false);
});
test('notification origin-only checks require a surviving grant; revoke on navigation/crash/close', async () => {
  for (const event of ['did-navigate','render-process-gone','destroyed']) {
    const a = harness([true]), other = harness();
    assert.equal(a.check('notifications', {}, from, null), false);
    assert.equal(await a.req('notifications'), true);
    assert.equal(a.check('notifications', {}, from, null), true);
    assert.equal(a.check('notifications', {...top, embeddingOrigin:from + '/'}), true);
    assert.equal(a.check('notifications', {...top, isMainFrame:false, embeddingOrigin:from}), false);
    assert.equal(a.check('notifications', {embeddingOrigin:from + '/'}, from, null), true);
    assert.equal(a.check('notifications', {embeddingOrigin:'https://different.test/'}, from, null), false);
    assert.equal(a.check('notifications', {}, 'https://other.test', null), false);
    assert.equal(other.check('notifications', {}, from, null), false);
    assert.equal(a.check('geolocation', {}, from, null), false);
    a.wc.emit(event);
    assert.equal(a.check('notifications', {}, from, null), false);
  }
});
test('external-app consent is one-shot, and background windows cannot ask', async () => {
  const a = harness([true, false]);
  const d = {...top, externalURL:'mailto:fixture@example.test'};
  assert.equal(await a.req('openExternal',d), true);
  assert.equal(await a.req('openExternal',d), false);
  assert.equal(a.log.length, 2);
  a.win.isFocused = () => false;
  assert.equal(await a.req('notifications'), false);
  assert.equal(a.log.length, 2);
});
test('Snip capture exemption requires registered view AND exact packaged document, never the site or an iframe', async () => {
  const snip = 'file:///app/src/renderer/snip.html';
  const a = harness([], (wc, url) => wc === a.wc && url === snip && wc.getURL() === snip);
  const d = { isMainFrame:true, requestingUrl:snip, mediaTypes:['video'] };
  assert.equal(await a.req('media', d), false);
  a.wc.getURL = () => snip;
  assert.equal(await a.req('media', d), true);
  assert.equal(await a.req('media', {...d, mediaTypes:['audio']}), false);
  assert.equal(await a.req('media', {...d, isMainFrame:false}), false);
  assert.equal(await a.req('clipboard-read',d), false);
  assert.equal(a.check('media',{...d, mediaType:'video'},'file://'),true);
  assert.equal(a.log.length,0);
});
