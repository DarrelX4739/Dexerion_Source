'use strict';

const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { launchDexerion } = require('./app');

const longCases = [
  ['/long-ascii', 'ascii'],
  ['/long-unicode-1', 'unicode'],
  ['/long-unicode-2', 'unicode-duplicate'],
];
const terminal = ['completed', 'interrupted', 'cancelled'];
const observedStates = [...terminal, 'progressing'];
const fileError = error => ['ENOENT', 'ENAMETOOLONG', 'EACCES', 'EPERM', 'EEXIST', 'EINVAL'].includes(error.code)
  ? error.code : 'other-error';
const windowsProbeLengths = [274, 288, 310];

async function exerciseRouting(destination, testInfo, controlArm = null) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dex-download-route-'));
  const profile = path.join(root, 'profile');
  const normal = path.join(root, 'Default downloads');
  const targetUnits = Number(/^win-(\d+)$/.exec(destination)?.[1]);
  const canonicalRoot = fs.realpathSync.native(root);
  const suffixUnits = targetUnits - canonicalRoot.length - 2 - 180;
  // Include the two separating backslashes and the locked 180-unit ASCII
  // fixture basename so each ordinary Windows lane observes the target size.
  const routed = Number.isFinite(targetUnits)
    ? path.join(canonicalRoot, 'n'.repeat(Math.max(1, suffixUnits)))
    : destination === 'nested'
    ? path.join(root, 'a'.repeat(48), 'b'.repeat(48), 'd')
    : path.join(root, destination === 'short' ? 'd' : 'Chosen destination');
  const moved = path.join(root, 'Moved folder');
  const elsewhere = path.join(root, 'Not approved');
  for (const folder of [profile, normal, routed, elsewhere]) fs.mkdirSync(folder, { recursive: true });
  const approved = fs.realpathSync.native(routed);
  const shortStemUnits = Math.max(8, 255 - approved.length - 1 - '.PDF'.length);
  const longFixtures = destination === 'nested'
    ? [...longCases, ['/long-ascii-short-stem', 'ascii-short-stem']]
    : Number.isFinite(targetUnits) ? longCases.slice(0, 1) : longCases;
  // Exercise the persisted download rule, not multi-window session replay.
  // Restore has its own real multi-launch suites; relaunch only the default shell here.
  fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({
    downloadDir: normal, onboardingDecision: 'finished', restoreSession: false, welcomeDaily: false,
  }));
  fs.writeFileSync(path.join(routed, 'submitted.PDF'), 'already present');
  const held = new Set();
  const requested = new Set();
  const finished = new Map();
  const heldStart = 'fixture data\n'.repeat(2048);
  const heldEnd = 'file complete';
  const longAscii = 'a'.repeat(185) + '.PDF';
  const longUnicode = '漢'.repeat(90) + '.pdf';
  const server = http.createServer((req, res) => {
    requested.add(req.url);
    if (req.url === '/page') {
      res.setHeader('Content-Type', 'text/html');
      res.end('<!doctype html><title>Downloads fixture</title>');
      return;
    }
    const filename = req.url === '/notes' ? 'notes.txt' : 'submitted.PDF';
    const disposition = req.url === '/long-ascii' || req.url === '/held-long-ascii'
      ? `attachment; filename="${longAscii}"`
      : req.url === '/long-ascii-short-stem'
        ? `attachment; filename="${'b'.repeat(shortStemUnits)}.PDF"`
        : req.url.startsWith('/long-unicode-')
        ? `attachment; filename*=UTF-8''${encodeURIComponent(longUnicode)}`
        : `attachment; filename="${filename}"`;
    const streaming = req.url.startsWith('/held');
    const body = streaming ? heldStart+heldEnd : 'file ' + req.url;
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': disposition,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Length': Buffer.byteLength(body),
    });
    if (longFixtures.some(([relative]) => relative === req.url)) {
      res.once('finish', () => {
        const previous = finished.get(req.url) || { responses: 0, bodyBytes: 0 };
        finished.set(req.url, { responses: previous.responses + 1, bodyBytes: Buffer.byteLength(body) });
      });
    }
    if (streaming) {
      held.add(res);
      res.on('close', () => held.delete(res));
      res.write(heldStart);
    } else res.end(body);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  const settings = 'dexerion://settings';
  let run;
  const invoke = (win, name, ...args) => win.evaluate(([n, a]) => window.dexerion.invoke(n, ...a), [name, args]);
  const state = win => invoke(win, 'dex:get-state');
  const file = id => path.join(profile, 'Accounts', id, 'download-rule.json');
  const page = (url, script, defaultAccount = true) => run.app.evaluate(({ webContents, session }, [url, script, defaultAccount]) => {
    const wc = webContents.getAllWebContents().find(wc => wc.getURL() === url && (wc.session === session.defaultSession) === defaultAccount);
    return wc ? wc.executeJavaScript(script) : null;
  }, [url, script, defaultAccount]);
  const setting = (source, defaultAccount = true) => page(settings, source, defaultAccount);
  async function accountWindow(id) {
    let found;
    await expect.poll(async () => {
      for (const win of run.app.windows().filter(w => !w.isClosed() && w.url().includes('shell.html'))) {
        const s = await state(win).catch(() => null);
        if (s?.account.id === id && s.active) { found = win; return true; }
      }
      return false;
    }).toBe(true);
    return found;
  }
  async function showSettings(win, builtin = true) {
    const tab = (await state(win)).tabs.find(t => t.url === settings);
    if (tab) await invoke(win, 'dex:activate-tab', tab.id);
    else await invoke(win, 'dex:new-tab', settings, false);
    await expect.poll(() => setting('document.getElementById("download-rule-ext")?.disabled', builtin)).toBe(false);
  }
  async function download(win, relative) {
    await invoke(win, 'dex:start-download', base + relative);
  }
  async function records(win, relatives, state) {
    let rows;
    await expect.poll(async () => {
      const all = await invoke(win, 'dex:downloads');
      rows = relatives.map(relative => all.find(d => d.url === base + relative));
      return rows.map((row, index) => row?.state || (requested.has(relatives[index]) ? 'request received, no item' : 'no request'));
    }).toEqual(relatives.map(() => state));
    return rows;
  }
  function exclusiveWriteControl(target) {
    const marker = Buffer.from('fixture-only write control');
    let fd;
    try {
      fd = fs.openSync(target, 'wx');
      fs.writeFileSync(fd, marker);
      return fs.readFileSync(target).equals(marker) ? 'exact' : 'mismatch';
    } catch (error) { return fileError(error); }
    finally {
      if (fd !== undefined) {
        fs.closeSync(fd);
        fs.unlinkSync(target);
      }
    }
  }
  function inspectFixtureFile(target, expected) {
    try {
      const stat=fs.lstatSync(target);
      if (!stat.isFile() || fs.realpathSync.native(target)!==target) return { result:'not-owned-regular-file',bytes:null };
      if (stat.size!==expected.length) return { result:'size-mismatch',bytes:stat.size };
      return { result:fs.readFileSync(target).equals(expected)?'exact':'mismatch',bytes:stat.size };
    } catch (error) { return { result:fileError(error),bytes:null }; }
  }
  async function checkLongDownloads(win) {
    await run.app.evaluate(({ session }, [base, cases, boundedEvidence]) => {
      const nodePath = process.getBuiltinModule('node:path');
      const labels = new Map(cases.map(([relative, label]) => [base + relative, label]));
      const events = Object.create(null);
      globalThis.routingFixtureEvents = events;
      session.defaultSession.on('will-download', (_event, item) => {
        const label = labels.get(item.getURL());
        if (!label) return;
        const entry = { items: (events[label]?.items ?? 0) + 1, updates: 0, latestUpdate: null, done: null };
        events[label] = entry;
        if (boundedEvidence) entry.ordered = [];
        const sample = state => ({
          state: ['completed', 'interrupted', 'cancelled', 'progressing'].includes(state) ? state : 'unknown',
          receivedBytes: item.getReceivedBytes(),
          totalBytes: item.getTotalBytes(),
          savePathUnits: item.getSavePath()?.length || null,
          canResume: item.canResume(),
          ...(process.platform === 'win32' ? {
            staged: /^\.dex-[^\\/]+$/i.test(nodePath.basename(nodePath.dirname(item.getSavePath()))),
          } : {}),
        });
        function record(kind, row) {
          if (entry.ordered && entry.ordered.length<16) entry.ordered.push({kind,...row});
        }
        if (boundedEvidence) record('item',sample(item.getState()));
        item.on('updated', (_event, state) => {
          entry.updates = Math.min(1000, entry.updates + 1);
          entry.latestUpdate = sample(state);
          record('updated',entry.latestUpdate);
        });
        item.once('done', (_event, state) => {
          entry.done = sample(state);
          record('done',entry.done);
        });
      });
    }, [base, longFixtures, Boolean(controlArm)]);

    let originalUnicodeName = null;
    let originalUnicodePath = null;
    const report = [];
    try {
      for (const [relative, label] of longFixtures) await test.step('routed PDF: ' + label, async () => {
        let row;
        let native;
        // For the two known ASCII names, do a local exclusive-create/read
        // control on the exact ordinary path before Electron gets the request.
        // The control file never exists concurrently with the browser download.
        const controlName = label === 'ascii' ? 'a'.repeat(176) + '.PDF'
          : label === 'ascii-short-stem' ? 'b'.repeat(shortStemUnits) + '.PDF' : null;
        const controlPath = controlName && path.join(approved, controlName);
        const writeControl = controlPath && controlArm !== 'untouched'
          ? exclusiveWriteControl(controlPath) : null;
        if (controlArm) expect(fs.readdirSync(approved)).not.toContain(controlName);
        let interruptedSince = null;
        // An interrupted updated event can be emitted without done. The
        // existing completed/done assertions still fail an interrupted leg.
        await download(win, relative);
        await expect.soft.poll(async () => {
          row = (await invoke(win, 'dex:downloads')).find(d => d.url === base + relative);
          native = await run.app.evaluate((_electron, key) => globalThis.routingFixtureEvents[key] || null, label);
          const interrupted = row?.state === 'interrupted' && native?.latestUpdate?.state === 'interrupted';
          if (controlArm) {
            if (!interrupted) interruptedSince=null;
            else interruptedSince ??= performance.now();
          }
          return Boolean(terminal.includes(row?.state) && (native?.done ||
            (interrupted && (!controlArm || performance.now()-interruptedSince >= 1500))));
        }, 'native and application terminal observation for ' + label).toBe(true);

        const name = row?.path ? path.basename(row.path) : null;
        const withinApprovedFolder = Boolean(row?.path && path.dirname(row.path) === approved);
        const expected = Buffer.from('file ' + relative);
        let fileResult = 'not-checked';
        let fileBytes = null;
        if (row?.state === 'completed' && withinApprovedFolder) {
          try {
            const body = fs.readFileSync(row.path);
            fileBytes = body.length;
            fileResult = body.equals(expected) ? 'exact' : 'mismatch';
          } catch (error) {
            fileResult = fileError(error);
          }
        }
        const served = finished.get(relative);
        const interrupted = row?.state === 'interrupted';
        const interruptedSnapshot = interrupted && withinApprovedFolder ? {
          finalSnapshot: inspectFixtureFile(row.path, expected),
          partialSnapshot: inspectFixtureFile(row.path + '.crdownload', expected),
          approvedFolder: fs.readdirSync(approved).map(entry => {
            const kind = entry === name ? 'expected' : entry.endsWith('.crdownload') ? 'partial' : 'other';
            let bytes = null;
            try {
              const stat = fs.lstatSync(path.join(approved, entry));
              if (stat.isFile()) bytes = stat.size;
            } catch { /* A changing temporary file may have disappeared. */ }
            return { kind, nameUnits: entry.length, bytes };
          }),
        } : null;
        report.push({
          label, expectedBytes: expected.length, serverFinished: served?.responses ?? 0,
          serverBodyBytes: served?.bodyBytes ?? null,
          appState: observedStates.includes(row?.state) ? row.state : 'unobserved',
          native: native ?? null, approvedFolderUnits: approved.length, withinApprovedFolder,
          basenameBytes: name ? Buffer.byteLength(name) : null, basenameUnits: name?.length ?? null,
          finalPathUnits: row?.path?.length ?? null, fileBytes, fileResult,
          writeControl, writeControlPathUnits: controlPath?.length ?? null,
          writeControlSamePath: controlPath ? row?.path === controlPath : null,
          ...(controlArm ? {
            finalSnapshot:inspectFixtureFile(controlPath,expected),
            partialSnapshot:inspectFixtureFile(controlPath+'.crdownload',expected),
          } : {}),
          ...(interrupted ? { interruption: { browserReceivedBytes:row.received ?? null,
            browserTotalBytes:row.total ?? null, browserCanResume:row.canResume ?? null,
            folderSnapshot:interruptedSnapshot } } : {}),
        });
        expect.soft(row?.state, label + ' application state').toBe('completed');
        expect.soft(native?.done?.state, label + ' Electron state').toBe('completed');
        expect.soft(native?.done?.receivedBytes, label + ' Electron received bytes').toBe(expected.length);
        expect.soft(served?.bodyBytes, label + ' finished server body bytes').toBe(expected.length);
        expect.soft(withinApprovedFolder, label + ' approved folder').toBe(true);
        expect.soft(fileResult, label + ' on-disk bytes').toBe('exact');
        if (process.platform === 'win32' && withinApprovedFolder && row.path.length >= 260) {
          expect.soft(native?.done?.staged, label + ' uses a short native working path').toBe(true);
          expect.soft(native?.done?.savePathUnits, label + ' native path fits the legacy Windows limit').toBeLessThan(260);
          await expect.soft.poll(() => fs.readdirSync(approved).filter(entry => entry.startsWith('.dex-')),
            { message: label + ' completed staging is cleaned up' }).toEqual([]);
        }
        expect.soft(name ? Buffer.byteLength(name) : Infinity, label + ' basename byte limit').toBeLessThanOrEqual(255);
        if (label === 'ascii') expect.soft(/^a{100,}\.PDF$/i.test(name ?? ''), label + ' stem and extension').toBe(true);
        if (label === 'ascii-short-stem') {
          expect.soft(name === controlName, label + ' identical shortened stem and extension').toBe(true);
        }
        if (Number.isFinite(targetUnits)) {
          expect.soft(row?.path?.length, label + ' controlled path length').toBe(targetUnits);
        }
        if (label === 'unicode') {
          originalUnicodeName = name;
          if (row?.state === 'completed' && withinApprovedFolder) originalUnicodePath = row.path;
          expect.soft(/^漢{60,}\.pdf$/.test(name ?? ''), label + ' stem and extension').toBe(true);
        }
        if (label === 'unicode-duplicate') {
          expect.soft(Boolean(originalUnicodeName && name === originalUnicodeName.slice(0, -4) + ' (1).pdf'),
            label + ' deterministic non-overwriting suffix').toBe(true);
          let originalIntact = false;
          if (originalUnicodePath) {
            try { originalIntact = fs.readFileSync(originalUnicodePath).equals(Buffer.from('file /long-unicode-1')); }
            catch { /* Missing or unreadable original must fail without logging a path. */ }
          }
          expect.soft(originalIntact, label + ' original bytes unchanged').toBe(true);
        }
      });
    } finally {
      let postWrite = null;
      if (controlArm==='untouched' && run) {
        const closing=run;
        run=null;
        await closing.app.close();
        const sibling=path.join(approved,'c'.repeat(176)+'.PDF');
        postWrite={result:exclusiveWriteControl(sibling),pathUnits:sibling.length};
      }
      const evidence = JSON.stringify({ schema:controlArm?3:2,platform:process.platform,destination,cases:report,
        ...(controlArm?{controlArm,postWrite}:{}) });
      console.log('[download-routing-proof] ' + evidence);
      await testInfo.attach('routed-download-proof', { body: evidence, contentType: 'application/json' });
    }
  }

  try {
    run = await launchDexerion({ attempts: 2, profile });
    const win = await accountWindow('default');
    await showSettings(win);
    expect(await setting('document.querySelector("#download-rule-current").textContent')).toBe('No file type rule set.');
    expect(fs.existsSync(file('default'))).toBe(false);

    // Use the real app handler and native dialog contract on each OS. Only
    // selection is simulated; no API can pass a destination into the handler.
    await run.app.evaluate(({ dialog }, location) => {
      globalThis.routingFixtureDialogs = [];
      dialog.showOpenDialog = async (owner, options) => {
        globalThis.routingFixtureDialogs.push({ owner: owner.webContents.getURL(), options });
        if (options.title.endsWith('.txt')) return { canceled: true, filePaths: [] };
        if (options.title.endsWith('.md')) {
          return new Promise(resolve => {
            globalThis.routingFixtureMarkdownDone = () => {
              delete globalThis.routingFixtureMarkdownDone;
              resolve({ canceled: true, filePaths: [] });
            };
          });
        }
        return { canceled: false, filePaths: [location] };
      };
    }, approved);
    expect(await setting('window.dexerion.invoke("dex:download-rule-choose",{extension:"pdf",folder:"/arbitrary"}).then(()=>false,()=>true)')).toBe(true);
    await setting(`(() => {
      document.querySelector('#download-rule-ext').value = '.PDF';
      document.querySelector('#download-rule-choose').click();
    })()`);
    await expect.poll(() => setting('document.querySelector("#download-rule-status").textContent')).toBe('Download rule saved.');
    expect(JSON.parse(fs.readFileSync(file('default'), 'utf8'))).toEqual({ extension: 'pdf', folder: approved });
    await setting(`(() => {
      document.querySelector('#download-rule-ext').value = 'txt';
      document.querySelector('#download-rule-choose').click();
    })()`);
    await expect.poll(() => setting('document.querySelector("#download-rule-status").textContent')).toBe('No change.');
    expect(await setting('window.dexerion.invoke("dex:download-rule")')).toEqual({ extension: 'pdf', folder: approved });
    const dialogs = await run.app.evaluate(() => globalThis.routingFixtureDialogs);
    expect(dialogs.map(d => d.options.title)).toEqual(['Choose a download folder for .pdf', 'Choose a download folder for .txt']);
    expect(dialogs.every(d => d.owner.includes('shell.html') && d.options.properties.join() === 'openDirectory')).toBe(true);

    if (destination === 'baseline') {
      await test.step('A canceled owned folder selection does not take newer Settings Search focus', async () => {
        // The existing disposable dialog mock only delays its cancellation
        // result. The actual Settings renderer and guarded handler still run.
        try {
          expect(await setting(`(() => {
            const query = document.querySelector('#settings-query');
            query.value = 'route a file type to another folder';
            query.dispatchEvent(new Event('input',{bubbles:true}));
            document.querySelector('#download-rule-ext').value = 'md';
            const choose = document.querySelector('#download-rule-choose');
            choose.focus();
            const ready = document.activeElement === choose && !choose.closest('[data-settings-inactive]');
            if (ready) choose.click();
            return ready;
          })()`)).toBe(true);
          await expect.poll(() => run.app.evaluate(() => typeof globalThis.routingFixtureMarkdownDone === 'function')).toBe(true);
          expect(await setting(`(() => {
            const query = document.querySelector('#settings-query');
            query.focus(); query.value='download';
            query.dispatchEvent(new Event('input',{bubbles:true}));
            return [document.activeElement.id, document.querySelector('#download-rule-choose').disabled];
          })()`)).toEqual(['settings-query', true]);
          await run.app.evaluate(() => globalThis.routingFixtureMarkdownDone());
          await expect.poll(() => setting(`[
            document.querySelector('#download-rule-status').textContent,
            document.activeElement.id,
            document.querySelector('#settings-query').value,
            document.querySelector('#download-rule-choose').disabled
          ]`)).toEqual(['No change.', 'settings-query', 'download', false]);
          expect(await setting('window.dexerion.invoke("dex:download-rule")')).toEqual({ extension: 'pdf', folder: approved });
          await setting(`(() => {
            const query = document.querySelector('#settings-query');
            query.value=''; query.dispatchEvent(new Event('input',{bubbles:true}));
          })()`);
        } finally {
          await run.app.evaluate(() => globalThis.routingFixtureMarkdownDone?.());
        }
      });
    }

    await invoke(win, 'dex:new-tab', base + '/page', false);
    await expect.poll(() => page(base + '/page', 'document.readyState')).toBe('complete');
    expect(await page(base + '/page', 'typeof window.dexerion')).toBe('undefined');
    expect(await invoke(win, 'dex:download-rule').then(() => false, () => true)).toBe(true);
    await download(win, '/held-1');
    await records(win, ['/held-1'], 'progressing');
    await download(win, '/held-2');
    const pending = await records(win, ['/held-1', '/held-2'], 'progressing');
    expect(pending.map(rec => rec.path)).toEqual([path.join(approved, 'submitted (1).PDF'), path.join(approved, 'submitted (2).PDF')]);
    for (const res of held) res.end(heldEnd);
    await records(win, ['/held-1', '/held-2'], 'completed');
    expect(fs.readFileSync(path.join(routed, 'submitted.PDF'), 'utf8')).toBe('already present');
    expect(fs.readFileSync(pending[1].path, 'utf8')).toBe(heldStart+heldEnd);

    await checkLongDownloads(win);
    if (destination === 'win-288') {
      await download(win, '/held-long-ascii');
      const [pending] = await records(win, ['/held-long-ascii'], 'progressing');
      expect(pending.pendingPublication).toBe(true);
      expect(path.dirname(pending.path)).toBe(approved);
      expect(pending.path.length).toBe(292); // the completed ASCII fixture reserves the unnumbered name
      fs.writeFileSync(pending.path, 'file created by the user', { flag: 'wx' });
      expect(await invoke(win, 'dex:download-delete', pending.id)).toBe(true);
      await expect.poll(async () =>
        (await invoke(win, 'dex:downloads')).some(row => row.id === pending.id)
      ).toBe(false);
      expect(fs.readFileSync(pending.path, 'utf8')).toBe('file created by the user');
      await expect.poll(() => fs.readdirSync(approved).filter(name => name.startsWith('.dex-'))).toEqual([]);
    }
    if (destination !== 'baseline') return;

    await download(win, '/notes');
    const [notes] = await records(win, ['/notes'], 'completed');
    expect(notes.path).toBe(path.join(fs.realpathSync.native(normal), 'notes.txt'));
    // A file chosen from Downloads may meanwhile have been replaced by
    // another local object. The old record must never send a folder to Trash.
    fs.unlinkSync(notes.path);
    fs.mkdirSync(notes.path);
    const keep=path.join(notes.path,'keep.txt');
    fs.writeFileSync(keep,'keep this replacement folder');
    expect(await invoke(win,'dex:download-delete',notes.id)).toMatchObject({ok:false,reason:'not-a-file'});
    expect(fs.readFileSync(keep,'utf8')).toBe('keep this replacement folder');

    const other = await invoke(win, 'dex:account-create', { name: 'Download rule isolation fixture' });
    await invoke(win, 'dex:account-switch', other.id);
    const otherWindow = await accountWindow(other.id);
    await showSettings(otherWindow, false);
    expect(await setting('window.dexerion.invoke("dex:download-rule")', false)).toBe(null);
    await download(otherWindow, '/second-account');
    const [second] = await records(otherWindow, ['/second-account'], 'completed');
    expect(second.path).toBe(path.join(fs.realpathSync.native(normal), 'submitted.PDF'));
    expect(fs.existsSync(file(other.id))).toBe(false);

    await run.app.close();
    run = null;
    run = await launchDexerion({ attempts: 2, profile });
    const restarted = await accountWindow('default');
    await showSettings(restarted);
    expect(await setting('window.dexerion.invoke("dex:download-rule")')).toEqual({ extension: 'pdf', folder: approved });
    fs.renameSync(routed, moved);
    fs.symlinkSync(elsewhere, routed, process.platform === 'win32' ? 'junction' : 'dir');
    await download(restarted, '/redirected-folder');
    const [fallback] = await records(restarted, ['/redirected-folder'], 'completed');
    expect(fallback.path).toBe(path.join(fs.realpathSync.native(normal), 'submitted (1).PDF'));
    expect(fs.readdirSync(elsewhere)).toEqual([]);

    await showSettings(restarted);
    await setting('document.querySelector("#download-rule-remove").click()');
    await expect.poll(() => setting('document.querySelector("#download-rule-status").textContent')).toBe('Download rule removed.');
    expect(JSON.parse(fs.readFileSync(file('default'), 'utf8'))).toBe(null);
  } finally {
    for (const res of held) res.destroy();
    try { if (run) await run.app.close(); }
    finally {
      await new Promise(resolve => server.close(resolve));
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  }
}
test('file type routing uses only a native-picked folder, avoids collisions, and stays optional per account',
  async ({}, testInfo) => exerciseRouting('baseline', testInfo));
if (process.env.DEX_E2E_DOWNLOAD_PATH_MATRIX === '1') {
  const lengths = process.platform === 'win32' ? windowsProbeLengths.map(units => 'win-' + units) : [];
  for (const destination of ['short', 'nested', ...lengths]) {
    test('routed filename path matrix: ' + destination, async ({}, testInfo) => exerciseRouting(destination, testInfo));
  }
}

if (process.platform==='win32' && process.env.DEX_E2E_DOWNLOAD_MATCHED==='1') {
  for (const [units,arm] of [[274,'prewrite'],[288,'untouched'],[288,'prewrite'],[274,'untouched']]) {
    test('matched routed PDF: win-'+units+' '+arm, async ({},testInfo)=>exerciseRouting('win-'+units,testInfo,arm));
  }
}
