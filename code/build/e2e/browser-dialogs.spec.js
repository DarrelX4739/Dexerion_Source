'use strict';

const { test, expect } = require('@playwright/test');
const fs = require('node:fs/promises');
const http = require('node:http');
const { launchDexerion } = require('./app');
const { popupWindow, activatePopup } = require('./popup-window-fixture');

test('About keeps release notes in Settings and themed confirmations protect history', async ({}, info) => {
  const fixture = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<!doctype html><title>History dialog fixture</title><h1>History fixture</h1>');
  });
  await new Promise(resolve => fixture.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + fixture.address().port + '/visited';
  let run;
  try {
    run = await launchDexerion({ attempts: 1 });
    const { app, win } = run;
    const invoke = (channel, ...args) => win.evaluate(([name, params]) => window.dexerion.invoke(name, ...params), [channel, args]);
    await invoke('dex:new-tab', url, false);
    const visited = async () => (await invoke('dex:history')).some(entry => entry.url === url);
    await expect.poll(visited).toBe(true);
    await invoke('dex:new-tab', 'dexerion://settings#about', false);
    const settings = expression => app.evaluate(({ webContents }, expression) => {
      const page = webContents.getAllWebContents().find(w => w.getURL().startsWith('dexerion://settings'));
      return page?.executeJavaScript(expression);
    }, expression);
    await expect.poll(() => settings('document.querySelector("#release-highlights")?.hidden')).toBe(false);
    await settings('document.querySelector("#release-highlights summary").click()');
    await expect.poll(() => settings('document.querySelector("#release-highlights[open] li")?.textContent')).toContain('Ask Dexi');

    for (const theme of ['dark', 'light']) {
      await invoke('dex:settings-save', { theme, accent: theme === 'dark' ? '#121212' : '#ffffff' });
      await settings('document.querySelector("#clear").click()');
      const prompt = await popupWindow(app, 'dialog.html');
      await expect(prompt.getByRole('dialog', { name: 'Clear visited pages and Top Sites for this profile?' })).toBeVisible();
      await expect(prompt.locator('html')).toHaveAttribute('data-theme', theme);
      const cancel = prompt.getByRole('button', { name: 'Cancel' });
      await expect(cancel).toBeFocused();
      await expect.poll(() => cancel.evaluate(button =>
        getComputedStyle(button).outlineColor === getComputedStyle(document.body).color)).toBe(true);
      await prompt.screenshot({ path: info.outputPath('history-confirmation-' + theme + '.png'), animations: 'disabled' });
      if (theme === 'light') {
        const native = await app.browserWindow(prompt);
        try {
          await native.evaluate(win => win.webContents.setZoomFactor(2));
          await expect.poll(() => prompt.evaluate(() => ({
            short: innerHeight < 170,
            wholeDialogScrolls: document.documentElement.scrollHeight > innerHeight,
            messageFits: document.querySelector('#content').scrollHeight === document.querySelector('#content').clientHeight,
          }))).toEqual({ short: true, wholeDialogScrolls: true, messageFits: true });
          await prompt.getByRole('button', { name: 'Clear history' }).scrollIntoViewIfNeeded();
          await expect(prompt.getByRole('button', { name: 'Clear history' })).toBeInViewport();
        } finally {
          await native.evaluate(win => win.webContents.setZoomFactor(1));
          await prompt.evaluate(() => window.scrollTo(0, 0));
          await native.dispose();
        }
      }
      const closed = prompt.waitForEvent('close');
      await activatePopup(app, prompt, theme === 'light' ? prompt.getByRole('button', { name: 'Clear history' }) : null);
      await closed;
      await expect.poll(visited).toBe(theme === 'dark');
    }
  } finally {
    try { if (run) await run.app.close(); }
    finally {
      if (run) await fs.rm(run.profile, { recursive: true, force: true });
      fixture.closeAllConnections();
      await new Promise(resolve => fixture.close(resolve));
    }
  }
});

test('the tab context menu supports pointer and keyboard without selecting a canceled action', async ({}, info) => {
  const { app, win, profile } = await launchDexerion({ attempts: 1 });
  try {
    const invoke = (channel, ...args) => win.evaluate(([name, params]) => window.dexerion.invoke(name, ...params), [channel, args]);
    await invoke('dex:settings-save', { theme: 'light', accent: '#ffffff' });
    const id = await invoke('dex:new-tab', 'dexerion://newtab', false);
    const tab = win.locator(`[data-tab-id="${id}"] .tab-select`);
    await tab.focus();
    await tab.press('Shift+F10');
    const menu = await popupWindow(app, 'ctxmenu.html');
    await expect(menu.getByRole('menu', { name: 'Tab actions' })).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: 'Pin tab' })).toBeFocused();
    await menu.keyboard.press('ArrowDown');
    const bookmark = menu.getByRole('menuitem', { name: /Bookmark all tabs/ });
    await expect(bookmark).toBeFocused();
    await expect.poll(() => bookmark.evaluate(item =>
      getComputedStyle(item).outlineColor === getComputedStyle(document.body).color)).toBe(true);
    await menu.screenshot({ path: info.outputPath('tab-context-menu.png'), animations: 'disabled' });
    const closed = menu.waitForEvent('close');
    await activatePopup(app, menu);
    await closed;
    const pinned = async () => (await invoke('dex:get-state')).tabs.find(item => item.id === id)?.pinned === true;
    expect(await pinned()).toBe(false);
    await tab.click({ button: 'right' });
    const again = await popupWindow(app, 'ctxmenu.html');
    await activatePopup(app, again, again.getByRole('menuitem', { name: 'Pin tab' }));
    await expect.poll(pinned).toBe(true);
  } finally {
    try { await app.close(); } finally { await fs.rm(profile, { recursive: true, force: true }); }
  }
});

test('Clear chat keeps the Cancel-first browser dialog open across a repeated Enter', async ({}, info) => {
  const { app, win, profile } = await launchDexerion({ attempts: 1, chromiumSandbox: true });
  try {
    await win.evaluate(() => window.dexerion.invoke('dex:ai-open'));
    const composer = win.locator('#ai-input');
    const message = win.locator('#ai-messages .ai-message.user');
    await composer.fill('List my tasks');
    await composer.press('Enter');
    await expect(win.locator('#ai-messages .ai-message.model')).toContainText('no open tasks');
    await expect(message).toHaveCount(1);

    async function openConfirmation() {
      await composer.fill('Clear this chat');
      await composer.press('Enter');
      const card = win.locator('#ai-ask');
      await expect(card).toContainText('Clear this chat?');
      await expect(card.getByRole('button', { name: 'Cancel' })).toBeFocused();
      await card.getByRole('button', { name: 'OK' }).click();
      const dialog = await popupWindow(app, 'dialog.html');
      await expect(dialog.getByText('Clear all messages from this chat?')).toBeVisible();
      await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
      return dialog;
    }

    const dialog = await openConfirmation();
    await dialog.evaluate(() => {
      window.ownedEnterReceipts = [];
      document.addEventListener('keydown', event => {
        if (event.key === 'Enter') window.ownedEnterReceipts.push([event.isTrusted, event.repeat, event.target.textContent]);
      }, true);
    });
    const input = await dialog.context().newCDPSession(dialog);
    try {
      for (let i = 0; i < 2; i++) {
        await input.send('Input.dispatchKeyEvent', {
          type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, autoRepeat: true,
        });
      }
      const receipts = await dialog.evaluate(() => window.ownedEnterReceipts);
      expect(receipts).toEqual([[true, true, 'Cancel'], [true, true, 'Cancel']]);
      await info.attach('repeat-receipts', { body: JSON.stringify(receipts), contentType: 'application/json' });
      await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
      await expect(message).toHaveCount(1);
      await input.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    } finally {
      await input.detach().catch(() => {});
    }
    const cancelledByKey = dialog.waitForEvent('close');
    await dialog.keyboard.press('Enter').catch(err => { if (!dialog.isClosed()) throw err; });
    await cancelledByKey;
    await expect(message).toHaveCount(1);

    const deliberate = await openConfirmation();
    const confirmedByPointer = deliberate.waitForEvent('close');
    await activatePopup(app, deliberate, deliberate.getByRole('button', { name: 'Confirm' }));
    await confirmedByPointer;
    await expect(message).toHaveCount(0);
  } finally {
    try { await app.close(); }
    finally { await fs.rm(profile, { recursive: true, force: true }); }
  }
});
