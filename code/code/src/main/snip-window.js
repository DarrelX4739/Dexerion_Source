'use strict';

// Capture only surfaces composed into this browser window. Never fall back
// to the monitor or another window, even if a view fails to capture.
function windowLayers(win, { exclude, inspector, radiusFor = () => 0 } = {}) {
  const { x, y, width, height } = win.getContentBounds();
  if (!(width > 0 && height > 0)) throw new Error('The browser window is not visible.');
  const seen = new Set();
  const layers = [];
  function add(wc, bounds, radius = 0) {
    if (!wc || seen.has(wc) || wc.isDestroyed() || bounds.width <= 0 || bounds.height <= 0 ||
        bounds.x >= width || bounds.y >= height || bounds.x + bounds.width <= 0 || bounds.y + bounds.height <= 0) return;
    seen.add(wc);
    layers.push({ wc, bounds, radius });
  }
  add(win.webContents, { x: 0, y: 0, width, height });
  for (const view of win.contentView.children) {
    if (view !== exclude && view.getVisible()) add(view.webContents, view.getBounds(), radiusFor(view));
  }
  if (inspector && !inspector.isDestroyed() && inspector.isVisible() && inspector.getParentWindow() === win) {
    const b = inspector.getContentBounds();
    add(inspector.webContents, { x: b.x - x, y: b.y - y, width: b.width, height: b.height });
  }
  return { width, height, layers };
}

async function captureWindowLayers({ width, height, layers }) {
  const parts = await Promise.all(layers.map(async ({ wc, bounds, radius }) => {
    const raw = await wc.capturePage(undefined, { stayHidden: true });
    const size = raw.getSize();
    if (raw.isEmpty() || size.width < 2 || size.height < 2) throw new Error('A visible part of the browser could not be captured.');
    // Bound the IPC payload and compositing memory on very large monitors.
    const scale = Math.min(1, 4096 / Math.max(size.width, size.height), Math.sqrt(12000000 / (size.width * size.height)));
    const image = scale < 1 ? raw.resize({ width: Math.max(2, Math.round(size.width * scale)) }) : raw;
    return { bounds, radius, dataUrl: image.toDataURL(), ...image.getSize() };
  }));
  return { width, height, parts };
}

module.exports = { windowLayers, captureWindowLayers };
