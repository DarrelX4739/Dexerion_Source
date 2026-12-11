'use strict';

const { test, expect } = require('@playwright/test');
const fs = require('node:fs/promises');
const http = require('node:http');
const { launchDexerion } = require('./app');
const { clickOption, optionsEval } = require('./options-menu-fixture');
const { activatePopup, popupWindow } = require('./popup-window-fixture');

const menuFlag = window => ({ visible: window.isMenuBarVisible(), autoHide: window.isMenuBarAutoHide() });
const hiddenMenu = { visible: false, autoHide: false };
const focusedAction = app => optionsEval(app, 'document.activeElement.dataset.m');

function sendKeys(owner, target, inputs) {
  return owner.evaluate((window, { target, inputs }) => {
    const contents = target === 'shell' ? window.webContents : window.contentView.children.find(
      view => view.getVisible?.() && view.webContents?.getURL().includes(target)
    )?.webContents;
    if (!contents) throw new Error('Missing keyboard target ' + target);
    window.focus();
    contents.focus();
    for (const event of inputs) contents.sendInputEvent(event);
  }, { target, inputs });
}

const key = (keyCode, modifiers = []) => ['keyDown', 'keyUp'].map(type => ({ type, keyCode, modifiers }));

function typeInFocusedSurface(owner, keyCode) {
  return owner.evaluate((window, keyCode) => {
    const contents = [window.webContents, ...window.contentView.children.map(view => view.webContents)]
      .find(contents => contents?.isFocused());
    if (!contents) throw new Error('The window has no focused web contents');
    contents.sendInputEvent({ type: 'keyDown', keyCode });
    contents.sendInputEvent({ type: 'char', keyCode });
    contents.sendInputEvent({ type: 'keyUp', keyCode });
  }, keyCode);
}

test('Dexerion menu owns Alt and F10 while browser accelerators keep reaching the active window', async () => {
  const server = http.createServer((_request, response) => {
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end('<!doctype html><title>Menu fixture</title><main><a href="/next">Page menu target</a><p><input id="page-input" aria-label="Page input"></p></main>');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/`;
  let run;
  try {
    run = await launchDexerion({ attempts: 1 });
    const { app, win } = run;
    const owner = await app.browserWindow(win);
    const toggle = win.getByRole('button', { name: 'Open menu' });
    await toggle.waitFor();
    await win.evaluate(url => window.dexerion.invoke('dex:new-tab', url, false), url);
    await expect.poll(() => owner.evaluate((window, url) => window.contentView.children.some(
      view => view.getVisible?.() && view.webContents?.getURL() === url), url)).toBe(true);

    if (process.platform === 'darwin') {
      expect(await app.evaluate(({ Menu }) => Boolean(Menu.getApplicationMenu()))).toBe(true);
    } else {
      expect(await owner.evaluate(menuFlag)).toEqual(hiddenMenu);
      await toggle.focus();
      await sendKeys(owner, 'shell', key('F10'));
      await expect.poll(() => focusedAction(app)).toBe('settings');
      await expect(toggle).toHaveAttribute('aria-expanded', 'true');
      await sendKeys(owner, 'options-menu.html', key('F10'));
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      await expect(toggle).toBeFocused();

      await sendKeys(owner, url, [key('Alt')[0], ...key('Left', ['alt']), key('Alt')[1]]);
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      const page = script => owner.evaluate((window, { url, script }) => window.contentView.children.find(
        view => view.webContents?.getURL() === url).webContents.executeJavaScript(script), { url, script });
      await page('document.querySelector("#page-input").focus()');
      await sendKeys(owner, url, key('Alt'));
      await expect.poll(() => focusedAction(app)).toBe('settings');
      expect(await owner.evaluate(menuFlag)).toEqual(hiddenMenu);
      await sendKeys(owner, 'options-menu.html', key('Escape'));
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      await typeInFocusedSurface(owner, 'a');
      await expect.poll(() => page('document.querySelector("#page-input").value')).toBe('a');

      await win.evaluate(() => window.dexerion.invoke('dex:ai-open'));
      const composer = win.getByRole('textbox', { name: 'Ask Dexi', exact: true });
      await composer.focus();
      await sendKeys(owner, 'shell', key('F10'));
      await expect.poll(() => focusedAction(app)).toBe('settings');
      await sendKeys(owner, 'options-menu.html', key('F10'));
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      await expect(composer).toBeFocused();
      await typeInFocusedSurface(owner, 'b');
      await expect(composer).toHaveValue('b');
      await win.locator('#ai-btn').click();
    }

    await toggle.press('Enter');
    await expect.poll(() => focusedAction(app)).toBe('settings');
    await sendKeys(owner, 'options-menu.html', key('End'));
    await expect.poll(() => focusedAction(app)).toBe('quit');
    await sendKeys(owner, 'options-menu.html', key('Up'));
    await expect.poll(() => focusedAction(app)).toBe('close-window');
    await sendKeys(owner, 'options-menu.html', key('Escape'));
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(toggle).toBeFocused();

    await toggle.click();
    await expect.poll(() => optionsEval(app, '[...document.querySelectorAll("#dmenu [data-m]")].map(b=>b.dataset.m)')).toEqual([
      'settings', 'extensions', 'accounts', 'downloads', 'history',
      'new-tab', 'new-window', 'new-private-window', 'reopen-tab',
      'fullscreen', 'minimize-window', 'maximize-restore-window', 'close-window', 'quit',
    ]);
    const layers = await owner.evaluate((window, url) => {
      const children = window.contentView.children;
      const tab = children.find(view => view.webContents?.getURL() === url);
      const options = children.find(view => view.webContents?.getURL().includes('options-menu.html'));
      return { tabVisible: tab?.getVisible(), optionsAbove: children.indexOf(options) > children.indexOf(tab) };
    }, url);
    expect(layers).toEqual({ tabVisible: true, optionsAbove: true });
    await sendKeys(owner, 'options-menu.html', key('Escape'));
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');

    const modifier = process.platform === 'darwin' ? 'meta' : 'control';
    const newWindow = app.waitForEvent('window');
    await sendKeys(owner, url, key('N', [modifier]));
    const second = await newWindow;
    const secondMenu = second.getByRole('button', { name: 'Open menu' });
    if (process.platform !== 'darwin') {
      const native = await app.browserWindow(second);
      expect(await native.evaluate(menuFlag)).toEqual(hiddenMenu);
    }
    await secondMenu.click();
    await expect.poll(() => optionsEval(app, 'Boolean(document.querySelector("[data-m=close-window]"))')).toBe(true);
    const secondClosed = second.waitForEvent('close');
    expect(await clickOption(app, 'close-window')).toBe(true);
    await secondClosed;
    await expect(toggle).toBeVisible();

    await owner.evaluate((window, url) => {
      const page = window.contentView.children.find(view => view.webContents?.getURL() === url).webContents;
      window.focus();
      page.focus();
      const at = { x: 45, y: 17, button: 'right', clickCount: 1 };
      page.sendInputEvent({ type: 'mouseDown', ...at });
      page.sendInputEvent({ type: 'mouseUp', ...at });
    }, url);
    const contextMenu = await popupWindow(app, 'ctxmenu.html');
    await expect(contextMenu.getByRole('menu', { name: 'Page actions' })).toBeVisible();
    await expect(contextMenu.getByRole('menuitem', { name: 'Open link in new tab' })).toBeFocused();
    if (process.platform !== 'darwin') {
      const native = await app.browserWindow(contextMenu);
      expect(await native.evaluate(menuFlag)).toEqual(hiddenMenu);
    }
    const contextClosed = contextMenu.waitForEvent('close');
    await activatePopup(app, contextMenu);
    await contextClosed;
  } finally {
    try { if (run) await run.app.close(); }
    finally {
      if (run) await fs.rm(run.profile, { recursive: true, force: true });
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
  }
});
