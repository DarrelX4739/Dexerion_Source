'use strict';

const { test, expect } = require('@playwright/test');
const fs = require('node:fs/promises');
const { launchDexerion } = require('./app');
const { startAiMock } = require('./ai-mock');

test('New Tab search and an unsent Dexi draft stay usable at a narrow dock', async ({}, info) => {
  const mock = await startAiMock();
  let run, owner, first;
  const receipts = [];
  try {
    run = await launchDexerion({ aiBase: mock.url, attempts: 1, chromiumSandbox: true });
    const { app, win } = run;
    owner = await app.browserWindow(win);
    const ownerId = await owner.evaluate(w => w.id);
    const rpc = (name, ...args) => win.evaluate(([key, args]) => window.dexerion.invoke(key, ...args), [name, args]);
    const resize = (width, height) => owner.evaluate((w, [width, height]) => w.setContentSize(width, height), [width, height]);
    const measure = () => app.evaluate(async ({ BrowserWindow }, id) => {
      const w = BrowserWindow.fromId(id);
      const view = w?.contentView.children.find(v => /^dexerion:\/\/newtab(?:[/?#]|$)/.test(v.webContents?.getURL() || '') && v.getVisible());
      if (!view) return null;
      try {
        return {
          id: view.webContents.id, bounds: view.getBounds(), focused: view.webContents.isFocused(),
          page: await view.webContents.executeJavaScript(`(() => {
            const field = document.getElementById('q'), crest = document.querySelector('.crest');
            if (!field || !crest) return null;
            const q = field.getBoundingClientRect(), c = crest.getBoundingClientRect();
            return { width: innerWidth, layoutWidth:document.documentElement.clientWidth, height: innerHeight, x:q.x, y:q.y, w:q.width, h:q.height,
              crestCenter:c.x+c.width/2, titleCenter:document.querySelector('.mark h1').getBoundingClientRect().x+document.querySelector('.mark h1').offsetWidth/2,
              timeBelow:document.querySelector('.mark h1 + .clockline')?.getBoundingClientRect().top>=document.querySelector('.mark h1').getBoundingClientRect().bottom,
              tasksBelow:document.querySelector('.cmd + #tasks-panel')?.getBoundingClientRect().top>=q.bottom,
              hasStarredShelf:!!document.querySelector('#starred, #starred-title'),
              scrollY, fieldFocus:document.activeElement===field,
              hit:document.elementFromPoint(q.x+q.width/2,q.y+q.height/2)===field };
          })()`),
        };
      } catch { return null; }
    }, ownerId);
    const sidebar = win.locator('#ai-sidebar'), composer = sidebar.locator('#ai-input');
    await expect.poll(() => win.evaluate(() => Boolean(window.DexSidebarRailSettings))).toBe(true);
    await win.evaluate(() => window.DexSidebarRailSettings.apply({ railMode:'compact', railAnimate:false }));
    await expect(win.locator('#tabstrip')).toHaveClass(/rail-collapsed/);
    await resize(1200,800);
    const initial = await rpc('dex:get-state');
    if (initial.tabs.find(t => t.id===initial.active)?.url !== 'dexerion://newtab')
      await rpc('dex:new-tab', 'dexerion://newtab', false);
    await expect.poll(async () => Boolean((await measure())?.page)).toBe(true);
    first = (await measure()).id;

    await rpc('dex:ai-key-set', 'nvapi-e2e-newtab-dock-fixture');
    await rpc('dex:ai-open');
    await expect(composer).toBeEditable();
    const originalWidth = (await rpc('dex:ai-ui-get')).width;
    expect(originalWidth).toBe(540);
    await expect(composer).toHaveCSS('font-size','15.75px');
    await expect(composer).toHaveCSS('font-weight','385');
    expect(await composer.evaluate(node=>getComputedStyle(node).fontFamily)).toContain('Dexerion Sans Orbit');
    const draft = 'Unsent fixture text that the layout must not change.';
    await composer.fill(draft);
    await composer.evaluate(input => input.setSelectionRange(4,11));
    const frames = [
      { window:[1200,800], pageWidth:606, panelWidth:540 },
      { window:[650,420], pageWidth:176, panelWidth:420 },
      // The 320px minimum keeps resize and header targets usable. This
      // viewport fits the 54px rail plus the minimum page and the dock.
      { window:[550,360], pageWidth:176, panelWidth:320 },
      { window:[640,420], pageWidth:176, panelWidth:410 },
      { window:[1200,800], pageWidth:606, panelWidth:540 },
    ];
    for (const frame of frames) await test.step('Native dock at '+frame.window.join(' × '), async () => {
      await resize(...frame.window);
      let state, shell;
      await expect.poll(async () => {
        [state,shell] = await Promise.all([measure(), win.evaluate(() => {
          const r = document.querySelector('#ai-sidebar').getBoundingClientRect();
          return { width:innerWidth, height:innerHeight, panelX:Math.round(r.x), panelWidth:Math.round(r.width) };
        })]);
        return {
          browser: [shell.width,shell.height],
          dock: [shell.panelX,shell.panelWidth],
          sameView: state?.id===first,
          nativeLeft: state?.bounds?.x,
          nativeWidth: state?.bounds?.width,
          nativeRight: state ? state.bounds.x+state.bounds.width : undefined,
          nativeBottom: state ? state.bounds.y+state.bounds.height : undefined,
          pageWidth: state?.page?.width,
          pageHeightMatches: Boolean(state?.page && state.page.height===state.bounds.height),
        };
      }).toEqual({
        browser: frame.window,
        dock: [54+frame.pageWidth,frame.panelWidth],
        sameView: true,
        nativeLeft: 54,
        nativeWidth: frame.pageWidth,
        nativeRight: 54+frame.pageWidth,
        nativeBottom: frame.window[1],
        pageWidth: frame.pageWidth,
        pageHeightMatches: true,
      });
      expect(state.page).toMatchObject({ scrollY:0, hit:true });
      expect(state.page.y).toBeGreaterThanOrEqual(0);
      expect(state.page.y+state.page.h).toBeLessThanOrEqual(state.page.height);
      expect(Math.abs(state.page.x+state.page.w/2-state.page.layoutWidth/2)).toBeLessThanOrEqual(1);
      expect(Math.abs(state.page.crestCenter-state.page.layoutWidth/2)).toBeLessThanOrEqual(1);
      expect(Math.abs(state.page.titleCenter-state.page.layoutWidth/2)).toBeLessThanOrEqual(1);
      expect(state.page).toMatchObject({timeBelow:true,tasksBelow:true,hasStarredShelf:false});
      await expect(composer).toBeFocused();
      await expect(composer).toHaveValue(draft);
      expect(await composer.evaluate(input => [input.selectionStart,input.selectionEnd])).toEqual([4,11]);
      expect((await rpc('dex:ai-ui-get')).width).toBe(originalWidth);
      receipts.push({ frame, state, shell });
      if (frame.window[0]===550)
        await win.screenshot({path:info.outputPath('appearance-compact-newtab-and-dexi.png'),scale:'css'});
    });
    expect(mock.requests).toHaveLength(0);
    await info.attach('newtab-dexi-dock-bounds', {body:JSON.stringify(receipts),contentType:'application/json'});
  } finally {
    if (owner) await owner.dispose().catch(() => {});
    try { if (run) await run.app.close(); } finally {
      if (run) await fs.rm(run.profile,{recursive:true,force:true,maxRetries:4,retryDelay:75});
      await mock.close();
    }
  }
});
