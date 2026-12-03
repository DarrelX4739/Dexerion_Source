'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { START,MAX_OBSERVED,checkedView,parseCaptureStart,firstCaptureResult } =
  require('../e2e/first-live-paint.cjs');

test('first paint still requires the opaque green child-screenshot pixel', () => {
  const base={attached:true,visible:true};
  const pixel=[84,178,54,255]; // Electron NativeImage BGRA for the inert fixture
  assert.equal(firstCaptureResult({...base,pixel}),'green');
  for (const p of [[84,150,54,255],[130,178,54,255],[84,178,130,255],[255,255,255,255]])
    assert.equal(firstCaptureResult({...base,pixel:p}),'opaque-wrong-colour');
  assert.equal(firstCaptureResult({...base,pixel:[84,178,54,249]}),'not-opaque');
  assert.equal(firstCaptureResult({...base,pixel:[]}),'empty');
  assert.equal(firstCaptureResult({...base,captureError:'raw exception detail'}),'capture-rejected');
  assert.equal(firstCaptureResult({...base,visible:false}),'not-visible');
  assert.equal(firstCaptureResult({...base,attached:false}),'not-attached');
  // A post-capture visibility observation is not a new gate.
  assert.equal(firstCaptureResult({...base,visible:false,pixel}),'green');
});

test('pending capture receipt admits only bounded attempt and fixture/view facts', () => {
  const view={attempt:2,attached:true,visible:true,boundsValid:true,clipFits:true,fixtureTitle:true,loadingMainFrame:false};
  assert.deepEqual(parseCaptureStart(START+JSON.stringify({...view,url:'never reported',rawId:3})),view);
  assert.deepEqual(checkedView({...view,fixtureTitle:null}),{...view,fixtureTitle:null});
  assert.equal(parseCaptureStart(START+JSON.stringify({...view,attempt:MAX_OBSERVED+1})),null);
  assert.equal(parseCaptureStart(START+JSON.stringify({...view,fixtureTitle:'not just a boolean'})),null);
  assert.equal(parseCaptureStart(START+JSON.stringify({...view,extra:'a'.repeat(513)})),null);
  assert.equal(parseCaptureStart(START+'{unfinished'),null);
  assert.equal(parseCaptureStart(JSON.stringify(view)),null);
});
