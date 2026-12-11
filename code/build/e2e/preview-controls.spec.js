'use strict';
// V1/V10/V12 + V40 proof for the preview chrome: every site-preview control
// (Phone, Tablet, Desktop, Expand, Exit, Reload, Console, Edit, Fullscreen)
// changes observable state, and the report overlay exposes the same fullscreen
// and exit contract with its own viewer chrome.

const { test, expect } = require('@playwright/test');
const { isDeepStrictEqual } = require('node:util');
const { randomUUID } = require('node:crypto');
const { startAiMock } = require('./ai-mock');
const { launchDexerion } = require('./app');
const { trustedViewEnter } = require('./trusted-view-input');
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

// Predict a useful BrowserWindow size from the existing side-by-side dock
// breakpoint. The test still requires the actual native and DOM measurements.
function compactReportWindowWidth(rail, savedChatWidth) {
  const pane = 314;
  const uncapped = pane + rail + savedChatWidth;
  return Math.round(savedChatWidth <= Math.round(uncapped * 0.52) ? uncapped : (pane + rail) / 0.48);
}

// Serialized into Electron's main process. This is the dedicated reader, not
// the standalone artifact route or an iframe selected only by its scheme.
async function armCompactReport({ BrowserWindow }, { ownerId, chatId, index }) {
  const owner = BrowserWindow.fromId(ownerId);
  const matching = (owner?.contentView.children || []).filter(view => {
    const wc = view.webContents;
    if (!view.getVisible() || !wc || wc.isDestroyed() || !wc.getURL().startsWith('dexerion://report')) return false;
    const url = new URL(wc.getURL());
    return url.protocol === 'dexerion:' && url.hostname === 'report' &&
      url.searchParams.get('overlay') === '1' && url.searchParams.get('chat') === chatId &&
      url.searchParams.get('i') === String(index);
  });
  if (!owner || matching.length !== 1) throw new Error('Expected one exact visible native Report reader');
  const view = matching[0], wc = view.webContents;
  const url = wc.getURL(), token = wc.mainFrame.frameToken;
  const live = () => !owner.isDestroyed() && !wc.isDestroyed() && owner.isVisible() &&
    owner.contentView.children.includes(view) && view.getVisible() && wc.getURL() === url &&
    wc.mainFrame.frameToken === token;
  const name = '__dexCompactReportFixture';
  await wc.executeJavaScript(`(() => {
    const wrap = document.getElementById('wrap');
    const body = wrap.querySelector('.dxa-report');
    const title = wrap.querySelector('h1.dxa-report-title');
    if (!body || !title) throw new Error('Expected the mounted native Report');
    const inputs = [], menuInputs = [], controller = new AbortController();
    const probe = window.${name} = { wrap, body, title, text: body.textContent, origin:performance.timeOrigin,
      inputs, menuInputs, traceMenu:false, controller };
    for (const type of ['click','keydown','keyup']) document.addEventListener(type, event => {
      const id=event.target?.id || '';
      if (probe.traceMenu && (type === 'click' || event.key === 'Enter')) {
        if(menuInputs.length < 16) menuInputs.push([type,id,event.isTrusted,type==='click'?null:event.repeat]);
        return;
      }
      if (inputs.length < 12 && (type === 'click' || type === 'keydown' && event.key === 'Escape'))
        inputs.push([type,id,event.isTrusted]);
    }, {capture:true,signal:controller.signal});
  })()`);
  const page = (action = null) => wc.executeJavaScript(`(() => {
    const probe = window.${name};
    const rect = r => r ? {left:r.left,top:r.top,right:r.right,bottom:r.bottom} : null;
    const target = id => {
      const el = document.getElementById(id), r = el.getBoundingClientRect();
      const x = Math.floor((r.left+r.right)/2), y = Math.floor((r.top+r.bottom)/2);
      const inside = r.width>0 && r.height>0 && r.left>=0 && r.top>=0 && r.right<=innerWidth+1 && r.bottom<=innerHeight+1;
      return {box:rect(r), point:{x,y}, hit:inside && el.contains(document.elementFromPoint(x,y))};
    };
    if (${JSON.stringify(action)}) return target(${JSON.stringify(action)});
    const range=document.createRange();
    range.selectNodeContents(probe.title);
    const first = Array.from(range.getClientRects()).find(r=>r.width>0 && r.height>0);
    const bar=document.getElementById('bar'), show=document.getElementById('showPreviewMenu');
    const hide=document.getElementById('hidePreviewMenu'), drawer=document.getElementById('panelSearch');
    return {
      width:innerWidth, height:innerHeight, focused:document.hasFocus(), visible:document.visibilityState==='visible',
      focus:document.activeElement?.id, bar:!!bar.getClientRects().length, show:!show.hidden,
      expanded:hide.getAttribute('aria-expanded'), shownExpanded:show.getAttribute('aria-expanded'),
      drawer:{inert:drawer.inert,hidden:drawer.getAttribute('aria-hidden'),left:drawer.getBoundingClientRect().left},
      firstText:rect(first), showButton:target('showPreviewMenu'), drawerClose:target('closeSearch'),
      sameContent:probe.wrap===document.getElementById('wrap') && probe.body===probe.wrap.querySelector('.dxa-report') &&
        probe.title===probe.wrap.querySelector('h1.dxa-report-title') && probe.body.textContent===probe.text &&
        performance.timeOrigin===probe.origin,
      events:probe.inputs, menuEvents:probe.menuInputs,
    };
  })()`);
  const focusedPage=async()=>{
    if (!live() || !owner.isFocused()) throw new Error('The fixture reader lost native ownership');
    const state = await page();
    if (!state.visible || !state.focused || state.width < 300 || state.width > 320)
      throw new Error('The exact compact report is not a focused visible input target');
    return state;
  };
  return {
    observe: async () => live() ? {bounds:view.getBounds(), ...await page()} : null,
    menuKeyUrl: async()=>{
      const state=await focusedPage();
      if (!['hidePreviewMenu','showPreviewMenu'].includes(state.focus))
        throw new Error('The Report menu did not own the Enter key');
      return url;
    },
    traceMenu: async enabled=>{
      if (!live()) throw new Error('The fixture reader changed during the menu trace');
      await wc.executeJavaScript('window.'+name+'.traceMenu='+JSON.stringify(enabled));
    },
    activate: () => { // One initial activation of the owned window; never refocus after input.
      if (!live()) throw new Error('The fixture reader changed before activation');
      owner.focus();
      wc.focus();
    },
    input: async name => {
      const state = await focusedPage();
      if (!['hidePreviewMenu','showPreviewMenu','btnSearch','closeSearch','Escape'].includes(name))
        throw new Error('Unexpected Report fixture input');
      let point;
      if (name === 'Escape') {
        if (state.focus !== 'searchInput' || state.drawer.inert || state.drawer.hidden !== 'false')
          throw new Error('Search input did not own Escape');
      } else {
        const target = await page(name);
        if (!target.hit) throw new Error('Compact Report control did not hit-test: ' + name);
        point = target.point;
        const {x,y,width,height} = view.getBounds();
        if (Math.abs(width-state.width)>1 || point.x>=width || point.y>=height)
          throw new Error('Report viewport and native hit rectangle disagree');
        const z = owner.contentView.children;
        if (z.slice(z.indexOf(view)+1).some(other => {
          if (!other.getVisible()) return false;
          const b = other.getBounds();
          return x+point.x>=b.x && x+point.x<b.x+b.width && y+point.y>=b.y && y+point.y<b.y+b.height;
        })) throw new Error('Another native view covers the report control');
      }
      const attachedHere = !wc.debugger.isAttached();
      if (attachedHere) wc.debugger.attach('1.3');
      const dispatch = (method,data) => {
        if (!live() || !owner.isFocused()) throw new Error('Report ownership changed during input');
        return wc.debugger.sendCommand(method,data);
      };
      try {
        if (name === 'Escape') {
          const key = {key:'Escape',code:'Escape',windowsVirtualKeyCode:27,nativeVirtualKeyCode:27};
          await dispatch('Input.dispatchKeyEvent',{...key,type:'rawKeyDown'});
          await dispatch('Input.dispatchKeyEvent',{...key,type:'keyUp'});
        } else {
          await dispatch('Input.dispatchMouseEvent',{...point,type:'mouseMoved'});
          await dispatch('Input.dispatchMouseEvent',{...point,type:'mousePressed',button:'left',buttons:1,clickCount:1});
          await dispatch('Input.dispatchMouseEvent',{...point,type:'mouseReleased',button:'left',buttons:0,clickCount:1});
        }
      } finally {
        if (attachedHere && !wc.isDestroyed() && wc.debugger.isAttached()) wc.debugger.detach();
      }
    },
    dispose: async () => {
      if (live()) await wc.executeJavaScript(`window.${name}.controller.abort(); delete window.${name}`);
    },
  };
}

// Compact Report and Website menus share the same retained disclosure code.
// Test its keyboard gesture on the existing native Report target.
async function checkHeldReportMenu(app,probe,measure,receipt) {
  const enter=(phase,repeat=false)=>bounded('Report menu Enter '+phase+(repeat?' repeat':''),async()=>{
    const url=await probe.evaluate(p=>p.menuKeyUrl());
    await app.evaluate(trustedViewEnter,{url,phase,repeat});
  },7000);
  const hide='hidePreviewMenu', show='showPreviewMenu';
  const closed={bar:false,show:true,expanded:'false',shownExpanded:'false',focus:show,sameContent:true};
  const open={bar:true,show:false,expanded:'true',shownExpanded:'true',focus:hide,sameContent:true};
  const pressed=[['keydown',hide,true,false],['click',hide,true,null]];
  const repeated=[...pressed,['keydown',show,true,true],['keydown',show,true,true]];
  const released=[...repeated,['keyup',show,true,false]];
  const fresh=[...released,['keydown',show,true,false],['click',show,true,null],['keyup',hide,true,false]];
  const observed=async()=>{
    const state=await measure();
    if(state)receipt.heldMenu={events:state.menuEvents,focus:state.focus,bar:state.bar,sameContent:state.sameContent};
    return state;
  };
  let held=false;
  await probe.evaluate(p=>p.traceMenu(true));
  try{
    held=true;
    await enter('down');
    await expect.poll(observed).toMatchObject({...closed,menuEvents:pressed});
    await enter('down',true);
    await enter('down',true);
    // The inverse button receives real repeats but neither a click nor a
    // keyup. A net-hidden result alone could have flipped twice.
    await expect.poll(observed).toMatchObject({...closed,menuEvents:repeated});
    await enter('up');
    held=false;
    await expect.poll(observed).toMatchObject({...closed,menuEvents:released});
    await enter('press');
    await expect.poll(observed).toMatchObject({...open,menuEvents:fresh});
  }finally{
    if(held)await enter('up').catch(()=>{});
    await probe.evaluate(p=>p.traceMenu(false)).catch(()=>{});
  }
}

async function checkCompactReport(app, win, {chatId,index}, info) {
  const owner = await app.browserWindow(win);
  const {ownerId, size} = await owner.evaluate(w => ({ownerId:w.id,size:w.getContentSize()}));
  const shellDock = () => win.evaluate(() => ({
    rail:document.getElementById('tabstrip').getBoundingClientRect().right,
    sidebar:document.getElementById('ai-sidebar').getBoundingClientRect().left,
    sidebarOpen:!document.getElementById('ai-sidebar').hidden,
  }));
  const dock = await shellDock();
  expect(dock.sidebarOpen).toBe(true);
  const prefs = await win.evaluate(() => window.dexerion.invoke('dex:ai-ui-get'));
  const width = compactReportWindowWidth(dock.rail, prefs.width);
  expect(width).toBeGreaterThan(650);
  expect(width).toBeLessThanOrEqual(1100);
  let probe, prior, failed;
  const measure = () => bounded('read the owned compact Report', () => probe.evaluate(p=>p.observe()), 7000);
  const input = name => bounded('trusted Report input: '+name, () => probe.evaluate((p,n)=>p.input(n),name),7000);
  const receipt = {};
  try {
    probe = await bounded('arm exact Report viewer', () => app.evaluateHandle(armCompactReport,{ownerId,chatId,index}),7000);
    prior = await measure();
    expect(prior?.sameContent).toBe(true);

    // Resize only the owned BrowserWindow; no view overrides or persistent
    // settings changes. Its existing visible rail and Dexi bound the reader.
    await owner.evaluate((w,s)=>w.setContentSize(...s),[width,size[1]]);
    await expect.poll(async () => {
      const [native, shell] = await Promise.all([measure(),shellDock()]);
      receipt.narrow = native && {bounds:native.bounds,width:native.width,rail:shell.rail,sidebar:shell.sidebar};
      return !!native && native.width>=300 && native.width<=320 && shell.sidebarOpen &&
        Math.abs(native.bounds.width-native.width)<=1 && Math.abs(native.bounds.x-shell.rail)<=2 &&
        Math.abs(native.bounds.x+native.bounds.width-shell.sidebar)<=2;
    }).toBe(true);
    await probe.evaluate(p=>p.activate());
    await expect.poll(async()=>{const state=await measure();return !!state?.focused && state.visible;}).toBe(true);
    await input('hidePreviewMenu');
    let hidden;
    await expect.poll(async()=>{hidden=await measure();return hidden;}).toMatchObject({bar:false,show:true,expanded:'false',shownExpanded:'false',
      focus:'showPreviewMenu',sameContent:true,showButton:{hit:true},
      events:[['click','hidePreviewMenu',true]]});
    expect(hidden.firstText).not.toBeNull();
    expect(hidden.showButton.box.bottom).toBeLessThanOrEqual(hidden.firstText.top+1);
    expect(hidden.firstText.bottom).toBeLessThanOrEqual(hidden.height+1);
    receipt.disclosure={show:hidden.showButton.box,firstText:hidden.firstText};

    await input('showPreviewMenu');
    await expect.poll(measure).toMatchObject({bar:true,show:false,expanded:'true',shownExpanded:'true',focus:'hidePreviewMenu',sameContent:true});
    await test.step('Held Enter leaves the inverse Report menu action for a fresh press',
      ()=>checkHeldReportMenu(app,probe,measure,receipt));
    const drawerOpen = async () => {
      await input('btnSearch');
      await expect.poll(async()=>{
        const s=await measure();
        return s?{inert:s.drawer.inert,hidden:s.drawer.hidden,focus:s.focus,hit:s.drawerClose.hit,
          settled:Math.abs(s.drawer.left)<=1}:null;
      }).toEqual({inert:false,hidden:'false',focus:'searchInput',hit:true,settled:true});
    };
    const drawerClosed = async () => {
      await expect.poll(measure).toMatchObject({drawer:{inert:true,hidden:'true'},focus:'btnSearch',sameContent:true});
    };
    await drawerOpen();
    await input('Escape');
    await drawerClosed();
    await drawerOpen();
    receipt.close=(await measure()).drawerClose.box;
    await input('closeSearch');
    await drawerClosed();
    const trustedEvents = [
      ['click','hidePreviewMenu',true],['click','showPreviewMenu',true],['click','btnSearch',true],
      ['keydown','searchInput',true],['click','btnSearch',true],['click','closeSearch',true],
    ];
    await expect.poll(async()=>(await measure())?.events).toEqual(trustedEvents);
    receipt.events=trustedEvents;
  } catch(error) {
    failed=error;
    throw error;
  } finally {
    try {
      await owner.evaluate((w,s)=>{ if (!w.isDestroyed()) w.setContentSize(...s); },size);
      if (probe && !failed) await expect.poll(measure).toMatchObject({bounds:prior.bounds,sameContent:true});
    } catch(error) {
      if (!failed) throw error;
      console.warn('Compact Report fixture restore also failed: '+error.message);
    } finally {
      if (probe) {
        await bounded('clean Report fixture listeners', () => probe.evaluate(p=>p.dispose()), 2000).catch(()=>{});
        await probe.dispose();
      }
      await owner.dispose();
      await info.attach('dedicated-compact-report', {body:JSON.stringify(receipt),contentType:'application/json'});
    }
  }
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
      const viewerUrl = await standaloneArtifactDom(app, 'location.href');
      expect(viewerUrl).toMatch(/^dexerion:\/\/artifact/);
      const chapterUrl = await test.step('Trusted page six reveals the selection without moving first-button focus',
        () => chooseClippedPageSix(app, win, viewerUrl));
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
      const report = await win.evaluate(async () => {
        const list = await window.dexerion.invoke('dex:ai-chats-list');
        for (const item of list) {
          const chat = await window.dexerion.invoke('dex:ai-chat-open', item.id);
          const index = (chat.messages || []).findIndex((m) => m && m.artifact && m.artifact.kind === 'report');
          if (index >= 0) {
            const chatId=item.id;
            const opened=await window.dexerion.invoke('dex:report-overlay-open', {chatId,index});
            return {opened,chatId,index};
          }
        }
        return {opened:false};
      });
      // dex:report-overlay-open resolves to a boolean (true once the preview
      // view exists), not an { ok } envelope like the overlay fullscreen IPC.
      expect(report.opened).toBe(true);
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
      await test.step('Dedicated compact Report keeps its title, menu and drawer reachable',
        () => checkCompactReport(app, win, report, test.info()));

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

// The standalone guide had a genuine horizontal-overflow regression. Arm an
// exact owned Chromium view at the observed 602px width without changing
// app CSS, and use one trusted digit rather than focusing the chosen button.
async function armStandalonePageSix({ BrowserWindow }, { ownerId, viewerUrl }) {
  const owner = BrowserWindow.fromId(ownerId);
  const url = new URL(viewerUrl);
  if (!owner || url.protocol !== 'dexerion:' || url.hostname !== 'artifact' || url.searchParams.has('overlay'))
    throw new Error('Expected the owned standalone artifact');
  const matches = owner.contentView.children.filter(view => view.getVisible() && view.webContents &&
    !view.webContents.isDestroyed() && view.webContents.getURL() === viewerUrl);
  if (matches.length !== 1) throw new Error('Expected one matching active standalone view');
  const view = matches[0], wc = view.webContents, original = view.getBounds(), frame = wc.mainFrame.frameToken;
  const current = () => !owner.isDestroyed() && owner.isVisible() && !wc.isDestroyed() && view.getVisible() &&
    owner.contentView.children.includes(view) && wc.getURL() === viewerUrl && wc.mainFrame.frameToken === frame;
  const probe = '__dexStandaloneDigitFixture';
  const state = () => wc.executeJavaScript('(() => {' +
    'const p=window.' + probe + ';if(!p)return null;' +
    'const strip=p.strip.getBoundingClientRect(), selected=p.last.getBoundingClientRect();' +
    'return {width:innerWidth,focus:document.activeElement===p.first,documentFocused:document.hasFocus(),' +
      'selectionFocused:document.activeElement===p.last,sameFrame:document.querySelector("iframe.dxa-frame")===p.frame,' +
      'stripSize:[p.strip.clientWidth,p.strip.scrollWidth],' +
      'visible:selected.left>=strip.left-1&&selected.right<=strip.right+1,' +
      'page:p.last.getAttribute("aria-current"),scrollLeft:p.strip.scrollLeft,' +
      'outer:[scrollX,scrollY,document.querySelector(".dxa-page-body")?.scrollTop||0],' +
      'count:p.strip.children.length,oneSet:document.querySelectorAll(".dxa-page-btn").length===p.strip.children.length,' +
      'events:p.events,chapterUrl:document.querySelector("iframe.dxa-frame").getAttribute("src")};})()');
  return {
    async arm() {
      if (!current()) throw new Error('The standalone page changed before preparation');
      owner.focus();
      wc.focus();
      view.setBounds({ ...original, width: 602 });
      if (!current()) throw new Error('The standalone page changed during preparation');
      await wc.executeJavaScript('(() => {' +
        'const strip=document.getElementById("sitePages"),first=strip?.firstElementChild,last=strip?.lastElementChild;' +
        'if(!first||!last||first===last)throw new Error("The page list is not mounted");' +
        'const controller=new AbortController(),events=[],frame=document.querySelector("iframe.dxa-frame");' +
        'window.' + probe + '={strip,first,last,controller,events,frame};' +
        'first.focus({preventScroll:true});strip.scrollLeft=0;' +
        'document.addEventListener("keydown",e=>{' +
          'if(e.key==="6")events.push({target:e.target===first,trusted:e.isTrusted,repeat:e.repeat});' +
        '},{capture:true,signal:controller.signal});})()');
    },
    observe: () => current() ? state() : null,
    async press() {
      const ready = current() && await state();
      if (!ready || ready.width !== 602 || !ready.focus || !ready.documentFocused || ready.visible)
        throw new Error('The expected clipped sixth button and focused first button were not observed');
      const attached = !wc.debugger.isAttached();
      if (attached) wc.debugger.attach('1.3');
      const key = { key: '6', code: 'Digit6', windowsVirtualKeyCode: 54, nativeVirtualKeyCode: 54 };
      try {
        if (!current()) throw new Error('The standalone page changed before number input');
        await wc.debugger.sendCommand('Input.dispatchKeyEvent', { ...key, type: 'keyDown', text: '6', unmodifiedText: '6' });
        if (!current()) throw new Error('The standalone page changed while releasing number input');
        await wc.debugger.sendCommand('Input.dispatchKeyEvent', { ...key, type: 'keyUp' });
      } finally {
        if (attached && !wc.isDestroyed() && wc.debugger.isAttached()) wc.debugger.detach();
      }
    },
    async resizeStrip(width, seedSelectionFocus = false) {
      if (!current() || ![602, 1182].includes(width)) throw new Error('Invalid standalone resize fixture');
      if (seedSelectionFocus) {
        const before = await state();
        if (!current() || !before.documentFocused || !before.visible || before.page !== 'page')
          throw new Error('No visible selected button before the resize');
        await wc.executeJavaScript('window.' + probe + '.last.focus({preventScroll:true})');
      }
      if (!current()) throw new Error('The standalone view changed while preparing the resize');
      view.setBounds({ ...original, width });
    },
    async dispose() {
      if (!current()) return;
      try { await wc.executeJavaScript('window.' + probe + '?.controller.abort();delete window.' + probe); }
      finally { if (current()) view.setBounds(original); }
    },
  };
}

async function chooseClippedPageSix(app, win, viewerUrl) {
  const owner = await app.browserWindow(win);
  const ownerId = await owner.evaluate(w => w.id);
  let probe;
  try {
    probe = await bounded('arm exact standalone page six', () => app.evaluateHandle(armStandalonePageSix, { ownerId, viewerUrl }), 7000);
    await bounded('prepare clipped page strip', () => probe.evaluate(p => p.arm()), 7000);
    const observe = () => bounded('read owned page strip', () => probe.evaluate(p => p.observe()), 7000);
    let before;
    await expect.poll(async () => {
      before = await observe();
      return before && { width: before.width, focus: before.focus, documentFocused: before.documentFocused,
        visible: before.visible, scrollLeft: before.scrollLeft, count: before.count, oneSet: before.oneSet };
    }).toEqual({ width: 602, focus: true, documentFocused: true, visible: false, scrollLeft: 0, count: 6, oneSet: true });
    await bounded('deliver one trusted digit to first page control', () => probe.evaluate(p => p.press()), 7000);
    let after;
    await expect.poll(async () => { after = await observe(); return after; }).toMatchObject({
      width: 602, focus: true, documentFocused: true, visible: true, page: 'page', outer: before.outer,
      count: 6, oneSet: true, events: [{ target: true, trusted: true, repeat: false }],
    });
    expect(after.scrollLeft).toBeGreaterThan(before.scrollLeft);
    await test.info().attach('site-selected-page-visible', {
      contentType: 'application/json', body: JSON.stringify({
        viewport: before.width, stripStart: before.scrollLeft, stripEnd: after.scrollLeft,
        documentScrollUnchanged: true, keptFirstButtonFocus: true, selected: after.page, events: after.events,
      }),
    });
    await test.step('The selected website page stays visible and focused after the strip shrinks', async () => {
      // This only seeds the initially selected control once. No menu toggle,
      // refocus or scroll adjustment is performed after the viewport shrinks.
      await bounded('widen owned standalone viewport', () => probe.evaluate(p => p.resizeStrip(1182, true)), 7000);
      const retained = { selectionFocused: true, documentFocused: true, visible: true, sameFrame: true,
        page: 'page', outer: before.outer, chapterUrl: after.chapterUrl, count: 6, oneSet: true };
      let wide, narrow;
      await expect.poll(async () => { wide = await observe(); return wide; })
        .toMatchObject({ ...retained, width: 1182, scrollLeft: 0 });
      await bounded('shrink owned standalone viewport', () => probe.evaluate(p => p.resizeStrip(602)), 7000);
      await expect.poll(async () => { narrow = await observe(); return narrow; })
        .toMatchObject({ ...retained, width: 602 });
      expect(narrow.stripSize[1]).toBeGreaterThan(narrow.stripSize[0]);
      expect(narrow.scrollLeft).toBeGreaterThan(wide.scrollLeft);
      await test.info().attach('site-selected-page-visible-after-resize', {
        contentType: 'application/json', body: JSON.stringify({ width: [wide.width, narrow.width],
          stripLeft: [wide.scrollLeft, narrow.scrollLeft], focused: narrow.selectionFocused,
          visible: narrow.visible, sameFrame: narrow.sameFrame, selected: narrow.page }),
      });
    });
    return after.chapterUrl;
  } finally {
    if (probe) {
      await bounded('restore standalone viewport', () => probe.evaluate(p => p.dispose()), 2500).catch(() => {});
      await probe.dispose().catch(() => {});
    }
    await owner.dispose();
  }
}

// Read only the exact fixture owner's attached preview, including the current
// generated-site frame. This never retargets an arbitrary panel or web page.
async function readOwnedNarrowPreview({ BrowserWindow }, { ownerId, kind, chatId, index, action, witness }) {
  const owner = BrowserWindow.fromId(ownerId);
  if (!owner || owner.isDestroyed() || !owner.isVisible()) return null;
  const views = owner.contentView.children.filter(view => {
    const wc = view.webContents;
    if (!view.getVisible() || !wc || wc.isDestroyed() || !wc.getURL().startsWith('dexerion://')) return false;
    const url = new URL(wc.getURL());
    return url.hostname === (kind === 'report' ? 'report' : 'artifact') &&
      url.searchParams.get('overlay') === '1' && !url.searchParams.has('edit') &&
      url.searchParams.get('chat') === chatId && url.searchParams.get('i') === String(index);
  });
  if (views.length !== 1) return null;
  const view = views[0], wc = view.webContents, frame = wc.mainFrame;
  const bounds = view.getBounds(), token = frame.frameToken, url = wc.getURL();
  const live = () => !owner.isDestroyed() && owner.isVisible() && !wc.isDestroyed() && view.getVisible() &&
    owner.contentView.children.includes(view) && wc.getURL() === url && wc.mainFrame.frameToken === token;
  const dom = await wc.executeJavaScript('(() => {' +
    'const report=' + (kind === 'report') + ', seed=' + (action === 'seed') + ';' +
    'const node=document.querySelector(report?"#wrap .dxa-report-title":"iframe.dxa-frame");' +
    'const input=document.getElementById("searchInput"), exit=document.getElementById("btnCloseOverlay");' +
    'if(!node||!exit||(report&&!input))return null;' +
    'if(report&&seed)input.value="Owned report search";' +
    'const r=exit.getBoundingClientRect(), x=(r.left+r.right)/2, y=(r.top+r.bottom)/2;' +
    'const hit=Boolean(r.width&&r.height&&r.left>=0&&r.right<=innerWidth+1&&r.top>=0&&r.bottom<=innerHeight+1&&' +
      'exit.contains(document.elementFromPoint(x,y))&&!exit.hidden&&!exit.disabled);' +
    'return {width:innerWidth,origin:performance.timeOrigin,focused:document.hasFocus(),' +
      'exit:hit,title:report?node.textContent:null, text:report?input.value:null,' +
      'served:report?null:node.getAttribute("src")};})()');
  if (!dom || !live()) return null;
  let served = null;
  if (kind === 'site') {
    if (!dom.served?.startsWith('dexsite://')) return null;
    const current = frame.frames.filter(child => child.url === dom.served);
    if (current.length !== 1) return null;
    const child = current[0], token = child.frameToken;
    const content = await child.executeJavaScript('(() => {' +
      'const output=document.getElementById("out");if(!output)return null;' +
      'if(' + (action === 'seed') + ')document.getElementById("ping").click();' +
      'return {origin:performance.timeOrigin,title:document.querySelector("h1")?.textContent,text:output.textContent};})()');
    if (!content || child.url !== dom.served || child.frameToken !== token) return null;
    served = { ...content, token, url: dom.served };
  }
  if (!live()) return null;
  const focused = wc.isFocused() && dom.focused;
  if (action === 'exit') {
    if (!focused || !dom.exit) throw new Error('Expected a focused, reachable preview Exit');
    // The renderer can be disposed before its click promise resolves. This is
    // the real Exit handler on the owned view, not a physical-pointer claim.
    void wc.executeJavaScript('document.getElementById("btnCloseOverlay").click()').catch(() => {});
  }
  if (action === 'escape') {
    if (!focused || !dom.exit || !owner.isFocused()) throw new Error('Resize did not focus the reachable preview');
    // Retain a trusted DOM receipt in the test process; the successful Escape
    // destroys this renderer. This does not focus the child or send an OS key.
    let received, crashed = false, timer;
    const trusted = new Promise(resolve => { received = resolve; });
    const consoleWitness = event => { if (event.message === witness) received(true); };
    const noticeCrash = () => { crashed = true; received(false); };
    wc.on('console-message', consoleWitness);
    wc.once('render-process-gone', noticeCrash);
    try {
      const armed = await frame.executeJavaScript('(() => {' +
        'if(!document.hasFocus()||document.visibilityState!=="visible")return false;' +
        'document.addEventListener("keydown",e=>{' +
          'if(e.key==="Escape"&&e.isTrusted&&!e.repeat&&!e.isComposing)console.info(' + JSON.stringify(witness) + ');' +
        '},{once:true,capture:true});return true;})()');
      if (!armed || !live() || !owner.isFocused() || !wc.isFocused())
        throw new Error('Owned preview lost natural focus before Escape');
      timer = setTimeout(() => received(false), 3500);
      wc.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
      if (live()) wc.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
      return { trusted: await trusted, crashed };
    } finally {
      clearTimeout(timer);
      if (!wc.isDestroyed()) {
        wc.removeListener('console-message', consoleWitness);
        wc.removeListener('render-process-gone', noticeCrash);
      }
    }
  }
  return { bounds, width: dom.width, exit: dom.exit, focused, id: wc.id, token, url,
    origin: dom.origin, title: dom.title, text: dom.text, served };
}

function isNarrowPreviewFixtureWarmup({ url, body }) {
  return url === '/v1/chat/completions' && typeof body?.model === 'string' && body.model.length > 0 &&
    isDeepStrictEqual(body, {
      model: body.model, stream: false, temperature: 0, max_tokens: 1,
      messages: [{ role: 'system', content: '' }, { role: 'user', content: 'hi' }],
    });
}

test('Report and Website previews survive the narrow Chat breakpoint and restore the same draft', async ({}, info) => {
  const mock = await startAiMock();
  let run, owner, originalSize;
  const receipt = {}, resizeFocus = {};
  try {
    run = await launchDexerion({ aiBase: mock.url, attempts: 2 });
    const { app, win } = run;
    owner = await app.browserWindow(win);
    const { ownerId, size } = await owner.evaluate(w => ({ ownerId: w.id, size: w.getContentSize() }));
    originalSize = size;
    const rpc = (channel, ...args) => win.evaluate(([name, values]) => window.dexerion.invoke(name, ...values), [channel, args]);
    const draft = 'Owned unsent Chat draft through preview resize.';
    const sidebar = win.locator('#ai-sidebar'), composer = sidebar.locator('#ai-input'), address = win.locator('#omnibox');
    const resize = (width) => owner.evaluate((w, width) => w.setContentSize(width, 640), width);
    const shell = () => win.evaluate(() => {
      const panel = document.getElementById('ai-sidebar'), box = panel.getBoundingClientRect();
      const rail = document.getElementById('tabstrip').getBoundingClientRect();
      return { width: innerWidth, rail: Math.round(rail.right), sidebar: Math.round(box.left),
        covered: panel.hasAttribute('data-artifact-preview-covered'), inert: panel.inert,
        open: !panel.hidden, visible: getComputedStyle(panel).visibility === 'visible',
        draft: document.getElementById('ai-input').value };
    });
    await resize(920);
    expect(await win.evaluate(() => window.DexSidebarRailSettings.apply({ railMode: 'compact', railAnimate: false }))).toBe(true);
    await expect(win.locator('#tabstrip')).toHaveClass(/rail-collapsed/);
    await rpc('dex:ai-key-set', 'nvapi-e2e-narrow-preview-fixture');
    await rpc('dex:ai-open');
    await expect(composer).toBeEditable();
    const { width: saved } = await rpc('dex:ai-ui-get');
    const chat = await rpc('dex:ai-chat-create', { title: 'Owned narrow preview fixtures' });
    for (const source of [REPORT_REPLY, SITE_REPLY]) {
      const artifact = JSON.parse(source.split('\n')[1]);
      await rpc('dex:ai-chat-append', { id: chat.id, message: { role: 'model', text: artifact.title, artifact } });
    }
    const messages = (await rpc('dex:ai-chat-open', chat.id)).messages;
    await composer.fill(draft);
    await expect.poll(async () => { const state = await shell();
      return state.width === 920 && state.open && state.visible && state.rail > 30 && state.rail < 90;
    }).toBe(true);
    const preset = await shell(), paired = compactReportWindowWidth(preset.rail, saved);

    for (const kind of ['report', 'site']) await test.step('Restore dock and Chat through narrow widths: ' + kind, async () => {
      const index = messages.findIndex(message => message.artifact?.kind === kind);
      expect(index).toBeGreaterThanOrEqual(0);
      const scope = { ownerId, kind, chatId: chat.id, index };
      const preview = (action, witness) => inMain(app, 'inspect owned ' + kind + ' preview', readOwnedNarrowPreview, { ...scope, action, witness });
      const entry = { chatId: chat.id, index };
      const show = () => rpc(kind === 'report' ? 'dex:report-overlay-open' : 'dex:site-overlay-open', entry);
      const measure = async (host, covered, expected) => {
        let result;
        await expect.poll(async () => {
          const [ui, pane] = await Promise.all([shell(), preview()]);
          result = { ui, pane };
          const target = covered ? ui.width : ui.sidebar;
          return ui.width === host && ui.open && ui.covered === covered && ui.inert === covered &&
            ui.visible === !covered && ui.draft === draft && !!pane?.exit &&
            Math.abs(pane.bounds.x - ui.rail) <= 2 &&
            Math.abs(pane.bounds.x + pane.bounds.width - target) <= 2 &&
            Math.abs(pane.width - pane.bounds.width) <= 1 &&
            (expected === undefined || Math.abs(pane.width - expected) <= 1);
        }).toBe(true);
        return result.pane;
      };
      await resize(920);
      expect(await show()).toBe(true);
      await measure(920, false);
      const before = await preview('seed');
      expect(kind === 'report' ? [before.title, before.text] : [before.served.title, before.served.text]).toEqual(
        kind === 'report' ? ['Preview Parity Report', 'Owned report search'] : ['Preview heading', 'Pong']);
      const identity = ({ id, token, url, origin, title, text, served }) => ({ id, token, url, origin, title, text, served });
      const checks = [];
      for (const [host, covered, pixels] of [[paired, false, 314], [651, true], [650, true], [520, true], [920, false]]) {
        if (host === 920) { await address.focus(); await expect(address).toBeFocused(); }
        await resize(host);
        const after = await measure(host, covered, pixels);
        expect(identity(after)).toEqual(identity(before));
        if (host === 920) await expect(address).toBeFocused();
        checks.push({ host, width: after.width, covered, sameDocument: true, reachableExit: true });
      }
      await rpc(kind === 'report' ? 'dex:report-overlay-close' : 'dex:site-overlay-close');
      await expect.poll(() => preview()).toBeNull();

      await resize(520);
      await expect(sidebar).toBeVisible();
      await composer.focus();
      await expect(composer).toBeFocused();
      expect(await show()).toBe(true);
      await measure(520, true);
      await expect.poll(async () => (await preview())?.focused).toBe(true);
      await preview('exit');
      await expect.poll(() => preview()).toBeNull();
      await expect(sidebar).toBeVisible();
      await expect(composer).toHaveValue(draft);
      await expect(composer).toBeFocused();
      receipt[kind] = { checks, openedNarrow: true, returnedDraft: true };
      await test.step('Only newly covered Chat hands keyboard focus to the ' + kind + ' preview', async () => {
        await resize(1200);
        expect(await show()).toBe(true);
        await measure(1200, false);
        const original = await preview('seed');
        await address.focus();
        await expect(address).toBeFocused();
        await resize(520);
        await measure(520, true);
        await expect(address).toBeFocused();
        await resize(1200);
        await measure(1200, false);

        // Establish the real wide composer focus only before the shrink.
        await composer.focus();
        expect(await composer.evaluate(input => document.hasFocus() && document.activeElement === input)).toBe(true);
        await resize(520);
        const narrow = await measure(520, true);
        expect(identity(narrow)).toEqual(identity(original));
        await expect.poll(async () => (await preview())?.focused).toBe(true);
        const result = await preview('escape', 'narrow-resize-escape-fixture-' + randomUUID());
        expect(result).toEqual({ trusted: true, crashed: false });
        await expect.poll(() => preview()).toBeNull();
        await expect(sidebar).toBeVisible();
        await expect(composer).toBeFocused();
        await expect(composer).toHaveValue(draft);
        resizeFocus[kind] = { host: [1200, 520], keptAddressFocus: true, naturalPreviewFocus: true,
          sameDocument: true, trustedEscape: true, restoredComposer: true, retainedDraft: true, input: 'Electron child view' };
      });
    });
    // Configuring and opening the sidebar can prewarm the loopback model.
    // The exact one-token "hi" POST contains no Chat or preview content.
    expect(mock.requests.filter(request => !isNarrowPreviewFixtureWarmup(request))).toEqual([]);
    await info.attach('narrow-artifact-dock-and-chat', { contentType: 'application/json', body: JSON.stringify(receipt) });
    await info.attach('narrow-artifact-resize-focus', { contentType: 'application/json', body: JSON.stringify(resizeFocus) });
  } finally {
    try {
      if (owner && originalSize) await owner.evaluate((w, size) => w.setContentSize(...size), originalSize).catch(() => {});
      if (owner) await owner.dispose().catch(() => {});
      if (run) await run.app.close().catch(() => {});
    } finally { await mock.close(); }
  }
});

// Main-process observations do not execute script in a covered renderer.
// On a stacked preview its script may not run until the front view closes.
async function ownedStackState({ BrowserWindow, Menu, webContents }, { ownerId, chatId, indices, action, closedId }) {
  const owner = BrowserWindow.fromId(ownerId);
  if (!owner || owner.isDestroyed() || !owner.isVisible() || owner.isMinimized()) return null;
  const shell = owner.webContents, children = owner.contentView.children;
  const visible = children.filter(v => v.getVisible() && v.webContents && !v.webContents.isDestroyed() &&
    v.getBounds().width > 0 && v.getBounds().height > 0);
  const exact = Object.fromEntries(['report', 'site'].map(kind => {
    const matching = visible.filter(v => {
      const raw = v.webContents.getURL();
      if (!raw.startsWith('dexerion://')) return false;
      const url = new URL(raw);
      return url.hostname === (kind === 'report' ? 'report' : 'artifact') &&
        url.searchParams.get('overlay') === '1' && !url.searchParams.has('edit') &&
        url.searchParams.get('chat') === chatId && url.searchParams.get('i') === String(indices[kind]);
    });
    return [kind, matching.length === 1 ? matching[0] : null];
  }));
  const foreground = () => !owner.isDestroyed() && owner.isVisible() && !owner.isMinimized() &&
    owner.isFocused() && BrowserWindow.getFocusedWindow() === owner;
  const focusOwner = () => {
    if (!foreground()) return null;
    const focused = [...new Set([shell, ...visible.map(v => v.webContents)])].filter(wc => wc.isFocused());
    return focused.length === 1 && focused[0] === webContents.getFocusedWebContents() ? focused[0] : null;
  };
  if (action === 'address-menu') {
    if (!foreground() || !exact.report || !exact.site) return false;
    const item = Menu.getApplicationMenu()?.items.flatMap(group => group.submenu?.items || [])
      .find(entry => entry.label === 'Focus address bar');
    if (!item?.enabled || !/^(?:CmdOrCtrl|CommandOrControl)\+L$/i.test(item.accelerator || '')) return false;
    item.click({triggeredByAccelerator:true}, owner, focusOwner() || shell);
    return true;
  }
  if (action === 'address-end') {
    if (focusOwner() !== shell) return false;
    shell.sendInputEvent({type:'keyDown',keyCode:'End'});
    shell.sendInputEvent({type:'keyUp',keyCode:'End'});
    return true;
  }
  const record = v => v && ({id:v.webContents.id, token:v.webContents.mainFrame.frameToken,
    url:v.webContents.getURL(), bounds:v.getBounds()});
  const current = focusOwner(), past = Number.isInteger(closedId) ? webContents.fromId(closedId) : null;
  return { report:record(exact.report), site:record(exact.site),
    destroyed:Number.isInteger(closedId) && (!past || past.isDestroyed()),
    front:exact.site && children.indexOf(exact.site)>children.indexOf(exact.report) ? 'site' : exact.report ? 'report' : null,
    owner:!current ? 'unattested' : current===shell ? 'shell' : current===exact.site?.webContents ? 'site' :
      current===exact.report?.webContents ? 'report' : 'other' };
}

test('Closing a focused stacked preview keeps the exposed preview keyboard-accessible', async ({}, info) => {
  const mock = await startAiMock();
  const checks = [];
  let run, owner;
  try {
    run = await launchDexerion({ aiBase: mock.url, attempts: 2, chromiumSandbox: true });
    const { app, win } = run;
    owner = await app.browserWindow(win);
    const ownerId = await owner.evaluate(w => w.id);
    const rpc = (channel, ...args) => win.evaluate(([name, values]) => window.dexerion.invoke(name, ...values), [channel, args]);
    const resize = width => owner.evaluate((w, width) => w.setContentSize(width, 640), width);
    const sidebar = win.locator('#ai-sidebar'), composer = sidebar.locator('#ai-input');
    const draft = 'Unsent draft across stacked previews.';
    const shell = () => win.evaluate(() => {
      const panel = document.getElementById('ai-sidebar'), input = document.getElementById('ai-input');
      const address = document.getElementById('omnibox');
      const rail = document.getElementById('tabstrip').getBoundingClientRect();
      return { width: innerWidth, rail: Math.round(rail.right), covered: panel.hasAttribute('data-artifact-preview-covered'),
        inert: panel.inert, composerFocus: document.hasFocus() && document.activeElement === input,
        addressFocus: document.hasFocus() && document.activeElement === address, draft: input.value };
    });
    await resize(1200);
    expect(await win.evaluate(() => window.DexSidebarRailSettings.apply({ railMode: 'compact', railAnimate: false }))).toBe(true);
    await expect(win.locator('#tabstrip')).toHaveClass(/rail-collapsed/);
    await rpc('dex:ai-key-set', 'nvapi-e2e-stacked-preview-fixture');
    await rpc('dex:ai-open');
    await expect(composer).toBeEditable();
    const chat = await rpc('dex:ai-chat-create', { title: 'Owned stacked preview fixtures' });
    for (const source of [REPORT_REPLY, SITE_REPLY]) {
      const artifact = JSON.parse(source.split('\n')[1]);
      await rpc('dex:ai-chat-append', { id: chat.id, message: { role: 'model', text: artifact.title, artifact } });
    }
    const messages = (await rpc('dex:ai-chat-open', chat.id)).messages;
    const indices = Object.fromEntries(['report', 'site'].map(kind => [kind, messages.findIndex(m => m.artifact?.kind === kind)]));
    expect(Object.values(indices).every(index => index >= 0)).toBe(true);
    const preview = (kind, phase, action, witness) => inMain(app, phase + ': owned ' + kind, readOwnedNarrowPreview,
      { ownerId, kind, chatId: chat.id, index: indices[kind], action, witness });
    const native = (phase, action, closedId) => inMain(app, phase + ': native stack', ownedStackState,
      { ownerId, chatId: chat.id, indices, action, closedId });
    const show = kind => rpc(`dex:${kind}-overlay-open`, { chatId: chat.id, index: indices[kind] });
    const close = kind => rpc(`dex:${kind}-overlay-close`);
    const escape = kind => preview(kind, 'trusted Escape', 'escape', 'stacked-preview-escape-' + randomUUID());
    const keep = ({ id, token, url, origin, title, text, served }) => ({ id, token, url, origin, title, text, served });
    const nativeIdentity = ({id,token,url}) => ({id,token,url});
    const openBoth = async (order, seed) => {
      await resize(1200);
      await expect.poll(shell).toMatchObject({ width: 1200, covered: false, inert: false });
      const initial = {};
      for (const kind of order) {
        expect(await show(kind)).toBe(true);
        if (seed) {
          // Sample/seed the view just opened, before another preview covers it.
          let pane;
          await expect.poll(async () => {
            pane = await preview(kind, 'seed newly opened preview', 'seed');
            return pane?.exit && (kind === 'site' ? pane.served?.text === 'Pong' : pane.text === 'Owned report search');
          }).toBe(true);
          initial[kind] = keep(pane);
        } else await expect.poll(async () => !!(await native('open for Address control'))?.[kind]).toBe(true);
      }
      return initial;
    };
    await composer.fill(draft);
    for (const order of [['report', 'site'], ['site', 'report']]) for (const width of [650, 520]) {
      await test.step(`Transfer from Website to Report at ${width}px, opened ${order.join(' first, then ')}`, async () => {
        const {report,site} = await openBoth(order, true);
        // Acquire the shell through a real native command before activating
        // its composer; DOM focus alone can be emulated by Playwright.
        expect(await native('activate shell before focusing Chat', 'address-menu')).toBe(true);
        await expect.poll(shell).toMatchObject({ addressFocus: true });
        await composer.focus();
        await expect.poll(shell).toMatchObject({ composerFocus: true, draft });
        await expect.poll(() => native('Chat owns before shrink')).toMatchObject({owner:'shell'});
        await resize(width);
        await expect.poll(shell).toMatchObject({ width, covered: true, inert: true, composerFocus: false, draft });
        const {rail} = await shell();
        await expect.poll(async () => {
          const stack = await native('both previews after shrink');
          if (!stack?.report || !stack.site) return null;
          const fills = pane => Math.abs(pane.bounds.x - rail) <= 2 &&
            Math.abs(pane.bounds.x + pane.bounds.width - width) <= 2;
          return {front:stack.front, owner:stack.owner, report:nativeIdentity(stack.report), site:nativeIdentity(stack.site),
            bothFill:fills(stack.report) && fills(stack.site)};
        }).toEqual({front:'site', owner:'site', report:nativeIdentity(report), site:nativeIdentity(site), bothFill:true});
        const top = await preview('site', 'Website before the first Escape');
        expect(top?.exit && top.focused && Math.abs(top.width - top.bounds.width) <= 1).toBe(true);
        expect(keep(top)).toEqual(site);
        // Both Escapes go to app-selected owners. The Report was not queried
        // or focused by the harness while it was underneath the Website.
        expect(await escape('site')).toEqual({ trusted: true, crashed: false });
        await expect.poll(() => native('after first Escape', null, site.id)).toMatchObject({
          site:null, report:nativeIdentity(report), front:'report', owner:'report', destroyed:true });
        await expect.poll(async () => {
          const pane = await preview('report', 'exposed Report after first Escape');
          return pane && { focus: pane.focused, exit: pane.exit, sameDocument: isDeepStrictEqual(keep(pane), report) };
        }).toEqual({ focus: true, exit: true, sameDocument: true });
        await expect.poll(shell).toMatchObject({ width, covered: true, inert: true, composerFocus: false, draft });
        expect(await escape('report')).toEqual({ trusted: true, crashed: false });
        await expect.poll(() => native('after second Escape', null, report.id)).toMatchObject({
          site:null, report:null, owner:'shell', destroyed:true });
        await expect.poll(shell).toMatchObject({ width, covered: false, inert: false, composerFocus: true, draft });
        checks.push({ order, width, sameWebsiteBeforeClose: true, sameReportAfterHandoff: true,
          trustedEscapeInBoth: true, chatCoveredBetweenCloses: true, composerRestored: true });
      });
    }
    await test.step('Closing an unfocused compact preview does not steal Address focus', async () => {
      await openBoth(['report', 'site'], false);
      // Use the registered address command, not a Playwright caret that
      // could leave the Website as the real Electron keyboard owner.
      expect(await native('enter Address via registered accelerator', 'address-menu')).toBe(true);
      await expect.poll(() => native('Address owns before resize')).toMatchObject({owner:'shell'});
      await expect.poll(shell).toMatchObject({ addressFocus: true });
      await resize(520);
      await expect.poll(shell).toMatchObject({ width: 520, covered: true, inert: true, addressFocus: true, draft });
      let before;
      await expect.poll(async () => {
        before = await native('Address owns before closing Website');
        return before?.report && before.site ? {owner:before.owner,front:before.front} : null;
      }).toEqual({owner:'shell',front:'site'});
      expect(await close('site')).toBe(true);
      await expect.poll(() => native('Address owns after closing Website', null, before.site.id)).toMatchObject({
        site:null,report:nativeIdentity(before.report),owner:'shell',front:'report',destroyed:true });
      await expect.poll(shell).toMatchObject({ covered: true, inert: true, addressFocus: true, draft });
      expect(await close('report')).toBe(true);
      await expect.poll(() => native('Address owns after closing Report', null, before.report.id)).toMatchObject({
        site:null,report:null,owner:'shell',destroyed:true });
      await expect.poll(shell).toMatchObject({ covered: false, inert: false, addressFocus: true, draft });
      const witness = await win.evaluateHandle(() => {
        const field = document.getElementById('omnibox');
        const hits = [];
        field.addEventListener('keydown', event => hits.push([event.key, event.isTrusted]), {once:true});
        return hits;
      });
      try {
        expect(await native('Address key without refocus', 'address-end')).toBe(true);
        await expect.poll(() => witness.jsonValue()).toEqual([['End',true]]);
      } finally { await witness.dispose(); }
      checks.push({ width: 520, unfocusedClosesPreserveAddressFocus: true });
    });
    expect(mock.requests.filter(request => !isNarrowPreviewFixtureWarmup(request))).toEqual([]);
  } finally {
    try {
      if (owner) await owner.dispose().catch(() => {});
      if (run) await run.app.close().catch(() => {});
    } finally {
      await mock.close();
      await info.attach('stacked-compact-preview-keyboard', { contentType: 'application/json', body: JSON.stringify(checks) });
    }
  }
});

// Do not use Electron sendInputEvent on the iframe: it can target the
// outer WebContents widget. Chromium's top-page Input domain follows its
// focused renderer; sample it before input, then require actual DOM receipts.
async function ownedEscapeLayers({ BrowserWindow, webContents }, { ownerId, which, expected, step, witness, surface }) {
  const owner = BrowserWindow.fromId(ownerId);
  if (!owner || owner.isDestroyed() || !owner.isVisible() || owner.isMinimized() ||
      !owner.isFocused() || BrowserWindow.getFocusedWindow() !== owner) return null;
  const shell = owner.webContents;
  const visible = owner.contentView.children.filter(view => view.getVisible() &&
    view.getBounds().width > 0 && view.getBounds().height > 0 && view.webContents && !view.webContents.isDestroyed());
  const wc = which === 'shell' ? shell : visible.find(view => view.webContents.id === expected.id)?.webContents;
  if (!wc || (which !== 'shell' && (wc.getURL() !== expected.url || wc.mainFrame.frameToken !== expected.token))) return null;
  const owns = () => {
    if (owner.isDestroyed() || wc.isDestroyed() || !owner.isFocused() || BrowserWindow.getFocusedWindow() !== owner) return false;
    const xs = owner.contentView.children.filter(view => view.getVisible() && view.getBounds().width > 0 &&
      view.getBounds().height > 0 && view.webContents && !view.webContents.isDestroyed());
    if (which !== 'shell' && !xs.some(view => view.webContents === wc)) return false;
    const focused = [...new Set([shell, ...xs.map(v => v.webContents)])].filter(w => !w.isDestroyed() && w.isFocused());
    return focused.length === 1 && focused[0] === wc && webContents.getFocusedWebContents() === wc;
  };
  let frame = wc.mainFrame;
  if (which === 'site') {
    const url = await frame.executeJavaScript('document.querySelector("iframe.dxa-frame")?.getAttribute("src") || ""');
    if (!url.startsWith('dexsite://') || wc.isDestroyed()) return null;
    const frames = frame.frames.filter(f => f.url === url);
    if (frames.length !== 1) return null;
    frame = frames[0];
  }
  const frameToken = frame.frameToken, frameProcess = frame.processId, url = frame.url;
  const focusedFrame = () => which !== 'site' || (wc.focusedFrame?.frameToken === frameToken &&
    wc.focusedFrame?.processId === frameProcess && frame.url === url);
  if (which === 'site' && (step === 'surface-arm' || step === 'surface-sample')) {
    const data = await frame.executeJavaScript(`window.__dexOwnedTopLayerFixture?.[
      ${JSON.stringify(step === 'surface-arm' ? 'focusOpener' : 'state')}](${JSON.stringify(surface)}) ?? null`);
    return step === 'surface-arm' ? data : data && { ...data, owns:owns() && focusedFrame(), frameToken, url };
  }
  if (step === 'arm' || step === 'arm-report-find') {
    return frame.executeJavaScript(`(() => {
      const which=${JSON.stringify(which)},find=${step === 'arm-report-find'}, events=[];
      const input = document.getElementById(which==='site'?'owned-modal-draft':which==='report'?'searchInput':'ai-input');
      const modal = document.getElementById('owned-site-modal'), opener = document.getElementById('open-owned-modal');
      if (!input || (which==='site' && (!opener || !modal)) ||
          (which==='report' && !document.querySelector('#wrap h1.dxa-report-title'))) return false;
      window.__dexEscapeRegression = {input,modal,events};
      window.addEventListener('keydown', e => {
        if (['Escape','Enter','q'].includes(e.key) && events.length < 40)
          events.push(['key',e.key,e.isTrusted,e.repeat,e.target?.id||'']);
      },true);
      if (modal) {
        modal.addEventListener('cancel', e => events.push(['cancel',e.isTrusted]));
        modal.addEventListener('close', e => events.push(['close',e.isTrusted]));
        input.addEventListener('input', e => events.push(['input',e.isTrusted,input.value]));
        opener.focus({preventScroll:true});
      }
      if (find) document.getElementById('btnSearch').click();
      return true;
    })()`);
  }
  if (step === 'sample') {
    const dom = await frame.executeJavaScript(`(() => {
      const p=window.__dexEscapeRegression;
      if (!p?.input.isConnected || (p.modal && !p.modal.isConnected)) return null;
      return {origin:performance.timeOrigin,value:p.input.value,active:document.activeElement?.id||'',
        visible:document.visibilityState==='visible',events:p.events,
        modal:p.modal?.matches('dialog:modal')??null,
        find:document.getElementById('panelSearch')?.getAttribute('aria-hidden')??null,
        chatHidden:document.getElementById('ai-sidebar')?.hidden??null};
    })()`);
    return dom && { ...dom, frameToken, url, owns:owns() && focusedFrame() };
  }
  const actions = { enter:['keyDown','Enter',13,false,'\r'], text:['keyDown','q',81,false,'q'],
    down:['keyDown','Escape',27,false], close:['keyDown','Escape',27,false],
    repeat:['keyDown','Escape',27,true], up:['keyUp','Escape',27,false] };
  const a = actions[step];
  if (!a || !owns() || !focusedFrame()) return false;
  const attach = !wc.debugger.isAttached();
  if (attach) wc.debugger.attach('1.3');
  const [type,key,keyCode,autoRepeat,text] = a;
  const input = {type,key,code:key==='q'?'KeyQ':key,windowsVirtualKeyCode:keyCode,nativeVirtualKeyCode:keyCode,autoRepeat,
    ...(text === undefined ? {} : {text,unmodifiedText:text})};
  let timer, consoleWitness, trusted;
  try {
    if (step === 'close') {
      if (!/^[0-9a-f-]{36}$/.test(witness || '')) return false;
      trusted = new Promise(resolve => {
        consoleWitness = event => { if (event.message === witness) resolve(true); };
        wc.on('console-message', consoleWitness);
        timer = setTimeout(() => resolve(false), 3500);
      });
      await frame.executeJavaScript(`(() => {
        window.addEventListener('keydown', e => {
          if (e.key === 'Escape' && e.isTrusted && !e.repeat) console.info(${JSON.stringify(witness)});
        }, { once:true, capture:true });
      })()`);
    }
    if (!owns() || !focusedFrame()) return false;
    await wc.debugger.sendCommand('Input.dispatchKeyEvent', input).catch(err => {
      // A legitimate close can destroy the debugger's target before its
      // response. Every destructive first-down is followed by a check of
      // that exact lifetime and observed next focus; never retry the event.
      if (step !== 'close' || !wc.isDestroyed()) throw err;
    });
    if (text !== undefined && !wc.isDestroyed() && owns() && focusedFrame()) {
      const {text,unmodifiedText,...rest} = input;
      await wc.debugger.sendCommand('Input.dispatchKeyEvent', {...rest,type:'keyUp'});
    }
    return trusted ? await trusted : true;
  } finally {
    clearTimeout(timer);
    if (consoleWitness && !wc.isDestroyed()) wc.removeListener('console-message',consoleWitness);
    if (attach && !wc.isDestroyed() && wc.debugger.isAttached()) wc.debugger.detach();
  }
}

test('native Website dialog and held Escape preserve the next preview and unsent input', async ({}, info) => {
  const mock = await startAiMock();
  let run, owner;
  const results = {};
  try {
    run = await launchDexerion({ aiBase:mock.url, attempts:2, chromiumSandbox:true });
    const {app,win} = run;
    owner = await app.browserWindow(win);
    const ownerId = await owner.evaluate(w => { w.setContentSize(1200,640); return w.id; });
    const composer = win.locator('#ai-input'), draft = 'Unsent Chat draft through Escape layers';
    const rpc = (channel,...args) => win.evaluate(([name,values])=>window.dexerion.invoke(name,...values),[channel,args]);
    expect(await win.evaluate(()=>window.DexSidebarRailSettings.apply({railMode:'compact',railAnimate:false}))).toBe(true);
    await expect(win.locator('#tabstrip')).toHaveClass(/rail-collapsed/);
    await rpc('dex:ai-key-set','nvapi-e2e-escape-layer-fixture');
    await rpc('dex:ai-open');
    await expect(composer).toBeEditable();
    const chat = await rpc('dex:ai-chat-create',{title:'Owned Escape layers'});
    const dialogSite = { kind:'site',title:'Owned Escape dialog',files:[{path:'index.html',content:
      '<!doctype html><html><head><title>Owned Escape dialog</title></head><body>' +
      '<button id="open-owned-modal">Open form</button><dialog id="owned-site-modal">' +
      '<label>Draft<input id="owned-modal-draft" autofocus></label></dialog>' +
      '<script>document.getElementById("open-owned-modal").onclick=()=>document.getElementById("owned-site-modal").showModal();</script></body></html>' }] };
    const reportArtifact = JSON.parse(REPORT_REPLY.split('\n')[1]);
    for (const artifact of [reportArtifact,dialogSite]) await rpc('dex:ai-chat-append',{
      id:chat.id,message:{role:'model',text:artifact.title,artifact}
    });
    const messages = (await rpc('dex:ai-chat-open',chat.id)).messages;
    const indices = Object.fromEntries(['report','site'].map(kind=>[kind,messages.findIndex(m=>m.artifact?.kind===kind)]));
    expect(Object.values(indices).every(index=>index>=0)).toBe(true);
    const stack = (phase,action,closedId)=>inMain(app,phase,ownedStackState,{ownerId,chatId:chat.id,indices,action,closedId});
    const ids = {};
    const route = (which,step)=>inMain(app,which+' Escape layer: '+step,ownedEscapeLayers,{ownerId,which,expected:ids[which],step,witness:step==='close'?randomUUID():null});
    const sample = which=>route(which,'sample');
    const fire = async (which,step)=>expect(await route(which,step)).toBe(true);
    const sameFrame = ({origin,frameToken,url})=>({origin,frameToken,url});
    const observeKeys = value=>value?.events?.filter(x=>x[0]==='key'&&x[1]==='Escape')??[];
    for (const which of ['report','site']) {
      expect(await rpc(`dex:${which}-overlay-open`,{chatId:chat.id,index:indices[which]})).toBe(true);
      await expect.poll(async()=>{ ids[which]=(await stack('locate owned '+which))?.[which]; return !!ids[which]; }).toBe(true);
      if (which==='report') {
        await expect.poll(()=>route('report','arm-report-find')).toBe(true);
        await expect.poll(sample.bind(null,'report')).toMatchObject({find:'false'});
      }
    }
    expect(await stack('activate shell for Chat prior to shrink','address-menu')).toBe(true);
    await expect(win.locator('#omnibox')).toBeFocused();
    await composer.fill(draft);
    await composer.focus();
    await expect.poll(()=>stack('Chat owns keys before shrink')).toMatchObject({owner:'shell'});
    expect(await route('shell','arm')).toBe(true);
    await owner.evaluate(w=>w.setContentSize(520,640));
    await expect.poll(()=>win.evaluate(()=>{
      const panel=document.getElementById('ai-sidebar');
      return {width:innerWidth,covered:panel.hasAttribute('data-artifact-preview-covered'),inert:panel.inert};
    })).toEqual({width:520,covered:true,inert:true});
    await expect.poll(()=>stack('Website owns keys with Chat covered')).toMatchObject({owner:'site',front:'site'});
    await expect.poll(async()=>{
      const ready=await viewDom(app,'site','Boolean(document.getElementById("open-owned-modal"))',true);
      return ready===true;
    }).toBe(true);
    expect(await route('site','arm')).toBe(true);
    await expect.poll(sample.bind(null,'site')).toMatchObject({modal:false,active:'open-owned-modal',owns:true,visible:true});
    await test.step('Native modal consumes a trusted Escape without replacing Website or its draft',async()=>{
      await fire('site','enter');
      await expect.poll(sample.bind(null,'site')).toMatchObject({modal:true,active:'owned-modal-draft',owns:true});
      await fire('site','text');
      await expect.poll(sample.bind(null,'site')).toMatchObject({value:'q',events:expect.arrayContaining([['input',true,'q']])});
      const before=await sample('site');
      await fire('site','down');
      await expect.poll(sample.bind(null,'site')).toMatchObject({...sameFrame(before),modal:false,owns:true,active:'open-owned-modal',value:'q',
        events:expect.arrayContaining([['key','Escape',true,false,'owned-modal-draft'],['cancel',true],['close',true]])});
      await fire('site','repeat');
      await fire('site','up');
      await expect.poll(async()=>observeKeys(await sample('site')).map(x=>x.slice(0,4))).toEqual([
        ['key','Escape',true,false],['key','Escape',true,true]]);
      await expect.poll(()=>stack('still same Website after modal and repeat')).toMatchObject({site:{id:ids.site.id,token:ids.site.token,url:ids.site.url},front:'site',owner:'site'});
      await fire('site','enter');
      await expect.poll(sample.bind(null,'site')).toMatchObject({...sameFrame(before),modal:true,owns:true,
        active:'owned-modal-draft',value:'q'});
      await fire('site','down');
      await fire('site','up');
      await expect.poll(sample.bind(null,'site')).toMatchObject({...sameFrame(before),modal:false,owns:true,
        active:'open-owned-modal',value:'q'});
      results.modal={trustedCancel:true,sameServedFrame:true,draftRetainedAfterReopening:true,repeatObserved:true};
    });
    await test.step('Held Escape does not consume Report, its Find drawer or restored Chat',async()=>{
      await fire('site','close');
      await expect.poll(()=>stack('separate Website Escape reveals Report',null,ids.site.id)).toMatchObject({
        report:expect.objectContaining({id:ids.report.id,token:ids.report.token}),site:null,owner:'report',destroyed:true
      });
      await expect.poll(sample.bind(null,'report')).toMatchObject({find:'false',owns:true});
      await fire('report','repeat');
      await fire('report','up');
      await expect.poll(sample.bind(null,'report')).toMatchObject({find:'false',owns:true,
        events:expect.arrayContaining([expect.arrayContaining(['key','Escape',true])])});
      expect(observeKeys(await sample('report')).map(x=>x.slice(0,4))).toEqual([['key','Escape',true,true]]);
      await fire('report','down');
      await expect.poll(sample.bind(null,'report')).toMatchObject({find:'true',owns:true});
      await fire('report','repeat');
      await fire('report','up');
      await expect.poll(async()=>observeKeys(await sample('report')).map(x=>x.slice(0,4))).toEqual([
        ['key','Escape',true,true],['key','Escape',true,false],['key','Escape',true,true]]);
      await fire('report','close');
      await expect.poll(()=>stack('separate Report Escape reveals Chat',null,ids.report.id)).toMatchObject({
        report:null,site:null,owner:'shell',destroyed:true
      });
      await expect.poll(sample.bind(null,'shell')).toMatchObject({chatHidden:false,owns:true,active:'ai-input',value:draft});
      await fire('shell','repeat');
      await fire('shell','up');
      await expect.poll(sample.bind(null,'shell')).toMatchObject({chatHidden:false,owns:true,active:'ai-input',value:draft,
        events:expect.arrayContaining([['key','Escape',true,true,'ai-input']])});
      await fire('shell','down');
      await expect.poll(sample.bind(null,'shell')).toMatchObject({chatHidden:true,value:draft});
      await fire('shell','up');
      results.repeat={trustedRepeatsAcrossNativeHandoffs:true,findRemainedOpenOnRepeat:true,chatDraftRetained:true,
        freshPressesCloseExactlyOneLayer:true};
    });
    expect(mock.requests.filter(request=>!isNarrowPreviewFixtureWarmup(request))).toEqual([]);
  } finally {
    try {
      if (owner) await owner.dispose().catch(()=>{});
      if (run) await run.app.close().catch(()=>{});
    } finally {
      await mock.close();
      await info.attach('website-native-dialog-held-escape',{contentType:'application/json',body:JSON.stringify(results)});
    }
  }
});

test('Website Escape retains drafts for native popovers and closed shadow dialog controls', async ({}, info) => {
  const mock=await startAiMock();
  let run,owner;
  const checks=[];
  const html=`<!doctype html><html><head><title>Owned native controls</title></head><body>
    <main><button id="plain">Ordinary Website control</button><label>Sibling draft<input id="sibling"></label>
    <button id="popover-opener">Open popover</button>
    <button id="closed-opener">Open closed shadow dialog</button>
    <button id="delegated-opener">Open delegated closed shadow dialog</button>
    <div id="closed-host"></div><div id="delegated-host"></div></main>
    <script>
    (()=>{
      const fixtures={}, plain=document.getElementById('plain'), sibling=document.getElementById('sibling');
      sibling.addEventListener('input', e => { sibling.lastEditTrusted=e.isTrusted; });
      for (const kind of ['popover','closed','delegated']) {
        const host=kind==='popover'?null:document.getElementById(kind+'-host');
        const parent=host?host.attachShadow({mode:'closed',delegatesFocus:kind==='delegated'}):document.querySelector('main');
        const external=document.getElementById(kind+'-opener');
        const trigger=host?document.createElement('button'):external;
        if(host){trigger.textContent=external.textContent;external.remove();parent.append(trigger);}
        const layer=document.createElement(host?'dialog':'div');
        if(!host)layer.setAttribute('popover','auto');
        const input=document.createElement('input');
        input.setAttribute('aria-label','Draft for '+kind);
        input.autofocus=true;
        layer.append(input);parent.append(layer);
        let keys=[], inputs=[];
        input.addEventListener('keydown',e=>{if(e.key==='Escape')keys.push([e.isTrusted,e.repeat]);});
        input.addEventListener('input',e=>inputs.push([e.isTrusted,input.value]));
        trigger.onclick=()=>{if(host)layer.showModal();else layer.showPopover({source:trigger});input.focus();};
        const cancels=[];
        layer.addEventListener('cancel',e=>cancels.push(e.isTrusted));
        let second, secondOpener, secondCancels=[];
        if (kind==='closed') {
          second=document.createElement('dialog');
          second.innerHTML='<p>Second owned layer</p><button autofocus>Second layer control</button>';
          parent.append(second);
          secondOpener=document.createElement('button');
          secondOpener.textContent='Open second layer';
          secondOpener.onclick=()=>second.showModal();
          second.addEventListener('cancel',e=>secondCancels.push(e.isTrusted));
          layer.append(secondOpener);
        }
        fixtures[kind]={trigger,host,parent,layer,input,keys,inputs,cancels,second,secondOpener,secondCancels};
      }
      // Only this owned test document exposes guest-side observations. The
      // shipped bridge never traverses or modifies a site's closed root.
      window.__dexOwnedTopLayerFixture={
        focusOpener(k){
          const f=k==='second'?fixtures.closed:fixtures[k];
          const el=k==='second'?f.secondOpener:f?.trigger||(k==='plain'?plain:k==='sibling'?sibling:null);
          if(!el)return false;el.focus();
          return (f?.host?f.parent:document).activeElement===el;
        },
        state(k){
          const d=fixtures[k];
          const draft={sibling:sibling.value,siblingEditTrusted:sibling.lastEditTrusted,origin:performance.timeOrigin};
          if(k==='sibling')return draft;
          if(!d)return null;
          return {...draft,open:d.host?d.layer.open:d.layer.matches(':popover-open'),
            openerFocused:(d.host?d.parent:document).activeElement===d.trigger,
            value:d.input.value,keys:d.keys,inputs:d.inputs,cancels:d.cancels,
            secondOpen:d.second?.open,secondCancels:d.secondCancels};
        }
      };
    })();
    </script></body></html>`;
  try {
    run=await launchDexerion({aiBase:mock.url,attempts:2,chromiumSandbox:true});
    const {app,win}=run;
    owner=await app.browserWindow(win);
    const ownerId=await owner.evaluate(w=>{w.setContentSize(520,640);return w.id;});
    const rpc=(channel,...args)=>win.evaluate(([name,values])=>window.dexerion.invoke(name,...values),[channel,args]);
    expect(await win.evaluate(()=>window.DexSidebarRailSettings.apply({railMode:'compact',railAnimate:false}))).toBe(true);
    await expect(win.locator('#tabstrip')).toHaveClass(/rail-collapsed/);
    await rpc('dex:ai-key-set','nvapi-e2e-opaque-top-layer-fixture');
    await rpc('dex:ai-open');
    const chat=await rpc('dex:ai-chat-create',{title:'Owned native top layer fixtures'});
    const artifact={kind:'site',title:'Owned native controls',files:[{path:'index.html',content:html}]};
    await rpc('dex:ai-chat-append',{id:chat.id,message:{role:'model',text:artifact.title,artifact}});
    const msgs=(await rpc('dex:ai-chat-open',chat.id)).messages;
    const indices={report:-1,site:msgs.findIndex(m=>m.artifact?.kind==='site')};
    expect(indices.site).toBeGreaterThanOrEqual(0);
    expect(await rpc('dex:site-overlay-open',{chatId:chat.id,index:indices.site})).toBe(true);
    const stack=(closedId)=>inMain(app,'owned Website fixture state',ownedStackState,{ownerId,chatId:chat.id,indices,closedId});
    let expected;
    await expect.poll(async()=>{
      const s=await stack();if(s?.owner!=='site'||s.front!=='site')return false;
      expected=s.site;return !!expected;
    }).toBe(true);
    await expect.poll(()=>win.evaluate(()=>innerWidth)).toBe(520);
    await expect.poll(()=>viewDom(app,'site','Boolean(window.__dexOwnedTopLayerFixture)',true)).toBe(true);
    const action=(step,surface)=>inMain(app,'native Website top layer '+surface+': '+step,ownedEscapeLayers,
      {ownerId,which:'site',expected,step,surface,witness:step==='close'?randomUUID():null});
    const doIt=async(step,surface)=>expect(await action(step,surface)).toBe(true);
    const sample=(surface)=>action('surface-sample',surface);
    const identity=({origin,frameToken,url})=>({origin,frameToken,url});
    await doIt('surface-arm','sibling');
    await doIt('text','sibling');
    await expect.poll(()=>sample('sibling')).toMatchObject({sibling:'q',siblingEditTrusted:true});
    for(const surface of ['closed','delegated']) await test.step('Untouched '+surface+' preserves a sibling draft',async()=>{
      await doIt('surface-arm',surface);
      await doIt('enter',surface);
      const before=await sample(surface);
      expect(before).toMatchObject({open:true,value:'',sibling:'q'});
      await doIt('down',surface);
      await expect.poll(()=>sample(surface)).toMatchObject({...identity(before),open:false,sibling:'q',
        openerFocused:true,cancels:[true],keys:[[true,false]]});
      await doIt('up',surface);
      checks.push({surface,untouchedLayer:true,retainedSiblingDraft:true,trustedCancel:true});
    });
    await test.step('A held Escape cannot dismiss a second layer in the same opaque root',async()=>{
      await doIt('surface-arm','closed');
      await doIt('enter','closed');
      await doIt('surface-arm','second');
      await doIt('enter','second');
      const before=await sample('closed');
      expect(before).toMatchObject({open:true,secondOpen:true,sibling:'q'});
      await doIt('down','closed');
      await expect.poll(()=>sample('closed')).toMatchObject({open:true,secondOpen:false,secondCancels:[true]});
      await doIt('repeat','closed');
      await doIt('repeat','closed');
      await doIt('up','closed');
      await expect.poll(()=>sample('closed')).toMatchObject({...identity(before),open:true,secondOpen:false,cancels:[true]});
      await doIt('down','closed');
      await expect.poll(()=>sample('closed')).toMatchObject({...identity(before),open:false,sibling:'q',cancels:[true,true]});
      await doIt('up','closed');
      checks.push({surface:'closed',heldEscapeDismissedOnlyTopLayer:true,freshEscapeDismissedRemainingLayer:true});
    });
    for(const surface of ['popover','closed','delegated']) await test.step('Native '+surface+' does not discard the Website draft',async()=>{
      await doIt('surface-arm',surface);
      await expect.poll(()=>sample(surface)).toMatchObject({open:false,owns:true});
      await doIt('enter',surface);
      await expect.poll(()=>sample(surface)).toMatchObject({open:true,owns:true});
      await doIt('text',surface);
      await expect.poll(()=>sample(surface)).toMatchObject({value:'q',inputs:[[true,'q']]});
      const before=await sample(surface);
      await doIt('down',surface);
      await expect.poll(()=>sample(surface)).toMatchObject({...identity(before),open:false,owns:true,value:'q',keys:[...before.keys,[true,false]],
        ...(surface==='popover'?{}:{openerFocused:true})});
      await doIt('up',surface);
      await doIt('surface-arm',surface);
      await doIt('enter',surface);
      await expect.poll(()=>sample(surface)).toMatchObject({...identity(before),open:true,value:'q',owns:true});
      await doIt('down',surface);
      await expect.poll(()=>sample(surface)).toMatchObject({...identity(before),open:false,value:'q',owns:true,
        keys:[...before.keys,[true,false],[true,false]]});
      await doIt('up',surface);
      checks.push({surface,retainedOriginalFrameAndDraft:true,trustedEscapeClosedOnlyGuestControl:true,draftRetainedAfterReopen:true});
    });
    await test.step('A deliberate Escape from the ordinary Website button still closes the preview',async()=>{
      await doIt('surface-arm','plain');
      await doIt('close','plain');
      await expect.poll(()=>stack(expected.id)).toMatchObject({site:null,destroyed:true});
      checks.push({surface:'plain',trustedEscapeStillClosesWebsite:true});
    });
    expect(mock.requests.filter(request=>!isNarrowPreviewFixtureWarmup(request))).toEqual([]);
  } finally {
    try{
      if(owner)await owner.dispose().catch(()=>{});
      if(run)await run.app.close().catch(()=>{});
    }finally{
      await mock.close();
      await info.attach('website-native-opaque-top-layer-escape',{contentType:'application/json',body:JSON.stringify(checks)});
    }
  }
});
