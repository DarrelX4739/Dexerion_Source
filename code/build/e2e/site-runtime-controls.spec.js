'use strict';
// V33 proof: every control in the delivered site is wired, and one delegated
// listener (target.closest()) keeps brand-new items working without rebinding.
// Enter/Space parity, single-level undo and a form submission are exercised as
// real DOM interactions inside the sandboxed preview — not element presence.

const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const path = require('node:path');
const { startAiMock } = require('./ai-mock');
const { launchDexerion } = require('./app');
const { trustedPreviewClick } = require('./trusted-preview-input');

const SITE_HTML = [
  '<!doctype html><html lang="en"><head><meta charset="utf-8">',
  '<meta name="viewport" content="width=device-width, initial-scale=1">',
  '<title>Control Room</title><meta name="description" content="A control-coverage fixture.">',
  '<style>:root{--ink:#15202b;--paper:#fff;--accent:#2764b2}',
  '*{box-sizing:border-box}body{margin:0;padding:20px;font-family:system-ui,sans-serif;color:var(--ink);background:var(--paper)}',
  'main{max-width:640px;margin:0 auto}button{min-height:44px;margin:4px}',
  '.wrapped-link{display:block;width:58px}',
  '.on{outline:2px solid var(--accent)}[aria-pressed="true"]{font-weight:700}',
  'label{display:block;margin-top:12px}input{min-height:40px}',
  '@media(prefers-reduced-motion:reduce){*{transition:none}}</style></head><body>',
  '<main><h1>Control Room</h1><p id="status" role="status" aria-live="polite">Ready</p>',
  '<div id="toolbar">',
  '<button type="button" id="add" data-act="add">Add item</button>',
  '<button type="button" id="clear" data-act="clear">Clear</button>',
  '<button type="button" id="toggle" data-act="toggle" aria-pressed="false">Toggle</button>',
  '<button type="button" id="undo" data-act="undo" disabled>Undo</button>',
  '<div class="wrapped-link"><a href="#ledger">Jump to ledger</a></div>',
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

function siteReply(html) {
  return [
    '```dex-artifact',
    JSON.stringify({
      kind: 'site',
      title: 'Control Room',
      description: 'Every control is wired through delegation.',
      files: [{ path: 'index.html', content: html }],
    }),
    '```',
  ].join('\n');
}

async function openGeneratedControlRoom(win) {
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
  return preview;
}

test('every generated control works, including a runtime-added delegated item', async () => {
  const mock = await startAiMock({ reply: siteReply(SITE_HTML) });
  const { app, win } = await launchDexerion({ aiBase: mock.url });
  const pageErrors = [];
  win.on('pageerror', (err) => pageErrors.push(String((err && err.message) || err)));
  try {
    const preview = await openGeneratedControlRoom(win);
    const frame = preview.contentFrame();

    // The fixture's own self-check rendered: one state object, one status line.
    await expect(frame.locator('#status')).toHaveText('Items: 0', { timeout: 15000 });
    await expect(frame.locator('#undo')).toBeDisabled();

    // 1. Native button -> visible state change.
    const click = (control,label) => trustedPreviewClick(app,win,preview,control,label);
    const toggle = frame.locator('#toggle');
    try {
      await click(toggle,'Toggle on');
    } catch (pointerError) {
      // Diagnostic only. A successful keyboard activation cannot excuse a
      // failed pointer assertion; keep the original error and test status.
      const before = await toggle.getAttribute('aria-pressed',{timeout:1500}).catch(()=>null);
      const pressed = await toggle.press('Space',{timeout:1500}).then(()=>true,()=>false);
      const after = await toggle.getAttribute('aria-pressed',{timeout:1500}).catch(()=>null);
      await test.info().attach('preview-toggle-keyboard-after-pointer-failure',{
        contentType:'application/json', body:JSON.stringify({before,pressed,after}),
      }).catch(()=>{});
      throw pointerError;
    }
    await expect(frame.locator('#status')).toHaveText('Toggle on');
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await click(toggle,'Toggle off');
    await expect(frame.locator('#status')).toHaveText('Toggle off');
    await toggle.press('Space');
    await expect(frame.locator('#status')).toHaveText('Toggle on');
    await expect(toggle).toHaveAttribute('aria-pressed','true');
    await toggle.press('Enter');
    await expect(frame.locator('#status')).toHaveText('Toggle off');
    await expect(toggle).toHaveAttribute('aria-pressed','false');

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
    const jump = frame.locator('a[href="#ledger"]');
    // A multi-line inline link can include whitespace in its bounding box.
    await expect.poll(() => jump.evaluate(el => el.getClientRects().length)).toBeGreaterThan(1);
    await click(jump,'Jump to ledger');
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


if (process.env.DEX_E2E_PREVIEW_MATCHED === '1') {
  test('matched compact and wide generated preview route genuine input and retain painted states', async ({}, info) => {
    // Only the synthetic page has this paint witness. It makes a stale
    // compositor frame detectable independently of DOM/aria-pressed.
    const marked = SITE_HTML.replace('</head>', `<style>
      #status{margin:8px 0;padding:4px 8px;background:#b3caf0;color:#171717}
      main:has(#toggle[aria-pressed="true"]) #status{background:#9ed5ad}
    </style></head>`);
    const mock = await startAiMock({ reply:siteReply(marked) });
    let run;
    try {
      run = await launchDexerion({ aiBase:mock.url });
      const { app,win } = run;
      const preview = await openGeneratedControlRoom(win);
      const frame = preview.contentFrame(), toggle = frame.locator('#toggle'), status = frame.locator('#status');
      await expect(status).toHaveText('Items: 0');
      const { PNG } = require('playwright-core/lib/utilsBundle'); // existing locked Playwright image decoder
      const metrics = [];
      let desktop;
      const size = async width => app.evaluate(({ BrowserWindow, screen }, { shell,width }) => {
        const owner = BrowserWindow.getAllWindows().find(w=>w.webContents.getURL()===shell);
        if (!owner) throw new Error('No exact preview shell');
        if (owner.isMaximized()) owner.unmaximize();
        owner.setSize(width, 740);
        return { scaleFactor:screen.getDisplayMatching(owner.getBounds()).scaleFactor,
          zoomFactor:owner.webContents.getZoomFactor() };
      }, { shell:win.url(),width });
      const capture = async (name, expected, active, colors) => {
        let png;
        await status.scrollIntoViewIfNeeded({timeout:2000});
        await expect.poll(async () => {
          if ((await status.textContent()) !== expected || (await toggle.getAttribute('aria-pressed')) !== active) return false;
          const rect = await status.boundingBox();
          if (!rect || rect.width < 100 || rect.height < 10) return false;
          const capture = await win.screenshot({timeout:1600,scale:'css'});
          const image = PNG.sync.read(capture);
          const px = Math.floor(rect.x+rect.width-16), py = Math.floor(rect.y+rect.height/2);
          if (px < 1 || py < 1 || px+1 >= image.width || py+1 >= image.height) return false;
          for (const offset of [-1,0,1]) {
            const i = ((py+offset)*image.width+px)*4;
            if (!colors.every((channel,j)=>Math.abs(image.data[i+j]-channel)<=8)) return false;
          }
          const after = await status.boundingBox();
          if (JSON.stringify(rect)!==JSON.stringify(after) ||
              (await status.textContent())!==expected || (await toggle.getAttribute('aria-pressed'))!==active) return false;
          png = capture;
          return true;
        }, {timeout:5500,message:'Painted generated site state '+name}).toBe(true);
        const file=info.outputPath('appearance-preview-'+name+'.png');
        fs.mkdirSync(path.dirname(file),{recursive:true});
        fs.writeFileSync(file,png);
      };
      for (const layout of [{name:'compact',width:780,wide:false},{name:'wide',width:1320,wide:true}]) {
        await expect.poll(async () => {
          desktop = await size(layout.width);
          return win.evaluate(() => matchMedia('(min-width:1101px)').matches);
        }, {message:'Native shell reaches '+layout.name+' layout'}).toBe(layout.wide);
        const outerMetrics = await win.evaluate(()=>({ width:innerWidth, dpr:devicePixelRatio }));
        const childMetrics = await toggle.evaluate(el=>({ width:el.ownerDocument.defaultView.innerWidth,
          dpr:el.ownerDocument.defaultView.devicePixelRatio }));
        metrics.push({ layout:layout.name, nativeDisplayFactor:desktop.scaleFactor, zoom:desktop.zoomFactor,
          shellCssWidth:outerMetrics.width, shellDpr:outerMetrics.dpr, childCssWidth:childMetrics.width, childDpr:childMetrics.dpr });
        await info.attach('preview-native-display-'+layout.name, {contentType:'application/json',body:JSON.stringify(metrics.at(-1))});
        if (layout.wide) expect(childMetrics.width).toBeGreaterThan(metrics[0].childCssWidth);
        await toggle.scrollIntoViewIfNeeded();
        await capture(layout.name+'-before',layout.wide?'Toggle off':'Items: 0','false',[179,202,240]);
        await trustedPreviewClick(app,win,preview,toggle,'Toggle on at '+layout.name+' native shell width');
        await expect(status).toHaveText('Toggle on');
        await expect(toggle).toHaveAttribute('aria-pressed','true');
        await capture(layout.name+'-after','Toggle on','true',[158,213,173]);
        await toggle.evaluate(el => {
          el.dataset.fixtureKey = '';
          el.addEventListener('keydown', event => {
            if (event.isTrusted && event.key === ' ') el.dataset.fixtureKey = 'trusted-space';
          }, {once:true});
        });
        await toggle.press('Space');
        await expect(toggle).toHaveAttribute('data-fixture-key','trusted-space');
        await expect(status).toHaveText('Toggle off');
        await expect(toggle).toHaveAttribute('aria-pressed','false');
      }
    } finally {
      try { if (run) await run.app.close(); }
      finally { await mock.close(); }
    }
  });
}
