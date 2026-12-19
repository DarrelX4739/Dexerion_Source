'use strict';

// Ported from S1.0.1; snapshots are explicit, do not replace startup restore,
// and the trusted main process chooses both the account and workspace.
const fs = require('node:fs');
const path = require('node:path');

function registerLibraryPages({ipcMain, chromeSender, getAccountMeta, profile, accData, writeJsonAtomic, workspaceTabs, newWindow, newTab, scheduleReopenedSession}) {
  const route = (e, name) => {
    const frame = e.senderFrame;
    if (!frame || frame !== e.sender.mainFrame) throw new Error('denied');
    const {st,tab,internal} = chromeSender(e);
    if (!st || !tab || !internal || st.active !== tab || st.private || st.preview || !getAccountMeta(st.accountId)) throw new Error('denied');
    const url = new URL(frame.url);
    if (url.protocol !== 'dexerion:' || url.hostname !== name || url.username || url.password || url.port ||
      !['', '/', '/' + name + '.html'].includes(url.pathname)) throw new Error('denied');
    return st;
  };

  const sessions = () => require('./saved-sessions');
  function readSnapshots(file) {
    let stat;
    try { stat=fs.lstatSync(file); } catch(error) { if (error.code === 'ENOENT') return []; throw error; }
    if (!stat.isFile() || stat.size>4*1024*1024) throw new Error('Invalid snapshots');
    const fd=fs.openSync(file,'r');
    try {
      const bytes=Buffer.alloc(stat.size);
      let n=0;
      while(n<bytes.length) {
        const read=fs.readSync(fd,bytes,n,bytes.length-n,n);
        if(!read) throw new Error('Snapshot file changed');
        n+=read;
      }
      if(fs.readSync(fd,Buffer.alloc(1),0,1,n)) throw new Error('Snapshot file changed');
      const rows=JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/,''));
      if (!Array.isArray(rows) || rows.length>sessions().MAX_SESSIONS) throw new Error('Invalid snapshots');
      // Never normalize an unsupported/partially damaged non-empty store
      // back to disk as an apparently successful empty or shortened list.
      const valid=sessions().list(rows);
      if(valid.length!==rows.length || valid.some(s=>rows.find(r=>r?.id===s.id)?.tabs?.length!==s.tabCount))
        throw new Error('Unsupported snapshots');
      return rows;
    } finally { fs.closeSync(fd); }
  }
  function withSnapshots(st, fn, ...args) {
    const file=path.join(profile.accountDir(st.accountId),'saved-sessions.json');
    try {
      const rows=readSnapshots(file);
      const result=fn(st,rows,...args);
      if(!result.ok || !result.sessionsToWrite) return result;
      fs.mkdirSync(path.dirname(file),{recursive:true});
      writeJsonAtomic(file,result.sessionsToWrite);
      return {ok:true,id:result.session.id,session:{id:result.session.id,name:result.session.name}};
    } catch { return {ok:false,code:'io'}; }
  }
  function snapshot(channel, fn) {
    ipcMain.handle(channel,(e,...args)=>withSnapshots(route(e,'sessions'),fn,...args));
  }
  // Preserve unknown metadata on pre-existing snapshots and their tabs.
  // Only the explicitly selected row/fields may be changed by a mutation.
  function mutation(result, raw, action) {
    if (!result.ok) return result;
    const s=result.session;
    const rows=action==='save' ? [s,...raw] : action==='remove' ? raw.filter(r=>r.id!==s.id) :
      raw.map(r=>r.id===s.id ? {...r,name:s.name,updatedAt:s.updatedAt} : r);
    return {ok:true,sessionsToWrite:rows,session:s};
  }
  function workspaceInput(st) {
    // Preserve the existing browser library's workspace and pin rules.
    const ids=workspaceTabs.visibleIds(st);
    return {tabs:ids.map(id=>st.tabs.get(id)),activeIndex:ids.indexOf(st.active)};
  }
  function captureWorkspace(st) {
    if (!st || st.private || st.preview || !getAccountMeta(st.accountId)) return {ok:false,code:'profile'};
    const input=workspaceInput(st);
    const clean=sessions().snapshot(input.tabs,input.activeIndex);
    return clean.ok ? {...clean,account:st.accountId,windowId:st.id,workspace:st.activeWorkspace,active:st.active} : clean;
  }
  function saveWorkspace(st, approved, name) {
    if (typeof name!=='string' || !name.trim()) return {ok:false,code:'invalid-name'};
    if (!approved?.ok) return {ok:false,code:'stale'};
    const current=captureWorkspace(st);
    if (!current.ok || current.account!==approved.account || current.windowId!==approved.windowId || current.workspace!==approved.workspace ||
        current.active!==approved.active || current.activeIndex!==approved.activeIndex ||
        current.tabs.length!==approved.tabs.length ||
        current.tabs.some((tab,i)=>tab.url!==approved.tabs[i].url || tab.title!==approved.tabs[i].title)) {
      return {ok:false,code:'stale'};
    }
    return withSnapshots(st,(_st,rows)=>{
      const key=value=>value.normalize('NFKC').trim().toLowerCase();
      if (sessions().list(rows).some(row=>key(row.name)===key(name))) return {ok:false,code:'duplicate-name'};
      return mutation(sessions().save(rows,{name,tabs:current.tabs,activeIndex:current.activeIndex}),rows,'save');
    });
  }
  snapshot('dex:sessions-list', (_st,rows)=>({ok:true,sessions:sessions().list(rows)}));
  snapshot('dex:sessions-detail',(_st,rows,id)=>{
    const session=sessions().detail(rows,id);
    return session ? {ok:true,session} : {ok:false,code:'not-found'};
  });
  snapshot('dex:sessions-save',(st,rows,name)=>{
    // Hidden workspaces must never silently become visible after a named restore.
    return mutation(sessions().save(rows,{name,...workspaceInput(st)}),rows,'save');
  });
  snapshot('dex:sessions-rename',(_st,rows,id,name,expectedName)=>{
    const result=sessions().rename(rows,id,name,undefined,expectedName);
    if (result.unchanged) return {ok:true,id:result.session.id,session:{id:result.session.id,name:result.session.name}};
    return mutation(result,rows,'rename');
  });
  snapshot('dex:sessions-remove',(_st,rows,id)=>mutation(sessions().remove(rows,id),rows,'remove'));
  snapshot('dex:sessions-restore',(st,rows,id)=>{
    const saved=sessions().restore(rows,id);
    if(!saved) return {ok:false,code:'not-found'};
    return newWindow(null,st.accountId,saved) ? {ok:true} : {ok:false,code:'io'};
  });

  function closed(channel,fn) {
    ipcMain.handle(channel,(e,...args)=>{
      const st=route(e,'recently-closed');
      const model=require('./recently-closed');
      const account=accData(st.accountId);
      function persist(entries) {
        if (!profile.saveClosedTabs(st.accountId,entries)) return false;
        account.closedTabs=entries;
        return true;
      }
      if(!profile.canReadClosedTabs(st.accountId) || !Array.isArray(account.closedTabs)) return {ok:false,reason:'write-failed'};
      const {entries,changed}=model.normaliseClosedTabs(account.closedTabs);
      if(changed && !persist(entries)) return {ok:false,reason:'write-failed'};
      return fn(st,model,entries,persist,...args);
    });
  }
  closed('dex:recently-closed-list',(_st,model,entries)=>model.recentWebTabs(entries));
  function consume(st,model,entries,persist,id,open) {
    const {entry,entries:remaining}=model.removeClosedWebTab(entries,id);
    if(!entry) return {ok:false,reason:'stale'};
    if(open) {
      try { if(!newTab(st.id,entry.url,false)) return {ok:false,reason:'open-failed'}; }
      catch { return {ok:false,reason:'open-failed'}; }
      scheduleReopenedSession?.();
    }
    if (persist(remaining)) return {ok:true};
    return {ok:false,reason:open?'opened-not-consumed':'write-failed'};
  }
  closed('dex:recently-closed-restore',(st,m,rows,save,id)=>consume(st,m,rows,save,id,true));
  closed('dex:recently-closed-remove',(st,m,rows,save,id)=>consume(st,m,rows,save,id,false));
  return {captureWorkspace,saveWorkspace};
}

module.exports={registerLibraryPages};
