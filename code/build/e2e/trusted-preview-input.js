'use strict';

const { randomUUID } = require('node:crypto');
const { expect, test } = require('@playwright/test');

// Route one real pointer sequence through the owning Chromium surface. Check
// both documents' hit regions and ensure that no native page view covers the
// point before dispatching. A returned automation click is not delivery proof.
async function trustedPreviewClick(app, win, preview, control, label, navigation) {
  const shell = win.url();
  await app.evaluate(({ BrowserWindow }, shell) => {
    const owner = BrowserWindow.getAllWindows().find(w => w.webContents.getURL() === shell);
    if (!owner) throw new Error('The exact preview shell is no longer available');
    owner.focus();
    owner.webContents.focus();
  }, shell);
  await expect.poll(() => win.evaluate(() => document.hasFocus()), {
    timeout: 4000, message: 'Native shell focus for ' + label,
  }).toBe(true);
  await control.scrollIntoViewIfNeeded({ timeout: 6000 });
  // A wrapped inline link may have a bounding-box midpoint in empty
  // space. Use visible points inside each rendered line, then verify that
  // both the frame and its parent actually route that same pointer.
  const bounds = async () => {
    const candidates = await control.evaluate(el => {
      const doc = el.ownerDocument, viewport = doc.documentElement;
      return Array.from(el.getClientRects()).flatMap(rect => {
        const left = Math.max(rect.left, 0), right = Math.min(rect.right, viewport.clientWidth);
        const top = Math.max(rect.top, 0), bottom = Math.min(rect.bottom, viewport.clientHeight);
        if (right-left < 2 || bottom-top < 2) return [];
        const x = (left+right)/2, y = (top+bottom)/2;
        return el.contains(doc.elementFromPoint(x,y)) ? [{x,y}] : [];
      });
    });
    return preview.evaluate((frame, candidates) => {
      const box = frame.getBoundingClientRect();
      return candidates.map(p => ({
        x: Math.round(box.left + frame.clientLeft + p.x),
        y: Math.round(box.top + frame.clientTop + p.y),
      })).find(p => document.elementFromPoint(p.x,p.y) === frame) || null;
    }, candidates);
  };
  let stable;
  await expect.poll(async () => {
    const before = await bounds();
    await win.evaluate(() => Promise.race([
      new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      new Promise(resolve => setTimeout(resolve, 250)),
    ]));
    stable = await bounds();
    return before !== null && JSON.stringify(before) === JSON.stringify(stable);
  }, { timeout:4000, message:'Stable preview hit geometry for ' + label }).toBe(true);
  const point = stable;
  const token = navigation ? randomUUID() : null;
  const witnessId = randomUUID();
  const outer = await preview.evaluate((frame, { point: p, token, witnessId }) => {
    window.__dexShellPointerProbe?.controller.abort();
    const controller = new AbortController();
    const witness = window.__dexShellPointerProbe = { id:witnessId, controller, events:[] };
    for (const kind of ['pointerdown','pointerup','click']) {
      document.addEventListener(kind,event => {
        if (witness.events.length >= 8) return;
        witness.events.push({
          kind, targetType:event.target?.tagName,
          onPreview:event.composedPath().includes(frame), trusted:event.isTrusted,
          atPoint:Math.abs(event.clientX-p.x)<=2&&Math.abs(event.clientY-p.y)<=2,
        });
      }, { capture:true, signal:controller.signal });
    }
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
      src: frame.getAttribute('src'), width:Math.round(r.width), height:Math.round(r.height),
    };
  }, { point, token, witnessId });
  let native = null;
  try {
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
    native = await app.evaluate(async ({ BrowserWindow }, { at, shell }) => {
      const owner = BrowserWindow.getAllWindows().find(w => w.webContents.getURL() === shell);
      if (!owner || !owner.isVisible() || !owner.isFocused()) throw new Error('The exact preview shell lost native focus');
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
        return { shellFocused:owner.isFocused(), chromeFocused:wc.isFocused(), transport:'shell Chromium CDP' };
      } finally {
        if (attachedHere && !wc.isDestroyed() && wc.debugger.isAttached()) wc.debugger.detach();
      }
    }, { at:point, shell });
    const expected = {
      url:prior.url, timeOrigin:prior.timeOrigin,
      events:['pointerdown','pointerup','click'].map(kind=>({
        kind, target:expect.any(String), expected:true, trusted:true,
      })),
    };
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
  } catch (error) {
    // Record parent-versus-child reception without resending the click.
    const shellWitness = await win.evaluate(id => {
      const w=window.__dexShellPointerProbe;
      return w?.id===id ? w.events : [];
    },witnessId).catch(()=>[]);
    const childWitness = navigation ? null : await preview.contentFrame().locator('body').evaluate(body => {
      const doc=body.ownerDocument;
      return { events:doc.__dexNativePointerProbe?.events ?? [],
        visible:doc.visibilityState==='visible', focused:doc.hasFocus() };
    },undefined,{timeout:1000}).catch(()=>null);
    await test.info().attach('preview-pointer-failure', { contentType:'application/json', body:JSON.stringify({
      label, stable, frame:{width:outer.width,height:outer.height,hit:outer.hit}, native, shellWitness, childWitness,
    }) }).catch(()=>{});
    if (process.env.DEX_E2E_DESKTOP_PIXELS === '1') {
      await win.screenshot({timeout:1700,path:test.info().outputPath('appearance-preview-pointer-failure.png')}).catch(()=>{});
    }
    throw error;
  } finally {
    if (token) {
      await win.evaluate(id => {
        const probe=window.__dexNativeNavProbe;
        if (probe?.token === id) { probe.controller.abort(); delete window.__dexNativeNavProbe; }
      },token).catch(()=>{});
    } else {
      await preview.contentFrame().locator('body').evaluate(el=>el.ownerDocument.__dexNativePointerProbe?.controller.abort(),undefined,{timeout:1000}).catch(()=>{});
    }
    await win.evaluate(id => {
      const w=window.__dexShellPointerProbe;
      if(w?.id===id){w.controller.abort();delete window.__dexShellPointerProbe;}
    },witnessId).catch(()=>{});
  }
}

module.exports = { trustedPreviewClick };
