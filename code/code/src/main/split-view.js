'use strict';

// Native view geometry in the window's content pixels (DIPs), not page zoom.
// No stored ratio or drag surface for this first slice.
const DIVIDER = 6;
const MIN_PANE = 250;

function splitRects(area) {
  if (!area || area.height < 1 || area.width < 2 * MIN_PANE + DIVIDER) return null;
  const width = area.width - DIVIDER;
  const left = Math.floor(width / 2);
  return [
    { ...area, width: left },
    { ...area, x: area.x + left + DIVIDER, width: width - left },
  ];
}

function readyToSplit(tab) {
  if (!tab?.view || tab.sleeping || tab.lazy || tab.loading || tab.failure) return false;
  try {
    const wc = tab.view.webContents;
    return !wc.isDestroyed() && Boolean(wc.getURL());
  } catch { return false; }
}

// Tab-view geometry has one owner (browser.js layout). Copy the latest
// successful rectangle, without retaining closed native views.
function createTabBoundsWriter() {
  const last = new WeakMap();
  return (view, target) => {
    const previous = last.get(view);
    const { x, y, width, height } = target;
    if (previous && previous.x === x && previous.y === y &&
        previous.width === width && previous.height === height) return false;
    // If the native call fails, leave the next layout free to retry.
    view.setBounds(target);
    last.set(view, { x, y, width, height });
    return true;
  };
}

module.exports = { splitRects, readyToSplit, createTabBoundsWriter };
