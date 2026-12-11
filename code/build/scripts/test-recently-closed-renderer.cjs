'use strict';

// Offline render and real browser keyboard/pointer inputs. App IPC is a
// deterministic simulation, so native dispatch/authorization needs an
// independent Electron integration test.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require('playwright');

const root = path.resolve(__dirname, '../../code');
const origin = 'https://closed.dex.test';
const pageURL = origin + '/src/renderer/pages/recently-closed.html';
const date = Date.UTC(2026, 10, 29, 16, 35, 12);
const altDate = Date.UTC(2026, 10, 28, 14, 12);
const records = [
  { id: 'latest', title: 'Projection plan', url: 'https://maps.example/plan', closedAt: date },
  { id: 'duplicate-a', title: 'Field notes', url: 'https://coast.example/reads', closedAt: altDate },
  { id: 'duplicate-b', title: 'Field notes', url: 'https://coast.example/reads', closedAt: altDate },
  { id: 'old', title: 'Field notes', url: 'https://archive.example/catalogue', closedAt: null },
];

async function start(browser, { width = 1200, height = 760, theme = 'dark', forced = false,
  rows = records, fail = false, dpr = 1 } = {}) {
  const ctx = await browser.newContext({
    viewport: { width, height }, deviceScaleFactor: dpr, timezoneId: 'UTC',
    forcedColors: forced ? 'active' : 'none', reducedMotion: 'reduce',
  });
  const unexpected = [];
  await ctx.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) { unexpected.push(url.origin); return route.abort(); }
    const local = path.resolve(root, '.' + url.pathname);
    if (!local.startsWith(root + path.sep)) return route.abort();
    try {
      const ext = path.extname(local);
      let body = await fs.readFile(local);
      if (ext === '.html' || ext === '.css') {
        body = body.toString().replaceAll('dexerion://assets/', origin + '/assets/');
      }
      return route.fulfill({ status: 200, body, contentType: {
        '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.woff2': 'font/woff2',
      }[ext] || 'application/octet-stream' });
    } catch { return route.fulfill({ status: 404, body: '' }); }
  });
  await ctx.addInitScript(({ rows: initialRows, theme, fail }) => {
    window.closedRows=structuredClone(initialRows);
    window.calls=[];
    window.failList=fail;
    window.failAction=false;
    window.dexerion={
      on() {},
      async invoke(channel, ...args) {
        window.calls.push([channel,...args]);
        if(channel==='dex:get-state')return {ui:{theme,accent:'#1F6F6B',fontSize:'medium'}};
        if(channel==='dex:recently-closed-list'){
          if(window.failList)throw new Error('unavailable');
          return structuredClone(window.closedRows);
        }
        if(channel==='dex:recently-closed-remove'||channel==='dex:recently-closed-restore'){
          if(window.failAction)return {ok:false,reason:'write-failed'};
          const index=window.closedRows.findIndex(row=>row?.id===args[0]);
          if(index<0)return {ok:false,reason:'stale'};
          window.closedRows.splice(index,1);
          return {ok:true};
        }
        return null;
      },
    };
  }, { rows, theme, fail });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(pageURL);
  return { ctx, page, errors, unexpected };
}

async function count(page, n) {
  await page.waitForFunction(n => document.querySelectorAll('#list [data-entry-id]').length === n, n);
}
async function shot(page, name) {
  if (!process.env.DEX_RECENTLY_CLOSED_SHOTS) return;
  const dir = path.resolve(process.env.DEX_RECENTLY_CLOSED_SHOTS);
  await fs.mkdir(dir, { recursive: true });
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: path.join(dir, name + '.png') });
}
const action = (page,id,which) => page.locator('[data-entry-id="'+id+'"] [data-action="'+which+'"]');
const calls = page => page.evaluate(() => window.calls.filter(c => c[0].startsWith('dex:recently-closed-')));

async function run() {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_EXECUTABLE, chromiumSandbox: true, headless: true,
  });
  const check = async (opts, fn) => {
    const { ctx, page, errors, unexpected } = await start(browser, opts);
    try {
      await fn(page);
      assert.deepEqual(errors, []);
      assert.deepEqual(unexpected, []);
    } finally { await ctx.close(); }
  };
  try {
    await check({}, async page => {
      await count(page,4);
      assert.deepEqual(await page.locator('#list [data-entry-id]').evaluateAll(nodes=>nodes.map(n=>n.dataset.entryId)),
        records.map(r=>r.id));
      assert.match(await page.locator('[data-entry-id="latest"] time').getAttribute('datetime'), /^2026-11-29T16:35:12/);
      assert.match(await page.locator('[data-entry-id="old"] time').textContent(), /date unavailable/i);
      assert.match(await action(page,'duplicate-a','restore').getAttribute('aria-label'), /Entry 1 of 2/);
      assert.match(await action(page,'duplicate-b','restore').getAttribute('aria-label'), /Entry 2 of 2/);
      assert.deepEqual(await page.locator('.recent-group').evaluateAll(groups=>groups.map(group=>
        [...group.querySelectorAll('[data-entry-id]')].map(row=>row.dataset.entryId))),
        [['latest'],['duplicate-a','duplicate-b'],['old']]);
      assert.equal(await page.getByRole('heading',{name:'Date not recorded',exact:true}).isVisible(),true);
      assert.match(await page.locator('#legacy-hint').textContent(),/Ctrl.*Shift.*T.*last closed tab/);
      await shot(page, 'v09-closed-tabs-dark');
      // Native button key activation targets an exact nonlatest duplicate.
      await action(page,'duplicate-b','restore').focus();
      await page.keyboard.press('Enter');
      await count(page,3);
      assert.equal(await action(page,'duplicate-b','restore').count(),0);
      assert.equal(await action(page,'duplicate-a','restore').count(),1);
      assert.equal(await action(page,'latest','restore').count(),1);
      assert.deepEqual((await calls(page)).at(-1),['dex:recently-closed-restore','duplicate-b']);

      // Search stays local to this list and search reset does not fetch history.
      const q=page.getByRole('searchbox');
      await q.fill('notes ARCHIVE.example');
      await count(page,1);
      await page.getByText('1 of 3 closed tabs',{exact:true}).waitFor();
      await q.dispatchEvent('keydown',{key:'Escape',isComposing:true,keyCode:229,bubbles:true});
      assert.equal(await q.inputValue(),'notes ARCHIVE.example');
      assert.deepEqual(await page.locator('#list [data-entry-id]').evaluateAll(nodes=>nodes.map(n=>n.dataset.entryId)),['old']);
      await action(page,'old','remove').focus();
      await page.keyboard.press('Space');
      await page.getByText('No matching closed tabs').waitFor();
      assert.deepEqual((await calls(page)).at(-1),['dex:recently-closed-remove','old']);
      assert.equal(await page.evaluate(()=>document.activeElement.id),'q');
      assert.equal(await q.inputValue(),'notes ARCHIVE.example');
      await page.getByText('0 of 2 closed tabs',{exact:true}).waitFor();
      assert(await page.evaluate(()=>window.calls.every(c=>!/^dex:history/.test(c[0]))));
      await q.press('Escape');
      await count(page,2);
      assert.equal(await q.inputValue(),'');
      assert.equal(await page.getByRole('button',{name:'Clear closed-tab search'}).count(),0);
    });
    await check({ width: 380, height: 490, theme:'light', dpr:1.25, rows:[
      ...records, {id:'long',title:'<img src=x onerror=window.pwned=true> '+ 'A'.repeat(300),
        url:'https://long.example/article#'+ 'a'.repeat(8200)+'last-fragment-token',closedAt:date},
    ]}, async page=>{
      await count(page,5);
      assert.equal(await page.locator('.recent-title img').count(),0);
      assert.equal(await page.evaluate(()=>window.pwned),undefined);
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      const query=page.getByRole('searchbox');
      await query.fill('last-fragment-token');
      await count(page,1);
      const longRow=page.locator('[data-entry-id="long"]');
      const longURL=longRow.locator('.recent-url');
      assert.ok((await longURL.textContent()).endsWith('last-fragment-token'));
      assert.ok(await longURL.evaluate(el=>el.getBoundingClientRect().height<=2*parseFloat(getComputedStyle(el).lineHeight)+1));
      assert(await action(page,'long','restore').isVisible());
      await shot(page,'v10-long-url-narrow-light');
      await query.fill('coast');
      await count(page,2);
      assert.equal(await page.getByRole('button',{name:'Reopen latest web tab'}).count(),0);
      assert.equal(await page.locator('#legacy-hint').isHidden(),true);
      const clear=page.getByRole('button',{name:'Clear closed-tab search'});
      assert(await clear.evaluate(el=>{const r=el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));}));
      await shot(page,'v10-search-narrow-light');
      await clear.click();
      await count(page,5);
      await page.waitForFunction(()=>document.activeElement.id==='q');
      await page.getByRole('searchbox').fill('coast field');
      await count(page,2);
      // In another renderer the selected entry has been consumed: never fall
      // back to URL or neighboring index, refresh and recover keyboard focus.
      await page.evaluate(()=>{
        window.closedRows=window.closedRows.filter(row=>row.id!=='duplicate-a');
        window.failList=true;
      });
      await action(page,'duplicate-a','restore').focus();
      await page.keyboard.press('Enter');
      await page.getByText('That closed tab is no longer available.').waitFor();
      await count(page,1);
      assert.deepEqual((await calls(page)).slice(-2),[['dex:recently-closed-restore','duplicate-a'],['dex:recently-closed-list']]);
      assert.equal(await page.evaluate(()=>document.activeElement.id),'q');
      assert.equal(await action(page,'duplicate-b','restore').count(),1);
      assert.equal(await action(page,'duplicate-a','restore').count(),0);
      await page.getByText('The closed-tab list is unavailable.',{exact:false}).waitFor();
      await page.evaluate(()=>{window.failList=false;window.failAction=true;});
      await page.getByRole('button',{name:'Try again'}).click();
      await count(page,1);
      assert.equal(await page.locator('#q').inputValue(),'coast field');
      await action(page,'duplicate-b','remove').click();
      await page.getByText('The entry could not be removed.').waitFor();
      await count(page,1);
    });
    await check({ width: 360, height: 470, forced:true }, async page=>{
      await count(page,4);
      await action(page,'latest','restore').focus();
      assert.equal(await action(page,'latest','restore').evaluate(node=>getComputedStyle(node).outlineWidth),'2px');
      await shot(page,'v10-keyboard-forced-colors');
    });
    await check({width:480,rows:records},async page=>{
      await count(page,4);
      const latest=page.getByRole('button',{name:'Reopen latest web tab'});
      await latest.press('Enter');
      await count(page,3);
      assert.deepEqual((await calls(page)).at(-1),['dex:recently-closed-restore','latest']);
      await page.evaluate(()=>{window.closedRows=window.closedRows.filter(row=>row.id!=='duplicate-a');});
      await latest.press('Enter');
      await page.getByText('That closed tab is no longer available.').waitFor();
      await count(page,2);
      assert.equal(await action(page,'duplicate-b','restore').count(),1);
      assert.deepEqual((await calls(page)).slice(-2),[
        ['dex:recently-closed-restore','duplicate-a'],['dex:recently-closed-list']]);
      await shot(page,'v09-quick-restore');
    });
    for(const [which, channel] of [
      ['remove','dex:recently-closed-remove'],
      ['restore','dex:recently-closed-restore'],
      ['latest','dex:recently-closed-restore'],
    ]) {
      const select = (page,id) => which==='latest' ? page.locator('#reopen-latest') : action(page,id,which);
      for(const theme of ['light','dark']) {
        await check({width:theme==='light'?390:980,height:490,theme},async page=>{
          await count(page,4);
          await page.evaluate(()=>{
            window.testRepeatedKeys=[];
            document.addEventListener('keydown',event=>{
              if(event.key==='Enter')window.testRepeatedKeys.push([event.repeat,event.isTrusted]);
            },true);
          });
          const mutations = async() => (await calls(page)).filter(([name])=>name!=='dex:recently-closed-list');
          await select(page,'latest').focus();
          await page.keyboard.down('Enter');
          await count(page,3);
          assert(await select(page,'duplicate-a').evaluate(button=>button===document.activeElement));
          await page.keyboard.down('Enter');
          await page.keyboard.down('Enter');
          await page.waitForFunction(()=>window.testRepeatedKeys.length===3);
          await page.keyboard.up('Enter');
          assert.deepEqual(await page.evaluate(()=>window.testRepeatedKeys),[[false,true],[true,true],[true,true]]);
          assert.deepEqual(await mutations(),[[channel,'latest']],which+' only activates once per held key');
          assert.equal(await page.locator('#list [data-entry-id]').count(),3);
          await page.keyboard.press('Enter');
          await count(page,2);
          assert.deepEqual(await mutations(),[[channel,'latest'],[channel,'duplicate-a']]);
        });
      }
    }
    await check({width:390,theme:'light'},async page=>{
      await count(page,4);
      await action(page,'latest','remove').focus();
      await page.keyboard.down('Space');
      await page.keyboard.down('Space');
      await page.keyboard.down('Space');
      assert.equal(await page.locator('#list [data-entry-id]').count(),4);
      await page.keyboard.up('Space');
      await count(page,3);
      assert.deepEqual((await calls(page)).filter(([name])=>name!=='dex:recently-closed-list'),
        [['dex:recently-closed-remove','latest']]);
    });
    await check({ width: 420, rows:[], fail:true }, async page=>{
      await page.getByText('The closed-tab list is unavailable.',{exact:false}).waitFor();
      assert(!await page.getByText('No recently closed tabs').isVisible());
      await shot(page,'v10-retry-state');
      await page.evaluate(()=>{window.failList=false;});
      await page.getByRole('button',{name:'Try again'}).click();
      await page.getByText('No recently closed tabs').waitFor();
      assert(!await page.getByText('No matching closed tabs').isVisible());
    });
    console.log('Recently Closed renderer: order, dates, exact duplicate recovery, local search, stale/failed actions, narrow/forced-colors, held keys and load retry passed.');
  } finally { await browser.close(); }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
