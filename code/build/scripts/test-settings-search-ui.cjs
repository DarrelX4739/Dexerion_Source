'use strict';
// Sandboxed renderer fixture. Optional --browser selects a Chromium binary;
// --output retains screenshots. No real profile, providers or external network.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { parseArgs } = require('node:util');
const { chromium } = require('playwright');

const root = path.resolve(__dirname, '../../code');
const url = 'https://dex.test/src/renderer/pages/settings.html';
const args = parseArgs({options: {browser: {type: 'string'}, output: {type: 'string'}}}).values;
const initial = {
  theme: 'dark', accent: '#1f6f6b', skin: 'dexerion', fontSize: 'medium',
  searchEngine: 'duckduckgo', showBookmarksBar: true, downloadDir: '/private/folder-serial',
};
const blockedWrites = [
  'dex:settings-save', 'dex:history-clear', 'dex:login-delete', 'dex:confirm',
  'dex:default-make', 'dex:update-check', 'dex:update-preference', 'dex:new-tab',
  'dex:ai-key-set', 'dex:ai-key-clear', 'dex:ai-test', 'dex:ai-baseurl-set',
  'dex:ai-model-set', 'dex:ai-memory-clear',
];

async function setup(browser, {width, theme = 'dark', forced = false, updates = true}){
  const context = await browser.newContext({
    viewport: {width, height: width < 800 ? 500 : 800},
    hasTouch: width < 980, reducedMotion: 'reduce', forcedColors: forced ? 'active' : 'none',
  });
  const outside = [];
  await context.route('**/*', async route=>{
    const src = new URL(route.request().url());
    if(src.host !== 'dex.test'){outside.push(src.host);return route.abort();}
    const target = path.resolve(root, '.'+src.pathname);
    if(!target.startsWith(root+path.sep))return route.abort();
    const body = await fs.readFile(target).catch(()=>null);
    if(!body)return route.fulfill({status: 404, body: ''});
    const ext = path.extname(target);
    const type = {'.html':'text/html','.css':'text/css','.js':'text/javascript','.png':'image/png','.woff2':'font/woff2'}[ext]||'application/octet-stream';
    return route.fulfill({contentType: type, body: ext === '.html' || ext === '.css'
      ? body.toString().replaceAll('dexerion://assets/','https://dex.test/assets/') : body});
  });
  await context.addInitScript(({prefs,updates})=>{
    window.calls = [];
    window.dexerion = {on(){},async invoke(channel,arg){
      calls.push([channel,arg]);
      switch(channel){
        case 'dex:get-state': return {ui:prefs};
        case 'dex:settings': return {...prefs};
        case 'dex:default-status': return {supported:false};
        case 'dex:update-status': return {supported:updates,build:251};
        case 'dex:release-info': return {name:'Dexerion S1.0.1',version:'1.0.1'};
        case 'dex:logins': return [{origin:'https://sensitive-serial.example',username:'backup-secret-serial'}];
        case 'dex:ai-status': return {hasKey:false,modelsLoaded:true,models:[],allModels:[]};
        case 'dex:memory': return null;
        default: return [];
      }
    }};
  },{prefs:{...initial,theme},updates});
  const page = await context.newPage();
  const errors=[];
  page.on('pageerror', error=>errors.push(error.message));
  return {page,context,errors,outside};
}
const focused = page=>page.evaluate(()=>document.activeElement?.id);
const sectionsOpen = page=>page.locator('.settings-index details').evaluate(node=>node.open);
const active = page=>page.locator('.settings-workbench>.dx-card:visible').getAttribute('id');
const screenshot = (page, name)=>args.output && page.screenshot({path:path.resolve(args.output,name+'.png'),animations:'disabled'});

async function run(browser, options){
  const {page,context,errors,outside}=await setup(browser,options);
  try{
    const query=page.getByRole('searchbox',{name:'Find a setting'});
    const matches=page.locator('.settings-result-link');
    const results=page.locator('#settings-results');
    const index=page.locator('.settings-index');
    await page.goto(url+'#appearance');
    await page.evaluate(()=>document.fonts.ready);
    assert.equal(await active(page),'appearance');
    assert.match(await page.title(),/Settings: Appearance/);
    assert.equal(await sectionsOpen(page),options.width>=980);
    const originalReads=await page.evaluate(()=>calls.filter(([c])=>c==='dex:settings').length);
    await query.fill('HoW do I change the download folder?');
    assert.match(await matches.first().innerText(),/^Download location/);
    assert.equal(await page.locator('.settings-workbench>.dx-card:visible').count(),0);
    await query.press('ArrowDown');
    assert(await matches.first().evaluate(n=>document.activeElement===n));
    await matches.first().press('Enter');
    assert.equal(new URL(page.url()).searchParams.get('setting'),'download-location');
    assert.equal(await active(page),'downloads');
    assert.equal(await focused(page),'dl');
    assert.equal(await page.locator('#dl').inputValue(),initial.downloadDir);
    await page.goBack();
    assert.equal(await active(page),'appearance');
    await page.goForward();
    assert.equal(await active(page),'downloads');
    assert.equal(await focused(page),'dl');
    assert.equal(await page.evaluate(()=>calls.filter(([c])=>c==='dex:settings').length),originalReads);

    await query.fill('bigger text');
    assert.match(await matches.first().innerText(),/^Font size/);
    await query.press('Enter');
    assert.equal(await active(page),'appearance');
    assert.equal(await page.evaluate(()=>document.activeElement?.value),'medium');
    assert.equal(await page.locator('input[name="font-size"]:checked').inputValue(),'medium');
    await query.fill('theme');
    assert.equal(await results.isVisible(),true);
    const scene=options.forced?'forced-colours':options.theme==='light'?'desktop-light':'width-'+options.width;
    await screenshot(page,scene+'-matching-settings');
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);

    await query.fill('backup-secret-serial');
    assert.equal(await page.locator('#settings-no-results').isVisible(),true);
    await query.fill('folder-serial');
    assert.equal(await page.locator('#settings-no-results').isVisible(),true);
    await query.fill('<svg onload=alert(1)>');
    assert.equal(await page.locator('#settings-no-results').isVisible(),true);
    assert.equal(await results.locator('svg').count(),0);
    await screenshot(page,scene+'-no-results');
    await query.press('Escape');
    assert.equal(await focused(page),'settings-query');
    assert.equal(await results.isHidden(),true);
    assert.equal(await active(page),'appearance');
    await query.fill('passwords');
    assert.match(await matches.first().innerText(),/^Passwords/);
    await matches.first().focus();
    await page.keyboard.press('Escape');
    assert.equal(await focused(page),'settings-query');
    assert.equal(await results.isHidden(),true);
    assert.equal(await active(page),'appearance');

    await query.fill('clear browsing history');
    await query.press('Enter');
    assert.equal(await active(page),'privacy');
    assert(await page.locator('#privacy .dx-row').evaluate(n=>document.activeElement===n));
    assert.notEqual(await focused(page),'clear');
    await page.keyboard.press('Enter');
    await query.fill('NVIDIA API key');
    await query.press('Enter');
    assert.equal(await active(page),'assistant');
    assert.notEqual(await focused(page),'aikey');
    await query.fill('check for updates');
    await query.press('Enter');
    assert.equal(await active(page),'auto-update');
    assert.notEqual(await focused(page),'update-check');
    await query.fill('startup updates');
    await query.press('Enter');
    assert.equal(await active(page),'auto-update');
    assert.equal(await focused(page)==='update-auto',options.updates!==false);
    assert.equal(await page.getByRole('link',{name:'Auto Update',exact:true,includeHidden:true}).getAttribute('aria-current'),'page');

    if(options.width<980){
      const summary=index.locator('summary');
      await summary.press('Space');
      assert(await sectionsOpen(page));
      await index.getByRole('link',{name:'Appearance',exact:true}).focus();
      await page.keyboard.press('Escape');
      assert.equal(await sectionsOpen(page),false);
      assert(await summary.evaluate(n=>document.activeElement===n));
      await summary.press('Enter');
      await index.getByRole('link',{name:'Appearance',exact:true}).press('Enter');
      assert.equal(await active(page),'appearance');
      assert.equal(await sectionsOpen(page),false);
      assert(await page.locator('#appearance h3').evaluate(n=>document.activeElement===n));
      await page.setViewportSize({width:1000,height:500});
      await page.waitForFunction(()=>document.querySelector('.settings-index details').open);
      await index.getByRole('link',{name:'Passwords',exact:true}).focus();
      await page.setViewportSize({width:options.width,height:500});
      await page.waitForFunction(()=>!document.querySelector('.settings-index details').open);
      assert(await summary.evaluate(n=>document.activeElement===n));
      await summary.tap();
      assert(await sectionsOpen(page));
      await index.getByRole('link',{name:'Downloads',exact:true}).tap();
      assert.equal(await sectionsOpen(page),false);
      assert.equal(await active(page),'downloads');
      await query.fill('theme');
      await matches.first().tap();
      assert.equal(await active(page),'appearance');
      assert.equal(new URL(page.url()).searchParams.get('setting'),'theme');
    }

    assert.deepEqual(await page.evaluate(keys=>calls.filter(([c])=>keys.includes(c)),blockedWrites),[]);
    await page.goto(url+'?section=appearance&setting=bookmarks');
    assert.equal(await focused(page),'bar');
    assert.equal(await page.locator('#bar').isChecked(),true);
    assert.deepEqual(await page.evaluate(keys=>calls.filter(([c])=>keys.includes(c)),blockedWrites),[]);
    await page.goto(url+'?section=privacy&setting=font-size');
    assert.equal(await active(page),'privacy');
    assert(await page.locator('#privacy h3').evaluate(n=>document.activeElement===n));
    await page.goto(url+'?section=invalid&setting=clear');
    assert.equal(await active(page),'search-settings');
    assert.equal(await query.inputValue(),'');
    assert.deepEqual(await page.evaluate(keys=>calls.filter(([c])=>keys.includes(c)),blockedWrites),[]);
    assert.deepEqual(errors,[]);
    assert.deepEqual(outside,[]);
    console.log(options.width+'px '+(options.theme||'dark')+(options.forced?' forced colours':'')+': search, direct and history routes, action safety and index recovery passed');
  }finally{await context.close();}
}

(async()=>{
  if(args.output)await fs.mkdir(args.output,{recursive:true});
  const browser=await chromium.launch({chromiumSandbox:true,...(args.browser?{executablePath:args.browser}:{})});
  try{
    for(const options of [{width:1200},{width:1200,theme:'light'},{width:480,updates:false},{width:360,forced:true}]){
      await run(browser,options);
    }
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
