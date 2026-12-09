'use strict';
const { test, expect } = require('@playwright/test');
const { launchDexerion } = require('./app');
const fs = require('node:fs/promises');
const http = require('node:http');

test('Snip freezes the whole browser surface and captures its address bar, rail, Dexi and tab', async ({}, info) => {
  const server = http.createServer((_req, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.end('<title>Test Snip Surface</title><body style="margin:0;background:#2459d1;height:220vh"><button style="margin:12px" onclick="window.hit=(window.hit||0)+1">Test click</button></body>');
  });
  let run, phase = 'initial setup';
  try {
    await new Promise((resolve,reject) => server.once('error',reject).listen(0,'127.0.0.1',resolve));
    const url = 'http://127.0.0.1:' + server.address().port + '/frame';
    run = await launchDexerion({ attempts: 1 });
    const { win, app } = run;
    const rpc = (channel, ...args) => win.evaluate(([k,a]) => window.dexerion.invoke(k,...a),[channel,args]);
    await rpc('dex:new-tab', url, false);
    await rpc('dex:ai-open');
    await expect(win.locator('#ai-sidebar')).toBeVisible();
    await expect.poll(() => app.evaluate(({webContents}, url) =>
      webContents.getAllWebContents().some(w => !w.isDestroyed() && w.getURL() === url && !w.isLoadingMainFrame()),url)).toBe(true);
    // Distinct synthetic colors make it impossible to pass by returning only
    // a page capture or by composing a full-size but empty/incorrect shell.
    const markers = await win.evaluate(() => {
      const out = {};
      for (const [key, selector, rgb] of [
        ['address','#toolbar','211,33,67'], ['rail','#tabstrip','119,54,199'], ['dexi','#ai-sidebar','33,174,90'],
      ]) {
        const box = document.querySelector(selector).getBoundingClientRect();
        const x = Math.round(box.left + box.width / 2);
        const y = Math.round(box.top + box.height / 2);
        const marker = document.createElement('div');
        marker.style.cssText = 'position:fixed;z-index:2147483000;pointer-events:none;width:12px;height:12px;left:'+ (x-6)+'px;top:'+(y-6)+'px;background:rgb('+rgb+')';
        document.body.appendChild(marker);
        out[key] = { x, y, rgb:rgb.split(',').map(Number) };
      }
      return out;
    });
    const original = await rpc('dex:get-state');
    const snip = (code, input) => app.evaluate(async ({webContents}, { code, input }) => {
      const wc = webContents.getAllWebContents().find(w => !w.isDestroyed() && /[\\/]snip\.html$/.test(w.getURL()));
      if (!wc) return null;
      if (input) {
        wc.focus();
        for (const event of input) { if (!wc.isDestroyed()) wc.sendInputEvent(event); }
      }
      return code && !wc.isDestroyed() ? wc.executeJavaScript(code).catch(() => null) : null;
    },{code,input});
    const structure = () => app.evaluate(({BrowserWindow}, url) => {
      const w = BrowserWindow.getAllWindows().find(w => /[\\/]shell\.html/.test(w.webContents.getURL()));
      const v = w.contentView.children.at(-1);
      const page = w.contentView.children.find(v => v.webContents?.getURL() === url);
      const b = w.getContentBounds();
      return { bounds: v?.getBounds(), topUrl: v?.webContents?.getURL(), page: page?.getBounds(),
        width:b.width,height:b.height };
    },url);
    await win.locator('#snip-btn').click();
    await expect.poll(() => win.evaluate(() => document.body.inert)).toBe(true);
    await expect.poll(() => snip('!document.querySelector("#window-shot").disabled')).toBe(true);
    const snap = await structure();
    expect(snap.topUrl).toMatch(/snip\.html$/);
    expect(snap.bounds).toEqual({ x:0, y:0, width:snap.width, height:snap.height });
    expect(snap.page.width).toBeGreaterThan(40);
    const probes = Object.values(markers).concat({
      x: snap.page.x + 100, y:snap.page.y + 100, rgb:[36,89,209],
    });
    const sampleScript = (id, points) => '(async()=>{const im=document.getElementById('+JSON.stringify(id)+');await im.decode();const cv=document.createElement("canvas");cv.width=im.naturalWidth;cv.height=im.naturalHeight;const cx=cv.getContext("2d");cx.drawImage(im,0,0);return '+JSON.stringify(points)+'.map(p=>Array.from(cx.getImageData(Math.round(p.x*im.naturalWidth/innerWidth),Math.round(p.y*im.naturalHeight/innerHeight),1,1).data).slice(0,3));})()';
    expect(await snip(sampleScript('frozen',probes))).toEqual(probes.map(p => p.rgb));
    // Try addressing non-Snip input directly in the automation as an extra
    // check alongside the full native overlay geometry and input focus.
    const pageAttempt = () => app.evaluate(async ({webContents}, url) => {
      const page = webContents.getAllWebContents().find(w => w.getURL() === url);
      page.focus();
      for (const type of ['mouseDown','mouseUp']) page.sendInputEvent({type,x:35,y:20,button:'left',clickCount:1});
      return page.executeJavaScript('window.hit || 0');
    },url);
    expect(await pageAttempt()).toBe(0);
    const modifier = process.platform === 'darwin' ? 'meta' : 'control';
    await snip(null, [{type:'keyDown',keyCode:'T',modifiers:[modifier]},{type:'keyUp',keyCode:'T',modifiers:[modifier]}]);
    const still = await rpc('dex:get-state');
    expect(still.tabs.map(t => t.id)).toEqual(original.tabs.map(t => t.id));
    expect(still.active).toBe(original.active);
    expect(still.aiOpen).toBe(true);
    // A real drag begins on the captured address bar, not the page. Crop
    // contains the rails and the address marker, and doesn't include controls.
    const address = markers.address;
    await snip(null, [
      {type:'mouseDown',x:markers.rail.x-10,y:address.y-8,button:'left',clickCount:1},
      {type:'mouseMove',x:address.x+10,y:markers.rail.y+12},
      {type:'mouseUp',x:address.x+10,y:markers.rail.y+12,button:'left',clickCount:1},
    ]);
    await expect.poll(() => snip('!document.querySelector("#actions").hidden')).toBe(true);
    await snip('document.querySelector("#a-prev").click(); true');
    await expect.poll(() => snip('document.querySelector("#pv-img").naturalWidth')).toBeGreaterThan(30);
    await snip('document.querySelector("#pv-retake").click(); document.querySelector("#window-shot").click(); true');
    expect(await snip(sampleScript('pv-img',probes))).toEqual(probes.map(p => p.rgb));
    const data = await snip('document.querySelector("#pv-img").src');
    await fs.writeFile(info.outputPath('appearance-snip-whole-window.png'), Buffer.from(data.split(',')[1],'base64'));
    phase = 'dismiss whole-window preview with Escape';
    await snip(null,[{type:'keyDown',keyCode:'Escape'}]);
    await expect.poll(() => win.evaluate(() => document.body.inert)).toBe(false);
    await expect(win.locator('#snip-btn')).toHaveAttribute('aria-expanded','false');
    expect(await pageAttempt()).toBe(1);
    // Keep the separate page-only, scrolling capture action.
    phase = 'capture the scrolling page as a separate image';
    await win.locator('#snip-btn').click();
    await expect.poll(() => snip('!document.querySelector("#window-shot").disabled')).toBe(true);
    await snip('document.querySelector("[data-mode=full]").click(); true');
    await expect.poll(() => snip('document.getElementById("pv-img").naturalHeight')).toBeGreaterThan(snap.height);
    phase = 'close the full-page overlay';
    // Do not await evaluation in a native view which is destroyed by that
    // exact click. Observe its removal from the surviving shell instead.
    await snip('document.getElementById("pv-close").click(); setTimeout(() => document.getElementById("close").click(), 40); true');
    await expect.poll(() => win.evaluate(() => document.body.inert)).toBe(false);
    phase = 'all assertions passed';
  } finally {
    console.log('[snip-window-test] ' + phase);
    try {
      if (run) { await run.app.close(); await fs.rm(run.profile,{force:true,recursive:true,maxRetries:5}); }
    } finally {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
  }
});
