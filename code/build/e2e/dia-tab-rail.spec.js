'use strict';

const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const http = require('node:http');
const { launchDexerion } = require('./app');

test('the rail reveals only the active pin and unpins without closing it in either mode', async () => {
  const fixture = http.createServer((req, res) => {
    const title = /^\/pinned-[1-4]$/.test(req.url) ? req.url.slice(1) : 'ordinary';
    res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
    res.end('<!doctype html><title>' + title + '</title>');
  });
  await new Promise(resolve => fixture.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + fixture.address().port;
  let run;
  try {
    run = await launchDexerion({ attempts: 1 });
    const { app, win } = run;
    const rail = win.locator('#tabstrip');
    const pinGrid = rail.locator('#rail-pins');
    const tiles = pinGrid.locator('.tab.pinned');
    const tabs = rail.locator('#tabs');
    const invoke = (name, ...args) => win.evaluate(([name, args]) => window.dexerion.invoke(name, ...args), [name, args]);
    const setRail = mode => win.evaluate(mode => window.DexSidebarRailSettings.apply({ railMode: mode }), mode);
    const state = () => invoke('dex:get-state');
    await expect.poll(() => win.evaluate(() => Boolean(window.DexSidebarRailSettings))).toBe(true);
    await setRail('expanded');
    await expect(rail).toHaveClass(/rail-open/);
    await expect(tiles).toHaveCount(0);
    await expect(tabs).toHaveCSS('display', 'flex');
    await expect(rail.locator('#sidebar-tool-icons [data-placement="inline"]')).toHaveCount(2);
    await expect(rail.locator('#sidebar-tool-inline')).toBeHidden();

    const fixtures = [];
    for (let i = 1; i <= 4; i++) {
      const title = 'pinned-' + i;
      const id = await invoke('dex:new-tab', base + '/' + title, false);
      expect(await invoke('dex:tab-pin', id, true)).toBe(true);
      fixtures.push({ id, title, pinned: true, loading: false });
    }
    const ordinaryId = await invoke('dex:new-tab', base + '/ordinary', false);
    fixtures.push({ id: ordinaryId, title: 'ordinary', pinned: false, loading: false });
    await expect.poll(async () => {
      const { tabs } = await state();
      return fixtures.map(({ id }) => {
        const row = tabs.find(t => t.id === id);
        return row && { id, title: row.title, pinned: row.pinned, loading: row.loading };
      });
    }).toEqual(fixtures);
    await expect(tiles).toHaveCount(0);
    await expect(pinGrid).toHaveCSS('display','grid');
    const [first, second, third] = fixtures;
    // Native order and inactive tabs remain intact. Check the hidden pins
    // can actually be found and activated through existing Tab Search.
    const search=win.locator('#command-query');
    await win.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown',
      {key:'e', ctrlKey:true, shiftKey:true, bubbles:true, cancelable:true})));
    await expect(search).toBeVisible();
    await search.fill(first.title);
    await expect(win.locator('#command-results').getByRole('option',{name:new RegExp(first.title)})).toBeVisible();
    await search.press('Enter');
    await expect(tiles).toHaveCount(1);
    await expect(tiles).toHaveAttribute('data-tab-id',first.id);
    const select=tiles.locator('.tab-select');
    await expect(select).toHaveAccessibleName(first.title+' (pinned)');
    await expect(select).toHaveAttribute('aria-current','page');
    await expect(tiles.getByRole('button',{name:'Unpin tab'})).toBeVisible();

    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('/shell.html'));
      win.setContentSize(550,360);
    });
    await expect(tabs).toHaveCSS('overflow-y','auto');
    await setRail('compact');
    await expect(rail).toHaveClass(/rail-collapsed/);
    await expect(tiles).toBeHidden();
    await expect(rail.getByRole('button',{name:'Workspaces'})).toBeVisible();
    const slot=rail.locator('.compact-pin-slot');
    const toggle=slot.locator('#compact-pin-toggle');
    const unpin=slot.getByRole('button',{name:'Unpin tab'});
    await expect(toggle).toHaveAttribute('aria-current','page');
    await expect(unpin).toBeVisible();
    await expect.poll(() => slot.evaluate(el=>{
      const fav=el.querySelector('.compact-pin-icon'),x=el.querySelector('#compact-pin-unpin');
      el.scrollIntoView({block:'nearest'});
      return [fav,x].every(target=>{
        const r=target.getBoundingClientRect();
        return target.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
      });
    })).toBe(true);
    const count=(await state()).tabs.length;
    await unpin.click();
    await expect(tiles).toHaveCount(0);
    const moved=rail.locator('#tabs > .tab[data-tab-id="'+first.id+'"]');
    await expect(moved.locator('.tab-select')).toHaveAttribute('aria-current','page');
    await expect(moved.locator('.tab-select')).toBeFocused();
    expect((await state()).tabs.length).toBe(count);

    await setRail('expanded');
    await invoke('dex:activate-tab',second.id);
    await expect(tiles).toHaveAttribute('data-tab-id',second.id);
    await tiles.getByRole('button',{name:'Unpin tab'}).press('Enter');
    await expect(tiles).toHaveCount(0);
    await expect(pinGrid.locator('.starred-shortcut[data-bookmark-url="'+base+'/'+first.title+'"]')).toHaveCount(0);
    await expect(pinGrid.locator('.starred-shortcut[data-bookmark-url="'+base+'/'+second.title+'"]')).toHaveCount(0);
    await expect(rail.locator('#tabs > .tab[data-tab-id="'+second.id+'"] .tab-select')).toBeFocused();
    expect((await state()).tabs.find(t=>t.id===third.id)?.pinned).toBe(true);
    await expect(rail.locator('#sidebar-tool-icons [data-placement="inline"]')).toHaveCount(2);
    await expect(rail.locator('#sidebar-tool-inline')).toBeHidden();

    const companionId = await invoke('dex:new-tab', base + '/group-companion', true);
    expect(await invoke('dex:tab-drop', companionId, ordinaryId, 'center')).toBe(true);
    const chip = rail.locator('.gchip');
    await expect(chip).toHaveAttribute('aria-expanded', 'true');
    await chip.press('Enter');
    await expect(chip).toHaveAttribute('aria-expanded', 'false');
    await expect(chip).toBeFocused();
    await win.keyboard.press('Space');
    await expect(chip).toHaveAttribute('aria-expanded', 'true');
    await expect(chip).toBeFocused();
    // A native renderer updating its title causes the same rail redraw while
    // the user's keyboard focus is still on the existing group.
    await expect.poll(() => app.evaluate(async ({webContents}, url) => {
      const page = webContents.getAllWebContents().find(wc => wc.getURL() === url);
      if (!page) return false;
      await page.executeJavaScript('document.title = "Background group fixture"; void 0');
      return true;
    }, base + '/group-companion')).toBe(true);
    await expect(rail.locator('.tab[data-tab-id="'+companionId+'"] .tab-select')).toHaveAccessibleName('Background group fixture');
    await expect(chip).toBeFocused();
  } finally {
    try { if (run) await run.app.close(); }
    finally {
      if (run) fs.rmSync(run.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 });
      fixture.closeAllConnections();
      await new Promise(resolve => fixture.close(resolve));
    }
  }
});
