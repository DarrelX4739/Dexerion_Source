'use strict';
const { test, expect } = require('@playwright/test');
const { launchDexerion, closeFixtureApp } = require('./app');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

test('workspace dialog and cross-workspace finder operate through real shell controls', async ({}, info) => {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'dex-s1mock-workspace-'));
  let run;
  try {
    await fs.writeFile(path.join(profile,'settings.json'), JSON.stringify({ restoreSession:true, welcomeDaily:false }));
    // This read-only first-party page is restored asleep outside the active
    // workspace. Searching for it may not instantiate its web contents.
    const hidden = 'dexerion://history?qa=field-notes';
    await fs.writeFile(path.join(profile,'tabs.json'),JSON.stringify({windows:[{
      accountId:'default', activeIndex:0,tabs:[{url:'about:blank#active'},{url:hidden,title:'Field Journal'}]
    }]}));
    run = await launchDexerion({ profile, attempts:1, chromiumSandbox:true, matchShell:true });
    const { win, app } = run;
    await app.evaluate(({BrowserWindow}) => {
      const shell=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('/renderer/shell.html'));
      shell.unmaximize();
      shell.setContentSize(1080,700);
    });
    await expect.poll(()=>win.evaluate(()=>[innerWidth,innerHeight])).toEqual([1080,700]);
    const state = () => win.evaluate(() => window.dexerion.invoke('dex:get-state'));
    const hiddenPages = () => app.evaluate(({webContents},url) => webContents.getAllWebContents().filter(w=>w.getURL()===url).length,hidden);
    const workspace = win.locator('#workspace-btn');
    const dialog = win.getByRole('dialog',{name:'Workspaces',exact:true});
    await expect(workspace).toBeVisible();
    // The inline pin button must change only this tab, without switching,
    // closing, or duplicating it; a shared launch tile can immediately unpin.
    await workspace.focus();
    const current = (await state()).active;
    const row=win.locator('.tab.active'), pin=row.locator('[data-tab-action="pin"]');
    await row.hover();await expect(pin).toBeVisible();await pin.click();
    await expect(row).toHaveClass(/\bpinned\b/);await expect(pin).toHaveAttribute('aria-pressed','true');
    await pin.click();await expect(row).not.toHaveClass(/\bpinned\b/);
    expect((await state()).active).toBe(current);
    await workspace.click();await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('button',{name:'Main',exact:true})).toBeFocused();
    await dialog.getByLabel('New workspace',{exact:true}).fill('Studio');
    await dialog.getByRole('button',{name:'Create',exact:true}).click();
    await expect(dialog).toBeHidden();await expect(workspace).toHaveAccessibleName('Workspaces: Studio');
    const inStudio = await state();
    expect(inStudio.tabs.some(t=>t.url===hidden)).toBe(false);
    const project = inStudio.activeWorkspace;
    await workspace.click();await dialog.getByRole('button',{name:'Manage workspace: Studio'}).click();
    await dialog.getByLabel('Workspace name',{exact:true}).fill('Research');
    await dialog.getByRole('button',{name:'Save name'}).click();
    await expect(dialog.getByRole('button',{name:'Research',exact:true})).toBeVisible();
    await win.screenshot({path:info.outputPath('workspace-picker-native.png')});
    await dialog.getByRole('button',{name:'Manage workspace: Research'}).click();
    await dialog.getByRole('button',{name:'Remove workspace…'}).click();
    await expect(dialog.getByText('No tabs will close.',{exact:false})).toBeVisible();
    await dialog.getByRole('button',{name:'Keep workspace'}).click();
    await dialog.getByRole('button',{name:'Back',exact:true}).click();
    await dialog.getByRole('button',{name:'Close workspaces'}).click();
    await expect(dialog).toBeHidden();await expect(workspace).toBeFocused();
    expect((await state()).activeWorkspace).toBe(project);
    // User-visible menu entry; no test-only direct dispatch into shell logic.
    await win.getByRole('button',{name:'Open menu',exact:true}).click();
    await win.getByRole('button',{name:/Find open tab/}).click();
    const finder=win.locator('#tab-finder'), query=finder.getByRole('combobox');
    await expect(finder).toBeVisible();await query.fill('field-notes');
    const result=finder.getByRole('option');await expect(result).toHaveCount(1);
    await expect(result).toContainText('Main');expect(await hiddenPages()).toBe(0);
    await win.screenshot({path:info.outputPath('workspace-find-native.png')});
    await query.press('Enter');await expect(finder).toBeHidden();
    await expect.poll(async()=>(await state()).activeWorkspace).toBe('main');
    await expect.poll(hiddenPages).toBe(1);
    await expect(workspace).toHaveAccessibleName('Workspaces: Main');
    await workspace.click();await dialog.getByRole('button',{name:'Manage workspace: Research'}).click();
    await dialog.getByRole('button',{name:'Remove workspace…'}).click();
    await dialog.getByRole('button',{name:'Remove workspace',exact:true}).click();
    await expect(dialog.getByRole('button',{name:'Research',exact:true})).toHaveCount(0);
    expect((await state()).workspaces).toHaveLength(1);
    await dialog.getByRole('button',{name:'Close workspaces'}).click();
    await expect(workspace).toBeFocused();
  } finally {
    try { if (run) await closeFixtureApp(run.app,'Workspace UI'); } finally {
      await fs.rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:150});
    }
  }
});
