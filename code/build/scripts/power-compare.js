'use strict';
// Compare two power-benchmark JSONs (baseline vs optimised) and print a table.
// Handles both harness schemas:
//  - paired-floor (current): each measurement carries its own floorMedianMW
//    and attributableMW; noiseLimited flags rows where within-sample spread
//    exceeds the attributable value.
//  - global-idle (legacy): one idleBaseline for the whole run; attributable
//    is recomputed median-vs-median.
const fs = require('node:fs');
const a = JSON.parse(fs.readFileSync(process.argv[2], 'utf8')); // baseline tree
const b = JSON.parse(fs.readFileSync(process.argv[3], 'utf8')); // optimised tree
const producerFailed = (doc) => (Array.isArray(doc.errors) && doc.errors.length > 0)
  || doc.meanReductionVsEdgePct === null;
const baselineFailed = producerFailed(a), candidateFailed = producerFailed(b);
const scenarios = ['idle', 'browsing', 'video', 'background', 'multitasking'];
const positive = (value) => Number.isFinite(value) && value > 0;
const r1 = (v) => Number(Number(v).toFixed(1));
const pct = (before, after) => {
  if (!positive(before) || !positive(after)) return null;
  const value = ((before - after) / before) * 100;
  return Number.isFinite(value) ? r1(value) : null;
};
const att = (doc, scenario, browser) => {
  const p = doc.scenarios[scenario] && doc.scenarios[scenario][browser];
  if (!p) return null;
  if (doc.idleBaseline) {
    const floor = doc.idleBaseline.medianMW;
    // Subtraction would silently turn a missing JSON reading (null) into zero.
    const valid = Number.isFinite(floor) && floor >= 0 && Number.isFinite(p.medianMW) && p.medianMW >= 0;
    return { value: valid ? Math.max(0, r1(p.medianMW - floor)) : null, noise: false };
  }
  return { value: p.attributableMW, noise: Boolean(p.noiseLimited) };
};
const rows = scenarios.map((s) => {
  const eA = att(a, s, 'edge'), dA = att(a, s, 'dexerion');
  const eB = att(b, s, 'edge'), dB = att(b, s, 'dexerion');
  const optimisedVsEdgePct = (eB && dB) ? pct(eB.value, dB.value) : null;
  return {
    scenario: s,
    baselineEdge: eA && eA.value, baselineDex: dA && dA.value,
    optimisedEdge: eB && eB.value, optimisedDex: dB && dB.value,
    noise: (eB && eB.noise) || (dB && dB.noise) || false,
    floorLimited: Boolean(eB && dB && optimisedVsEdgePct === null),
    dexChangeVsOwnBaselinePct: (dA && dB && !baselineFailed && !candidateFailed && !dA.noise && !dB.noise)
      ? pct(dA.value, dB.value) : null,
    optimisedVsEdgePct,
  };
});
for (const row of rows) {
  console.log(
    row.scenario.padEnd(13)
    + ' baseline Edge=' + String(row.baselineEdge).padStart(7) + ' Dex=' + String(row.baselineDex).padStart(7)
    + ' | optimised Edge=' + String(row.optimisedEdge).padStart(7) + ' Dex=' + String(row.optimisedDex).padStart(7)
    + ' | Dex vs own baseline: ' + (row.dexChangeVsOwnBaselinePct == null ? 'n/a' : row.dexChangeVsOwnBaselinePct + '%')
    + ' | Dex vs Edge: ' + (row.optimisedVsEdgePct == null ? 'n/a' : row.optimisedVsEdgePct + '%')
    + (row.noise ? '  [noise-limited]' : '')
  );
}
const meanVsEdge = rows.filter((r) => r.optimisedVsEdgePct != null);
const mean = meanVsEdge.length
  ? meanVsEdge.reduce((sum, row) => sum + row.optimisedVsEdgePct, 0) / meanVsEdge.length : null;
// Baseline input is not part of the optimised-vs-Edge aggregate.
if (candidateFailed) {
  console.log('diagnostic only: optimised-vs-Edge mean withheld (candidate run incomplete)');
} else if (rows.some((r) => r.floorLimited) || (mean !== null && !Number.isFinite(mean))) {
  console.log('diagnostic only: optimised-vs-Edge mean withheld (floor-limited candidate pair)');
} else if (meanVsEdge.some((r) => r.noise)) {
  console.log('diagnostic only: optimised-vs-Edge mean withheld (noise-limited candidate pair)');
} else if (meanVsEdge.length) {
  console.log('diagnostic only: mean optimised-vs-Edge reduction ('
    + meanVsEdge.length + (meanVsEdge.length === 1 ? ' scene' : ' scenes') + '): '
    + r1(mean) + '%');
}
