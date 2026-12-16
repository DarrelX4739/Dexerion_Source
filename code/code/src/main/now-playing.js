'use strict';

const { randomUUID } = require('node:crypto');
const MEDIA_WORLD = 1042;

// A deliberate sidebar action, not a background script. This isolated
// capability only processes the current top-level document of the chosen tab.
async function controlHtmlMedia(phase, token, prior, url) {
  if (window !== window.top) return null;
  const state = globalThis.__dexerionSidebarMedia ??= { prepared: null, saved: null };
  const eligible = el => el instanceof HTMLMediaElement && !el.paused && !el.ended &&
    !el.muted && el.volume > 0 && el.readyState;
  if (phase === 'prepare') {
    // Resume already has exact targets. For Pause, bind them before allowing
    // a route change so the second invocation cannot target new players.
    if (prior) { state.prepared = { token }; return true; }
    if (location.href !== url) return null;
    const players = document.querySelectorAll('audio, video');
    if (players.length > 128) return null;
    const active = [];
    for (const el of players) {
      if (!eligible(el)) continue;
      active.push({ element:el, src:el.currentSrc, attr:el.getAttribute('src'), object:el.srcObject });
      if (active.length > 16) return null;
    }
    state.prepared = { token, active };
    return true;
  }
  const prepared = state.prepared;
  if (prepared?.token !== token) return null;
  state.prepared = null;
  const same = row => row.element.isConnected && row.element.getRootNode() === document &&
    row.element.currentSrc === row.src && row.element.getAttribute('src') === row.attr &&
    row.element.srcObject === row.object && !row.element.ended;
  if (phase === 'pause') {
    const rows = prepared.active.filter(row => {
      if (!same(row) || !eligible(row.element)) return false;
      try { HTMLMediaElement.prototype.pause.call(row.element); return row.element.paused; }
      catch { return false; }
    });
    state.saved = rows.length ? { token, rows } : null;
    return { changed:rows.length, remaining:rows.length };
  }
  if (phase !== 'resume' || !state.saved || state.saved.token !== prior) return null;
  const record = state.saved;
  const held = record.rows.filter(row => same(row) && row.element.paused);
  const play = Promise.all(held.map(async row => {
    try { await HTMLMediaElement.prototype.play.call(row.element); }
    catch {}
  }));
  // A player can buffer indefinitely. Do not trap the controls waiting on a
  // play promise that may never resolve; leave still-paused elements retryable.
  let timer;
  try {
    await Promise.race([play, new Promise(resolve => { timer = setTimeout(resolve, 3000); })]);
  } finally { clearTimeout(timer); }
  if (state.saved !== record) return null;
  const complete = record.rows.every(row => same(row) && !row.element.paused);
  record.rows = held.filter(row => same(row) && row.element.paused);
  if (!record.rows.length) state.saved = null;
  return { changed:held.filter(row => same(row) && !row.element.paused).length, remaining:record.rows.length, complete };
}

// Window-scoped observer. Hidden tools never watch or wake tabs.
function createNowPlaying(publish, activate) {
  const open = new WeakMap();
  const mutedHere = new WeakMap();
  const pausedHere = new WeakMap();
  const pending = new WeakMap();
  // Unique across tabs, including replacement WebContents under the same tab id.
  const documents = new WeakMap();
  let nextDocument = 0;

  function contents(tab) {
    if (!tab?.view || tab.sleeping || tab.lazy || tab.failure) return null;
    try {
      const wc = tab.view.webContents;
      return wc.isDestroyed() ? null : wc;
    } catch { return null; }
  }

  function entry(st,id,wc,includePaused=false) {
    const tab=st.tabs.get(id);
    if (!wc || wc!==contents(tab) || !/^(https?:\/\/|file:\/\/)/i.test(wc.getURL())) return null;
    const muted=wc.isAudioMuted(), url=wc.getURL();
    const documentId = documents.get(wc);
    const paused = includePaused && documentId !== undefined && pausedHere.get(wc)?.documentId === documentId;
    const operation = pending.get(wc);
    const standby = includePaused && operation?.command === 'pause' && operation.documentId === documentId;
    if (!standby && !paused && !wc.isCurrentlyAudible() && !(muted && mutedHere.get(wc)===url)) return null;
    return {id,title:(tab.title || wc.getTitle() || 'Media tab').slice(0,160),muted,active:id===st.active,...(paused ? {paused:true} : {})};
  }
  function entries(st,rec) {
    return [...rec.watching].map(([id,{wc}]) => {
      const row = entry(st,id,wc,true);
      if (!row) return null;
      if (!documents.has(wc)) documents.set(wc, ++nextDocument);
      return { ...row, documentId: documents.get(wc) };
    }).filter(Boolean);
  }
  // One requested snapshot, no polling or new tabs. Keep document identity
  // in main only so a navigation during consent cannot retarget the action.
  function list(st) {
    return [...st.tabs].flatMap(([id,tab])=>{
      const wc=contents(tab),row=entry(st,id,wc);
      return row?[{...row,wc,url:wc.getURL()}]:[];
    });
  }
  function apply(st,captured,command,includePaused=false) {
    const {id,wc,url}=captured;
    const current=entry(st,id,wc,includePaused);
    if(!current || wc.getURL()!==url || current.title!==captured.title) return false;
    if (command==='switch') { activate(st,id);return true; }
    if (command!=='mute' && command!=='unmute') return false;
    const mute=command==='mute';
    if (mute!==current.muted) {
      if(mute) mutedHere.set(wc,url);
      else mutedHere.delete(wc);
      wc.setAudioMuted(mute);
      refresh(st);
    }
    return wc.isAudioMuted()===mute;
  }

  function refresh(st) {
    const rec = open.get(st);
    if (!rec) return;
    const items = entries(st, rec);
    const next = JSON.stringify(items);
    if (next === rec.last) return;
    rec.last = next;
    publish(st, items);
  }

  function sync(st) {
    const rec = open.get(st);
    if (!rec) return;
    for (const [id, observer] of rec.watching) {
      if (observer.wc !== contents(st.tabs.get(id))) {
        rec.watching.delete(id);
        observer.stop();
      }
    }
    for (const [id, tab] of st.tabs) {
      const wc = contents(tab);
      if (!wc || rec.watching.has(id)) continue;
      // Defer to let the browser's normal title and navigation handlers
      // update tab state before building the optional tool's list.
      const changed = () => queueMicrotask(() => { if (open.get(st) === rec) refresh(st); });
      const destroyed = () => queueMicrotask(() => { if (open.get(st) === rec) sync(st); });
      const listeners = [
        ['audio-state-changed', changed],
        ['page-title-updated', changed],
        // A snapshot during loading can still describe the outgoing player.
        ['did-navigate', () => { documents.delete(wc); changed(); }],
        ['destroyed', destroyed],
      ];
      for (const [event, handler] of listeners) wc.on(event, handler);
      rec.watching.set(id, { wc, stop: () => {
        for (const [event, handler] of listeners) wc.removeListener(event, handler);
      } });
    }
    refresh(st);
  }

  function setVisible(st, visible) {
    const prev = open.get(st);
    if (!visible) {
      if (prev) {
        open.delete(st);
        for (const row of prev.watching.values()) row.stop();
      }
      return;
    }
    if (!prev) {
      open.set(st, { watching: new Map(), last: null });
      sync(st);
    }
  }

  async function changePlayback(st, id, wc, command, documentId) {
    try {
      if (!wc.mainFrame || wc.isLoadingMainFrame() || pending.has(wc)) return false;
      const frame = wc.mainFrame, url = wc.getURL(), token = randomUUID(), saved = pausedHere.get(wc);
      // A fragment or history change preserves the owning document. A real
      // navigation invalidates both the document id and pending operation.
      const resuming = saved?.documentId === documentId;
      if ((command === 'resume') !== resuming) return false;
      const operation = { command, documentId };
      const current = () => pending.get(wc) === operation && contents(st.tabs.get(id)) === wc &&
        wc.mainFrame === frame && documents.get(wc) === documentId && !wc.isLoadingMainFrame();
      const invoke = phase => wc.executeJavaScriptInIsolatedWorld(MEDIA_WORLD, [{
        code:'(' + controlHtmlMedia.toString() + ')(...' + JSON.stringify([phase,token,resuming ? saved.token : '',url]) + ')',
      }]);
      pending.set(wc, operation);
      try {
        if (await invoke('prepare') !== true || !current()) return false;
        const result = await invoke(command);
        if (!current() || !result || !Number.isInteger(result.changed) || !Number.isInteger(result.remaining)) return false;
        if (command === 'pause') {
          if (result.remaining) pausedHere.set(wc, { token, documentId });
        } else if (!result.remaining) pausedHere.delete(wc);
        return command === 'pause' ? result.changed > 0 : result.complete === true;
      } finally {
        if (pending.get(wc) === operation) {
          pending.delete(wc);
          refresh(st);
        }
      }
    } catch { return false; }
  }

  function action(st, id, command, documentId) {
    const rec = open.get(st);
    if (!rec || typeof id !== 'string') return false;
    const wc=rec.watching.get(id)?.wc,item=entry(st,id,wc,true);
    if (!item) return false;
    if (command === 'pause' || command === 'resume') {
      if (!documents.has(wc) || documents.get(wc) !== documentId) return false;
      return changePlayback(st,id,wc,command,documentId);
    }
    return apply(st,{...item,wc,url:wc.getURL()},command,true);
  }

  // Never carry mute or pause bookkeeping across a real navigation.
  function forgetDocument(wc) { documents.delete(wc); mutedHere.delete(wc); pausedHere.delete(wc); pending.delete(wc); }
  return { setVisible, sync, refresh, action, list, apply, forgetDocument };
}

module.exports = { createNowPlaying };
