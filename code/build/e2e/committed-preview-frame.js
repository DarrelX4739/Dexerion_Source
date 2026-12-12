'use strict';

// This function runs in Electron's main process via app.evaluate. The
// toolbar changes the iframe src before its sandboxed document has committed.
// Never evaluate a retiring frame just because its scheme is dexsite.
async function observeCommittedPreview({ webContents }, { viewerUrl, requestedUrl, selector, readLimit = 1200 }) {
  const viewer = webContents.getAllWebContents().find(wc => !wc.isDestroyed() && wc.getURL() === viewerUrl);
  if (!viewer) return { state: 'viewer-not-found' };

  const liveSrc = `(() => {
    const visible = Array.from(document.querySelectorAll('iframe.dxa-frame')).filter(frame =>
      !frame.hidden && getComputedStyle(frame).visibility === 'visible' && frame.getClientRects().length);
    return visible.length === 1 ? visible[0].getAttribute('src') : null;
  })()`;
  function read(target, expression) {
    let timer;
    const result = Promise.resolve().then(() => target.executeJavaScript(expression))
      .then(value => ({ value }), error => {
        if (/^Render frame was disposed before WebFrameMain could be accessed\.?$/.test(error?.message || String(error)))
          return { missed: 'disposed' };
        throw error; // Preserve real script/transport errors.
      });
    const limit = new Promise(resolve => { timer = setTimeout(() => resolve({ missed: 'no-reply' }), readLimit); });
    return Promise.race([result, limit]).finally(() => clearTimeout(timer));
  }
  const before = await read(viewer, liveSrc);
  if (before.missed) return { state: 'viewer-' + before.missed };
  if (before.value !== requestedUrl) return { state: 'unexpected-visible-src', src: before.value };
  if (viewer.isDestroyed()) return { state: 'viewer-disposed' };

  const attached = frame => !frame.isDestroyed() && !frame.detached;
  const frames = viewer.mainFrame.frames.filter(attached);
  const matching = frames.filter(frame => frame.url === requestedUrl);
  if (matching.length !== 1) return { state: 'frame-not-unique', committedUrls: frames.map(frame => frame.url) };
  const target = matching[0];
  const { processId, frameToken } = target;
  const child = await read(target, `({url:location.href,text:document.querySelector(${JSON.stringify(selector)})?.textContent ?? null})`);
  if (child.missed) return { state: 'child-' + child.missed, requestedUrl };
  if (child.value?.url !== requestedUrl) return { state: 'stale-document', document: child.value };
  if (viewer.isDestroyed()) return { state: 'viewer-disposed' };

  const after = await read(viewer, liveSrc);
  if (after.missed) return { state: 'viewer-' + after.missed };
  if (after.value !== requestedUrl || viewer.isDestroyed()) return { state: 'view-changed', src: after.value };
  if (!viewer.mainFrame.frames.some(frame => attached(frame) && frame.processId === processId &&
      frame.frameToken === frameToken && frame.url === requestedUrl))
    return { state: 'stale-frame', requestedUrl };
  return { state: 'read', document: child.value };
}

module.exports = { observeCommittedPreview };
