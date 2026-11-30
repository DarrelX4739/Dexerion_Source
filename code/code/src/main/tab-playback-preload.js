'use strict';
// This HTTP(S)-only session preload runs in Electron's sandboxed, isolated
// world in each frame. It exposes nothing in the page world.
const { ipcRenderer } = require('electron');

let pausedHere = [];
const media = HTMLMediaElement.prototype;

ipcRenderer.on('dex-tab-playback:command', async (_event, id, action) => {
  if (typeof id !== 'string' || (action !== 'pause' && action !== 'play')) return;
  let changed = false;
  try {
    if (action === 'pause') {
      const paused = [];
      let visited = 0;
      for (const player of document.querySelectorAll('audio, video')) {
        if (++visited > 64) break;
        if (player.paused || player.ended || player.muted || player.volume === 0) continue;
        media.pause.call(player);
        if (player.paused) paused.push(new WeakRef(player));
      }
      if (paused.length) {
        pausedHere = paused;
        changed = true;
      }
    } else if (pausedHere.length) {
      const prior = pausedHere;
      pausedHere = [];
      const results = await Promise.all(prior.map(async reference => {
        const player = reference.deref();
        if (!player?.isConnected || !player.paused || player.ended) return false;
        try {
          // Do not spoof Chromium activation or override site autoplay policy.
          await media.play.call(player);
          return !player.paused;
        } catch { pausedHere.push(reference); return false; }
      }));
      changed = results.some(Boolean);
    }
  } catch {}
  ipcRenderer.send('dex-tab-playback:result', id, changed);
});
