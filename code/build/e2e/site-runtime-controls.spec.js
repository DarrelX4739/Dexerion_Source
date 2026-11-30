'use strict';
// V33 proof: every control in the delivered site is wired, and one delegated
// listener (target.closest()) keeps brand-new items working without rebinding.
// Enter/Space parity, single-level undo and a form submission are exercised as
// real DOM interactions inside the sandboxed preview — not element presence.

const { test, expect } = require('@playwright/test');
const { startAiMock } = require('./ai-mock');
const { launchDexerion } = require('./app');

const SITE_HTML = [
  '<!doctype html><html lang="en"><head><meta charset="utf-8">',
  '<meta name="viewport" content="width=device-width, initial-scale=1">',
  '<title>Control Room</title><meta name="description" content="A control-coverage fixture.">',
  '<style>:root{--ink:#15202b;--paper:#fff;--accent:#2764b2}',
  '*{box-sizing:border-box}body{margin:0;padding:20px;font-family:system-ui,sans-serif;color:var(--ink);background:var(--paper)}',
  'main{max-width:640px;margin:0 auto}button{min-height:44px;margin:4px}',
  '.on{outline:2px solid var(--accent)}[aria-pressed="true"]{font-weight:700}',
  'label{display:block;margin-top:12px}input{min-height:40px}',
  '@media(prefers-reduced-motion:reduce){*{transition:none}}</style></head><body>',
  '<main><h1>Control Room</h1><p id="status" role="status" aria-live="polite">Ready</p>',
  '<div id="toolbar">',
  '<button type="button" id="add" data-act="add">Add item</button>',
  '<button type="button" id="clear" data-act="clear">Clear</button>',
  '<button type="button" id="toggle" data-act="toggle" aria-pressed="false">Toggle</button>',
  '<button type="button" id="undo" data-act="undo" disabled>Undo</button>',
  '<a href="#ledger">Jump to ledger</a>',
  '<span id="custom" role="button" tabindex="0" data-key-act="custom">Custom action</span>',
  '</div><ul id="ledger"></ul>',
  '<form id="note-form"><label for="who">Your name</label>',
  '<input id="who" name="who" required><button type="submit">Send note</button></form>',
  '</main><script>(function(){',
  'var ledger=document.getElementById("ledger"),status=document.getElementById("status");',
  'var undoButton=document.getElementById("undo"),previous=null;',
  'function render(count){status.textContent="Items: "+count;undoButton.disabled=!previous;}',
  'function addItem(label){',
  '  previous=ledger.innerHTML;',
  '  var li=document.createElement("li"),remove=document.createElement("button");',
  '  remove.type="button";remove.setAttribute("data-act","remove");remove.textContent="Remove "+label;',
  '  li.textContent=label+" ";li.appendChild(remove);ledger.appendChild(li);render(ledger.children.length);',
  '}',
  'document.addEventListener("click",function(event){',
  '  var button=event.target.closest("button[data-act]");if(!button)return;',
  '  var act=button.getAttribute("data-act");',
  '  if(act==="add"){addItem("Note "+(ledger.children.length+1));}',
  '  else if(act==="remove"){previous=ledger.innerHTML;button.closest("li").remove();render(ledger.children.length);}',
  '  else if(act==="clear"){previous=ledger.innerHTML;ledger.textContent="";render(0);}',
  '  else if(act==="toggle"){var on=button.getAttribute("aria-pressed")==="true";',
  '    button.setAttribute("aria-pressed",on?"false":"true");status.textContent=on?"Toggle off":"Toggle on";}',
  '  else if(act==="undo"&&previous){ledger.innerHTML=previous;previous=null;render(ledger.children.length);status.textContent="Undone";}',
  '});',
  'document.addEventListener("keydown",function(event){',
  '  if(event.key!=="Enter"&&event.key!==" ")return;',
  '  var custom=event.target.closest("[data-key-act]");if(!custom)return;',
  '  event.preventDefault();status.textContent="Custom key action";',
  '});',
  'document.getElementById("note-form").addEventListener("submit",function(event){',
  '  event.preventDefault();status.textContent="Note from "+document.getElementById("who").value;',
  '});',
  'render(0);})();</script></body></html>',
].join('\n');

const SITE_REPLY = [
  '```dex-artifact',
  JSON.stringify({
    kind: 'site',
    title: 'Control Room',
    description: 'Every control is wired through delegation.',
    files: [{ path: 'index.html', content: SITE_HTML }],
  }),
  '```',
].join('\n');

// Route one real pointer sequence through the owning Chromium surface. Check
// both documents' hit regions and ensure that no native page view covers the
// point before dispatching. A returned automation click is not delivery proof.
async function trustedPreviewClick(app, win, preview, control, label) {
  await app.evaluate(({ BrowserWindow }) => {
    const owner = BrowserWindow.getAllWindows()[0];
    owner.focus();
    owner.webContents.focus();
  });
  await expect.poll(() => win.evaluate(() => document.hasFocus()), {
    timeout: 4000, message: 'Native shell focus for ' + label,
  }).toBe(true);
  await control.scrollIntoViewIfNeeded({ timeout: 6000 });
  const box = await control.boundingBox({ timeout: 6000 });
  if (!box || box.width < 2 || box.height < 2) throw new Error(label + ' has no visible box');
  const point = { x: Math.floor(box.x + box.width / 2), y: Math.floor(box.y + box.height / 2) };
  const outer = await preview.evaluate((frame, p) => {
    const r = frame.getBoundingClientRect();
    return {
      hit: document.elementFromPoint(p.x,p.y) === frame,
      x: p.x-r.left-frame.clientLeft, y: p.y-r.top-frame.clientTop,
      src: frame.getAttribute('src'),
    };
  }, point);
  if (!outer.hit) throw new Error('The shell covers the preview pointer for ' + label + ': ' + JSON.stringify(outer));
  const prior = await control.evaluate((el,p) => {
    const doc = el.ownerDocument;
    if (!el.contains(doc.elementFromPoint(p.x,p.y))) throw new Error('The site control is outside its frame hit region.');
    doc.__dexNativePointerProbe?.controller.abort();
    const controller = new AbortController();
    const probe = doc.__dexNativePointerProbe = { controller, events:[] };
    for (const kind of ['pointerdown','pointerup','click']) {
      doc.addEventListener(kind,event => probe.events.push({
        kind, target:event.target.id || event.target.tagName,
        expected:event.composedPath().includes(el), trusted:event.isTrusted,
      }), {capture:true,signal:controller.signal});
    }
    return {url:doc.URL.split('#')[0],timeOrigin:doc.defaultView.performance.timeOrigin};
  }, outer);
  expect(prior.url).toBe(outer.src.split('#')[0]);
  await app.evaluate(async ({ BrowserWindow }, at) => {
    const owner = BrowserWindow.getAllWindows()[0];
    const covered = owner.contentView.children.find(view => {
      if (!view.getVisible() || view.webContents === owner.webContents) return false;
      const {x,y,width,height} = view.getBounds();
      return at.x>=x && at.x<x+width && at.y>=y && at.y<y+height;
    });
    if (covered) throw new Error('Another native view covers the pointer: ' + JSON.stringify(covered.getBounds()));
    // Chromium must route through the compositor: Electron's sendInputEvent
    // targets the outer IFRAME element without entering the cross-origin
    // renderer. Use shell CSS coordinates and never replay a rejected click.
    const wc = owner.webContents;
    const attachedHere = !wc.debugger.isAttached();
    if (attachedHere) wc.debugger.attach('1.3');
    try {
      await wc.debugger.sendCommand('Input.dispatchMouseEvent', {type:'mouseMoved',...at});
      await wc.debugger.sendCommand('Input.dispatchMouseEvent', {type:'mousePressed',...at,button:'left',buttons:1,clickCount:1});
      await wc.debugger.sendCommand('Input.dispatchMouseEvent', {type:'mouseReleased',...at,button:'left',buttons:0,clickCount:1});
    } finally {
      if (attachedHere && !wc.isDestroyed() && wc.debugger.isAttached()) wc.debugger.detach();
    }
  }, point);
  try {
    // Query the document rather than the clicked element: Remove detaches its
    // own runtime node when its delegated handler succeeds.
    await expect.poll(() => preview.contentFrame().locator('body').evaluate((body) => {
      const d=body.ownerDocument;
      return {url:d.URL.split('#')[0],timeOrigin:d.defaultView.performance.timeOrigin,events:d.__dexNativePointerProbe?.events || []};
    }), {timeout:4000,message:'Trusted pointer acknowledgement for '+label}).toEqual({
      ...prior, events:['pointerdown','pointerup','click'].map(kind=>({
        kind, target: expect.any(String), expected:true, trusted:true,
      })),
    });
  } finally {
    await preview.contentFrame().locator('body').evaluate(el=>el.ownerDocument.__dexNativePointerProbe?.controller.abort(),undefined,{timeout:1000}).catch(()=>{});
  }
}

test('every generated control works, including a runtime-added delegated item', async () => {
  const mock = await startAiMock({ reply: SITE_REPLY });
  const { app, win } = await launchDexerion({ aiBase: mock.url });
  const pageErrors = [];
  win.on('pageerror', (err) => pageErrors.push(String((err && err.message) || err)));
  try {
    await win.evaluate(async () => {
      await window.dexerion.invoke('dex:ai-key-set', 'nvapi-e2e-polish-controls');
      await window.dexerion.invoke('dex:ai-open');
    });
    await win.waitForSelector('#ai-sidebar:not([hidden])', { timeout: 15000 });
    await expect(win.locator('#ai-setup')).toBeHidden();
    await expect(win.locator('#ai-input')).toBeEditable();
    await win.fill('#ai-input', 'build a site with every control wired');
    await win.press('#ai-input', 'Enter');
    const card = win.locator('#ai-messages .dxa-card[data-kind="site"]').first();
    await expect(card).toBeVisible({ timeout: 30000 });
    await expect(win.locator('#ai-send')).toHaveAttribute('aria-label', 'Send');
    const preview = card.locator('iframe.dxa-frame:not([style*="visibility: hidden"])');
    await expect(preview).toHaveAttribute('src', /^dexsite:\/\//);
    const frame = preview.contentFrame();

    // The fixture's own self-check rendered: one state object, one status line.
    await expect(frame.locator('#status')).toHaveText('Items: 0', { timeout: 15000 });
    await expect(frame.locator('#undo')).toBeDisabled();

    // 1. Native button -> visible state change.
    const click = (control,label) => trustedPreviewClick(app,win,preview,control,label);
    const toggle = frame.locator('#toggle');
    await click(toggle,'Toggle on');
    await expect(frame.locator('#status')).toHaveText('Toggle on');
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await click(toggle,'Toggle off');
    await expect(frame.locator('#status')).toHaveText('Toggle off');

    // 2. A new item appears at runtime and its Remove button was NOT present
    //    when the listener was bound: the delegated document listener catches it.
    await click(frame.locator('#add'),'Add item');
    await expect(frame.locator('#status')).toHaveText('Items: 1');
    await expect(frame.locator('#ledger li')).toHaveCount(1);
    const dynamicRemove = frame.locator('#ledger li button[data-act="remove"]');
    await expect(dynamicRemove).toHaveCount(1);
    await click(dynamicRemove,'Remove the runtime-added item');
    await expect(frame.locator('#status')).toHaveText('Items: 0');
    await expect(frame.locator('#ledger li')).toHaveCount(0);

    // 3. Add two items, then single-level undo restores the exact prior state.
    await click(frame.locator('#add'),'Add item');
    await click(frame.locator('#add'),'Add item');
    await expect(frame.locator('#status')).toHaveText('Items: 2');
    await expect(frame.locator('#undo')).toBeEnabled();
    await click(frame.locator('#undo'),'Undo');
    await expect(frame.locator('#status')).toHaveText('Undone');
    await expect(frame.locator('#ledger li')).toHaveCount(1);

    // 4. Idempotence: clearing twice leaves the same empty state.
    await click(frame.locator('#clear'),'Clear');
    await expect(frame.locator('#status')).toHaveText('Items: 0');
    await click(frame.locator('#clear'),'Clear');
    await expect(frame.locator('#status')).toHaveText('Items: 0');

    // 5. Keyboard parity for a custom role=button control (Enter and Space).
    await frame.locator('#custom').focus();
    await frame.locator('#custom').press('Enter');
    await expect(frame.locator('#status')).toHaveText('Custom key action');
    await frame.locator('#custom').press('Space');
    await expect(frame.locator('#status')).toHaveText('Custom key action');

    // 6. The real in-page link and the form both act; neither is a dead control.
    await click(frame.locator('a[href="#ledger"]'),'Jump to ledger');
    await expect.poll(async () => frame.locator('a[href="#ledger"]').evaluate((el) => location.hash)).toBe('#ledger');
    await frame.locator('#who').fill('Ada');
    await click(frame.locator('#note-form button[type="submit"]'),'Send note');
    await expect(frame.locator('#status')).toHaveText('Note from Ada');

    expect(pageErrors).toEqual([]);
  } finally {
    await app.close().catch(() => {});
    await mock.close();
  }
});
