'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');
const { initialBarrierEvidence } = require('./run-startup-repeat.cjs');

test('Windows source Electron holds both ready signals until Playwright connects', async () => {
  const app = new EventEmitter();
  let finishNativeStartup;
  const nativeReady = new Promise(resolve => { finishNativeStartup = resolve; });
  let nativeIsReady = false;
  app.whenReady = () => nativeReady;
  app.isReady = () => nativeIsReady;
  const handshake = { require: name => {
    assert.equal(name, 'electron');
    return { app };
  } };
  runInNewContext(readFileSync(require.resolve('../e2e/windows-electron-ready.cjs'), 'utf8'), handshake);
  const observed = [];
  app.on('ready', (...args) => observed.push(args));
  const startup = app.whenReady().then(event => observed.push(event));
  nativeIsReady = true;
  app.emit('ready', { source: 'native' }, { flag: true });
  finishNativeStartup('native-ready');
  await nativeReady;
  assert.equal(app.isReady(), false);
  assert.deepEqual(observed, []);
  await handshake.__playwright_run();
  await startup;
  assert.equal(app.isReady(), true);
  assert.equal(app.whenReady(), nativeReady);
  assert.deepEqual(observed, [[{ source: 'native' }, { flag: true }], 'native-ready']);
});

const attempt = () => ({
  boundaries:[{ name:'chromium:initial-pages:begin', atMs:10 }], phases:[{ phase:'attach:failed' }],
  initialPages:[{ id:1, createdKind:'shell', initialFrameKind:'shell', committedFrameKind:null, commandsReady:true,
    navGate:'initial-committed', navOutcome:'settled', outcome:'ready' },
  { id:2, createdKind:'shell', initialFrameKind:'initial-empty', committedFrameKind:null, commandsReady:true,
    navGate:'initial-empty', navOutcome:'not-observed', outcome:'not-observed' }],
  pages:[{ id:3, phase:'committed-frame', kind:'bookmarks', atMs:14 },
    { id:4, phase:'committed-frame', kind:'bookmarks', atMs:16 }],
});
test('an advertised shell with an empty initial frame is distinct from a ready shell and later Bookmarks', () => {
  const e = initialBarrierEvidence(attempt());
  assert.equal(e.observedWaits,2);
  assert.deepEqual(e.pages[0], { ordinal:2, roleHint:'shell-url', roleSource:'target', initialFrame:'initial-empty',
    lastCommit:null, commandsReady:true, navGate:'initial-empty', navigation:'not-observed', settlement:'no-terminal-observed' });
  assert.equal(e.pages[1].settlement,'ready');
  assert.equal(e.pages[1].roleSource,'initial-frame');
  assert.deepEqual(e.otherObservedCommits,[{ ordinal:3, kind:'bookmarks' },{ ordinal:4, kind:'bookmarks' }]);
});
test('do not diagnose a completed barrier, a different failure, or a recovered attachment', () => {
  const a = attempt(); a.boundaries.push({ name:'chromium:initial-pages:ok' });
  assert.equal(initialBarrierEvidence(a),null);
  assert.equal(initialBarrierEvidence({...attempt(), boundaries:[]}),null);
  assert.equal(initialBarrierEvidence({...attempt(), phases:[{ phase:'attach:ok' }]}),null);
});
test('bound output, prioritise incomplete observations, retain terminal errors and never serialize URLs', () => {
  const a=attempt(), [done,waiting]=a.initialPages;
  const secret='https://private.example/example?token=test';
  for(let id=5;id<20;id++) a.pages.push({ id, phase:'committed-frame', kind:'settings', atMs:11 });
  a.pages.push({ id:20, phase:'committed-frame', kind:secret, atMs:11 });
  a.initialPages = Array.from({ length:12 }, (_,i) => ({ ...done, id:40+i, outcome:'resolved-error' }));
  a.initialPages.push({ ...waiting, id:21, createdKind:secret, initialFrameKind:secret });
  a.pagesDroppedObserved=1;
  const e=initialBarrierEvidence(a);
  assert.equal(e.pages[0].ordinal,21);
  assert.equal(e.pages[0].roleHint,'unknown');
  assert.equal(e.pages[0].settlement,'unknown');
  assert.equal(e.pages[1].settlement,'resolved-error');
  assert.equal(e.omittedWaits,5); assert.equal(e.otherObservedCommits.length,4); assert.equal(e.omittedOtherCommits,13);
  assert.ok(!JSON.stringify(e).includes(secret));
});

test('lifecycle receipts retain only the first two ordinals and named milestones', () => {
  const { restoreMilestone } = require('./run-startup-repeat.cjs');
  assert.deepEqual(restoreMilestone('pw:browser [out] [dex-restore-lifecycle] 2 library-loaded'),
    { ordinal:2, milestone:'library-loaded' });
  for (const invalid of [
    '[dex-restore-lifecycle] 3 allocated',
    '[dex-restore-lifecycle] 1 account-identifier',
    '[dex-restore-lifecycle] 1 session-applied trailing-text',
    '[dex-restore-lifecycle] 1 file:path',
  ]) assert.equal(restoreMilestone(invalid),null);
});

test('lifecycle stdout must match the Electron child for the current attempt', () => {
  const { relayedRestoreMilestone } = require('./run-startup-repeat.cjs');
  const line = '2026-12-05T09:46:00Z pw:browser [pid=19][out] [dex-restore-lifecycle] 1 session-applied';
  assert.deepEqual(relayedRestoreMilestone(line, '19'), { ordinal:1, milestone:'session-applied' });
  assert.equal(relayedRestoreMilestone(line, '20'), null);
  assert.equal(relayedRestoreMilestone(line, null), null);
  assert.equal(relayedRestoreMilestone(line.replace('[out]', '[err]'), '19'), null);
  assert.equal(relayedRestoreMilestone(line.replace('pw:browser ', ''), '19'), null);
});
