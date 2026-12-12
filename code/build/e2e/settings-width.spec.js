'use strict';

const { test, expect } = require('@playwright/test');
const fs = require('node:fs/promises');
const { launchDexerion } = require('./app');

const geometry = `(() => {
  const root = document.documentElement;
  const page = document.querySelector('.settings-workbench');
  const card = document.getElementById('appearance');
  const nav = document.querySelector('.settings-index');
  const { paddingLeft, paddingRight } = getComputedStyle(page);
  const body = document.body.getBoundingClientRect();
  return {
    level: root.dataset.uiZoom, theme: root.dataset.theme, zoom: Number(getComputedStyle(root).zoom),
    viewport: innerWidth, bodyLeft: body.left, bodyRight: body.right,
    pageLeft: page.getBoundingClientRect().left, pageRight: page.getBoundingClientRect().right,
    cardLeft: card.getBoundingClientRect().left, cardRight: card.getBoundingClientRect().right,
    navRight: nav.getBoundingClientRect().right, navOpen: nav.querySelector('details').open,
    cardVisible: card.getClientRects().length > 0,
    gutterStart: parseFloat(paddingLeft), gutterEnd: parseFloat(paddingRight),
    overflow: root.scrollWidth - root.clientWidth,
  };
})()`;

test('Settings fills its existing tab surface at compact and wide sizes without viewport zoom', async ({}, info) => {
  let run, owner;
  try {
    run = await launchDexerion({ attempts:1, chromiumSandbox:true });
    const { app, win } = run;
    owner = await app.browserWindow(win);
    const ownerId = await owner.evaluate(w => w.id);
    expect(await win.evaluate(() => window.DexSidebarRailSettings.apply({ railMode:'compact', railAnimate:false }))).toBe(true);
    await win.evaluate(() => window.dexerion.invoke('dex:new-tab', 'dexerion://settings#appearance', false));
    const read = source => app.evaluate(({ BrowserWindow }, [ownerId, source]) => {
      const w = BrowserWindow.fromId(ownerId);
      const visible = w?.contentView.children.find(view => view.getVisible() &&
        /^dexerion:\/\/settings(?:[/?#]|$)/.test(view.webContents?.getURL() || ''));
      return visible?.webContents.executeJavaScript(source) ?? null;
    }, [ownerId, source]);
    const results = [];
    for (const [level, theme] of [[0, 'dark'], [5, 'dark'], [10, 'light']]) {
      await expect.poll(() => read('typeof window.dexerion?.invoke')).toBe('function');
      expect((await read(`window.dexerion.invoke('dex:settings-save', ${JSON.stringify({ uiZoom:level, theme })})`)).uiZoom).toBe(level);
      // Fixed content sizes exercise the single column and the wide section index.
      // Both rail and window framing are intentionally left alone.
      for (const [windowWidth, minViewport, maxViewport] of [[710, 480, 910], [1010, 921, 979], [1540, 1110, 1540]]) {
        await owner.evaluate((w, width) => w.setContentSize(width, 820), windowWidth);
        let m;
        await expect.poll(async () => {
          m = await read(geometry);
          return Boolean(m?.cardVisible && m.level === String(level) && m.theme === theme &&
            m.viewport >= minViewport && m.viewport <= maxViewport && m.navOpen === (m.viewport >= 980));
        }).toBe(true);
        expect(m.zoom).toBe(1);
        expect(m.overflow).toBe(0);
        expect(m.gutterEnd).toBeGreaterThan(0);
        expect(m.pageLeft).toBeCloseTo(m.bodyLeft, 0);
        expect(m.pageRight).toBeCloseTo(m.bodyRight, 0);
        expect(m.cardRight).toBeCloseTo(m.pageRight - m.gutterEnd, 0);
        if (m.viewport >= 980) expect(m.cardLeft).toBeGreaterThan(m.navRight);
        else expect(m.cardLeft).toBeCloseTo(m.pageLeft + m.gutterStart, 0);
        results.push({ windowWidth, ...m });
      }
    }
    await info.attach('settings-width-geometry', { body:JSON.stringify(results), contentType:'application/json' });
  } finally {
    if (owner) await owner.dispose().catch(() => {});
    try { if (run) await run.app.close(); }
    finally { if (run) await fs.rm(run.profile, { recursive:true, force:true, maxRetries:4, retryDelay:75 }); }
  }
});
