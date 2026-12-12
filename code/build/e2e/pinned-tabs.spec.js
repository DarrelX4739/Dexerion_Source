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

// Only the separate disposable Windows smoke uses Chromium's scale override.
const fractionalRail = process.env.DEX_E2E_RAIL_SCALE_125 === '1';
const scaleArgs = fractionalRail ? ['--force-device-scale-factor=1.25'] : [];
async function verifyFractionalRail({ app, win }, info) {
  const handle = await app.browserWindow(win);
  let display;
  try {
    const shell = await handle.evaluate(browserWindow=>({
      bounds:browserWindow.getBounds(), zoom:browserWindow.webContents.getZoomFactor(),
    }));
    const owningDisplayScale = await app.evaluate(({ screen }, bounds)=>screen.getDisplayMatching(bounds).scaleFactor,shell.bounds);
    display = { owningDisplayScale,shellZoom:shell.zoom };
  } finally { await handle.dispose(); }
  const renderer = await win.evaluate(() => ({ dpr:devicePixelRatio, cssViewport:[innerWidth,innerHeight],
    viewportScale:visualViewport?.scale }));
  const { PNG } = require('playwright-core/lib/utilsBundle');
  const png = PNG.sync.read(await win.screenshot({ scale:'device', timeout:5000 }));
  const meta = { mode:'electron-device-scale-override-not-os-scaling', ...display, ...renderer,
    devicePng:[png.width,png.height] };
  await info.attach('rail-125-scale', { body:JSON.stringify(meta), contentType:'application/json' });
  console.log('[rail-125-scale] '+JSON.stringify(meta));
  expect(renderer.dpr).toBeCloseTo(1.25,5);
  expect(renderer.viewportScale).toBe(1);
  expect(display.shellZoom).toBe(1);
  expect(display.owningDisplayScale).toBeGreaterThan(0);
  for (const [i, dim] of meta.devicePng.entries())
    expect(Math.abs(dim - renderer.cssViewport[i]*renderer.dpr)).toBeLessThanOrEqual(2);
}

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
    const evidence = [], rejected = [];
    try {
      run = await launchDexerion({ attempts: 1, args:scaleArgs });
      const { win } = run;
      const rail = win.locator('#tabstrip');
      const invoke = (name, ...args) => win.evaluate(([n, a]) => window.dexerion.invoke(n, ...a), [name, args]);
      const state = () => invoke('dex:get-state');
      const row = id => '.tab[data-tab-id="' + id + '"]';
      const setRail = mode => win.evaluate(mode => window.DexSidebarRailSettings.apply({ railMode: mode }), mode);
      await expect.poll(async () => Boolean((await state()).active)).toBe(true);
      if (fractionalRail) await verifyFractionalRail(run,info);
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
        const visualRow = checks.compactPin ? '#compact-pin-toggle' : row(selected);
        const sample = () => win.evaluate(([row, focus, other]) => {
          const active = document.querySelector(row), target = document.querySelector(focus);
          const inactiveFocus = other ? document.querySelector(other) : null;
          if (!active || !target) return null;
          const px = value => /^-?(?:\d+(?:\.\d+)?|\.\d+)px$/.test(value) ? Number.parseFloat(value) : null;
          const toBox = node => {
            const r = node.getBoundingClientRect();
            return [r.left, r.top, r.right, r.bottom];
          };
          const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
          const rgb = color => {
            ctx.clearRect(0, 0, 1, 1);ctx.fillStyle = 'transparent';ctx.fillStyle = color;ctx.fillRect(0, 0, 1, 1);
            return [...ctx.getImageData(0, 0, 1, 1).data];
          };
          const focusStyle = getComputedStyle(target), rowStyle = getComputedStyle(active);
          const stripeStyle = getComputedStyle(active, '::after');
          const [left, top, right, bottom] = toBox(active);
          // Absolute pseudo-element insets are resolved against the row's padding
          // box. Physical computed insets already reflect the element's direction.
          const x1 = left + (px(rowStyle.borderLeftWidth) || 0);
          const x2 = right - (px(rowStyle.borderRightWidth) || 0);
          const y1 = top + (px(rowStyle.borderTopWidth) || 0);
          const y2 = bottom - (px(rowStyle.borderBottomWidth) || 0);
          const l = px(stripeStyle.left), r = px(stripeStyle.right);
          const t = px(stripeStyle.top), b = px(stripeStyle.bottom);
          const w = px(stripeStyle.width), h = px(stripeStyle.height);
          const x = l !== null && (r === null || rowStyle.direction !== 'rtl') ? x1+l : r !== null && w !== null ? x2-r-w : null;
          const y = t !== null ? y1+t : b !== null && h !== null ? y2-b-h : null;
          const stripeBox = stripeStyle.position === 'absolute' && stripeStyle.content !== 'none'
            && x !== null && y !== null && w > 0 && h >= 4 ? [x,y,x+w,y+h] : null;
          const width = px(focusStyle.outlineWidth), offset = px(focusStyle.outlineOffset);
          const topOutline = node => {
            if (!node || !(width > 0) || offset === null) return null;
            const [l,y,r] = toBox(node), cx = (r-l)*.3;
            return [l+cx,y-offset-width-1,r-cx,y-offset+1];
          };
          return { active: active.classList.contains('active') || active.getAttribute('aria-current') === 'page', focusVisible: target.matches(':focus-visible'),
            focused: document.activeElement === target, outline: focusStyle.outlineStyle,
            focusedBox:topOutline(target), stripeBox, rowBox:[left,top,right,bottom],
            priorFocusVisible: inactiveFocus ? inactiveFocus.matches(':focus-visible') : null,
            stripe: rgb(stripeStyle.backgroundColor), rowFill:rgb(rowStyle.backgroundColor),
            outlineColor:rgb(focusStyle.outlineColor),
            forced:matchMedia('(forced-colors: active)').matches, dpr:devicePixelRatio,
            theme:document.documentElement.dataset.theme || '' };
        }, [visualRow, otherFocus, checks.priorFocus || null]);
        function matches(image, under, box, color) {
          let count = 0;
          const alpha = color[3] / 255;
          for (let y=Math.max(0,Math.ceil(box[1])); y<Math.min(image.height,Math.floor(box[3])); y++) {
            for (let x=Math.max(0,Math.ceil(box[0])); x<Math.min(image.width,Math.floor(box[2])); x++) {
              const i=(y*image.width+x)*4;
              // A Chrome screenshot is opaque. Source-over must use the actual
              // same-pixel background (including an overlapping outline), not
              // assume white or accept unchanged pixels of the expected color.
              if (image.data[i+3] !== 255 || under.data[i+3] !== 255) continue;
              const blended = color.slice(0,3).map((c,j)=>Math.round(c*alpha + under.data[i+j]*(1-alpha)));
              if (blended.every((v,j)=>Math.abs(image.data[i+j]-v)<=8) &&
                  blended.some((v,j)=>Math.abs(v-under.data[i+j])>8) &&
                  blended.some((_,j)=>Math.abs(image.data[i+j]-under.data[i+j])>8)) count++;
            }
          }
          return count;
        }
        const stripeOff = visualRow+'::after { visibility:hidden !important; }';
        const focusOff = otherFocus+' { outline-style:none !important; }';
        const priorOff = checks.priorFocus ? checks.priorFocus+' { outline-style:none !important; }' : '';
        let lastCapture, lastEvaluated, lastAttempt, recorded;
        const save = (name, data) => {
          const artifact = info.outputPath('rail-contrast-'+label+name);
          fs.mkdirSync(path.dirname(artifact), { recursive:true });
          fs.writeFileSync(artifact,data);
        };
        try {
          await expect.poll(async () => {
            const reasons = [];
            const attempt = { stage:'sample', reasons };
            lastAttempt = attempt;
            const before = await sample();
            const diagnostic = { label, before, reasons };
            if (!before) reasons.push('missing-node');
            if (before && (!before.active || !before.focused)) reasons.push('selection-or-dom-focus');
            if (before && before.forced !== checks.forced) reasons.push('forced-colors-media');
            if (before && (!before.focusVisible || before.outline === 'none')) reasons.push('focus-visible-outline');
            if (before && (!before.stripeBox || !before.focusedBox)) reasons.push('computed-geometry');
            if (before && checks.compactPin && !checks.forced) {
              const lum=rgba=>rgba.slice(0,3).reduce((sum,v,i)=>sum+[.2126,.7152,.0722][i]*
                ((v/=255)<=.04045?v/12.92:((v+.055)/1.055)**2.4),0);
              const bg=lum(before.rowFill), fg=lum(before.stripe);
              if ((Math.max(bg,fg)+.05)/(Math.min(bg,fg)+.05)<3) reasons.push('compact-pin-stripe-contrast');
            }
            let png, clearStripe, clearFocus;
            const shot = style => win.screenshot({ scale:fractionalRail ? 'device' : 'css', timeout:1600, ...(style ? {style} : {}) });
            try {
              attempt.stage = 'unmodified-screenshot';
              png = await shot();
              lastCapture = { png, diagnostic };
              if (reasons.length) { attempt.stage = 'preflight-rejected'; return false; }
              attempt.stage = 'stripe-reference';
              clearStripe = PNG.sync.read(await shot(stripeOff));
              attempt.stage = 'focus-reference';
              clearFocus = PNG.sync.read(await shot(focusOff + priorOff));
            } catch (error) {
              reasons.push(error.name === 'TimeoutError' ? 'screenshot-timeout' : 'screenshot-or-reference-error');
              return false;
            }
            const image = PNG.sync.read(png);
            if ([clearStripe,clearFocus].some(ref=>ref.width!==image.width || ref.height!==image.height)) {
              reasons.push('reference-size-mismatch'); return false;
            }
            const ratio = fractionalRail ? before.dpr : 1;
            const deviceBox = box => box.map(edge=>Math.ceil(edge*ratio-.5));
            const paintBox = box => fractionalRail ? deviceBox(box) : box;
            const [x1,y1,x2,y2] = before.stripeBox;
            const xs = Math.ceil(x1*ratio-.5), xe = Math.ceil(x2*ratio-.5);
            const middle = Math.floor((y1+y2)/2);
            // Match the same pixel columns above/below the painted stripe,
            // rather than comparing a different edge of the row. Any full-height
            // active outline at those columns appears in both witness and control.
            const controlY = Math.floor(y1) - before.rowBox[1] >= 4 ? Math.floor(y1)-4
              : before.rowBox[3]-Math.ceil(y2) >= 4 ? Math.ceil(y2) : null;
            if (xe <= xs || controlY === null) { reasons.push('stripe-control-geometry'); return false; }
            const y = value => fractionalRail ? Math.ceil(value*ratio-.5) : value;
            const stripePixels = matches(image,clearStripe,[xs,y(middle-2),xe,y(middle+2)],before.stripe);
            const outerEdgePixels = matches(image,clearStripe,[xs,y(controlY),xe,y(controlY+4)],before.stripe);
            const focusPixels = matches(image,clearFocus,paintBox(before.focusedBox),before.outlineColor);
            const prior = checks.priorPaint;
            const abandonedFocusPixels = prior?.focusedBox
              ? matches(image,clearFocus,paintBox(prior.focusedBox),prior.outlineColor) : null;
            Object.assign(diagnostic,{ stripePixels,outerEdgePixels,focusPixels,abandonedFocusPixels,
              ...(fractionalRail ? { devicePng:[image.width,image.height] } : {}) });
            attempt.stage = 'stability-sample';
            if (JSON.stringify(before) !== JSON.stringify(await sample())) reasons.push('unstable-capture');
            if (stripePixels < 4 || stripePixels <= outerEdgePixels) reasons.push('stripe-versus-control-pixels');
            if (focusPixels < 4) reasons.push('focus-outline-pixels');
            if (before.priorFocusVisible || (prior?.focusPixels >= 4 && abandonedFocusPixels >= prior.focusPixels))
              reasons.push('previous-focus-still-painted');
            attempt.stage = 'evaluated';
            lastEvaluated = { png, diagnostic, attempt };
            if (reasons.length) return false;
            recorded={label,...before,stripePixels,outerEdgePixels,focusPixels,abandonedFocusPixels,
              ...(fractionalRail ? { devicePng:diagnostic.devicePng } : {}) };
            return true;
          }, { timeout:6500, message:'Witness separate selection stripe and focus outline for ' + label }).toBe(true);
        } catch (error) {
          // A later poll may time out between its unmodified shot and last
          // reference. Keep the fully evaluated screenshot with its own counters.
          const evidence = lastEvaluated || lastCapture;
          if (evidence) save('-failed.png',evidence.png);
          const failure = { label, ...(evidence?.diagnostic || {}), fullyEvaluated:Boolean(lastEvaluated) };
          if (!failure.reasons?.length) failure.reasons = ['no-completed-paired-witness'];
          if (lastAttempt && lastAttempt !== lastEvaluated?.attempt)
            failure.latestAttempt = { stage:lastAttempt.stage, reasons:[...lastAttempt.reasons] };
          rejected.push({ label, reasons:failure.reasons });
          save('-failure.json',JSON.stringify(failure,null,2));
          console.log('[rail-contrast-rejection] '+JSON.stringify(failure));
          return failure.before ? { ...failure.before, focusPixels:failure.focusPixels } : null;
        }
        save('.png',lastCapture.png);
        evidence.push({ label, forced:recorded.forced, theme:recorded.theme, dpr:recorded.dpr,
          stripePixels:recorded.stripePixels, outerEdgePixels:recorded.outerEdgePixels, focusPixels:recorded.focusPixels,
          abandonedFocusPixels:recorded.abandonedFocusPixels,
          ...(fractionalRail ? { devicePng:recorded.devicePng,rowBox:recorded.rowBox,
            focusedBox:recorded.focusedBox,stripeBox:recorded.stripeBox } : {}) });
        return recorded;
      }

      for (const mode of (fractionalRail ? ['compact','expanded'] : ['expanded','compact'])) {
        await setRail(mode);
        const compactPin = mode === 'compact';
        const launcher = '#compact-pin-toggle';
        const activePin = compactPin ? win.locator(launcher) : pinnedSelect;
        await expect(rail).toHaveClass(mode === 'expanded' ? /rail-open/ : /rail-collapsed/);
        for (const appearance of (fractionalRail ? ['light','dark'] : ['forced','light','dark'])) {
          const forced = appearance === 'forced';
          await win.emulateMedia({ forcedColors: forced ? 'active' : 'none' });
          const theme = appearance === 'light' ? 'light' : 'dark';
          await invoke('dex:settings-save', { theme });
          await expect.poll(() => win.evaluate(() => document.documentElement.dataset.theme)).toBe(theme);
          const group=mode+'-'+appearance;
          await ordinarySelect.press('Enter');
          await expect(ordinarySelect).toHaveAttribute('aria-current','page');
          await expect(pinnedRow).toHaveCount(0);
          const shortcut=win.locator(compactPin ? launcher : starred);
          if (mode === 'expanded' && forced) {
            // Reach the same shortcut through sequential keyboard navigation.
            // The bounded walk starts at a real neighboring control, not the
            // shortcut being tested; only reverse Tab presses move focus.
            await win.locator('#newtab-btn').focus();
            for (let step=0; step<16 && !(await shortcut.evaluate(el=>document.activeElement===el)); step++) {
              await win.keyboard.press('Shift+Tab');
              expect(await win.evaluate(()=>Boolean(document.activeElement?.closest('#tabs')))).toBe(true);
            }
            await expect(ordinarySelect).toHaveAttribute('aria-current','page');
          } else {
            await shortcut.focus();
            await win.keyboard.press('Shift');
          }
          await expect(shortcut).toBeFocused();
          if (forced) await capture(group+'-ordinary-and-pins', ordinaryId, compactPin ? launcher : starred, { forced });
          const ids=(await state()).tabs.map(tab=>tab.id);
          await win.keyboard.press('Enter');
          if (compactPin) {
            const closedPin = win.locator('#compact-pin-items').getByRole('button',{name:'Open pinned tab: Favorite',exact:true});
            await win.keyboard.press('Tab');
            await expect(closedPin).toBeFocused();
            await win.keyboard.press('Enter');
          }
          await expect(activePin).toBeFocused();
          await expect(activePin).toHaveAttribute('aria-current','page');
          expect((await state()).tabs.map(tab=>tab.id)).toEqual(ids);
          const pinSelector=compactPin ? launcher : row(favoriteId)+' .tab-select', ordinarySelector=row(ordinaryId)+' .tab-select';
          const selected=await capture(group+'-selected-pin', favoriteId, pinSelector, { forced, compactPin });
          await ordinarySelect.focus();
          await win.keyboard.press('Shift');
          await expect(ordinarySelect).toBeFocused();
          await expect(activePin).toHaveAttribute('aria-current','page');
          const moved=await capture(group+'-focus-moved', favoriteId, ordinarySelector,
            { forced, compactPin, priorFocus:pinSelector, priorPaint:selected });
          if (selected?.stripeBox && moved?.stripeBox) {
            expect(moved.stripeBox).toEqual(selected.stripeBox);
            expect(moved.stripe).toEqual(selected.stripe);
          }
        }
        await activePin.focus();
        await win.keyboard.press('Shift');
        await setRail(compactPin ? 'expanded' : 'compact');
        await expect(rail).toHaveClass(compactPin ? /rail-open/ : /rail-collapsed/);
        const transferred = compactPin ? pinnedSelect : win.locator(launcher);
        await expect(transferred).toBeFocused();
        await expect(transferred).toHaveAttribute('aria-current','page');
      }
      expect(rejected, 'Every appearance and focus state needs independent stripe and outline paint').toEqual([]);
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

if (process.env.DEX_E2E_RAIL_CONTRAST === '1') {
  const modes = [['expanded','light','Enter'], ['compact','dark','Space']];
  if (fractionalRail) modes.reverse();
  for (const [mode, theme, key] of modes) {
    test('keyboard Unpin preserves the selected tab and rail navigation ('+mode+')', async ({},info) => {
      const fixture = http.createServer((req,res) => {
        const title = { '/previous':'Previous page', '/favorite':'Favorite', '/neighbor':'Neighbor' }[req.url] || 'Fixture';
        res.writeHead(200,{'Content-Type':'text/html','Cache-Control':'no-store'}).end('<title>'+title+'</title>');
      });
      await new Promise((resolve,reject)=>{fixture.once('error',reject);fixture.listen(0,'127.0.0.1',resolve);});
      const base = 'http://127.0.0.1:' + fixture.address().port;
      let run;
      try {
        run = await launchDexerion({ attempts:1, args:scaleArgs });
        if (fractionalRail) await verifyFractionalRail(run,info);
        const { win } = run;
        const invoke = (name,...args)=>win.evaluate(([n,a])=>window.dexerion.invoke(n,...a),[name,args]);
        const state = ()=>invoke('dex:get-state');
        await expect.poll(async()=>Boolean((await state()).active)).toBe(true);
        const startingTabs = (await state()).tabs.map(t=>t.id);
        await invoke('dex:settings-save',{theme});
        await expect.poll(()=>win.evaluate(()=>document.documentElement.dataset.theme)).toBe(theme);
        const applyMode = mode=>win.evaluate(mode=>window.DexSidebarRailSettings.apply({railMode:mode}),mode);
        const rail = win.locator('#tabstrip');
        // Ordinary Pin is intentionally absent from the compact tab order.
        await applyMode('expanded');
        await expect(rail).toHaveClass(/rail-open/);
        const favorite = base + '/favorite';
        const pinId = await invoke('dex:new-tab',base + '/previous',false);
        const row = id=>win.locator('.tab[data-tab-id="'+id+'"]');
        await expect(row(pinId).locator('.tab-select')).toHaveAccessibleName('Previous page');
        await invoke('dex:navigate',pinId,favorite);
        await expect(row(pinId).locator('.tab-select')).toHaveAccessibleName('Favorite');
        await expect.poll(async()=>(await state()).tabs.find(t=>t.id===pinId)?.canBack).toBe(true);
        await row(pinId).getByRole('button',{name:'Pin tab',exact:true}).click();
        await expect(row(pinId)).toHaveClass(/\bpinned\b/);
        const neighbor = await invoke('dex:new-tab',base + '/neighbor',false);
        const neighborSelect = row(neighbor).locator('.tab-select');
        await expect(neighborSelect).toHaveAccessibleName('Neighbor');
        if (mode==='compact') {
          // Give the compact keyboard path one deterministic visible normal neighbor.
          for (const id of startingTabs) await invoke('dex:close-tab',id);
          await expect.poll(async()=>(await state()).tabs.map(t=>t.id).sort()).toEqual([pinId,neighbor].sort());
          await applyMode('compact');
          await expect(rail).toHaveClass(/rail-collapsed/);
        }
        const compact = mode === 'compact';
        const select = row(pinId).locator('.tab-select');
        const activePin = compact ? win.locator('#compact-pin-toggle') : select;
        if (compact) {
          await activePin.press('Enter');
          await win.locator('#compact-pin-items [data-key="'+pinId+'"] .compact-pin-button').press('Enter');
        } else {
          await win.locator('.starred-shortcut[data-bookmark-url="'+favorite+'"]').press('Enter');
        }
        await expect(activePin).toBeFocused();
        await expect(activePin).toHaveAttribute('aria-current','page');
        const before = await state();
        const screenshot = suffix=>win.screenshot({
          path:info.outputPath('rail-contrast-'+mode+'-keyboard-unpin'+suffix+'.png'),
          scale:fractionalRail ? 'device' : 'css',timeout:5000,
        });
        if (mode==='compact') await screenshot('-selected');
        const unpin = compact ? win.locator('#compact-pin-unpin') : row(pinId).getByRole('button',{name:'Unpin tab',exact:true});
        await win.keyboard.press('Tab');
        await expect(unpin).toBeFocused();
        await expect(unpin).toBeVisible();
        await expect.poll(()=>unpin.evaluate(el => el.matches(':focus-visible') &&
          getComputedStyle(el).outlineStyle!=='none' && parseFloat(getComputedStyle(el).outlineWidth)>0)).toBe(true);
        await win.keyboard.press('Shift+Tab');
        await expect(activePin).toBeFocused();
        await win.keyboard.press('Tab');
        await expect(unpin).toBeFocused();
        await screenshot('');
        await win.keyboard.press(key);
        await expect(row(pinId)).not.toHaveClass(/\bpinned\b/);
        await expect(select).toBeFocused();
        await expect(select).toHaveAttribute('aria-current','page');
        const pinAgain = row(pinId).locator('button[data-tab-part="pin"][aria-label="Pin tab"]');
        if (mode==='compact') {
          const close = row(pinId).locator('button[data-tab-part="close"][aria-label="Close Favorite"]');
          await expect(close).toHaveCount(1);
          await expect(close).toBeHidden();
          await expect(pinAgain).toHaveCount(1);
          await expect(pinAgain).toBeHidden();
          await expect(rail).toHaveClass(/rail-collapsed/);
          await screenshot('-restored');
        } else {
          await expect(row(pinId).getByRole('button',{name:'Close Favorite',exact:true})).toHaveCount(1);
        }
        const after = await state();
        expect(after.active).toBe(pinId);
        expect(after.tabs.map(t=>t.id).sort()).toEqual(before.tabs.map(t=>t.id).sort());
        expect(after.tabs.find(t=>t.id===pinId)).toMatchObject({url:favorite,canBack:true,pinned:false});
        await expect(neighborSelect).toHaveAccessibleName('Neighbor');
        await win.keyboard.press('Tab');
        await expect(mode==='compact' ? neighborSelect : pinAgain).toBeFocused();
        await win.keyboard.press('Shift+Tab');
        await expect(select).toBeFocused();
        if (fractionalRail) {
          // Re-pin using the same product UI before testing a real pointer.
          await applyMode('expanded');
          await expect(rail).toHaveClass(/rail-open/);
          await pinAgain.click();
          if (mode==='compact') {
            await applyMode('compact');
            await expect(rail).toHaveClass(/rail-collapsed/);
          }
          await expect(unpin).toBeVisible();
          const box = await unpin.boundingBox();
          expect(box?.width).toBeGreaterThan(0);
          expect(box?.height).toBeGreaterThan(0);
          const center = [box.x+box.width/2, box.y+box.height/2];
          const hit = await unpin.evaluate((el,[x,y])=>el.contains(document.elementFromPoint(x,y)),center);
          const hitProof = { mode,theme,cssBox:box,center,hit };
          await info.attach('rail-125-unpin-hit-area',{body:JSON.stringify(hitProof),contentType:'application/json'});
          console.log('[rail-125-unpin] '+JSON.stringify(hitProof));
          expect(hit).toBe(true);
          await win.mouse.click(...center);
          await expect(row(pinId)).not.toHaveClass(/\bpinned\b/);
          await expect(select).toHaveAttribute('aria-current','page');
          const pointerResult = await state();
          expect(pointerResult.active).toBe(pinId);
          expect(pointerResult.tabs.map(t=>t.id).sort()).toEqual(before.tabs.map(t=>t.id).sort());
          expect(pointerResult.tabs.find(t=>t.id===pinId)).toMatchObject({url:favorite,canBack:true,pinned:false});

        }
      } finally {
        try { if(run) await run.app.close(); }
        finally {
          if(run) fs.rmSync(run.profile,{recursive:true,force:true,maxRetries:5,retryDelay:200});
          fixture.closeAllConnections();
          await new Promise(resolve=>fixture.close(resolve));
        }
      }
    });
  }
}
