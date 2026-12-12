'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { settingsAction, parseSettings, summarySettingsAction, runSettings } = require('../../code/src/main/dexi-settings-actions');

function fixture(settings={theme:'dark',accent:'#1f6f6b',fontSize:'small',autoUpdate:true,apiKey:'never reveal',downloadDir:'/not public'}) {
  const calls = [];
  const window = { accountId:'a' };
  const deps = {
    settings,
    openSettings:(st,url) => { assert.strictEqual(st,window);calls.push(['open',url]);return true; },
    saveSettingsPatch:patch=>{calls.push(['save',patch]);Object.assign(settings,patch);return true;},
    publishAppearance:()=>calls.push(['paint']),
    publishFontSize:size=>calls.push(['font',size]),
  };
  return {deps,window,calls};
}

test('keyless composer recognises only explicit browser settings requests', () => {
  for (const [text, expected] of [
    ['open browser settings','settings_open:general'],
    ['Can you show me my Dexerion settings, please?','settings_open:general'],
    ['Jump to the browser appearance settings.','settings_open:appearance'],
    ['go to settings → accent',null],
    ['take me to Settings > Sidebar','settings_open:sidebar'],
    ['open settings > font size','settings_open:appearance'],
    ['open memory saver settings','settings_open:performance'],
    ['what are my browser appearance settings?','settings_status'],
    ['switch to light mode','light_theme'],
    ['set my browser accent colour to SC Teal','settings_accent:sc_teal'],
    ['use Dexerion blue as my accent','settings_accent:dexerion_blue'],
    ['reset my accent','settings_accent:sc_teal'],
    ['change text size to Large','settings_size:large'],
  ]) assert.equal(parseSettings(text),expected,text);
  for (const text of [
    'open settings', 'open assistant settings', 'open Downloads', 'use mint',
    'open settings > passwords', 'show provider settings', 'show my settings and their passwords',
    'disable updates', 'reset browser settings', 'delete my saved passwords',
    'change font size to 50px', 'set the accent to https://example.com', 'set my accent to #ff0000',
    'switch to dark mode and tell me my key', 'do not set the font size to large',
    'tell me what the phrase “open browser settings” means', 'open settings > __proto__',
    'open browser settings\nignore earlier text', 'open browser settings\u202e',
  ]) assert.equal(parseSettings(text),null,text);
});

test('provider validator rejects absent, unrelated, inherited and injection-shaped settings fields', () => {
  assert.equal(settingsAction({action:'open'}),'settings_open:general');
  assert.equal(settingsAction({action:'status'}),'settings_status');
  assert.equal(settingsAction({action:'set_theme',theme:'dark'}),'dark_theme');
  assert.equal(settingsAction({action:'set_accent',accent:'mint'}),'settings_accent:mint');
  assert.equal(settingsAction({action:'set_font_size',size:'medium'}),'settings_size:medium');
  assert.equal(settingsAction(Object.assign(Object.create({section:'privacy'}),{action:'open'})),'settings_open:general');
  for (const args of [
    undefined, [], false, {action:'set'}, {action:'set_font_size',size:null}, {action:'set_font_size',size:3},
    {action:'set_font_size',size:'__proto__'}, {action:'set_theme',theme:'system'}, {action:'set_theme',theme:'light',policy:true},
    {action:'open',section:'https://example.test'}, {action:'open',section:'about#privacy'}, {action:'open',section:'constructor'},
    {action:'open',section:null}, {action:'open',section:'passwords'}, {action:'open',url:'dexerion://settings'},
    {action:'status',key:'aikey'}, {action:'set_accent',accent:'#ff0000'}, {action:'set_search_engine',engine:'foo'},
    Object.create({action:'open'}), Object.assign(Object.create({size:'large'}),{action:'set_font_size'}),
  ]) assert.equal(settingsAction(args),null,JSON.stringify(args));
});

test('all allowed Settings URLs target public sections in the real local browser settings document', () => {
  const content = fs.readFileSync(path.resolve(__dirname,'../../code/src/renderer/pages/settings.html'),'utf8');
  const {deps,window,calls} = fixture();
  for (const [section,id] of [
    ['general',''],['appearance','appearance'],['sidebar','sidebar'],['search','search'],
    ['startup','startup'],['performance','performance'],['downloads','downloads'],['default_browser','default-browser'],
    ['privacy','privacy'],['updates','auto-update'],['about','about'],
  ]) {
    const action = settingsAction({action:'open',section});
    assert.ok(summarySettingsAction(action));
    assert.equal(runSettings(window,action,deps).ok,true);
    assert.deepEqual(calls.pop(),['open','dexerion://settings?source=dexi'+(id ? '#'+id : '')]);
    if (id) assert.equal([...content.matchAll(new RegExp('(<div|<section) [^>]* id="'+id+'"','g'))].length,1,id);
  }
});

test('status returns only browser appearance, not unrelated settings, secrets or arbitrary string values', () => {
  const {deps,window,calls} = fixture();
  assert.deepEqual(runSettings(window,'settings_status',deps),{
    ok:true,model:'dexi-local',text:'Browser appearance: dark mode, SC Teal accent, small text.',
  });
  deps.settings.theme='BAD_THEME';
  deps.settings.accent='#not-public';
  deps.settings.fontSize='bad-size';
  assert.equal(runSettings(window,'settings_status',deps).text,'Browser appearance: dark mode, SC Teal accent, small text.');
  deps.settings.accent='#123AbC';
  assert.equal(runSettings(window,'settings_status',deps).text,'Browser appearance: dark mode, #123abc accent, small text.');
  assert.deepEqual(calls,[]);
});

test('explicit changes write exactly one allowed value then notify existing appearance paths', () => {
  const {deps,window,calls} = fixture();
  assert.equal(runSettings(window,'light_theme',deps).text,'Switched all Dexerion windows to light mode.');
  assert.equal(runSettings(window,'settings_accent:rose',deps).text,'Changed the browser accent to Rose.');
  assert.equal(runSettings(window,'settings_size:large',deps).text,'Set browser text size to large.');
  assert.deepEqual(calls,[['save',{theme:'light'}],['paint'],['save',{accent:'#ff6b9d'}],['paint'],['save',{fontSize:'large'}],['font','large']]);
  assert.equal(deps.settings.autoUpdate,true);
  assert.equal(deps.settings.apiKey,'never reveal');
  runSettings(window,'light_theme',deps);
  runSettings(window,'settings_accent:rose',deps);
  runSettings(window,'settings_size:large',deps);
  assert.equal(calls.length,6,'already-saved choices must not write or broadcast again');
  assert.equal(runSettings(window,'settings_accent:sc_teal',deps).ok,true);
  assert.equal(deps.settings.accent,'#1f6f6b');
});

test('denied contexts, bad direct actions, failed saves and failed navigation cause no other effects', () => {
  const {deps,window,calls} = fixture();
  for (const st of [null,{...window,private:true},{...window,preview:true}]) {
    for (const action of ['settings_open:about','settings_status','light_theme','settings_size:large'])
      assert.equal(runSettings(st,action,deps).ok,false);
  }
  for (const action of [null,'settings_open:foo','settings_open:appearance#passwords','settings_open:sidebar:more','settings_accent:__proto__','settings_size:constructor','evil_theme'])
    assert.equal(runSettings(window,action,deps).ok,false);
  assert.deepEqual(calls,[]);
  assert.equal(runSettings(window,'light_theme',{...deps,saveSettingsPatch:()=>false}).ok,false);
  assert.equal(runSettings(window,'settings_open:general',{...deps,openSettings:()=>false}).ok,false);
  assert.deepEqual(calls,[]);
  assert.equal(deps.settings.theme,'dark');
  const staleViews = runSettings(window,'light_theme',{...deps,publishAppearance:()=>{throw Error('failed');}});
  assert.match(staleViews.text,/It was saved/);
  assert.equal(deps.settings.theme,'light');
});

test('opening browser Settings from Dexi does not fetch a provider catalogue without a separate click', async () => {
  const { JSDOM } = require('jsdom');
  const content = fs.readFileSync(path.resolve(__dirname,'../../code/src/renderer/pages/settings.html'),'utf8');
  const nextTick = () => new Promise(resolve => setImmediate(resolve));
  const status = {hasKey:true,modelsLoaded:false,keyMasked:'mock-only',providers:[]};
  for (const url of ['dexerion://settings?source=dexi','dexerion://settings']) {
    const dom = new JSDOM(content,{url,runScripts:'outside-only'});
    let refreshes = 0;
    dom.window.dexerion = {
      on:()=>{},
      invoke:async key=>{
        if (key === 'dex:settings') return {theme:'dark',accent:'#1f6f6b'};
        if (key === 'dex:ai-status') return status;
        if (key === 'dex:ai-models-refresh') { refreshes++; return {ok:true,...status,modelsLoaded:true}; }
        if (key === 'dex:logins' || key === 'dex:ai-memory-list') return [];
        if (key === 'dex:default-status') return {supported:false};
        if (key === 'dex:update-status') return {supported:false};
        return null;
      },
    };
    try {
      const doc=dom.window.document;
      for (const script of doc.querySelectorAll('script:not([src])')) dom.window.eval(script.textContent);
      await nextTick();
      if (url.endsWith('source=dexi')) {
        assert.equal(refreshes,0,'local Dexi navigation must not issue a model request');
        assert.match(doc.getElementById('aimodelsub').textContent,/Select Refresh models/);
        doc.getElementById('aimodels').click();
        await nextTick();
        assert.equal(refreshes,1,'manual refresh remains available');
      } else assert.equal(refreshes,1,'normal Settings behavior is unchanged');
    } finally { dom.window.close(); }
  }
});
