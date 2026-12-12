'use strict';
// End-to-end proof for the artifact pipeline: a multi-file site arrives from the
// model, renders as a card with a sandboxed preview, is edited in place from the
// Code panel (and the edit survives on disk), exports as a project zip, and
// opens in the artifact viewer page. Runs against the local NIM mock.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, expect } = require('@playwright/test');
const { closeCodeWorkspace } = require('./code-workspace-close');
const AdMZip = require('adm-zip');
const { startAiMock } = require('./ai-mock');
const { launchDexerion } = require('./app');
const { trustedPreviewClick } = require('./trusted-preview-input');
const { normalizeArtifact } = require('../../code/src/main/ai-artifacts');
const { registerSiteArtifact } = require('../../code/src/main/ai-site-host');

const SITE_REPLY = [
  'Here is your tide clock.',
  '',
  '```dex-artifact',
  JSON.stringify({
    kind: 'site',
    title: 'Tide clock',
    description: 'A tiny tide clock.',
    files: [
      {
        path: 'index.html',
        content: '<!doctype html><html><head><link rel="stylesheet" href="styles.css"></head><body>'
          + '<h1 data-testid="head">Low tide</h1><p id="now" class="lede"></p>'
          + '<a id="go-about" href="about.html">About the tides</a> '
          + '<button id="save">save</button><button id="load">load</button>'
          + '<script src="app.js"></script></body></html>',
      },
      {
        path: 'about.html',
        content: '<!doctype html><html><body><h1 data-testid="head">About the tides</h1>'
          + '<a id="back-home" href="index.html">Home</a></body></html>',
      },
      { path: 'styles.css', content: 'body{font-family:system-ui;padding:24px}' },
      {
        path: 'app.js',
        content: 'document.getElementById("now").textContent = "Next high tide in 2h";'
          + 'document.getElementById("save").onclick = function(){'
          + '  localStorage.setItem("saved","yes");'
          + '  document.getElementById("now").textContent = "saved:" + localStorage.getItem("saved");'
          + '};'
          + 'document.getElementById("load").onclick = function(){'
          + '  fetch("data.json").then(function(r){ return r.json(); }).then(function(d){'
          + '    document.getElementById("now").textContent = "json:" + d.a; });'
          + '};'
          + 'console.error("boom-tide");',
      },
      { path: 'data.json', content: '{"a":42}' },
    ],
  }),
  '```',
].join('\n');

// The docked workspace is a native child WebContentsView, not a DOM child
// of the sidebar. Scope every operation to that actual top-level document.
function editorEval(app, source) {
  return app.evaluate(async ({ webContents }, js) => {
    const wc=webContents.getAllWebContents().find(w=>!w.isDestroyed() && /^dexerion:\/\/artifact\?.*overlay=1.*edit=1/.test(w.getURL()));
    if (!wc) return null;
    return wc.executeJavaScript(js);
  },source);
}
async function editSource(app, content) {
  return app.evaluate(async ({ webContents }, text) => {
    const wc=webContents.getAllWebContents().find(w=>!w.isDestroyed() && /^dexerion:\/\/artifact\?.*overlay=1.*edit=1/.test(w.getURL()));
    if (!wc) throw new Error('Missing editor');
    wc.focus();
    await wc.executeJavaScript("(() => {const input = document.querySelector('textarea:not([hidden])'); input.focus(); input.select();})()");
    await wc.insertText(text);
  },content);
}

// Bind the visible editor iframe's requested source to its exact committed
// WebFrameMain. A different or retiring dexsite child is not preview evidence.
async function editorPreview(app) {
  return app.evaluate(async ({ BrowserWindow }) => {
    const view = BrowserWindow.getAllWindows().flatMap(w=>w.contentView.children).find(v =>
      v.getVisible() && v.webContents && !v.webContents.isDestroyed() && /overlay=1.*edit=1/.test(v.webContents.getURL()));
    if (!view) return null;
    const wc=view.webContents;
    function read(target, code) {
      let timer;
      return Promise.race([
        target.executeJavaScript(code).catch(()=>null),
        new Promise(resolve=>{timer=setTimeout(()=>resolve(null),1200);}),
      ]).finally(()=>clearTimeout(timer));
    }
    const ui=await read(wc,`(() => {
      const iframe=document.querySelector('#viewport iframe'), status=document.getElementById('preview-status');
      const box=iframe?.getBoundingClientRect();
      return { requested:iframe?.getAttribute('src') || null,
        paintedRegion:Boolean(box && box.width>0 && box.height>0 && !iframe.hidden && getComputedStyle(iframe).visibility==='visible'),
        selectedPage:document.getElementById('pages').value,
        error:status && !status.hidden ? status.textContent : '',
      };
    })()`);
    if (!ui || wc.isDestroyed()) return null;
    const frames=wc.mainFrame.frames, committedUrls=frames.map(frame=>frame.url);
    const exact=ui.requested && frames.find(frame=>frame.url===ui.requested);
    const document=exact ? await read(exact,`({url:location.href, ready:document.readyState,
      heading:document.querySelector('h1')?.textContent || ''})`) : null;
    return { ...ui, committedUrls, document };
  });
}

test('a generated site edits, exports and opens outside the chat', async ({},testInfo) => {
  // Log only fixed stage names, so the last stage survives a global timeout.
  const started = process.hrtime.bigint();
  const milestone = stage => console.log(
    '[generated-site-e2e] %s elapsedMs=%d', stage, Number((process.hrtime.bigint() - started) / 1000000n));
  const mock = await startAiMock({ reply: SITE_REPLY });
  const { app, win, profile } = await launchDexerion({ aiBase: mock.url });
  const zipPath = path.join(os.tmpdir(), 'dex-e2e-project-' + process.pid + '.zip');
  try {
    await win.evaluate(async () => {
      await window.dexerion.invoke('dex:ai-key-set', 'nvapi-e2e-artifact-key');
      await window.dexerion.invoke('dex:ai-open');
    });
    await win.waitForSelector('#ai-sidebar:not([hidden])', { timeout: 20000 });
    await expect(win.locator('#ai-setup')).toBeHidden({ timeout: 20000 });

    // 1. Ask for the deliverable; the mock answers with a three-file site.
    await win.fill('#ai-input', 'build me a tide clock site');
    await win.press('#ai-input', 'Enter');
    const card = win.locator('#ai-messages .dxa-card[data-kind="site"]').first();
    await expect(card).toBeVisible({ timeout: 30000 });

    // 2. The card is real: the files are served from the artifact's own
    //    virtual host (real origin — no flattened srcdoc), and the file count
    //    chip is honest.
    // A save/regenerate stages a hidden twin frame and swaps on load (V20):
    // during that window two frames exist, so everything targets the visible
    // one (`:not([style*="visibility: hidden"])`) or tolerates the pair.
    const frame = card.locator('iframe.dxa-frame').first();
    await expect(frame).toHaveCount(1);
    const frameSrc = await frame.getAttribute('src');
    expect(frameSrc).toMatch(/^dexsite:\/\/[0-9a-f]{8}\/index\.html/);
    expect(await frame.getAttribute('srcdoc')).toBeNull();
    await expect(card.locator('.dxa-files')).toHaveText('5 files');

    // 3. The served page actually runs: the model's script wrote to the DOM.
    const livePreview = card.locator('iframe.dxa-frame:not([style*="visibility: hidden"])');
    const innerFrame = livePreview.contentFrame();
    const clickPreview = (control, label, navigation) => trustedPreviewClick(app, win, livePreview, control, label, navigation);
    await expect(innerFrame.locator('#now')).toHaveText('Next high tide in 2h', { timeout: 15000 });

    // 3b. Multi-page: the chrome lists both pages, and a real in-page link
    //     navigates the frame through the virtual host (not srcdoc routing).
    await expect(card.locator('.dxa-page-btn')).toHaveCount(2);
    await clickPreview(innerFrame.locator('#go-about'), 'About the tides', {from:'/index.html',to:'/about.html'});
    // 30s: the in-frame navigation races a fresh host page load; under a full
    // parallel suite run on a loaded machine this step stalled past 15s once
    // (the spec passes alone in ~50s, and the whole run took 8m vs the usual
    // 4m). Same slow-machine budget as the post-save step below.
    await expect(innerFrame.locator('[data-testid="head"]')).toHaveText('About the tides', { timeout: 30000 });
    // The chrome follows an in-frame navigation (main's frame-navigation
    // bridge): the active page button and the page label both catch up.
    await expect(card.locator('.dxa-page-btn[title="about.html"]')).toHaveClass(/on/, { timeout: 15000 });
    await expect(card.locator('.dxa-site-page')).toHaveText('about.html');
    await clickPreview(innerFrame.locator('#back-home'), 'Return to the tide clock', {from:'/about.html',to:'/index.html'});
    await expect(innerFrame.locator('[data-testid="head"]')).toHaveText('Low tide', { timeout: 30000 });
    await expect(card.locator('.dxa-page-btn[title="index.html"]')).toHaveClass(/on/, { timeout: 15000 });
    await expect(card.locator('.dxa-site-page')).toHaveText('index.html');
    // The chrome can navigate too, and the active page is marked.
    await card.locator('.dxa-page-btn[title="index.html"]').click();
    await expect(innerFrame.locator('[data-testid="head"]')).toHaveText('Low tide', { timeout: 15000 });

    // 3c. Storage and fetch of the site's own files work on the served origin:
    //     localStorage persists per artifact host, data.json comes from the
    //     file set — both impossible under the old single-document sandbox.
    await clickPreview(innerFrame.locator('#save'), 'Save site state');
    await expect(innerFrame.locator('#now')).toHaveText('saved:yes', { timeout: 10000 });
    await clickPreview(innerFrame.locator('#load'), 'Load local site data');
    await expect(innerFrame.locator('#now')).toHaveText('json:42', { timeout: 10000 });

    // 3c2. Interactions work from the keyboard too: focus the real button and
    //      press Enter — the same handler runs as a click (interaction proof,
    //      not just element presence).
    await innerFrame.locator('#save').focus();
    await innerFrame.locator('#save').press('Enter');
    await expect(innerFrame.locator('#now')).toHaveText('saved:yes', { timeout: 10000 });

    // 3d. "Download HTML" exports the page on screen: ask for about.html's
    //     single-file form and check it is that page, not the entry.
    const aboutExport = await win.evaluate(async () => {
      const list = await window.dexerion.invoke('dex:ai-chats-list');
      const chat = await window.dexerion.invoke('dex:ai-chat-open', list[0].id);
      const message = chat.messages.find((m) => m.artifact && m.artifact.kind === 'site');
      return window.dexerion.invoke('dex:ai-artifact-html', { artifact: message.artifact, page: 'about.html' });
    });
    expect(aboutExport.page).toBe('about.html');
    expect(aboutExport.html).toContain('About the tides');
    expect(aboutExport.html).not.toContain('Low tide');

    // 3e. The health strip names a real finding from the site validator (the
    //     fixture has no <title>, no charset, no <main>) and offers the
    //     concrete repair path ("Fix with AI" hands the issue list back).
    await expect(card.locator('.dxa-issues')).toBeVisible({ timeout: 15000 });
    await expect(card.locator('.dxa-issues')).toContainText(/title|charset|main/i);
    await expect(card.locator('.dxa-issue-fix')).toBeVisible();
    await expect(card.locator('.dxa-issues .dxa-issue-btn').first()).toBeVisible();
    // The strip is chat content, not preview chrome: it must be outside the
    // iframe wrapper so the generated site is never covered by diagnostics.
    await expect(card.locator('.dxa-site .dxa-issues')).toHaveCount(0);
    await expect(card.locator('.dxa-preview-issues .dxa-issues')).toBeVisible();

    // 3f. Component hygiene runs on the live artifact: the fixture's
    //     class="lede" has no CSS rule anywhere, and the validator says so.
    const hygiene = await win.evaluate(async () => {
      const list = await window.dexerion.invoke('dex:ai-chats-list');
      const chat = await window.dexerion.invoke('dex:ai-chat-open', list[0].id);
      const message = chat.messages.find((m) => m.artifact && m.artifact.kind === 'site');
      const diag = await window.dexerion.invoke('dex:ai-artifact-diagnose', { artifact: message.artifact });
      return (diag.issues || []).map((i) => i.code);
    });
    expect(hygiene).toContain('quality-html-unstyled-class');

    // 3h. The Focus preview (V11): the card's primary action opens the site
    //     in a dedicated overlay beside the chat, and closes cleanly.
    await card.getByRole('button', { name: 'Preview', exact: true }).click();
    const overlayState = async () => app.evaluate(async ({ BrowserWindow, webContents }) => {
      const w = BrowserWindow.getAllWindows()[0];
      const list = webContents.getAllWebContents().filter((wc) => /^dexerion:\/\/artifact\?.*overlay=1/.test(wc.getURL() || ''));
      return { count: list.length, url: list[0] ? list[0].getURL() : '', children: w ? w.contentView.children.length : 0 };
    });
    await expect.poll(async () => (await overlayState()).count, { timeout: 20000 }).toBe(1);
    const overlayShown = await overlayState();
    expect(overlayShown.url).toContain('overlay=1');
    expect(overlayShown.children).toBeGreaterThanOrEqual(2);

    // 3h2. Fullscreen: the preview can leave the page-area gutter and own every
    // pixel of the window (maximized), then restore its docked bounds and size.
    const fsButtonVisible = await app.evaluate(async ({ webContents }) => {
      const ov = webContents.getAllWebContents().find((wc) => /dexerion:\/\/artifact\?.*overlay=1/.test(wc.getURL() || ''));
      return ov ? ov.executeJavaScript('!!document.getElementById("btnFullscreen") && !document.getElementById("btnFullscreen").hidden') : false;
    });
    expect(fsButtonVisible).toBe(true);
    const preview = async () => app.evaluate(async ({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows()[0];
      const cb = w.getContentBounds();
      const ov = (w.contentView.children || []).find((v) => /overlay=1/.test(((v.webContents && v.webContents.getURL()) || '')));
      return { cb, b: ov ? ov.getBounds() : null, maximized: w.isMaximized() };
    });
    const docked = await preview();
    expect(docked.b).toBeTruthy();
    expect(docked.b.x).toBeGreaterThan(0); // rail/chrome gutter kept while docked
    expect(await win.evaluate(() => window.dexerion.invoke('dex:overlay-fullscreen', { kind: 'site' })))
      .toEqual({ ok: true, fullscreen: true });
    await expect.poll(async () => {
      const s = await preview();
      return !!(s.b && s.b.x === 0 && s.maximized && s.b.width >= s.cb.width - 2);
    }, { timeout: 15000 }).toBe(true);
    expect(await win.evaluate(() => window.dexerion.invoke('dex:overlay-fullscreen-state', { kind: 'site' }))).toBe(true);
    await win.evaluate(() => window.dexerion.invoke('dex:overlay-fullscreen', { kind: 'site', fullscreen: false }));
    await expect.poll(async () => (await preview()).b.x, { timeout: 15000 }).toBeGreaterThan(0);
    expect(await win.evaluate(() => window.dexerion.invoke('dex:overlay-fullscreen-state', { kind: 'site' }))).toBe(false);

    await win.evaluate(() => window.dexerion.invoke('dex:site-overlay-close'));
    await expect.poll(async () => (await overlayState()).count, { timeout: 10000 }).toBe(0);

    // 3i. Console capture (V10): the page's own console.error reaches the
    //     card's badge, and the panel shows the message. Never strip spam.
    const consoleBtn = card.locator('.dxa-console-btn');
    await expect(consoleBtn).toBeVisible({ timeout: 15000 });
    await expect(consoleBtn.locator('.dxa-console-count')).toHaveText('1');
    await consoleBtn.click();
    await expect(card.locator('.dxa-console')).toContainText('boom-tide');

    // 4. Live edit: change the heading in the Code panel and save. Code lives in
    //    the card's ⋯ menu (the primary pair stays visible on one line). The
    //    menu closes on a real thread scroll; between two separate Playwright
    //    clicks the actionability scroll can trip that listener and hide the
    //    item. Trigger both clicks in one task so the second lands first — the
    //    same proven fix used by nextgen-intensive.spec.js for the Design item.
    const openFromMenu = () => card.evaluate((el) => {
      const more = el.querySelector('button[aria-label="More actions"]');
      if (!more) throw new Error('More actions button missing');
      more.click();
      const code = Array.from(el.querySelectorAll('.dxa-menu .dxa-menu-item'))
        .find((b) => b.textContent.trim() === 'Code');
      if (!code) throw new Error('Code menu item missing');
      code.click();
    });
    await openFromMenu();
    await expect.poll(()=>editorEval(app,"!document.querySelector('#workspace')?.hidden && !!document.querySelector('textarea')")).toBe(true);
    await expect(card.locator('.dxa-code-edit')).toHaveCount(0);
    const dock = await app.evaluate(({ BrowserWindow }) => {
      for (const w of BrowserWindow.getAllWindows()) {
        const v = w.contentView.children.find(x => x.getVisible() && /overlay=1.*edit=1/.test(x.webContents?.getURL() || ''));
        if (v) return v.getBounds();
      }
      return null;
    });
    const chatBox = await win.locator('#ai-sidebar').boundingBox();
    expect(dock?.width).toBeGreaterThan(100);
    expect(dock.x + dock.width).toBeLessThanOrEqual(chatBox.x + 3);
    await win.fill('#ai-input','Chat remains available beside Code');
    await expect(win.locator('#ai-input')).toHaveValue('Chat remains available beside Code');
    await win.fill('#ai-input','');
    const srcBeforeEdit = await frame.getAttribute('src');
    await expect.poll(() => editorPreview(app), {message:'Original generated workspace preview'}).toMatchObject({
      requested:expect.stringMatching(/^dexsite:\/\/[0-9a-f]{8}\/index\.html$/),
      paintedRegion:true, selectedPage:'index.html', error:'',
      document:{ready:'complete',heading:'Low tide'},
    });
    const chatsPath = path.join(profile, 'Accounts', 'default', 'chats.json');
    const savedSite = () => {
      if (!fs.existsSync(chatsPath)) return null;
      return JSON.parse(fs.readFileSync(chatsPath,'utf8')).flatMap(chat=>chat.messages)
        .find(message=>message.artifact?.kind==='site' && message.artifact.title==='Tide clock')?.artifact;
    };
    const workspaceSnapshot = capture => app.evaluate(async ({BrowserWindow},{shell,capture})=>{
      const owner=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL()===shell);
      const editors=owner?.contentView.children.filter(v=>v.getVisible() && v.webContents &&
        !v.webContents.isDestroyed() && /overlay=1.*edit=1/.test(v.webContents.getURL())) || [];
      if(editors.length!==1) throw new Error('Expected a unique visible Code workspace in the fixture shell.');
      const wc=editors[0].webContents;
      return { id:wc.id, png:capture ? (await wc.capturePage()).toPNG().toString('base64') : null };
    },{shell:win.url(),capture});
    const originalWorkspaceSource=(await editorPreview(app)).requested;
    // Change the heading without breaking the fixture script's existing DOM
    // contract. Removing the Save/Load controls makes the preview correctly
    // surface a site error even when it rendered the exact saved revision.
    const originalHtml = await editorEval(app,"document.querySelector('textarea:not([hidden])')?.value");
    expect(originalHtml).toContain('<h1 data-testid="head">Low tide</h1>');
    const editedHtml = originalHtml.replace('<h1 data-testid="head">Low tide</h1>', '<h1 data-testid="head">High tide</h1>');
    await expect.poll(() => savedSite()?.version).toBe(1);
    const baseArtifact = savedSite();
    expect(baseArtifact.files.find(file=>file.path==='index.html').content).toBe(originalHtml);
    await editSource(app,editedHtml);
    await expect.poll(()=>editorEval(app,"document.getElementById('state').textContent")).toBe('Unsaved changes');
    const unsaved = await workspaceSnapshot(false);
    milestone('unsaved-overlay-close:begin');
    const unsavedClosed = await closeCodeWorkspace(app,win.url(),unsaved.id,
      stage=>milestone(stage.replace(/^overlay-close:/,'unsaved-overlay-close:')));
    expect(unsavedClosed,'trusted Close and exact unsaved-workspace disposal')
      .toMatchObject({ dispatched:true,trusted:true,detached:true,destroyed:true,crashed:false });
    await expect.poll(async () => (await overlayState()).count).toBe(0);
    expect(savedSite()).toEqual(baseArtifact);
    milestone('unsaved-overlay-close:end');
    // The other entry point, in the health strip, reopens the same draft.
    await card.getByRole('button',{name:'Open Code',exact:true}).click();
    await expect.poll(()=>editorEval(app,"document.querySelector('textarea:not([hidden])')?.value")).toBe(editedHtml);
    expect((await workspaceSnapshot(false)).id).not.toBe(unsaved.id);
    expect(savedSite()).toEqual(baseArtifact);
    milestone('unsaved-overlay-close:draft-restored-v1-unchanged');
    await editorEval(app,"document.getElementById('save').click(); true");
    await expect.poll(()=>editorEval(app,"document.getElementById('state').textContent")).toContain('Saved · v2');
    const durable = savedSite();
    expect(durable?.version).toBe(2);
    expect(durable.files.find(file=>file.path==='index.html').content).toBe(editedHtml);
    const normalized = normalizeArtifact({kind:'site',title:durable.title,files:durable.files});
    expect(normalized.ok).toBe(true);
    const expectedWorkspaceSource = registerSiteArtifact(new Map(), normalized.artifact).url;
    expect(expectedWorkspaceSource).not.toBe(originalWorkspaceSource);
    // Three independent positive stages. If Windows shows old content again,
    // the failing assertion exposes whether it was registration, routing or
    // rendering. Do not just sample the first matching scheme in the session.
    await expect.poll(() => editorPreview(app), {message:'Editor requested the durably saved source'}).toMatchObject({
      requested:expectedWorkspaceSource, paintedRegion:true, selectedPage:'index.html', error:'',
    });
    const servedSource = await app.evaluate(async ({BrowserWindow},url) => {
      const editor=BrowserWindow.getAllWindows().flatMap(w=>w.contentView.children).find(v=>
        v.getVisible() && /overlay=1.*edit=1/.test(v.webContents?.getURL() || ''));
      if (!editor) throw new Error('No live editor session for the persisted source');
      const response=await editor.webContents.session.fetch(url);
      return {status:response.status, html:await response.text()};
    },expectedWorkspaceSource);
    expect(servedSource.status).toBe(200);
    expect(servedSource.html).toContain('High tide');
    expect(servedSource.html).not.toContain('Low tide');
    await expect.poll(() => editorPreview(app), {message:'Visible editor iframe committed and rendered the saved page'}).toMatchObject({
      requested:expectedWorkspaceSource, paintedRegion:true, error:'',
      committedUrls:expect.arrayContaining([expectedWorkspaceSource]),
      document:{url:expectedWorkspaceSource,ready:'complete',heading:'High tide'},
    });
    expect(await editorEval(app,"document.querySelector('#highlight .tok-tag') !== null")).toBe(true);
    milestone('workspace-capture:begin');
    const snapshot = await workspaceSnapshot(true);
    expect(Buffer.from(snapshot.png,'base64').length).toBeGreaterThan(1000);
    const screenshot=testInfo.outputPath('website-code-workspace.png');
    fs.mkdirSync(path.dirname(screenshot),{recursive:true});
    fs.writeFileSync(screenshot,Buffer.from(snapshot.png,'base64'));
    milestone('workspace-capture:end');
    milestone('overlay-close:begin');
    const closed = await closeCodeWorkspace(app,win.url(),snapshot.id,milestone);
    expect(closed,'trusted Close and exact native detach/destruction must both be observed')
      .toMatchObject({ dispatched:true,trusted:true,detached:true,destroyed:true,crashed:false });
    await expect.poll(async () => (await overlayState()).count, {timeout:10000}).toBe(0);

    milestone('overlay-close:end');
    // The save re-registers the edited files under a new host and the frame
    // navigates to it (the old host id no longer matches the content). This
    // step races a fresh host registration + navigation + script execution,
    // and on this machine that has been measured past 15 s under load (a
    // 52 s run became 1.3 m in the same session) — hence the 30 s budget,
    // matching the other slow-machine waits.
    milestone('frame-commit:begin');
    await expect.poll(async () => frame.getAttribute('src'), { timeout: 30000 }).not.toBe(srcBeforeEdit);
    // …and the page genuinely re-ran on the served origin. 45s: this one step
    // has failed once in seven runs at 30s on a loaded machine (the reload
    // races host registration + navigation + script execution), while the
    // app-side work measured is well under a second.
    await expect(innerFrame.locator('[data-testid="head"]')).toHaveText('High tide', { timeout: 45000 });

    milestone('frame-commit:end');
    // 5. The edit is on disk, not just on screen.
    milestone('persisted-artifact:begin');
    const onDisk = await win.evaluate(async () => {
      const list = await window.dexerion.invoke('dex:ai-chats-list');
      const chat = await window.dexerion.invoke('dex:ai-chat-open', list[0].id);
      const message = chat.messages.find((m) => m.artifact && m.artifact.kind === 'site');
      const index = message.artifact.files.find((f) => f.path === 'index.html');
      return { version: message.artifact.version, heading: index.content.includes('High tide'), history: (message.artifact.history || []).length };
    });
    expect(onDisk.heading).toBe(true);
    expect(onDisk.history).toBe(1);
    // Profile writes are batched, so the disk copy lands a moment later.
    await expect.poll(() => findOnDisk(profile, 'High tide'), { timeout: 10000 }).toBe(true);
    await expect.poll(() => findOnDisk(profile, 'tide-clock.preview.html') === false, { timeout: 1000 }).toBe(true);

    milestone('persisted-artifact:end');
    // 6. Project export: the zip holds the edited files plus the runnable page.
    milestone('project-export:begin');
    const zip = await win.evaluate(async ({ target }) => {
      const list = await window.dexerion.invoke('dex:ai-chats-list');
      const chat = await window.dexerion.invoke('dex:ai-chat-open', list[0].id);
      const message = chat.messages.find((m) => m.artifact && m.artifact.kind === 'site');
      return window.dexerion.invoke('dex:ai-artifact-zip', { artifact: message.artifact, path: target });
    }, { target: zipPath });
    expect(zip.ok).toBe(true);
    // V13: one top-level folder, a README, and one PDF per page (printed on
    // the way through the same pipeline the Download-PDF action uses).
    const entries = new AdMZip(zipPath).getEntries().map((e) => e.entryName).sort();
    expect(entries).toEqual([
      'tide-clock/README.txt',
      'tide-clock/about.html',
      'tide-clock/app.js',
      'tide-clock/data.json',
      'tide-clock/index.html',
      'tide-clock/pdf/about.pdf',
      'tide-clock/pdf/index.pdf',
      'tide-clock/pdf/site.pdf',
      'tide-clock/preview.html',
      'tide-clock/styles.css',
    ]);
    expect(new AdMZip(zipPath).readAsText('tide-clock/index.html')).toContain('High tide');
    expect(new AdMZip(zipPath).readAsText('tide-clock/preview.html')).toContain('Next high tide in 2h');
    const pdfBytes = new AdMZip(zipPath).readFile('tide-clock/pdf/index.pdf');
    expect(pdfBytes.slice(0, 4).toString()).toBe('%PDF');
    expect(pdfBytes.length).toBeGreaterThan(1000);
    // V20: the whole site also ships as ONE combined PDF (all pages, native
    // pagination) beside the per-page files.
    const wholePdf = new AdMZip(zipPath).readFile('tide-clock/pdf/site.pdf');
    expect(wholePdf.slice(0, 4).toString()).toBe('%PDF');
    expect(wholePdf.length).toBeGreaterThan(1000);
    expect(new AdMZip(zipPath).readAsText('tide-clock/README.txt')).toContain('module');

    milestone('project-export:end');
    // 7. The standalone document is offline: no external CSS/JS/font references.
    milestone('standalone-viewer:begin');
    const standalone = await win.evaluate(async () => {
      const list = await window.dexerion.invoke('dex:ai-chats-list');
      const chat = await window.dexerion.invoke('dex:ai-chat-open', list[0].id);
      const message = chat.messages.find((m) => m.artifact && m.artifact.kind === 'site');
      const res = await window.dexerion.invoke('dex:ai-artifact-html', { artifact: message.artifact });
      return res;
    });
    expect(standalone.ok).toBe(true);
    expect(standalone.html).not.toMatch(/<link[^>]*stylesheet/i);
    expect(standalone.html).not.toMatch(/<script[^>]*\ssrc=/i);
    expect(standalone.html).toContain('<style data-src="styles.css">');

    // 8. The artifact viewer page renders the same artifact in its own tab.
    const chatHandle = await win.evaluate(async () => {
      const list = await window.dexerion.invoke('dex:ai-chats-list');
      return list[0].id;
    });
    await win.evaluate(async ({ id }) => {
      const chat = await window.dexerion.invoke('dex:ai-chat-open', id);
      const index = chat.messages.findIndex((m) => m.artifact && m.artifact.kind === 'site');
      await window.dexerion.invoke('dex:new-tab', 'dexerion://artifact?chat=' + encodeURIComponent(id) + '&i=' + index, false);
    }, { id: chatHandle });
    await expect.poll(async () => win.evaluate(() => document.querySelectorAll('#tabs .tab').length), { timeout: 20000 }).toBeGreaterThan(1);
    await expect.poll(
      () => win.evaluate(() => Array.from(document.querySelectorAll('#tabs .tab')).some((t) => /Tide clock/.test(t.textContent))),
      { timeout: 20000 },
    ).toBe(true);
    // Tabs are WebContentsViews, not Playwright windows: read the page through
    // main's webContents so the assertion is about the rendered DOM.
    const viewer = await app.evaluate(async ({ webContents }) => {
      const wc = webContents.getAllWebContents().find((w) => /dexerion:\/\/artifact/.test(w.getURL() || ''));
      if (!wc) return null;
      return {
        url: wc.getURL(),
        dom: await wc.executeJavaScript('({ title: document.title, kind: (document.getElementById("kind") || {}).textContent, frames: document.querySelectorAll(".dxa-frame").length, src: (document.querySelector(".dxa-frame") || {}).getAttribute ? (document.querySelector(".dxa-frame").getAttribute("src") || "") : "" })'),
      };
    });
    expect(viewer).toBeTruthy();
    expect(viewer.url).toContain('dexerion://artifact');
    expect(viewer.dom.title).toContain('Tide clock');
    expect(viewer.dom.kind).toBe('site');
    expect(viewer.dom.frames).toBe(1);
    expect(viewer.dom.src).toMatch(/^dexsite:\/\//);
    // The viewer's host serves the *edited* bytes: fetch the frame's own URL
    // in main (protocol handling goes through the session, like the frame).
    const served = await app.evaluate(async ({ net }, src) => {
      const res = await net.fetch(src);
      const body = await res.text();
      return { status: res.status, edited: body.includes('High tide') };
    }, viewer.dom.src);
    expect(served.status).toBe(200);
    expect(served.edited).toBe(true);

    milestone('standalone-viewer:end');
    // 9. The Files library finds the artifact by a phrase inside it. This is the
    //    check for the shadowed-render bug: the full-text hits were computed,
    //    sent, and then silently dropped by the page, so only title matches
    //    ever showed.
    milestone('files-library:begin');
    await win.evaluate(() => window.dexerion.invoke('dex:new-tab', 'dexerion://files', false));
    const searchHtml = [
      "(() => {",
      "  const q = document.getElementById('q');",
      "  if (!q) return null;",
      "  q.value = 'High tide';",
      "  q.dispatchEvent(new Event('input', { bubbles: true }));",
      "  return true;",
      "})()",
    ].join('\n');
    const readRows = [
      "(() => {",
      "  const rows = Array.from(document.querySelectorAll('#reports .dx-item'));",
      "  return { rows: rows.length, text: rows.map((r) => r.innerText.replace(/ +/g, ' ')).join(' | ').slice(0, 400) };",
      "})()",
    ].join('\n');
    const found = await app.evaluate(async ({ webContents }, code) => {
      const [setup, read] = code;
      for (let i = 0; i < 30; i += 1) {
        const wc = webContents.getAllWebContents().find((w) => /dexerion:\/\/files/.test(w.getURL() || ''));
        if (!wc) { await new Promise((r) => setTimeout(r, 400)); continue; }
        try {
          const ready = await wc.executeJavaScript('document.readyState');
          if (ready !== 'complete') { await new Promise((r) => setTimeout(r, 400)); continue; }
          await wc.executeJavaScript(setup);
          await new Promise((r) => setTimeout(r, 1200));
          return await wc.executeJavaScript(read);
        } catch { /* retry */ }
        await new Promise((r) => setTimeout(r, 400));
      }
      return null;
    }, [searchHtml, readRows]);
    expect(found).not.toBeNull();
    // The phrase lives in the edited index.html, not in the title: only the
    // full-text index can surface this row.
    expect(found.rows).toBeGreaterThan(0);
    expect(found.text).toContain('High tide');

    milestone('files-library:end');
    // 10. Preview editing (V12): with edit mode on, clicking the heading in
    //     the frame opens the inline editor; Update rewrites index.html
    //     through the validated save path and the served page re-renders.
    milestone('inline-edit:begin');
    await card.getByRole('button', { name: 'Edit text in the preview' }).click();
    await clickPreview(innerFrame.locator('[data-testid="head"]'), 'Pick generated text in Edit mode');
    await expect(card.locator('.dxa-editbar')).toBeVisible({ timeout: 10000 });
    await expect(card.locator('.dxa-editbar-input')).toHaveValue('High tide');
    await card.locator('.dxa-editbar-input').fill('Big tide');
    await card.locator('.dxa-editbar-save').click();
    await expect(card.locator('.dxa-editbar')).toBeHidden({ timeout: 10000 });
    const savedInline = () => win.evaluate(async () => {
      const list = await window.dexerion.invoke('dex:ai-chats-list');
      const chat = await window.dexerion.invoke('dex:ai-chat-open', list[0].id);
      return chat.messages.find((m) => m.artifact && m.artifact.kind === 'site').artifact;
    });
    // Separate the saved revision from navigation evidence: an input/control
    // failure should not be mistaken for stale or non-committing preview HTML.
    await expect.poll(async () => {
      const saved = await savedInline();
      return {
        edited: saved.files.find((f) => f.path === 'index.html').content.includes('Big tide'),
        history: (saved.history || []).length,
      };
    }, { timeout: 10000 }).toEqual({ edited: true, history: 2 });
    const inlineHost = registerSiteArtifact(new Map(), (await savedInline())).id;
    expect(inlineHost).toBe('site-37970720'); // Previously interpreted as IPv4 by Chromium.
    await expect(livePreview).toHaveAttribute('src', new RegExp('^dexsite://' + inlineHost + '/index[.]html[?]'),
      { timeout: 15000 });
    await expect(innerFrame.locator('[data-testid="head"]')).toHaveText('Big tide', { timeout: 15000 });
    // The new document must inherit Edit mode without asking people to
    // toggle it off and on for every edit.
    await clickPreview(innerFrame.locator('[data-testid="head"]'), 'Pick text in the committed revision');
    await expect(card.locator('.dxa-editbar-input')).toHaveValue('Big tide');
    await card.locator('.dxa-editbar-cancel').click();
    // The separate Code workspace must accept the same canonical host.
    await card.getByRole('button', { name: 'Open Code', exact: true }).click();
    const inlineUrl = 'dexsite://' + inlineHost + '/index.html';
    await expect.poll(() => editorPreview(app), { message: 'Code loads the exact numeric-derived revision' })
      .toMatchObject({ requested:inlineUrl, error:'', paintedRegion:true,
        committedUrls:expect.arrayContaining([inlineUrl]),
        document:{url:inlineUrl,ready:'complete',heading:'Big tide'} });
    milestone('inline-edit:end');
  } finally {
    milestone('teardown:begin');
    await app.close();
    milestone('teardown:app-closed');
    await mock.close();
    try { fs.rmSync(zipPath, { force: true }); } catch {}
    milestone('teardown:end');
  }
});

// "Fix with AI" injects a repair ask with the word "website" in it. That ask
// must take the deterministic site-revision route (not the generic skill loop,
// which used to reject it), and come back as a new site artifact in the chat.
test('fix with AI returns a repaired site', async () => {
  const mock = await startAiMock({ reply: SITE_REPLY });
  const { app, win } = await launchDexerion({ aiBase: mock.url });
  try {
    await win.evaluate(async () => {
      await window.dexerion.invoke('dex:ai-key-set', 'nvapi-e2e-fix-key');
      await window.dexerion.invoke('dex:ai-open');
    });
    await win.waitForSelector('#ai-sidebar:not([hidden])', { timeout: 20000 });
    await expect(win.locator('#ai-setup')).toBeHidden({ timeout: 20000 });
    await win.fill('#ai-input', 'build me a tide clock site');
    await win.press('#ai-input', 'Enter');
    const card = win.locator('#ai-messages .dxa-card[data-kind="site"]').first();
    await expect(card).toBeVisible({ timeout: 30000 });
    await expect(card.locator('.dxa-issue-fix')).toBeVisible({ timeout: 20000 });

    const chatState = async () => win.evaluate(async () => {
      const list = await window.dexerion.invoke('dex:ai-chats-list');
      const chat = await window.dexerion.invoke('dex:ai-chat-open', list[0].id);
      const messages = Array.isArray(chat.messages) ? chat.messages : [];
      const lastUser = [...messages].reverse().find((m) => m && m.role === 'user');
      const sites = messages.filter((m) => m && m.artifact && m.artifact.kind === 'site');
      return {
        messages: messages.length,
        sites: sites.length,
        lastUser: lastUser ? String(lastUser.text || '') : '',
        files: sites.length ? (sites[sites.length - 1].artifact.files || []).map((f) => f.path) : [],
      };
    });
    const before = await chatState();
    expect(before.sites).toBe(1);

    // A manual code save is the source of truth for Dexi's next revision.
    await card.getByRole('button',{name:'Open Code',exact:true}).click();
    await expect.poll(()=>editorEval(app,"document.querySelector('textarea:not([hidden])')?.value")).toContain('Low tide');
    const original = await editorEval(app,"document.querySelector('textarea:not([hidden])').value");
    await editSource(app,original.replace('Low tide','Manual tide marker'));
    await editorEval(app,"document.getElementById('save').click(); true");
    await expect.poll(()=>editorEval(app,"document.getElementById('state').textContent")).toContain('Saved · v2');
    await card.locator('.dxa-issue-fix').click();
    await expect.poll(async () => (await chatState()).sites, { timeout: 45000 }).toBeGreaterThan(before.sites);
    const after = await chatState();
    expect(after.sites).toBeGreaterThanOrEqual(2);
    expect(after.lastUser).toContain('Fix the quality issues the website checker found');
    expect(after.files).toContain('index.html');

    // The bug this locks down: the repair ask used to reach the site writer as
    // a brand-new "make a website" brief, so the model invented a different
    // product instead of editing the clicked site. The NIM mock records the
    // exact wire request, so prove the revision carried the original source.
    // The first revision request carries the full source. A later
    // interactivity-repair turn quotes only the opening of the brief.
    const revisionWire = mock.requests
      .map((r) => JSON.stringify(r.body))
      .find((wire) => wire.includes('REVISION CONTRACT'));
    expect(revisionWire, 'the site writer never received a revision prompt').toBeTruthy();
    expect(revisionWire).toContain('Tide clock');
    expect(revisionWire).toContain('Manual tide marker');
    expect(revisionWire).toContain('Fix the quality issues the website checker found');
    expect(revisionWire).toContain('SITE REVISION MODE');
  } finally {
    await app.close();
    await mock.close();
  }
});

test('narrow windows can switch between native Code and Dexi without resizing or losing a draft', async ({}, testInfo) => {
  const mock = await startAiMock({reply:SITE_REPLY});
  const { app, win } = await launchDexerion({aiBase:mock.url});
  const geometry = (w) => app.evaluate(({ BrowserWindow }, width) => {
    const win=BrowserWindow.getAllWindows()[0];
    if (width) win.setContentSize(width,680);
    const v = win.contentView.children.find(x=>/overlay=1.*edit=1/.test(x.webContents?.getURL() || ''));
    return { window:win.getContentSize(), dock:v?.getVisible() ? v.getBounds() : null, editorId:v?.webContents.id || null };
  },w);
  const showChat = () => app.evaluate(async ({ BrowserWindow }) => {
    const owner = BrowserWindow.getAllWindows()[0];
    const surface = owner.contentView.children.find(view =>
      view.getVisible() && /^dexerion:\/\/artifact\/?\?.*overlay=1.*edit=1/.test(view.webContents?.getURL() || ''));
    const wc = surface?.webContents;
    if (!wc) throw new Error('Expected a visible native Code surface.');
    const url = wc.getURL(), delay = ms => new Promise(resolve => setTimeout(resolve, ms));
    owner.focus();
    wc.focus();
    const focused = await wc.executeJavaScript(`(() => {
      const button = document.getElementById('show-chat');
      if (!button || button.disabled || button.hidden) throw new Error('Show Dexi is not actionable');
      button.focus();
      window.__compactInput = { enter: false, click: false };
      button.addEventListener('keydown', event => {
        if (event.isTrusted && event.key === 'Enter') window.__compactInput.enter = true;
      }, {once:true});
      button.addEventListener('click', event => {
        if (event.isTrusted && event.detail === 0) window.__compactInput.click = true;
      }, {once:true, capture:true});
      return document.activeElement === button;
    })()`);
    if (!focused) throw new Error('Show Dexi did not receive keyboard focus.');
    const attachedHere = !wc.debugger.isAttached();
    if (attachedHere) wc.debugger.attach('1.3');
    try {
      const key = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 };
      // Electron keyDown/keyUp alone does not carry the translated carriage
      // return on Windows. Chromium uses it to activate a native button.
      await wc.debugger.sendCommand('Input.dispatchKeyEvent', { ...key, type: 'keyDown', text: '\r', unmodifiedText: '\r' });
      await wc.debugger.sendCommand('Input.dispatchKeyEvent', { ...key, type: 'keyUp' });
      let input;
      for (let i=0; i<20; ++i) {
        if (wc.isDestroyed() || wc.getURL() !== url) throw new Error('Code document was replaced during navigation.');
        input = await wc.executeJavaScript('window.__compactInput');
        if (input?.enter && input?.click) return;
        await delay(25);
      }
      throw new Error('Trusted Return did not activate Show Dexi: ' + JSON.stringify(input));
    } finally {
      if (attachedHere && !wc.isDestroyed() && wc.debugger.isAttached()) wc.debugger.detach();
    }
  });
  try {
    await win.evaluate(async () => {
      await window.dexerion.invoke('dex:ai-key-set','nvapi-e2e-small-editor');
      await window.dexerion.invoke('dex:ai-open');
    });
    await expect(win.locator('#ai-setup')).toBeHidden({timeout:20000});
    await expect(win.locator('#ai-input')).toBeEnabled({timeout:20000});
    await win.fill('#ai-input','build me a tide clock site');
    await win.press('#ai-input','Enter');
    const card=win.locator('#ai-messages .dxa-card[data-kind="site"]').first();
    await geometry(550);
    await expect.poll(async()=> (await geometry()).window[0]).toBeLessThan(601);
    const narrowed = (await geometry()).window[0];
    expect(narrowed).toBeGreaterThanOrEqual(480);
    await card.getByRole('button',{name:'Open Code',exact:true}).click();
    await expect.poll(()=>editorEval(app,"document.querySelector('textarea:not([hidden])')?.value")).toContain('Low tide');
    await expect.poll(async()=> (await geometry()).dock?.width).toBe(narrowed);
    expect((await geometry()).window[0]).toBe(narrowed);
    await expect.poll(()=>editorEval(app,"!document.getElementById('show-chat').hidden")).toBe(true);
    await expect(win.locator('#ai-sidebar')).toHaveJSProperty('inert',true);
    const draft='<!doctype html>\n<title>Draft stays open</title><main>Draft only</main>';
    await editSource(app,draft);
    await expect.poll(()=>editorEval(app,"document.querySelector('textarea:not([hidden])')?.value")).toBe(draft);
    const png = await app.evaluate(async ({webContents})=>{
      const wc=webContents.getAllWebContents().find(w=>/overlay=1.*edit=1/.test(w.getURL()));
      return (await wc.capturePage()).toPNG().toString('base64');
    });
    const screenshot=testInfo.outputPath('website-code-compact.png');
    fs.mkdirSync(path.dirname(screenshot),{recursive:true}); fs.writeFileSync(screenshot,Buffer.from(png,'base64'));
    await test.step('Open Dexi from the compact native Code pane', showChat);
    await expect.poll(async()=> (await geometry()).dock).toBe(null);
    await expect(win.locator('#ai-sidebar')).toHaveJSProperty('inert',false);
    await expect(win.locator('#ai-input')).toBeFocused();
    const back=win.getByRole('button',{name:'Back to Code',exact:true});
    await expect(back).toBeVisible();
    await back.press('Enter');
    await expect.poll(async()=> (await geometry()).dock?.width).toBe(narrowed);
    expect((await geometry()).window[0]).toBe(narrowed);
    await expect.poll(()=>editorEval(app,"document.querySelector('textarea:not([hidden])')?.value")).toBe(draft);
    await expect(back).toBeHidden();
    // Resizing while Dexi is selected reveals both panes, not a hidden editor.
    await test.step('Return to Dexi before widening the native window', showChat);
    await expect(back).toBeVisible();
    await geometry(1280);
    await expect(back).toBeHidden();
    await expect.poll(()=>editorEval(app,"document.getElementById('show-chat').hidden")).toBe(true);
    const g=await geometry(), chatBox=await win.locator('#ai-sidebar').boundingBox();
    expect(g.window[0]).toBeGreaterThan(1100);
    expect(g.dock?.width).toBeGreaterThanOrEqual(360);
    expect(g.dock.x+g.dock.width).toBeLessThanOrEqual(chatBox.x+3);
    expect(g.editorId).not.toBeNull();
    await test.step('Close the exact native Code pane without waiting on its destroyed renderer', async () => {
      // The close button destroys the very renderer that would return the
      // script's reply. Submit the click from main without awaiting that
      // reply: both native detachment and disposal must still be observed.
      await app.evaluate(({ webContents }, id) => {
        const wc = webContents.fromId(id);
        if (!wc || wc.isDestroyed()) throw new Error('Expected the existing native Code pane.');
        void wc.executeJavaScript("document.getElementById('close').click()").catch(() => {});
      }, g.editorId);
      await expect.poll(() => app.evaluate(({ BrowserWindow, webContents }, id) => {
        const wc = webContents.fromId(id);
        const attached = BrowserWindow.getAllWindows().some(w =>
          w.contentView.children.some(view => view.webContents?.id === id));
        return { attached, alive: Boolean(wc && !wc.isDestroyed()) };
      }, g.editorId)).toEqual({ attached:false, alive:false });
    });
    await expect(win.locator('#ai-sidebar')).toHaveJSProperty('inert',false);
    await expect(back).toBeHidden();
    expect((await geometry()).window[0]).toBe(g.window[0]);
    await card.getByRole('button',{name:'Open Code',exact:true}).click();
    await expect.poll(()=>editorEval(app,"document.querySelector('textarea:not([hidden])')?.value")).toBe(draft);
    const reopened = await geometry();
    expect(reopened.editorId).not.toBeNull();
    expect(reopened.editorId).not.toBe(g.editorId);
  } finally {
    await app.close(); await mock.close();
  }
});

test('Code Save and Restore report failed disk writes and preserve the draft until retry', async () => {
  const mock = await startAiMock({ reply:SITE_REPLY });
  const { app, win, profile } = await launchDexerion({aiBase:mock.url});
  const chatsFile = path.join(profile, 'Accounts', 'default', 'chats.json');
  const disk = () => fs.readFileSync(chatsFile, 'utf8');
  const diskArtifact = () => JSON.parse(disk()).flatMap(c=>c.messages).find(m=>m.artifact?.kind==='site')?.artifact;
  const status = () => editorEval(app, "document.getElementById('status').textContent");
  const state = () => editorEval(app, "document.getElementById('state').textContent");
  const clickSave = () => editorEval(app, "document.getElementById('save').click(); true");
  const clickRestore = () => editorEval(app, "(() => { const a=document.getElementById('actions');a.open=true; const b=document.getElementById('restore'); b.click(); b.click(); return true; })()");
  const failChatRename = (enabled) => app.evaluate(({app}, data) => {
    const fs = process.getBuiltinModule('fs'), path = process.getBuiltinModule('path');
    const target = path.join(app.getPath('userData'), 'Accounts', 'default', 'chats.json');
    if (target !== data.file) throw new Error('Not the disposable profile.');
    const key = '__testExplicitCodeRename';
    const before = globalThis[key];
    if (before) { fs.renameSync=before.rename; delete globalThis[key]; }
    if (!data.enabled) return before?.attempts || 0;
    const probe = globalThis[key] = { rename:fs.renameSync, attempts:0 };
    fs.renameSync = (from,to) => {
      // Scoped to the unique temp written only by an explicit Code action, in
      // this disposable profile. Normal history/chat autosaves are unmodified.
      if (to === target && typeof from === 'string' && from.startsWith(target+'.explicit-')) {
        probe.attempts++;
        throw Object.assign(new Error('Test-only chat replace denied'),{code:'EACCES'});
      }
      return probe.rename(from,to);
    };
    return 0;
  }, {enabled,file:chatsFile});
  try {
    await win.evaluate(async () => {
      await window.dexerion.invoke('dex:ai-key-set','nvapi-e2e-durable-editor');
      await window.dexerion.invoke('dex:ai-open');
    });
    await expect(win.locator('#ai-setup')).toBeHidden({timeout:20000});
    await expect(win.locator('#ai-input')).toBeEditable({timeout:20000});
    await win.fill('#ai-input','build me a tide clock site');
    await win.press('#ai-input','Enter');
    const card=win.locator('#ai-messages .dxa-card[data-kind="site"]').first();
    await card.getByRole('button',{name:'Open Code',exact:true}).click();
    await expect.poll(()=>editorEval(app,"document.querySelector('textarea:not([hidden])')?.value")).toContain('Low tide');
    await expect.poll(()=>{try{return diskArtifact()?.files[0]?.content;}catch{return '';}}).toContain('Low tide');
    const bytesBeforeSave=disk(), originalSource=diskArtifact().files[0].content;
    const edited=originalSource.replace('Low tide','Successfully retried').concat('\n  ');
    await editSource(app,edited);
    await expect.poll(state).toBe('Unsaved changes');
    await failChatRename(true);
    await clickSave();
    await expect.poll(status).toContain('could not be written to disk');
    expect(await state()).toBe('Unsaved changes');
    expect(await editorEval(app,"document.querySelector('textarea:not([hidden])').value")).toBe(edited);
    // Check the original file and the same in-memory record returned to other
    // features; a debounced save must never replay a rejected edit later.
    expect(disk()).toBe(bytesBeforeSave);
    const current = await win.evaluate(async () => {
      const rows=await window.dexerion.invoke('dex:ai-chats-list');
      const chat=await window.dexerion.invoke('dex:ai-chat-open',rows[0].id);
      return chat.messages.find(m=>m.artifact?.kind==='site').artifact.files[0].content;
    });
    expect(current).toBe(originalSource);
    expect(await failChatRename(false)).toBe(1);
    await clickSave();
    await expect.poll(status).toContain('All files saved.');
    expect(diskArtifact().files[0].content).toBe(edited);
    expect(diskArtifact().version).toBe(2);
    const savedBytes=disk();
    await failChatRename(true);
    await clickRestore();
    await expect.poll(status).toContain('could not be written to disk');
    expect(await state()).toBe('Saved · v2');
    expect(disk()).toBe(savedBytes);
    expect(await failChatRename(false)).toBe(1);
    await clickRestore();
    await expect.poll(status).toBe('Earlier version restored.');
    expect(diskArtifact().files[0].content).toBe(originalSource);
    expect(diskArtifact().version).toBe(3);
  } finally {
    try { await failChatRename(false); } catch {}
    await app.close(); await mock.close();
  }
});

// The chat store is JSON on disk; a marker there is the honest proof that a save
// was persisted rather than only rendered.
function findOnDisk(dir, marker) {
  const stack = [dir];
  while (stack.length) {
    const current = stack.pop();
    let entries = [];
    try { entries = fs.readdirSync(current, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) { stack.push(full); continue; }
      try {
        if (fs.statSync(full).size < 4 * 1024 * 1024 && fs.readFileSync(full, 'utf8').includes(marker)) return true;
      } catch {}
    }
  }
  return false;
}

// One optional case per native desktop host. No expansion of the required run.
if (process.env.DEX_E2E_CODE_KEYBOARD === '1') {
  test('Code File actions keyboard disclosure and dirty draft recovery', async ({}, info) => {
    test.setTimeout(100000);
    const mock=await startAiMock({reply:SITE_REPLY});
    let run;
    const evidence=[];
    const parity=process.env.DEX_E2E_CODE_THEME_PARITY==='1';
    try {
      run=await launchDexerion({aiBase:mock.url,attempts:1});
      const {app,win,profile}=run;
      const invoke=(n,...a)=>win.evaluate(([n,a])=>window.dexerion.invoke(n,...a),[n,a]);
      const wide=await app.browserWindow(win);
      const resize=async width=>{await wide.evaluate((owner,w)=>owner.setContentSize(w,740),width);};
      const tune=async (width,theme)=>{
        await resize(width);
        await invoke('dex:settings-save',{theme});
        await expect.poll(()=>win.evaluate(()=>[innerWidth,document.documentElement.dataset.theme]))
          .toEqual([width,theme]);
      };
      if (parity) await tune(1280,'light');
      else await tune(550,'dark');
      await invoke('dex:ai-key-set','nvapi-e2e-code-keyboard');
      await invoke('dex:ai-open');
      await expect(win.locator('#ai-setup')).toBeHidden();
      await win.fill('#ai-input','build me a tide clock site');
      await win.press('#ai-input','Enter');
      const card=win.locator('#ai-messages .dxa-card[data-kind="site"]').first();
      const open=()=>card.getByRole('button',{name:'Open Code',exact:true}).click();
      await open();
      const source=()=>editorEval(app,"document.querySelector('textarea:not([hidden])')?.value");
      await expect.poll(source).toContain('Low tide');
      const savedPath=path.join(profile,'Accounts','default','chats.json');
      const persisted=()=>fs.existsSync(savedPath) ? JSON.parse(fs.readFileSync(savedPath,'utf8'))
        .flatMap(c=>c.messages).find(m=>m.artifact?.kind==='site')?.artifact : null;
      await expect.poll(()=>persisted()?.version).toBe(1);
      const original=persisted();
      const draft=(await source()).replace('Low tide','Keyboard draft');
      await editSource(app,draft);
      await expect.poll(()=>editorEval(app,"document.getElementById('state').textContent")).toBe('Unsaved changes');

      const selectWorkspace=()=>app.evaluate(({BrowserWindow},shell)=>{
        const owner=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL()===shell);
        const views=owner?.contentView.children.filter(v=>v.getVisible() && v.webContents &&
          !v.webContents.isDestroyed() && /overlay=1.*edit=1/.test(v.webContents.getURL())) || [];
        if(views.length!==1) return null;
        return {id:views[0].webContents.id,width:views[0].getBounds().width};
      },win.url());
      const keyboard=(id,key,arm=false)=>app.evaluate(async ({BrowserWindow},{shell,id,key,arm})=>{
        const owner=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL()===shell);
        const view=owner?.contentView.children.find(v=>v.getVisible() && v.webContents?.id===id);
        const wc=view?.webContents;
        if(!owner?.isVisible() || !wc || wc.isDestroyed() || !/overlay=1.*edit=1/.test(wc.getURL()))
          throw new Error('Exact visible Code fixture unavailable');
        if(arm){
          owner.focus(); wc.focus();
          return wc.executeJavaScript(`(() => {
            window.__codeKeyboardProbe?.controller.abort();
            const controller=new AbortController();
            const probe=window.__codeKeyboardProbe={controller,keys:[]};
            document.addEventListener('keydown',event=>{
              if (!event.isTrusted || !['Tab','Enter',' ','Escape'].includes(event.key) || probe.keys.length>=8) return;
              probe.keys.push(event.key);
            },{capture:true,signal:controller.signal});
            document.getElementById('file').focus();
            return document.activeElement?.id==='file';
          })()`);
        }
        const codes={Tab:9,Enter:13,Space:32,Escape:27};
        const reverse=key==='Shift+Tab';
        const code=reverse?'Tab':key;
        const value=code==='Space'?' ':code, v=codes[code];
        if(!v) throw new Error('Unsupported fixture key');
        const data={key:value,code,windowsVirtualKeyCode:v,nativeVirtualKeyCode:v,...(reverse?{modifiers:8}:{})};
        const text=key==='Enter'?'\r':key==='Space'?' ':undefined;
        const attachedHere=!wc.debugger.isAttached();
        if(attachedHere) wc.debugger.attach('1.3');
        try {
          await wc.debugger.sendCommand('Input.dispatchKeyEvent',{...data,type:text?'keyDown':'rawKeyDown',
            ...(text?{text,unmodifiedText:text}:{})});
          await wc.debugger.sendCommand('Input.dispatchKeyEvent',{...data,type:'keyUp'});
        } finally {if(attachedHere && !wc.isDestroyed() && wc.debugger.isAttached()) wc.debugger.detach();}
      },{shell:win.url(),id,key,arm});
      const read=()=>editorEval(app,`(() => {
        const focus=document.activeElement, actions=document.getElementById('actions');
        const rect=focus?.getBoundingClientRect();
        const hit=Boolean(focus && focus!==document.body && rect?.width && rect?.height &&
          focus.contains(document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2)));
        return { focus: focus===actions.querySelector('summary')?'summary':focus?.id==='newpath'?'newpath':
          focus?.id==='file'?'file':focus?.matches('textarea:not([hidden])')?'source':
          focus===document.body?'body':'other',
          hit,ring:Boolean(focus?.matches(':focus-visible')),open:actions.open,
          keys:window.__codeKeyboardProbe?.keys || [],theme:document.documentElement.dataset.theme };
      })()`);
      const shot=async (id,name)=>{
        const png=await app.evaluate(async ({webContents},id)=>{
          const wc=webContents.fromId(id);
          return (await wc.capturePage()).toPNG().toString('base64');
        },id);
        const file=info.outputPath('code-keyboard-'+name+'.png');
        fs.mkdirSync(path.dirname(file),{recursive:true}); fs.writeFileSync(file,Buffer.from(png,'base64'));
        return png;
      };
      const settlePaint=id=>app.evaluate(async ({webContents},id)=>{
        const wc=webContents.fromId(id);
        if(!wc || wc.isDestroyed()) throw new Error('Code view closed before paint');
        await wc.executeJavaScript('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))');
      },id);
      if(parity){
        await expect.poll(async()=>(await read())?.theme).toBe('light');
        const view=await selectWorkspace();
        expect(view.width).toBeGreaterThan(0);
        expect(view.width).toBeLessThan(1280);
        expect(await keyboard(view.id,null,true)).toBe(true);
        await keyboard(view.id,'Tab');
        await expect.poll(read).toMatchObject({focus:'summary',hit:true,ring:true,open:false});
        await keyboard(view.id,'Space');
        await expect.poll(read).toMatchObject({focus:'summary',open:true});
        await keyboard(view.id,'Tab');
        await expect.poll(read).toMatchObject({focus:'newpath',hit:true,ring:true,open:true});
        const sameFocus=()=>expect.poll(read).toMatchObject({focus:'newpath',hit:true,ring:true,open:true});
        await editorEval(app,`(() => {
          const field=document.getElementById('newpath'), root=document.documentElement;
          const rect=()=>{const box=field.getBoundingClientRect();return [box.x,box.y,box.width,box.height];};
          const animations=()=>field.getAnimations().filter(a=>a.playState!=='finished' &&
            ['background-color','border-top-color','border-right-color','border-bottom-color','border-left-color','box-shadow'].includes(a.transitionProperty));
          const canvas=document.createElement('canvas');
          canvas.width=canvas.height=1;
          const pixel=canvas.getContext('2d',{willReadFrequently:true});
          const luminance=rgb=>rgb.slice(0,3).reduce((sum,value,i)=>{
            const c=value/255, linear=c<=0.04045?c/12.92:((c+0.055)/1.055)**2.4;
            return sum+linear*[0.2126,0.7152,0.0722][i];
          },0);
          const contrast=(background, foreground, opacity)=>{
            pixel.clearRect(0,0,1,1);
            pixel.globalAlpha=1; pixel.fillStyle=background; pixel.fillRect(0,0,1,1);
            const bg=pixel.getImageData(0,0,1,1).data;
            if(bg[3]!==255) return null;
            pixel.globalAlpha=Number(opacity); pixel.fillStyle=foreground; pixel.fillRect(0,0,1,1);
            const a=luminance(Array.from(bg)), b=luminance(Array.from(pixel.getImageData(0,0,1,1).data));
            return (Math.max(a,b)+0.05)/(Math.min(a,b)+0.05);
          };
          const sample=()=>{
            const style=getComputedStyle(field), placeholder=getComputedStyle(field,'::placeholder');
            const token=document.createElement('span');
            token.hidden=true;
            token.style.backgroundColor='var(--pfield)';
            field.parentNode.append(token);
            const expected=getComputedStyle(token).backgroundColor;
            token.remove();
            return {theme:root.dataset.theme,background:style.backgroundColor,expected,
              placeholder:placeholder.color,placeholderOpacity:placeholder.opacity,
              placeholderContrast:contrast(style.backgroundColor,placeholder.color,placeholder.opacity),
              empty:field.value==='',label:field.labels?.[0]?.textContent,
              outline:style.outlineStyle,ringShadow:style.boxShadow,rect:rect(),
              open:document.getElementById('actions').open,focus:document.activeElement===field,
              activeTransitions:animations().map(a=>a.transitionProperty)};
          };
          const frame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
          const settled=async()=>{
            let timer;
            try{
              return await Promise.race([(async()=>{
                // Force the new style before discovering the relevant CSS transitions.
                sample();
                await frame();
                await Promise.allSettled(animations().map(a=>a.finished));
                await frame(); await frame();
                return sample();
              })(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('Field paint did not settle')),2200);})]);
            }finally{clearTimeout(timer);}
          };
          const probe=window.__codeFieldTheme={sample,settled,immediate:null};
          probe.observe=next=>{
            probe.immediate=null;
            const observer=new MutationObserver(()=>{
              if(root.dataset.theme===next){ probe.immediate=sample(); observer.disconnect(); }
            });
            observer.observe(root,{attributes:true,attributeFilter:['data-theme']});
          };
          return true;
        })()`);
        const measure=()=>editorEval(app,'window.__codeFieldTheme.settled()');
        const samples={}, resting={};
        const measureRest=async(name)=>{
          await keyboard(view.id,'Shift+Tab');
          await expect.poll(read).toMatchObject({focus:'summary',hit:true,ring:true,open:true});
          resting[name]=await measure();
          await shot(view.id,'field-'+name+'-rest');
          await keyboard(view.id,'Tab');
          await sameFocus();
        };
        evidence.push({mode:'theme-parity',samples,resting});
        samples.cold=await measure();
        await shot(view.id,'field-cold-light');
        await measureRest('cold');
        const switchAndRead=async(theme,name)=>{
          await editorEval(app,`window.__codeFieldTheme.observe(${JSON.stringify(theme)}); true`);
          await invoke('dex:settings-save',{theme});
          const immediate=()=>editorEval(app,'window.__codeFieldTheme.immediate');
          await expect.poll(immediate).toMatchObject({theme});
          const first=await immediate();
          await shot(view.id,'field-'+name+'-first-capture');
          return first;
        };
        const assertImmediate=(entry,focused)=>{
          expect(entry).toMatchObject({open:true,focus:focused,empty:true,rect:samples.cold.rect});
          expect(entry.background).toBe(entry.expected);
          expect(entry.placeholderContrast).toBeGreaterThanOrEqual(4.5);
          expect(entry.activeTransitions).not.toContain('background-color');
        };
        // Measure the first effective fill in both directions, before waiting for the border/halo.
        samples.earlyDark=await switchAndRead('dark','live-dark');
        samples.dark=await measure();
        await shot(view.id,'field-settled-dark');
        await measureRest('dark');
        samples.early=await switchAndRead('light','live-light');
        samples.live=await measure();
        await shot(view.id,'field-live-light-settled');
        await measureRest('live');
        expect((await selectWorkspace()).id).toBe(view.id);
        for(const [group,focused] of [[samples,true],[resting,false]]){
          for(const entry of [group.cold,group.dark,group.live]){
            expect(entry).toMatchObject({open:true,focus:focused,empty:true,label:'New file path',rect:samples.cold.rect,activeTransitions:[]});
            expect(entry.background).toBe(entry.expected);
            expect(entry.placeholderContrast).toBeGreaterThanOrEqual(4.5);
            if(focused) expect(entry.ringShadow!=='none' || entry.outline!=='none').toBe(true);
          }
          expect(group.live).toEqual(group.cold);
        }
        expect(samples.dark.expected).not.toBe(samples.cold.expected);
        assertImmediate(samples.earlyDark,true);
        assertImmediate(samples.early,true);
        await keyboard(view.id,'Shift+Tab');
        await expect.poll(read).toMatchObject({focus:'summary',open:true,ring:true});
        resting.earlyDark=await switchAndRead('dark','rest-live-dark');
        resting.early=await switchAndRead('light','rest-live-light');
        assertImmediate(resting.earlyDark,false);
        assertImmediate(resting.early,false);
        await measure();
        await keyboard(view.id,'Tab');
        await sameFocus();

        // Optional coverage only: emulate media in the exact host-owned Code child, not the OS.
        const media=(features,begin)=>app.evaluate(async({webContents},{id,features,begin})=>{
          const wc=webContents.fromId(id);
          if(!wc || wc.isDestroyed()) { if(begin) throw new Error('Code child unavailable'); return; }
          if(begin){
            if(!/overlay=1.*edit=1/.test(wc.getURL()) || wc.debugger.isAttached())
              throw new Error('Code media fixture cannot own the debugger');
            wc.debugger.attach('1.3');
            try { await wc.debugger.sendCommand('Emulation.setEmulatedMedia',{features}); }
            catch(error) { if(!wc.isDestroyed() && wc.debugger.isAttached()) wc.debugger.detach(); throw error; }
          }else if(wc.debugger.isAttached()){
            try { await wc.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[]}); }
            finally { if(!wc.isDestroyed() && wc.debugger.isAttached()) wc.debugger.detach(); }
          }
        },{id:view.id,features,begin});
        await media([{name:'prefers-reduced-motion',value:'reduce'}],true);
        try{
          await expect.poll(()=>editorEval(app,"matchMedia('(prefers-reduced-motion: reduce)').matches")).toBe(true);
          await keyboard(view.id,'Shift+Tab');
          await expect.poll(read).toMatchObject({focus:'summary',open:true,ring:true});
          const reduced={};
          evidence.push({mode:'reduced-motion-emulated',samples:reduced});
          reduced.dark=await switchAndRead('dark','reduced-dark');
          reduced.light=await switchAndRead('light','reduced-light');
          for(const point of Object.values(reduced)) assertImmediate(point,false);
          await keyboard(view.id,'Tab');
          await sameFocus();
        }finally{await media([],false);}
        await media([{name:'forced-colors',value:'active'}],true);
        try{
          await expect.poll(()=>editorEval(app,"matchMedia('(forced-colors: active)').matches")).toBe(true);
          const geometry=()=>editorEval(app,`(() => {
            const field=document.getElementById('newpath'), summary=document.querySelector('#actions summary');
            const rect=node=>{const {x,y,width,height}=node.getBoundingClientRect(); return {x,y,width,height};};
            const style=getComputedStyle(field), control=getComputedStyle(summary);
            return {viewport:[innerWidth,innerHeight],field:rect(field),summary:rect(summary),
              label:field.labels[0]?.textContent,empty:field.value==='',
              fieldOutline:style.outlineStyle,fieldShadow:style.boxShadow,fieldAdjust:style.forcedColorAdjust,
              summaryOutline:control.outlineStyle};
          })()`);
          await settlePaint(view.id);
          const focused=await geometry();
          const focusPng=await shot(view.id,'forced-emulated-field-focused');
          await keyboard(view.id,'Shift+Tab');
          await expect.poll(read).toMatchObject({focus:'summary',hit:true,ring:true,open:true});
          await settlePaint(view.id);
          const resting=await geometry();
          const restPng=await shot(view.id,'forced-emulated-summary-focused');
          const paint=await app.evaluate(({nativeImage},{focusPng,restPng,focused,resting})=>{
            const image=s=>nativeImage.createFromBuffer(Buffer.from(s,'base64'));
            const a=image(focusPng),b=image(restPng),size=a.getSize(),other=b.getSize();
            if(size.width!==other.width || size.height!==other.height) return null;
            const aa=a.toBitmap(),bb=b.toBitmap();
            if(aa.length!==bb.length || aa.length!==size.width*size.height*4) return null;
            // Empty top border/halo strip: excludes the field text and caret.
            const changed=name=>{
              const r=focused[name],w=resting[name];
              if(['x','y','width','height'].some(k=>r[k]!==w[k])) return null;
              const sx=size.width/focused.viewport[0],sy=size.height/focused.viewport[1];
              const x0=Math.max(0,Math.ceil((r.x+6)*sx)),x1=Math.min(size.width,Math.floor((r.x+r.width-6)*sx));
              const y0=Math.max(0,Math.ceil((r.y-5)*sy)),y1=Math.min(size.height,Math.floor((r.y+3)*sy));
              if(x1<=x0 || y1<=y0) return null;
              let pixels=0;
              for(let y=y0;y<y1;y++) for(let x=x0;x<x1;x++){
                const i=(y*size.width+x)*4;
                if([0,1,2].some(k=>Math.abs(aa[i+k]-bb[i+k])>8)) pixels++;
              }
              return {pixels,tested:(x1-x0)*(y1-y0)};
            };
            return {field:changed('field'),summary:changed('summary')};
          },{focusPng,restPng,focused,resting});
          evidence.push({mode:'forced-colors-emulated',focused,resting,paint});
          for(const point of [focused,resting])
            expect(point).toMatchObject({label:'New file path',empty:true,fieldAdjust:'auto'});
          await keyboard(view.id,'Tab');
          await sameFocus();
        }finally{await media([],false);}
        expect(await source()).toBe(draft);
        expect(persisted()).toEqual(original);
        return;
      }
      let editor;
      for(const [width,theme,key] of [[550,'dark','Enter'],[1280,'light','Space']]){
        await tune(width,theme);
        await expect.poll(async()=>(await read())?.theme).toBe(theme);
        editor=await selectWorkspace();
        expect(editor.width).toBeGreaterThan(0);
        if(width===550) expect(editor.width).toBe(550);
        else expect(editor.width).toBeLessThan(width);
        expect(await keyboard(editor.id,null,true)).toBe(true);
        await keyboard(editor.id,'Tab');
        await expect.poll(read).toMatchObject({focus:'summary',hit:true,ring:true,open:false,keys:['Tab']});
        await keyboard(editor.id,key);
        const keys=['Tab',key==='Space'?' ':key];
        await expect.poll(read).toMatchObject({focus:'summary',open:true,keys});
        await keyboard(editor.id,'Tab'); keys.push('Tab');
        await expect.poll(read).toMatchObject({focus:'newpath',hit:true,ring:true,open:true,keys});
        await shot(editor.id,theme+'-open');
        await keyboard(editor.id,'Escape'); keys.push('Escape');
        await expect.poll(read).toMatchObject({open:false,keys});
        expect((await selectWorkspace()).id).toBe(editor.id);
        await settlePaint(editor.id);
        await shot(editor.id,theme+'-dismissed');
        const after=await read();
        const receipt={theme,layout:width===550?'compact':'docked',after};
        evidence.push(receipt);
        expect(after).toMatchObject({focus:'summary',hit:true,ring:true,open:false,keys});
        expect(await source()).toBe(draft);
        expect(persisted()).toEqual(original);
        await keyboard(editor.id,'Tab'); keys.push('Tab');
        await expect.poll(read).toMatchObject({focus:'source',hit:true,ring:true,open:false,keys});
        receipt.next=await read();
        expect((await selectWorkspace()).id).toBe(editor.id);
      }
      const closed=await closeCodeWorkspace(app,win.url(),editor.id,
        stage=>console.log('[code-keyboard] '+stage),'escape');
      expect(closed).toMatchObject({dispatched:true,trusted:true,detached:true,destroyed:true,crashed:false});
      await open();
      await expect.poll(source).toBe(draft);
      expect((await selectWorkspace()).id).not.toBe(editor.id);
      expect(persisted()).toEqual(original);

    } finally {
      try {
        const file=info.outputPath('code-keyboard.json');
        fs.mkdirSync(path.dirname(file),{recursive:true});
        fs.writeFileSync(file,JSON.stringify(evidence,null,2));
        console.log('[code-keyboard] '+JSON.stringify(evidence));
      } finally {
        try {if(run) await run.app.close();}
        finally {await mock.close();}
      }
    }
  });
}
