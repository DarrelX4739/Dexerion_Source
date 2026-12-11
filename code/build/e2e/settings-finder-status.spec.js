'use strict';

const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launchDexerion } = require('./app');
const { readSearchStatusAX } = require('./search-status-ax');

const subtitleContrast = `(() => {
  const subtitle = document.querySelector('.settings-subtitle');
  if (!subtitle?.getClientRects().length) return null;
  const layers = [];
  for (let node = subtitle; node; node = node.parentElement) layers.unshift(getComputedStyle(node));
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext('2d', { willReadFrequently:true });
  // Resolve the actual flat background through the transparent ancestors.
  for (const layer of layers) {
    if (layer.backgroundImage !== 'none' || Number(layer.opacity) !== 1) return null;
    ctx.fillStyle = layer.backgroundColor;
    ctx.fillRect(0, 0, 1, 1);
  }
  const bg = ctx.getImageData(0, 0, 1, 1).data;
  if (bg[3] !== 255) return null;
  ctx.fillStyle = layers.at(-1).color;
  ctx.fillRect(0, 0, 1, 1);
  const fg = ctx.getImageData(0, 0, 1, 1).data;
  const linear = byte => {
    const c = byte / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const light = ([r, g, b]) => .2126 * linear(r) + .7152 * linear(g) + .0722 * linear(b);
  const [a, b] = [light(fg), light(bg)].sort((x, y) => x - y);
  return (b + .05) / (a + .05);
})()`;

for (const theme of ['dark', 'light']) {
  test(`Settings Finder keeps its status registered before keyboard searches in ${theme} mode`, async ({}, info) => {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'dex-finder-ax-'));
    const url = 'dexerion://settings';
    const selector = '#settings-search-status';
    fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({
      theme, onboardingDecision:'finished', restoreSession:false, welcomeDaily:false,
    }));
    let run;
    try {
      run = await launchDexerion({ profile, attempts:2 });
      await run.win.evaluate(url => window.dexerion.invoke('dex:new-tab', url, false), url);
      const read = source => run.app.evaluate(({ webContents }, [url, source]) =>
        webContents.getAllWebContents().find(wc => wc.getURL().split('#')[0] === url)?.executeJavaScript(source) ?? null, [url, source]);
      const key = keyCode => run.app.evaluate(({ webContents }, [url,keyCode]) => {
        const wc = webContents.getAllWebContents().find(wc => wc.getURL().split('#')[0] === url);
        wc.sendInputEvent({ type:'keyDown', keyCode });
        wc.sendInputEvent({ type:'keyUp', keyCode });
      }, [url,keyCode]);
      const type = value => run.app.evaluate(({ webContents }, [url,value]) =>
        webContents.getAllWebContents().find(wc => wc.getURL() === url).insertText(value), [url,value]);
      const focusQuery = () => expect.poll(() => read(`[document.activeElement.id,document.hasFocus()]`)).toEqual(['settings-query', true]);
      const status = text => expect.poll(async () => readSearchStatusAX(run, await read('location.href'), selector)).toEqual({
        live:'polite', atomic:true, text,
      });
      const noResults = 'No settings match. Try a different search.';
      const frame = async (widthName, state, expected) => {
        if (process.env.DEX_E2E_DESKTOP_PIXELS !== '1') return;
        const png = await run.app.evaluate(async ({ webContents }, [url,selector,expected]) => {
          const wc = webContents.getAllWebContents().find(wc => wc.getURL() === url);
          const source = `Promise.race([new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))),
            new Promise(r=>setTimeout(r,200))]).then(()=>document.querySelector(${JSON.stringify(selector)}).textContent)`;
          if (await wc.executeJavaScript(source) !== expected) return null;
          let timer;
          const image = await Promise.race([wc.capturePage(), new Promise(r => { timer = setTimeout(r, 2000); })])
            .finally(() => clearTimeout(timer));
          return image && await wc.executeJavaScript(source) === expected ? image.toPNG().toString('base64') : null;
        }, [url,selector,expected]).catch(error => {
          if (process.platform === 'linux' && String(error).includes('UnknownVizError')) return null;
          throw error;
        });
        if (!png) {
          info.annotations.push({ type:'appearance-unverified', description:`Finder ${widthName} ${state}: no comparable frame` });
          return;
        }
        const output = info.outputPath(`appearance-settings-finder-${theme}-${widthName}-${state}.png`);
        fs.mkdirSync(path.dirname(output), { recursive:true });
        fs.writeFileSync(output, Buffer.from(png,'base64'));
      };
      await expect.poll(() => read(`document.documentElement.dataset.theme`)).toBe(theme);
      for (const [widthName, width] of [['compact',780], ['wide',1320]]) {
        await expect.poll(async () => {
          await run.app.evaluate(({ BrowserWindow, webContents }, [shell,url,width]) => {
            const owner = BrowserWindow.getAllWindows().find(w => w.webContents.getURL() === shell);
            if (!owner) return;
            if (owner.isMinimized()) owner.restore();
            if (owner.isMaximized()) owner.unmaximize();
            if (!owner.isVisible()) owner.show();
            if (!owner.isFocused()) owner.focus();
            owner.setSize(width,720);
            webContents.getAllWebContents().find(wc => wc.getURL() === url)?.focus();
          }, [run.win.url(),url,width]);
          return read(`document.hasFocus()&&matchMedia('(min-width:980px)').matches===${widthName==='wide'}`);
        }).toBe(true);
        await expect.poll(() => read(subtitleContrast), {
          message:`Settings subtitle contrast in ${theme} ${widthName}`,
        }).toBeGreaterThanOrEqual(4.5);
        await read(`document.getElementById('settings-query').focus()`);
        await focusQuery();
        await status('');
        const geometry = `(() => {
          const form=document.getElementById('settings-find'),field=document.getElementById('settings-query');
          const node=document.getElementById('settings-search-status');
          return {form:form.getBoundingClientRect().height,field:field.getBoundingClientRect().height,
            status:getComputedStyle(node).position};
        })()`;
        const idle = await read(geometry);
        expect(idle.status).toBe('absolute');
        expect(idle.form).toBeCloseTo(idle.field,1);
        await frame(widthName,'idle','');
        await type('zzqx first missing');
        await status(noResults);
        await focusQuery();
        const shown = await read(geometry);
        expect(shown.status).toBe('static');
        expect(shown.form).toBeGreaterThan(idle.form);
        await frame(widthName,'no-results',noResults);
        await key('Escape');
        await status('');
        await focusQuery();
        expect(await read(geometry)).toEqual(idle);

        await type('memory saver');
        await status('1 matching section');
        await focusQuery();
        await expect.poll(() => read(`document.querySelector('.settings-links a[aria-current=page]').hash`)).toBe('#performance');
        await key('Tab');
        await expect.poll(() => read(`document.activeElement.id`)).toBe('settings-search-clear');
        await key('Space');
        await status('');
        await focusQuery();
        await type('zzqx second missing');
        await status(noResults);
        await focusQuery();
        await key('Escape');
        await status('');
        await focusQuery();
        // Match both the ordinary search engine and Default browser without
        // relying on a provider setting or retired standalone AI Search.
        await type('default');
        await expect.poll(() => read(`[...document.querySelectorAll(
          '.settings-links a:not([hidden])'
        )].map(link => link.hash)`)).toEqual(expect.arrayContaining(['#search', '#default-browser']));
        await expect.poll(() => read(`document.querySelector('.settings-index details').open`)).toBe(true);
        const matchCount = await read(`document.querySelectorAll('.settings-links a:not([hidden])').length`);
        await status(matchCount + ' matching sections');
        await key('Enter');
        await expect.poll(() => read(`[document.activeElement.tagName,location.hash]`)).toEqual(['H3','#search']);
        await read(`document.getElementById('settings-query').focus()`);
        await key('Escape');
        await status('');
        await focusQuery();
        await expect.poll(() => read(`document.querySelector('.settings-index details').open`)).toBe(widthName==='wide');
        await read(`history.replaceState(null, '', location.href.split('#')[0])`);
      }
    } finally {
      try { if (run) await run.app.close(); }
      finally { fs.rmSync(profile, { recursive:true, force:true, maxRetries:5, retryDelay:200 }); }
    }
  });
}
