'use strict';
// No raw title, exception, URL, path, stdout or attachment crosses this boundary.
const fs=require('node:fs'), path=require('node:path');
const specs=['appimage-smoke','navigation','release-about','settings-library',
 'session-restore-setting','recently-closed-keyboard','site-permissions','site-permissions'];
const states=['running','passed','failed','timedOut','skipped','interrupted'];
function classify(e){
 const m=String(e?.message||'').slice(0,8192);
 for(const [label,re] of [
  ['launch',/electron\.launch|launch failed|browser process|firstWindow/i],
  ['timeout',/timeout|timed out/i],['assertion',/expect\(|AssertionError|strictEqual/i],
  ['dependency',/cannot find module/i],['closed',/target .*closed/i],
  ['locator',/locator\.|strict mode/i],['permission',/EACCES|EPERM/]])
   if(re.test(m))return label;
 return e?'other':'none';
}
class Reporter{
 constructor(){this.rows=new Map();this.setup=false;this.complete=false}
 save(){
  const p=process.env.QA_PROGRESS;
  fs.writeFileSync(p+'.tmp',JSON.stringify({rows:[...this.rows.values()],setup:this.setup,complete:this.complete}));
  fs.renameSync(p+'.tmp',p);
 }
 onBegin(){this.save()}
 onTestBegin(t){
  const file=path.basename(t.location.file,'.spec.js');
  if(!specs.includes(file)||this.rows.size>=8){this.setup=true;this.save();return}
  this.rows.set(t.id,{file,status:'running',line:t.location.line});this.save();
 }
 onTestEnd(t,r){
  if(!this.rows.has(t.id))this.onTestBegin(t);
  const row=this.rows.get(t.id);
  if(row){
   const match=String(r.error?.stack||'').slice(0,12000).match(/\/([a-z-]+(?:\.spec)?\.js|original\.cjs):(\d+):/);
   Object.assign(row,{status:r.status,ms:r.duration,reason:classify(r.error)});
   if(match&&[row.file+'.spec.js','original.cjs','app.js'].includes(match[1])){
    row.at=match[1];row.errorLine=Number(match[2]);
   }
  }
  this.save();
 }
 onError(){this.setup=true;this.save()}
 onEnd(){this.complete=true;this.save()}
}
module.exports=Reporter;
function bounded(n,max){return Number.isInteger(n)&&n>=0&&n<=max?n:0}
function report(data,exit){
 const rows=[],remaining=[...specs],totals=Object.fromEntries(states.map(k=>[k,0]));
 for(const r of (Array.isArray(data.rows)?data.rows:[]).slice(0,8)){
  const i=remaining.indexOf(r?.file);
  if(i<0||!states.includes(r.status))continue;
  remaining.splice(i,1);
  totals[r.status]++;
  rows.push({spec:r.file,at:[r.file+'.spec.js','original.cjs','app.js'].includes(r.at)?r.at:null,
   errorLine:bounded(r.errorLine,10000),line:bounded(r.line,10000),status:r.status,ms:bounded(r.ms,1500000),
   reason:['none','launch','timeout','assertion','dependency','closed','locator','permission'].includes(r.reason)?r.reason:'other'});
 }
 const timeout=exit===124||exit===137;
 const partial=rows.length<8||totals.running>0||data.complete!==true;
 return {exit,timeout,setup:data.setup===true||!rows.length,noCases:!rows.length,partial,expected:8,totals,rows};
}
module.exports.report=report;
if(require.main===module){
 let data={};
 try{if(fs.statSync(process.argv[2]).size<16384)data=JSON.parse(fs.readFileSync(process.argv[2]))||{}}catch{}
 const result=report(data,Number(process.argv[3]));
 fs.writeFileSync(process.argv[4],JSON.stringify(result,null,2));
 if(result.partial||result.setup||result.totals.passed!==8||result.exit!==0)process.exitCode=1;
}
