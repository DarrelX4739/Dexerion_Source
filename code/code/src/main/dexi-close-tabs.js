'use strict';

const {belongs}=require('./workspaces');
const scopes=new Set(['finished','duplicates','all-unpinned']);
const labels={finished:'sleeping',duplicates:'duplicate','all-unpinned':'unpinned'};
// The provider selects a scope; it cannot turn a narrower request ("just my
// work tabs") or a discussion into permission to close every match. Unknown
// words may name a person, site, group, number, or qualifier; fail closed.
const broadWords=new Set(('please could can would will you help me i want like need to go ahead and now again thanks thank '
  +'close shut remove clean up tidy dedup dedupe deduplicate my the this these those any all every '
  +'duplicate duplicates duplicated repeated repeats extra copies of same page pages tab tabs browser background '
  +'that which are have been opened twice in current workspace window sleeping asleep inactive dormant finished unpinned').split(/\s+/));
function requested(text,scope) {
  if (!scopes.has(scope) || typeof text!=='string' || text.length>300 ||
      !/\b(?:close|shut|remove|clean up|tidy|deduplicat\w*|dedup\w*)\b/i.test(text) ||
      !/^[a-z\s,.!?]+$/i.test(text) || text.toLowerCase().match(/[a-z]+/g).some(word=>!broadWords.has(word))) return false;
  const matches=[
    /\b(?:duplicates?|duplicated|repeat(?:ed|s)|copies|same page|opened twice|dedup\w*)\b/i.test(text),
    /\b(?:finished|sleeping|asleep|dormant|inactive)\b/i.test(text),
    /\b(?:all|every)\b/i.test(text) && /\bunpinned\b/i.test(text),
  ];
  return matches.filter(Boolean).length===1 && matches[['duplicates','finished','all-unpinned'].indexOf(scope)];
}
const protectedTab=(st,t)=>t.id===st.active || t.pinned || st.split?.includes(t.id) || (st.htmlFullscreen && st.htmlFullscreenTab===t.id);
function snapshot(st,tab,epoch) {
  if (!belongs(st,tab) || tab.failure || tab.loading) return null;
  const wc=tab.view?.webContents;
  try {
    if (wc && (wc.isDestroyed() || wc.isLoadingMainFrame() || String(wc.getURL())!==tab.url)) return null;
    if (!wc && !(tab.lazy||tab.sleeping)) return null;
    const url=new URL(tab.url);
    if (!['http:','https:'].includes(url.protocol) || url.username || url.password) return null;
    return {tab,wc,url:tab.url,epoch:wc?epoch(wc):0,last:tab.lastActive,asleep:!!tab.sleeping,lazy:!!tab.lazy};
  } catch {return null;}
}
function capture(st,scope,epoch) {
  if (!scopes.has(scope) || !st || st.private || st.preview) return null;
  const captured=[];
  for (const id of st.order) {
    const tab=st.tabs.get(id);
    if (!tab) continue;
    const item=snapshot(st,tab,epoch);
    if (item) captured.push(item);
  }
  // Keep a visible or pinned copy in preference to an unseen one. Different
  // hash routes can represent different documents; never collapse those.
  const keepers=new Map(),victims=[];
  if(scope==='duplicates') for(const item of captured) {
    if(protectedTab(st,item.tab)) keepers.set(item.url,item);
  }
  for (const item of captured) {
    if (protectedTab(st,item.tab)) continue;
    if (scope==='duplicates') {
      const keep=keepers.get(item.url);
      if (!keep) {keepers.set(item.url,item);continue;}
      item.keeper=keep;
    } else if (scope==='finished' && !item.asleep) continue;
    victims.push(item);
    if (victims.length===10) break;
  }
  return {scope,account:st.accountId,workspace:st.activeWorkspace,victims};
}
function current(st,item,epoch,keeper=false) {
  const tab=st.tabs.get(item.tab.id);
  if (tab!==item.tab || !belongs(st,tab) || (!keeper && protectedTab(st,tab))) return false;
  const now=snapshot(st,tab,epoch);
  if (!now || now.wc!==item.wc || now.url!==item.url || now.epoch!==item.epoch || now.asleep!==item.asleep || now.lazy!==item.lazy) return false;
  if (!keeper && (now.last!==item.last || now.wc?.isCurrentlyAudible?.())) return false;
  return true;
}
function copy(plan) {
  const n=plan.victims.length,label=labels[plan.scope];
  const what='Close '+n+' '+label+' tab'+(n===1?'':'s')+'?';
  return {what,label:what,desc:'Only these background web tabs in this workspace are eligible. Pinned, visible, changed or unsaved tabs are kept.',
    why:'',yes:'Close tabs',no:'Keep tabs'};
}
async function execute(plan,st,{scope,live,epoch,guard,close}) {
  if (!plan || plan.scope!==scope) return {ok:false,error:'No tab closure was approved.'};
  let n=0;
  const bound=()=>live() && st.accountId===plan.account && st.activeWorkspace===plan.workspace && !st.private && !st.preview;
  if (!bound()) return {ok:false,error:'The tab-close request expired. Nothing was closed.'};
  for (const item of plan.victims) {
    const valid=()=>bound() && current(st,item,epoch) && (!item.keeper || current(st,item.keeper,epoch,true));
    const remove=()=>{if (!valid()) return;close(item.tab.id);if(!st.tabs.has(item.tab.id)) n++;};
    try {
      if (!valid()) continue;
      if (item.wc) await guard(item.wc,valid,remove); // uses the established unsaved-input and frame guard
      else remove(); // a lazy or already sleeping tab must never be woken here
    } catch { /* preserve the tab; do not claim a successful close */ }
  }
  const left=plan.victims.length-n;
  const count='Closed '+n+' '+labels[scope]+' tab'+(n===1?'':'s')+'.';
  const result=left ? count+' Kept '+left+' that changed, were busy, or could not safely close.' : count;
  return n || !left ? {ok:true,result,summary:count} : {ok:false,error:result};
}
module.exports={requested,capture,copy,execute};
