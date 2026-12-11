'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { windowLayers, captureWindowLayers } = require('../../code/src/main/snip-window');

const bounds = (x, y, width, height) => ({ x, y, width, height });
const wc = (id, w = 500, h = 400) => ({
  id, isDestroyed: () => false,
  capturePage: async (rect, opts) => {
    assert.equal(rect, undefined);
    assert.deepEqual(opts, { stayHidden: true });
    return {
      isEmpty: () => false, getSize: () => ({ width: w, height: h }),
      toDataURL: () => 'png-' + id,
      resize: ({ width }) => ({
        getSize: () => ({ width, height: Math.round(width * h / w) }),
        toDataURL: () => 'bounded-' + id,
      }),
    };
  },
});
const view = (contents, box, visible = true) => ({
  webContents: contents, getVisible: () => visible, getBounds: () => box,
});
const winWithContent = (children = []) => ({
  getContentBounds: () => bounds(200, 110, 980, 610),
  contentView: { children }, webContents: wc('shell'),
});

test('Snip uses only visible, owned window surfaces and preserves native z order', async () => {
  const tab = view(wc('tab'), bounds(205, 54, 450, 556));
  const popup = view(wc('popup'), bounds(390, 54, 100, 110));
  const shade = view(wc('snip'), bounds(0, 0, 980, 610));
  const off = view(wc('offscreen'), bounds(980, 54, 500, 300));
  const hidden = view(wc('hidden'), bounds(0, 0, 980, 610), false);
  const win = winWithContent([tab, hidden, popup, shade, off]);
  const inspector = {
    isDestroyed: () => false, isVisible: () => true, getParentWindow: () => win,
    webContents: wc('inspector'), getContentBounds: () => bounds(830, 210, 310, 320),
  };
  const frame = await captureWindowLayers(windowLayers(win, { exclude: shade, inspector, radiusFor: v => v === tab ? 10 : 0 }));
  assert.deepEqual([frame.width, frame.height], [980, 610]);
  assert.deepEqual(frame.parts.map(p => p.dataUrl), ['png-shell', 'png-tab', 'png-popup', 'png-inspector']);
  assert.deepEqual(frame.parts.map(p => p.bounds), [
    bounds(0, 0, 980, 610), bounds(205, 54, 450, 556), bounds(390, 54, 100, 110), bounds(630, 100, 310, 320),
  ]);
  assert.deepEqual(frame.parts.map(p => p.radius), [0, 10, 0, 0]);
  const other = { ...inspector, getParentWindow: () => winWithContent() };
  const local = windowLayers(win, { exclude: shade, inspector: other });
  assert.deepEqual(local.layers.map(l => l.wc.id), ['shell', 'tab', 'popup']);
});

test('Snip bounds large images and fails closed if an owned layer is unavailable', async () => {
  const huge = wc('broad', 10000, 6500);
  const win = winWithContent([view(huge, bounds(205, 54, 450, 556))]);
  const frame = await captureWindowLayers(windowLayers(win));
  assert.equal(frame.parts[1].dataUrl, 'bounded-broad');
  assert(frame.parts[1].width * frame.parts[1].height <= 12004000);
  huge.capturePage = async () => ({ isEmpty: () => true, getSize: () => ({ width: 0, height: 0 }) });
  await assert.rejects(captureWindowLayers(windowLayers(win)), /visible part/);
});
