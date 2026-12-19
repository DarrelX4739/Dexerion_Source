'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { validateMatchedResourceEvidence: validate } = require('./matched-resource-evidence.cjs');

const shape = {
  cpu_time: ['owned_process_tree','ms',125],
  private_ram: ['owned_process_tree','bytes',2428298],
  gpu_busy: ['owned_gpu_engine','percent',24],
  device_power: ['whole_device','W',15.4],
};
function fixture(metricIds = Object.keys(shape)) {
  const scope = {planId:'plan-01',scenarioId:'navigation',workloadId:'workload-03',
    hostId:'host-01',controlsId:'controls-01'};
  const builds = {A:'reference-01',B:'candidate-01'};
  const plan = {...scope,builds,metrics:metricIds,pairs:[]};
  const evidence = {...scope,pairs:[]};
  let clock = 0;
  for (let i = 0; i < 20; i++) {
    const order = i % 4 === 0 || i % 4 === 3 ? 'AB' : 'BA';
    const pairId = 'pair-' + i;
    const runs = Object.fromEntries(['A','B'].map(side => [side,
      {runId:'run-'+i+side,profileId:'temp-profile-'+i+side}]));
    plan.pairs.push({pairId,order,runs});
    evidence.pairs.push({pairId,arms:[...order].map(side=>{
      const startMs = clock, endMs = startMs+4;
      const drain = {owned:true,complete:true,atMs:endMs+1};
      clock = drain.atMs;
      const metrics = Object.fromEntries(metricIds.map(id=>{
        const [scope,unit,value] = shape[id];
        return [id,{scope,unit,value,quality:'qualified',noiseLimited:false}];
      }));
      return {side,...runs[side],buildId:builds[side],startMs,endMs,drain,metrics};
    })});
  }
  return {plan,evidence,ref:evidence.pairs[0].arms[0],candidate:evidence.pairs[0].arms[1]};
}
const accepted = {status:'structural-pass'};
function discards(reason, mutations) {
  for (const [label, change] of Object.entries(mutations)) {
    const draft = fixture();
    change(draft);
    assert.deepEqual(validate(draft.plan,draft.evidence),{status:'reject',reason},label);
  }
}

test('20 densely ordered matched pairs return shape acceptance only, for an explicit full or single metric bundle',()=>{
  for (const metrics of [Object.keys(shape),['cpu_time']]) {
    const f=fixture(metrics), before=structuredClone({plan:f.plan,evidence:f.evidence});
    assert.deepEqual(validate(f.plan,f.evidence),accepted);
    assert.deepEqual({plan:f.plan,evidence:f.evidence},before);
  }
});

test('the manifest must name a bounded workload, host, controls and distinct exact build labels',()=>{
  discards('manifest_scope',{
    'missing host':f=>delete f.plan.hostId,
    'wrong build type':f=>{f.plan.builds.B=91;},
    'same builds':f=>{f.plan.builds.B=f.plan.builds.A;},
    'empty workload':f=>{f.plan.workloadId='';},
    'unbounded label':f=>{f.plan.planId='x'.repeat(97);},
    'newline label':f=>{f.plan.controlsId='controls\n';},
    'extra claim':f=>{f.plan.releaseEligible=true;},
  });
  discards('evidence_scope',{
    'different workload':f=>{f.evidence.workloadId='some-other-fixture';},
    'different scenario':f=>{f.evidence.scenarioId='idle';},
    'different registered plan':f=>{f.evidence.planId='plan-02';},
    'different controls':f=>{f.evidence.controlsId='other-controls';},
    'different host':f=>{f.evidence.hostId='other-host';},
  });
});

test('the manifest admits unique pairs, unique arm/run profiles, and one opposite order per adjacent block',()=>{
  discards('manifest_pair_count',{short:f=>f.plan.pairs.pop(),long:f=>f.plan.pairs.push(f.plan.pairs[0])});
  discards('manifest_pair',{
    'duplicate pair ID':f=>{f.plan.pairs[5].pairId=f.plan.pairs[0].pairId;},
    'missing pair record':f=>delete f.plan.pairs[7],
  });
  discards('manifest_order',{
    'same order in one block':f=>{f.plan.pairs[1].order='AB';},
    'globally balanced but not blocked':f=>f.plan.pairs.forEach((p,i)=>{p.order=i<10?'AB':'BA';}),
    'unrecognized order':f=>{f.plan.pairs[0].order='AA';},
  });
  discards('manifest_run',{
    'reused cross-pair run':f=>{f.plan.pairs[3].runs.B.runId=f.plan.pairs[1].runs.A.runId;},
    'reused cross-pair disposable profile':f=>{f.plan.pairs[3].runs.A.profileId=f.plan.pairs[1].runs.B.profileId;},
    'not a label':f=>{f.plan.pairs[3].runs.A.profileId=1;},
  });
});

test('no incomplete, repeated, reordered or relabelled evidence arm can stand in for the preregistration',()=>{
  discards('evidence_pair_count',{short:f=>f.evidence.pairs.pop(),notArray:f=>{f.evidence.pairs={};}});
  discards('evidence_pair',{
    'removed arm':f=>f.evidence.pairs[0].arms.pop(),
    'reordered pair':f=>f.evidence.pairs.reverse(),
    'repeated pair':f=>{f.evidence.pairs[1]=f.evidence.pairs[0];},
  });
  discards('evidence_arm',{
    'reordered arms':f=>f.evidence.pairs[0].arms.reverse(),
    'wrong build':f=>{f.ref.buildId=f.plan.builds.B;},
    'wrong expected profile':f=>{f.ref.profileId=f.candidate.profileId;},
    'wrong expected run':f=>{f.ref.runId=f.candidate.runId;},
    'nonobject':f=>{f.evidence.pairs[2].arms[0]=null;},
  });
});

test('each arm and pair chronologically follow a witnessed owned drain',()=>{
  discards('chronology',{
    'partial overlap after earlier drain':f=>{f.candidate.startMs=f.ref.endMs;},
    'pair overlaps an earlier pair':f=>{f.evidence.pairs[1].arms[0].startMs=0;},
    'zero duration':f=>{f.ref.endMs=f.ref.startMs;},
    'string timestamp':f=>{f.ref.startMs='0';},
    'negative ms':f=>{f.ref.startMs=-1;},
    'undefined timestamp':f=>{f.ref.startMs=undefined;},
  });
  discards('drain',{
    'no response':f=>{f.ref.drain.complete=false;},
    'not an owned drain':f=>{f.ref.drain.owned=false;},
    'untyped ownership':f=>{f.ref.drain.owned='true';},
    'earlier than measurement':f=>{f.ref.drain.atMs=f.ref.endMs-1;},
    'missing attestation':f=>{f.ref.drain=null;},
  });
});

test('the registered bundle, canonical scope and units are mandatory on every arm',()=>{
  discards('manifest_metrics',{
    'unknown metric':f=>{f.plan.metrics=['desktop_score'];},
    'duplicate metric':f=>{f.plan.metrics=['cpu_time','cpu_time'];},
    'sparse metric':f=>{f.plan.metrics=Array(1);},
  });
  discards('metric_bundle',{
    'missing physical device power':f=>delete f.ref.metrics.device_power,
    'unregistered substitute':f=>{f.candidate.metrics.other=f.candidate.metrics.device_power;},
  });
  discards('metric_scope',{
    'wrong CPU measure':f=>{f.ref.metrics.cpu_time.unit='%';},
    'wrong power domain':f=>{f.ref.metrics.device_power.scope='cpu_package';},
    'incompatible private RAM unit':f=>{f.candidate.metrics.private_ram.unit='MiB';},
    'not structured':f=>{f.ref.metrics.gpu_busy=22;},
  });
});

test('nonfinite, coerced, negative, out-of-range, or zero-reference numerical inputs are rejected',()=>{
  for (const bad of [NaN,Infinity,-Infinity,-1,'11',null,true]) {
    discards('metric_value',{input:f=>{f.ref.metrics.cpu_time.value=bad;}});
  }
  for (const key of Object.keys(shape))discards('metric_value',{[key]:f=>{f.ref.metrics[key].value=0;}});
  discards('metric_value',{
    'GPU percent greater than 100':f=>{f.ref.metrics.gpu_busy.value=100.1;},
    'no candidate device power':f=>{f.candidate.metrics.device_power.value=0;},
    'no candidate private RAM':f=>{f.candidate.metrics.private_ram.value=0;},
  });
  const f=fixture();
  f.candidate.metrics.cpu_time.value=0;f.candidate.metrics.gpu_busy.value=0;
  assert.deepEqual(validate(f.plan,f.evidence),accepted);
});

test('unknown or noise-limited data never receives structural acceptance',()=>{
  discards('metric_quality',{
    'noisy reference':f=>{f.ref.metrics.cpu_time.noiseLimited=true;},
    'noisy final candidate':f=>{f.evidence.pairs[19].arms[1].metrics.device_power.noiseLimited=true;},
    'ambiguous quality':f=>{f.ref.metrics.cpu_time.quality='unknown';},
    'boolean quality tag':f=>{f.ref.metrics.cpu_time.quality=true;},
    'ambiguous noise':f=>{f.ref.metrics.cpu_time.noiseLimited=null;},
  });
});
