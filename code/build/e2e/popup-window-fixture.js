'use strict';

const { expect } = require('@playwright/test');

async function popupWindow(app, file) {
  let window;
  await expect.poll(() => {
    window = app.windows().find(page => !page.isClosed() && page.url().endsWith('/' + file));
    return Boolean(window);
  }).toBe(true);
  return window;
}

async function activatePopup(app, page, button) {
  const box = button ? await button.boundingBox() : null;
  if (button) expect(box).not.toBeNull();
  return app.evaluate(({ BrowserWindow }, { url, box }) => {
    const wc = BrowserWindow.getAllWindows().find(win => win.webContents.getURL() === url).webContents;
    if (!box) { wc.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' }); return; }
    const point = { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
    wc.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...point });
    wc.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...point });
  }, { url: page.url(), box });
}

module.exports = { popupWindow, activatePopup };
