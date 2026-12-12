'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { classifyProbe, sanitizeWindowSample, calibrationPassed, controlDir, controlFile } =
  require('../e2e/windows-launch-witness.cjs');

const sampled={ outcome:'sampled', sampledMs:250, roots:2, visible:2, minimized:0, nonempty:2, displayCandidates:2 };
for(const [outcome,input] of [
  ['deadline',{expired:true,error:{code:8}}],
  ['spawn-unavailable',{error:{code:'ENOENT'}}],
  ['spawn-error',{error:{code:'EACCES'}}],
  ['output-limit',{error:{code:'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'}}],
  ['exit-nonzero',{error:{code:5}}],
  ['exit-unknown',{error:{signal:'SIGTERM'}}],
  ['json-invalid',{stdout:'not json'}],
  ['json-unexpected',{stdout:'null'}],
  ['json-unexpected',{stdout:'{"outcome":"unsupported-stage"}'}],
  ['json-unexpected',{stdout:JSON.stringify({...sampled,roots:1})}],
  ['json-unexpected',{stdout:'{"outcome":"script-failure","stage":"never-emit-this"}'}],
]) {
  test('classifies '+JSON.stringify(input)+' without retaining raw fields',()=>{
    assert.deepEqual(classifyProbe({...input,error:input.error?{...input.error,message:'private'}:undefined}),{outcome});
  });
}

test('script output retains only known stage and numeric evidence',()=>{
  for(const stage of ['lookup','ownership','interop','enumeration']) {
    const stdout=JSON.stringify({ outcome:'script-failure',stage,detail:'not evidence' });
    assert.deepEqual(classifyProbe({stdout}),{outcome:'script-failure',stage});
  }
  assert.deepEqual(classifyProbe({stdout:JSON.stringify({...sampled,durationMs:1,profile:'not retained'})}),sampled);
  assert.deepEqual(sanitizeWindowSample({...sampled,durationMs:1020,raw:'not retained'}),{...sampled,durationMs:1020});
  assert.equal(sanitizeWindowSample({...sampled,durationMs:-1}),null);
  assert.equal(sanitizeWindowSample({...sampled,durationMs:55001}),null);
});

test('failed, stale, malformed and unmatched calibration never enable pending observer',()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'dex-witness-unit-'));
  try {
    const dir=path.join(root,controlDir), file=path.join(dir,controlFile);
    fs.mkdirSync(dir);
    assert.equal(calibrationPassed(root),false);
    const own={...sampled,durationMs:3200};
    const excluded={outcome:'child-not-observed',durationMs:1700};
    const valid={validated:true,own,excluded};
    for(const bad of [
      '{ broken',
      {...valid,validated:false},
      {...valid,own:sampled},
      {...valid,own:{...own,roots:1}},
      {...valid,excluded:{outcome:'child-not-observed'}},
      {...valid,excluded:{outcome:'deadline',durationMs:6500}},
    ]) {
      fs.writeFileSync(file,typeof bad==='string'?bad:JSON.stringify(bad));
      assert.equal(calibrationPassed(root),false);
    }
    fs.writeFileSync(file,JSON.stringify(valid));
    assert.equal(calibrationPassed(root),true);
  } finally { fs.rmSync(root,{recursive:true,force:true}); }
});

test('explicit observer deadline kills only its synthetic child and discards a late callback',()=>{
  const vm=require('node:vm');
  const p=path.resolve(__dirname,'../e2e/windows-launch-witness.cjs');
  const source=fs.readFileSync(p,'utf8');
  const entry={exports:{}};
  let settle, handle, waitMs, killed=0, time=10;
  const child={kill(){ killed++; }};
  vm.runInNewContext(source,{
    module:entry,__dirname:path.dirname(p),process,
    require(name){
      if (name==='node:perf_hooks') return {performance:{now:()=>time}};
      if (name==='node:child_process') return {execFile(_exe,_args,_opts,cb){settle=cb; return child;}};
      return require(name);
    },
    setTimeout(cb,ms){handle=cb;waitMs=ms;return {unref(){}};},
    clearTimeout(){},
  });
  const result=[];
  entry.exports.sampleWindowsLaunch({executable:'test-exe',profile:'test-profile',started:0,write:x=>result.push({...x})});
  assert.equal(waitMs,6500);
  time+=6500;
  handle();
  settle(null,JSON.stringify(sampled));
  assert.equal(killed,1);
  assert.deepEqual(result,[{outcome:'deadline',durationMs:6500}]);
});

test('calibration timings accept only ordered known phase markers across pipe chunks',()=>{
  const {phaseRecorder}=require('../e2e/windows-launch-witness.cjs');
  let ms=21;
  const rows=phaseRecorder(()=>ms);
  rows.consume('private message\r\ndex-witness-phase:lookup-end\r\ndex-witness-');
  rows.consume('phase:script-begin\r\n');
  ms=45;
  rows.consume('dex-witness-phase:lookup-begin\ndex-witness-phase:lookup-begin\n');
  ms=3100;
  rows.consume('dex-witness-phase:lookup-end\r\nunapproved line\n');
  assert.deepEqual(rows.receipt(),[
    {phase:'script-begin',elapsedMs:21},
    {phase:'lookup-begin',elapsedMs:45},
    {phase:'lookup-end',elapsedMs:3100},
  ]);
});
