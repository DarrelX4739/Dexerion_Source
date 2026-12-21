'use strict';
const { expect } = require('@playwright/test');
const { launchDexerion } = require('./app');
const { execFileSync } = require('node:child_process');
const http = require('node:http');
const fs = require('node:fs');

function stage(name){fs.writeFileSync(process.env.CAPTURE_OUT+'/stage',name)}
async function main(){
  const names = {
    '/field-notes': 'Alpine Field Notes', '/trail-map': 'Trail Map', '/reading': 'Weekend Reading',
    '/journal': 'Travel Journal', '/weather': 'Weather Desk', '/library': 'Reading Library',
  };
  const palette = ['#33665f', '#85485a', '#545a89', '#826135', '#34617e', '#7c5375'];
  const fixture = http.createServer((req, res) => {
    const title = names[req.url] || names['/field-notes'];
    const index = Math.max(0, Object.keys(names).indexOf(req.url));
    const icon = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><rect width="24" height="24" rx="6" fill="' +
      palette[index] + '"/><text x="12" y="16.5" fill="white" text-anchor="middle" font-size="13" font-family="sans-serif">' +
      title[0] + '</text></svg>';
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><meta charset="utf-8"><title>${title}</title>
<link rel="icon" href="data:image/svg+xml,${encodeURIComponent(icon)}">
<style>
body{margin:0;background:#f4f3eb;color:#192921;font:16px system-ui,sans-serif}
main{max-width:840px;margin:60px auto;padding:0 40px}
small{color:#496652;font-weight:700;letter-spacing:.14em;text-transform:uppercase}
h1{font:600 clamp(33px,5vw,56px) Georgia,serif;letter-spacing:-.035em;margin:12px 0}
.lede{font-size:19px;line-height:1.6;max-width:550px;color:#365147}
svg{display:block;width:100%;height:auto;margin:30px 0;border-radius:12px}
.bottom{display:flex;gap:30px;color:#496652;font-size:14px}
</style>
<main><small>FIELD JOURNAL / ISSUE 01</small><h1>${title}</h1>
<p class="lede">A morning above the tree line. Notes on the long walk into the valley, frost on the grasses, and the first light over the ridge.</p>
<svg viewBox="0 0 840 270" aria-hidden="true"><rect width="840" height="270" fill="#d7e1d0"/><circle cx="664" cy="65" r="34" fill="#f6d085"/><path d="M0 210L124 96l92 55 110-99 157 145 67-62 121 51 88-110 81 88v106H0z" fill="#91a99b"/><path d="M0 230l126-43 171 31 133-46 201 5 209 56v37H0z" fill="#496d5e"/><path d="M0 251l217-41 172 32 194-20 257 48H0z" fill="#253f34"/></svg>
<div class="bottom"><span>06:40 • RIDGELINE</span><span>9.8 KM • WALKING NOTES</span></div></main>`);
  });
  await new Promise(resolve => fixture.listen(0, '127.0.0.1', resolve));
  let run;
  try {
    const profile=fs.mkdtempSync(process.env.TMPDIR+'/capture-');
    fs.writeFileSync(profile+'/settings.json',JSON.stringify({theme:'dark',autoUpdate:false,restoreSession:false,onboardingDecision:'finished',welcomeDaily:false}));
    stage('launch');
    run = await launchDexerion({profile,attempts:1});
    const { app, win } = run;
    stage('window');
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('shell.html'))
        .setBounds({ x: 0, y: 0, width: 1280, height: 900 });
    });
    const invoke = (channel, ...args) => win.evaluate(([name, values]) => window.dexerion.invoke(name, ...values), [channel, args]);
    await expect.poll(async () => Boolean((await invoke('dex:get-state')).active)).toBe(true);
    const shot=async name=>{
      await win.evaluate(()=>document.fonts.ready.then(()=>true));
      await win.waitForTimeout(700);
      const pid=await app.evaluate(()=>process.pid);
      execFileSync('python3',['-B',process.env.SHOT,pid.toString(),process.env.CAPTURE_OUT+'/'+name+'.png'],{timeout:15000});
    };
    stage('start');
    await invoke('dex:new-tab','dexerion://newtab',false);
    await expect.poll(()=>app.evaluate(({webContents})=>webContents.getAllWebContents().some(c=>c.getURL().startsWith('dexerion://newtab')&&!c.isLoading()))).toBe(true);
    await shot('start');
    const base = 'http://127.0.0.1:' + fixture.address().port;
    stage('sidebar');
    const field = await invoke('dex:new-tab', base + '/field-notes', false);
    await invoke('dex:tab-pin', field, true);
    const trail = await invoke('dex:new-tab', base + '/trail-map', true);
    await invoke('dex:new-tab', base + '/reading', true);
    for (const route of ['/journal', '/weather', '/library']) {
      const pin = await invoke('dex:new-tab', base + route, true);
      await invoke('dex:tab-pin', pin, true);
    }
    await expect.poll(() => app.evaluate(async ({ webContents }, url) => {
      const page = webContents.getAllWebContents().find(contents => contents.getURL() === url);
      return page && page.executeJavaScript('document.readyState');
    }, base + '/field-notes')).toBe('complete');
    const rail = win.locator('#tabstrip'), railPin = win.locator('#rail-pin');
    if (await railPin.getAttribute('aria-pressed') !== 'true') await railPin.click();
    await expect(rail).toHaveClass(/rail-open/);
    await expect(win.getByRole('button', { name: 'Alpine Field Notes (pinned)' })).toHaveAttribute('aria-current','page');
    await expect(win.locator('#window-drag-handle')).toBeVisible();
    await expect.poll(async () => (await win.locator('#toolbar').boundingBox()).y).toBe(0);
    await win.locator('#omnibox').hover();
    await shot('sidebar');
    const show=id=>win.locator('#sidebar-tool-icons [data-tool-id="'+id+'"]').press('Enter');
    stage('tasks');
    await show('tasks');
    await win.locator('#tk-add-toggle').click();
    await win.locator('#tk-title').fill('Finish field notes');
    await win.locator('#tk-date').fill(new Date().toISOString().slice(0,10));
    await win.locator('#tk-add').click();
    await expect(win.locator('#tk-list').getByText('Finish field notes',{exact:true})).toBeVisible();
    await shot('tasks');
    stage('focus');
    await show('timer');
    await expect(win.locator('#rail-timer')).toBeVisible();
    await expect(win.locator('#rt-time')).toHaveText(/\d{2}:\d{2}/);
    await shot('focus');
    stage('workspace');
    await win.locator('#workspace-btn').click();
    await expect(win.locator('#workspace-dialog')).toBeVisible();
    await win.locator('#workspace-input').fill('Fieldwork');
    await shot('workspace');
    stage('done');

  } finally {
    fixture.closeAllConnections();
    fixture.close();
    if(run)await run.app.close();
  }
}
main().catch(()=>{process.exitCode=1});
