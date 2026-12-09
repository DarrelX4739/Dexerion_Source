'use strict';
const { test, expect } = require('@playwright/test');
const { launchDexerion } = require('./app');
const { clickOption } = require('./options-menu-fixture');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('an enabled bookmarks bar shows the first page bookmarked through the existing browser menu', async () => {
  const fixture = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<!doctype html><title>Dexerion bookmark fixture</title><main>Local fixture</main>');
  });
  await new Promise(resolve => fixture.listen(0, '127.0.0.1', resolve));
  let run;
  try {
    run = await launchDexerion({ attempts: 1 });
    const { win, app } = run;
    const invoke = (name, ...args) => win.evaluate(([id, params]) => window.dexerion.invoke(id, ...params), [name, args]);
    await expect.poll(async () => Boolean((await invoke('dex:get-state')).active)).toBe(true);
    const bar = win.locator('#bookmarkbar');
    await expect(bar).toBeHidden();
    await invoke('dex:settings-save', { showBookmarksBar: true });
    await expect(bar.getByRole('link', { name: 'Manage bookmarks' })).toBeVisible();
    const url = 'http://127.0.0.1:' + fixture.address().port + '/bookmark';
    await invoke('dex:new-tab', url, false);
    await expect.poll(async () => {
      const s = await invoke('dex:get-state');
      return s.tabs.find(t => t.id === s.active)?.title;
    }).toBe('Dexerion bookmark fixture');
    await expect(win.locator('#bookmark-btn')).toHaveCount(0);
    await win.locator('#menu-btn').click();
    await expect(win.locator('#menu-btn')).toHaveAttribute('aria-expanded','true');
    await expect.poll(()=>clickOption(app,'bookmark')).toBe(true);
    await expect(bar.getByText('Dexerion bookmark fixture')).toBeVisible();
    await expect.poll(async () => (await invoke('dex:get-state')).bookmarks.roots.bar.some(b => b.url === url && !b.id.startsWith('tmp'))).toBe(true);
    await invoke('dex:settings-save', { showBookmarksBar: false });
    await expect(bar).toBeHidden();
    await invoke('dex:settings-save', { showBookmarksBar: true });
    const shortcut = bar.getByRole('link', { name: 'Dexerion bookmark fixture' });
    await expect(shortcut).toBeVisible();
    const target = await invoke('dex:new-tab', 'about:blank', false);
    await shortcut.focus();
    await expect(shortcut).toBeFocused();
    await shortcut.press('Enter');
    await expect.poll(async () => {
      const state = await invoke('dex:get-state');
      return [state.active, state.tabs.find(t => t.id === target)?.url];
    }).toEqual([target, url]);
  } finally {
    try { if (run) await run.app.close(); }
    finally {
      if (run) fs.rmSync(run.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 });
      fixture.closeAllConnections();
      await new Promise(resolve => fixture.close(resolve));
    }
  }
});

// Turn 19 measured attach/native/native/attach. Add one balanced block
// in reverse order, without enlarging any run or changing either cohort.
const pairedCohorts = process.env.DEX_E2E_BOOKMARK_PAIR_BLOCK === '2'
  ? ['paired-native-3', 'paired-attach-3', 'paired-attach-4', 'paired-native-4']
  : ['paired-attach-1', 'paired-native-1', 'paired-native-2', 'paired-attach-2'];
const cohorts = process.env.DEX_E2E_BOOKMARK_NATIVE_ONE === '1' ? ['native-bookmark-one'] :
  process.env.DEX_E2E_BOOKMARK_NATIVE_PAIR === '1' ? pairedCohorts :
  process.env.DEX_E2E_BOOKMARK_COHORT === '1' ? ['bookmark', 'bookmark-one'] : ['bookmark'];
for (const cohort of cohorts) {
const paired = pairedCohorts.includes(cohort);
const nativeOne = cohort === 'native-bookmark-one';
const matchedNative = nativeOne && process.env.DEX_E2E_BOOKMARK_NATIVE_MATCHED === '1';
const settledNative = nativeOne && !matchedNative;
test('nested bookmark folders organize links without moving the bar or mixing profiles across restart' +
  (paired ? ' (paired two-window restart: '+cohort+')' :
    nativeOne ? (matchedNative ? ' (matched one-window native witness)' : ' (settled one-window native witness)') :
    cohort === 'bookmark-one' ? ' (one open window at restart, diagnostic comparison)' : ''), async ({},info) => {
  test.skip(matchedNative && (process.platform !== 'win32' || Boolean(process.env.DEX_E2E_PACKAGED_EXECUTABLE)),
    'Matched witness requires owned Windows source Electron');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'dexerion-bookmark-folders-'));
  const favicon = 'data:image/png;base64,fixture';
  const alphaUrl = 'https://bookmarks.example/alpha?q=a#inside';
  const pinnedUrl = 'https://bookmarks.example/pinned';
  const invokeOn = (shell, name, ...args) => shell.evaluate(([id, params]) => window.dexerion.invoke(id, ...params), [name, args]);
  let run;
  const pairedResult = paired || nativeOne ? { cohort, freshAttachmentAttempts:0, fixtureReady:false, cleanExit:false,
    appWrittenFixture:false, restartAttachmentAttempts:0, restoreValidated:false, native:null,
    ...(matchedNative ? { comparison:'bookmark-one', expectedSavedWindows:2, preQuitSettle:false } : {}) } : null;
  function savePairedPhase(phase) {
    const file=info.outputPath(nativeOne?'bookmark-one-native-progress.ndjson':'bookmark-pair-progress.ndjson');
    fs.mkdirSync(path.dirname(file),{recursive:true});
    const fields=JSON.stringify({phase,...pairedResult});
    fs.appendFileSync(file,fields+'\n');
    console.log((nativeOne?'[bookmark-one-native-phase] ':'[bookmark-restart-pair-phase] ')+fields);
  }
  async function openLibrary(shell, alreadyOpen = false) {
    await expect.poll(async () => Boolean((await invokeOn(shell, 'dex:get-state')).active)).toBe(true);
    const handle = await run.app.browserWindow(shell);
    const owner = await handle.evaluate(w => w.id);
    await handle.dispose();
    const ui = (source) => run.app.evaluate(({ BrowserWindow }, [id, js]) => {
      const window = BrowserWindow.fromId(id);
      const view = window?.contentView.children.find(child => /^dexerion:\/\/bookmarks(?:[/?#]|$)/.test(child.webContents?.getURL() || ''));
      return view?.getVisible() ? view.webContents.executeJavaScript(js) : null;
    }, [owner, source]);
    if (!alreadyOpen) await invokeOn(shell, 'dex:new-tab', 'dexerion://bookmarks', false);
    await expect.poll(() => ui('Boolean(document.querySelector("#bookmark-folder-new")?.onclick)')).toBe(true);
    return ui;
  }
  const librarySelected = (state, accountId) => state?.account?.id === accountId &&
    Boolean(state.tabs?.some(tab => tab.id === state.active && /^dexerion:\/\/bookmarks(?:[/?#]|$)/.test(tab.url)));
  const click = async (ui, selector) => {
    await expect.poll(() => ui(`(() => {
      const control = document.querySelector(${JSON.stringify(selector)});
      if (!control?.checkVisibility()) return false;
      control.click(); return true;
    })()`)).toBe(true);
    return true;
  };
  const submit = async (ui, name, destination) => {
    await expect.poll(() => ui('document.getElementById("folder-editor").open')).toBe(true);
    await ui(`(() => {
      if (${name !== null}) document.getElementById('folder-name').value = ${JSON.stringify(name)};
      if (${destination !== undefined}) document.getElementById('folder-destination').value = ${JSON.stringify(destination ?? null)};
      document.getElementById('folder-editor-form').requestSubmit();
    })()`);
    await expect.poll(() => ui('document.getElementById("folder-editor").open')).toBe(false);
  };
  const deny = (ui, channel, ...args) => ui(
    `window.dexerion.invoke(${JSON.stringify(channel)}, ...${JSON.stringify(args)}).then(() => 'unexpected success', err => err.message)`);
  try {
    if (paired || nativeOne) {
      pairedResult.freshAttachmentAttempts=1;
      savePairedPhase('fresh-attempt');
    }
    run = await launchDexerion({ attempts: 1, profile, startupProbe: (paired?'bookmark':nativeOne?'bookmark-one':cohort) + ':fresh' });
    const shell = run.win;
    const ui = await openLibrary(shell);
    const state = () => invokeOn(shell, 'dex:get-state');
    if (settledNative) {
      let rows;
      try { rows=JSON.parse(fs.readFileSync(path.join(profile,'tabs.json'),'utf8')).windows; }
      catch (error) { if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error; }
      pairedResult.afterDefaultOpen={selected:librarySelected(await state(),'default'),
        rowCount:Array.isArray(rows)?rows.length:null};
      savePairedPhase('default-library-opened');
    }
    await invokeOn(shell, 'dex:settings-save', { showBookmarksBar: true });
    await invokeOn(shell, 'dex:bookmark-add', { title: 'Pinned link', url: pinnedUrl, favicon, folder: 'bar' });
    await invokeOn(shell, 'dex:bookmark-add', { title: 'Alpha', url: alphaUrl, favicon });
    await expect.poll(() => ui('document.getElementById("other").textContent')).toContain('Alpha');
    const folder = async name => (await state()).bookmarks.tabFolders?.find(f => f.name === name);
    const waitFolder = async name => {
      await expect.poll(async () => Boolean(await folder(name))).toBe(true);
      return folder(name);
    };

    expect(await click(ui, '#bookmark-folder-new')).toBe(true);
    await submit(ui, 'Work');
    const parent = await waitFolder('Work');
    expect(parent.parentId).toBeNull();

    expect(await click(ui, '[aria-label="New subfolder in Work"]')).toBe(true);
    await expect.poll(() => ui('document.getElementById("folder-destination").value')).toBe(parent.id);
    await submit(ui, 'Reports');
    const reports = await waitFolder('Reports');
    expect(reports.parentId).toBe(parent.id);

    expect(await click(ui, '#bookmark-folder-new')).toBe(true);
    await submit(ui, 'Travel');
    const travel = await waitFolder('Travel');

    expect(await click(ui, '[aria-label="Move bookmark Alpha"]')).toBe(true);
    await expect.poll(() => ui('[...document.getElementById("folder-destination").options].map(o => o.textContent)')).toContain('Work › Reports');
    await submit(ui, null, reports.id);
    await expect.poll(async () => (await state()).bookmarks.roots.other.find(b => b.url === alphaUrl)?.tabFolderId).toBe(reports.id);

    expect(await click(ui, '[aria-label="Edit folder Work"]')).toBe(true);
    const options = await ui('[...document.getElementById("folder-destination").options].map(o => o.value)');
    expect(options).not.toContain(parent.id);
    expect(options).not.toContain(reports.id);
    expect(options).not.toContain('bar');
    await submit(ui, 'Research', travel.id);
    const renamed = await waitFolder('Research');
    expect(renamed).toMatchObject({ id: parent.id, parentId: travel.id });
    const nested = `[data-folder="${travel.id}"] [data-folder="${parent.id}"] [data-folder="${reports.id}"] .bookmark-link`;
    await expect.poll(() => ui(`document.querySelector(${JSON.stringify(nested)})?.textContent`)).toContain('Alpha');

    // The same URL can appear in an imported folder and the bar. A
    // Library remove must not perform the toolbar's URL-wide unstar.
    await invokeOn(shell, 'dex:bookmark-add', {title:'Other Alpha', url:alphaUrl, favicon, folder:'bar'});
    await expect.poll(() => ui('document.getElementById("bar").textContent')).toContain('Other Alpha');
    const otherAlpha = (await state()).bookmarks.roots.bar.find(row => row.url === alphaUrl);
    expect(await click(ui, '#bar [data-bookmark="' + otherAlpha.id + '"] .actions button:last-child')).toBe(true);
    await expect.poll(async () => (await state()).bookmarks.roots.bar.some(row => row.url === alphaUrl)).toBe(false);
    expect((await state()).bookmarks.roots.other.find(row => row.url === alphaUrl)?.tabFolderId).toBe(reports.id);
    expect(await deny(ui, 'dex:bookmark-entry-remove', {root:'bar',folderId:null,id:otherAlpha.id,url:alphaUrl})).toContain('no longer');
    const after = (await state()).bookmarks;
    expect(await deny(ui, 'dex:bookmark-folder-edit', { action: 'update', id: travel.id, name: 'Travel', parentId: reports.id })).toContain('inside itself');
    expect(await deny(ui, 'dex:bookmark-folder-edit', { action: 'update', id: 'bar', name: 'System bar', parentId: null })).toContain('editable');
    expect(await deny(ui, 'dex:bookmark-move', after.roots.other[0].id, 'stale-folder')).toContain('destination');
    expect((await state()).bookmarks).toEqual(after);
    await expect(shell.locator('#bookmarkbar').getByText('Pinned link')).toBeVisible();
    await expect(shell.locator('#bookmarkbar').getByText('Alpha')).toHaveCount(0);

    const second = await invokeOn(shell, 'dex:account-create', { name: 'Isolated folder test' });
    const secondId = await invokeOn(shell, 'dex:account-switch', second.id);
    let otherShell;
    await expect.poll(async () => {
      for (const page of run.app.windows()) {
        if (!page.url().includes('/shell.html')) continue;
        if ((await invokeOn(page, 'dex:get-state').catch(() => null))?.winId === secondId) {
          otherShell = page; return true;
        }
      }
      return false;
    }).toBe(true);
    const otherUi = await openLibrary(otherShell);
    const otherState=await invokeOn(otherShell,'dex:get-state');
    if (settledNative) {
      const { inspectPersistedFixture } = require('./native-bookmark-restart.cjs');
      pairedResult.afterSecondOpen={defaultSelected:librarySelected(await state(),'default'),
        secondSelected:librarySelected(otherState,second.id),
        disk:inspectPersistedFixture(profile,second.id,{alpha:alphaUrl,pinned:pinnedUrl})};
      savePairedPhase('second-library-opened');
    }
    const isolated = otherState.bookmarks;
    expect(isolated.roots).toEqual({ bar: [], other: [] });
    expect(isolated.tabFolders || []).toEqual([]);
    expect(await deny(otherUi, 'dex:bookmark-folder-edit', { action: 'update', id: travel.id, name: 'Outside profile', parentId: null })).toContain('editable');
    expect((await state()).bookmarks).toEqual(after);
    const urls={alpha:alphaUrl,pinned:pinnedUrl};
    if (settledNative) {
      const { inspectPersistedFixture } = require('./native-bookmark-restart.cjs');
      const disk=()=>inspectPersistedFixture(profile,second.id,urls);
      const appState=async()=>({
        defaultSelected:librarySelected(await state(),'default'),
        secondSelected:librarySelected(await invokeOn(otherShell,'dex:get-state'),second.id),
      });
      pairedResult.beforeTabClose={...await appState(),disk:disk()};
      expect(pairedResult.beforeTabClose).toMatchObject({defaultSelected:true,secondSelected:true});
      savePairedPhase('before-tab-close-control');
      if (!pairedResult.beforeTabClose.disk.ok) {
        // Opening a tab does not queue a session write. Closing an ordinary
        // background tab queues the app's existing debounced save; neither
        // Library loses selection and the fixture never writes session data.
        const background=await invokeOn(shell,'dex:new-tab','dexerion://newtab',true);
        expect(typeof background).toBe('string');
        expect((await state()).tabs.some(tab=>tab.id===background)).toBe(true);
        await invokeOn(shell,'dex:close-tab',background);
        expect((await state()).tabs.some(tab=>tab.id===background)).toBe(false);
        pairedResult.afterTabClose=await appState();
        expect(pairedResult.afterTabClose).toMatchObject({defaultSelected:true,secondSelected:true});
        savePairedPhase('after-tab-close-control');
      }
      try {
        await expect.poll(() => {
          pairedResult.diskBeforeSecondClosed=disk();
          return pairedResult.diskBeforeSecondClosed.ok;
        }, {timeout:8000,intervals:[250,500],message:'Two Library rows written before deliberate second-window Close'}).toBe(true);
      } finally { savePairedPhase('two-row-preflight-sampled'); }
    }
    if (cohort === 'bookmark-one' || nativeOne) {
      // The matched witness uses the passive cohort's same close and quit;
      // unlike the settled witness it must not write or wait for a new row.
      await otherShell.close();
      expect(shell.isClosed()).toBe(false);
    }
    const windowCount = run.app.windows().filter(page => !page.isClosed() && page.url().includes('/shell.html')).length;
    if (process.env.DEX_E2E_BOOKMARK_COHORT === '1') expect(windowCount).toBe(cohort === 'bookmark-one' ? 1 : 2);
    run.noteStartupFixtureReady();
    if (paired || nativeOne) {
      expect(windowCount).toBe(nativeOne?1:2);
      if (settledNative) {
        const selected = await state();
        expect(selected.tabs.find(tab=>tab.id===selected.active)?.url).toMatch(/^dexerion:\/\/bookmarks(?:[/?#]|$)/);
      }
      pairedResult.fixtureReady=true;
      // Keep the matched close-to-quit interval free of observer I/O.
      if (matchedNative) pairedResult.liveBeforeQuit=windowCount;
      else savePairedPhase('fixture-ready');
    }

    if (settledNative) {
      const { inspectPersistedFixture } = require('./native-bookmark-restart.cjs');
      const evidence = () => inspectPersistedFixture(profile,second.id,urls,{singleWindow:true});
      pairedResult.diskBeforeSettle=evidence();
      savePairedPhase('settle-preflight-begin');
      try {
        await expect.poll(() => {
          pairedResult.diskBeforeQuit=evidence();
          return pairedResult.diskBeforeQuit.ok;
        }, {timeout:12000,intervals:[250,500],message:'Exactly one settled, app-written Bookmark Library session'}).toBe(true);
      } finally { savePairedPhase('settle-preflight-sampled'); }
      expect(shell.isClosed()).toBe(false);
    }

    const previous = run.app.process();
    await run.app.close();
    if (process.env.DEX_E2E_STARTUP_DETAIL === '1') {
      console.error('[startup-restart] ' + (paired?'bookmark':cohort) + ' exit=' +
        (previous.exitCode !== null || previous.signalCode !== null) + ' windows=' + windowCount);
    }
    run = null;
    if (process.platform==='win32' && process.env.DEX_E2E_STARTUP_DETAIL==='1' && !paired && !nativeOne) {
      const { restartFixtureReceipt }=require('./restart-fixture-receipt.cjs');
      const receipt=restartFixtureReceipt({profile,cohort,liveCount:windowCount,
        cleanExit:previous.exitCode===0 && previous.signalCode===null,fixture:urls});
      console.log('[restart-fixture] '+JSON.stringify(receipt));
      if (process.env.DEX_E2E_BOOKMARK_RESTART_WITNESS === '1') {
        expect(receipt, 'Match the nested Library restart before observing attachment').toMatchObject({
          cohort:'bookmark',liveCount:2,cleanExit:true,saved:'read',savedCount:2,selectedCount:2,
          defaultSelected:true,fixtureFile:'read',dataValid:true,
        });
      }
    }
    if (paired || nativeOne) {
      await expect.poll(()=>[previous.exitCode,previous.signalCode],{timeout:8000}).toEqual([0,null]);
      pairedResult.cleanExit=true;
      savePairedPhase('clean-exit');
      const { inspectPersistedFixture,readPersistedFixture,nativeBookmarkRestart } = require('./native-bookmark-restart.cjs');
      // The passive bookmark-one receipt has one live shell before quit
      // but two selected app-written Library rows at restart. Do not repair
      // a different saved state or call that attempt a matched relaunch.
      if (nativeOne) pairedResult.diskAfterQuit=inspectPersistedFixture(profile,second.id,urls,{singleWindow:settledNative});
      pairedResult.appWrittenFixture=nativeOne ? pairedResult.diskAfterQuit.ok :
        readPersistedFixture(profile,second.id,urls);
      savePairedPhase('persisted-profile-checked');
      expect(pairedResult.appWrittenFixture, matchedNative ?
        'Matched control requires two selected Library rows with isolated app-written bookmarks' : undefined).toBe(true);
      if (nativeOne || cohort.startsWith('paired-native')) {
        const bookmarkFile=path.join(profile,'Accounts','default','bookmarks.json');
        const beforeNative=nativeOne?fs.readFileSync(bookmarkFile):null;
        savePairedPhase('native-relaunch');
        pairedResult.native=await nativeBookmarkRestart({executable:require('electron'),profile,
          build:path.resolve(__dirname,'..'),singleWindow:settledNative,requireNested:nativeOne,
          assistedReveal:matchedNative && process.env.DEX_E2E_BOOKMARK_NATIVE_ASSISTED==='1',
          deadlineMs:nativeOne?55000:(Number(process.env.E2E_LAUNCH_TIMEOUT_MS)||55000)});
        if (nativeOne) pairedResult.persistedUnchanged=readPersistedFixture(profile,second.id,urls,{singleWindow:settledNative}) &&
          fs.readFileSync(bookmarkFile).equals(beforeNative);
        pairedResult.restoreValidated=pairedResult.native.outcome==='ready' && pairedResult.native.ownedChildStopped &&
          (!nativeOne || pairedResult.persistedUnchanged);
        savePairedPhase('native-observed');
        expect(pairedResult.restoreValidated,'Native window ownership and bookmark content must be independently observed').toBe(true);
        return;
      }
    }
    // A multi-window restart occasionally misses Playwright's CDP handshake
    // on hosted Windows. Retry only the launch, with the same persisted data.
    run = await launchDexerion({ attempts: 2, profile, startupProbe: (paired?'bookmark':cohort) + ':restart',
      ...(paired ? { onLaunchAttempt: attempt=>{
        pairedResult.restartAttachmentAttempts=attempt;
        savePairedPhase('playwright-relaunch-attempt');
      } } : {}) });
    let restoredShell;
    await expect.poll(async () => {
      for (const page of run.app.windows()) {
        if (!page.url().includes('/shell.html')) continue;
        if ((await invokeOn(page, 'dex:get-state').catch(() => null))?.account.id === 'default') {
          restoredShell = page; return true;
        }
      }
      return false;
    }).toBe(true);
    expect((await invokeOn(restoredShell, 'dex:get-state')).bookmarks).toEqual(after);
    const restoredUi = await openLibrary(restoredShell,paired);
    await expect.poll(() => restoredUi(`document.querySelector(${JSON.stringify(nested)})?.textContent`)).toContain('Alpha');
    if (paired) {
      const restored=new Map();
      await expect.poll(async()=>{
        restored.clear();
        for (const page of run.app.windows()) {
          if (!page.url().includes('/shell.html')) continue;
          const state=await invokeOn(page,'dex:get-state').catch(()=>null);
          if (!state?.account?.id || !state.tabs?.some(t=>t.id===state.active &&
              /^dexerion:\/\/bookmarks(?:[/?#]|$)/.test(t.url))) continue;
          const handle=await run.app.browserWindow(page);
          try { if(await handle.evaluate(w=>w.isVisible()&&!w.isMinimized())) restored.set(state.account.id,page); }
          finally { await handle.dispose(); }
        }
        return [...restored.keys()].sort();
      }).toEqual(['default',second.id].sort());
      await expect(restoredShell.locator('#bookmarkbar').getByText('Pinned link')).toBeVisible();
      const isolatedShell=restored.get(second.id);
      const isolatedState=(await invokeOn(isolatedShell,'dex:get-state')).bookmarks;
      expect(isolatedState.roots).toEqual({bar:[],other:[]});
      expect(isolatedState.tabFolders||[]).toEqual([]);
      const isolatedPage=await openLibrary(isolatedShell,true);
      await expect.poll(()=>isolatedPage('document.getElementById("bar").textContent')).toContain('Nothing pinned yet');
      pairedResult.restoreValidated=true;
      savePairedPhase('playwright-resume-validated');
    }
    run.noteStartupFixtureReady();
  } finally {
    try { if (run) await run.app.close(); }
    finally {
      if (paired || nativeOne) {
        const output=info.outputPath(nativeOne?'bookmark-one-native.json':'bookmark-pair-evidence.json');
        fs.mkdirSync(path.dirname(output),{recursive:true});
        fs.writeFileSync(output,JSON.stringify(pairedResult,null,2));
        console.log((nativeOne?'[bookmark-one-native] ':'[bookmark-restart-pair] ')+JSON.stringify(pairedResult));
      }
      fs.rmSync(profile,{recursive:true,force:true,maxRetries:5,retryDelay:250});
    }
  }
});
}

test('Netscape HTML transfer preserves nested folders, direct toolbar links, and an existing location', async () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'dexerion-bookmark-html-'));
  const originalProfile = path.join(scratch, 'original'), freshProfile = path.join(scratch, 'fresh');
  const exported = path.join(scratch, 'round-trip.html');
  fs.mkdirSync(originalProfile);
  fs.mkdirSync(freshProfile);
  const fixture = name => path.join(__dirname, 'fixtures', 'bookmarks-' + name + '.html');
  const invoke = (name, ...args) => run.win.evaluate(([id, params]) => window.dexerion.invoke(id, ...params), [name, args]);
  let run;
  async function openLibrary() {
    await expect.poll(async () => Boolean((await invoke('dex:get-state')).active)).toBe(true);
    await invoke('dex:settings-save', { showBookmarksBar: true });
    await invoke('dex:new-tab', 'dexerion://bookmarks', false);
    await expect.poll(() => library('Boolean(document.getElementById("bookmark-import")?.onclick)')).toBe(true);
  }
  const library = (script) => run.app.evaluate(({ BrowserWindow }, source) => {
    const owner = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('/shell.html'));
    const view = owner?.contentView.children.find(child => /^dexerion:\/\/bookmarks(?:[/?#]|$)/.test(child.webContents?.getURL() || ''));
    return view?.getVisible() ? view.webContents.executeJavaScript(source) : null;
  }, script);
  async function transfer(action, file, message) {
    // Substitute only the user's file selection. The installed app still
    // invokes its real trusted library handler and reads/writes real files.
    await run.app.evaluate(({ dialog }, [action, target]) => {
      if (action === 'import') dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target] });
      else dialog.showSaveDialog = async () => ({ canceled: false, filePath: target });
    }, [action, file]);
    await library(`document.getElementById(${JSON.stringify('bookmark-' + action)}).click()`);
    await expect.poll(() => library('document.getElementById("bookmark-transfer-status").textContent')).toBe(message);
  }
  const saved = async () => (await invoke('dex:get-state')).bookmarks;
  function shape(data) {
    const folders = new Map((data.tabFolders || []).map(f => [f.id, f]));
    function walk(id) {
      const names = [];
      let root = 'other', next = folders.get(id);
      while (next) {
        if (names.length >= 24) throw new Error('Unexpected bookmark folder cycle');
        names.unshift(next.name);
        if (!next.parentId) root = next.root === 'bar' ? 'bar' : 'other';
        next = folders.get(next.parentId);
      }
      return { root, label: names.join(' › ') };
    }
    return {
      folders: [...folders.keys()].map(walk).map(f => [f.root, f.label]).sort(),
      links: ['bar', 'other'].flatMap(root => data.roots[root].map(b => [root, walk(b.tabFolderId).label, b.url, b.title])).sort(),
    };
  }
  try {
    run = await launchDexerion({ attempts: 1, profile: originalProfile });
    await openLibrary();
    await invoke('dex:bookmark-add', { title: 'Keep existing title', url: 'https://bookmarks.example/already', favicon: 'data:image/png;base64,fixture' });
    const cafe = await library(`window.dexerion.invoke('dex:bookmark-folder-edit', { action: 'create', name: 'Café', parentId: null })`);
    const seed = (await saved()).roots.other[0];
    await library(`window.dexerion.invoke('dex:bookmark-move', ${JSON.stringify(seed.id)}, ${JSON.stringify(cafe.id)})`);
    await transfer('import', fixture('chromium'), 'Imported 3 bookmarks and 4 folders.');
    await transfer('import', fixture('firefox'), 'Imported 5 bookmarks and 2 folders.');
    const organized = await saved();
    expect(organized.roots.other.find(b => b.id === seed.id)).toEqual({ ...seed, tabFolderId: cafe.id });
    expect(organized.roots.other.find(b => b.url.endsWith('/coffee'))?.tabFolderId).toBe(cafe.id);
    expect(shape(organized).folders).toContainEqual(['bar', 'Empty toolbar folder']);
    expect(shape(organized).folders).toContainEqual(['other', 'Café › Shelf']);

    const toolbar = run.win.locator('#bookmarkbar');
    // Existing direct shortcuts are click-driven anchors without href/link
    // semantics. The folder shortcut below has an actual internal href.
    await expect(toolbar.getByText('Direct toolbar link', { exact: true })).toBeVisible();
    await expect(toolbar.getByText('Nested toolbar link', { exact: true })).toHaveCount(0);
    const barFolder = organized.tabFolders.find(f => f.name === 'Projects & Research' && f.root === 'bar');
    await toolbar.getByRole('link', { name: 'Projects & Research' }).click();
    await expect.poll(() => library('document.activeElement?.closest("details")?.dataset.folder')).toBe(barFolder.id);
    await expect.poll(() => library('document.getElementById("bar-folders")?.textContent')).toContain('Nested toolbar link');

    await transfer('import', fixture('firefox'), 'No new bookmarks or folders found.');
    expect(await saved()).toEqual(organized);
    await transfer('export', exported, 'Bookmarks exported.');
    const markup = fs.readFileSync(exported, 'utf8');
    expect(markup).toContain('PERSONAL_TOOLBAR_FOLDER="true"');
    expect(markup).toContain('UNFILED_BOOKMARKS_FOLDER="true"');
    const expected = shape(organized);

    await run.app.close();
    run = null;
    run = await launchDexerion({ attempts: 1, profile: freshProfile });
    await openLibrary();
    expect((await saved()).roots).toEqual({ bar: [], other: [] });
    await transfer('import', exported, 'Imported 9 bookmarks and 7 folders.');
    expect(shape(await saved())).toEqual(expected);
    await expect(run.win.locator('#bookmarkbar').getByRole('link', { name: 'Empty toolbar folder' })).toBeVisible();
  } finally {
    try { if (run) await run.app.close(); }
    finally { fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 }); }
  }
});
