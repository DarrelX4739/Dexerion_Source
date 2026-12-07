'use strict';
// V1/V10/V12 + V40 proof for the preview chrome: every site-preview control
// (Phone, Tablet, Desktop, Expand, Exit, Reload, Console, Edit, Fullscreen)
// changes observable state, and the report overlay exposes the same fullscreen
// and exit contract with its own viewer chrome.

const { test, expect } = require('@playwright/test');
const { startAiMock } = require('./ai-mock');
const { launchDexerion } = require('./app');
const { observeCommittedPreview } = require('./committed-preview-frame');

const SITE_HTML = [
  '<!doctype html><html lang="en"><head><meta charset="utf-8">',
  '<meta name="viewport" content="width=device-width, initial-scale=1">',
  '<title>Preview Fixture</title><meta name="description" content="Preview chrome fixture.">',
  // Deliberately adversarial: if the renderer did not normalise the viewport,
  // this page would appear as a 520px card floating in the middle of the tab.
  '<style>:root{--ink:#14202c;--paper:#fafafa}body{margin:40px;padding:40px;display:grid;place-items:center;font-family:system-ui;color:var(--ink);background:var(--paper)}',
  '#tiny{width:520px;max-width:520px;padding:32px;background:#fff;box-shadow:0 0 0 1px #0002;border-radius:14px}',
  'button{min-height:44px}</style></head><body><div id="tiny"><main><h1 data-testid="head">Preview heading</h1>',
  '<button type="button" data-act="ping" id="ping">Ping</button>',
  '<p id="out" aria-live="polite">Idle</p></main></div>',
  '<script>document.addEventListener("click",function(e){',
  'if(e.target.closest("#ping"))document.getElementById("out").textContent="Pong";',
  '});console.error("polish-preview-probe");</script></body></html>',
].join('\n');

const CHAPTERS = ['Wetlands and waterways', 'Community observations', 'Night-time field records', 'Species index', 'Survey credits'];
const SITE_REPLY = '```dex-artifact\n' + JSON.stringify({
  kind: 'site',
  title: 'Preview Fixture',
  description: 'A fixture for preview chrome.',
  files: [{ path: 'index.html', content: SITE_HTML }, ...CHAPTERS.map((title, i) => ({
    path: 'chapter-' + (i + 1) + '.html',
    content: '<!doctype html><title>' + title + '</title><h1>' + title + '</h1>',
  }))],
}) + '\n```';

const REPORT_REPLY = '```dex-artifact\n' + JSON.stringify({
  kind: 'report',
  title: 'Preview Parity Report',
  subtitle: 'Control check',
  summary: 'A short report for the overlay parity check.',
  theme: 'clean',
  blocks: [
    { type: 'callout', label: 'Bottom line', text: 'The overlay is usable.' },
    { type: 'heading', text: '1. Findings', level: 2 },
    { type: 'paragraph', text: 'The report preview carries its own chrome.' },
  ],
}) + '\n```';

// Electron's child views are not windows. Read the frame's actual document
// in the Electron process instead of waiting for a separate Playwright page to
// attach (a second CDP target can remain pending on Linux after fullscreen).
function bounded(name, operation, ms = 10000) {
  let timer;
  const work = Promise.resolve().then(operation);
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(name + ' did not respond within ' + ms + 'ms')), ms);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}
const inMain = (app, name, fn, arg) => bounded(name, () => app.evaluate(fn, arg), 7000);

function overlayUrls(app) {
  return inMain(app,'list native preview views',({ webContents }) => webContents.getAllWebContents()
    .filter(wc => !wc.isDestroyed()).map(wc => wc.getURL() || '')
    .filter(url => /^dexerion:\/\/(?:artifact|report)\/?\?.*overlay=1/.test(url)));
}

function viewDom(app, product, expression, frame = false) {
  return inMain(app, product + (frame ? ' served frame' : ' application DOM'), async ({ webContents }, arg) => {
    const selector = {
      site: /^dexerion:\/\/artifact\/?\?.*overlay=1/,
      report: /^dexerion:\/\/report\/?\?.*overlay=1/,
      standalone: /^dexerion:\/\/artifact\/?\?/,
    }[arg.product];
    const wc = webContents.getAllWebContents().find(w => {
      if (w.isDestroyed()) return false;
      const url = w.getURL() || '';
      return selector.test(url) && (arg.product !== 'standalone' || !/overlay=1/.test(url));
    });
    if (!wc) return null;
    const target = arg.frame ? wc.mainFrame.frames.find(f => f.url.startsWith('dexsite://')) : wc;
    if (!target) return null;
    try { return await target.executeJavaScript(arg.expression); }
    catch (error) {
      // Retry only renderer navigation/disposal races. A bad selector or
      // assertion must still say what failed instead of becoming a timeout.
      if (/navigation|frame (was )?(removed|disposed)|destroyed|aborted/i.test(String(error?.message))) return null;
      throw error;
    }
  }, { product, expression, frame });
}
function overlayDom(app, product, expression) { return viewDom(app, product, expression); }
function standaloneArtifactDom(app, expression) { return viewDom(app, 'standalone', expression); }
function standaloneServedDocument(app, viewerUrl, requestedUrl, selector) {
  return inMain(app, 'observe the requested standalone document', observeCommittedPreview,
    { viewerUrl, requestedUrl, selector });
}
function clickOverlayButton(app, product, id) {
  return overlayDom(app, product, '(function(){var b=document.getElementById('
    + JSON.stringify(id) + ');if(!b || b.hidden || b.disabled)return null;'
    + 'var label=b.textContent||"";b.click();return label;})()');
}

// Collapsing chrome must not rebuild either the live site frame or report.
async function checkMenuRoundTrip(app, product) {
  const selector = product === 'site' ? 'iframe.dxa-frame' : '#wrap .dxa-report';
  if (product === 'site') {
    await expect.poll(() => viewDom(app, 'site', "Boolean(document.querySelector('#ping'))", true)).toBe(true);
    await viewDom(app, 'site', "document.documentElement.dataset.menuTest = 'unchanged'", true);
  }
  const result = await overlayDom(app, product, `(() => {
    const menu = document.getElementById('bar');
    const hide = document.getElementById('hidePreviewMenu');
    const show = document.getElementById('showPreviewMenu');
    const before = document.querySelector(${JSON.stringify(selector)});
    const visible = el => !!el.getClientRects().length;
    hide.focus(); hide.click();
    const hidden = !visible(menu) && visible(show) && show === document.activeElement &&
      show.getAttribute('aria-expanded') === 'false';
    show.click();
    return {hidden, reopened: visible(menu) && !visible(show) && hide === document.activeElement &&
      hide.getAttribute('aria-expanded') === 'true', sameContent: !!before && before === document.querySelector(${JSON.stringify(selector)})};
  })()`);
  expect(result).toEqual({hidden:true, reopened:true, sameContent:true});
  if (product === 'site')
    expect(await viewDom(app, 'site', 'document.documentElement.dataset.menuTest', true)).toBe('unchanged');
}

test('site and report preview chrome: widths, expand, reload, console, edit, fullscreen', async () => {
  const mock = await startAiMock();
  mock.replyFor = (body) => {
    const messages = Array.isArray(body.messages) ? body.messages : [];
    const lastUser = [...messages].reverse().find((m) => m && m.role === 'user');
    const ask = String((lastUser && lastUser.content) || '');
    if (/report/i.test(ask)) return REPORT_REPLY;
    if (/site/i.test(ask)) return SITE_REPLY;
    return 'Done.';
  };
  let app, failed;
  try {
    const launched = await test.step('Launch Dexerion against the local mock', () => launchDexerion({ aiBase: mock.url }));
    app = launched.app;
    const { win } = launched;
    win.setDefaultTimeout(16000);
    const phase = (name, run) => test.step(name, run, {timeout: 45000});
    const pageErrors = [];
    win.on('pageerror', (err) => pageErrors.push(String((err && err.message) || err)));
    await phase('Open and wait for the interactive Dexi composer', async () => {
      await bounded('connect mock key and open Dexi', () => win.evaluate(async () => {
        await window.dexerion.invoke('dex:ai-key-set', 'nvapi-e2e-polish-preview');
        await window.dexerion.invoke('dex:ai-open');
      }));
      await expect(win.locator('#ai-sidebar')).toBeVisible();
      await expect(win.locator('#ai-setup')).toBeHidden();
      await expect(win.locator('#ai-input')).toBeVisible();
      await expect(win.locator('#ai-input')).toBeEditable();
    });
    const card = win.locator('#ai-messages .dxa-card[data-kind="site"]').first();
    const frames = card.locator('iframe.dxa-frame');
    const frame = frames.first();
    const bar = card.locator('.dxa-sitebar');
    const inner = win.frameLocator('#ai-messages .dxa-card[data-kind="site"] iframe.dxa-frame:not([style*="visibility: hidden"])');
    await phase('Generate a real website artifact and wait for its served frame', async () => {
      await win.fill('#ai-input', 'build a site for the preview check');
      await win.press('#ai-input', 'Enter');
      await expect(card).toBeVisible({ timeout: 30000 });
      await expect(frames).toHaveCount(1);
      await expect(inner.locator('[data-testid="head"]')).toHaveText('Preview heading', { timeout: 15000 });
    });

    await phase('Use normal keyboard traversal and a numbered page shortcut in the inline website', async () => {
      const pages = bar.locator('.dxa-page-btn');
      await expect(pages).toHaveCount(CHAPTERS.length + 1);
      await pages.first().focus();
      await win.keyboard.press('Tab');
      await expect(pages.nth(1)).toBeFocused();
      await win.keyboard.press('2');
      await expect(inner.locator('h1')).toHaveText(CHAPTERS[0]);
      await expect(pages.nth(1)).toHaveAttribute('aria-current', 'page');
      await expect(pages.first()).not.toHaveAttribute('aria-current', 'page');
      await pages.first().press('Enter');
      await expect(inner.locator('[data-testid="head"]')).toHaveText('Preview heading');
    });

    await phase('Apply phone, tablet and desktop presets', async () => {
      // 1. Device presets: three buttons, each updates the frame and ARIA state.
      const widths = bar.locator('.dxa-width-btn');
      await expect(widths).toHaveCount(3);
      await expect(widths.nth(0)).toContainText('Phone');
      await expect(widths.nth(1)).toContainText('Tablet');
      await expect(widths.nth(2)).toContainText('Desktop');
      await widths.nth(0).click();
      await expect(frame).toHaveClass(/dxa-frame-phone/);
      await expect(widths.nth(0)).toHaveAttribute('aria-pressed', 'true');
      await widths.nth(1).click();
      await expect(frame).toHaveClass(/dxa-frame-tablet/);
      await expect(widths.nth(1)).toHaveAttribute('aria-pressed', 'true');
      await widths.nth(2).click();
      await expect(frame).not.toHaveClass(/dxa-frame-(phone|tablet)/);
      await expect(widths.nth(2)).toHaveAttribute('aria-pressed', 'true');
      // Leave a non-default width in the chat: the standalone preview below must
      // ignore it and stay on the default full-pane frame.
      await widths.nth(0).click();
      await expect(frame).toHaveClass(/dxa-frame-phone/);
    });

    await phase('Expand the inline preview and restore it', async () => {
      // 2. Expand / Exit preview.
      const expand = bar.getByRole('button', { name: 'Expand', exact: true });
      await expand.click();
      await expect(card.locator('.dxa-site')).toHaveClass(/expanded/);
      await expect(bar.getByRole('button', { name: 'Collapse', exact: true })).toBeVisible();
      const exit = bar.getByRole('button', { name: 'Exit preview', exact: true });
      await expect(exit).toBeVisible();
      await exit.click();
      await expect(card.locator('.dxa-site')).not.toHaveClass(/expanded/);
      await expect(exit).toBeHidden();
    });

    await phase('Reload the inline preview and observe the restored document', async () => {
      // 3. Reload: the virtual-host URL is rebuilt with a fresh cache-buster.
      const before = await frame.getAttribute('src');
      await bar.getByRole('button', { name: 'Reload', exact: true }).click();
      await expect.poll(() => frame.getAttribute('src'), { timeout: 15000 }).not.toBe(before);
      await expect(inner.locator('[data-testid="head"]')).toHaveText('Preview heading', { timeout: 15000 });
    });

    await phase('Inspect the captured preview console', async () => {
      // 4. Console capture: the badge counts one message and the panel shows it.
      const consoleBtn = bar.locator('.dxa-console-btn');
      await expect(consoleBtn).toBeVisible({ timeout: 15000 });
      await expect(consoleBtn.locator('.dxa-console-count')).toHaveText('1');
      await consoleBtn.click();
      await expect(card.locator('.dxa-console')).toContainText('polish-preview-probe');
    });

    await phase('Toggle inline text-edit mode on and off', async () => {
      // 5. Edit mode toggles its pressed state without changing the source.
      const edit = bar.locator('.dxa-edit-btn');
      await expect(edit).toBeVisible();
      await expect(edit).toHaveAttribute('aria-label', 'Edit text in the preview');
      await edit.click();
      await expect(edit).toHaveAttribute('aria-pressed', 'true');
      await edit.click();
      await expect(edit).toHaveAttribute('aria-pressed', 'false');
    });

    await phase('Open the native site overlay, toggle fullscreen and close it', async () => {
      // 6. The site Focus overlay's own Fullscreen control, then Exit.
      await card.getByRole('button', { name: 'Preview', exact: true }).click();
      await expect.poll(async () => (await overlayUrls(app)).some((u) => /artifact\?/.test(u)), { timeout: 20000 }).toBe(true);
      await expect.poll(async () => overlayDom(app, 'site', '!!document.getElementById("btnFullscreen") && !document.getElementById("btnFullscreen").hidden'), { timeout: 15000 }).toBe(true);
      await checkMenuRoundTrip(app, 'site');
      expect(await clickOverlayButton(app, 'site', 'btnFullscreen')).toBe('Fullscreen');
      await expect.poll(async () => win.evaluate(() => window.dexerion.invoke('dex:overlay-fullscreen-state', { kind: 'site' })), { timeout: 15000 }).toBe(true);
      await expect.poll(async () => overlayDom(app, 'site', 'document.getElementById("btnFullscreen").textContent'), { timeout: 15000 }).toBe('Exit fullscreen');
      expect(await clickOverlayButton(app, 'site', 'btnFullscreen')).toBe('Exit fullscreen');
      await expect.poll(async () => win.evaluate(() => window.dexerion.invoke('dex:overlay-fullscreen-state', { kind: 'site' })), { timeout: 15000 }).toBe(false);
      await test.step('Close the native site view without waiting for a reply from the disposed renderer', async () => {
        expect(await overlayDom(app, 'site', '(() => { const b=document.getElementById("btnCloseOverlay"); return Boolean(b && !b.hidden && !b.disabled); })()')).toBe(true);
        const id = await inMain(app, 'submit Close to the native site view', ({ webContents }) => {
          const wc = webContents.getAllWebContents().find(w => !w.isDestroyed() &&
            /^dexerion:\/\/artifact\/?\?.*overlay=1/.test(w.getURL()));
          if (!wc) throw new Error('Expected a native site preview to close.');
          const id = wc.id;
          void wc.executeJavaScript('document.getElementById("btnCloseOverlay").click()').catch(() => {});
          return id;
        });
        await expect.poll(() => inMain(app, 'verify native site view disposal', ({ BrowserWindow,webContents }, id) => {
          const wc = webContents.fromId(id);
          return (!wc || wc.isDestroyed()) && !BrowserWindow.getAllWindows().some(w =>
            w.contentView.children.some(view => view.webContents?.id === id));
        },id), { timeout: 10000 }).toBe(true);
        await expect.poll(async () => (await overlayUrls(app)).some((u) => /artifact\?/.test(u)), { timeout: 10000 }).toBe(false);
      });
    });

    await phase('Open the standalone site and verify its desktop chrome', async () => {
      // 6b. Standalone site tab: the page fills the viewport. The floating top
      // chrome has no device-width controls — only Copy HTML and Fullscreen are
      // added to the existing chrome — and the frame ignores the chat's phone
      // choice, staying on the default full-pane preview.
      await card.locator('.dxa-sitebar').getByRole('button', { name: 'Open in tab', exact: true }).click();
      await expect.poll(async () => standaloneArtifactDom(app, '!!document.body'), { timeout: 20000 }).toBe(true);
      await expect.poll(async () => standaloneArtifactDom(app, 'document.body.classList.contains("dxa-site-preview")'), { timeout: 15000 }).toBe(true);
      await expect.poll(async () => standaloneArtifactDom(app, '!document.getElementById("siteWidths")'), { timeout: 15000 }).toBe(true);
      await expect.poll(async () => standaloneArtifactDom(app, '!document.querySelector(".dxa-page-bar .dxa-width-btn")'), { timeout: 15000 }).toBe(true);
      await expect.poll(async () => standaloneArtifactDom(app, '!document.querySelector(".dxa-frame").classList.contains("dxa-frame-phone") && !document.querySelector(".dxa-frame").classList.contains("dxa-frame-tablet")'), { timeout: 15000 }).toBe(true);
      const topButtons = await standaloneArtifactDom(app, 'Array.from(document.querySelectorAll(".dxa-page-bar button")).filter(function(b){return !b.hidden && getComputedStyle(b).display!=="none";}).map(function(b){return b.id;})');
      expect(topButtons).toContain('hidePreviewMenu');
      expect(topButtons).toContain('btnCopyHtml');
      expect(topButtons).toContain('btnFullscreen');
      expect(topButtons).not.toContain('btnPhone');
      expect(topButtons).not.toContain('btnTablet');
      expect(topButtons).not.toContain('btnDesktop');
      // Diagnostics belong to the chat card; nothing error-shaped covers the site.
      expect(await standaloneArtifactDom(app, 'getComputedStyle(document.querySelector(".dxa-issues") || document.body).display')).toBe('none');
    });

    await phase('The floating menu keeps all registered pages reachable and preserves the selected document', async () => {
      await expect.poll(() => standaloneArtifactDom(app,
        "document.querySelectorAll('#sitePages:not([hidden]) button').length")).toBe(CHAPTERS.length + 1);
      const { viewerUrl, chapterUrl, ...change } = await standaloneArtifactDom(app, `(() => {
        const pages=document.getElementById('sitePages'), last=pages.lastElementChild;
        last.focus();
        const digit=new KeyboardEvent('keydown',{key:'6',bubbles:true,cancelable:true});
        last.dispatchEvent(digit);
        const r=last.getBoundingClientRect(), bounds=pages.getBoundingClientRect();
        return {consumed:digit.defaultPrevented,current:last.getAttribute('aria-current'),
          visible:r.left>=bounds.left-1 && r.right<=bounds.right+1,
          oneSet:document.querySelectorAll('.dxa-page-btn').length===pages.children.length,
          viewerUrl:location.href, chapterUrl:document.querySelector('iframe.dxa-frame').getAttribute('src')};
      })()`);
      expect(change).toEqual({consumed:true,current:'page',visible:true,oneSet:true});
      expect(chapterUrl).toMatch(/^dexsite:\/\/[0-9a-f]{8}\/chapter-5\.html\?v=\d+$/);
      await test.step('Read the newly committed last chapter', async () => {
        await expect.poll(() => standaloneServedDocument(app, viewerUrl, chapterUrl, 'h1')).toEqual(
          { state: 'read', document: { url: chapterUrl, text: CHAPTERS.at(-1) } });
      });
      expect(await standaloneArtifactDom(app, `(() => {
        const frame=document.querySelector('.dxa-frame'), src=frame.getAttribute('src'), viewer=document.querySelector('.dxa-site');
        document.getElementById('hidePreviewMenu').click();
        const hidden=!document.getElementById('sitePages').getClientRects().length;
        document.getElementById('showPreviewMenu').click();
        return hidden && document.querySelector('.dxa-frame')===frame && frame.getAttribute('src')===src &&
          viewer.__dxaPage()==='chapter-5.html' && document.activeElement.id==='hidePreviewMenu';
      })()`)).toBe(true);
      const entryUrl = await standaloneArtifactDom(app, `(() => {
        document.querySelector('#sitePages button').click();
        return document.querySelector('iframe.dxa-frame').getAttribute('src');
      })()`);
      expect(entryUrl).toMatch(/^dexsite:\/\/[0-9a-f]{8}\/index\.html\?v=\d+$/);
      expect(new URL(entryUrl).hostname).toBe(new URL(chapterUrl).hostname);
      await test.step('Read the newly committed return to the entry page', async () => {
        await expect.poll(() => standaloneServedDocument(app, viewerUrl, entryUrl, '[data-testid=head]')).toEqual(
          { state: 'read', document: { url: entryUrl, text: 'Preview heading' } });
      });
    });

    await phase('Measure the real standalone frame and guarded page geometry', async () => {
      // 6c. The preview itself wins over a "tiny box" site. The fixture above
      // centres a 520px card with a 40px body margin; the renderer's injected
      // viewport guard must still make the frame and the site's own root fill
      // the standalone tab at desktop width.
      const dims = await standaloneArtifactDom(app, '(() => {const f=document.querySelector("iframe.dxa-frame");if(!f) return null;const b=f.getBoundingClientRect();return {w:innerWidth,h:innerHeight,frameW:b.width,frameH:b.height};})()');
      expect(dims).not.toBeNull();
      expect(dims.frameW).toBeGreaterThan(dims.w - 4);
      expect(dims.frameH).toBeGreaterThan(dims.h - 4);
      await expect.poll(() => viewDom(app, 'standalone','!!document.getElementById("tiny")',true), { timeout: 15000 }).toBe(true);
      const fill = await viewDom(app, 'standalone', '(() => ({vw: innerWidth, vh: innerHeight, bodyW: document.body.getBoundingClientRect().width, bodyH: document.body.getBoundingClientRect().height, rootW: document.getElementById("tiny").getBoundingClientRect().width, margin: getComputedStyle(document.body).margin, display: getComputedStyle(document.body).display, guard: !!document.querySelector("style[data-dex-viewport]")}))()',true);
      expect(fill).not.toBeNull();
      expect(fill.guard).toBe(true);
      expect(fill.margin).toBe('0px');
      expect(fill.display).toBe('block');
      expect(fill.bodyW).toBeGreaterThan(fill.vw - 20);
      expect(fill.rootW).toBeGreaterThan(fill.vw - 20);
      expect(fill.bodyH).toBeGreaterThanOrEqual(fill.vh - 2);
    });

    await phase('Copy the standalone source and verify the fullscreen button', async () => {
      await standaloneArtifactDom(app, '(function(){window.__copyProbe="";Object.defineProperty(navigator,"clipboard",{configurable:true,value:{writeText:function(t){window.__copyProbe=t;return Promise.resolve();}}});document.getElementById("btnCopyHtml").click();return true;})()');
      await expect.poll(async () => standaloneArtifactDom(app, 'String(window.__copyProbe||"")'), { timeout: 15000 }).toContain('<!doctype html');
      await expect.poll(async () => standaloneArtifactDom(app, 'document.getElementById("btnCopyHtml").textContent'), { timeout: 15000 }).toBe('Copied');

      await standaloneArtifactDom(app, '(function(){window.__fsCalls=0;document.documentElement.requestFullscreen=function(){window.__fsCalls++;return Promise.resolve();};document.exitFullscreen=function(){window.__fsCalls++;return Promise.resolve();};document.getElementById("btnFullscreen").click();return true;})()');
      await expect.poll(async () => standaloneArtifactDom(app, 'window.__fsCalls'), { timeout: 15000 }).toBe(1);
    });

    await phase('Generate a real report using the composer', async () => {
      // 7. Report preview parity: the report overlay carries its own Fullscreen,
      //    Exit and open-in-tab chrome, and the SAME fullscreen state contract.
      await win.fill('#ai-input', 'build a report for the preview check');
      await win.press('#ai-input', 'Enter');
      const reportCard = win.locator('#ai-messages .dxa-card[data-kind="report"]').first();
      await expect(reportCard).toBeVisible({ timeout: 30000 });
    });
    await phase('Open the report reader and verify fullscreen, exit and tab controls', async () => {
      const opened = await win.evaluate(async () => {
        const list = await window.dexerion.invoke('dex:ai-chats-list');
        for (const item of list) {
          const chat = await window.dexerion.invoke('dex:ai-chat-open', item.id);
          const index = (chat.messages || []).findIndex((m) => m && m.artifact && m.artifact.kind === 'report');
          if (index >= 0) return window.dexerion.invoke('dex:report-overlay-open', { chatId: item.id, index });
        }
        return { ok: false };
      });
      // dex:report-overlay-open resolves to a boolean (true once the preview
      // view exists), not an { ok } envelope like the overlay fullscreen IPC.
      expect(opened).toBe(true);
      await expect.poll(async () => (await overlayUrls(app)).some((u) => /report\?/.test(u)), { timeout: 20000 }).toBe(true);
      let chrome = null;
      await expect.poll(async () => {
        chrome = await overlayDom(app, 'report', '({ fs: !document.getElementById("btnFullscreen").hidden, exit: !document.getElementById("btnCloseOverlay").hidden, tab: !document.getElementById("btnOpenTab").hidden, title: (document.querySelector(".dxa-report-title")||{}).textContent||"" })');
        return chrome && chrome.title;
      }, { timeout: 15000 }).toContain('Preview Parity Report');
      expect(chrome.fs).toBe(true);
      expect(chrome.exit).toBe(true);
      expect(chrome.tab).toBe(true);
      await checkMenuRoundTrip(app, 'report');

      expect(await clickOverlayButton(app, 'report', 'btnFullscreen')).toBe('Fullscreen');
      await expect.poll(async () => win.evaluate(() => window.dexerion.invoke('dex:overlay-fullscreen-state', { kind: 'report' })), { timeout: 15000 }).toBe(true);
      await expect.poll(async () => overlayDom(app, 'report', 'document.getElementById("btnFullscreen").textContent'), { timeout: 15000 }).toBe('Exit fullscreen');
      expect(await clickOverlayButton(app, 'report', 'btnFullscreen')).toBe('Exit fullscreen');
      await expect.poll(async () => win.evaluate(() => window.dexerion.invoke('dex:overlay-fullscreen-state', { kind: 'report' })), { timeout: 15000 }).toBe(false);
      await win.evaluate(() => window.dexerion.invoke('dex:report-overlay-close'));
      await expect.poll(async () => (await overlayUrls(app)).some((u) => /report\?/.test(u)), { timeout: 10000 }).toBe(false);
    });

    await phase('Standalone report keeps Hide menu and a readable download at narrow pane widths', async () => {
      const requested = await win.evaluate(async () => {
        for (const item of await window.dexerion.invoke('dex:ai-chats-list')) {
          const chat = await window.dexerion.invoke('dex:ai-chat-open', item.id);
          const index = chat.messages?.findIndex(m => m.artifact?.kind==='report');
          if (!(index >= 0)) continue;
          const url='dexerion://artifact?chat='+encodeURIComponent(item.id)+'&i='+index;
          await window.dexerion.invoke('dex:new-tab',url,false);
          return url;
        }
        return null;
      });
      expect(requested).toBeTruthy();
      // Constrain only the exact owned native report view, not the outer
      // browser window. This exercises its real CSS inside a narrow pane.
      for (const [width,theme] of [[320,'light'],[360,'dark'],[521,'light'],[600,'dark'],[980,'light']]) {
        await win.evaluate(theme=>window.dexerion.invoke('dex:settings-save',{theme}),theme);
        await expect.poll(() => inMain(app,'measure narrow report controls',async ({BrowserWindow}, {requested,width,theme}) => {
          const exact = new URL(requested);
          const view = BrowserWindow.getAllWindows().flatMap(w=>w.contentView.children).find(v=>{
            if (!v.getVisible() || !v.webContents || v.webContents.isDestroyed()) return false;
            const current = v.webContents.getURL();
            if (!current.startsWith('dexerion://artifact')) return false;
            const url = new URL(current);
            return url.hostname===exact.hostname && url.search===exact.search;
          });
          if (!view) return null;
          const wc=view.webContents, old=view.getBounds();
          if (!await wc.executeJavaScript("Boolean(document.querySelector('.dxa-report')) && document.documentElement.dataset.theme==="+JSON.stringify(theme))) return null;
          try {
            view.setBounds({...old,width});
            return await wc.executeJavaScript(`new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>{
              const hide=document.getElementById('hidePreviewMenu'), download=document.getElementById('btnDownload');
              const r=hide.getBoundingClientRect(), button=download.getBoundingClientRect(), scroll=document.documentElement.scrollWidth, represented=innerWidth;
              const heading=document.getElementById('title');
              const named=heading.getBoundingClientRect().width>=150 && heading.title===heading.textContent;
              const hit=node=>{const r=node.getBoundingClientRect();return node.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));};
              const distinct=hit(hide) && hit(download) && button.width>0 && button.left>=0 && button.right<=represented+1;
              const ctx=document.createElement('canvas').getContext('2d');
              const luminance=color=>{
                ctx.clearRect(0,0,1,1);ctx.fillStyle=color;ctx.fillRect(0,0,1,1);
                const [r,g,b,a]=ctx.getImageData(0,0,1,1).data;
                const lin=v=>(v=v/255)<=.04045?v/12.92:((v+.055)/1.055)**2.4;
                return a===255 ? .2126*lin(r)+.7152*lin(g)+.0722*lin(b) : NaN;
              };
              const style=getComputedStyle(download), fg=luminance(style.color), bg=luminance(style.backgroundColor);
              const content=document.querySelector('.dxa-report'); hide.click();
              const show=document.getElementById('showPreviewMenu'), collapsed=show===document.activeElement && show.getClientRects().length>0;
              show.click();
              resolve({width:represented, fits:named && distinct && scroll<=represented+1 && r.left>=0 && r.right<=represented+1,
                restored:collapsed && hide===document.activeElement && content===document.querySelector('.dxa-report'),
                readable:(Math.max(bg,fg)+.05)/(Math.min(bg,fg)+.05)>=4.5});
            })))`);
          } finally { if(!wc.isDestroyed()) view.setBounds(old); }
        },{requested,width,theme}),{timeout:12000}).toEqual({width,fits:true,restored:true,readable:true});
      }
    });
    expect(pageErrors).toEqual([]);
  } catch (error) {
    failed = error;
    throw error;
  } finally {
    try {
      await test.step('Dispose the mock and its isolated Electron fixture', async () => {
        try {
          if (app) await bounded('graceful Electron teardown', () => app.close());
        } catch (error) {
          const child = app.process();
          if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
          throw error;
        } finally {
          await bounded('local mock teardown', () => mock.close());
        }
      });
    } catch (cleanupError) {
      if (!failed) throw cleanupError;
      console.warn('Additional teardown failure: ' + cleanupError.message);
    }
  }
});
