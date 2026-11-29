'use strict';

// Runs the actual internal page and shared assets against a fixture bridge
// backed by the real queue store. Electron IPC/native focus is a separate E2E.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');
const { createReadingQueue } = require('../../code/src/main/reading-queue');

const ROOT = path.resolve(__dirname, '../../code');
const SITE = 'https://queue.dex.test';
const TYPES = { '.html':'text/html', '.css':'text/css', '.js':'text/javascript', '.woff2':'font/woff2' };
const FIXTURES = [
  { title:'Celadon glaze notes', url:'https://studio.example/notes#green' },
  { title:'Trail survey reference for the northern valleys and western watersheds: Cedar Basin field notes', url:'https://regional-survey.example/observations/seasonal-hydrology/cedar-basin' },
  { title:'Trail survey reference for the northern valleys and western watersheds: Fern Basin field notes', url:'https://regional-survey.example/observations/seasonal-hydrology/fern-basin' },
  { title:'How morning light changes a landscape', url:'https://darkroom.example/morning-light' },
  { title:'A quiet history of field journals', url:'https://reference.example/journals' },
];
const size = { width:1060, height:780 };
const narrow = { width:320, height:590 };

async function run() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'dex-rq-renderer-'));
  const shots = process.env.DEX_RQ_SHOTS;
  const chromiumSandbox = process.env.DEX_RQ_CHROMIUM_SANDBOX !== '0';
  let browser;
  try {
    browser = await chromium.launch({ executablePath:process.env.CHROMIUM_EXECUTABLE || undefined, chromiumSandbox });
    const queue = createReadingQueue({
      accountDir:id => path.join(profile, id),
      write(file, data) {
        fs.writeFileSync(file + '.tmp', JSON.stringify(data));
        fs.renameSync(file + '.tmp', file);
      },
    });
    const [glaze, trail, otherTrail, , journal] = FIXTURES.map(page => queue.save('default', page).item);
    const external = [], calls = [], jsErrors = [];
    let brokenList = false;
    queue.mark('default', journal.id, true);

    async function scenario({ viewport = size, theme = 'dark', scale = 'small', account = 'default', force = 'none', dpr = 1, osScheme = 'light' } = {}) {
      const ctx = await browser.newContext({ viewport, deviceScaleFactor:dpr, reducedMotion:'reduce', forcedColors:force, colorScheme:osScheme });
      await ctx.route('**/*', async route => {
        const url = new URL(route.request().url());
        if (url.origin !== SITE) { external.push(url.href); return route.abort(); }
        const file = path.resolve(ROOT, '.' + url.pathname);
        if (!file.startsWith(ROOT + path.sep)) return route.abort();
        try {
          const type = path.extname(file);
          let body = fs.readFileSync(file);
          if (type === '.html' || type === '.css') body = body.toString().replaceAll('dexerion://assets/', SITE + '/assets/');
          return route.fulfill({ contentType:TYPES[type], body });
        } catch { return route.fulfill({ status:404, body:'' }); }
      });
      await ctx.exposeBinding('queueBridge', (_, channel, ...args) => {
        calls.push([account, channel, ...args]);
        switch (channel) {
          case 'dex:get-state': return { ui:{ theme, accent:'#1f6f6b', fontSize:scale } };
          case 'dex:reading-list': return brokenList ? { ok:false, error:'Fixture: saved pages could not be loaded.' } : queue.list(account);
          case 'dex:reading-mark': return queue.mark(account, ...args);
          case 'dex:reading-remove': return queue.remove(account, ...args);
          case 'dex:reading-open': return queue.source(account, ...args);
          default: throw Error('Unexpected IPC ' + channel);
        }
      });
      await ctx.addInitScript(() => {
        window.dexerion = { on() {}, invoke:(...args) => window.queueBridge(...args) };
      });
      const page = await ctx.newPage();
      page.setDefaultTimeout(7000);
      page.on('pageerror', e => jsErrors.push(e.message));
      await page.goto(SITE + '/src/renderer/pages/read-later.html');
      await page.waitForFunction(() => document.querySelector('#queue-results').getAttribute('aria-busy') === 'false');
      await page.waitForFunction(scale => document.documentElement.dataset.textSize === scale, scale);
      await page.evaluate(() => document.fonts.ready);
      return { page, ctx };
    }
    async function capture(page, name) {
      if (!shots) return;
      fs.mkdirSync(shots, { recursive:true });
      await page.screenshot({ path:path.join(shots, name + '.png'), fullPage:true, animations:'disabled' });
    }
    const open = (p, id) => p.locator('button[data-action="open"][data-id="' + id + '"]');
    const mark = (p, id) => p.locator('button[data-action="mark"][data-id="' + id + '"]');
    const details = (p, id) => p.locator('button[data-action="details"][data-id="' + id + '"]');
    const spin = p => p.waitForFunction(() => document.querySelector('#queue-results').getAttribute('aria-busy') === 'false');

    const full = await scenario();
    const p = full.page;
    const search = p.getByRole('searchbox', { name:'Search saved pages' });
    await p.getByRole('heading', { name:'Unread', exact:true }).waitFor();
    await p.getByRole('heading', { name:'Finished', exact:true }).waitFor();
    assert.equal(await p.locator('.rq-group').nth(0).locator('li').count(), 4);
    assert.equal(await p.locator('.rq-group').nth(1).locator('li').count(), 1);
    await capture(p, 'reading-queue-dark');

    const scope=p.getByRole('group',{name:'Filter saved pages'});
    const unread=scope.getByRole('button',{name:'Unread',exact:true});
    const finished=scope.getByRole('button',{name:'Finished',exact:true});
    const all=scope.getByRole('button',{name:'All',exact:true});
    assert.equal(await all.getAttribute('aria-pressed'),'true');
    await search.focus();
    for(let tab=0;tab<3;tab++)await p.keyboard.press('Tab');
    assert.equal(await finished.evaluate(el=>document.activeElement===el),true);
    await p.keyboard.press('Space');
    await p.getByRole('heading',{name:'Finished',exact:true}).waitFor();
    assert.equal(await finished.getAttribute('aria-pressed'),'true');
    const selectedDesktop=await finished.evaluate(el=>({
      keyboard:el.matches(':focus-visible'),outline:parseFloat(getComputedStyle(el).outlineWidth)>=2,
      marker:parseFloat(getComputedStyle(el,'::after').height)>=1.5,
      colour:getComputedStyle(el,'::after').backgroundColor
    }));
    assert.deepEqual({...selectedDesktop,colour:Boolean(selectedDesktop.colour&&
      selectedDesktop.colour!=='transparent'&&selectedDesktop.colour!=='rgba(0, 0, 0, 0)')},
      {keyboard:true,outline:true,marker:true,colour:true});
    assert.equal(await p.locator('.rq-source').count(),1);
    await search.fill('Journals reference.example');
    assert.equal(await open(p,journal.id).count(),1);
    await search.dispatchEvent('keydown',{key:'Escape',isComposing:true,keyCode:229,bubbles:true});
    assert.equal(await search.inputValue(),'Journals reference.example');
    await p.getByRole('button',{name:'Clear saved-page search'}).click();
    assert.equal(await search.inputValue(),'');
    assert.equal(await search.evaluate(el=>el===document.activeElement),true);
    assert.equal(await finished.getAttribute('aria-pressed'),'true');
    await unread.press('Enter');
    assert.equal(await p.locator('.rq-source').count(),4);
    await mark(p,trail.id).press('Space');
    await mark(p,trail.id).waitFor({state:'detached'});
    assert.equal(await unread.getAttribute('aria-pressed'),'true');
    assert.equal(await p.locator('.rq-source').count(),3);
    assert.equal(await p.evaluate(()=>document.activeElement.dataset.action),'mark');
    await finished.press('Enter');
    await mark(p,trail.id).press('Space');
    await mark(p,trail.id).waitFor({state:'detached'});
    assert.equal(await finished.getAttribute('aria-pressed'),'true');
    await all.press('Enter');
    assert.equal(await p.locator('.rq-source').count(),5);

    await search.fill('CELADON');
    assert.equal(await p.locator('.rq-source').count(), 1);
    assert.equal(await open(p, glaze.id).count(), 1);
    await search.fill('reference.example');
    assert.equal(await p.locator('.rq-source').count(), 1);
    assert.equal(await open(p, journal.id).count(), 1);
    await search.press('Enter');
    assert.equal(calls.filter(([, channel]) => channel === 'dex:reading-open').length, 0, 'Typing never navigates');
    await open(p, journal.id).focus();
    await open(p, journal.id).press('Enter');
    await spin(p);
    assert.deepEqual(calls.at(-1), ['default', 'dex:reading-open', journal.id]);
    assert.equal(queue.list('default').items.find(item => item.id === journal.id).finished, true);
    await search.fill('no such source');
    await p.getByRole('heading', { name:'No matching pages' }).waitFor();
    await capture(p, 'reading-queue-no-matches');
    await search.fill('');

    await mark(p, trail.id).focus();
    await mark(p, trail.id).press('Space');
    await p.waitForFunction(id => document.querySelector(`[data-action="mark"][data-id="${id}"]`)?.textContent === 'Mark unread', trail.id);
    assert.equal(await mark(p, trail.id).evaluate(b => b === document.activeElement), true);
    await mark(p, trail.id).press('Space');
    await p.waitForFunction(id => document.querySelector(`[data-action="mark"][data-id="${id}"]`)?.textContent === 'Mark finished', trail.id);
    assert.equal(queue.list('default').items.find(item => item.id === trail.id).finished, false);
    await full.ctx.close();

    for (const settings of [
      { viewport:narrow, scale:'large', dpr:1.25 },
      { viewport:narrow, scale:'large', theme:'light' },
      { viewport:narrow, scale:'large', force:'active' },
      { viewport:narrow, scale:'large', force:'active', osScheme:'dark', theme:'light' },
      { viewport:narrow, scale:'small' },
    ]) {
      const { page, ctx } = await scenario(settings);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth === innerWidth), true);
      await page.getByRole('group',{name:'Filter saved pages'}).getByRole('button',{name:'Finished',exact:true}).focus();
      await capture(page,'reading-scope-'+(settings.force?'forced-'+settings.osScheme:settings.theme||settings.scale));
      const allFilter=page.getByRole('group',{name:'Filter saved pages'}).getByRole('button',{name:'All',exact:true});
      await page.getByRole('searchbox',{name:'Search saved pages'}).focus();
      await page.keyboard.press('Tab');
      const scopeState=await allFilter.evaluate((el,forced)=>({focused:el===document.activeElement,
        keyboard:el.matches(':focus-visible'),outline:parseFloat(getComputedStyle(el).outlineWidth)>=2,
        selected:forced?getComputedStyle(el).textDecorationLine.includes('underline'):
          getComputedStyle(el,'::after').height==='2px'}),Boolean(settings.force));
      assert.deepEqual(scopeState,{focused:true,keyboard:true,outline:true,selected:true},JSON.stringify(settings));
      if (settings.force) {
        const contrast = await page.evaluate(() => {
          const luma = color => color.match(/\d+/g).slice(0, 3)
            .map(n => Number(n) / 255)
            .map(n => n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4)
            .reduce((sum, n, index) => sum + n * [.2126, .7152, .0722][index], 0);
          const ratio = (fg, bg) => {
            const [light, dark] = [luma(fg), luma(bg)].sort((a, b) => b - a);
            return (light + .05) / (dark + .05);
          };
          const canvas = getComputedStyle(document.body).backgroundColor;
          const field = getComputedStyle(document.querySelector('#queue-search'));
          return [
            ...['h1', '.rq-source b', '.rq-site', '.rq-route', '.rq-action']
              .map(selector => ratio(getComputedStyle(document.querySelector(selector)).color, canvas)),
            ratio(field.color, field.backgroundColor),
          ];
        });
        assert.ok(contrast.every(ratio => ratio >= 4.5), 'Forced-colors text contrast: ' + contrast.join(', '));
      }
      const lines = await open(page, trail.id).locator('b').evaluate(b => {
        const style = getComputedStyle(b);
        return { height:b.clientHeight, lineHeight:parseFloat(style.lineHeight), font:style.fontSize, adjustment:style.fontSizeAdjust };
      });
      assert.ok(Math.abs(lines.height - lines.lineHeight * 2) < 2, JSON.stringify(lines));
      assert.equal(lines.font, '13px', 'The shared adjustment does not stack with a local font-size multiplier');
      assert.equal(lines.adjustment, settings.scale === 'large' ? 'ic-height 1.32' : 'none');
      assert.equal(await open(page, trail.id).locator('.rq-route').innerText(), '…/seasonal-hydrology/cedar-basin');
      assert.equal(await open(page, otherTrail.id).locator('.rq-route').innerText(), '…/seasonal-hydrology/fern-basin');

      const disclosure = details(page, trail.id);
      await open(page, trail.id).focus();
      await page.keyboard.press('Tab');
      assert.equal(await disclosure.evaluate(el => el === document.activeElement && el.matches(':focus-visible')), true);
      const navigationCalls = calls.filter(([, channel]) => channel === 'dex:reading-open').length;
      await page.keyboard.press('Enter');
      const panel = page.locator('#' + await disclosure.getAttribute('aria-controls'));
      assert.equal(await disclosure.getAttribute('aria-expanded'), 'true');
      assert.equal(await panel.isVisible(), true);
      assert.equal(await panel.locator('dd').nth(0).innerText(), trail.title);
      assert.equal(await panel.locator('dd').nth(1).innerText(), trail.url);
      assert.equal(await disclosure.evaluate(el => el === document.activeElement), true);
      assert.ok(await panel.evaluate(el => {
        const {top} = el.getBoundingClientRect();
        return top >= 0 && top < innerHeight - 16 && document.activeElement.getBoundingClientRect().top >= 0;
      }), 'The expanded detail and its focused control both stay in the viewport');
      assert.equal(calls.filter(([, channel]) => channel === 'dex:reading-open').length, navigationCalls);
      if (settings.dpr) await capture(page, 'reading-queue-narrow-details');
      await page.keyboard.press('Space');
      assert.equal(await disclosure.getAttribute('aria-expanded'), 'false');
      assert.equal(await panel.isVisible(), false);

      const remove = page.locator(`[data-action="remove"][data-id="${trail.id}"]`);
      await mark(page, trail.id).focus();
      await page.keyboard.press('Tab');
      const focus = await remove.evaluate(el => {
        const r = el.getBoundingClientRect();
        return {
          rect:r.toJSON(), viewport:[innerWidth,innerHeight], height:r.height,
          outlined:getComputedStyle(el).outlineStyle === 'solid',
          hit:el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)),
          active:el === document.activeElement,
        };
      });
      assert.ok(focus.active && focus.outlined && focus.hit && focus.height >= 24 &&
        focus.rect.left >= 0 && focus.rect.right <= focus.viewport[0] &&
        focus.rect.top >= 0 && focus.rect.bottom <= focus.viewport[1],
      'keyboard focus is visible and the actual narrow button is not occluded: ' + JSON.stringify(focus));
      await capture(page, settings.force ? ('reading-queue-forced' + (settings.osScheme ? '-' + settings.osScheme : '')) : settings.theme ?
        'reading-queue-narrow-light' : settings.dpr ? 'reading-queue-narrow-dark' : 'reading-queue-narrow-small');
      await ctx.close();
    }

    const narrowSolo = await scenario({ viewport:narrow, scale:'large' });
    const narrowPage = narrowSolo.page;
    await narrowPage.getByRole('searchbox').fill('celadon');
    await narrowPage.getByRole('button', { name:/^Remove: Celadon/ }).focus();
    await narrowPage.getByRole('button', { name:/^Remove: Celadon/ }).press('Space');
    await narrowPage.getByRole('heading', { name:'No matching pages' }).waitFor();
    assert.equal(await narrowPage.evaluate(() => document.activeElement.id), 'queue-search');
    assert.equal(queue.source('default', glaze.id).ok, false);
    await narrowSolo.ctx.close();

    const empty = await scenario({ account:'other' });
    await empty.page.getByRole('heading', { name:'Nothing saved yet' }).waitFor();
    await capture(empty.page, 'reading-queue-empty');
    await empty.ctx.close();
    brokenList = true;
    const error = await scenario();
    await error.page.getByRole('alert').getByText('Fixture: saved pages could not be loaded.').waitFor();
    assert.equal(await error.page.getByRole('heading', { name:'Nothing saved yet' }).count(), 0);
    await capture(error.page, 'reading-queue-load-error');
    brokenList = false;
    await error.page.getByRole('button', { name:'Try again' }).focus();
    await error.page.getByRole('button', { name:'Try again' }).press('Enter');
    await error.page.getByRole('heading', { name:'Unread', exact:true }).waitFor();
    assert.equal(await error.page.evaluate(() => document.activeElement.id), 'queue-search');
    await error.ctx.close();

    const untrusted = queue.save('default', {
      title:'<!doctype html><img src=https://never-fetch.example/img onerror=alert(1)>',
      url:'https://example.co/literal',
    }).item;
    const security = await scenario();
    assert.equal(await open(security.page, untrusted.id).locator('img').count(), 0, 'Web text is not HTML');
    assert.match(await open(security.page, untrusted.id).innerText(), /<img src=https/);
    await security.ctx.close();

    assert.deepEqual(jsErrors, []);
    assert.deepEqual(external, [], 'No remote fetch or navigation from the fixture renderer');
    console.log('V07/V08 production HTML + store: sections, keyboard mark/unmark, title/site search, open by stable ID, remove and focus fallback, narrow two-line titles and path disclosure, shared text sizing, alternate theme/forced colors, empty/error retry, no off-fixture requests. Chromium sandbox:', chromiumSandbox);
  } finally {
    try { if (browser) await browser.close(); }
    finally { fs.rmSync(profile, { recursive:true, force:true }); }
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
