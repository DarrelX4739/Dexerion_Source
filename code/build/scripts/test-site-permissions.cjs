'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { installSitePermissions } = require('../../code/src/main/site-permissions');
const { createMediaSitePermissions, mediaSiteOrigin } = require('../../code/src/main/media-site-permissions');
const url = 'https://example.test:8450/test';
const from = new URL(url).origin;
const top = { isMainFrame: true, requestingUrl: url };
function harness(answers = [], isSnip = () => false, mediaSitePermissions) {
  const ses = { setPermissionRequestHandler(h) { this.request = h; }, setPermissionCheckHandler(h) { this.check = h; } };
  const content = (href = url) => Object.assign(new EventEmitter(), {
    session: ses, getURL: () => href, isDestroyed: () => false, mainFrame: { origin: new URL(href).origin },
  });
  const wc = content();
  const win = { isFocused: () => true };
  const log = [];
  const api = { currentWindow: () => win, isSnip, mediaSitePermissions,
    async ask(_, site, action, options) { log.push({ site, action, options }); return await answers.shift(); } };
  installSitePermissions(ses, api);
  return { ses, wc, win, log, content, req: (p, d = top, w = wc) => new Promise(r => ses.request(w, p, r, d)),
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

const askDevice = (kind, href = url) => ({ isMainFrame:true, requestingUrl:href, mediaTypes:[kind] });
const checkDevice = (kind, href = url) => ({ isMainFrame:true, requestingUrl:href, mediaType:kind });
function fixtureDisk(initial = []) {
  return {
    data: structuredClone(initial), writes: 0, failing: false,
    open() {
      return createMediaSitePermissions({
        read: () => structuredClone(this.data),
        write: rows => {
          if (this.failing) return false;
          this.writes++;
          this.data = structuredClone(rows);
          return true;
        },
      });
    },
  };
}
test('HTTPS begins blocked, explicit media Allow survives reload and reopening only for exact site/device', async () => {
  const disk = fixtureDisk();
  const store = disk.open();
  const a = harness([true, false, false], undefined, store);
  assert.equal(a.check('media', checkDevice('video')), false);
  assert.equal(a.log.length, 0, 'a passive query must not open a prompt');
  assert.equal(await a.req('media', askDevice('video')), true);
  assert.deepEqual(a.log[0], {site:from,action:'use your camera',options:{rememberMedia:true}});
  assert.deepEqual(disk.data, [{origin:from,camera:true,microphone:false}]);
  a.wc.emit('did-start-navigation', {isMainFrame:true,isSameDocument:false});
  assert.equal(a.check('media', checkDevice('video')), true);
  assert.equal(await a.req('media', askDevice('video')), true);
  assert.equal(a.log.length, 1);
  assert.equal(a.check('media', checkDevice('audio')), false);
  assert.equal(await a.req('media', askDevice('audio')), false);
  assert.equal(disk.writes, 1);
  const another = 'https://example.test:8451/new';
  const other = a.content(another), to = new URL(another).origin;
  assert.equal(a.check('media', checkDevice('video',another), to, other), false);
  assert.equal(await a.req('media', askDevice('video',another), other), false);
  assert.equal(a.log[2].site, to);
  const next = harness([], undefined, disk.open()), separate = harness([], undefined, fixtureDisk().open());
  assert.equal(next.check('media', checkDevice('video')), true);
  assert.equal(next.check('media', checkDevice('audio')), false);
  assert.equal(separate.check('media', checkDevice('video')), false);
  assert.equal(a.check('media', checkDevice('video'), from, separate.wc), false);
});
test('Deny and explicit Allow use the same prompt; denial never saves and reset blocks only the exact origin', async () => {
  const disk = fixtureDisk([{origin:from,camera:true,microphone:false}]);
  const store = disk.open();
  const a = harness([false, true], undefined, store);
  assert.equal(await a.req('media', askDevice('audio')), false);
  assert.equal(await a.req('media', askDevice('audio')), false);
  assert.equal(a.log.length, 1);
  assert.equal(disk.writes, 0);
  assert.equal(a.check('media', checkDevice('video')), true);
  assert.deepEqual(store.reset('https://example.test'), store.list(), 'other origin reset does not change the grant');
  assert.deepEqual(store.reset(from), []);
  assert.equal(a.check('media', checkDevice('video')), false);
  a.wc.emit('did-navigate');
  assert.equal(await a.req('media', {...askDevice('audio'),mediaTypes:['video','audio']}), true);
  assert.deepEqual(store.list(), [{origin:from,camera:true,microphone:true}]);
  assert.equal(a.log[1].action, 'use your camera and microphone');
  assert.equal(disk.writes, 2);
  store.disable();
  assert.equal(a.check('media', checkDevice('video')), false);
});
test('a media Allow is never saved after navigation, a refused write or in a non-web partition', async () => {
  let finish;
  const disk = fixtureDisk();
  const a = harness([new Promise(r => {finish = r;}), true], undefined, disk.open());
  const first = a.req('media', askDevice('video'));
  const secondTab = a.content();
  assert.equal(await a.req('media', askDevice('video'), secondTab), false);
  a.wc.emit('did-start-navigation', {isMainFrame:true,isSameDocument:false});
  finish(true);
  assert.equal(await first, false);
  assert.equal(disk.writes, 0);
  disk.failing = true;
  assert.equal(await a.req('media', askDevice('video')), false);
  assert.equal(a.check('media', checkDevice('video')), false);
  assert.equal(disk.writes, 0);
  const local = 'http://127.0.0.1:4560/test';
  const b = harness([true], undefined, disk.open()), localTab = b.content(local);
  assert.equal(await b.req('media', askDevice('video',local), localTab), true);
  localTab.emit('did-navigate');
  assert.equal(b.check('media',checkDevice('video',local),new URL(local).origin,localTab),false);
  assert.equal(b.log[0].options.rememberMedia, false);
});
test('saved rules require canonical HTTPS origin, readable shape and explicit supported devices', () => {
  for (const value of ['https://example.test/', 'http://example.test', 'https://not.test/path',
    'https://admin@not.test', 'https://example.test:443', 'file:///local']) assert.equal(mediaSiteOrigin(value), '');
  const good = {origin:from,camera:true,microphone:false};
  for (const raw of [null, {origin:from}, [good,good], [{...good,camera:'true'}], [{...good,camera:false}]]) {
    const disk = fixtureDisk(raw), state = disk.open();
    assert.equal(state.allows(from,'media:video'),false);
    assert.equal(state.remember(from,['media:video']),false);
    assert.throws(() => state.list(), /Could not read/);
    assert.equal(disk.writes,0);
  }
  const disk = fixtureDisk(), state = disk.open();
  assert.equal(state.remember(from,['display-capture']),false);
  assert.equal(disk.writes,0);
  assert.throws(() => state.reset('http://example.test'), /Invalid site origin/);
});
