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

async function setup(browser, {width, theme = 'dark', forced = false, updates = true, provider = false, fontSize = initial.fontSize}){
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
  await context.addInitScript(({prefs,updates,provider})=>{
    const model='nvidia/llama-3.3-nemotron-super-49b-v1.5-long-context-chat-fixture';
    const connected={ok:true,hasKey:true,keyMasked:'•••• fixture',model,modelAvailable:true,
      modelsLoaded:true,models:[model],allModels:[model,'nvidia/alternate-model'],providers:[{active:true}]};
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
        case 'dex:ai-status': return provider?connected:{hasKey:false,modelsLoaded:true,models:[],allModels:[]};
        case 'dex:ai-models-refresh': return connected;
        case 'dex:memory': return null;
        default: return [];
      }
    }};
  },{prefs:{...initial,theme,fontSize},updates,provider});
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
    assert.ok(await matches.count()>=2);
    assert.equal(await matches.first().locator('strong').textContent(),'theme');
    await query.dispatchEvent('keydown',{key:'ArrowDown',isComposing:true,keyCode:229,bubbles:true});
    assert.equal(await focused(page),'settings-query');
    await query.dispatchEvent('keydown',{key:'Escape',isComposing:true,keyCode:229,bubbles:true});
    assert.equal(await query.inputValue(),'theme');
    await query.press('ArrowUp');
    assert(await matches.last().evaluate(n=>n===document.activeElement));
    await page.keyboard.press('Home');
    assert(await matches.first().evaluate(n=>n===document.activeElement));
    await page.keyboard.press('ArrowDown');
    assert(await matches.nth(1).evaluate(n=>n===document.activeElement));
    await page.keyboard.press('End');
    assert(await matches.last().evaluate(n=>n===document.activeElement));
    await page.keyboard.press('Home');
    await page.keyboard.press('ArrowUp');
    assert.equal(await focused(page),'settings-query');
    assert.equal(await page.locator('#settings-key-help').isVisible(),options.width>=640);
    const scene=options.forced?'forced-colours':options.theme==='light'?'desktop-light':'width-'+options.width;
    await screenshot(page,scene+'-matching-settings');
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);

    await query.fill('backup-secret-serial');
    assert.equal(await page.locator('#settings-no-results').isVisible(),true);
    await query.fill('folder-serial');
    assert.equal(await page.locator('#settings-no-results').isVisible(),true);
    await query.fill('<svg onload=alert(1)>');
    assert.equal(await page.locator('#settings-no-results').isVisible(),true);
    assert.equal(await page.locator('#settings-key-help').isVisible(),false);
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

async function modelControls(page){
  const detail=await page.locator('#assistant .dx-row').filter({has:page.locator('#aimodel')}).evaluate(model=>{
    const r=model.getBoundingClientRect();
    const card=model.closest('.dx-card').getBoundingClientRect();
    return [...model.querySelectorAll('select,button,input')].map(control=>{
      const b=control.getBoundingClientRect();
      const xPoints=[.2,.5,.8].map(fraction=>b.left+b.width*fraction);
      const hits=xPoints.map(x=>{
        const hit=document.elementFromPoint(x,b.top+b.height/2);
        return hit?.id||hit?.tagName||null;
      });
      return {id:control.id,enabled:!control.disabled,width:b.width,height:b.height,
        left:b.left,right:b.right,top:b.top,bottom:b.bottom,hits,
        rowLeft:r.left,rowRight:r.right,cardLeft:card.left,cardRight:card.right,
        widthLimit:document.documentElement.clientWidth,heightLimit:innerHeight};
    });
  });
  for(const c of detail){
    assert.equal(c.enabled,true,JSON.stringify(c));
    assert(c.width>=24&&c.height>=24,JSON.stringify(c));
    assert(c.left>=Math.max(0,c.rowLeft,c.cardLeft)-.5&&c.right<=Math.min(c.widthLimit,c.rowRight,c.cardRight)+.5,JSON.stringify(c));
    assert(c.top>=0&&c.bottom<=c.heightLimit,JSON.stringify(c));
    assert.deepEqual(c.hits,[c.id,c.id,c.id],JSON.stringify(c));
  }
  return detail;
}

async function connectedModel(browser,options){
  const {page,context,errors,outside}=await setup(browser,{...options,provider:true,fontSize:'large'});
  try{
    const tone=options.forced?'forced-colours':options.theme;
    const name=options.width+'-large-'+tone;
    const direct=url+'?section=assistant&setting=model';
    const query=page.getByRole('searchbox',{name:'Find a setting'});
    const model=page.getByRole('combobox',{name:'Model',exact:true});
    const refresh=page.getByRole('button',{name:'Refresh models',exact:true});
    const row=page.locator('#assistant .dx-row').filter({has:model});
    const reveal=async route=>{
      await page.evaluate(()=>document.fonts.ready);
      await page.waitForFunction(()=>!document.getElementById('aimodel').disabled);
      assert.equal(await active(page),'assistant');
      assert.equal(await page.locator('html').getAttribute('data-text-size'),'large');
      assert.equal(await page.locator('html').getAttribute('data-theme'),options.theme);
      assert.equal(await row.getAttribute('data-settings-hit'),'');
      await row.evaluate(node=>node.scrollIntoView({block:'center',inline:'nearest'}));
      await screenshot(page,name+'-model-'+route);
      return modelControls(page);
    };
    await page.goto(direct);
    const directBounds=await reveal('direct');
    assert(await row.evaluate(n=>n.contains(document.activeElement)));
    assert.deepEqual(await page.evaluate(keys=>calls.filter(([c])=>keys.includes(c)||c==='dex:ai-models-refresh'),blockedWrites),[]);

    await page.goto(url+'?section=appearance');
    await page.waitForFunction(()=>!document.getElementById('aimodel').disabled);
    await query.fill('custom model');
    const result=page.getByRole('link',{name:'Model Assistant',exact:true});
    await result.tap();
    assert.equal(new URL(page.url()).searchParams.get('setting'),'model');
    assert.equal(await focused(page),'aimodel');
    const searchBounds=await reveal('search');
    assert.deepEqual(await page.evaluate(keys=>calls.filter(([c])=>keys.includes(c)||c==='dex:ai-models-refresh'),blockedWrites),[]);

    // Hit-test first, then exercise the existing handler at the rendered
    // button center against the temporary provider (no credentials/network).
    await refresh.tap();
    await page.waitForFunction(()=>calls.filter(([c])=>c==='dex:ai-models-refresh').length===1);
    assert.deepEqual(await page.evaluate(keys=>calls.filter(([c])=>keys.includes(c)),blockedWrites),[]);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    assert.deepEqual(errors,[]);
    assert.deepEqual(outside,[]);
    console.log(name+': connected Model direct + finder bounds and hit-testing passed',JSON.stringify({
      direct:directBounds.map(c=>[c.id,Math.round(c.left),Math.round(c.right)]),
      search:searchBounds.map(c=>[c.id,Math.round(c.left),Math.round(c.right)]),
    }));
  }finally{await context.close();}
}

(async()=>{
  if(args.output)await fs.mkdir(args.output,{recursive:true});
  const browser=await chromium.launch({chromiumSandbox:true,...(args.browser?{executablePath:args.browser}:{})});
  try{
    for(const options of [{width:1200},{width:1200,theme:'light'},{width:480,updates:false},{width:360,forced:true}]){
      await run(browser,options);
    }
    for(const options of [
      {width:480,theme:'light'},{width:360,theme:'light'},
      {width:480,theme:'dark'},{width:360,theme:'dark'},{width:360,theme:'dark',forced:true},
    ])await connectedModel(browser,options);
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
