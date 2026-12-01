'use strict';

// Native, window-scoped audio controls. Observe only while the tool is visible;
// never run code inside a site or create a background media renderer.
function createNowPlaying(publish, activate) {
  const open = new WeakMap();
  const mutedHere = new WeakMap();

  function contents(tab) {
    if (!tab?.view || tab.sleeping || tab.lazy || tab.failure) return null;
    try {
      const wc = tab.view.webContents;
      return wc.isDestroyed() ? null : wc;
    } catch { return null; }
  }

  function entry(st,id,wc) {
    const tab=st.tabs.get(id);
    if (!wc || wc!==contents(tab) || !/^(https?:\/\/|file:\/\/)/i.test(wc.getURL())) return null;
    const muted=wc.isAudioMuted(), url=wc.getURL();
    if (!wc.isCurrentlyAudible() && !(muted && mutedHere.get(wc)===url)) return null;
    return {id,title:(tab.title || wc.getTitle() || 'Media tab').slice(0,160),muted,active:id===st.active};
  }
  function entries(st,rec) {
    return [...rec.watching].map(([id,{wc}])=>entry(st,id,wc)).filter(Boolean);
  }
  // One requested snapshot, no polling or new tabs. Keep document identity
  // in main only so a navigation during consent cannot retarget the action.
  function list(st) {
    return [...st.tabs].flatMap(([id,tab])=>{
      const wc=contents(tab),row=entry(st,id,wc);
      return row?[{...row,wc,url:wc.getURL()}]:[];
    });
  }
  function apply(st,captured,command) {
    const {id,wc,url}=captured;
    const current=entry(st,id,wc);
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
        ['did-navigate', changed],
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

  function action(st, id, command) {
    const rec = open.get(st);
    if (!rec || typeof id !== 'string') return false;
    const wc=rec.watching.get(id)?.wc,item=entry(st,id,wc);
    return item?apply(st,{...item,wc,url:wc.getURL()},command):false;
  }

  // Navigation resets mute tracking even if the panel has been closed since
  // its button was used. This does not query or modify the site's media.
  function forgetDocument(wc) { mutedHere.delete(wc); }
  return { setVisible, sync, refresh, action, list, apply, forgetDocument };
}

module.exports = { createNowPlaying };
