'use strict';
const {test, expect} = require('@playwright/test');
const fs = require('node:fs/promises');
const http = require('node:http');
const {once} = require('node:events');
const {launchDexerion} = require('./app');
const {clickOption} = require('./options-menu-fixture');

test('sidebar stars, live pins and optional toolbar retain bookmarks without a New Tab shelf', async () => {
  const visits = [];
  const server = http.createServer((req,res) => {
    const number = /^\/star-(\d)$/.exec(req.url)?.[1];
    if (number) visits.push(number);
    res.writeHead(200, {'Content-Type':'text/html','Cache-Control':'no-store'});
    res.end('<!doctype html><title>Star fixture '+(number || 'other')+'</title><p>Local fixture</p>');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  let run;
  try {
    run = await launchDexerion({chromiumSandbox:true, attempts:2});
    const {win,app} = run;
    const invoke = (channel,...args) => win.evaluate(([name,args]) => window.dexerion.invoke(name,...args),[channel,args]);
    const state = () => invoke('dex:get-state');
    const pinGrid = win.locator('#rail-pins');
    const toolbar = win.locator('#bookmarkbar');
    await expect(win.locator('#bookmark-btn')).toHaveCount(0);
    const toggleBookmark = async () => {
      await win.locator('#menu-btn').click();
      await expect(win.locator('#menu-btn')).toHaveAttribute('aria-expanded','true');
      await expect.poll(()=>clickOption(app,'bookmark')).toBe(true);
      await expect(win.locator('#menu-btn')).toHaveAttribute('aria-expanded','false');
    };
    const hasBookmark = async url => Object.values((await state()).bookmarks.roots).flat().some(b=>b.url===url);
    const realRows = pinGrid.locator('.tab.pinned');
    const shortcuts = pinGrid.locator('.starred-shortcut');
    const hasNewTabShelf = url => app.evaluate(({webContents},url) => {
      const page = webContents.getAllWebContents().find(w => w.getURL() === url);
      return page?.executeJavaScript('!!document.querySelector("#starred, #starred-title")') ?? null;
    },url);
    const webUrl = n => base + '/star-' + n;
    await expect.poll(() => win.evaluate(() => Boolean(window.DexSidebarRailSettings))).toBe(true);
    await win.evaluate(() => window.DexSidebarRailSettings.apply({railMode:'expanded'}));
    await expect(win.locator('#tabstrip')).toHaveClass(/rail-open/);
    await expect(toolbar).toBeHidden();
    expect((await state()).bookmarksBar).toBe(false);
    const newTab=await invoke('dex:new-tab','dexerion://newtab?star-grid=fixture',false);
    let openedNewTab;
    await expect.poll(async () => {
      openedNewTab = await app.evaluate(({webContents}) => webContents.getAllWebContents().map(w=>w.getURL())
        .find(url=>url.startsWith('dexerion://newtab')&&url.includes('star-grid=fixture')));
      return Boolean(openedNewTab);
    }).toBe(true);
    await expect.poll(()=>hasNewTabShelf(openedNewTab)).toBe(false);
    async function open(n) {
      const id = await invoke('dex:new-tab',webUrl(n),false);
      await expect.poll(async () => {
        const s = await state();
        const tab = s.tabs.find(t => t.id === s.active);
        return {id:tab?.id, url:tab?.url, title:tab?.title};
      }).toEqual({id, url:webUrl(n), title:'Star fixture '+n});
      return id;
    }
    const pinned = await open(1);
    await win.locator('.tab[data-tab-id="'+pinned+'"] .tab-pin-btn').press('Enter');
    await expect(realRows).toHaveCount(1);
    await expect.poll(()=>hasBookmark(webUrl(1))).toBe(true);
    await expect(shortcuts).toHaveCount(0);
    await expect.poll(()=>hasNewTabShelf(openedNewTab)).toBe(false);

    for(let n=2;n<=7;n++){
      const id = await open(n);
      await toggleBookmark();
      await expect.poll(async()=>(await state()).bookmarks.roots.other.some(b=>b.url===webUrl(n))).toBe(true);
      await invoke('dex:close-tab',id);
      await expect(pinGrid.locator('.starred-shortcut[data-bookmark-url="'+webUrl(n)+'"]')).toHaveCount(1);
    }
    await invoke('dex:activate-tab',newTab);
    await expect(realRows).toHaveCount(0);
    await expect(shortcuts).toHaveCount(7);
    await expect.poll(()=>hasNewTabShelf(openedNewTab)).toBe(false);
    expect((await state()).tabs.filter(t => t.url.startsWith(base)).map(t => t.url)).toEqual([webUrl(1)]);

    const geometry = await pinGrid.evaluate(grid => {
      grid.scrollTop=0;
      const box = grid.getBoundingClientRect();
      const tiles = Array.from(grid.querySelectorAll('.tab.pinned,.starred-shortcut'), row=>row.getBoundingClientRect());
      return {cols:getComputedStyle(grid).gridTemplateColumns.trim().split(/\s+/).length,
        overflowing:grid.scrollHeight>grid.clientHeight, firstSix:tiles.slice(0,6).every(r=>r.bottom<=box.bottom+1),
        nextRowClipped:tiles[6]?.top>=box.bottom-1, firstRow:tiles.slice(0,3).map(r=>[r.x,r.y]),
        secondRow:tiles.slice(3,6).map(r=>[r.x,r.y])};
    });
    expect(geometry).toMatchObject({cols:3,overflowing:true,firstSix:true,nextRowClipped:true});
    expect(new Set(geometry.firstRow.map(([,y])=>y)).size).toBe(1);
    expect(new Set(geometry.secondRow.map(([,y])=>y)).size).toBe(1);
    expect(new Set(geometry.firstRow.map(([x])=>x)).size).toBe(3);
    expect(geometry.secondRow[0][1]).toBeGreaterThan(geometry.firstRow[0][1]);

    // At minimum useful desktop height, New Tab and sidebar tools must not
    // visually cover the second pinned row even though its DOM still fits.
    await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()
      .find(w => w.webContents.getURL().includes('shell.html')).setSize(700,430));
    await expect.poll(() => pinGrid.evaluate(grid => {
      grid.scrollTop=0; grid.closest('#tabs').scrollTop=0;
      return Array.from(grid.querySelectorAll('.tab.pinned,.starred-shortcut')).slice(0,6)
        .every(tile => { const r=tile.getBoundingClientRect();return tile.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)); });
    })).toBe(true);
    await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()
      .find(w => w.webContents.getURL().includes('shell.html')).setSize(1000,770));

    // Keep the later reuse case independent of the bookmark sort order.
    const url = webUrl(7);
    const prior = visits.length;
    await pinGrid.locator('.starred-shortcut[data-bookmark-url="' + url + '"]').press('Enter');
    await expect.poll(async () => { const s=await state();return s.tabs.find(t=>t.id===s.active)?.url; }).toBe(url);
    await expect.poll(()=>visits.length).toBeGreaterThan(prior);
    const activated = (await state()).active;
    const tile = realRows.filter({has:win.locator('[aria-current="page"]')});
    await expect(tile).toHaveAttribute('data-tab-id',activated);
    await expect(pinGrid.locator('.starred-shortcut[data-bookmark-url="'+url+'"]')).toHaveCount(0);
    await expect(win.locator('#tabs > .tab[data-tab-id="'+activated+'"]')).toHaveCount(0);
    await expect(realRows).toHaveCount(1);
    const indicator = await tile.evaluate(el => {
      const line = getComputedStyle(el,'::after');
      return {width:line.width, right:line.insetInlineEnd, fill:line.backgroundColor};
    });
    expect(indicator).toEqual({width:'2px',right:'0px',fill:'rgb(31, 111, 107)'});
    const both = (await state()).tabs.length;
    await tile.locator('.tab-select').press('Enter');
    expect((await state()).tabs.length).toBe(both);
    expect((await state()).active).toBe(activated);
    await invoke('dex:navigate',activated,base + '/inside-pin');
    await expect.poll(async () => (await state()).tabs.find(t=>t.id===activated)?.url).toBe(base + '/inside-pin');
    await expect(pinGrid.locator('.starred-shortcut[data-bookmark-url="'+url+'"]')).toHaveCount(0);
    await invoke('dex:activate-tab',pinned);
    await expect(pinGrid.locator('.starred-shortcut[data-bookmark-url="'+url+'"]')).toHaveCount(1);
    await pinGrid.locator('.starred-shortcut[data-bookmark-url="'+url+'"]').press('Enter');
    await expect.poll(async()=> (await state()).active).toBe(activated);
    const plain = await open(2);
    const beforeReuse = (await state()).tabs.length;
    await pinGrid.locator('.starred-shortcut[data-bookmark-url="'+webUrl(2)+'"]').press('Enter');
    await expect.poll(async () => (await state()).tabs.find(t=>t.id===plain)?.pinned).toBe(true);
    await expect(win.locator('#tabs > .tab[data-tab-id="'+plain+'"]')).toHaveCount(0);
    expect((await state()).tabs.length).toBe(beforeReuse);
    await invoke('dex:close-tab',activated);
    await invoke('dex:close-tab',plain);

    await invoke('dex:activate-tab',pinned);
    await realRows.locator('.tab-pin-btn').press('Enter');
    await expect(realRows).toHaveCount(0);
    await expect.poll(()=>hasBookmark(webUrl(1))).toBe(true);
    await toggleBookmark();
    await expect(pinGrid.locator('.starred-shortcut[data-bookmark-url="'+webUrl(1)+'"]')).toHaveCount(0);
    await expect.poll(()=>hasBookmark(webUrl(1))).toBe(false);
    await expect.poll(async()=>(await state()).tabs.some(t=>t.id===pinned)).toBe(true);

    await invoke('dex:settings-save',{showBookmarksBar:true});
    await expect(toolbar).toBeVisible();
    await invoke('dex:settings-save',{showBookmarksBar:false});
    await expect(toolbar).toBeHidden();
  } finally {
    try { await run?.app.close(); }
    finally {
      if (run) await fs.rm(run.profile,{recursive:true,force:true,maxRetries:5});
      server.closeAllConnections();
      await new Promise(resolve=>server.close(resolve));
    }
  }
});
