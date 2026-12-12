'use strict';

const { test, expect } = require('@playwright/test');
const fs = require('node:fs/promises');
const { launchDexerion } = require('./app');

// Use a disposable profile and exercise the rendered New Tab at real native
// window sizes. The reported fold is measured with the installed font and CSS.
test('New Tab anchors the search midpoint while Sizing adjusts elements and keeps a three-task fold', async ({}, info) => {
  let run, owner;
  try {
    run = await launchDexerion({ attempts: 1, chromiumSandbox: true });
    const { app, win } = run;
    owner = await app.browserWindow(win);
    const id = await owner.evaluate(w => w.id);
    const rpc = (key, ...args) => win.evaluate(([key, args]) => window.dexerion.invoke(key, ...args), [key, args]);
    const setSize = (width, height) => owner.evaluate((w, [width, height]) => w.setContentSize(width, height), [width, height]);
    const measure = (capture = false) => app.evaluate(async ({ BrowserWindow }, [id, capture]) => {
      const w = BrowserWindow.fromId(id);
      const view = w?.contentView.children.find(v => v.getVisible() && v.webContents?.getURL() === 'dexerion://newtab');
      if (!view) return null;
      if (capture) return (await view.webContents.capturePage()).toPNG().toString('base64');
      return view.webContents.executeJavaScript(`(async () => {
        await document.fonts.ready;
        const node = selector => document.querySelector(selector), rect = el => el.getBoundingClientRect();
        const [quote,title,search,taskPanel,list,crest] = ['.daylight','.mark h1','#q','#tasks-panel','#tasks-nt','.crest'].map(node);
        const [q,b,s,t,l,c] = [quote,title,search,taskPanel,list,crest].map(rect);
        const rows = [...list.querySelectorAll('.tk-todo')];
        const styles = selector => getComputedStyle(node(selector));
        return { level: document.documentElement.dataset.uiZoom, theme: document.documentElement.dataset.theme,
          zoom:Number(getComputedStyle(document.documentElement).zoom), width:document.documentElement.clientWidth,
          height:innerHeight, scrollWidth:document.documentElement.scrollWidth,
          quoteFamily:styles('#quote').fontFamily, clockSize:parseFloat(styles('.clockline').fontSize),
          tasksWidth:t.width, searchFontSize:parseFloat(styles('#q').fontSize),
          quoteText: node('#quote').textContent, quoteLeft:q.left, quoteBottom:q.bottom, crestTop:c.top,
          quoteGap:parseFloat(getComputedStyle(quote).marginBottom),
          markCenter:b.left+b.width/2, crestSize:c.width, searchWidth:s.width,
          searchCenter:s.left+s.width/2, searchY:s.top+s.height/2, searchHeight:s.height, tasksTop:t.top, searchBottom:s.bottom,
          searchHit:document.elementFromPoint(s.x+s.width/2,s.y+s.height/2)===search,
          order:rows.map(row=>row.querySelector('b').textContent), rowSize:rows[0]?rect(rows[0]).height:0,
          fold:rows.filter(row=>rect(row).bottom<=l.bottom+.25).length, fourthBelow:rows[3]?rect(rows[3]).top>l.bottom:false,
          scrollable:list.scrollHeight>list.clientHeight, scrollTop:list.scrollTop };
      })()`);
    }, [id, capture]);
    const commitSizing = (level, theme) => app.evaluate(({ webContents }, [level, theme]) => {
      const wc = webContents.getAllWebContents().find(w => !w.isDestroyed() && /^dexerion:\/\/settings(?:[/?#]|$)/.test(w.getURL()));
      return wc?.executeJavaScript('window.dexerion.invoke("dex:settings-save", ' + JSON.stringify({ uiZoom: level, theme }) + ')');
    }, [level, theme]);
    const focusLast = () => app.evaluate(async ({ BrowserWindow }, id) => {
      const w = BrowserWindow.fromId(id);
      const view = w?.contentView.children.find(v => v.getVisible() && v.webContents?.getURL() === 'dexerion://newtab');
      return view?.webContents.executeJavaScript(`(() => {
        document.querySelector('#tasks-nt .tk-todo:last-child .tk-box').focus();
        return document.activeElement.getAttribute('aria-label');
      })()`);
    }, id);
    await setSize(1230, 860);
    const settings = await rpc('dex:new-tab', 'dexerion://settings#appearance', false);
    const newTab = await rpc('dex:new-tab', 'dexerion://newtab', false);
    for (const [title, date, priority, notes] of [
      ['Later urgent', '2041-01-02', 'high', 'A later task'],
      ['Same-day low', '2041-01-01', 'low', ''],
      ['Same-day medium', '2041-01-01', 'medium', 'Remember the green notebook'],
      ['Same-day urgent', '2041-01-01', 'high', ''],
      ['Even later', '2041-01-03', 'low', ''],
    ]) await rpc('dex:tasks-add', { title, date, priority, notes });
    const order = ['Same-day urgent', 'Same-day medium', 'Same-day low', 'Later urgent', 'Even later'];
    const receipts = [];
    async function check(level, theme, desktop) {
      await rpc('dex:activate-tab', settings);
      await expect.poll(async () => (await commitSizing(level,theme))?.uiZoom).toBe(level);
      await rpc('dex:activate-tab', newTab);
      let state;
      await expect.poll(async () => {
        state = await measure();
        return state && { level:state.level, theme:state.theme, order:state.order, fold:state.fold, hit:state.searchHit, fourthBelow:state.fourthBelow, scrollable:state.scrollable };
      }).toEqual({ level:String(level), theme, order, fold:3, hit:true, fourthBelow:true, scrollable:true });
      expect(state.zoom).toBe(1);
      expect(state.width).toBe(state.scrollWidth);
      expect(state.quoteLeft).toBeGreaterThanOrEqual(0);
      expect(state.quoteLeft).toBeLessThanOrEqual(25);
      expect(state.quoteText).toBeTruthy();
      expect(state.quoteFamily).toMatch(/Segoe Script.*Apple Chancery.*Z003.*cursive/);
      expect(state.quoteBottom).toBeLessThan(state.crestTop);
      expect(state.tasksTop).toBeGreaterThan(state.searchBottom);
      expect(state.fourthBelow).toBe(true);
      expect(state.scrollable).toBe(true);
      for (const center of [state.markCenter, state.searchCenter])
        expect(Math.abs(center - state.width / 2)).toBeLessThanOrEqual(1);
      // A long daily quote at large Sizing can push down a row even on a
      // desktop. Otherwise the search, not the wordmark, is the y anchor.
      const unobstructedMid = state.height / 2;
      const quoteLimitedMid = state.quoteBottom + state.quoteGap + state.searchY - state.crestTop;
      if (desktop) expect(Math.abs(state.searchY - Math.max(unobstructedMid, quoteLimitedMid))).toBeLessThanOrEqual(2);
      else expect(state.searchBottom).toBeLessThanOrEqual(state.height);
      receipts.push(state);
      return state;
    }
    const min = await check(0, 'dark', true);
    const normal = await check(5, 'dark', true);
    expect(normal.crestSize).toBeCloseTo(87.5, 1);
    expect(normal.clockSize).toBeCloseTo(23.625, 1);
    expect(normal.searchHeight).toBeCloseTo(75, 1);
    expect(normal.searchFontSize).toBeCloseTo(20.25, 1);
    expect(normal.tasksWidth).toBeCloseTo(691, 1);
    expect(Math.abs(normal.searchWidth - Math.min(691 * 1.25, normal.width - 48))).toBeLessThanOrEqual(1);
    const max = await check(10, 'light', true);
    for (const key of ['crestSize', 'clockSize', 'searchHeight', 'searchWidth', 'rowSize']) {
      expect(normal[key], key).toBeGreaterThan(min[key]);
      expect(max[key], key).toBeGreaterThan(normal[key]);
    }
    const image = await measure(true);
    if (image) await info.attach('sizing-10-light', { body: Buffer.from(image,'base64'), contentType:'image/png' });
    await setSize(570, 420);
    await check(10, 'dark', false);
    expect(await focusLast()).toBe('Mark done: Even later');
    await expect.poll(async () => (await measure())?.scrollTop ?? 0).toBeGreaterThan(0);
    await info.attach('newtab-sizing-bounds', { body: JSON.stringify(receipts), contentType: 'application/json' });
  } finally {
    if (owner) await owner.dispose().catch(() => {});
    try { if (run) await run.app.close(); }
    finally { if (run) await fs.rm(run.profile, { recursive:true, force:true, maxRetries:4, retryDelay:75 }); }
  }
});
