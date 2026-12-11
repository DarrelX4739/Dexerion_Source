'use strict';

// Fixed projection for the same inert page's initial read-only Permissions API
// queries. OBSERVED proves the scope and receipt, not a permission decision.
const fs=require('node:fs');
const roles=['beta','edge','chrome'];
const observation=new Set(['denied','prompt','granted','unsupported','failed']);
const before=new Set(['unsupported_host','runtime_identity_unverified','desktop_unverified','fixture_unverified']);
const admission=new Set(['fixture_delivery_unverified','fixture_ready_unverified','owned_foreground_unverified']);
const rowStages=new Set([...admission,'complete','runtime_identity_unverified','desktop_unverified','fixture_unverified',
  'document_unverified','cleanup_unverified','not_attempted']);
const only=(object,key)=>object!==null && typeof object==='object' && !Array.isArray(object) &&
  Object.keys(object).length===key.length && key.every(k=>Object.hasOwn(object,k));
function need(ok){if(!ok)throw Error('Media permission query receipt refused');}
function project(value,native){
  need(only(value,['status','stage','cases']) && Array.isArray(value.cases) &&
    (value.cases.length===0 || value.cases.length===roles.length));
  let skip=false;
  const cases=value.cases.map((row,i)=>{
    need(only(row,['role','stage','owned','document','cleanup','permissions']) &&
      row.role===roles[i] && rowStages.has(row.stage) &&
      ['owned','document','cleanup'].every(k=>typeof row[k]==='boolean') &&
      only(row.permissions,['microphone','camera']));
    const {microphone,camera}=row.permissions;
    if(admission.has(row.stage))need(!row.owned);
    if(skip){
      need(row.stage==='not_attempted' && !row.owned && !row.document && !row.cleanup);
    }else{
      need(row.stage!=='not_attempted' && (!row.document || row.owned) &&
        ((row.stage==='cleanup_unverified') === !row.cleanup));
      skip=!row.cleanup;
    }
    if(row.stage==='complete'){
      need(row.owned && row.document && row.cleanup && observation.has(microphone) && observation.has(camera));
    }else{
      need(!row.document && microphone==='not_checked' && camera==='not_checked');
    }
    return {role:row.role,stage:row.stage,owned:row.owned,document:row.document,cleanup:row.cleanup,
      permissions:{microphone,camera}};
  });
  if(value.status==='OBSERVED'){
    need(native===0 && value.stage==='complete' && cases.length===roles.length &&
      cases.every(r=>r.stage==='complete'));
    return {status:'OBSERVED',stage:'complete',cases};
  }
  need(native===2 && value.status==='HOLD');
  if(cases.length===0)need(before.has(value.stage));
  else{
    const primary=cases.find(r=>r.stage==='cleanup_unverified') ??
      cases.find(r=>r.stage!=='complete' && r.stage!=='not_attempted');
    need(primary!==undefined && value.stage===primary.stage);
  }
  return {status:'HOLD',stage:value.stage,cases};
}
function readCompact(file){
  need(fs.lstatSync(file).isFile());
  const fd=fs.openSync(file,'r');
  try{
    const input=Buffer.alloc(2049), s=fs.fstatSync(fd);
    need(s.isFile() && s.size>=1 && s.size<=2048);
    const n=fs.readSync(fd,input,0,input.length,0);
    need(n===s.size && input.subarray(0,n).every(c=>c<128));
    const raw=input.subarray(0,n).toString('ascii').replace(/\r?\n$/,'');
    const parsed=JSON.parse(raw);
    need(raw===JSON.stringify(parsed)); // also denies duplicate keys, BOM and encoded alternatives
    return parsed;
  }finally{fs.closeSync(fd);}
}
function openResult(args){
  try{
    need(args.length===2 && (args[1]==='0' || args[1]==='2'));
    return project(readCompact(args[0]),Number(args[1]));
  } catch {return {status:'HOLD',stage:'receipt_missing_or_rejected',cases:[]};}
}
function selfTest(){
  const a=require('node:assert/strict'),os=require('node:os'),path=require('node:path');
  const missing={microphone:'not_checked',camera:'not_checked'};
  const values=[{microphone:'denied',camera:'denied'},{microphone:'prompt',camera:'prompt'},
    {microphone:'unsupported',camera:'failed'}];
  const completed=roles.map((role,i)=>({role,stage:'complete',owned:true,document:true,cleanup:true,permissions:values[i]}));
  const observed={status:'OBSERVED',stage:'complete',cases:completed};
  const anomalous={...observed,cases:completed.map((r,i)=>i!==1?r:{...r,permissions:{microphone:'granted',camera:'prompt'}})};
  const scope={...completed[1],stage:'document_unverified',document:false,permissions:missing};
  const cleanup={...completed[1],stage:'cleanup_unverified',document:false,cleanup:false,permissions:missing};
  const skip={...completed[2],stage:'not_attempted',owned:false,document:false,cleanup:false,permissions:missing};
  const failed={status:'HOLD',stage:'document_unverified',cases:[completed[0],scope,completed[2]]};
  const late={status:'HOLD',stage:'cleanup_unverified',cases:[{...scope,role:'beta'},cleanup,skip]};
  a.deepEqual(project(observed,0),observed);
  a.deepEqual(project(anomalous,0),anomalous);
  a.deepEqual(project(failed,2),failed);
  for(const stage of admission){
    const row={...scope,stage,owned:false};
    const typed={status:'HOLD',stage,cases:[completed[0],row,completed[2]]};
    a.deepEqual(project(typed,2),typed);
    a.throws(()=>project({...typed,cases:[]},2));
    a.throws(()=>project({...typed,cases:[completed[0],{...row,owned:true},completed[2]]},2));
    a.throws(()=>project({...typed,cases:[completed[0],{...row,permissions:values[1]},completed[2]]},2));
    a.throws(()=>project({...typed,stage:'fixture_unverified'},2));
  }
  a.deepEqual(project(late,2),late);
  for(const stage of before){
    const pre={status:'HOLD',stage,cases:[]};
    a.deepEqual(project(pre,2),pre);
  }
  const invalid=[
    [observed,2],[failed,0], [{...observed,status:'PASS'},0],
    [{...observed,cases:completed.slice(0,1)},0],
    [{...observed,cases:completed.slice().reverse()},0],
    [{...observed,cases:[completed[0],{...completed[1],role:'chrome'},completed[2]]},0],
    [{...observed,cases:[{...completed[0],permissions:missing},completed[1],completed[2]]},0],
    [{...observed,cases:[{...completed[0],owned:false},completed[1],completed[2]]},0],
    [{...observed,cases:[{...completed[0],document:false},completed[1],completed[2]]},0],
    [{...observed,cases:[{...completed[0],cleanup:false},completed[1],completed[2]]},0],
    [{...observed,cases:[{...completed[0],window:'raw'},completed[1],completed[2]]},0],
    [{...observed,cases:[{...completed[0],permissions:{...completed[0].permissions,raw:'anything'}},completed[1],completed[2]]},0],
    [{...observed,cases:[{...completed[0],permissions:{microphone:'raw',camera:'denied'}},completed[1],completed[2]]},0],
    [{...observed,URL:'not allowed'},0],
    [{...failed,stage:'fixture_unverified'},2],
    [{...failed,cases:[]},2],
    [{...failed,cases:[completed[0],scope,skip]},2],
    [{...failed,cases:[completed[0],{...scope,permissions:values[1]},completed[2]]},2],
    [{...late,cases:[completed[0],cleanup,completed[2]]},2],
    [{...late,cases:[completed[0],cleanup,{...skip,document:true}]},2],
    [{...late,cases:[completed[0],{...cleanup,cleanup:true},skip]},2]
  ];
  for(const [raw,rc] of invalid)a.throws(()=>project(raw,rc));
  const temporary=fs.mkdtempSync(path.join(os.tmpdir(),'media-query-projection-'));
  const file=path.join(temporary,'m.json');
  try{
    fs.writeFileSync(file,JSON.stringify(observed)+'\r\n');
    a.deepEqual(openResult([file,'0']),observed);
    for(const bad of ['{"status":"HOLD","status":"OBSERVED","stage":"complete","cases":[]}',
      '{"status": "HOLD"}', Buffer.from([0xff]),'x'.repeat(2049)]){
      fs.writeFileSync(file,bad);
      a.deepEqual(openResult([file,'0']),{status:'HOLD',stage:'receipt_missing_or_rejected',cases:[]});
    }
  }finally{fs.rmSync(temporary,{recursive:true,force:true});}
  console.log('Media permission query projection checks passed');
  return 0;
}
if(require.main===module){
  const args=process.argv.slice(2);
  if(args.length===1 && args[0]==='--self-test')process.exitCode=selfTest();
  else{
    const projected=openResult(args);
    console.log('DEX_MEDIA_PERMISSIONS_QUERY_RECEIPT '+JSON.stringify(projected));
    process.exitCode=projected.status==='OBSERVED'?0:1;
  }
}
module.exports={project,readCompact};
