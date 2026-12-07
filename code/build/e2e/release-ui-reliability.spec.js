'use strict';

const { test, expect } = require('@playwright/test');
const fs = require('node:fs/promises');
const { launchDexerion } = require('./app');
const { sidebarSettings } = require('./sidebar-settings');
const { armForegroundLetterWitness, sendOwnedForegroundLetter, describeUnobservedForeground } = require('./foreground-letter-witness');

const invoke = (win, name, ...args) =>
  win.evaluate(([channel, values]) => window.dexerion.invoke(channel, ...values), [name, args]);
const removeProfile = profile => fs.rm(profile, {
  recursive: true, force: true, maxRetries: 5, retryDelay: 200,
});

// Replace only the Google suggestion transport in the disposable Electron
// main process. Let a queued response finish after abort; consumers must
// discard it by request identity as well as by cancellation.
async function controlledSuggestions(app) {
  await app.evaluate(() => {
    const original = globalThis.fetch;
    const requests = new Map();
    globalThis.releaseUiSuggestionFixture = requests;
    globalThis.fetch = (input, options) => {
      let url;
      try { url = new URL(typeof input === 'string' ? input : input?.url ?? input); }
      catch { return original(input, options); }
      if (url.origin !== 'https://suggestqueries.google.com') return original(input, options);
      const query = url.searchParams.get('q') || '';
      if (!query.startsWith('release-ui-qa-')) {
        return Promise.resolve(new Response(JSON.stringify([query, []])));
      }
      let parsed;
      const consumed = new Promise(resolve => { parsed = resolve; });
      return new Promise(resolve => {
        requests.set(query, {
          signal: options.signal,
          deliver() {
            resolve({
              ok: true,
              json() {
                parsed();
                return [query, [query + ' completion']];
              },
            });
            return consumed;
          },
        });
      });
    };
  });
  return {
    pending: query => app.evaluate((_, q) =>
      globalThis.releaseUiSuggestionFixture.has(q), query),
    deliver: query => app.evaluate(async (_, q) => {
      const requests = globalThis.releaseUiSuggestionFixture;
      const request = requests.get(q);
      if (!request) throw new Error('The fixture did not record ' + q);
      const aborted = request.signal.aborted;
      await request.deliver();
      // Run after engineCompletions and its follow-on request checks.
      await new Promise(resolve => setImmediate(resolve));
      requests.delete(q);
      return { aborted };
    }, query),
  };
}

test('address suggestions discard a late response after replacement and after keyboard dismissal', async ({}, info) => {
  const { app, win, profile } = await launchDexerion({ attempts: 1 });
  let owner;
  let keys;
  let witness;
  let pendingPassiveForeground;
  try {
    owner = await app.browserWindow(win);
    const active = async () => {
      const state = await invoke(win, 'dex:get-state');
      return state.tabs?.find(tab => tab.id === state.active);
    };
    await expect.poll(async () => Boolean(await active())).toBe(true);
    const initial = await active();
    const address = win.locator('#omnibox');
    // As in search-suggestions.spec.js, a cold child can still be finishing
    // its startup focus transition after the active-tab state arrives.
    await expect.poll(() => owner.evaluate((window, url) => {
      const page = window.contentView.children.find(view => view.webContents?.getURL() === url);
      return page?.webContents.executeJavaScript('document.readyState') ?? null;
    }, initial.url)).toBe('complete');
    await owner.evaluate(window => {
      if (window.isMinimized()) window.restore();
      if (!window.isVisible()) window.show();
      if (!window.isFocused()) window.focus();
    });
    // Playwright can emulate per-page DOM focus; WebContents flags also report a
    // different layer. Gate ordinary shell behavior here and verify real
    // passive desktop keyboard ownership below with an OS foreground key.
    const expectAddressInputActive = () => expect.poll(() => owner.evaluate(async window => ({
      windowFocused: window.isFocused(),
      addressFocused: await window.webContents.executeJavaScript(
        'document.hasFocus() && document.activeElement?.id === "omnibox"'
      ),
    }))).toEqual({ windowFocused: true, addressFocused: true });
    keys = await address.evaluateHandle(input => {
      const received = [];
      input.addEventListener('keydown', event => {
        if (event.key === 'ArrowDown' || event.key === 'Escape') {
          received.push([event.key, event.isTrusted, event.target === input && input.ownerDocument.hasFocus()]);
        }
      }, { capture: true, passive: true });
      return received;
    });
    const painted = () => owner.evaluate(async window => {
      const views = window.contentView.children.filter(v => v.getVisible?.() &&
        v.webContents?.getURL().endsWith('/suggest.html'));
      if (!views.length) return null;
      const rows = await views.at(-1).webContents.executeJavaScript(
        '({ labels: Array.from(document.querySelectorAll(".dex-suggestion-label"), el => el.textContent),' +
        ' selected: document.querySelector(\'[aria-selected="true"] .dex-suggestion-label\')?.textContent })'
      );
      return { count: views.length, ...rows };
    });
    const remote = await controlledSuggestions(app);
    await invoke(win, 'dex:settings-save', { searchEngine: 'google' });
    await address.click();
    await expectAddressInputActive();
    const committedAddress = await address.inputValue();
    const before = 'release-ui-qa-before';
    const current = 'release-ui-qa-current';
    await address.fill(before);
    await expect.poll(() => remote.pending(before)).toBe(true);
    await address.fill(current);
    await expect.poll(() => remote.pending(current)).toBe(true);
    // Release the current fetch before waiting for a cold native overlay;
    // the production request has a short transport deadline.
    expect(await remote.deliver(current)).toEqual({ aborted: false });
    await expect.poll(painted).toEqual({
      count: 1, labels: [current, current + ' completion'], selected: current,
    });
    expect(await remote.deliver(before)).toEqual({ aborted: true });
    await win.keyboard.press('ArrowDown');
    await expect.poll(painted).toEqual({
      count: 1, labels: [current, current + ' completion'], selected: current + ' completion',
    });
    await expect(address).toHaveAttribute('aria-expanded', 'true');
    await expectAddressInputActive();
    expect(await keys.jsonValue()).toEqual([['ArrowDown', true, true]]);
    const activeOwner = await owner.evaluate(window => ({ id: window.id, handleBytes: [...window.getNativeWindowHandle()] }));
    witness = await app.evaluateHandle(armForegroundLetterWitness, activeOwner.id);
    const beforeTyping = await witness.evaluate(probe => probe.sample());
    const launchedPid = app.process().pid;
    let typing;
    let typedQuery;
    try {
      expect(await address.evaluate(input => [input.selectionStart, input.selectionEnd])).toEqual([current.length, current.length]);
      typing = await sendOwnedForegroundLetter({ pid: launchedPid, handleBytes: activeOwner.handleBytes });
      if (typing.status === 'SENT') {
        typedQuery = current + typing.key;
        // A positively targeted OS key must reach the shell, not the passive
        // child. No locator focus(), press() or fill() can satisfy this.
        await expect(address).toHaveValue(typedQuery);
        await expect.poll(() => remote.pending(typedQuery)).toBe(true);
        await expect.poll(painted).toEqual({ count: 1, labels: [typedQuery], selected: typedQuery });
        const seen = await witness.evaluate(probe => probe.sample());
        expect(seen.beforeInput).toEqual(['shell']);
        expect(seen.shell.dom?.events).toEqual([[typing.key, true, 'omnibox']]);
        expect(seen.suggestion.dom?.events).toEqual([]);
      } else {
        info.annotations.push({ type: 'native-keyboard-owner-not-observed', description: typing.reason });
      }
    } finally {
      const afterTyping = await witness.evaluate(probe => probe.sample()).catch(() => null);
      const receipt = { outcome: typing ?? { status: 'UNKNOWN' }, beforeTyping, afterTyping, typedQuery };
      console.info('[omnibox-native-foreground]', JSON.stringify(receipt));
      const originalReceipt = info.attach('omnibox-native-foreground.json', { body: Buffer.from(JSON.stringify(receipt, null, 2)), contentType: 'application/json' });
      if (typing?.status === 'NOT_OBSERVED') {
        // Keep the original receiver receipt independent. Only the exact
        // pre-send refusal can start this passive snapshot; never await it
        // before the ordinary Escape, late-response and no-navigation checks.
        pendingPassiveForeground = describeUnobservedForeground({outcome:typing,before:activeOwner,
          readCurrent:()=>witness.evaluate(probe=>probe.passiveOwner()),launchedPid}).catch(()=>null);
      }
      await originalReceipt;
    }

    const dismissed = 'release-ui-qa-dismissed';
    await address.fill(dismissed);
    await expect.poll(() => remote.pending(dismissed)).toBe(true);
    if (typedQuery) expect(await remote.deliver(typedQuery)).toEqual({ aborted: true });
    await expect.poll(painted).toEqual({ count: 1, labels: [dismissed], selected: dismissed });
    await expectAddressInputActive();
    await win.keyboard.press('Escape');
    await expect(address).toHaveAttribute('aria-expanded', 'false');
    await expect.poll(painted).toBeNull();
    expect(await remote.deliver(dismissed)).toEqual({ aborted: true });
    // The address's Escape callback intentionally blurs and restores the
    // committed URL. A response that finally arrives must not undo either.
    await expect(address).not.toBeFocused();
    await expect(address).toHaveValue(committedAddress);
    await expect.poll(painted).toBeNull();

    // Start a new edit by deliberately clicking after the previous panel closed.
    const reopened = 'release-ui-qa-reopened';
    await address.click();
    await address.fill(reopened);
    await expect.poll(() => remote.pending(reopened)).toBe(true);
    expect(await remote.deliver(reopened)).toEqual({ aborted: false });
    await expect.poll(painted).toEqual({
      count: 1, labels: [reopened, reopened + ' completion'], selected: reopened,
    });
    await expectAddressInputActive();
    await win.keyboard.press('Escape');
    await expect.poll(painted).toBeNull();
    await expect(address).not.toBeFocused();
    expect(await keys.jsonValue()).toEqual([['ArrowDown', true, true], ['Escape', true, true], ['Escape', true, true]]);
    expect(await active()).toMatchObject({ id: initial.id, url: initial.url });
  } finally {
    try {
      const passive = await pendingPassiveForeground;
      if (passive) {
        console.info('[omnibox-native-foreground-passive]', JSON.stringify(passive));
        await info.attach('omnibox-native-foreground-passive.json', {
          body: Buffer.from(JSON.stringify(passive, null, 2)), contentType: 'application/json',
        });
      }
    } catch {
      // Optional evidence cannot mask a behavior failure or skip teardown.
      console.info('[omnibox-native-foreground-passive] attachment unavailable');
    }
    try {
      try { await witness?.evaluate(probe => probe.cleanup()); }
      finally { await witness?.dispose(); await keys?.dispose(); await owner?.dispose(); }
    } finally {
      try { await app.close(); }
      finally { await removeProfile(profile); }
    }
  }
});

test('a disabled Quick notes launcher stays hidden on a full restart without losing the note', async () => {
  let run = await launchDexerion({ attempts: 1 });
  const { profile } = run;
  const note = 'Private fixture: re-enable me after restarting Dexerion.';
  const launcher = win => win.getByRole('button', { name: 'Open Quick notes', exact: true });
  const dialog = win => win.getByRole('dialog', { name: 'Quick notes', exact: true });
  try {
    {
      const { win } = run;
      const settings = sidebarSettings(run);
      await settings.open();
      await settings.set('Sidebar mode', 'compact');
      await settings.set('Quick notes placement', 'popup');
      await settings.close();
      await expect(win.locator('#tabstrip')).toHaveClass(/rail-collapsed/);
      await launcher(win).press('Enter');
      await expect(dialog(win)).toBeVisible();
      await dialog(win).getByLabel('Local notes').fill(note);
      await dialog(win).getByRole('button', { name: 'Save note', exact: true }).press('Enter');
      await expect(dialog(win).getByLabel('Notes status')).toHaveText('Note saved.');
      await win.keyboard.press('Escape');
      await expect(dialog(win)).toBeHidden();
      await expect(launcher(win)).toBeFocused();

      await settings.open();
      await settings.set('Quick notes placement', 'off');
      await settings.close();
      await expect(launcher(win)).toHaveCount(0);
      await expect(win.locator('#sidebar-tool-popup')).toBeHidden();
    }
    await run.app.close();
    run = null;

    // New Electron process, same disposable profile. Do not reload the old
    // shell, write localStorage or seed the post-restart settings.
    run = await launchDexerion({ attempts: 1, profile });
    const { win } = run;
    await expect.poll(async () => Boolean((await invoke(win, 'dex:get-state')).active)).toBe(true);
    await expect(win.locator('#tabstrip')).toHaveClass(/rail-collapsed/);
    await expect(launcher(win)).toHaveCount(0);
    await expect(win.locator('#sidebar-tool-popup')).toBeHidden();
    const settings = sidebarSettings(run);
    await settings.open();
    expect(await settings.get('Quick notes placement')).toBe('off');
    await settings.set('Quick notes placement', 'popup');
    await settings.close();
    await launcher(win).press('Enter');
    await expect(dialog(win).getByLabel('Local notes')).toHaveValue(note);
    await win.keyboard.press('Escape');
    await expect(dialog(win)).toBeHidden();
    await expect(launcher(win)).toBeFocused();
  } finally {
    try { await run?.app.close(); }
    finally { await removeProfile(profile); }
  }
});
