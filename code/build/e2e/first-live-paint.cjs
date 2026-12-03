'use strict';

// Only the disposable Test Electron main process sends these pre-await
// checkpoints. The receipt must never surface addresses, dimensions, pixels
// or exception text. The test prints one bounded summary, not a poll trace.
const START = '[live-tab-first-paint-start] ';
const MAX_OBSERVED = 32;
const booleans = ['attached','visible','boundsValid','clipFits','fixtureTitle','loadingMainFrame'];

function checkedView(row) {
  if (!row || !Number.isInteger(row.attempt) || row.attempt < 1 || row.attempt > MAX_OBSERVED) return null;
  if (!booleans.every(key => typeof row[key] === 'boolean' ||
      (row[key] === null && ['fixtureTitle','loadingMainFrame'].includes(key)))) return null;
  return Object.fromEntries(['attempt',...booleans].map(key => [key,row[key]]));
}

function parseCaptureStart(text) {
  if (typeof text !== 'string' || text.length > 512 || !text.startsWith(START)) return null;
  try { return checkedView(JSON.parse(text.slice(START.length))); }
  catch { return null; }
}

function firstCaptureResult({ attached, visible, pixel, captureError }) {
  if (captureError != null) return 'capture-rejected';
  if (!pixel || pixel.length !== 4) return !attached ? 'not-attached' : !visible ? 'not-visible' : 'empty';
  if (pixel[3] < 250) return 'not-opaque';
  return pixel[1] > 150 && Math.max(pixel[0],pixel[2]) < 130 ? 'green' : 'opaque-wrong-colour';
}

module.exports={START,MAX_OBSERVED,checkedView,parseCaptureStart,firstCaptureResult};
