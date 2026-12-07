'use strict';

// Serialized by ElectronApplication.evaluate. Keep this self-contained and send
// input only to the visible WebContentsView at the exact address under test.
async function trustedViewInput({ BrowserWindow }, { url, click, fields, observeFailure = false }) {
  const owner = BrowserWindow.getAllWindows().find(w => !w.isDestroyed() && w.contentView.children.some(
    v => v.getVisible() && v.webContents && !v.webContents.isDestroyed() && v.webContents.getURL() === url));
  const view = owner?.contentView.children.find(v => v.getVisible() && v.webContents &&
    !v.webContents.isDestroyed() && v.webContents.getURL() === url);
  const wc = view?.webContents;
  if (!wc) {
    if (observeFailure) console.info('[popup-fixture-input]', JSON.stringify({ exactVisibleView: false }));
    throw new Error('No visible view at the fixture URL');
  }
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  let attachedHere = false;
  const send = (method, params) => wc.debugger.sendCommand(method, params);
  let initial = null;
  let stage = 'focus';
  const snapshot = `(() => {
    try {
      const probe = window.__dexInputWitness;
      const el = probe?.el || document.querySelector(${JSON.stringify(click)});
      const rect = el?.getBoundingClientRect();
      const pack = r => r ? [r.x, r.y, r.width, r.height].map(n => Math.round(n)) : null;
      const point = probe?.point;
      const hit = point ? document.elementFromPoint(point.x, point.y) : null;
      const reason = hit ? (el?.contains(hit) ? 'target' : 'other') : (point ? 'none' : 'not-sampled');
      return {
        size: [innerWidth, innerHeight], bounds: pack(rect), connected: Boolean(el?.isConnected),
        visibility: document.visibilityState, ready: document.readyState,
        documentFocused: document.hasFocus(), controlFocused: document.activeElement === el,
        hit: reason, paintMilestones: performance.getEntriesByType('paint').length,
        events: probe?.events ?? null
      };
    } catch { return null; }
  })()`;
  const native = () => {
    if (owner.isDestroyed() || wc.isDestroyed()) return { alive: false };
    const b = view.getBounds();
    return { alive: true, exactAddress: wc.getURL() === url, attached: owner.contentView.children.includes(view),
      windowVisible: owner.isVisible(), windowFocused: owner.isFocused(),
      viewVisible: view.getVisible(), viewFocused: wc.isFocused(), size: [b.width, b.height] };
  };
  // Diagnostic IPC is optional and never extends or changes the trusted receipt gate.
  async function probePage(script) {
    let timer;
    try {
      return await Promise.race([
        wc.executeJavaScript(script).catch(() => null),
        new Promise(resolve => { timer = setTimeout(() => resolve(null), 200); })
      ]);
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
  try {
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
    stage = 'attach';
    if (!wc.debugger.isAttached()) {
      wc.debugger.attach('1.3');
      attachedHere = true;
    }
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
    stage = 'prepare';
    const measured = await wc.executeJavaScript(`(() => {
      const el = document.querySelector(${JSON.stringify(click)});
      if (!el) throw new Error('Fixture click target is absent');
      el.scrollIntoView({block: 'nearest'});
      const r = el.getBoundingClientRect();
      const x = Math.floor(r.x + r.width / 2), y = Math.floor(r.y + r.height / 2);
      if (${observeFailure}) {
        const events = Object.fromEntries(['pointerdown', 'pointerup', 'click'].map(type =>
          [type, { trustedTarget: false, trustedOther: false, untrustedTarget: false }]));
        const controller = new AbortController();
        window.__dexInputWitness = { el, point: { x, y }, events, controller };
        for (const type of Object.keys(events)) document.addEventListener(type, e => {
          const path = e.composedPath();
          if (path.includes(el)) events[type][e.isTrusted ? 'trustedTarget' : 'untrustedTarget'] = true;
          else if (e.isTrusted) events[type].trustedOther = true;
        }, { capture: true, signal: controller.signal });
      }
      const unobscured = !!r.width && !!r.height && el.contains(document.elementFromPoint(x, y));
      const page = ${observeFailure ? snapshot : 'null'};
      if (!unobscured) return { x, y, unobscured, page };
      window.__dexProbeClick = false;
      el.addEventListener('click', e => { window.__dexProbeClick = e.isTrusted; }, { once: true, capture: true });
      return { x, y, unobscured, page };
    })()`);
    if (observeFailure) {
      let ownerState = null;
      try { ownerState = native(); } catch {}
      initial = { native: ownerState, page: measured.page };
    }
    if (!measured.unobscured) throw new Error('Fixture click target is obscured');
    const point = { x: measured.x, y: measured.y };
    stage = 'move';
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point });
    stage = 'press';
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', buttons: 1, clickCount: 1, ...point });
    stage = 'release';
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', buttons: 0, clickCount: 1, ...point });
    // A negative "no popup" assertion is meaningful only if Chromium delivered
    // a genuine click to the intended element, not merely to some coordinate.
    // A CDP command completing does not guarantee that the renderer has
    // received its input event yet. Poll for proof, never resend the click.
    stage = 'receipt';
    for (let i = 0; i < 20; i++) {
      if (wc.isDestroyed() || wc.getURL() !== url) break;
      if (await wc.executeJavaScript('window.__dexProbeClick === true')) return;
      await pause(25);
    }
    throw new Error('Chromium did not deliver a trusted click to the intended fixture control: ' + click);
  } catch (error) {
    if (observeFailure) {
      try {
        const own = native();
        const page = own.alive && own.exactAddress
          ? await probePage(snapshot) : null;
        console.info('[popup-fixture-input]', JSON.stringify({ stage, initial, final: { native: own, page } }));
      } catch {
        console.info('[popup-fixture-input]', JSON.stringify({ stage, initial, final: null }));
      }
    }
    throw error;
  } finally {
    if (observeFailure && !wc.isDestroyed() && wc.getURL() === url) {
      await probePage(`window.__dexInputWitness?.controller.abort(); delete window.__dexInputWitness`);
    }
    if (attachedHere && !wc.isDestroyed() && wc.debugger.isAttached()) wc.debugger.detach();
  }
}

// Serialized by ElectronApplication.evaluate. Only address the exact, active
// child view. Leave its focus alone so held Enter tests can observe row handoff.
async function trustedViewEnter({ BrowserWindow }, { url, phase = 'press', repeat = false }) {
  if (!['press', 'down', 'up'].includes(phase) || (repeat && phase !== 'down')) {
    throw new Error('Invalid Enter fixture phase');
  }
  const owner = BrowserWindow.getAllWindows().find(w => !w.isDestroyed() && w.isVisible() &&
    w.contentView.children.some(v => v.getVisible() && v.webContents &&
      !v.webContents.isDestroyed() && v.webContents.getURL() === url));
  const view = owner?.contentView.children.find(v => v.getVisible() && v.webContents &&
    !v.webContents.isDestroyed() && v.webContents.getURL() === url);
  const wc = view?.webContents;
  if (!wc || !await wc.executeJavaScript('document.hasFocus() && document.visibilityState === "visible"')) {
    throw new Error('No focused visible child document at the fixture URL');
  }
  const attachedHere = !wc.debugger.isAttached();
  if (attachedHere) wc.debugger.attach('1.3');
  const dispatch = (type, detail = {}) => {
    if (owner.isDestroyed() || wc.isDestroyed() || !owner.contentView.children.includes(view) ||
        !view.getVisible() || wc.getURL() !== url) throw new Error('Child document changed during fixture input');
    return wc.debugger.sendCommand('Input.dispatchKeyEvent', {
      type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, ...detail,
    });
  };
  try {
    // A raw keyDown without the translated carriage return emits keydown but
    // does not activate a native Chromium button. Use the same text-bearing
    // sequence as the existing owned child-view fixtures.
    if (phase !== 'up') await dispatch('keyDown', { text: '\r', unmodifiedText: '\r', autoRepeat: repeat });
    if (phase !== 'down') await dispatch('keyUp');
  } finally {
    if (attachedHere && !wc.isDestroyed() && wc.debugger.isAttached()) wc.debugger.detach();
  }
}

module.exports = { trustedViewInput, trustedViewEnter };
