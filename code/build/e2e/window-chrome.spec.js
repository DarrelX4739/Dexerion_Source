'use strict';
const { test, expect } = require('@playwright/test');
const { launchDexerion } = require('./app');
const { checkBackgroundPaint } = require('./background-paint-fixture');
const fs = require('node:fs');

async function withWindow(fn, args = []) {
  const run = await launchDexerion({ attempts: 1, args });
  try { await fn(run); }
  finally {
    try { await run.app.close(); }
    finally { fs.rmSync(run.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
  }
}

async function chromeGeometry(win) {
  return win.evaluate(() => {
    const overlay = navigator.windowControlsOverlay.getTitlebarAreaRect();
    const rect = selector => {
      const r = document.querySelector(selector).getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, height: r.height };
    };
    const controls = document.getElementById('toolbar-controls');
    const drag = document.getElementById('window-drag-handle');
    const body = document.documentElement;
    return {
      viewportWidth: innerWidth,
      safe: { left: overlay.left, right: overlay.right, top: overlay.top, height: overlay.height },
      toolbar: rect('#toolbar'),
      rail: rect('#tabstrip'),
      railSettings: rect('#rail-settings-btn'),
      workspace: rect('#workspace-btn'),
      controls: rect('#toolbar-controls'),
      menu: rect('#menu-btn'),
      profile: rect('#account-btn'),
      profileStyle: getComputedStyle(document.getElementById('account-btn')).webkitAppRegion,
      drag: rect('#window-drag-handle'),
      address: rect('#omnibox'),
      locationField: rect('.location-field'),
      lock: rect('#lock'),
      dragStyle: getComputedStyle(drag).webkitAppRegion,
      controlsStyle: getComputedStyle(controls).webkitAppRegion,
      chrome: Number.parseInt(body.style.getPropertyValue('--chrome-h'), 10),
    };
  });
}

function expectCaptionLayout(geometry, addressMode) {
  expect(geometry.safe.height).toBeGreaterThan(0);
  expect(geometry.safe.right - geometry.safe.left).toBeLessThan(geometry.viewportWidth);
  expect(geometry.toolbar.top).toBe(0);
  expect(geometry.rail.top).toBe(0);
  expect(geometry.toolbar.height).toBeGreaterThanOrEqual(geometry.safe.height);
  expect(geometry.drag.height).toBeGreaterThanOrEqual(geometry.safe.height - 2);
  for (const control of [geometry.controls, geometry.menu, geometry.profile, geometry.drag]) {
    expect(control.left).toBeGreaterThanOrEqual(geometry.safe.left - 1);
    expect(control.right).toBeLessThanOrEqual(geometry.safe.right + 1);
  }
  // Identity and editable URL share the S-Release field on both rows; neither
  // can be hidden under a window caption, a scrolled command or its neighbour.
  const { locationField: field, address, lock } = geometry;
  for (const part of [lock, address]) {
    expect(part.height).toBeGreaterThan(0);
    expect(part.left).toBeGreaterThanOrEqual(field.left - 1);
    expect(part.right).toBeLessThanOrEqual(field.right + 1);
    expect(part.top).toBeGreaterThanOrEqual(field.top - 1);
    expect(part.bottom).toBeLessThanOrEqual(field.bottom + 1);
  }
  expect(lock.right).toBeLessThanOrEqual(address.left + 1);
  if (addressMode === 'inline') {
    const addressCenter = geometry.address.top + geometry.address.height / 2;
    const captionCenter = geometry.safe.top + geometry.safe.height / 2;
    expect(Math.abs(addressCenter - captionCenter)).toBeLessThanOrEqual(3);
  } else {
    // Only the command strip and its Menu/drag area share the native row.
    // The omnibox must clear both the caption hit area and the command strip.
    expect(geometry.address.top).toBeGreaterThanOrEqual(geometry.safe.top + geometry.safe.height - 1);
    expect(geometry.address.top).toBeGreaterThanOrEqual(geometry.controls.bottom - 1);
    expect(geometry.address.bottom).toBeLessThanOrEqual(geometry.toolbar.bottom);
    expect(geometry.address.right).toBeLessThanOrEqual(geometry.toolbar.right);
    expect(geometry.address.left).toBeGreaterThanOrEqual(geometry.rail.right - 1);
    expect(geometry.address.right - geometry.address.left).toBeGreaterThan(150);
  }
  expect(geometry.chrome).toBeGreaterThanOrEqual(Math.floor(geometry.toolbar.bottom));
  expect(geometry.dragStyle).toBe('drag');
  expect(geometry.controlsStyle).toBe('no-drag');
  expect(geometry.profile.left - geometry.menu.right).toBeGreaterThanOrEqual(4);
  expect(geometry.profile.right).toBeLessThanOrEqual(geometry.drag.left + 1);
  expect(geometry.profileStyle).toBe('no-drag');
}

async function expectPageBelowChrome(app, win) {
  await expect.poll(async () => {
    const { chrome } = await chromeGeometry(win);
    return app.evaluate(({ BrowserWindow }, top) => {
      const owner = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('/shell.html'));
      const page = owner?.contentView.children.find(view => view.webContents?.getURL() === 'dexerion://newtab');
      const bounds = page?.getBounds();
      return Boolean(bounds && bounds.height > 0 && bounds.y === top &&
        bounds.y + bounds.height === owner.getContentBounds().height);
    }, chrome);
  }).toBe(true);
}

// Measure the actual attached New Tab child, not the shell behind it or a page
// reconstructed from the HTML. Only this new, disposable profile is sampled.
async function checkNewTabGutter(app, { theme, accent, compact, output }) {
  const observe = async capture => app.evaluate(async ({ BrowserWindow }, { theme, compact, capture }) => {
    const owner = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('/shell.html'));
    const view = owner?.contentView.children.find(v => v.webContents?.getURL() === 'dexerion://newtab');
    if (!view?.getVisible()) return null;
    const contents = view.webContents;
    const geometry = await contents.executeJavaScript(`(async () => {
      const [latin, extended] = await Promise.all([
        document.fonts.load('530 16px "Dexerion Sans Orbit"', 'Dexerion'),
        document.fonts.load('385 16px "Dexerion Sans Orbit"', 'Łř'),
      ]);
      await document.fonts.ready;
      const selectors = ['.mark .crest', '.mark h1', '.clockline', '.cmd', '#tasks-panel'];
      const rects = selectors.map(s => document.querySelector(s)?.getBoundingClientRect());
      if (rects.some(r => !r || r.width <= 0)) return null;
      const [crest, title, clock, search, tasks] = rects;
      const quote = document.querySelector('.daylight').getBoundingClientRect();
      const type = getComputedStyle(document.querySelector('.mark h1'));
      const backdrop = getComputedStyle(document.body);
      const time = document.querySelector('#clock'), date = document.querySelector('#date');
      const timeStyle = getComputedStyle(time), dateStyle = getComputedStyle(date);
      const timeBounds = time.getBoundingClientRect(), dateBounds = date.getBoundingClientRect();
      const quoteStyle = getComputedStyle(document.querySelector('#quote'));
      return { datesTogether: timeBounds.right < dateBounds.left && Math.abs(timeBounds.top - dateBounds.top) <= 1 &&
        Boolean(date.textContent.trim()) && timeStyle.fontFamily === dateStyle.fontFamily && timeStyle.fontSize === dateStyle.fontSize,
        quoteFont: quoteStyle.fontFamily, quoteSize: parseFloat(quoteStyle.fontSize),
        authorSize: parseFloat(getComputedStyle(document.querySelector('#author')).fontSize),
        logoWidth: crest.width, timeSize: parseFloat(timeStyle.fontSize), searchHeight: search.height,
        markSize: parseFloat(type.fontSize), font: type.fontFamily, wordmark: type.textTransform,
        fontWeight: Number(type.fontWeight),
        filesLoaded: [latin,extended].every(faces => faces.some(face => face.family.includes('Dexerion Sans Orbit') && face.status === 'loaded')),
        tracking: parseFloat(type.letterSpacing) / parseFloat(type.fontSize),
        backdrop: backdrop.backgroundImage, backgroundAnimation: backdrop.animationName,
        accent: backdrop.getPropertyValue('--accent').trim(),
        center: rects.map(r => r.left + r.width/2), width: document.documentElement.clientWidth,
        inOrder: clock.top >= title.bottom && search.top >= clock.bottom && tasks.top >= search.bottom,
        quoteAbove: quote.top <= crest.top, quoteLeft: quote.left <= 25,
        noStars: !document.querySelector('#starred, #starred-title'),
        scroll: document.documentElement.scrollWidth, theme: document.documentElement.dataset.theme };
    })()`);
    if (!capture || !geometry || geometry.theme !== theme) return geometry;
    // CDP captures this internal page only, not the desktop or other windows.
    const debug = contents.debugger;
    const ownAttach = !debug.isAttached();
    try {
      if (ownAttach) debug.attach('1.3');
      const shot = await debug.sendCommand('Page.captureScreenshot', {
        format:'png', captureBeyondViewport:false,
      });
      return shot.data;
    } finally { if (ownAttach && debug.isAttached()) debug.detach(); }
  }, { theme, compact, capture });
  await expect.poll(async () => {
    const g = await observe(false);
    return Boolean(g && g.theme === theme && g.width === g.scroll &&
      g.center.every(v => Math.abs(v - g.width / 2) <= 1) && g.inOrder && g.quoteAbove && g.quoteLeft && g.noStars);
  }, { message: theme + ' New Tab controls center without displacing the upper-left quote or overflowing' }).toBe(true);
  const visual = await observe(false);
  expect(visual.font).toContain('Dexerion Sans Orbit');
  expect(visual.wordmark).toBe('uppercase');
  expect(visual.filesLoaded).toBe(true);
  expect(visual.fontWeight).toBe(530);
  expect(visual.datesTogether).toBe(true);
  expect(visual.quoteFont).toContain('Dexerion Sans Orbit');
  expect(visual).toMatchObject(compact
    ? { quoteSize:16.2, authorSize:11.7, markSize:27, logoWidth:51, timeSize:16.65, searchHeight:60 }
    : { quoteSize:19.35, authorSize:13.5, markSize:34.2, logoWidth:70, timeSize:18.9, searchHeight:60 });
  expect(visual.tracking).toBeCloseTo(.14, 3);
  expect(visual.backdrop.match(/radial-gradient/g)).toHaveLength(2);
  expect(visual.backgroundAnimation).toBe('none');
  if (accent) expect(visual.accent.toLowerCase()).toBe(accent);
  const png = Buffer.from(await observe(true), 'base64');
  expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  fs.writeFileSync(output, png);
}

test('native caption controls leave room for the address and page at wide and compact sizes', async ({}, testInfo) => {
  test.skip(!['win32', 'linux'].includes(process.platform), 'Native overlay is enabled on Windows and Linux.');
  await withWindow(async ({ app, win }) => {
    const root = win.locator('html');
    const drag = win.locator('#window-drag-handle');
    await expect(win.locator('#window-titlebar')).toHaveCount(0);
    await expect(drag).toBeVisible();
    const rail = win.locator('#tabstrip');
    const setRail = railMode => win.evaluate(mode => window.DexSidebarRailSettings.apply({ railMode:mode }),railMode);
    await setRail('compact');
    await expect(rail).toHaveCSS('width','54px');
    await expect(win.locator('#tabs .tab .fav').first()).toHaveCSS('width','19px');
    await expect(win.locator('#newtab-btn svg')).toHaveCSS('width','18px');
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('/shell.html')).setContentSize(1040, 650);
    });
    await expect.poll(() => win.evaluate(() => innerWidth)).toBe(1040);
    await win.evaluate(() => window.dexerion.invoke('dex:new-tab', 'dexerion://newtab', false));
    await expect(async () => expectCaptionLayout(await chromeGeometry(win), 'inline')).toPass({ timeout: 6000 });
    await expectPageBelowChrome(app, win);
    await checkNewTabGutter(app, { theme:'dark', compact:false,
      output:testInfo.outputPath('appearance-dark-newtab-centered.png') });
    await setRail('expanded');
    await expect(rail).toHaveCSS('width','230px');
    await expect(win.locator('#tabs .tab .t').first()).toHaveCSS('font-size','13.95px');
    await setRail('compact');

    await win.evaluate(() => window.dexerion.invoke('dex:settings-save', { theme: 'light', accent: '#28516a' }));
    await expect(root).toHaveAttribute('data-theme', 'light');
    await expect(async () => expectCaptionLayout(await chromeGeometry(win), 'inline')).toPass({ timeout: 6000 });

    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('/shell.html')).setContentSize(610, 450);
    });
    await expect.poll(() => win.evaluate(() => innerWidth)).toBe(610);
    // A viewport resize is delivered before the native caption safe rect on
    // some Linux window managers. Wait for the whole invariant, without
    // accepting an unreserved overlay or changing the product behavior.
    await expect(async () => expectCaptionLayout(await chromeGeometry(win), 'compact')).toPass({ timeout: 6000 });
    await expectPageBelowChrome(app, win);
    await checkNewTabGutter(app, { theme:'light', accent:'#28516a', compact:true,
      output:testInfo.outputPath('appearance-light-compact-newtab-centered.png') });
    const menu = win.getByRole('button', { name: 'Open menu' });
    await menu.click();
    await expect(menu).toHaveAttribute('aria-expanded', 'true');
    await win.locator('#omnibox').click();
    await expect(menu).toHaveAttribute('aria-expanded', 'false');
    await expect(win.locator('#omnibox')).toBeFocused();
    await expect(win.locator('#rail-settings-btn')).toBeVisible();

    // Actual Windows/Linux runner bounds above, plus a left-caption layout
    // exercise for desktops where neither runner actually has the left edge.
    await win.evaluate(() => {
      const root = document.documentElement;
      root.setAttribute('data-window-caption-left', '');
      root.style.setProperty('--window-caption-x', '125px');
      root.style.setProperty('--window-caption-width', 'calc(100vw - 125px)');
    });
    const left = await chromeGeometry(win);
    expect(left.controls.left).toBeGreaterThanOrEqual(125);
    expect(left.railSettings.top).toBeGreaterThanOrEqual(left.safe.height);
    expect(left.workspace.top).toBeGreaterThanOrEqual(left.safe.height);
    expect(left.toolbar.top).toBe(0);
    await win.evaluate(() => {
      const root = document.documentElement;
      root.toggleAttribute('data-window-caption-left', navigator.windowControlsOverlay.getTitlebarAreaRect().x > 4);
      root.style.removeProperty('--window-caption-x');
      root.style.removeProperty('--window-caption-width');
    });

    const fullscreen = () => win.evaluate(() => window.dexerion.invoke('dex:browser-command', 'fullscreen'));
    await fullscreen();
    await expect(drag).toBeHidden();
    await expect.poll(async () => (await win.locator('#toolbar').boundingBox()).y).toBe(0);
    await fullscreen();
    await expect(drag).toBeVisible();
    await expect(async () => expectCaptionLayout(await chromeGeometry(win), 'compact')).toPass({ timeout: 6000 });
    await expectPageBelowChrome(app, win);
  });
});

test('system titlebar can be restored at launch', async () => {
  await withWindow(async ({ win }) => {
    await expect(win.locator('#window-drag-handle')).toBeHidden();
    await expect(win.locator('#toolbar')).toBeVisible();
    await expect.poll(async () => (await win.locator('#toolbar').boundingBox()).y).toBe(0);
    expect(await win.evaluate(() => navigator.windowControlsOverlay?.visible ?? false)).toBe(false);
  }, ['--native-titlebar']);
});

test('Adaptive GPU paints a background document after minimizing and restoring its window', async () => {
  test.skip(!['win32', 'linux'].includes(process.platform), 'Native minimize and Desktop test matrix cover Windows and Linux.');
  await checkBackgroundPaint({ minimize: true });
});
