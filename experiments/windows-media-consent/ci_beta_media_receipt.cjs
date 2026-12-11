'use strict';

// Public projection for immutable Beta combined-media Deny/Allow controls.
// No site, pointer, process, profile, or raw-media fields may pass.
const fs=require('node:fs');
const devices=['combined_deny','combined_allow'];
const expected=['denied','allowed'];
const permissionValues=new Set(['denied','prompt','granted','unsupported','failed','not_checked']);
const verifiedNonGranted=['denied','prompt'];
const stages=new Set(['complete','unsupported_host','stock_launch_unverified','synthetic_trigger_unverified',
  'prompt_missing','prompt_ownership_unverified','consent_outcome_unverified','cleanup_unverified','permission_status_unverified']);
const outcome=new Set(['none','allowed','denied','failed']);
const bools=['firstInvoked','ownedPrompt','choiceSent','noExtra','cleanup'];
const has=(obj,keys)=>obj!==null && typeof obj==='object' && !Array.isArray(obj) &&
  Object.keys(obj).length===keys.length && keys.every(k=>Object.hasOwn(obj,k));
function need(value){if(!value)throw new Error('Beta media receipt refused');}
function project(d,native){
  need(has(d,['status','stage','cases']) && stages.has(d.stage) && Array.isArray(d.cases) && (d.cases.length===0 || d.cases.length===2));
  const cases=d.cases.map((r,i)=>{
    need(has(r,['case','stage','terminal','permissions',...bools]) && r.case===devices[i] &&
      (stages.has(r.stage) || r.stage==='not_attempted') && r.stage!=='unsupported_host' &&
      outcome.has(r.terminal) && bools.every(k=>typeof r[k]==='boolean'));
    need(has(r.permissions,['microphone','camera']) && permissionValues.has(r.permissions.microphone) &&
      permissionValues.has(r.permissions.camera));
    const items=[r.permissions.microphone,r.permissions.camera];
    if(i===1)need(items.every(x=>x==='not_checked') && r.stage!=='permission_status_unverified');
    if(r.stage==='not_attempted'){
      need(i===1 && d.cases[0].stage!=='complete' && r.terminal==='none' && bools.every(k=>!r[k]));
    }else{
      need((!r.ownedPrompt || r.firstInvoked) && (!r.choiceSent || r.ownedPrompt) &&
        (r.terminal==='none' || r.firstInvoked) &&
        (!r.noExtra || (r.choiceSent && r.terminal===expected[i])) &&
        ((r.stage==='cleanup_unverified') === !r.cleanup));
      // firstInvoked can also be a quarantined authenticated event observed
      // during cleanup; it does not itself prove the guard ever sent input.
      if(i===0 && (r.ownedPrompt || r.choiceSent || r.stage==='complete')){
        need(items.every(x=>verifiedNonGranted.includes(x)));
      }
      if(r.stage==='permission_status_unverified'){
        need(i===0 && !r.ownedPrompt && !r.choiceSent && !r.noExtra);
      }
      if(i>0)need(d.cases[i-1].stage==='complete' && d.cases[i-1].cleanup===true);
      if(r.stage==='complete')need(bools.every(k=>r[k]) && r.terminal===expected[i]);
    }
    return {case:r.case,stage:r.stage,firstInvoked:r.firstInvoked,ownedPrompt:r.ownedPrompt,choiceSent:r.choiceSent,
      terminal:r.terminal,noExtra:r.noExtra,cleanup:r.cleanup,
      permissions:{microphone:r.permissions.microphone,camera:r.permissions.camera}};
  });
  if(d.status==='PASS'){
    need(native===0 && d.stage==='complete' && cases.length===2 && cases.every(r=>r.stage==='complete'));
    return {status:'PASS',stage:'complete',cases};
  }
  need(native===2 && d.status==='HOLD' && d.stage!=='complete' &&
    ((d.stage==='unsupported_host') === (cases.length===0)));
  if(cases.length){
    const attempted=cases.filter(r=>r.stage!=='not_attempted');
    if(cases[0].stage!=='complete')need(cases[1]?.stage==='not_attempted');
    const failed=attempted.find(r=>r.stage!=='complete');
    const primary=attempted.some(r=>!r.cleanup) ? 'cleanup_unverified' : failed?.stage;
    need(d.stage===primary);
  }
  return {status:'HOLD',stage:d.stage,cases};
}

function readCompact(file){
  need(fs.lstatSync(file).isFile());
  const fd=fs.openSync(file,'r');
  try{
    const bytes=Buffer.alloc(2049), stat=fs.fstatSync(fd);
    need(stat.isFile() && stat.size>=1 && stat.size<=2048);
    const n=fs.readSync(fd,bytes,0,bytes.length,0);
    need(n===stat.size && bytes.subarray(0,n).every(c=>c<128));
    let raw=bytes.subarray(0,n).toString('ascii');
    if(raw.endsWith(String.fromCharCode(10))){
      raw=raw.slice(0,-1);
      if(raw.endsWith(String.fromCharCode(13)))raw=raw.slice(0,-1);
    }
    const data=JSON.parse(raw);
    need(JSON.stringify(data)===raw);
    return data;
  }finally{fs.closeSync(fd);}
}

function selfTest(){
  const a=require('node:assert/strict'), o=require('node:os'), path=require('node:path');
  const none={microphone:'not_checked',camera:'not_checked'};
  const rows=devices.map((id,i)=>({case:id,stage:'complete',firstInvoked:true,ownedPrompt:true,choiceSent:true,
    terminal:expected[i],noExtra:true,cleanup:true,permissions:i===0?{microphone:'denied',camera:'prompt'}:{...none}}));
  const clean={status:'PASS',stage:'complete',cases:rows};
  const fail={...rows[0],stage:'permission_status_unverified',firstInvoked:false,ownedPrompt:false,choiceSent:false,
    terminal:'none',noExtra:false,permissions:{microphone:'granted',camera:'unsupported'}};
  const skipped={case:'combined_allow',stage:'not_attempted',firstInvoked:false,ownedPrompt:false,choiceSent:false,
    terminal:'none',noExtra:false,cleanup:false,permissions:{...none}};
  const held={status:'HOLD',stage:'permission_status_unverified',cases:[fail,skipped]};
  const cleanup={status:'HOLD',stage:'cleanup_unverified',cases:[
    {...fail,stage:'cleanup_unverified',cleanup:false},skipped
  ]};
  a.deepEqual(project(clean,0),clean);
  a.deepEqual(project(held,2),held);
  const anomalous={...held,cases:[{...fail,firstInvoked:true,terminal:'denied'},skipped]};
  a.deepEqual(project(anomalous,2),anomalous);
  const anomalousEarly={...held,cases:[
    {...fail,firstInvoked:true,terminal:'none',permissions:{...none}},skipped
  ]};
  a.deepEqual(project(anomalousEarly,2),anomalousEarly);
  const cleanupAfterEvent={...cleanup,cases:[{...cleanup.cases[0],firstInvoked:true},skipped]};
  a.deepEqual(project(cleanupAfterEvent,2),cleanupAfterEvent);
  a.deepEqual(project(cleanup,2),cleanup);
  for(const [value,code] of [
    [clean,2],[held,0],[{...clean,cases:rows.slice().reverse()},0],[{...clean,cases:rows.slice(0,1)},0],
    [{...clean,cases:[{...rows[0],terminal:'allowed'},rows[1]]},0],
    [{...clean,cases:[rows[0],{...rows[1],terminal:'denied'}]},0],
    [{...clean,cases:[{...rows[0],permissions:{microphone:'granted',camera:'denied'}},rows[1]]},0],
    [{...clean,cases:[{...rows[0],permissions:{microphone:'failed',camera:'denied'}},rows[1]]},0],
    [{...clean,cases:[rows[0],{...rows[1],permissions:{microphone:'denied',camera:'not_checked'}}]},0],
    [{...clean,cases:[{...rows[0],permissions:{microphone:'private/path',camera:'denied'}},rows[1]]},0],
    [{...clean,cases:[{...rows[0],permissions:{...rows[0].permissions,url:'not a field'}},rows[1]]},0],
    [{...held,cases:[{...fail,firstInvoked:true,ownedPrompt:true},skipped]},2],
    [{...held,cases:[{...fail,terminal:'denied'},skipped]},2],
    [{...held,cases:[fail,rows[1]]},2],
    [{...held,cases:[rows[0],skipped]},2],
    [{...held,cases:[rows[0],{...fail,case:'combined_allow',permissions:{...none}}]},2],
    [{...held,stage:'prompt_missing'},2],[{...held,cases:[]},2],
    [{...cleanup,cases:[cleanup.cases[0],rows[1]]},2],
    [{...cleanup,cases:[cleanup.cases[0],{...cleanup.cases[1],permissions:{microphone:'denied',camera:'not_checked'}}]},2],
    [{...cleanup,cases:[cleanup.cases[0],{...cleanup.cases[1],ownedPrompt:true}]},2],
    [{...clean,preview:'unsafe field'},0]
  ])a.throws(()=>project(value,code));
  const dir=fs.mkdtempSync(path.join(o.tmpdir(),'beta-media-receipt-check-'));
  try{
    const f=path.join(dir,'receipt.json');
    fs.writeFileSync(f,JSON.stringify(clean)+String.fromCharCode(13,10));
    a.deepEqual(readCompact(f),clean);
    for(const raw of ['{"status":"HOLD","status":"PASS","stage":"complete","cases":[]}',
      '{"status": "HOLD"}','x'.repeat(2049),Buffer.from([0xff,0x00])]){
      fs.writeFileSync(f,raw);a.throws(()=>readCompact(f));
    }
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
  console.log('Beta combined-media receipt projection checks passed');
  return 0;
}

function main(args){
  if(args.length===1 && args[0]==='--self-test')return selfTest();
  let safe;
  try{
    need(args.length===2 && (args[1]==='0' || args[1]==='2'));
    safe=project(readCompact(args[0]),Number(args[1]));
  }catch{
    safe={status:'HOLD',stage:'receipt_missing_or_rejected',cases:[]};
  }
  console.log('DEX_BETA_MEDIA_COMBINED_RECEIPT '+JSON.stringify(safe));
  return safe.status==='PASS'?0:1;
}
if(require.main===module)process.exitCode=main(process.argv.slice(2));
module.exports={project,readCompact};
