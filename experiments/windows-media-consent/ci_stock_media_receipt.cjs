'use strict';

// Public projection for the stock-only isolated microphone/camera controls.
// No site, pointer, process, profile, or raw-media fields may pass.
const fs=require('node:fs');
const devices=['microphone','camera'];
const stages=new Set(['complete','unsupported_host','stock_launch_unverified','synthetic_trigger_unverified',
  'prompt_missing','prompt_ownership_unverified','consent_outcome_unverified','cleanup_unverified']);
const outcome=new Set(['none','allowed','denied','failed']);
const bools=['firstInvoked','ownedPrompt','choiceSent','noExtra','cleanup'];
const has=(obj,keys)=>obj!==null && typeof obj==='object' && !Array.isArray(obj) &&
  Object.keys(obj).length===keys.length && keys.every(k=>Object.hasOwn(obj,k));
function need(value){if(!value)throw new Error('stock media receipt refused');}
function project(d,native){
  need(has(d,['status','stage','cases']) && stages.has(d.stage) && Array.isArray(d.cases) && (d.cases.length===0 || d.cases.length===2));
  const cases=d.cases.map((r,i)=>{
    need(has(r,['case','stage','terminal',...bools]) && r.case===devices[i] &&
      (stages.has(r.stage) || r.stage==='not_attempted') && r.stage!=='unsupported_host' &&
      outcome.has(r.terminal) && bools.every(k=>typeof r[k]==='boolean'));
    if(r.stage==='not_attempted'){
      need(i===1 && d.cases[0].cleanup===false && r.terminal==='none' && bools.every(k=>!r[k]));
    }else{
      need((!r.ownedPrompt || r.firstInvoked) && (!r.choiceSent || r.ownedPrompt) &&
        (r.terminal==='none' || r.firstInvoked) &&
        (!r.noExtra || (r.choiceSent && r.terminal==='allowed')) &&
        ((r.stage==='cleanup_unverified') === !r.cleanup));
      if(i>0)need(d.cases[i-1].cleanup===true);
      if(r.stage==='complete')need(bools.every(k=>r[k]) && r.terminal==='allowed');
    }
    return {case:r.case,stage:r.stage,firstInvoked:r.firstInvoked,ownedPrompt:r.ownedPrompt,choiceSent:r.choiceSent,
      terminal:r.terminal,noExtra:r.noExtra,cleanup:r.cleanup};
  });
  if(d.status==='PASS'){
    need(native===0 && d.stage==='complete' && cases.length===2 && cases.every(r=>r.stage==='complete'));
    return {status:'PASS',stage:'complete',cases};
  }
  need(native===2 && d.status==='HOLD' && d.stage!=='complete' &&
    ((d.stage==='unsupported_host') === (cases.length===0)));
  if(cases.length){
    const attempted=cases.filter(r=>r.stage!=='not_attempted');
    if(!cases[0].cleanup)need(cases[1]?.stage==='not_attempted');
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
  const a=require('node:assert/strict'), o=require('node:os'), p=require('node:path');
  const rows=devices.map(id=>({case:id,stage:'complete',firstInvoked:true,ownedPrompt:true,choiceSent:true,
    terminal:'allowed',noExtra:true,cleanup:true}));
  const full={status:'PASS',stage:'complete',cases:rows};
  const held={status:'HOLD',stage:'prompt_missing',cases:[
    {...rows[0],stage:'prompt_missing',ownedPrompt:false,choiceSent:false,terminal:'none',noExtra:false},
    rows[1]
  ]};
  a.deepEqual(project(full,0),full);
  a.deepEqual(project(held,2),held);
  const skipped={status:'HOLD',stage:'cleanup_unverified',cases:[
    {...held.cases[0],stage:'cleanup_unverified',cleanup:false},
    {case:'camera',stage:'not_attempted',firstInvoked:false,ownedPrompt:false,choiceSent:false,
      terminal:'none',noExtra:false,cleanup:false}
  ]};
  a.deepEqual(project(skipped,2),skipped);
  const laterCleanup={...held,stage:'cleanup_unverified',cases:[
    held.cases[0],{...rows[1],stage:'cleanup_unverified',cleanup:false}
  ]};
  a.deepEqual(project(laterCleanup,2),laterCleanup);
  a.deepEqual(project({status:'HOLD',stage:'unsupported_host',cases:[]},2),
    {status:'HOLD',stage:'unsupported_host',cases:[]});
  const bad=[
    [full,2],[held,0],[{...full,cases:rows.slice(0,1)},0],[{...full,cases:[...rows].reverse()},0],
    [{...full,cases:[{...rows[0],cleanup:false},rows[1]]},0],
    [{...full,cases:[{...rows[0],terminal:'denied'},rows[1]]},0],
    [{...held,cases:[{...held.cases[0],cleanup:false},rows[1]]},2],
    [{...held,cases:[{...held.cases[0],choiceSent:true},rows[1]]},2],
    [{...held,cases:[{...held.cases[0],firstInvoked:false,ownedPrompt:true}]},2],
    [{...full,cases:[{...rows[0],pid:42},rows[1]]},0],
    [{...held,stage:'C:/private'},2],[{...held,witness:{kind:'unexpected'}},2],
    [{...full,cases:[{...rows[0],noExtra:1},rows[1]]},0],
    [{...skipped,cases:[skipped.cases[0]]},2],
    [{...skipped,cases:[skipped.cases[0],{...skipped.cases[1],firstInvoked:true}]},2],
    [{...skipped,cases:[held.cases[0],skipped.cases[1]]},2],
    [{...skipped,stage:'prompt_missing'},2],
    [{...laterCleanup,stage:'prompt_missing'},2],
    [{...held,stage:'consent_outcome_unverified'},2],
    [{...held,cases:[]},2],
    [{...held,cases:held.cases.slice(0,1)},2],
    [{...held,stage:'stock_launch_unverified',cases:[]},2],
    [{...held,cases:[{...held.cases[0],firstInvoked:false,terminal:'denied'}]},2],
    [{...held,cases:[{...held.cases[0],noExtra:true}]},2],
    [{...held,cases:[{...held.cases[0],choiceSent:true,ownedPrompt:true,terminal:'denied',noExtra:true}]},2],
    [{...skipped,cases:[{...skipped.cases[0],stage:'prompt_missing'},skipped.cases[1]]},2]
  ];
  for(const [d,rc] of bad)a.throws(()=>project(d,rc));
  const dir=fs.mkdtempSync(p.join(o.tmpdir(),'stock-media-receipt-check-'));
  try{
    const file=p.join(dir,'receipt.json');
    fs.writeFileSync(file,JSON.stringify(full)+String.fromCharCode(13,10));
    a.deepEqual(readCompact(file),full);
    for(const raw of ['{"status":"HOLD","status":"PASS","stage":"complete","cases":[]}',
      '{"status": "HOLD"}','x'.repeat(2049),Buffer.from([0xff,0x00])]){
      fs.writeFileSync(file,raw);
      a.throws(()=>readCompact(file));
    }
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
  console.log('stock media receipt projection checks passed');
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
  console.log('DEX_STOCK_MEDIA_SINGLE_RECEIPT '+JSON.stringify(safe));
  return safe.status==='PASS'?0:1;
}
if(require.main===module)process.exitCode=main(process.argv.slice(2));
module.exports={project,readCompact};
