'use strict';
// Phase 0 exit check: the app boots on the shared design tokens and a chat
// message round-trips through the assistant against a local OpenAI-compatible
// NIM mock — no network, no real key, throwaway profile.

const fs = require('fs');
const http = require('node:http');
const path = require('path');
const { test, expect } = require('@playwright/test');
const { startAiMock } = require('./ai-mock');
const { launchDexerion } = require('./app');

// Recursively look for a marker string inside the throwaway profile, so the
// "not saved" assertion is about bytes on disk rather than UI state.
function findMarker(dir, marker) {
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

test('boots with shared tokens and streams a mock NIM reply', async () => {
  const mock = await startAiMock({ reply: 'Dexerion e2e reply.' });
  const { app, win, profile } = await launchDexerion({ aiBase: mock.url });
  try {
    // 1. The shared token layer is live (tokens.css, aliased into the shell).
    //    Either theme is valid; the point is that the token exists and holds a
    //    value from tokens.css rather than a legacy paper colour.
    const ground = await win.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue('--dx-bg').trim().toLowerCase());
    expect(['#f9f9f9', '#171717']).toContain(ground);
    const accent = await win.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue('--accent').trim());
    expect(accent.length).toBeGreaterThan(0);

    // 2. Seed a key through the trusted shell bridge (test seam only;
    //    production would paste the key in the setup card).
    const status = await win.evaluate(async () => {
      await window.dexerion.invoke('dex:ai-key-set', 'nvapi-e2e-test-key');
      return await window.dexerion.invoke('dex:ai-status');
    });
    expect(status.hasKey).toBe(true);
    expect(status.providerId).toBe('nim');

    // 3. Open the sidebar (dex:ai-open notifies the panel, which then loads
    //    status and refreshes models from the mock) and send.
    await win.evaluate(() => window.dexerion.invoke('dex:ai-open'));
    await win.waitForSelector('#ai-sidebar:not([hidden])', { timeout: 15000 });
    await expect(win.locator('#ai-setup')).toBeHidden({ timeout: 15000 });
    await win.fill('#ai-input', 'Say hello');
    await win.press('#ai-input', 'Enter');

    // 4. The mock reply lands in the conversation.
    await expect(win.locator('#ai-messages')).toContainText('Dexerion e2e reply.', { timeout: 30000 });

    // 5. The request actually went to the mock, on the NIM default model.
    const sawChat = mock.requests.some((r) => r.url.includes('/chat/completions') && r.body && r.body.model === 'nvidia/nemotron-3-lightning-30b-a3b');
    expect(sawChat).toBe(true);

    // 6. Phase 1 controls: Ctrl+Shift+A toggles, the width preference applies
    //    (persisted and clamped in main), and one-click Summarise sends.
    await win.keyboard.press('Control+Shift+A');
    await expect(win.locator('#ai-sidebar')).toBeHidden();
    await win.evaluate(async () => {
      await window.dexerion.invoke('dex:ai-page-set', { usePage: true });
      await window.dexerion.invoke('dex:ai-ui-set', { width: 600 });
    });
    // The shell dedupes repeated shortcuts for 350ms (one press can arrive
    // from both the shell handler and the app-menu accelerator).
    await win.waitForTimeout(600);
    await win.keyboard.press('Control+Shift+A');
    await expect(win.locator('#ai-sidebar')).toBeVisible();
    await expect(win.locator('#ai-resize')).toHaveCount(1);
    // Exercise a known narrow-ish content size on either desktop. The saved
    // 600px preference is retained even while the rendered width is capped.
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('/shell.html')).setContentSize(1024, 640);
    });
    await expect.poll(() => win.evaluate(() => window.innerWidth)).toBe(1024);
    const panelState = () => win.evaluate(async () => {
      const panel = document.querySelector('#ai-sidebar');
      const rect = panel.getBoundingClientRect();
      const prefs = await window.dexerion.invoke('dex:ai-ui-get');
      return {
        left: Math.round(rect.left), right: Math.round(rect.right), width: Math.round(rect.width), inner: window.innerWidth,
        prefs: prefs.width, preferredCss: getComputedStyle(panel).getPropertyValue('--ai-w').trim(),
      };
    });
    await expect.poll(async () => {
      const { preferredCss, prefs, width } = await panelState();
      return { preferredCss, prefs, width };
    }).toEqual({ preferredCss: '600px', prefs: 600, width: 532 });
    const geometry = await panelState();
    // A 1024px Windows desktop keeps the page readable by displaying 52vw
    // even while the larger preference is retained. A stale 480px selector
    // or a shifted/overflowing panel still fails this geometry check.
    async function expectNativeInset(panelLeft) {
      const url = await win.evaluate(async () => {
        const state = await window.dexerion.invoke('dex:get-state');
        return state.tabs.find(tab => tab.id === state.active)?.url;
      });
      expect(url).toBeTruthy();
      await expect.poll(() => app.evaluate(({ BrowserWindow }, target) => {
        const owner = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('/shell.html'));
        const page = owner?.contentView.children.find(view => view.webContents?.getURL() === target && view.getBounds().width > 0);
        const bounds = page?.getBounds();
        return bounds ? bounds.x + bounds.width : null;
      }, url)).toBe(panelLeft);
    }
    await expectNativeInset(geometry.left);
    expect(Math.abs(geometry.right - geometry.inner)).toBeLessThanOrEqual(2);
    expect(Math.abs(geometry.left - (geometry.inner - geometry.width))).toBeLessThanOrEqual(2);

    // Start below the responsive cap rather than dragging a capped panel to
    // a width the physical test screen cannot show. Both a real shrink and
    // a real grow must persist and agree with the displayed geometry.
    async function drag(delta, initialWidth) {
      const handleBox = await win.locator('#ai-resize').boundingBox();
      // The right half of the grip is inside the assistant z-order.
      const x = handleBox.x + handleBox.width - 2, y = handleBox.y + 100;
      await win.mouse.move(x, y);
      await win.mouse.down();
      await win.mouse.move(x + delta, y, { steps: 8 });
      await win.mouse.up();
      await expect.poll(async () => {
        const state = await panelState();
        return state.prefs === state.width && state.width !== initialWidth && state.preferredCss === state.prefs + 'px';
      }).toBe(true);
      const state = await panelState();
      expect(Math.abs(state.right - state.inner)).toBeLessThanOrEqual(2);
      return state.width;
    }
    const smaller = await drag(100, geometry.width);
    expect(smaller).toBeLessThan(geometry.width - 70);
    const larger = await drag(-60, smaller);
    expect(larger).toBeGreaterThan(smaller + 40);
    await expectNativeInset((await panelState()).left);
    // The one-click Summarise button is gone; the same job is now a sentence.
    const posts = () => mock.requests.filter((r) => r.url.includes('/chat/completions')).length;
    const before = posts();
    await win.fill('#ai-input', 'Summarise this page in five bullet points.');
    await win.press('#ai-input', 'Enter');
    await expect.poll(posts, { timeout: 30000 }).toBeGreaterThan(before);
    const summarySent = mock.requests.some((r) => JSON.stringify(r.body).includes('Summarise this page'));
    expect(summarySent).toBe(true);
    // Wait for the in-flight send to settle before the next section.
    await win.waitForFunction(() => !document.querySelector('#ai-send').classList.contains('is-stop'), { timeout: 30000 });

    // 7. Per-site off: reading refuses while off, and turning it back on works.
    const site = await win.evaluate(async () => {
      const before = await window.dexerion.invoke('dex:ai-site-get');
      const off = await window.dexerion.invoke('dex:ai-site-set', { host: before.host, off: true });
      const read = await window.dexerion.invoke('dex:ai-read-page').catch((error) => ({ ok: false, error: error.message }));
      const back = await window.dexerion.invoke('dex:ai-site-set', { host: before.host, off: false });
      return { host: before.host, off, readOk: read && read.ok, readError: read && read.error, back };
    });
    expect(site.host.length).toBeGreaterThan(0);
    expect(site.off).toMatchObject({ host: site.host, ok: true, off: true });
    expect(site.readOk).toBe(false);
    expect(String(site.readError)).toMatch(/off for/);
    expect(site.back).toMatchObject({ host: site.host, ok: true, off: false });

    // 8. Conversations switch: saved while on, session-only while off, and
    //    the off case leaves no bytes on disk.
    const markerOn = 'E2E-CHAT-SAVED-777';
    const markerOff = 'E2E-CHAT-UNSAVED-888';
    await win.evaluate(async (marker) => {
      const chat = await window.dexerion.invoke('dex:ai-chat-create', { title: 'E2E control' });
      await window.dexerion.invoke('dex:ai-chat-append', { id: chat.id, message: { role: 'user', text: marker } });
    }, markerOn);
    await win.waitForTimeout(900);
    expect(findMarker(profile, markerOn)).toBe(true);

    const sessionState = await win.evaluate(async (marker) => {
      await window.dexerion.invoke('dex:ai-ui-set', { saveChats: false });
      const chat = await window.dexerion.invoke('dex:ai-chat-create', { title: 'E2E session' });
      await window.dexerion.invoke('dex:ai-chat-append', { id: chat.id, message: { role: 'user', text: marker } });
      const list = await window.dexerion.invoke('dex:ai-chats-list');
      return list.map((item) => item.title);
    }, markerOff);
    await win.waitForTimeout(900);
    expect(findMarker(profile, markerOff)).toBe(false);
    // While the switch is off the session chat is listed but the previously
    // saved one is hidden; the title is the first message (auto-titled).
    expect(sessionState).toContain(markerOff);
    expect(sessionState).not.toContain(markerOn);

    // 9. Reports: a v2 artifact renders a card, opens the report view, and the
    //    look control persists to the stored chat.
    mock.reply = [
      'Here is the report.',
      '```dex-artifact',
      JSON.stringify({
        kind: 'report',
        title: 'E2E tides',
        blocks: [
          { type: 'heading', text: 'Why it matters', level: 2 },
          { type: 'paragraph', text: 'The Moon dominates the tide.' },
          { type: 'stats', items: [{ value: '1.0', label: 'Moon' }] },
        ],
      }),
      '```',
    ].join('\n');
    await win.fill('#ai-input', 'Make a report');
    await win.press('#ai-input', 'Enter');
    const card = win.locator('#ai-messages .dxa-card[data-kind="report"]').last();
    await expect(card).toBeVisible({ timeout: 30000 });
    // Open lands the report as a full page beside the sidebar: a dedicated
    // overlay WebContentsView over the content area — NOT a new tab, because
    // the tab strip belongs to the person.
    const tabsBefore = await win.evaluate(() => document.querySelectorAll('#tabs .tab').length);
    await card.getByRole('button', { name: 'Open', exact: true }).click();
    const overlay = async () => app.evaluate(async ({ BrowserWindow, webContents }) => {
      const w = BrowserWindow.getAllWindows()[0];
      const reports = webContents.getAllWebContents()
        .filter((wc) => /dexerion:\/\/report/.test(wc.getURL() || ''));
      return {
        urls: reports.map((wc) => wc.getURL()),
        title: reports[0] ? reports[0].getTitle() : '',
        viewChildren: w ? w.contentView.children.length : 0,
      };
    });
    await expect.poll(async () => (await overlay()).urls.length, { timeout: 20000 }).toBe(1);
    const shown = await overlay();
    expect(shown.urls[0]).toContain('dexerion://report?');
    expect(shown.urls[0]).toContain('overlay=1');
    expect(shown.viewChildren).toBeGreaterThanOrEqual(2);
    await expect.poll(async () => (await overlay()).title, { timeout: 20000 }).toContain('E2E tides');
    // …and the overlay did not touch the person's tabs.
    expect(await win.evaluate(() => document.querySelectorAll('#tabs .tab').length)).toBe(tabsBefore);
    // …and Design opens the in-panel view with versions and look controls
    // (it lives in the card's ⋯ menu so the primary pair always fits).
    await card.getByRole('button', { name: 'More actions' }).click();
    await card.getByRole('menuitem', { name: 'Design', exact: true }).click();
    await expect(win.locator('#ai-report-sheet')).toBeVisible();
    await expect(win.locator('#ai-report-version')).toHaveText('v1');
    await expect(win.locator('#ai-report-body .dxa-report')).toHaveCount(1);
    await win.selectOption('#ai-report-theme', 'modern');
    await expect(win.locator('#ai-report-body .dxa-report')).toHaveAttribute('data-theme', 'modern');
    await win.waitForTimeout(300);
    const persisted = await win.evaluate(async () => {
      const list = await window.dexerion.invoke('dex:ai-chats-list');
      for (const row of list) {
        const chat = await window.dexerion.invoke('dex:ai-chat-open', row.id);
        const message = (chat.messages || []).find((m) => m.artifact && m.artifact.kind === 'report');
        if (message) return { theme: message.artifact.theme, title: message.artifact.title };
      }
      return null;
    });
    expect(persisted).toEqual({ theme: 'modern', title: 'E2E tides' });
    await win.click('#ai-report-back');
    await expect(win.locator('#ai-report-sheet')).toBeHidden();
    // Leave the overlay closed: later steps drive the tab underneath.
    await win.evaluate(() => window.dexerion.invoke('dex:report-overlay-close')).catch(() => {});
    await expect.poll(async () => (await overlay()).urls.length, { timeout: 10000 }).toBe(0);

    const inReport = (code) => app.evaluate(async ({ webContents }, js) => {
      const wc = webContents.getAllWebContents().find((w) => /^dexerion:\/\/report/.test(w.getURL() || ''));
      return wc && !wc.isDestroyed() ? wc.executeJavaScript(js) : null;
    }, code);
    // 9b. Edit opens the formatted native report beside the chat. Verify
    // the real typed paragraph, atomic save, persisted history and card undo.
    await card.getByRole('button', { name: 'Edit report text directly' }).click();
    await expect.poll(() => inReport(`document.querySelector('[data-report-edit="blocks:1:text:rich"]')?.contentEditable`))
      .toBe('true');
    expect(await inReport(`(() => {
      const paragraph = document.querySelector('[data-report-edit="blocks:1:text:rich"]');
      paragraph.focus();
      const selection = getSelection(), range = document.createRange();
      range.selectNodeContents(paragraph);
      selection.removeAllRanges(); selection.addRange(range);
      return document.execCommand('insertText', false, 'The Moon dominates the tide. Edited.');
    })()`)).toBe(true);
    await expect.poll(() => inReport(`document.querySelector('[data-report-edit="blocks:1:text:rich"]').textContent`))
      .toContain('The Moon dominates the tide. Edited.');
    await inReport(`document.getElementById('saveReportEdit').click(); true`);
    const storedReport = () => win.evaluate(async () => {
      const list = await window.dexerion.invoke('dex:ai-chats-list');
      for (const row of list) {
        const chat = await window.dexerion.invoke('dex:ai-chat-open', row.id);
        const message = (chat.messages || []).find((m) => m.artifact && m.artifact.kind === 'report' && m.artifact.title === 'E2E tides');
        if (message) {
          return {
            text: (message.artifact.blocks.find((b) => b.type === 'paragraph') || {}).text || '',
            history: (message.artifact.history || []).length,
            chatId: chat.id,
          };
        }
      }
      return null;
    });
    await expect.poll(async () => (await storedReport()).text, { timeout: 15000 }).toBe('The Moon dominates the tide. Edited.');
    const edited = await storedReport();
    expect(edited.history).toBe(1);
    await expect.poll(() => inReport(`document.getElementById('reportEditTools').hidden`)).toBe(true);
    await win.evaluate(() => window.dexerion.invoke('dex:report-overlay-close'));
    await expect.poll(async () => (await overlay()).urls.length).toBe(0);
    // Reopen through the actual history UI to verify the report text survives
    // leaving the overlay. Card Undo restores the shared persisted snapshot.
    await win.getByRole('button', { name: 'Open chat history', exact: true }).click();
    await win.locator('#ai-chat-list .ai-chat-row[data-id=' + JSON.stringify(edited.chatId) + '] .chat-main').click();
    await expect(win.locator('#ai-chat-sheet')).toBeHidden();
    await expect(win.locator('#ai-input')).toBeFocused();
    await expect(card.locator('.dxa-report [data-block-index="1"]')).toHaveText('The Moon dominates the tide. Edited.');
    await card.getByRole('button', { name: 'More actions' }).click();
    await card.getByRole('menuitem', { name: 'Undo edit', exact: true }).click();
    await expect(card.locator('.dxa-report [data-block-index="1"]')).toHaveText(
      'The Moon dominates the tide.', { timeout: 15000 });
    await expect.poll(async () => (await storedReport()).text, { timeout: 15000 }).toBe('The Moon dominates the tide.');

    // 9c. Annotations (V15): select a passage in the report overlay, add a
    //     note; the CSS Custom Highlight API paints it (asserted through the
    //     real registry) and the anchor persists on the stored artifact.
    await card.getByRole('button', { name: 'Open', exact: true }).click();
    await expect.poll(async () => (await overlay()).urls.length, { timeout: 20000 }).toBe(1);
    await expect.poll(async () => inReport(`Boolean(document.querySelector('.dxa-report [data-block-index="1"]'))`), { timeout: 20000 }).toBe(true);
    const composerState = await inReport(`(function(){
      const block = document.querySelector('.dxa-report [data-block-index="1"]');
      const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT, null);
      const tn = walker.nextNode();
      const quote = 'Moon dominates';
      const at = tn.data.indexOf(quote);
      const range = document.createRange();
      range.setStart(tn, at);
      range.setEnd(tn, at + quote.length);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      document.getElementById('btnAnnotations').click();
      document.getElementById('annoAdd').click();
      return {
        composerOpen: !document.getElementById('annoCompose').hidden,
        quote: document.getElementById('annoQuote').textContent,
      };
    })()`);
    expect(composerState.composerOpen).toBe(true);
    expect(composerState.quote).toContain('Moon dominates');
    await inReport(`(function(){
      document.getElementById('annoNote').value = 'Check this figure';
      document.getElementById('annoSave').click();
      return true;
    })()`);
    // A real Highlight is a Set of ranges (no `.ranges` property); iterate it.
    await expect.poll(async () => inReport(`(function(){
      const hl = window.CSS && CSS.highlights && CSS.highlights.get('dxa-note');
      if (!hl || !hl.size) return '';
      const range = Array.from(hl)[0];
      return range ? range.toString() : '';
    })()`), { timeout: 15000 }).toBe('Moon dominates');
    expect(await inReport(`document.querySelectorAll('#annotationsBody .anno').length`)).toBe(1);
    await expect.poll(async () => win.evaluate(async () => {
      const list = await window.dexerion.invoke('dex:ai-chats-list');
      for (const row of list) {
        const chat = await window.dexerion.invoke('dex:ai-chat-open', row.id);
        const message = (chat.messages || []).find((m) => m.artifact && m.artifact.kind === 'report' && m.artifact.title === 'E2E tides');
        const annos = message && message.artifact ? (message.artifact.annotations || []) : [];
        return annos.length ? annos[0].note : '';
      }
      return '';
    }), { timeout: 15000 }).toBe('Check this figure');
    const storedAnchor = await win.evaluate(async () => {
      const list = await window.dexerion.invoke('dex:ai-chats-list');
      for (const row of list) {
        const chat = await window.dexerion.invoke('dex:ai-chat-open', row.id);
        const message = (chat.messages || []).find((m) => m.artifact && m.artifact.kind === 'report' && m.artifact.title === 'E2E tides');
        const a = message && message.artifact ? (message.artifact.annotations || [])[0] : null;
        return a ? { quote: a.quote, blockId: a.blockId, offset: a.offset, hasContext: Boolean(a.prefix || a.suffix) } : null;
      }
      return null;
    });
    expect(storedAnchor).toMatchObject({ quote: 'Moon dominates', blockId: '1' });
    expect(Number.isInteger(storedAnchor.offset)).toBe(true);
    expect(storedAnchor.hasContext).toBe(true);
    // Persistence proof (V17): reload the report page from the store — the
    // note comes back in the rail and the highlight re-registers from the
    // stored anchor alone (nothing lives in page memory).
    await app.evaluate(async ({ webContents }) => {
      const wc = webContents.getAllWebContents().find((w) => /^dexerion:\/\/report/.test(w.getURL() || ''));
      if (wc) await wc.reload();
      return true;
    });
    await expect.poll(async () => inReport(`document.querySelectorAll('#annotationsBody .anno').length`), { timeout: 20000 }).toBe(1);
    await expect.poll(async () => inReport(`(function(){
      const hl = window.CSS && CSS.highlights && CSS.highlights.get('dxa-note');
      if (!hl || !hl.size) return '';
      const range = Array.from(hl)[0];
      return range ? range.toString() : '';
    })()`), { timeout: 15000 }).toBe('Moon dominates');

    // 9d. Report UI (V16): the reading typography is real CSS (tabular figures
    //     for numbers, a ~70ch measure for prose), the TOC tracks the current
    //     section with a block-keyed button, and the back-to-top button
    //     appears only once the report is scrolled.
    // The reload above can settle annotations before the final layout pass;
    // wait for real width instead of sampling a zero-width frame.
    await expect.poll(async () => inReport(`(function(){
      const para = document.querySelector('.dxa-report .dxa-md');
      return para ? Math.round(para.getBoundingClientRect().width) : -1;
    })()`), { timeout: 15000 }).toBeGreaterThan(180);
    const ui = await inReport(`(function(){
      const stat = document.querySelector('.dxa-report .dxa-stat-value');
      const para = document.querySelector('.dxa-report .dxa-md');
      const rows = Array.from(document.querySelectorAll('#tocBody .toc-item'));
      return {
        tabular: stat ? getComputedStyle(stat).fontVariantNumeric : '',
        paraWidth: para ? Math.round(para.getBoundingClientRect().width) : -1,
        topHidden: document.getElementById('btnTop').hidden,
        tocRows: rows.length,
        tocTag: rows[0] ? rows[0].tagName : '',
      };
    })()`);
    expect(ui.tabular).toBe('tabular-nums');
    expect(ui.paraWidth).toBeGreaterThan(180);
    expect(ui.paraWidth).toBeLessThan(760);
    expect(ui.topHidden).toBe(true);
    expect(ui.tocRows).toBe(1);
    expect(ui.tocTag).toBe('BUTTON');
    // Give the fixture enough height that a real scroll is possible, scroll,
    // and let the button prove itself both ways.
    await inReport(`(function(){
      document.getElementById('wrap').style.minHeight = '2400px';
      window.scrollTo(0, 900);
      return true;
    })()`);
    await expect.poll(async () => inReport(`document.getElementById('btnTop').hidden`), { timeout: 10000 }).toBe(false);
    await inReport(`document.getElementById('btnTop').click()`);
    await expect.poll(async () => inReport(`Math.round(window.scrollY)`), { timeout: 10000 }).toBeLessThan(120);
    await expect.poll(async () => inReport(`document.getElementById('btnTop').hidden`), { timeout: 10000 }).toBe(true);
    // The TOC click keeps the deep link in step (?b=<block>).
    await inReport(`document.querySelector('#tocBody .toc-item').click()`);
    await expect.poll(async () => inReport(`location.search.includes('b=0')`), { timeout: 10000 }).toBe(true);
    await win.evaluate(() => window.dexerion.invoke('dex:report-overlay-close')).catch(() => {});
    await expect.poll(async () => (await overlay()).urls.length, { timeout: 10000 }).toBe(0);

    // 10. Report presets by intent: no menu chrome; the chip stays as the
    //     reminder and its × clears it.
    await win.fill('#ai-input', 'use the research brief preset');
    await win.press('#ai-input', 'Enter');
    await expect(win.locator('#ai-preset-chip')).toBeVisible({ timeout: 10000 });
    await expect(win.locator('#ai-preset-name')).not.toHaveText('');
    await win.click('#ai-preset-clear');
    await expect(win.locator('#ai-preset-chip')).toBeHidden();

    // 11. Exports: HTML, Markdown, Word and PDF all reach disk (the test seam
    //     names the target path so no native save dialog opens).
    const exports = await win.evaluate(async (base) => {
      const list = await window.dexerion.invoke('dex:ai-chats-list');
      let artifact = null;
      for (const row of list) {
        const chat = await window.dexerion.invoke('dex:ai-chat-open', row.id);
        const message = (chat.messages || []).find((m) => m.artifact && m.artifact.kind === 'report');
        if (message) { artifact = message.artifact; break; }
      }
      if (!artifact || !window.DexReportExport) return null;
      const html = window.DexReportExport.html(artifact);
      const markdown = window.DexArtifacts.toMarkdown(artifact);
      const out = {};
      for (const format of ['html', 'md', 'docx', 'pdf']) {
        out[format] = await window.dexerion.invoke('dex:ai-report-export', {
          format,
          name: 'e2e-report',
          html,
          markdown,
          artifact,
          path: base + '\\export.' + format,
        });
      }
      return out;
    }, profile);
    expect(exports).not.toBeNull();
    for (const format of ['html', 'md', 'docx', 'pdf']) {
      expect(exports[format].ok, format + ' export: ' + JSON.stringify(exports[format])).toBe(true);
      expect(fs.statSync(exports[format].path).size, format + ' size').toBeGreaterThan(20);
    }
    expect(fs.readFileSync(exports.html.path, 'utf8').slice(0, 15)).toContain('<!doctype html>');
    expect(fs.readFileSync(exports.md.path, 'utf8')).toContain('##');
    expect(fs.readFileSync(exports.docx.path).slice(0, 2).toString()).toBe('PK');
    expect(fs.readFileSync(exports.pdf.path).slice(0, 4).toString()).toBe('%PDF');

    // 11b. The exports carry the reading notes (V17): a real <mark> in the
    //      HTML (which the PDF prints from), the appendix in the Markdown —
    //      then the two-step delete through the UI empties the store again.
    const exportedHtml = fs.readFileSync(exports.html.path, 'utf8');
    expect(exportedHtml).toContain('class="dxa-ann"');
    expect(exportedHtml).toContain('Check this figure');
    expect(exportedHtml).toContain('class="dxa-section dxa-notes"');
    expect(fs.readFileSync(exports.md.path, 'utf8')).toContain('## Notes');
    // Reopen with the notes panel ready (V18): the path the card's chip uses
    // — dex:report-overlay-open carries the panel param through to the viewer.
    const reopened = await win.evaluate(async () => {
      const list = await window.dexerion.invoke('dex:ai-chats-list');
      for (const row of list) {
        const chat = await window.dexerion.invoke('dex:ai-chat-open', row.id);
        const idx = (chat.messages || []).findIndex((m) => m.artifact && m.artifact.kind === 'report' && m.artifact.title === 'E2E tides');
        if (idx >= 0) {
          await window.dexerion.invoke('dex:report-overlay-open', { chatId: row.id, index: idx, panel: 'notes' });
          return true;
        }
      }
      return false;
    });
    expect(reopened).toBe(true);
    await expect.poll(async () => (await overlay()).urls.length, { timeout: 20000 }).toBe(1);
    await expect.poll(async () => inReport(`document.getElementById('panelAnnotations').classList.contains('open')`), { timeout: 20000 }).toBe(true);
    await expect.poll(async () => inReport(`document.querySelectorAll('#annotationsBody .anno').length`), { timeout: 20000 }).toBe(1);
    await inReport(`(function(){
      const btn = Array.from(document.querySelectorAll('#annotationsBody .acts button')).find((b) => b.textContent === 'Delete');
      if (btn) { btn.click(); btn.click(); }
      return true;
    })()`);
    await expect.poll(async () => win.evaluate(async () => {
      const list = await window.dexerion.invoke('dex:ai-chats-list');
      for (const row of list) {
        const chat = await window.dexerion.invoke('dex:ai-chat-open', row.id);
        const message = (chat.messages || []).find((m) => m.artifact && m.artifact.kind === 'report' && m.artifact.title === 'E2E tides');
        return message && message.artifact ? (message.artifact.annotations || []).length : -1;
      }
      return -1;
    }), { timeout: 15000 }).toBe(0);
    await win.evaluate(() => window.dexerion.invoke('dex:report-overlay-close')).catch(() => {});
    await expect.poll(async () => (await overlay()).urls.length, { timeout: 10000 }).toBe(0);

    // 11c. Files deep-links a search hit to the section (V18): searching a
    //      phrase from inside the report and opening the row lands a viewer
    //      tab on the matching block (&b=1) — the whole chain through the
    //      real page, hit shape and shared URL builder together.
    await win.evaluate(() => window.dexerion.invoke('dex:new-tab', 'dexerion://files', false));
    const filesRows = await app.evaluate(async ({ webContents }, code) => {
      const [setup, click] = code;
      for (let i = 0; i < 30; i += 1) {
        const wc = webContents.getAllWebContents().find((w) => /dexerion:\/\/files/.test(w.getURL() || ''));
        if (!wc) { await new Promise((r) => setTimeout(r, 400)); continue; }
        try {
          if ((await wc.executeJavaScript('document.readyState')) !== 'complete') { await new Promise((r) => setTimeout(r, 400)); continue; }
          await wc.executeJavaScript(setup);
          await new Promise((r) => setTimeout(r, 1200));
          const rows = await wc.executeJavaScript("document.querySelectorAll('#reports .dx-item').length");
          if (!rows) { await new Promise((r) => setTimeout(r, 600)); continue; }
          await wc.executeJavaScript(click);
          return rows;
        } catch { /* retry */ }
      }
      return 0;
    }, [
      "(() => { const q = document.getElementById('q'); q.value = 'Moon dominates'; q.dispatchEvent(new Event('input', { bubbles: true })); return true; })()",
      "(() => { const open = document.querySelector('#reports .dx-item .actions .btn'); if (open) open.click(); return true; })()",
    ]);
    expect(filesRows).toBeGreaterThan(0);
    await expect.poll(async () => app.evaluate(async ({ webContents }) => {
      const wc = webContents.getAllWebContents().find((w) => /^dexerion:\/\/report\?/.test(w.getURL() || '') && /[?&]b=1(&|$)/.test(w.getURL() || ''));
      return wc ? wc.getURL() : '';
    }), { timeout: 20000 }).toContain('b=1');

    // 12. Files handoff: opening a chat from another page stashes it, opens
    //     the panel and selects that chat.
    const opened = await win.evaluate(async () => {
      const chat = await window.dexerion.invoke('dex:ai-chat-create', { title: 'Files handoff' });
      await window.dexerion.invoke('dex:ai-chat-append', { id: chat.id, message: { role: 'user', text: 'handoff message' } });
      const ok = await window.dexerion.invoke('dex:ai-open-chat', chat.id);
      return { ok };
    });
    expect(opened.ok).toBe(true);
    // The chat auto-titles from its first message; the panel must show it.
    await expect(win.locator('#ai-messages')).toContainText('handoff message', { timeout: 15000 });

    // 13. Page reader: the vendored Readability runs inside the real tab and
    //     the article text comes back as page context.
    const articleOrigin = mock.url.replace(/\/v1$/, '');
    const readResult = await win.evaluate(async (target) => {
      await window.dexerion.invoke('dex:navigate', null, target);
      const started = Date.now();
      while (Date.now() - started < 25000) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        const page = await window.dexerion.invoke('dex:ai-read-page').catch(() => null);
        if (page && page.ok && page.context && page.context.text) {
          return { ok: true, text: page.context.text };
        }
      }
      return { ok: false };
    }, articleOrigin + '/article');
    expect(readResult.ok).toBe(true);
    expect(readResult.text).toContain('Example Domain');
    expect(readResult.text).not.toContain('Navigation junk');
  } finally {
    await app.close().catch(() => {});
    await mock.close();
  }
});

test('per-site AI switches agree across windows and persist pause and re-enable', async ({}, testInfo) => {
  const server = http.createServer((_req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end('<!doctype html><title>Local pause settings fixture</title>');
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const port = server.address().port;
  const paused = '127.0.0.1', control = 'localhost';
  let run, profile;
  const invoke = (name, args = [], page = run.win) =>
    page.evaluate(([channel, values]) => window.dexerion.invoke(channel, ...values), [name, args]);
  async function openAccountWindow(account) {
    const winId = await invoke('dex:account-switch', [account]);
    let peer;
    await expect.poll(async () => {
      for (const page of run.app.windows()) {
        if (page.isClosed() || !page.url().startsWith('file:') ||
            !new URL(page.url()).pathname.endsWith('/shell.html')) continue;
        const state = await invoke('dex:get-state', [], page).catch(() => null);
        if (state?.winId === winId && state.account?.id === account && state.active) {
          peer = page;
          return true;
        }
      }
      return false;
    }, { timeout: 30000, message: 'Wait for the shell of the newly requested account window' }).toBe(true);
    return peer;
  }
  const toggle = (page = run.win) => page.locator('#ai-set-site');
  const check = async (host, off, page = run.win, { renderOnly = false } = {}) => {
    if (!renderOnly) await expect.poll(() => invoke('dex:ai-site-get', [], page)).toMatchObject({ host, off });
    await expect(page.locator('#ai-set-site-host')).toHaveText(host);
    await expect(toggle(page)).toHaveAccessibleName('Use AI on ' + host);
    await expect(toggle(page)).toBeEnabled();
    await expect(toggle(page)).toBeChecked({ checked: !off });
  };
  const navigate = (host, page = run.win) =>
    invoke('dex:new-tab', ['http://' + host + ':' + port + '/dex-site-peer-fixture', false], page);
  const openSiteSettings = async (page = run.win) => {
    // A restored sidebar may already be visible; do not toggle it closed.
    const panel = page.locator('#ai-sidebar');
    if (!await panel.isVisible()) await invoke('dex:ai-open', [], page);
    await expect(panel).toBeVisible();
    await page.locator('#ai-more').click();
    await page.locator('#ai-more-menu [data-sheet="settings"]').click();
    await expect(page.locator('#ai-settings-sheet')).toBeVisible();
  };
  const focusPaint = async (name, checked, {
    checkThumb = false, target = '#ai-set-site', predecessor = '#ai-set-context-chars',
  } = {}) => {
    const page = run.win;
    const previous = page.locator(predecessor);
    const track = page.locator(target + ' + .ai-switch-track');
    const input = page.locator(target);
    await previous.focus();
    await expect(previous).toBeFocused();
    await track.scrollIntoViewIfNeeded();
    await expect(input).toBeChecked({ checked });
    const bounds = await track.boundingBox();
    expect(bounds).toBeTruthy();
    const clip = { x: Math.floor(bounds.x) - 7, y: Math.floor(bounds.y) - 7,
      width: Math.ceil(bounds.width) + 14, height: Math.ceil(bounds.height) + 14 };
    const screenshot = () => page.screenshot({ clip, scale:'css', animations:'disabled' });
    const unfocused = await screenshot();
    await page.keyboard.press('Tab'); // the real next stop, not a synthetic focus event
    await expect(input).toBeFocused();
    const style = await track.evaluate(node => {
      const s = getComputedStyle(node);
      const r = node.getBoundingClientRect(), body = node.closest('.ai-panel-body').getBoundingClientRect();
      return {
        visible:node.previousElementSibling.matches(':focus-visible'), outline:s.outlineStyle,
        width:parseFloat(s.outlineWidth), offset:parseFloat(s.outlineOffset), foreground:s.borderTopColor,
        scale:devicePixelRatio,
        clearance:Math.min(r.left-body.left, body.right-r.right, r.top-body.top, body.bottom-r.bottom),
      };
    });
    expect(style).toMatchObject({ visible:true, outline:'solid' });
    expect(Math.round(style.width * style.scale)).toBeGreaterThanOrEqual(2);
    expect(Math.round(style.offset * style.scale)).toBeGreaterThanOrEqual(1);
    expect(style.clearance).toBeGreaterThanOrEqual(style.width + style.offset);
    expect(await track.boundingBox()).toEqual(bounds); // focus must not resize the switch or move its row
    await expect(input).toBeChecked({ checked });
    const focused = await screenshot();

    // Compare the same CSS-pixel locations on the center of the ring's top
    // edge. A computed outline alone does not prove it is actually painted.
    const contrast = await page.evaluate(async ({ before, after, x, y, thumb }) => {
      async function decode(encoded) {
        const bytes = Uint8Array.from(atob(encoded), ch => ch.charCodeAt(0));
        const image = await createImageBitmap(new Blob([bytes], {type:'image/png'}));
        try {
          const canvas = new OffscreenCanvas(image.width,image.height);
          const ctx = canvas.getContext('2d');
          ctx.drawImage(image,0,0);
          return ctx;
        } finally { image.close(); }
      }
      const [a,b] = await Promise.all([decode(before),decode(after)]);
      const linear = n => n/255 <= 0.04045 ? n/255/12.92 : ((n/255 + 0.055)/1.055)**2.4;
      const lum = (p,i) => 0.2126*linear(p[i])+0.7152*linear(p[i+1])+0.0722*linear(p[i+2]);
      function compare(first, second) {
        return Array.from({length:7},(_,i)=>{
          const x=lum(first,i*4),y=lum(second,i*4);
          return (Math.max(x,y)+0.05)/(Math.min(x,y)+0.05);
        }).sort((a,b)=>a-b)[3];
      }
      const samples = (ctx,x,y) => ctx.getImageData(x-3,y,7,1).data;
      const ring = compare(samples(a,x,y),samples(b,x,y));
      if (!thumb) return {ring};
      // Check the expected and opposite positions in each screenshot, then
      // compare each position with the track border's resolved system
      // foreground, avoiding anti-aliasing on the one-pixel border itself.
      // This rejects a reversed or missing thumb even when the ring passes.
      const swatch = new OffscreenCanvas(7,1).getContext('2d');
      swatch.fillStyle = thumb.foreground;
      swatch.fillRect(0,0,7,1);
      const edge = swatch.getImageData(0,0,7,1).data;
      const marker = ctx => {
        const left = samples(ctx,thumb.left,thumb.y);
        const right = samples(ctx,thumb.right,thumb.y);
        const [on,off] = thumb.checked ? [right,left] : [left,right];
        return { contrast:compare(on,off), markerEdge:compare(on,edge), emptyEdge:compare(off,edge) };
      };
      return { ring, unfocused:marker(a), focused:marker(b) };
    }, { before:unfocused.toString('base64'), after:focused.toString('base64'),
      x:Math.floor(bounds.x + bounds.width/2 - clip.x),
      y:Math.floor(bounds.y - style.offset - style.width/2 - clip.y),
      thumb:checkThumb ? {
        left:Math.floor(bounds.x + 10 - clip.x),
        right:Math.floor(bounds.x + bounds.width - 10 - clip.x),
        y:Math.floor(bounds.y + bounds.height/2 - clip.y),
        foreground:style.foreground, checked,
      } : null });
    expect(contrast.ring, name+' focus ring versus the same unfocused pixels').toBeGreaterThanOrEqual(3);
    if (checkThumb) {
      for (const [state, entry] of Object.entries({unfocused:contrast.unfocused,focused:contrast.focused})) {
        expect(entry.contrast, name+' '+state+' thumb versus empty position').toBeGreaterThanOrEqual(3);
        expect(entry.markerEdge, name+' '+state+' thumb matches system foreground').toBeLessThan(1.5);
        expect(entry.emptyEdge, name+' '+state+' empty position versus system foreground').toBeGreaterThanOrEqual(3);
      }
    }
    await testInfo.attach(name+'-unfocused',{body:unfocused,contentType:'image/png'});
    await testInfo.attach(name+'-focused',{body:focused,contentType:'image/png'});
  };
  const focusNeighbors = async mode => {
    const page = run.win;
    const switches = [
      ['use-page', '#ai-set-use-page', '#ai-settings-close', 'Let Dexerion AI see the current page'],
      ['use-selection', '#ai-set-use-selection', '#ai-set-use-page', 'Prefer highlighted text when there is any'],
      ['full-page', '#ai-set-full-page', '#ai-set-use-selection', 'Send all the page text as context'],
      ['agent', '#ai-set-agent', '#ai-set-site', 'Let Dexerion AI act on the current page'],
      ['allowlist', '#ai-set-allowlist', '#ai-set-agent', 'Only on sites I list below'],
    ];
    const checkThumb = mode === 'forced-colors';
    const readSaved = () => Promise.all([invoke('dex:ai-page-get'), invoke('dex:ai-agent-get')]);
    const before = checkThumb ? await readSaved() : null;
    for (const [name, target, predecessor, label] of switches) {
      const control = page.locator(target);
      await expect(control).toHaveAccessibleName(label);
      const actual = await control.isChecked();
      const capture = checked => focusPaint(
        'page-access-'+name+'-'+mode+(checkThumb ? (checked ? '-checked' : '-unchecked') : ''),
        checked, {target,predecessor,checkThumb});
      await capture(actual);
      if (!checkThumb) continue;
      // Observe the complementary CSS state without dispatching an input or
      // change event, saving a preference, or granting any page access.
      try {
        await control.evaluate((node, checked) => { node.checked = checked; }, !actual);
        await capture(!actual);
      } finally {
        await control.evaluate((node, checked) => { node.checked = checked; }, actual);
      }
      await expect(control).toBeChecked({checked:actual});
    }
    if (checkThumb) expect(await readSaved()).toEqual(before);
  };
  const checkNarrowPageAccess = async () => {
    const page = run.win;
    const sidebar = page.locator('#ai-sidebar');
    const sheet = page.locator('#ai-settings-sheet');
    const close = sheet.getByRole('button', {name:'Close', exact:true});
    const more = page.locator('#ai-more');
    const handle = page.getByRole('separator', {name:'Resize Dexerion AI'});
    await close.focus(); // enter the existing sheet before resizing for this fixture
    await page.keyboard.press('Escape');
    await expect(sheet).toBeHidden();
    await handle.focus();
    await page.keyboard.press('Home');
    await expect(handle).toHaveAttribute('aria-valuenow','320');
    await expect.poll(() => sidebar.evaluate(node => node.getBoundingClientRect().width)).toBe(320);

    const ownSite = await invoke('dex:ai-site-get');
    expect(ownSite).toMatchObject({host:control,off:false});
    const steps = [
      ['close', '#ai-settings-close'],
      ['current-page', '#ai-set-use-page'],
      ['highlighted-text', '#ai-set-use-selection'],
      ['full-page', '#ai-set-full-page'],
      ['text-limit', '#ai-set-context-chars'],
      ['current-site', '#ai-set-site'],
    ];
    const capture = async name => testInfo.attach('appearance-page-access-narrow-large-'+name, {
      body:await sheet.screenshot({scale:'css',animations:'disabled'}),contentType:'image/png',
    });
    const limit = sheet.getByRole('combobox', {name:'Page text limit (characters)',exact:true});
    const checkPageTextLimit = async (theme, size) => {
      const saved = await invoke('dex:ai-page-get');
      const values = [4000,8000,12000,24000,60000];
      const labels = ['4,000 (~1k tokens)','8,000 (~2k tokens)','12,000 (~3k tokens)',
        '24,000 (~6k tokens)','60,000 (~15k tokens)'];
      await expect(limit).toBeFocused();
      expect(await limit.locator('option').evaluateAll(nodes =>
        nodes.map(node => [Number(node.value),node.label]))).toEqual(values.map((value,index) => [value,labels[index]]));
      await expect(limit).toHaveValue(String(saved.contextChars));
      let index = values.indexOf(saved.contextChars);
      expect(index).toBeGreaterThanOrEqual(0);
      const moveTo = async value => {
        const goal = values.indexOf(value);
        while (index !== goal) {
          const step = Math.sign(goal-index);
          await limit.press(step < 0 ? 'ArrowUp' : 'ArrowDown');
          index += step;
          await expect(limit).toHaveValue(String(values[index]));
          await expect.poll(() => invoke('dex:ai-page-get')).toEqual({...saved,contextChars:values[index]});
        }
        await expect(limit).toBeFocused();
      };
      try {
        for (const value of [4000,60000]) {
          await moveTo(value);
          const geometry = await limit.evaluate(async node => {
            await document.fonts.ready;
            const css = getComputedStyle(node);
            const text = node.selectedOptions[0].label;
            const measure = document.createElement('span');
            measure.textContent = text;
            measure.setAttribute('aria-hidden','true');
            Object.assign(measure.style,{position:'fixed',left:'-10000px',top:'0',visibility:'hidden',whiteSpace:'pre'});
            for (const prop of ['font-family','font-size','font-size-adjust','font-weight','font-style','font-stretch',
              'font-feature-settings','font-variation-settings','letter-spacing','word-spacing','text-transform']) {
              measure.style.setProperty(prop,css.getPropertyValue(prop));
            }
            document.body.append(measure);
            const width = Math.ceil(measure.getBoundingClientRect().width);
            measure.remove();
            // Conservative room for the native drop-down arrow in addition to
            // the CSS padding. The paired native capture is the paint witness.
            const room = node.clientWidth-parseFloat(css.paddingInlineStart)-parseFloat(css.paddingInlineEnd)-24;
            return { text, room, width };
          });
          await testInfo.attach('appearance-page-text-limit-'+theme+'-'+size+'-'+value, {
            body:await sheet.screenshot({scale:'css',animations:'disabled'}),contentType:'image/png',
          });
          console.log('[page-text-limit-fit] '+JSON.stringify({theme,size,value,...geometry}));
          expect(geometry.text).toBe(labels[index]);
          expect(geometry.width).toBeGreaterThan(0);
          expect(geometry.width).toBeLessThanOrEqual(geometry.room);
        }
      } finally {
        await moveTo(saved.contextChars);
      }
      await expect.poll(() => invoke('dex:ai-page-get')).toEqual(saved);
    };
    for (const theme of ['light','dark']) {
      await invoke('dex:settings-save', [{theme,fontSize:'small'}]);
      await expect(page.locator(':root')).toHaveAttribute('data-theme',theme);
      await expect(page.locator(':root')).toHaveAttribute('data-text-size','small');
      await openSiteSettings();
      await check(control,false);
      await limit.focus();
      await checkPageTextLimit(theme,'small');
      await page.keyboard.press('Escape');
      await expect(sheet).toBeHidden();
      await expect(more).toBeFocused();
    }
    // Match normal themes on the same disposable window. Never change OS
    // theme settings; if a real dark contrast theme is already present, keep
    // its capture separate from Chromium's forced-color emulation.
    const nativeDarkContrast = process.platform === 'win32' && await page.evaluate(() =>
      matchMedia('(forced-colors: active)').matches && matchMedia('(prefers-color-scheme: dark)').matches);
    testInfo.annotations.push({type:'native dark Windows contrast',
      description:nativeDarkContrast ? 'active on runner' : 'not active or not on Windows'});
    const variants = [
      {name:'light',theme:'light',forcedColors:'none'},
      {name:'dark',theme:'dark',forcedColors:'none'},
      {name:'forced-emulated',theme:'dark',forcedColors:'active'},
    ];
    if (nativeDarkContrast) variants.push({name:'forced-native-dark',theme:'dark',forcedColors:null});
    for (const variant of variants) {
      await page.emulateMedia({forcedColors:variant.forcedColors});
      expect(await page.evaluate(() => matchMedia('(forced-colors: active)').matches)).toBe(variant.forcedColors !== 'none');
      await invoke('dex:settings-save', [{theme:variant.theme,fontSize:'large'}]);
      const root = page.locator(':root');
      await expect(root).toHaveAttribute('data-theme', variant.theme);
      await expect(root).toHaveAttribute('data-text-size', 'large');
      await expect.poll(() => root.evaluate(node =>
        getComputedStyle(node).getPropertyValue('--dx-text-metric').trim())).toBe('1.32');
      await openSiteSettings();
      await check(control,false);
      // The first Tab enters the sheet from its launcher. The real Tab
      // events thereafter must reach all the controls; do not focus by ID.
      const forward = [];
      for (const [name, selector] of steps) {
        await page.keyboard.press('Tab');
        await expect(page.locator(selector), variant.name+' '+name).toBeFocused();
        forward.push(await sheet.evaluate((node, key) => {
          const focus = node.querySelector(key);
          const isSwitch = focus.type === 'checkbox';
          const painted = isSwitch ? focus.nextElementSibling : focus;
          const label = isSwitch ? painted.nextElementSibling : null;
          const clip = (isSwitch || focus.tagName === 'SELECT') ?
            node.querySelector('.ai-panel-body') : node.querySelector('.ai-panel-head');
          const b = clip.getBoundingClientRect(), s = getComputedStyle(painted);
          const box = painted.getBoundingClientRect();
          const ring = s.outlineStyle === 'none' ? 0 :
            Math.max(0, parseFloat(s.outlineWidth) + parseFloat(s.outlineOffset));
          const fits = (r, pad=0) => r.width > 0 && r.height > 0 &&
            r.left-pad >= b.left-1 && r.right+pad <= b.right+1 &&
            r.top-pad >= b.top-1 && r.bottom+pad <= b.bottom+1;
          const labelRange = label && document.createRange();
          if (labelRange) labelRange.selectNodeContents(label);
          const lines = labelRange ? Array.from(labelRange.getClientRects()) : [];
          const interior = labelRange ? lines.length > 0 && lines.every(r => fits(r)) : true;
          const labelCSS = label ? getComputedStyle(label) : null;
          return {
            indicator:focus.matches(':focus-visible') && s.outlineStyle === 'solid' &&
              Math.round(parseFloat(s.outlineWidth) * devicePixelRatio) >= 2,
            indicatorFits:fits(box,ring),
            labelFits:interior && labelCSS?.textOverflow !== 'ellipsis' && labelCSS?.visibility !== 'hidden',
            thumbPosition:isSwitch ? (() => {
              const marker = getComputedStyle(painted,'::after');
              const offset = new DOMMatrixReadOnly(marker.transform === 'none' ? undefined : marker.transform).m41;
              return marker.content !== 'none' && Math.abs(offset-(focus.checked ? 14 : 0)) <= 1;
            })() : true,
          };
        },selector));
        if (name === 'text-limit' && variant.forcedColors === 'none') {
          await checkPageTextLimit(variant.theme,'large');
        }
        if (['close','current-page','highlighted-text','current-site'].includes(name)) {
          await capture(variant.name+'-'+name);
        }
      }
      for (const [name, selector] of steps.slice(0,-1).reverse()) {
        await page.keyboard.press('Shift+Tab');
        await expect(page.locator(selector), variant.name+' reverse '+name).toBeFocused();
      }
      await page.keyboard.press('Enter');
      await expect(sheet).toBeHidden();
      await expect(sidebar).toBeVisible();
      await expect(more).toBeFocused();
      for (const [index, observation] of forward.entries()) {
        const [name] = steps[index];
        expect.soft(observation.labelFits, variant.name+' '+name+' full label').toBe(true);
        expect.soft(observation.thumbPosition, variant.name+' '+name+' marker position').toBe(true);
        if (name !== 'text-limit') {
          expect.soft(observation.indicator, variant.name+' '+name+' keyboard outline').toBe(true);
          expect.soft(observation.indicatorFits, variant.name+' '+name+' outline clearance').toBe(true);
        }
      }
      await expect(close).toBeHidden();
      await expect.poll(() => invoke('dex:ai-site-get')).toEqual(ownSite);
    }
    await page.emulateMedia({forcedColors:null});
  };
  const checkJumpControlDoesNotCoverSettings = async () => {
    const page = run.win;
    const thread = page.locator('#ai-messages');
    const sheet = page.locator('#ai-settings-sheet');
    const jump = page.getByRole('button', {name:'Jump to bottom', exact:true});
    const jumpNode = page.locator('#ai-scroll-bottom');
    const close = sheet.getByRole('button', {name:'Close', exact:true});
    const more = page.locator('#ai-more');
    const scrollTop = () => thread.evaluate(node => node.scrollTop);
    // Inert overflow in the disposable thread, without sending a prompt,
    // recording chat history, or modifying the sheet's own geometry.
    await thread.evaluate(node => {
      const filler = document.createElement('div');
      filler.id = 'e2e-jump-overflow';
      filler.setAttribute('aria-hidden','true');
      filler.style.flex = '0 0 1600px';
      node.append(filler);
    });
    try {
      await thread.hover();
      await page.mouse.wheel(0,24);
      await expect.poll(scrollTop).toBeGreaterThan(0);
      await expect(jump).toBeVisible();
      const before = await scrollTop();
      const box = await jump.boundingBox();
      expect(box).toBeTruthy();
      const point = {x:box.x+box.width/2, y:box.y+box.height/2};
      const moveToPoint = async () => {
        await page.mouse.move(point.x-4, point.y);
        await page.mouse.move(point.x, point.y);
      };
      await moveToPoint();
      await expect.poll(() => jumpNode.evaluate(node => node.matches(':hover'))).toBe(true);
      await openSiteSettings();

      // Force only the thread button's stale bit to the state seen before
      // a scroll update; the actual open sheet must still suppress it.
      await jumpNode.evaluate(node => { node.hidden = false; });
      await expect(jumpNode).toBeHidden();
      await expect(jump).toHaveCount(0);
      await moveToPoint();
      await expect.poll(() => sheet.evaluate((node,{x,y}) =>
        node.contains(document.elementFromPoint(x,y)), point)).toBe(true);
      await testInfo.attach('appearance-page-access-no-thread-jump', {
        body:await sheet.screenshot({scale:'css',animations:'disabled'}),contentType:'image/png',
      });
      await page.keyboard.press('Tab');
      await expect(close).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(sheet).toBeHidden();
      await expect(more).toBeFocused();
      await expect.poll(scrollTop).toBe(before);
      await expect(jump).toBeVisible();
      await moveToPoint();
      await expect.poll(() => jumpNode.evaluate(node => node.matches(':hover'))).toBe(true);
      await jump.click();
      await expect.poll(() => thread.evaluate(node =>
        Math.abs(node.scrollHeight-node.clientHeight-node.scrollTop))).toBeLessThanOrEqual(1);
      await expect(jumpNode).toBeHidden();
    } finally {
      await thread.evaluate(node => {
        node.querySelector('#e2e-jump-overflow')?.remove();
        node.scrollTop = 0;
      });
    }
  };
  const checkJumpControlsAfterCoveredResize = async () => {
    const page = run.win;
    const thread = page.locator('#ai-messages');
    const sheet = page.locator('#ai-settings-sheet');
    const panel = page.locator('#ai-sidebar');
    const more = page.locator('#ai-more');
    const close = sheet.getByRole('button', {name:'Close', exact:true});
    const jumps = [
      page.locator('#ai-scroll-top'),
      page.locator('#ai-scroll-bottom'),
    ];
    const nativeWindow = await run.app.browserWindow(page);
    const [width,height,minHeight] = await nativeWindow.evaluate(w => [...w.getSize(),w.getMinimumSize()[1]]);
    const geometry = () => thread.evaluate(node => {
      const { clientHeight, scrollHeight, scrollTop } = node;
      const rect = document.getElementById('ai-sidebar').getBoundingClientRect();
      return {
        clientHeight, scrollHeight, scrollTop, fromBottom:scrollHeight-clientHeight-scrollTop,
        hidden:{
          top:document.getElementById('ai-scroll-top').hidden,
          bottom:document.getElementById('ai-scroll-bottom').hidden,
        },
        panel:{ x:rect.x, y:rect.y, width:rect.width, height:rect.height },
      };
    });
    const standardPanelHeight = (await geometry()).panel.height;
    const scroll = () => thread.evaluate(node => node.scrollTop);
    const capture = async (theme, kind, stage) =>
      testInfo.attach('appearance-page-access-jump-'+theme+'-'+kind+'-'+stage, {
        body:await panel.screenshot({scale:'css',animations:'disabled'}),contentType:'image/png',
      });
    const resize = async target => {
      await nativeWindow.evaluate((w,args) => w.setSize(...args), [width,target]);
      // Windows can round the DIP size by one when a display uses 125% scale.
      await expect.poll(async () => {
        const [actualWidth,actualHeight]=await nativeWindow.evaluate(w=>w.getSize());
        return Math.max(Math.abs(actualWidth-width),Math.abs(actualHeight-target));
      }).toBeLessThanOrEqual(1);
    };
    await thread.evaluate(node => {
      const filler = document.createElement('div');
      filler.id = 'e2e-jump-midpoint';
      filler.setAttribute('aria-hidden','true');
      filler.style.flex = '0 0 1600px';
      node.append(filler);
    });
    try {
      for (const theme of ['light','dark']) {
        await invoke('dex:settings-save', [{theme}]);
        await expect(page.locator(':root')).toHaveAttribute('data-theme',theme);
        const kinds = theme === 'light' ? ['eligible','middle','tiny'] : ['eligible','tiny'];
        for (const kind of kinds) {
          await resize(height);
          await expect.poll(async () => Math.abs((await geometry()).panel.height-standardPanelHeight)).toBeLessThanOrEqual(1);
          await thread.evaluate(node => { node.scrollTop = 0; });
          await thread.hover();
          await page.mouse.wheel(0,220);
          await expect.poll(async () => {
            const g = await geometry();
            return Math.min(g.scrollTop,g.fromBottom);
          }).toBeGreaterThan(80);
          for (const button of jumps) await expect(button).toBeVisible();
          const before = await geometry();
          const points = await Promise.all(jumps.map(button => button.boundingBox().then(box =>
            ({x:box.x+box.width/2,y:box.y+box.height/2}))));
          await capture(theme,kind,'standard-thread');
          await openSiteSettings();
          for (const [index,button] of jumps.entries()) {
            await expect(button).toBeHidden();
            await button.evaluate(node => node.focus());
            await expect(button).not.toBeFocused();
            await page.mouse.move(points[index].x,points[index].y);
            await expect.poll(() => sheet.evaluate((node,{x,y}) =>
              node.contains(document.elementFromPoint(x,y)),points[index])).toBe(true);
          }

          // Preserve the original tiny, unconnected-provider case. For the
          // positive control, leave half the measured headroom above 92px.
          // Prove the actual native chat geometry after Escape in both cases.
          const target = kind === 'eligible'
            ? Math.max(minHeight,height-Math.min(72,Math.floor((before.clientHeight-92)/2)))
            : kind === 'middle'
              ? Math.max(minHeight,height-(before.clientHeight-70))
              : Math.max(minHeight,Math.min(570,height-80));
          expect(target,'outer window must actually shrink').toBeLessThan(height);
          await resize(target);
          await expect.poll(async () => (await geometry()).panel.height).toBeLessThan(before.panel.height);
          await expect.poll(async () => (await geometry()).clientHeight).toBeLessThan(before.clientHeight);
          for (const button of jumps) await expect(button).toHaveJSProperty('hidden',true);
          await expect.poll(scroll).toBe(before.scrollTop);
          const covered = await geometry();
          await capture(theme,kind,'resized-settings');

          await page.keyboard.press('Tab');
          await expect(close).toBeFocused();
          await page.keyboard.press('Escape');
          await expect(sheet).toBeHidden();
          const restored = await geometry();
          const expected = [
            restored.clientHeight >= 92 && restored.scrollTop > 40,
            restored.clientHeight >= 48 && restored.fromBottom > 40,
          ];
          // Keep post-close evidence even if an eligibility or visibility
          // assertion fails. This receipt contains only owned fixture geometry.
          const receipt = { theme, kind, before, covered, restored, expected };
          console.log('[chat-jump-resize] '+JSON.stringify(receipt));
          await capture(theme,kind,'resized-restored-thread');
          await expect(more).toBeFocused();
          expect(restored.panel.height).toBeLessThan(before.panel.height);
          expect(restored.clientHeight).toBeLessThan(before.clientHeight);
          expect(restored.scrollTop).toBe(before.scrollTop);
          expect(Math.min(restored.scrollTop,restored.fromBottom)).toBeGreaterThan(40);
          if (kind === 'tiny') {
            expect(restored.clientHeight).toBeLessThan(92);
          } else if (kind === 'middle') {
            expect(restored.clientHeight).toBeGreaterThanOrEqual(48);
            expect(restored.clientHeight).toBeLessThan(92);
          } else {
            expect(restored.clientHeight).toBeGreaterThanOrEqual(92);
          }
          for (const [index,button] of jumps.entries()) {
            if (expected[index]) await expect(button).toBeVisible();
            else await expect(button).toBeHidden();
            await expect(button).toHaveJSProperty('hidden',!expected[index]);
          }

          if (kind === 'eligible' && theme === 'light') {
            await jumps[0].click();
            await expect.poll(scroll).toBe(0);
          } else if (kind !== 'tiny') {
            await jumps[1].click();
            await expect.poll(async () => Math.abs((await geometry()).fromBottom)).toBeLessThanOrEqual(1);
          }
        }
      }
    } finally {
      await nativeWindow.evaluate((w,args) => w.setSize(...args), [width,height]);
      await nativeWindow.dispose();
      await thread.evaluate(node => {
        node.querySelector('#e2e-jump-midpoint')?.remove();
        node.scrollTop = 0;
      });
    }
  };
  const armPeerWitness = peer => peer.evaluate(async () => {
    const bridge = window.dexerion, root = document.getElementById('ai-sidebar');
    const settings = document.getElementById('ai-settings-sheet');
    const toggle = document.getElementById('ai-set-site');
    const site = document.getElementById('ai-set-site-host');
    const expectedHost = '127.0.0.1';
    let lastAiOpen = (await bridge.invoke('dex:get-state')).aiOpen === true;
    const events = [];
    const snapshot = () => ({ panelOpen:!root.hidden, sheetOpen:!settings.hidden, aiOpen:lastAiOpen,
      matchedLabel:site.textContent === expectedHost, checked:toggle.checked, disabled:toggle.disabled });
    const add = (stage, detail) => {
      if (events.length < 24) events.push({stage,...snapshot(),...detail});
    };
    bridge.on('dex:state', state => {
      const next = state?.aiOpen === true;
      if (next === lastAiOpen) return;
      lastAiOpen = next;
      add('visibility');
    });
    bridge.on('dex:ai-site-updated', (...args) => add('receive',{payloadFree:args.length===0}));
    add('armed');
    window.__dexSitePeerWitness = () => ({ events:[...events], final:snapshot() });
  });
  const snapshot = async name => testInfo.attach(name, {
    body: await run.win.locator('#ai-settings-sheet .ai-group').first().screenshot(),
    contentType:'image/png',
  });
  // Keep the same two graceful relaunches that reproduced the reset.
  const textLimit = (page = run.win) => page.getByRole('combobox', {
    name:'Page text limit (characters)',exact:true,
  });
  async function capSnapshot(stage, requested) {
    const prefs = await invoke('dex:ai-page-get');
    await expect(run.win.locator('#ai-set-use-page')).not.toBeChecked();
    await expect(run.win.locator('#ai-set-full-page')).not.toBeChecked();
    expect(prefs).toMatchObject({usePage:false,fullPage:false});
    await expect(textLimit()).toHaveValue(String(prefs.contextChars));
    const selected = Number(await textLimit().inputValue());
    const result = {
      stage, requested, selected, getter:prefs.contextChars,
      usePage:prefs.usePage,fullPage:prefs.fullPage,useSelection:prefs.useSelection,
    };
    console.log('[page-cap-restart] '+JSON.stringify(result));
    await testInfo.attach('appearance-page-cap-restart-'+requested+'-'+stage, {
      body:await textLimit().screenshot({scale:'css',animations:'disabled'}),contentType:'image/png',
    });
    return result;
  }
  async function selectCap(value, page = run.win) {
    const prefs = await invoke('dex:ai-page-get', [], page);
    expect(prefs).toMatchObject({usePage:false,fullPage:false});
    const values = [4000,8000,12000,24000,60000];
    let current = values.indexOf(prefs.contextChars);
    const target = values.indexOf(value);
    expect(current).toBeGreaterThanOrEqual(0);
    expect(target).toBeGreaterThanOrEqual(0);
    const select = textLimit(page);
    await expect(select).toHaveValue(String(prefs.contextChars));
    await select.focus();
    while (current !== target) {
      const step = Math.sign(target-current);
      await select.press(step < 0 ? 'ArrowUp' : 'ArrowDown');
      current += step;
      await expect(select).toHaveValue(String(values[current]));
      await expect.poll(() => invoke('dex:ai-page-get', [], page)).toEqual({...prefs,contextChars:values[current]});
    }
  }
  const sameNonCapPreferences = (before, after) =>
    expect({usePage:after.usePage,fullPage:after.fullPage,useSelection:after.useSelection})
      .toEqual({usePage:before.usePage,fullPage:before.fullPage,useSelection:before.useSelection});
  async function checkVisibleCapPeer(isolated, isolatedPrefs, ownerPrefs) {
    const account = (await invoke('dex:get-state')).account.id;
    const peer = await openAccountWindow(account);
    try {
      await navigate(control,peer);
      await openSiteSettings(peer);
      expect((await invoke('dex:get-state',[],peer)).account.id).toBe(account);
      expect(await invoke('dex:ai-page-get',[],peer)).toEqual(ownerPrefs);
      const limit = textLimit(peer);
      await expect(limit).toHaveValue('60000');
      await expect(textLimit(isolated)).toHaveValue('12000');
      const eventWitness = async page => page.evaluate(() => {
        const events=[];
        window.dexerion.on('dex:ai-page-limit-updated', (...args)=>{
          if (events.length<4) events.push(args.length===0);
        });
        window.__ownedCapPeerEvents=()=>[...events];
      });
      await Promise.all([eventWitness(peer),eventWitness(isolated)]);
      for (const [theme,value] of [['light',24000],['dark',60000]]) {
        await invoke('dex:settings-save',[{theme}]);
        await expect(peer.locator(':root')).toHaveAttribute('data-theme',theme);
        await peer.bringToFront();
        await limit.focus();
        await expect(limit).toBeFocused();
        await run.win.bringToFront();
        await selectCap(value);

        // Observe the already-open peer before independently reading its
        // backing getter. No re-open/focus action can mask stale painting.
        await expect(peer.locator('#ai-settings-sheet')).toBeVisible();
        await expect(limit).toHaveValue(String(value));
        // The OS foreground belongs to the writing window, not the peer.
        await expect.poll(() => limit.evaluate(node=>node.ownerDocument.activeElement===node)).toBe(true);
        expect(await invoke('dex:ai-page-get',[],peer)).toEqual({...ownerPrefs,contextChars:value});
        await expect(peer.locator('#ai-set-use-page')).not.toBeChecked();
        await expect(peer.locator('#ai-set-full-page')).not.toBeChecked();
        await expect(textLimit(isolated)).toHaveValue('12000');
        expect(await invoke('dex:ai-page-get',[],isolated)).toEqual(isolatedPrefs);
        await testInfo.attach('appearance-page-limit-live-peer-'+theme,{
          body:await peer.locator('#ai-settings-sheet .ai-group').first().screenshot({scale:'css',animations:'disabled'}),
          contentType:'image/png',
        });
      }
      expect(await peer.evaluate(()=>window.__ownedCapPeerEvents())).toEqual([true,true]);
      expect(await isolated.evaluate(()=>window.__ownedCapPeerEvents())).toEqual([]);
      await peer.bringToFront();
      await peer.keyboard.press('Escape');
      await expect(peer.locator('#ai-settings-sheet')).toBeHidden();
      await openSiteSettings(peer);
      await expect(limit).toHaveValue('60000');
      expect(await invoke('dex:ai-page-get',[],peer)).toEqual(ownerPrefs);
    } finally {
      await peer.close();
      await isolated.bringToFront();
    }
  }
  async function checkCapIsolationAndFailure() {
    const other = await invoke('dex:account-create', [{name:'Isolated text limit fixture'}]);
    expect(other.id).toMatch(/^[A-Za-z0-9_-]+$/);
    const peer = await openAccountWindow(other.id);
    const file = path.join(profile,'Accounts',other.id,'ai-context-chars.json');
    try {
      await navigate(control,peer);
      await openSiteSettings(peer);
      expect((await invoke('dex:get-state',[],peer)).account.id).toBe(other.id);
      const prefs = await invoke('dex:ai-page-get',[],peer);
      expect(prefs).toMatchObject({contextChars:12000,usePage:false,fullPage:false});
      await expect(textLimit(peer)).toHaveValue('12000');
      expect(fs.existsSync(file)).toBe(false); // just reading defaults must not write
      const ownerPrefs = await invoke('dex:ai-page-get');
      expect(ownerPrefs).toMatchObject({contextChars:60000,usePage:false,fullPage:false});
      await checkVisibleCapPeer(peer,prefs,ownerPrefs);
      await selectCap(8000,peer);
      expect(JSON.parse(fs.readFileSync(file,'utf8'))).toBe(8000);
      expect((await invoke('dex:ai-page-get')).contextChars).toBe(60000);
      // Only this owned disposable account is corrupted. The running
      // process must keep its acknowledged 8,000, not display 12,000.
      const invalid = Buffer.from('{"fixture":"intentionally invalid cap"}\n');
      fs.writeFileSync(file,invalid);
      const limit = textLimit(peer);
      const status = peer.locator('#ai-set-context-chars-status');
      for (const theme of ['light','dark']) {
        await invoke('dex:settings-save',[{theme}],peer);
        await expect(peer.locator(':root')).toHaveAttribute('data-theme',theme);
        await limit.focus();
        await limit.press('ArrowDown');
        await expect(status).toHaveText('Couldn’t save the page text limit. Showing the last confirmed limit.');
        await expect(status).toHaveAttribute('role','status');
        await expect(limit).toHaveValue('8000');
        await expect(limit).toBeFocused();
        await expect(peer.locator('#ai-set-use-page')).not.toBeChecked();
        await expect(peer.locator('#ai-set-full-page')).not.toBeChecked();
        expect(await invoke('dex:ai-page-get',[],peer)).toEqual({...prefs,contextChars:8000});
        expect(fs.readFileSync(file)).toEqual(invalid);
        await testInfo.attach('appearance-page-limit-save-failure-'+theme,{
          body:await peer.locator('#ai-settings-sheet .ai-group').first().screenshot({scale:'css',animations:'disabled'}),
          contentType:'image/png',
        });
      }
    } finally {
      await peer.close();
      await run.win.bringToFront();
    }
  }
  try {
    run = await launchDexerion({env:{DEX_E2E_SITE_PEER_TRACE:'1'}});
    profile = run.profile;
    await navigate(paused);
    await openSiteSettings();
    await check(paused, false);
    const setTheme = async theme => {
      await invoke('dex:settings-save', [{ theme }]);
      await expect(run.win.locator(':root')).toHaveAttribute('data-theme',theme);
    };
    await setTheme('light');
    await focusNeighbors('light');
    await focusPaint('site-switch-light-checked',true);
    await run.win.emulateMedia({ forcedColors:'active' });
    expect(await run.win.evaluate(() => matchMedia('(forced-colors: active)').matches)).toBe(true);
    await focusNeighbors('forced-colors');
    await focusPaint('site-switch-forced-colors-checked',true,{checkThumb:true});
    await run.win.emulateMedia({ forcedColors:null });
    await setTheme('dark');
    await snapshot('site-switch-before-pause');
    await focusNeighbors('dark');
    await focusPaint('site-switch-dark-checked',true);
    const account = (await invoke('dex:get-state')).account.id;
    const peer = await openAccountWindow(account);
    await navigate(paused, peer);
    await openSiteSettings(peer);
    await check(paused, false, peer);
    await armPeerWitness(peer);
    await toggle().focus();
    await toggle().press('Space');
    await check(paused, true);
    await expect(toggle()).toBeFocused();
    await expect(run.win.getByRole('status').filter({hasText:'AI is paused for this site.'})).toBeVisible();
    try {
      // Observe the stationary switch before making our own peer GET. The
      // direct read below is a diagnostic and never repaints the control.
      await check(paused, true, peer, {renderOnly:true});
    } finally {
      const [main, renderer] = await Promise.all([
        run.app.evaluate(() => globalThis.__dexSitePeerTrace?.slice() ?? []).catch(() => []),
        peer.evaluate(() => window.__dexSitePeerWitness()).catch(() => null),
      ]);
      const backing = await peer.evaluate(async () => {
        const result = await window.dexerion.invoke('dex:ai-site-get');
        return {hostMatched:result?.host === '127.0.0.1', off:result?.off === true};
      }).catch(() => null);
      // Only booleans and fixture-local ordinals, never profile or tab data.
      const data = JSON.stringify({main,renderer,backing});
      console.log('[dex-site-peer-witness] '+data);
      await testInfo.attach('site-switch-peer-witness',{body:Buffer.from(data),contentType:'application/json'});
    }
    await expect.poll(() => invoke('dex:ai-site-get', [], peer)).toMatchObject({host:paused,off:true});
    await snapshot('site-switch-after-pause');

    // Leave the sidebar and settings sheet open: reopening either can hide
    // stale site state. Nothing in this fixture asks Dexi to read a page.
    await navigate(control, peer);
    await check(control, false, peer);
    await check(paused, true);
    await navigate(paused, peer);
    await check(paused, true, peer);
    await peer.close();
    await focusPaint('site-switch-dark-unchecked',false);
    // Keep the emulated palette and crop matching the checked control above.
    await setTheme('light');
    await run.win.emulateMedia({ forcedColors:'active' });
    expect(await run.win.evaluate(() => matchMedia('(forced-colors: active)').matches)).toBe(true);
    await focusPaint('site-switch-forced-colors-unchecked',false,{checkThumb:true});
    await run.win.emulateMedia({ forcedColors:null });
    await setTheme('dark');
    await selectCap(4000);
    const lower = await capSnapshot('before',4000);
    expect(lower.getter).toBe(4000);
    await run.app.close();
    run = null;
    run = await launchDexerion({ profile });
    await navigate(paused);
    await openSiteSettings();
    await check(paused, true);
    expect((await invoke('dex:get-state')).account.id).toBe(account);
    const lowerRestored = await capSnapshot('after',4000);
    sameNonCapPreferences(lower,lowerRestored);
    expect(lowerRestored.getter).toBe(4000);
    await toggle().focus();
    await toggle().press('Space');
    await check(paused, false);
    await expect(toggle()).toBeFocused();
    await expect(run.win.getByRole('status').filter({hasText:'AI is allowed for this site.'})).toBeVisible();
    await selectCap(60000);
    const upper = await capSnapshot('before',60000);
    expect(upper.getter).toBe(60000);
    await run.app.close();
    run = null;
    run = await launchDexerion({ profile });
    await navigate(paused);
    await openSiteSettings();
    await check(paused, false);
    expect((await invoke('dex:get-state')).account.id).toBe(account);
    const upperRestored = await capSnapshot('after',60000);
    sameNonCapPreferences(upper,upperRestored);
    expect(upperRestored.getter).toBe(60000);
    await checkCapIsolationAndFailure();
    await selectCap(12000);
    await navigate(control);
    await check(control, false);
    await checkNarrowPageAccess();
    await checkJumpControlDoesNotCoverSettings();
    await checkJumpControlsAfterCoveredResize();
  } finally {
    if (run) await run.app.close().catch(() => {});
    if (profile) fs.rmSync(profile, { recursive: true, force: true });
    await new Promise(resolve => server.close(resolve));
  }
});
