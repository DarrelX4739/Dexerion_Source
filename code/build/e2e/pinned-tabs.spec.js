const { test, expect } = require('@playwright/test');
const { launchDexerion } = require('./app');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

test('pins stay first through drag, keyboard use and a lazy session restart', async () => {
  let hits = 0;
  const server = http.createServer((req, res) => {
    if (req.url === '/favorite') hits++;
    res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
    res.end('<title>' + (req.url === '/favorite' ? 'Favorite' : 'Ordinary') + '</title>');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let run, profile;
  const base = 'http://127.0.0.1:' + server.address().port;
  const favorite = base + '/favorite', ordinary = base + '/ordinary';
  const invoke = (channel, ...args) => run.win.evaluate(([name, a]) => window.dexerion.invoke(name, ...a), [channel, args]);
  const state = () => invoke('dex:get-state');
  const activeUrl = async () => { const s = await state(); return s.tabs.find(t => t.id === s.active)?.url; };
  const activeExists = async () => Boolean(await activeUrl());
  const row = id => run.win.locator('.tab[data-tab-id="' + id + '"]');
  try {
    run = await launchDexerion({ attempts: 1 });
    profile = run.profile;
    await expect.poll(activeExists).toBe(true);
    await run.win.locator('#rail-pin').click();
    const favoriteId = await invoke('dex:new-tab', favorite, false);
    await expect(row(favoriteId).locator('.tab-select')).toHaveAccessibleName('Favorite');
    await row(favoriteId).getByRole('button', { name: 'Pin tab', exact: true }).click();
    await expect(row(favoriteId)).toHaveClass(/\bpinned\b/);
    await expect(row(favoriteId).getByRole('button', { name: 'Unpin tab' })).toBeFocused();
    await expect(row(favoriteId).locator('.x')).toHaveCount(0);

    const ordinaryId = await invoke('dex:new-tab', ordinary, false);
    await expect(row(ordinaryId).locator('.tab-select')).toHaveAccessibleName('Ordinary');
    await invoke('dex:reorder-tab', ordinaryId, 0);
    await invoke('dex:tab-drop', favoriteId, ordinaryId, 'after');
    expect(await invoke('dex:tab-drop', ordinaryId, favoriteId, 'center')).toBe(false);
    expect((await state()).tabs[0]).toMatchObject({ id: favoriteId, pinned: true, groupId: null });

    await expect(row(favoriteId)).toHaveCount(0);
    await run.win.locator('.starred-shortcut[data-bookmark-url="'+favorite+'"]').press('Enter');
    const select = row(favoriteId).locator('.tab-select');
    await expect.poll(activeUrl).toBe(favorite);
    await expect(select).toBeFocused();
    await run.app.evaluate(async ({ webContents }, url) => {
      const wc = webContents.getAllWebContents().find(w => w.getURL() === url);
      await wc.executeJavaScript('document.title = "Favorite updated"');
    }, favorite);
    await expect(select).toHaveAccessibleName('Favorite updated (pinned)');
    await expect(select).toBeFocused();

    await invoke('dex:activate-tab', ordinaryId);
    await expect.poll(activeUrl).toBe(ordinary);
    await run.app.close();
    run = null;
    hits = 0;
    run = await launchDexerion({ attempts: 1, profile });
    await expect.poll(activeUrl).toBe(ordinary);
    const restored = (await state()).tabs[0];
    expect(restored).toMatchObject({ url: favorite, pinned: true });
    const loadedBeforeSelection = await run.app.evaluate(({ webContents }, url) => (
      webContents.getAllWebContents().some(w => w.getURL() === url)
    ), favorite);
    expect(loadedBeforeSelection).toBe(false);
    expect(hits).toBe(0);
    await expect(row(restored.id)).toHaveCount(0);
    await run.win.locator('.starred-shortcut[data-bookmark-url="'+favorite+'"]').press('Enter');
    await expect.poll(() => hits).toBeGreaterThan(0);
    await expect.poll(activeUrl).toBe(favorite);

    const railPin = run.win.locator('#rail-pin');
    if (await railPin.getAttribute('aria-pressed') !== 'true') await railPin.click();
    await row(restored.id).getByRole('button', { name: 'Unpin tab' }).click();
    await expect(row(restored.id)).not.toHaveClass(/\bpinned\b/);
    await expect(row(restored.id).locator('.x')).toHaveCount(1);
    await expect(row(restored.id).locator('.tab-select')).toBeFocused();
    expect((await state()).active).toBe(restored.id);
  } finally {
    try { if (run) await run.app.close(); }
    finally {
      if (profile) fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
  }
});

if (process.env.DEX_E2E_RAIL_CONTRAST === '1') {
  test('sidebar contrast keeps keyboard focus distinct from the selected tab', async ({}, info) => {
    const { PNG } = require('playwright-core/lib/utilsBundle');
    const fixture = http.createServer((req, res) => {
      const title = req.url === '/favorite' ? 'Favorite' : 'Ordinary';
      res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' }).end('<title>' + title + '</title>');
    });
    await new Promise((resolve, reject) => { fixture.once('error', reject); fixture.listen(0, '127.0.0.1', resolve); });
    const base = 'http://127.0.0.1:' + fixture.address().port;
    const favorite = base + '/favorite';
    let run;
    const evidence = [];
    try {
      run = await launchDexerion({ attempts: 1 });
      const { win } = run;
      const rail = win.locator('#tabstrip');
      const invoke = (name, ...args) => win.evaluate(([n, a]) => window.dexerion.invoke(n, ...a), [name, args]);
      const state = () => invoke('dex:get-state');
      const row = id => '.tab[data-tab-id="' + id + '"]';
      const setRail = mode => win.evaluate(mode => window.DexSidebarRailSettings.apply({ railMode: mode }), mode);
      await expect.poll(async () => Boolean((await state()).active)).toBe(true);
      await setRail('expanded');
      const favoriteId = await invoke('dex:new-tab', favorite, false);
      const pinnedRow = win.locator(row(favoriteId));
      await expect(pinnedRow.locator('.tab-select')).toHaveAccessibleName('Favorite');
      await pinnedRow.getByRole('button', { name: 'Pin tab', exact: true }).click();
      await expect(pinnedRow).toHaveClass(/\bpinned\b/);
      const ordinaryId = await invoke('dex:new-tab', base + '/ordinary', false);
      const ordinarySelect = win.locator(row(ordinaryId) + ' .tab-select');
      const pinnedSelect = pinnedRow.locator('.tab-select');
      const starred = '.starred-shortcut[data-bookmark-url="' + favorite + '"]';
      await expect(ordinarySelect).toHaveAccessibleName('Ordinary');

      async function capture(label, selected, otherFocus, checks = {}) {
        const sample = () => win.evaluate(([row, focus, other]) => {
          const active = document.querySelector(row), target = document.querySelector(focus);
          const inactiveFocus = other ? document.querySelector(other) : null;
          if (!active || !target) return null;
          const toBox = node => {
            const r = node.getBoundingClientRect();
            return [r.left, r.top, r.right, r.bottom];
          };
          const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
          const rgb = color => {
            ctx.clearRect(0, 0, 1, 1);ctx.fillStyle = color;ctx.fillRect(0, 0, 1, 1);
            return [...ctx.getImageData(0, 0, 1, 1).data];
          };
          const focusStyle = getComputedStyle(target), stripeStyle = getComputedStyle(active, '::after');
          return { active: active.classList.contains('active'), focusVisible: target.matches(':focus-visible'),
            focused: document.activeElement === target, outline: focusStyle.outlineStyle,
            focusedBox:toBox(target), stripeBox:toBox(active),
            stationaryBox:inactiveFocus ? toBox(inactiveFocus) : null,
            stripe: rgb(stripeStyle.backgroundColor), outlineColor:rgb(focusStyle.outlineColor),
            forced:matchMedia('(forced-colors: active)').matches, dpr:devicePixelRatio,
            theme:document.documentElement.dataset.theme || '' };
        }, [row(selected), otherFocus, checks.priorFocus || null]);
        function matches(image, box, color) {
          if (color[3] < 250) return 0;
          let count = 0;
          for (let y=Math.max(0,Math.ceil(box[1])); y<Math.min(image.height,Math.floor(box[3])); y++) {
            for (let x=Math.max(0,Math.ceil(box[0])); x<Math.min(image.width,Math.floor(box[2])); x++) {
              const index=(y*image.width+x)*4;
              if (color.every((value,i)=>Math.abs(image.data[index+i]-value)<=8)) count++;
            }
          }
          return count;
        }
        const top = ([left,y,right]) => {
          const width=right-left;
          return [left+width*.3,y-2,right-width*.3,y+4];
        };
        let png, recorded;
        await expect.poll(async () => {
          const before = await sample();
          if (!before?.active || !before.focused || !before.focusVisible || before.outline === 'none' || before.forced !== checks.forced) return false;
          const data = await win.screenshot({ scale:'css', timeout:1600 });
          const image = PNG.sync.read(data);
          const [left,y,right,bottom] = before.stripeBox;
          const edge = selected === favoriteId ? [right-4,right-1] : [left,left+3];
          const middleY = Math.floor((y+bottom)/2);
          const stripePixels = matches(image,[edge[0],middleY-2,edge[1],middleY+2],before.stripe);
          const outerEdgePixels = matches(image,[edge[0],y+3,edge[1],y+7],before.stripe);
          const focusPixels = matches(image,top(before.focusedBox),before.outlineColor);
          const abandonedFocusPixels = before.stationaryBox ? matches(image,top(before.stationaryBox),before.outlineColor) : null;
          if (stripePixels < 4 || stripePixels <= outerEdgePixels || focusPixels < 4 || JSON.stringify(before) !== JSON.stringify(await sample())) return false;
          if (checks.priorFocusPixels && abandonedFocusPixels >= checks.priorFocusPixels) return false;
          png=data; recorded={label,...before,stripePixels,outerEdgePixels,focusPixels,abandonedFocusPixels};
          return true;
        }, { timeout:6500, message:'Witness separate selection stripe and focus outline for ' + label }).toBe(true);
        const artifact = info.outputPath('rail-contrast-'+label+'.png');
        fs.mkdirSync(path.dirname(artifact), { recursive:true });
        fs.writeFileSync(artifact,png);
        evidence.push({ label, forced:recorded.forced, theme:recorded.theme, dpr:recorded.dpr,
          stripePixels:recorded.stripePixels, outerEdgePixels:recorded.outerEdgePixels, focusPixels:recorded.focusPixels,
          abandonedFocusPixels:recorded.abandonedFocusPixels });
        return recorded;
      }

      for (const mode of ['expanded','compact']) {
        await setRail(mode);
        await expect(rail).toHaveClass(mode === 'expanded' ? /rail-open/ : /rail-collapsed/);
        for (const appearance of ['forced','light','dark']) {
          const forced = appearance === 'forced';
          await win.emulateMedia({ forcedColors: forced ? 'active' : 'none' });
          const theme = appearance === 'light' ? 'light' : 'dark';
          await invoke('dex:settings-save', { theme });
          await expect.poll(() => win.evaluate(() => document.documentElement.dataset.theme)).toBe(theme);
          const group=mode+'-'+appearance;
          await ordinarySelect.press('Enter');
          await expect(ordinarySelect).toHaveAttribute('aria-current','page');
          await expect(pinnedRow).toHaveCount(0);
          const shortcut=win.locator(starred);
          await shortcut.focus();
          await win.keyboard.press('Shift');
          await expect(shortcut).toBeFocused();
          if (forced) await capture(group+'-ordinary-and-starred', ordinaryId, starred, { forced });
          const ids=(await state()).tabs.map(tab=>tab.id);
          await win.keyboard.press('Enter');
          await expect(pinnedSelect).toBeFocused();
          await expect(pinnedSelect).toHaveAttribute('aria-current','page');
          expect((await state()).tabs.map(tab=>tab.id)).toEqual(ids);
          const pinSelector=row(favoriteId)+' .tab-select', ordinarySelector=row(ordinaryId)+' .tab-select';
          const selected=await capture(group+'-selected-pin', favoriteId, pinSelector, { forced });
          await ordinarySelect.focus();
          await win.keyboard.press('Shift');
          await expect(ordinarySelect).toBeFocused();
          await expect(pinnedSelect).toHaveAttribute('aria-current','page');
          if (forced) {
            const moved=await capture(group+'-focus-moved', favoriteId, ordinarySelector,
              { forced, priorFocus:pinSelector, priorFocusPixels:selected.focusPixels });
            expect(moved.stripeBox).toEqual(selected.stripeBox);
            expect(moved.stripe).toEqual(selected.stripe);
          }
        }
        await pinnedSelect.focus();
        await win.keyboard.press('Shift');
        await setRail(mode === 'expanded' ? 'compact' : 'expanded');
        await expect(rail).toHaveClass(mode === 'expanded' ? /rail-collapsed/ : /rail-open/);
        await expect(pinnedSelect).toBeFocused();
        await expect(pinnedSelect).toHaveAttribute('aria-current','page');
      }
    } finally {
      console.log('[rail-contrast-proof] '+JSON.stringify(evidence));
      try { if (run) await run.app.close(); }
      finally {
        if (run) fs.rmSync(run.profile,{recursive:true,force:true,maxRetries:5,retryDelay:200});
        fixture.closeAllConnections();
        await new Promise(resolve => fixture.close(resolve));
      }
    }
  });
}
