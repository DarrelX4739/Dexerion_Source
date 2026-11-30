'use strict';

const { randomUUID } = require('node:crypto');
const { expect } = require('@playwright/test');

// Route one real pointer sequence through the owning Chromium surface. Check
// both documents' hit regions and ensure that no native page view covers the
// point before dispatching. A returned automation click is not delivery proof.
async function trustedPreviewClick(app, win, preview, control, label, navigation) {
  await app.evaluate(({ BrowserWindow }) => {
    const owner = BrowserWindow.getAllWindows()[0];
    owner.focus();
    owner.webContents.focus();
  });
  await expect.poll(() => win.evaluate(() => document.hasFocus()), {
    timeout: 4000, message: 'Native shell focus for ' + label,
  }).toBe(true);
  await control.scrollIntoViewIfNeeded({ timeout: 6000 });
  const box = await control.boundingBox({ timeout: 6000 });
  if (!box || box.width < 2 || box.height < 2) throw new Error(label + ' has no visible box');
  const point = { x: Math.floor(box.x + box.width / 2), y: Math.floor(box.y + box.height / 2) };
  const token = navigation ? randomUUID() : null;
  const outer = await preview.evaluate((frame, { point: p, token }) => {
    const r = frame.getBoundingClientRect();
    if (token) {
      // The source will retire on navigation. Keep its trusted event witness
      // in the parent and bind messages to this exact browsing context.
      window.__dexNativeNavProbe?.controller.abort();
      const controller = new AbortController();
      const probe = window.__dexNativeNavProbe = { token, controller, result: null };
      window.addEventListener('message', event => {
        if (event.source === frame.contentWindow && event.data?.fixturePointerToken === token) {
          probe.result = event.data.result;
        }
      }, { signal:controller.signal });
    }
    return {
      hit: document.elementFromPoint(p.x,p.y) === frame,
      x: p.x-r.left-frame.clientLeft, y: p.y-r.top-frame.clientTop,
      src: frame.getAttribute('src'),
    };
  }, { point, token });
  if (!outer.hit) throw new Error('The shell covers the preview pointer for ' + label + ': ' + JSON.stringify(outer));
  const prior = await control.evaluate((el, { outer:p, token }) => {
    const doc = el.ownerDocument;
    if (!el.contains(doc.elementFromPoint(p.x,p.y))) throw new Error('The site control is outside its frame hit region.');
    doc.__dexNativePointerProbe?.controller.abort();
    const controller = new AbortController();
    const probe = doc.__dexNativePointerProbe = { controller, events:[] };
    const source = { url:doc.URL.split('#')[0], timeOrigin:doc.defaultView.performance.timeOrigin };
    for (const kind of ['pointerdown','pointerup','click']) {
      doc.addEventListener(kind,event => {
        probe.events.push({
          kind, target:event.target.id || event.target.tagName,
          expected:event.composedPath().includes(el), trusted:event.isTrusted,
        });
        if (token && kind === 'click') {
          doc.defaultView.parent.postMessage({ fixturePointerToken:token, result:{...source,events:probe.events} }, '*');
        }
      }, {capture:true,signal:controller.signal});
    }
    return { ...source, href: token ? el.href || null : null };
  }, {outer,token});
  const initial = new URL(outer.src);
  const from = new URL(prior.url);
  expect(from.protocol).toBe('dexsite:');
  expect(from.host).toBe(initial.host);
  if (navigation) {
    expect(from.pathname).toBe(navigation.from);
    const link = new URL(prior.href);
    expect([link.protocol,link.host,link.pathname]).toEqual([from.protocol,from.host,navigation.to]);
  } else {
    expect(prior.url).toBe(outer.src.split('#')[0]);
  }
  await app.evaluate(async ({ BrowserWindow }, at) => {
    const owner = BrowserWindow.getAllWindows()[0];
    const covered = owner.contentView.children.find(view => {
      if (!view.getVisible() || view.webContents === owner.webContents) return false;
      const {x,y,width,height} = view.getBounds();
      return at.x>=x && at.x<x+width && at.y>=y && at.y<y+height;
    });
    if (covered) throw new Error('Another native view covers the pointer: ' + JSON.stringify(covered.getBounds()));
    // Chromium must route through the compositor: Electron's sendInputEvent
    // targets the outer IFRAME element without entering the cross-origin
    // renderer. Use shell CSS coordinates and never replay a rejected click.
    const wc = owner.webContents;
    const attachedHere = !wc.debugger.isAttached();
    if (attachedHere) wc.debugger.attach('1.3');
    try {
      await wc.debugger.sendCommand('Input.dispatchMouseEvent', {type:'mouseMoved',...at});
      await wc.debugger.sendCommand('Input.dispatchMouseEvent', {type:'mousePressed',...at,button:'left',buttons:1,clickCount:1});
      await wc.debugger.sendCommand('Input.dispatchMouseEvent', {type:'mouseReleased',...at,button:'left',buttons:0,clickCount:1});
    } finally {
      if (attachedHere && !wc.isDestroyed() && wc.debugger.isAttached()) wc.debugger.detach();
    }
  }, point);
  const expected = {
    url:prior.url, timeOrigin:prior.timeOrigin,
    events:['pointerdown','pointerup','click'].map(kind=>({
      kind, target:expect.any(String), expected:true, trusted:true,
    })),
  };
  try {
    if (navigation) {
      await expect.poll(() => win.evaluate(id => {
        const probe=window.__dexNativeNavProbe;
        return probe?.token === id ? probe.result : null;
      },token), {timeout:4000,message:'Trusted pointer acknowledgement for '+label}).toEqual(expected);
      await expect.poll(async () => {
        try {
          return await preview.contentFrame().locator('body').evaluate(body => {
            const url=new URL(body.ownerDocument.URL);
            return {scheme:url.protocol,host:url.host,path:url.pathname};
          }, undefined, {timeout:1500});
        } catch (error) {
          // Losing the source context during commit is expected. No input is
          // replayed, and the original artifact still has to reach the exact
          // new path and render the expected content.
          if (error?.name === 'TimeoutError' || /execution context was destroyed|frame was detached|navigation/i.test(String(error?.message))) return null;
          throw error;
        }
      }, {timeout:30000,message:'Generated destination for '+label}).toEqual({
        scheme:'dexsite:',host:from.host,path:navigation.to,
      });
    } else {
      // Remove may detach its own node, so inspect the surviving document.
      await expect.poll(() => preview.contentFrame().locator('body').evaluate(body => {
        const doc=body.ownerDocument;
        return {url:doc.URL.split('#')[0],timeOrigin:doc.defaultView.performance.timeOrigin,events:doc.__dexNativePointerProbe?.events || []};
      }), {timeout:4000,message:'Trusted pointer acknowledgement for '+label}).toEqual(expected);
    }
  } finally {
    if (token) {
      await win.evaluate(id => {
        const probe=window.__dexNativeNavProbe;
        if (probe?.token === id) { probe.controller.abort(); delete window.__dexNativeNavProbe; }
      },token).catch(()=>{});
    } else {
      await preview.contentFrame().locator('body').evaluate(el=>el.ownerDocument.__dexNativePointerProbe?.controller.abort(),undefined,{timeout:1000}).catch(()=>{});
    }
  }
}

module.exports = { trustedPreviewClick };
