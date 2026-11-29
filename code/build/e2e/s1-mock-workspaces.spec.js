'use strict';
const { test, expect } = require('@playwright/test');
const { launchDexerion, closeFixtureApp } = require('./app');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

test('named workspace switches, moves, renames, restores lazily and safely returns tabs to Main', async () => {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'dex-s1mock-workspace-'));
  const mainUrl = 'about:blank#main', pinUrl = 'about:blank#pin', movedUrl = 'about:blank#moved';
  const open = () => launchDexerion({ profile, attempts: 1, chromiumSandbox: true, matchShell: true });
  let run;
  const call = (name, ...args) => run.win.evaluate(([key, params]) => window.dexerion.invoke(key, ...params), [name, args]);
  const state = () => call('dex:get-state');
  const urls = async () => (await state()).tabs.map(t => t.url);
  try {
    await fs.writeFile(path.join(profile, 'settings.json'), JSON.stringify({ restoreSession: true, welcomeDaily: false }));
    await fs.writeFile(path.join(profile, 'tabs.json'), JSON.stringify({ windows: [{
      accountId: 'default', activeIndex: 1, tabs: [{ url: pinUrl, pinned: true }, { url: mainUrl }, { url: movedUrl }],
    }] }));
    run = await open();
    await expect.poll(urls).toEqual([pinUrl, mainUrl, movedUrl]);
    const moving = (await state()).tabs.find(t => t.url === movedUrl);
    const project = (await call('dex:workspace-create', '  Research  ')).id;
    expect(project).toBeTruthy();
    expect((await state()).activeWorkspace).toBe(project);
    expect(await urls()).toEqual([pinUrl]);
    const finder = await call('dex:workspace-finder-tabs');
    expect(finder.tabs.find(t => t.id === moving.id)).toMatchObject({ workspaceId: 'main', workspaceName: 'Main' });
    expect(await call('dex:activate-tab', moving.id)).toBe(true);
    expect((await state()).activeWorkspace).toBe('main');
    expect((await state()).active).toBe(moving.id);
    expect(await call('dex:workspace-create', 'research')).toEqual({ error: 'A workspace already has that name.' });
    expect(await call('dex:workspace-switch', 'main')).toBe(true);
    await run.app.evaluate(({ Menu }) => {
      const original = Menu.prototype.popup;
      Menu.prototype.popup = function () {
        Menu.prototype.popup = original;
        const move = this.items.find(item => item.label === 'Move to workspace');
        move.submenu.items.find(item => item.label === 'Research').click();
      };
    });
    expect(await call('dex:tab-menu', moving.id)).toBe(true);
    expect(await urls()).toEqual([pinUrl, mainUrl]);
    expect(await call('dex:workspace-switch', project)).toBe(true);
    expect(await urls()).toEqual([pinUrl, movedUrl]);
    await call('dex:activate-tab', moving.id);
    expect(await call('dex:workspace-rename', project, 'Projects')).toEqual({ name: 'Projects' });
    // A non-shell internal page can use its usual API but cannot manage workspaces.
    await call('dex:new-tab', 'dexerion://history', false);
    const hidden = finder.tabs.find(t => t.url === mainUrl).id;
    await expect.poll(() => run.app.evaluate(({ webContents }, id) =>
      webContents.getAllWebContents().find(w => w.getURL() === 'dexerion://history')
        ?.executeJavaScript(`(async () => Promise.all([
          window.dexerion.invoke('dex:workspace-create','Unexpected'),
          window.dexerion.invoke('dex:workspace-finder-tabs'),
          window.dexerion.invoke('dex:activate-tab',${JSON.stringify(id)})
        ].map(call => call.then(() => 'allowed', err => err.message.includes('denied') ? 'denied' : 'error'))))()`)
    , hidden)).toEqual(['denied','denied','denied']);
    await call('dex:close-tab');
    // Select the moved tab explicitly; closing an active tab may select a shared pin.
    await call('dex:activate-tab', moving.id);
    await closeFixtureApp(run.app, 'Workspace restore');
    run = undefined;
    run = await open();
    await expect.poll(async () => (await state()).activeWorkspace).toBe(project);
    expect((await state()).workspaces).toContainEqual({ id: project, name: 'Projects' });
    await expect.poll(urls).toEqual([pinUrl, movedUrl]);
    await expect.poll(() => run.app.evaluate(({ webContents }) =>
      webContents.getAllWebContents().filter(w => w.getURL().startsWith('about:blank#')).map(w => w.getURL()))).toEqual([movedUrl]);
    const restored = (await state()).active;
    expect(await call('dex:workspace-remove', project)).toEqual({ ok: true });
    expect((await state()).activeWorkspace).toBe('main');
    expect((await state()).active).toBe(restored);
    expect(await urls()).toEqual([pinUrl, mainUrl, movedUrl]);
  } finally {
    try { if (run) await closeFixtureApp(run.app, 'Workspace fixture cleanup'); }
    finally { await fs.rm(profile, { recursive:true, force:true, maxRetries:5, retryDelay:150 }); }
  }
});
