'use strict';

// Serialized by ElectronApplication.evaluate. Keep this self-contained and send
// input only to the visible WebContentsView at the exact address under test.
async function trustedViewInput({ BrowserWindow }, { url, click, fields }) {
  const owner = BrowserWindow.getAllWindows().find(w => !w.isDestroyed() && w.contentView.children.some(
    v => v.getVisible() && v.webContents && !v.webContents.isDestroyed() && v.webContents.getURL() === url));
  const wc = owner?.contentView.children.find(v => v.getVisible() && v.webContents &&
    !v.webContents.isDestroyed() && v.webContents.getURL() === url)?.webContents;
  if (!wc) throw new Error('No visible view at the fixture URL');
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  owner.focus();
  wc.focus();
  // X11 can acknowledge focus after the new child view is already visible.
  // Never dispatch to a view that changed document during the handoff.
  for (let i = 0; i < 10; i++) {
    if (wc.isDestroyed() || wc.getURL() !== url) throw new Error('Fixture document changed before input');
    if (await wc.executeJavaScript('document.hasFocus() && document.visibilityState === "visible"')) break;
    await pause(40);
    if (!owner.isDestroyed() && !wc.isDestroyed()) { owner.focus(); wc.focus(); }
  }
  const attachedHere = !wc.debugger.isAttached();
  if (attachedHere) wc.debugger.attach('1.3');
  const send = (method, params) => wc.debugger.sendCommand(method, params);
  try {
    if (fields) {
      for (const [selector, text] of fields) {
        await wc.executeJavaScript(`(() => {
          const el = document.querySelector(${JSON.stringify(selector)});
          if (!el) throw new Error('Fixture input is absent');
          el.focus(); el.select();
        })()`);
        await send('Input.insertText', { text });
      }
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter',
        windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, text: '\r' });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter',
        windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
      return;
    }
    const point = await wc.executeJavaScript(`(() => {
      const el = document.querySelector(${JSON.stringify(click)});
      if (!el) throw new Error('Fixture click target is absent');
      el.scrollIntoView({block: 'nearest'});
      const r = el.getBoundingClientRect();
      const x = Math.floor(r.x + r.width / 2), y = Math.floor(r.y + r.height / 2);
      if (!r.width || !r.height || !el.contains(document.elementFromPoint(x, y))) {
        throw new Error('Fixture click target is obscured');
      }
      window.__dexProbeClick = false;
      el.addEventListener('click', e => { window.__dexProbeClick = e.isTrusted; }, { once: true, capture: true });
      return { x, y };
    })()`);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', buttons: 1, clickCount: 1, ...point });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', buttons: 0, clickCount: 1, ...point });
    // A negative "no popup" assertion is meaningful only if Chromium delivered
    // a genuine click to the intended element, not merely to some coordinate.
    // A CDP command completing does not guarantee that the renderer has
    // received its input event yet. Poll for proof, never resend the click.
    for (let i = 0; i < 20; i++) {
      if (wc.isDestroyed() || wc.getURL() !== url) break;
      if (await wc.executeJavaScript('window.__dexProbeClick === true')) return;
      await pause(25);
    }
    throw new Error('Chromium did not deliver a trusted click to the intended fixture control: ' + click);
  } finally {
    if (attachedHere && !wc.isDestroyed() && wc.debugger.isAttached()) wc.debugger.detach();
  }
}

module.exports = { trustedViewInput };
