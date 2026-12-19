'use strict';

// Pure shape check for one pre-registered resource bundle, not verification
// of the caller's labels or attestations. A is reference; B is candidate.
const METRICS = {
  cpu_time: {scope:'owned_process_tree', unit:'ms', zeroCandidate:true},
  private_ram: {scope:'owned_process_tree', unit:'bytes'},
  gpu_busy: {scope:'owned_gpu_engine', unit:'percent', zeroCandidate:true, max:100},
  device_power: {scope:'whole_device', unit:'W'},
};
const scopeFields = ['planId','scenarioId','workloadId','hostId','controlsId'];
const label = value => typeof value === 'string' && value.length <= 96 &&
  /^[A-Za-z0-9]/.test(value) && !/[^A-Za-z0-9._:-]/.test(value);
const tick = value => Number.isSafeInteger(value) && value >= 0;
const record = (value, keys) => value !== null && typeof value === 'object' && !Array.isArray(value) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value)) &&
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value,key));
const arrayOf = (value, count) => Array.isArray(value) && value.length === count;
const reject = reason => ({status:'reject',reason});

function validateMatchedResourceEvidence(plan, evidence) {
  if (!record(plan, [...scopeFields,'builds','metrics','pairs']) ||
      !scopeFields.every(key => label(plan[key])) ||
      !record(plan.builds, ['A','B']) || !label(plan.builds.A) || !label(plan.builds.B) ||
      plan.builds.A === plan.builds.B) return reject('manifest_scope');
  if (!Array.isArray(plan.metrics) || plan.metrics.length < 1 || plan.metrics.length > 4 ||
      new Set(plan.metrics).size !== plan.metrics.length ||
      ![...plan.metrics].every(id => typeof id === 'string' && Object.hasOwn(METRICS,id))) {
    return reject('manifest_metrics');
  }
  if (!arrayOf(plan.pairs,20)) return reject('manifest_pair_count');

  const pairIds = new Set(), runIds = new Set(), profiles = new Set();
  for (let index = 0; index < 20; index++) {
    const pair = plan.pairs[index];
    if (!record(pair,['pairId','order','runs']) || !label(pair.pairId) || pairIds.has(pair.pairId) ||
        !record(pair.runs,['A','B'])) return reject('manifest_pair');
    if (!['AB','BA'].includes(pair.order) || (index % 2 === 1 && pair.order === plan.pairs[index-1].order)) {
      return reject('manifest_order');
    }
    pairIds.add(pair.pairId);
    for (const side of ['A','B']) {
      const run = pair.runs[side];
      if (!record(run,['runId','profileId']) || !label(run.runId) || !label(run.profileId) ||
          runIds.has(run.runId) || profiles.has(run.profileId)) return reject('manifest_run');
      runIds.add(run.runId);
      profiles.add(run.profileId);
    }
  }

  if (!record(evidence,[...scopeFields,'pairs']) || !scopeFields.every(key => evidence[key] === plan[key])) {
    return reject('evidence_scope');
  }
  if (!arrayOf(evidence.pairs,20)) return reject('evidence_pair_count');
  let lastDrain = 0;
  for (let index = 0; index < 20; index++) {
    const pair = evidence.pairs[index];
    const expected = plan.pairs[index];
    if (!record(pair,['pairId','arms']) || pair.pairId !== expected.pairId || !arrayOf(pair.arms,2)) {
      return reject('evidence_pair');
    }
    for (let position = 0; position < 2; position++) {
      const arm = pair.arms[position];
      const side = expected.order[position];
      const run = expected.runs[side];
      if (!record(arm,['side','buildId','runId','profileId','startMs','endMs','drain','metrics']) ||
          arm.side !== side || arm.buildId !== plan.builds[side] ||
          arm.runId !== run.runId || arm.profileId !== run.profileId) return reject('evidence_arm');
      if (!tick(arm.startMs) || !tick(arm.endMs) || arm.startMs < lastDrain || arm.endMs <= arm.startMs) {
        return reject('chronology');
      }
      const drain = arm.drain;
      if (!record(drain,['owned','complete','atMs']) || drain.owned !== true || drain.complete !== true ||
          !tick(drain.atMs) || drain.atMs < arm.endMs) return reject('drain');
      lastDrain = drain.atMs;

      if (!record(arm.metrics,plan.metrics)) return reject('metric_bundle');
      for (const id of plan.metrics) {
        const metric = arm.metrics[id], spec = METRICS[id];
        if (!record(metric,['scope','unit','value','quality','noiseLimited']) ||
            metric.scope !== spec.scope || metric.unit !== spec.unit) return reject('metric_scope');
        if (metric.quality !== 'qualified' || metric.noiseLimited !== false) return reject('metric_quality');
        const value = metric.value;
        if (!Number.isFinite(value) || value < 0 || value > (spec.max ?? Infinity) ||
            (value === 0 && (side === 'A' || !spec.zeroCandidate))) return reject('metric_value');
      }
    }
  }
  return {status:'structural-pass'};
}

module.exports = { validateMatchedResourceEvidence };
