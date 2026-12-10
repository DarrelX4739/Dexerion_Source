'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const ui = require('../../code/src/main/ui-zoom');
const ROOT = path.resolve(__dirname, '../../code');
const read = name => fs.readFileSync(path.join(ROOT,name),'utf8');

test('appearance zoom uses eleven distinct levels and migrates legacy UI without changing website preference', () => {
  assert.deepEqual(ui.FACTORS,[.8,.84,.88,.92,.96,1,1.05,1.10,1.16,1.24,1.32]);
  assert.equal(ui.scale(ui.DEFAULT_LEVEL),1);
  assert.equal(ui.fromSettings({fontSize:'small'}),5);
  assert.equal(ui.fromSettings({fontSize:'medium'}),8);
  assert.equal(ui.fromSettings({fontSize:'large'}),10);
  assert.equal(ui.fromSettings({fontSize:'large',uiZoom:0}),0);
  assert.equal(ui.fromSettings({fontSize:'large',uiZoom:5}),5);
  for(const invalid of [null,undefined,[],{},NaN,Infinity,'0','5',false,-1,11,5.5]) {
    assert.equal(ui.validLevel(invalid),false);
    assert.equal(ui.scale(invalid),1);
  }
  const css=read('assets/text-size.css');
  const factorMap = new Map([...css.matchAll(/data-ui-zoom="(\d+)"\]\s*\{ --dx-ui-scale: (\.?\d+(?:\.\d+)?);/g)]
    .map(([,k,v])=>[Number(k),Number(v)]));
  assert.equal(factorMap.size,10);
  for(const [level,value] of factorMap) assert.equal(ui.scale(level),value);
  assert.match(css, /:not\(\[data-ui-zoom="5"\], \[data-ui-zoom-surface="capture"\]\)/);
  assert.match(css, /iframe\s*\{\s*zoom: calc\(1 \/ var\(--dx-ui-scale\)\)/);
});

test('trusted HTML begins with the selected zoom at 0, 5, and 10 and preserves the stock tag shape', () => {
  const initial='<!doctype html><HtMl lang="en" data-theme="dark"><head></head></HtMl>';
  for(const level of [0,5,10]) {
    const doc=ui.decorateHtml(initial,level);
    assert.equal(doc,'<!doctype html><HtMl data-ui-zoom="'+level+'" lang="en" data-theme="dark"><head></head></HtMl>');
    assert.equal(new JSDOM(doc).window.document.documentElement.dataset.uiZoom,String(level));
  }
  assert.equal(ui.decorateHtml('<html><body></body></html>', '0').match(/data-ui-zoom="5"/)?.[0], 'data-ui-zoom="5"');
  assert.equal(ui.decorateHtml('<htmlx>', 10), '<htmlx>');
});

test('scaled Dexi remains separated from compact/expanded page geometry at normal and very narrow widths', () => {
  assert.equal(ui.suggestionHeight(0,1,400,90),38);
  assert.equal(ui.suggestionHeight(5,1,400,90),48);
  assert.equal(ui.suggestionHeight(10,1,400,150),63);
  assert.equal(ui.suggestionHeight(0,1,37,90),0);
  assert.equal(ui.suggestionHeight(10,1,62,150),0);
  assert.equal(ui.suggestionHeight(10,1,400,118),0);
  assert.equal(ui.assistantWidth(10,432,550,71),303);
  assert.equal(ui.assistantWidth(10,432,650,304),197);
  assert.equal(ui.assistantWidth(10,432,700,304),226);
  for(const zoom of [0,1,2,3,4,6,7,8,9,10]) for(const width of [480,550,650,700,1000,1200]) {
    const scale=ui.scale(zoom);
    for(const rail of [54,230,300]) {
      const dip=Math.round(rail*scale), available=width-dip;
      const minPage=Math.min(176,available*.43);
      assert(width-dip-ui.assistantWidth(zoom,432,width,dip)>=minPage-1);
    }
  }
  const main=read('src/main/browser.js');
  // Site zoom and website reading helpers remain distinct; zoom save stays
  // in the exact trusted Settings frame and uses the existing durable writer.
  assert.match(main,/wc\.setZoomFactor\(factor\)/);
  assert.match(main,/textSize\.bindTabDocuments\(wc, \(\) => S\.settings\.fontSize\)/);
  assert.match(main,/e\.senderFrame !== e\.sender\.mainFrame \|\| !\/\^dexerion/);
  assert.match(main,/requireFlush: Object\.hasOwn\(change, 'uiZoom'\)/);
});

test('compact and expanded rail share the vertical, favicon and unpin sizes without a width lockstep', () => {
  const {createRequire}=require('node:module');
  const css=require.resolve('jsdom');
  const {parse,generate,walk}=createRequire(css)('css-tree');
  const rules=new Map();
  walk(parse(read('src/renderer/tab-rail.css')),{
    visit:'Rule',
    enter(rule){
      const selector=generate(rule.prelude);
      for(const decl of rule.block.children) if(decl.type==='Declaration') {
        const key=selector+'|'+decl.property;
        rules.set(key,[...(rules.get(key)||[]),generate(decl.value).trim()]);
      }
    },
  });
  const rail='body.vertical #tabstrip';
  const get=(selector,property)=>rules.get(selector+'|'+property);
  const shared=(property,token,...selectors)=>{
    assert(get(rail,token)?.length,`Missing shared rail metric ${token}`);
    for(const selector of selectors) assert.deepEqual(get(selector,property),[`var(${token})`],selector);
  };
  shared('height','--rail-pin-row','.compact-pin-button',rail+'.rail-open #rail-active-pin>.tab.pinned');
  shared('grid-auto-rows','--rail-pin-row',rail+'.rail-open #rail-pins');
  assert.equal(get('#compact-pin-toggle','height'),undefined);
  for(const property of ['width','height']){
    shared(property,'--rail-favicon-box','.compact-pin-icon','.starred-shortcut-icon',rail+' .tab :is(.fav,.lat)');
    shared(property,'--rail-favicon-size','.compact-pin-icon img','.starred-shortcut-icon img',rail+' .tab :is(.favimg,.fav>svg)');
    shared(property,'--rail-pin-unpin-target','.compact-pin-remove',rail+' #rail-active-pin .tab-unpin-btn');
    shared(property,'--rail-action-glyph','.compact-pin-remove svg',rail+' #rail-active-pin .tab-unpin-btn svg');
  }
  assert.deepEqual(get(rail+' .tab .tab-select','align-self'),['stretch']);
  assert.equal(get(rail+'.rail-collapsed .tab .tab-select','align-self'),undefined);
  assert.deepEqual(get('#rail-head>button:not(#workspace-btn)','flex'),['none']);
  assert.deepEqual(get('#rail-head button','width'),['32px']);
  assert.equal(get('#tabstrip.rail-open #rail-head>button:not(#workspace-btn)','width'),undefined);
  assert.equal(get(rail+'.rail-collapsed','width')?.at(-1),'var(--tab-compact-width)');
  assert.notEqual(get(rail,'width')?.at(-1),get(rail+'.rail-collapsed','width')?.at(-1));
});

test('real Appearance markup: slider stays in place during input, one write on change, zero, failure and reset', async () => {
  const dom=new JSDOM(read('src/renderer/pages/settings.html'),{
    url:'https://synthetic.test/',runScripts:'outside-only',
  });
  const {window:w}=dom, d=w.document;
  const settings={theme:'dark',accent:'#1f6f6b',searchEngine:'google',fontSize:'large',uiZoom:5};
  const callbacks=new Map(),patches=[];
  let reject=false,reloadReads=0;
  const wait=()=>new Promise(r=>setImmediate(r));
  w.dexerion={
    on(key,fn){callbacks.set(key,[...(callbacks.get(key)||[]),fn]);},
    async invoke(key,patch){
      if(key==='dex:get-state')return {ui:{...settings}};
      if(key==='dex:settings'){reloadReads++;return {...settings};}
      if(key==='dex:settings-save'){
        patches.push(JSON.parse(JSON.stringify(patch)));
        if(reject)throw Error('synthetic');
        Object.assign(settings,patch);
        return {...settings};
      }
      return {};
    },
  };
  try {
    w.eval(read('assets/page-theme.js'));
    for(const script of d.querySelectorAll('script:not([src])')) w.eval(script.textContent);
    await wait();
    const input=d.getElementById('ui-zoom');
    assert.equal(input.labels[0].textContent,'Zoom size');
    assert.equal(input.type,'range');
    assert.equal(input.min,'0');assert.equal(input.max,'10');assert.equal(input.step,'1');
    assert.equal(input.value,'5');assert(!input.disabled);
    input.focus();
    input.value='0';
    input.dispatchEvent(new w.Event('input',{bubbles:true}));
    assert.equal(d.getElementById('ui-zoom-value').textContent,'80%');
    assert.equal(d.documentElement.dataset.uiZoom,'5');
    assert.deepEqual(patches,[]);
    input.dispatchEvent(new w.Event('change',{bubbles:true}));
    await wait();
    assert.equal(d.documentElement.dataset.uiZoom,'0');
    assert.equal(d.activeElement,input);
    assert.equal(settings.fontSize,'large');
    assert.deepEqual(patches,[{uiZoom:0}]);
    reject=true;
    input.value='10';
    input.dispatchEvent(new w.Event('change',{bubbles:true}));
    await wait();
    assert.equal(d.documentElement.dataset.uiZoom,'0');
    assert.equal(input.value,'0');
    reject=false;
    settings.uiZoom=10;
    for(const f of callbacks.get('dex:ui-theme'))f({...settings});
    assert.equal(input.value,'10');
    assert.equal(d.activeElement,input);
    d.getElementById('ui-zoom-reset').click();
    await wait();
    assert.equal(d.documentElement.dataset.uiZoom,'5');
    assert.equal(input.value,'5');
    assert.deepEqual(patches,[{uiZoom:0},{uiZoom:10},{uiZoom:5}]);
    assert.equal(reloadReads,1);
  } finally { w.close(); }
});

test('real settings transaction retains website prefs and reloads an explicitly saved zero', () => {
  const os=require('node:os');
  const Module=require('node:module');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'dex-ui-zoom-test-'));
  const file=path.join(dir,'settings.json');
  const mockApp={getPath(name){return name==='downloads'?path.join(dir,'downloads'):dir;}};
  const load=Module._load;
  let ProfileStore;
  try {
    Module._load=function(name,...args){return name==='electron'?{app:mockApp}:load.call(this,name,...args);};
    ({ProfileStore}=require('../../code/src/main/profile'));
  } finally {Module._load=load;}
  try {
    const legacy={fontSize:'medium',theme:'light',accent:'#1f6f6b',gpuMode:'adaptive',
      searchEngine:'duckduckgo',unrelated:'preserve-opaque-setting'};
    fs.writeFileSync(file,JSON.stringify(legacy));
    const before=new ProfileStore();
    before.load();
    assert.equal(before.data.settings.fontSize,'medium');
    assert.equal(before.data.settings.uiZoom,8);
    assert.equal(before.saveSettingsPatch({uiZoom:0},{requireFlush:true}),true);
    assert.deepEqual(JSON.parse(fs.readFileSync(file,'utf8')),{...legacy,uiZoom:0});
    const after=new ProfileStore();
    after.load();
    assert.equal(after.data.settings.uiZoom,0);
    assert.equal(after.data.settings.fontSize,'medium');
    assert.equal(after.data.settings.searchEngine,'duckduckgo');
    assert.equal(after.data.settings.theme,'light');
    assert.equal(after.data.settings.unrelated,'preserve-opaque-setting');
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});
