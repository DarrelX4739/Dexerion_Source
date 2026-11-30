'use strict';

const { randomUUID } = require('node:crypto');

const mediaUrl = value => typeof value === 'string' && /^https?:\/\//i.test(value);
const COMMAND = 'dex-tab-playback:command';
const RESULT = 'dex-tab-playback:result';

// Audible transitions come from Chromium, not from a page or media metadata.
// Track only live, audible or browser-paused tabs in each chrome window.
function createTabPlayback(publish, { timeoutMs = 1200 } = {}) {
  const windows = new WeakMap();
  const contents = new WeakMap();
  const outstanding = new Map();
  const byWindow = st => {
    if (!windows.has(st)) windows.set(st, new Set());
    return windows.get(st);
  };
  const live = rec => rec.st.tabs.get(rec.id)?.view?.webContents === rec.wc &&
    !rec.wc.isDestroyed() && mediaUrl(rec.wc.getURL());
  function setState(rec, state) {
    if (rec.state === state) return;
    rec.state = state;
    if (live(rec)) publish(rec.st, rec.id, state);
  }
  function cancel(rec) {
    for (const op of outstanding.values()) if (op.rec === rec) op.finish(false);
    rec.inFlight = null;
  }
  function clear(wc) {
    const rec = contents.get(wc);
    if (!rec) return;
    cancel(rec);
    rec.generation++;
    rec.audible = false;
    setState(rec, null);
    byWindow(rec.st).delete(rec);
  }
  function deliver(rec, command) {
    let frames;
    try {
      frames = rec.wc.mainFrame.framesInSubtree.filter(frame => !frame.detached && mediaUrl(frame.url)).slice(0, 64);
    } catch { return Promise.resolve(false); }
    if (!frames.length) return Promise.resolve(false);
    const id = randomUUID();
    return new Promise(resolve => {
      let changed = false;
      const waiting = new Set(frames);
      const finish = value => { clearTimeout(timer); outstanding.delete(id); resolve(value); };
      const timer = setTimeout(() => finish(changed), timeoutMs);
      timer.unref?.();
      const heard = (frame, ok) => {
        if (!waiting.delete(frame)) return;
        changed ||= ok;
        if (!waiting.size) finish(changed);
      };
      outstanding.set(id, { rec, finish, heard });
      for (const frame of frames) {
        try { frame.send(COMMAND, id, command); } catch { heard(frame, false); }
      }
    });
  }
  function answer(event, id, ok) {
    if (typeof id !== 'string' || typeof ok !== 'boolean') return;
    const op = outstanding.get(id);
    if (!op || event.sender !== op.rec.wc || !live(op.rec) || !event.senderFrame) return;
    op.heard(event.senderFrame, ok);
  }
  async function act(rec, command) {
    if (!rec || !live(rec) || rec.inFlight ||
      (command === 'pause' ? !rec.audible : rec.state !== 'paused')) return false;
    const epoch = rec.generation;
    const result = deliver(rec, command);
    rec.inFlight = result;
    const ok = await result;
    if (rec.inFlight === result) rec.inFlight = null;
    if (!ok || epoch !== rec.generation || !live(rec)) return false;
    if (command === 'pause') setState(rec, 'paused');
    else if (rec.audible) setState(rec, 'playing');
    return true;
  }
  function audible(wc, audibleNow) {
    const rec = contents.get(wc);
    if (!rec || !live(rec) || rec.audible === audibleNow) return;
    rec.audible = audibleNow;
    const cohort = byWindow(rec.st);
    if (!audibleNow) {
      cohort.delete(rec);
      if (rec.state === 'playing') setState(rec, null);
      return;
    }
    setState(rec, 'playing');
    for (const before of cohort) {
      if (!live(before)) cohort.delete(before);
      else if (before !== rec) void act(before, 'pause');
    }
    cohort.add(rec);
  }
  function watch(st, id, wc) {
    if (!st || contents.has(wc)) return;
    contents.set(wc, { st, id, wc, generation: 0, state: null, audible: false, inFlight: null });
    wc.on('audio-state-changed', event => audible(wc, event.audible === true));
    wc.once('destroyed', () => {
      const rec = contents.get(wc);
      if (rec) { cancel(rec); byWindow(st).delete(rec); contents.delete(wc); }
    });
  }
  function state(st, wc) {
    const rec = wc && contents.get(wc);
    return rec && rec.st === st && live(rec) ? rec.state : null;
  }
  function toggle(st, id) {
    if (typeof id !== 'string') return false;
    const wc = st.tabs.get(id)?.view?.webContents;
    const rec = wc && contents.get(wc);
    if (!rec || rec.st !== st || rec.id !== id) return false;
    return act(rec, rec.state === 'paused' ? 'play' : 'pause');
  }
  return { watch, clear, state, toggle, answer };
}

module.exports = { createTabPlayback, RESULT, COMMAND };
