'use strict';

const { test, expect } = require('@playwright/test');
const fs = require('node:fs/promises');
const http = require('node:http');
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

// This action deliberately invokes the installed CmdOrCtrl+L menu callback.
// Neither the callback nor the Electron-targeted test key is a physical OS key.
async function armOwnedAddressShortcut({ BrowserWindow, Menu, webContents }, { ownerId, kind, url, chatId, index }) {
  const owner = BrowserWindow.fromId(ownerId);
  const shell = owner?.webContents, shellFrame = shell?.mainFrame;
  if (!shellFrame?.url.startsWith('file:') || !shellFrame.url.endsWith('/renderer/shell.html'))
    throw new Error('Expected the fixture’s native browser shell');
  const visible = () => owner.contentView.children.filter(v => v.getVisible?.() && v.webContents && !v.webContents.isDestroyed());
  const matches = view => {
    const raw = view.webContents.getURL();
    if (!raw) return false;
    const target = new URL(raw);
    return kind === 'tab' ? target.href === url :
      target.protocol === 'dexerion:' && target.hostname === (kind === 'report' ? 'report' : 'artifact') &&
      target.searchParams.get('overlay') === '1' && !target.searchParams.has('edit') &&
      target.searchParams.get('chat') === chatId && target.searchParams.get('i') === String(index);
  };
  const selector = kind === 'report' ? 'btnCloseOverlay' : 'owned-address-child-input';
  const deadline = Date.now() + 12000;
  let view, child, top, inputFrame, inputURL;
  do {
    const found = visible().filter(matches);
    if (found.length === 1) {
      view = found[0]; child = view.webContents; top = child.mainFrame;
      if (kind === 'site') {
        const src = await top.executeJavaScript('document.querySelector("iframe.dxa-frame")?.getAttribute("src")').catch(() => null);
        const foundFrames = typeof src === 'string' && src.startsWith('dexsite://') ? top.frames.filter(f => f.url === src) : [];
        inputFrame = foundFrames.length === 1 ? foundFrames[0] : null;
      } else inputFrame = top;
      inputURL = inputFrame?.url;
      if (inputFrame && await inputFrame.executeJavaScript('Boolean(document.getElementById(' + JSON.stringify(selector) + ')?.getClientRects().length)').catch(() => false))
        break;
    }
    inputFrame = null;
    await new Promise(r => setTimeout(r, 75));
  } while (Date.now() < deadline);
  if (!inputFrame) throw new Error('Owned page or preview did not expose its fixture control');
  const targetURL = top.url;
  const documentCurrent = () => !owner.isDestroyed() && !shell.isDestroyed() && shell.mainFrame === shellFrame &&
    visible().includes(view) && !child.isDestroyed() && child.mainFrame === top && top.url === targetURL &&
    inputFrame.url === inputURL && (inputFrame === top || top.frames.includes(inputFrame));
  const current = () => documentCurrent() && owner.isVisible() && !owner.isMinimized() && owner.isFocused() &&
    BrowserWindow.getFocusedWindow() === owner;
  const nativeOwner = () => {
    if (!current()) return null;
    const focused = [...new Set([shell, ...visible().map(v => v.webContents)])].filter(wc => wc.isFocused());
    const reported = webContents.getFocusedWebContents();
    return focused.length === 1 && focused[0] === reported ? reported : null;
  };
  const receivers = [];
  const bindings = [[shell, 'shell'], [child, 'child']].map(([wc, name]) => {
    const listener = (_event, input) => {
      const key = input.key?.toLowerCase();
      if (input.type === 'keyDown' && !input.isAutoRepeat && (key === 'x' || key === 'z')) receivers.push([name, key]);
    };
    wc.on('before-input-event', listener);
    return [wc, listener];
  });
  const frames = [[shellFrame, 'omnibox'], [inputFrame, selector]];
  if (kind === 'site') frames.push([top, null]);
  async function cleanup() {
    for (const [wc, listener] of bindings) if (!wc.isDestroyed()) wc.removeListener('before-input-event', listener);
    await Promise.all(frames.map(([frame]) => frame.executeJavaScript(
      'window.__dexOwnedAddressShortcut?.controller.abort(); delete window.__dexOwnedAddressShortcut;').catch(() => {})));
  }
  try {
    for (const [frame, id] of frames) await frame.executeJavaScript('(() => {' +
      'const id=' + JSON.stringify(id) + ',control=id?document.getElementById(id):document.querySelector("iframe.dxa-frame"),' +
      'controller=new AbortController(),events=[],inputEvents=[];' +
      'if(!control || window.__dexOwnedAddressShortcut)throw new Error("Invalid shortcut test control");' +
      'window.__dexOwnedAddressShortcut={control,controller,events,inputEvents};' +
      'document.addEventListener("keydown",e=>{if(/^[xz]$/i.test(e.key))events.push([' +
      'e.key.toLowerCase(),e.isTrusted,e.target===control,e.repeat]);},{capture:true,signal:controller.signal});' +
      'document.addEventListener("input",e=>inputEvents.push([e.data,e.isTrusted,e.target===control]),' +
      '{capture:true,signal:controller.signal});})()');
  } catch(e) { await cleanup(); throw e; }
  const report = frame => frame.executeJavaScript('(() => {const p=window.__dexOwnedAddressShortcut;if(!p)return null;' +
    'const e=p.control;return {active:document.activeElement===e,focused:document.hasFocus(),' +
    'value:typeof e.value==="string"?e.value:e.textContent,selected:typeof e.selectionStart==="number"&&' +
    'e.value.length>0&&e.selectionStart===0&&e.selectionEnd===e.value.length,events:p.events,inputEvents:p.inputEvents};})()');
  const inputToken = inputFrame.frameToken, inputProcess = inputFrame.processId;
  const siteOwnsFrame = () => {
    if (kind !== 'site' || !inputToken || !Number.isInteger(inputProcess)) return false;
    const selected = child.focusedFrame;
    return selected?.frameToken === inputToken && selected.processId === inputProcess;
  };
  return {
    async seedChildFocus() {
      if (!current()) throw new Error('Fixture BrowserWindow is not foreground');
      child.focus();
      await inputFrame.executeJavaScript('window.__dexOwnedAddressShortcut.control.focus({preventScroll:true})');
    },
    async sample() {
      if (!current()) return null;
      const [address, content, siteParent] = await Promise.all([
        report(shellFrame), report(inputFrame), kind === 'site' ? report(top) : null,
      ]);
      const focused = nativeOwner();
      return { owner: focused === shell ? 'shell' : focused === child ? 'child' : 'unattested',
        nativeShell: shell.isFocused(), nativeChild: child.isFocused(), address, content, siteParent,
        siteOwnsFrame: siteOwnsFrame(), receivers: [...receivers] };
    },
    invokeRegisteredShortcut() {
      if (nativeOwner() !== child || (kind === 'site' && !siteOwnsFrame()))
        throw new Error('Expected the owned child before invoking the real menu action');
      const item = Menu.getApplicationMenu()?.items.flatMap(group => group.submenu?.items || [])
        .find(entry => entry.label === 'Focus address bar');
      if (!item?.enabled || !/^(?:CmdOrCtrl|CommandOrControl)\+L$/i.test(item.accelerator || ''))
        throw new Error('The real CmdOrCtrl+L menu accelerator is no longer registered');
      item.click({ triggeredByAccelerator: true }, owner, child);
    },
    async send(expectedOwner, key) {
      const target = nativeOwner();
      if (!target || target !== (expectedOwner === 'child' ? child : expectedOwner === 'shell' ? shell : null) ||
          !['x','z'].includes(key)) return false;
      if (kind === 'site' && target === child) {
        // Electron's raw sendInputEvent forwards to the outer widget. In a
        // sandboxed, cross-origin preview the focused input can be in another
        // renderer. Chromium's top-page Input domain follows its focused
        // widget; never attach to the iframe or focus it again to type the key.
        const [parentState, frameState] = await Promise.all([report(top), report(inputFrame)]);
        if (!parentState?.active || !parentState.focused || !frameState?.active || !frameState.focused ||
            nativeOwner() !== target || !siteOwnsFrame()) return false;
        const attachedHere = !target.debugger.isAttached();
        if (attachedHere) target.debugger.attach('1.3');
        try {
          const spec = { key, code: 'Key' + key.toUpperCase(),
            windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0) };
          for (const [type, fields] of [['keyDown', { text: key, unmodifiedText: key }], ['keyUp', {}]]) {
            if (nativeOwner() !== target || !siteOwnsFrame()) throw new Error('Website fixture lost native frame ownership');
            await target.debugger.sendCommand('Input.dispatchKeyEvent', { ...spec, type, ...fields });
          }
        } finally {
          if (attachedHere && !target.isDestroyed() && target.debugger.isAttached()) target.debugger.detach();
        }
        return true;
      }
      // Electron's raw keydown is not the text packet. Keep one complete,
      // harmless key with both native receipt and trusted DOM receipt.
      target.sendInputEvent({ type: 'keyDown', keyCode: key });
      target.sendInputEvent({ type: 'char', keyCode: key });
      target.sendInputEvent({ type: 'keyUp', keyCode: key });
      return true;
    },
    cleanup,
  };
}

test('Ctrl+L menu action transfers real Address input ownership from a tab and both previews', async ({}, info) => {
  const html = '<!doctype html><title>Owned Address fixture</title><label>Fixture input<input id="owned-address-child-input"></label>';
  const server = http.createServer((_request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    response.end(html);
  });
  let run, owner;
  try {
    await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
    const url = 'http://127.0.0.1:' + server.address().port + '/owned-ctrl-l';
    run = await launchDexerion({ attempts: 1, chromiumSandbox: true });
    const { app, win } = run;
    owner = await app.browserWindow(win);
    const ownerId = await owner.evaluate(host => {
      if (host.isMinimized()) host.restore();
      if (!host.isVisible()) host.show();
      if (!host.isFocused()) host.focus();
      host.setContentSize(1200, 700);
      return host.id;
    });
    await controlledSuggestions(app);
    await invoke(win, 'dex:settings-save', { searchEngine: 'google' });
    const tabId = await invoke(win, 'dex:new-tab', url, false);
    const active = async () => {
      const state = await invoke(win, 'dex:get-state');
      return state.tabs.find(tab => tab.id === state.active);
    };
    await expect.poll(active).toMatchObject({ id: tabId, url, loading: false });
    const chat = await invoke(win, 'dex:ai-chat-create', { title: 'Owned Address previews' });
    const fixtures = [
      { kind: 'report', title: 'Owned Address report', summary: 'Focus test only.',
        blocks: [{ type: 'paragraph', text: 'Retain the same Report while the Address bar receives input.' }] },
      { kind: 'site', title: 'Owned Address website', description: 'Private fixture.',
        files: [{ path: 'index.html', content: html }] },
    ];
    for (const artifact of fixtures)
      await invoke(win, 'dex:ai-chat-append', { id: chat.id, message: { role: 'model', text: artifact.title, artifact } });
    for (const [kind, index] of [['tab', -1], ['report', 0], ['site', 1]]) await test.step('Address owns input after leaving the ' + kind, async () => {
      if (kind !== 'tab') {
        await invoke(win, 'dex:ai-open');
        expect(await invoke(win, 'dex:' + kind + '-overlay-open', { chatId: chat.id, index })).toBe(true);
      }
      const receipt = { kind, trigger: 'registered CmdOrCtrl+L menu callback', input: 'owned Electron WebContents',
        physicalKey: 'NOT_TESTED_BY_THIS_FIXTURE', phase: 'arm' };
      let probe;
      try {
        probe = await app.evaluateHandle(armOwnedAddressShortcut, { ownerId, kind, url, chatId: chat.id, index });
        await probe.evaluate(p => p.seedChildFocus());
        const sample = () => probe.evaluate(p => p.sample());
        let baseline, switched, typed;
        await expect.poll(async () => { baseline = await sample(); return baseline; }).toMatchObject({
          owner: 'child', nativeShell: false, nativeChild: true, receivers: [],
          content: { active: true, focused: true, events: [] }, address: { events: [] },
          ...(kind === 'site' ? { siteOwnsFrame: true, siteParent: { active: true, focused: true, events: [], inputEvents: [] } } : {}),
        });
        receipt.phase = 'child-control';
        expect(await probe.evaluate(p => p.send('shell','x'))).toBe(false); // never pick the shell just to make the test pass
        expect(await probe.evaluate(p => p.send('child','x'))).toBe(true);
        const trusted = key => [[key, true, true, false]];
        const trustedEdit = key => [[key, true, true]];
        const site = kind === 'site';
        const previewParentUntouched = { events: [], inputEvents: [] };
        let beforeShortcut;
        await expect.poll(async () => { beforeShortcut = await sample(); return beforeShortcut; }).toMatchObject({
          owner: 'child', address: { value: baseline.address.value, events: [], ...(site ? { inputEvents: [] } : {}) },
          content: { value: kind === 'report' ? baseline.content.value : baseline.content.value + 'x', events: trusted('x'),
            ...(site ? { inputEvents: trustedEdit('x') } : {}) },
          ...(site ? { siteOwnsFrame: true, siteParent: { active: true, focused: true, ...previewParentUntouched } }
            : { receivers: [['child','x']] }),
        });
        const unchangedChild = beforeShortcut.content.value;
        // The CDP key has no OS event, so it need not visit Electron's
        // before-input-event hook. The exact child widget is attested by the
        // native owner and trusted DOM input, not by synthesising an observer.
        const priorReceivers = beforeShortcut.receivers;
        if (site) {
          if (priorReceivers.length) expect(priorReceivers).toEqual([['child','x']]);
          receipt.siteChildInput = { transport: 'Chromium focused widget through owned Website preview',
            parentWasFocusedOnFrame: true, nativeFocusedFrameMatched: true, parentReceivedNoKey: true,
            trustedChildKey: true, trustedChildEdit: true, childValueChanged: true, nativeBeforeInput: priorReceivers };
        }
        receipt.childOnlyBefore = true;
        receipt.phase = 'shortcut';
        await probe.evaluate(p => p.invokeRegisteredShortcut());
        await expect.poll(async () => {
          switched = await sample();
          receipt.afterShortcut = switched && { owner: switched.owner, nativeShell: switched.nativeShell, nativeChild: switched.nativeChild,
            wantedAddress: switched.address?.active && switched.address?.selected };
          return switched;
        }).toMatchObject({ owner: 'shell', nativeShell: true, nativeChild: false,
          address: { active: true, focused: true, selected: true, value: baseline.address.value,
            events: [], ...(site ? { inputEvents: [] } : {}) },
          content: { value: unchangedChild, events: trusted('x'), ...(site ? { inputEvents: trustedEdit('x') } : {}) },
          receivers: priorReceivers, ...(site ? { siteParent: previewParentUntouched } : {}) });
        receipt.phase = 'trusted-letter';
        expect(await probe.evaluate(p => p.send('child','z'))).toBe(false);
        expect(await probe.evaluate(p => p.send('shell','z'))).toBe(true);
        await expect.poll(async () => { typed = await sample(); return typed; }).toMatchObject({
          address: { active: true, value: 'z', events: trusted('z'), ...(site ? { inputEvents: trustedEdit('z') } : {}) },
          content: { value: unchangedChild, events: trusted('x'), ...(site ? { inputEvents: trustedEdit('x') } : {}) },
          receivers: [...priorReceivers, ['shell','z']],
          ...(site ? { siteParent: previewParentUntouched } : {}),
        });
        expect(await active()).toMatchObject({ id: tabId, url });
        receipt.exactAddressEdit = true;
        receipt.trustedReceiver = 'omnibox';
        receipt.retainedChildDocument = true;
        receipt.phase = 'verified';
      } finally {
        try { await info.attach('ctrl-l-address-ownership-' + kind, {
          contentType: 'application/json', body: JSON.stringify(receipt),
        }); } finally {
          try { await probe?.evaluate(p => p.cleanup()); } finally { await probe?.dispose(); }
        }
      }
      // Ordinary Escape returns the committed address only after the proof.
      await win.keyboard.press('Escape');
      if (kind !== 'tab') await invoke(win, 'dex:' + kind + '-overlay-close');
    });
  } finally {
    try { await owner?.dispose(); }
    finally {
      try { if (run) await run.app.close(); }
      finally {
        try { if (run) await removeProfile(run.profile); }
        finally {
          server.closeAllConnections();
          if (server.listening) await new Promise(resolve => server.close(resolve));
        }
      }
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
