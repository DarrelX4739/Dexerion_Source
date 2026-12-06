'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { initialBarrierEvidence } = require('./run-startup-repeat.cjs');
const { bufferInitialShellCommit, reconcileInitialShellFrame, instrument } = require('./playwright-electron-startup-probe.cjs');

test('a shell commit delivered before Playwright attaches its listener is retained on its own session', () => {
  const shell = { id: 'root', loaderId: 'committed', url: 'file:///synthetic/shell.html' };
  const client = new EventEmitter();
  let url = '';
  const session = {
    _client: client,
    _page: { mainFrame: () => ({ _id: 'root', url: () => url }) },
    _onFrameNavigated: (frame, initial) => {
      assert.equal(initial, false);
      url = frame.url;
    },
  };
  const replay = bufferInitialShellCommit(session);
  client.emit('Page.frameNavigated', { frame: shell });
  client.emit('Page.frameNavigated', { frame: { ...shell, id: 'child', parentId: 'root' } });
  assert.equal(replay(shell.url), true);
  assert.equal(client.listenerCount('Page.frameNavigated'), 0);
  assert.equal(replay(shell.url), false);
  const wrongRetry = bufferInitialShellCommit(session);
  url = '';
  client.emit('Page.frameNavigated', { frame: { ...shell, id: 'wrong-root' } });
  assert.equal(wrongRetry(shell.url), false);
});

test('the locked Playwright probe reconciles only the current committed Electron shell', async () => {
  const shell={id:'frame',url:'file:///synthetic/shell.html',loaderId:'loader'};
  let url='', snapshot=shell, queries=0, frameId='frame';
  const recovered=[];
  const shim={
    _targetId:'native-frame',
    _page:{mainFrame:()=>({_id:frameId,url:()=>url})},
    _client:{send:async method=>{
      assert.equal(method,'Page.getFrameTree');
      queries++;
      return {frameTree:{frame:snapshot}};
    }},
    _onFrameAttached:(frame,parent)=>{ assert.equal(parent,null); frameId=frame; },
    _onFrameNavigated:(frame,initial)=>{ recovered.push({frame,initial}); url=frame.url; },
  };
  assert.equal(await reconcileInitialShellFrame(shim,false),false);
  assert.equal(queries,0);
  snapshot={...shell,id:'other-frame'};
  assert.equal(await reconcileInitialShellFrame(shim,shell.url),false);
  snapshot={...shell,url:'about:blank'};
  assert.equal(await reconcileInitialShellFrame(shim,shell.url),false);
  snapshot={...shell,url:'file:///another/shell.html'};
  assert.equal(await reconcileInitialShellFrame(shim,shell.url),false);
  snapshot=shell;
  const inFlight=reconcileInitialShellFrame(shim,shell.url);
  url=shell.url;
  assert.equal(await inFlight,false);
  url='';
  assert.equal(await reconcileInitialShellFrame(shim,shell.url),true);
  assert.deepEqual(recovered,[{frame:shell,initial:false}]);
  url='';
  snapshot={...shell,id:'native-frame'};
  assert.equal(await reconcileInitialShellFrame(shim,shell.url),true);
  assert.equal(frameId,'native-frame');
  const fs=require('node:fs'),path=require('node:path');
  const fromPlaywright=require('node:module').createRequire(require.resolve('playwright/package.json'));
  const locked=path.join(path.dirname(fromPlaywright.resolve('playwright-core/package.json')),'lib','coreBundle.js');
  const source=instrument(fs.readFileSync(locked,'utf8'));
  assert.ok(source?.includes('reconcileInitialShellFrame(this,__dexStartupShellTargets.get(this._crPage))'));
  assert.ok(source?.includes('bufferInitialShellCommit(this)'));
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
