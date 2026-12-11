'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const ui = require('../../code/src/main/ui-zoom');
const ROOT = path.resolve(__dirname, '../../code');
const read = name => fs.readFileSync(path.join(ROOT,name),'utf8');

test('appearance Sizing uses eleven distinct levels and migrates legacy UI without changing website preference', () => {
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
  assert.doesNotMatch(css, /(?:^|[;{])\s*zoom\s*:/m);
  assert.doesNotMatch(css, /iframe\s*\{/);
  assert(!css.includes('\\n'), 'CSS must contain real line breaks');
  const {sheet} = new JSDOM('<style>'+css+'</style>').window.document.querySelector('style');
  const iconRule = [...sheet.cssRules].flatMap(rule => [...(rule.cssRules || [])]).find(rule => rule.selectorText?.endsWith('svg[width="16"])'));
  assert.match(iconRule?.style.getPropertyValue('width') || '', /calc\(16px/);
  assert.match(css, /svg\[width="16"\][\s\S]{0,80}calc\(16px \* var\(--dx-ui-scale/);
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

test('Dexi opens 25% wider while keeping custom widths and explicitly resized values', () => {
  assert.equal(ui.assistantSavedWidth(undefined), 540);
  assert.equal(ui.assistantSavedWidth({width:432,widthSizeVersion:2}), 540);
  assert.equal(ui.assistantSavedWidth({width:480}), 540);
  assert.equal(ui.assistantSavedWidth({width:480,widthSizeVersion:2}), 480);
  assert.equal(ui.assistantSavedWidth({width:432,widthSizeVersion:3}), 432);
  assert.equal(ui.assistantSavedWidth({width:389,widthSizeVersion:2}), 389);
  assert.equal(ui.assistantSavedWidth({width:600,widthSizeVersion:2}), 600);
  assert.equal(ui.assistantSavedWidth({width:900,widthSizeVersion:3}), 720);
  assert.equal(ui.assistantSavedWidth({width:20,widthSizeVersion:3}), 320);
  assert.equal(ui.assistantWidth(5,540,1200,54),540);
  assert.equal(ui.assistantWidth(10,540,1600,71),713);
  const shell=read('src/renderer/shell.css');
  assert.match(shell,/--dx-dexi-type:calc\(var\(--dx-ui-scale, 1\) \* 1\.25\)/);
  assert.match(shell,/font-size:calc\(12\.6px \* var\(--dx-dexi-type/);
});

test('scaled Dexi remains separated from compact/expanded page geometry at normal and very narrow widths', () => {
  assert.equal(ui.suggestionHeight(0,1,400,90),38);
  assert.equal(ui.suggestionHeight(5,1,400,90),48);
  assert.equal(ui.suggestionHeight(10,1,400,150),63);
  assert.equal(ui.suggestionHeight(0,1,37,90),0);
  assert.equal(ui.suggestionHeight(10,1,62,150),0);
  assert.equal(ui.suggestionHeight(10,1,400,118),0);
  assert.equal(ui.assistantWidth(10,540,550,71),303);
  assert.equal(ui.assistantWidth(10,540,650,304),197);
  assert.equal(ui.assistantWidth(10,540,700,304),226);
  for(const zoom of [0,1,2,3,4,6,7,8,9,10]) for(const width of [480,550,650,700,1000,1200]) {
    const scale=ui.scale(zoom);
    for(const rail of [54,230,300]) {
      const dip=Math.round(rail*scale), available=width-dip;
      const minPage=Math.min(176,available*.43);
      assert(width-dip-ui.assistantWidth(zoom,540,width,dip)>=minPage-1);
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
  assert.deepEqual(get('#rail-head button','width'),['calc(32px*var(--dx-ui-scale, 1))']);
  assert.equal(get('#tabstrip.rail-open #rail-head>button:not(#workspace-btn)','width'),undefined);
  assert.equal(get(rail+'.rail-collapsed','width')?.at(-1),'var(--tab-compact-width)');
  assert.notEqual(get(rail,'width')?.at(-1),get(rail+'.rail-collapsed','width')?.at(-1));
});

test('Sizing styles keep native high contrast, a full track hit target and a thumb-only focus ring', () => {
  const {window:w}=new JSDOM(read('src/renderer/pages/settings.html'));
  try {
    const css=[...w.document.querySelector('style').sheet.cssRules];
    const find=(list,selector)=>[...list].find(rule=>rule.selectorText===selector)?.style;
    const inColors=mode=>css.find(rule=>rule.conditionText===`(forced-colors: ${mode})`).cssRules;
    const track='#ui-zoom::-webkit-slider-runnable-track';
    const thumb='#ui-zoom::-webkit-slider-thumb';
    const focus='#ui-zoom:focus-visible';
    assert.match(find(css,'#ui-zoom').getPropertyValue('--sizing-hit'), /^max\(24px,/);
    assert.equal(find(css,'#ui-zoom:focus').getPropertyValue('box-shadow'),'none');
    const normal=inColors('none');
    assert.equal(find(normal,'#ui-zoom').getPropertyValue('appearance'),'none');
    assert.match(find(normal,'#ui-zoom').getPropertyValue('--sizing-rest'),/var\(--pfg\).*var\(--pcard\)/);
    assert.equal(find(normal,track).getPropertyValue('height'),'var(--sizing-hit)');
    assert.match(find(normal,track).getPropertyValue('background'),/var\(--sizing-fill\).*var\(--sizing-rest\)/);
    assert.equal(find(normal,thumb).getPropertyValue('border-radius'),'50%');
    assert.match(find(normal,focus+'::-webkit-slider-thumb').getPropertyValue('box-shadow'),/var\(--pfg\)/);
    assert.equal(find(normal,focus),undefined);
    const forced=inColors('active');
    assert.equal(find(forced,'#ui-zoom').getPropertyValue('appearance'),'auto');
    assert.equal(find(forced,focus).getPropertyValue('outline'),'2px solid Highlight');
    assert.equal(find(forced,track),undefined);
  } finally { w.close(); }
});

test('real Appearance markup: slider and fill preview in place, one write on change, zero, failure and reset', async () => {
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
    assert.equal(input.labels[0].textContent,'Sizing');
    assert.equal(input.type,'range');
    assert.equal(input.min,'0');assert.equal(input.max,'10');assert.equal(input.step,'1');
    assert.equal(input.value,'5');assert(!input.disabled);
    const fill=()=>input.style.getPropertyValue('--sizing-progress');
    assert.equal(fill(),'0.5');
    input.focus();
    input.value='8';
    input.dispatchEvent(new w.Event('input',{bubbles:true}));
    assert.equal(fill(),'0.8');
    input.value='0';
    input.dispatchEvent(new w.Event('input',{bubbles:true}));
    assert.equal(fill(),'0');
    assert.equal(d.getElementById('ui-zoom-value').textContent,'0');
    assert.equal(input.getAttribute('aria-valuetext'),'Level 0 of 10');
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
    assert.equal(fill(),'0');
    reject=false;
    settings.uiZoom=10;
    for(const f of callbacks.get('dex:ui-theme'))f({...settings});
    assert.equal(input.value,'10');
    assert.equal(fill(),'1');
    assert.equal(d.activeElement,input);
    d.getElementById('ui-zoom-reset').click();
    await wait();
    assert.equal(d.documentElement.dataset.uiZoom,'5');
    assert.equal(input.value,'5');
    assert.equal(fill(),'0.5');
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

test('Sizing is authored chrome geometry, never a zoom on the document or its iframe', () => {
  for (const name of [
    'assets/text-size.css', 'assets/page-theme.css', 'src/renderer/shell.css',
    'src/renderer/tab-rail.css', 'src/renderer/private.css', 'src/renderer/snip.html',
    'src/renderer/pages/settings.html', 'src/renderer/pages/newtab.html',
  ]) assert.doesNotMatch(read(name), /(?:^|[;{])\s*zoom\s*:/m, name);

  const shell=read('src/renderer/shell.css');
  assert.match(shell, /--dx-dock-room:max\(0px, calc\(100vw - var\(--rail-w,54px\)\)\)/);
  assert.match(shell, /width:min\(var\(--dx-dock-fit\),calc\(var\(--ai-w,540px\) \* var\(--dx-ui-scale, 1\)\)\)/);
  const rails=read('src/renderer/tab-rail.css');
  assert.match(rails, /--tab-compact-width:\s*calc\(54px \* var\(--dx-ui-scale, 1\)\)/);
  assert.match(rails, /width:min\(calc\(var\(--tab-rail-width,230px\) \* var\(--dx-ui-scale, 1\)\),44vw\)/);
  assert.match(read('assets/page-theme.css'), /font-size: calc\(14\.3px \* var\(--dx-ui-scale, 1\)\)/);
  assert.match(read('src/renderer/ctxmenu.html'), /calc\(36px \* var\(--dx-ui-scale, 1\)\)/);
  assert.match(read('assets/search-suggestions.css'), /calc\(36px \* var\(--dx-ui-scale, 1\)\)/);

  const chrome=read('src/renderer/shell.js');
  assert.match(chrome, /const h = Math\.round\(chromeCss\)/);
  assert.match(chrome, /const railCss = rw;/);
  assert.match(chrome, /bar\.style\.left = \(h\.x \|\| 0\) \+ 'px'/);
  assert.match(read('src/renderer/tab-rail.js'), /const compactWidth = 54 \* factor/);
});

test('pinned favicon art scales inside unchanged hit targets and regular icons', () => {
  const rails=read('src/renderer/tab-rail.css');
  const marker=rails.indexOf('/* Enlarge only the pin artwork');
  assert(marker>0);
  const only=rails.slice(marker);
  assert.match(only, /#rail-stars[\s\S]*?scale:1\.333333;/);
  assert.match(only, /#compact-pins\[data-current-pin\][\s\S]*?scale:1\.25;/);
  assert.doesNotMatch(only, /(?:height|width|padding|margin|grid-auto-rows)\s*:/);
  assert.doesNotMatch(only, /#tabs\b/);
});

test('product Settings paints during drag, anchors the track and saves only the chosen level', async () => {
  const dom=new JSDOM(read('src/renderer/pages/settings.html'),{url:'https://synthetic.test/',runScripts:'outside-only'});
  const {window:w}=dom, d=w.document;
  const root=d.documentElement;
  const settings={theme:'dark',accent:'#1f6f6b',searchEngine:'google',fontSize:'large',uiZoom:5};
  const wait=()=>new Promise(r=>setImmediate(r)), queue=new Map(), binding=new Map(), ipc=[];
  let frame=0, resolveSave, rejectSave;
  w.requestAnimationFrame=fn=>{const id=++frame;queue.set(id,fn);return id;};
  w.cancelAnimationFrame=id=>queue.delete(id);
  function paint() { const tasks=[...queue.values()];queue.clear();for(const fn of tasks)fn(); }
  w.dexerion={
    on(key,fn){binding.set(key,[...(binding.get(key)||[]),fn]);},
    async invoke(name,...args){
      if(name==='dex:get-state')return {ui:{...settings}};
      if(name==='dex:settings')return {...settings};
      if(name==='dex:sizing-preview') { ipc.push([name,...args]);return true; }
      if(name==='dex:settings-save'){
        ipc.push([name,{...args[0]},...args.slice(1)]);
        return new Promise((resolve,reject)=>{
          resolveSave=()=>{Object.assign(settings,args[0]);resolve({...settings});};
          rejectSave=()=>reject(new Error('synthetic failed save'));
        });
      }
      return {};
    },
  };
  try {
    w.eval(read('assets/page-theme.js'));
    for(const script of d.querySelectorAll('script:not([src])')) w.eval(script.textContent);
    await wait();
    const input=d.getElementById('ui-zoom');
    const slot=d.querySelector('.ui-zoom-slot'), controls=slot.firstElementChild;
    controls.getBoundingClientRect=()=>({left:300,top:220,width:218,height:66});
    const go=(value,type='input')=>{input.value=String(value);input.dispatchEvent(new w.Event(type,{bubbles:true}));};
    const start=()=>input.dispatchEvent(new w.MouseEvent('pointerdown',{bubbles:true,button:0}));
    start();go(0);go(10);paint();go(2);
    assert.deepEqual(ipc,[['dex:sizing-preview',1,10]]);
    assert.equal(root.dataset.uiZoom,'10','Settings paints the live level on the first frame');
    assert.equal(slot.style.getPropertyValue('--sizing-anchor-x'),'','no viewport X anchor');
    assert.equal(slot.style.getPropertyValue('--sizing-anchor-y'),'','no overlay Y anchor');
    assert.equal(slot.style.getPropertyValue('--sizing-anchor-w'),'218px');
    assert.equal(slot.style.getPropertyValue('--sizing-anchor-h'),'66px');
    assert(slot.hasAttribute('data-sizing-anchor'),'native track dimensions stay steady during live sizing');
    const guard=read('src/renderer/pages/settings.html').match(/\.ui-zoom-slot\[data-sizing-anchor\] > \.ui-zoom-controls\s*\{([^}]+)\}/);
    assert(guard,'the drag geometry rule is present');
    assert.doesNotMatch(guard[1], /(?:position\s*:\s*fixed|(?:left|top)\s*:)/, 'drag never detaches the controls from their row');
    paint();
    assert.deepEqual(ipc.at(-1),['dex:sizing-preview',1,2]);
    assert.equal(root.dataset.uiZoom,'2');
    assert.equal(settings.uiZoom,5,'live preview must not persist');
    input.dispatchEvent(new w.MouseEvent('pointerup',{bubbles:true,button:0}));
    go(2,'change');resolveSave();await wait();
    assert.deepEqual(ipc,[['dex:sizing-preview',1,10],['dex:sizing-preview',1,2],['dex:settings-save',{uiZoom:2},1],['dex:sizing-preview',1,null]]);
    assert.equal(root.dataset.uiZoom,'2');
    assert.equal(settings.fontSize,'large');
    assert(!slot.hasAttribute('data-sizing-anchor'));
    assert.equal(slot.style.getPropertyValue('--sizing-anchor-w'),'');
    assert.equal(slot.style.getPropertyValue('--sizing-anchor-h'),'');
    start();go(8);paint();go(10);
    input.dispatchEvent(new w.Event('pointercancel',{bubbles:true}));
    paint();
    assert.deepEqual(ipc.slice(-2),[['dex:sizing-preview',2,8],['dex:sizing-preview',2,null]]);
    assert.equal(input.value,'2');
    go(5,'change');
    assert.equal(input.value,'2','cancel ignores a delayed native change');
    start();go(7);paint();
    go(7,'change');rejectSave();await wait();
    assert.equal(input.value,'2');
    assert.deepEqual(ipc.slice(-3),[['dex:sizing-preview',3,7],['dex:settings-save',{uiZoom:7},3],['dex:sizing-preview',3,null]]);
    assert.equal(settings.uiZoom,2);
    start();go(10);paint();
    for(const h of binding.get('dex:ui-theme')) h({...settings,uiZoom:4});
    assert.equal(root.dataset.uiZoom,'10','other window committing cannot override the local visible preview');
    for(const h of binding.get('dex:sizing-preview-abort')) h(4);
    assert.equal(input.value,'4');
    assert.equal(root.dataset.uiZoom,'4');
    go(10,'change');
    assert.equal(ipc.at(-1)[0],'dex:sizing-preview','resize cancellation prevents a delayed save');
    start();go(0);paint();
    input.dispatchEvent(new w.KeyboardEvent('keydown',{bubbles:true,cancelable:true,key:'Escape'}));
    assert.equal(root.dataset.uiZoom,'4','Escape returns immediately to the committed appearance');
    assert.deepEqual(ipc.slice(-2),[['dex:sizing-preview',5,0],['dex:sizing-preview',5,null]]);
    assert(!slot.hasAttribute('data-sizing-anchor'));
  } finally { w.close(); }
});

test('shell preview never overwrites the committed sizing packet or loses it on redraw', () => {
  const dom=new JSDOM('<!doctype html><html><body><div id="tabstrip"></div><div id="toolbar"></div></body></html>',{url:'https://synthetic.test/?uiZoom=5',runScripts:'outside-only'});
  const { window:w }=dom, root=w.document.documentElement, binding=new Map();
  w.matchMedia=()=>({matches:false});
  w.dexerion={on:(key,handler)=>binding.set(key,handler)};
  try{
    const rail=w.document.getElementById('tabstrip'), toolbar=w.document.getElementById('toolbar');
    rail.getBoundingClientRect=()=>({width:54});
    toolbar.getBoundingClientRect=()=>({height:52});
    w.eval(read('src/renderer/shell-appearance.js'));
    const paint=binding.get('dex:sizing-preview-paint'), commit=binding.get('dex:ui-theme');
    const look=(uiZoom)=>({uiZoom,theme:'dark',accent:'#1f6f6b',fontSize:'large'});
    paint(0);
    assert.equal(root.dataset.uiZoom,'0');
    assert(root.hasAttribute('data-sizing-preview'));
    assert.equal(rail.style.getPropertyValue('--sizing-preview-size'),'54px');
    assert.equal(toolbar.style.getPropertyValue('--sizing-preview-size'),'52px');
    commit(look(6));
    w.DexShellAppearance.applySnapshot(look(4));
    assert.equal(root.dataset.uiZoom,'0','cached render must not interrupt drag');
    paint(11);paint('8');assert.equal(root.dataset.uiZoom,'0');
    paint(null);
    assert.equal(root.dataset.uiZoom,'6','release restores newest durable value, not stale state');
    assert(!root.hasAttribute('data-sizing-preview'));
    assert.equal(rail.style.getPropertyValue('--sizing-preview-size'),'');
    assert.equal(root.dataset.textSize,'large');
  } finally { w.close(); }
});

test('another visible internal page restores the last committed level after preview', async () => {
  const dom=new JSDOM('<!doctype html><html data-ui-zoom="5"><body></body></html>',{url:'https://synthetic.test/',runScripts:'outside-only'});
  const {window:w}=dom, root=w.document.documentElement, listeners=new Map();
  w.dexerion={
    on:(key,handler)=>listeners.set(key,handler),
    invoke: async()=>({ui:{theme:'dark',accent:'#1f6f6b',uiZoom:5}}),
  };
  try {
    w.eval(read('assets/page-theme.js'));
    await Promise.resolve();
    const paint=listeners.get('dex:sizing-preview-paint'), commit=listeners.get('dex:ui-theme');
    paint(0); assert.equal(root.dataset.uiZoom,'0');
    commit({theme:'dark',uiZoom:9}); assert.equal(root.dataset.uiZoom,'0');
    paint(11); assert.equal(root.dataset.uiZoom,'0');
    paint(null); assert.equal(root.dataset.uiZoom,'9');
  } finally {w.close();}
});

test('main validates the owner, holds the native bounds and fences a stale sizing IPC', () => {
  const vm=require('node:vm'),source=read('src/main/browser.js');
  const api=source.slice(source.indexOf('  const sizingGesture = new WeakMap();'),source.indexOf('  function layout(winId)'));
  const wire=source.slice(source.indexOf("  ipcMain.handle('dex:sizing-preview'"),source.indexOf("  ipcMain.handle('dex:settings-save'"));
  const sent=[], extra=[], website=[], handlers=new Map(), state={active:4,tabs:new Map()};
  const otherContents = (id, url) => ({isDestroyed:()=>false,getURL:()=>url,send:(_key,level)=>extra.push([id,level])});
  const makeWindow = (label,url,flags={}) => {
    const contents=otherContents(label,url), shell=otherContents(label+'-shell');
    return {active:1,tabs:new Map([[1,{view:{webContents:contents}}],[2,{view:{webContents:otherContents('hidden','https://hidden.test/')}}]]),
      win:{webContents:shell,isDestroyed:()=>false,isVisible:()=>!flags.invisible,isMinimized:()=>!!flags.minimized},...flags};
  };
  const second=makeWindow('newtab','dexerion://newtab');
  const web=makeWindow('web','https://synthetic.test/');
  const windows=new Map([[1,state],[2,second],[3,web],[4,makeWindow('private','https://synthetic.test/',{private:true})],
    [5,makeWindow('minimized','dexerion://newtab',{minimized:true})]]);
  const frame={url:'dexerion://settings/#appearance'}, wc={mainFrame:frame,isDestroyed:()=>false};
  const view={webContents:wc,getBounds:()=>bounds};
  const bounds={x:54,y:52,width:900,height:620};
  state.tabs.set(4,{view}); state.win={
    webContents:{isDestroyed:()=>false,send:(name,level)=>sent.push([name,level])},
    isVisible:()=>true,isMinimized:()=>false,isDestroyed:()=>false,isFocused:()=>true,
  };
  let relayout=0;
  vm.runInNewContext(api+wire,{
    ipcMain:{handle:(key,fn)=>handlers.set(key,fn)},
    needChrome:()=>({st:state,tab:4}),layout:()=>{relayout++;},uiZoom:ui,
    reportOverlayState:new Set(),siteOverlayState:new Set(),snipState:new Set(),windows,
    websiteZoom:{preview:(contents,level)=>website.push([contents.getURL(),level])},
  });
  const preview=handlers.get('dex:sizing-preview');
  assert.equal(preview({sender:wc,senderFrame:{url:frame.url}},1,9),false);
  frame.url='https://synthetic.test/settings';
  assert.equal(preview({sender:wc,senderFrame:frame},1,9),false);
  frame.url='dexerion://settings/#appearance';
  assert.equal(preview({sender:wc,senderFrame:frame},1,10),true);
  bounds.x=80;
  assert.equal(state.sizingPreview.bounds.x,54);
  second.active=3; // previous preview must clear even if the tab is switched
  assert.equal(preview({sender:wc,senderFrame:frame},1,2),true);
  assert.equal(preview({sender:wc,senderFrame:frame},1,null),true);
  assert.equal(state.sizingPreview,null);
  assert.equal(preview({sender:wc,senderFrame:frame},1,10),false,'late same gesture');
  state.active=99;
  assert.equal(preview({sender:wc,senderFrame:frame},2,10),false,'inactive Settings');
  state.active=4;state.split=[4,5];
  assert.equal(preview({sender:wc,senderFrame:frame},2,10),false,'split drag cannot cover an ordinary page');
  assert.deepEqual(sent.map(([,level])=>level),[10,2,null]);
  assert.equal(relayout,1);
  assert.deepEqual(website,[['https://synthetic.test/',10],['https://synthetic.test/',2],['https://synthetic.test/',null]]);
  assert.deepEqual(extra.filter(([label])=>label==='newtab'),[['newtab',10],['newtab',null]]);
  assert.deepEqual(extra.filter(([label])=>label==='web-shell').map(([,level])=>level),[10,2,null]);
  assert(!extra.some(([label])=>label.startsWith('private')||label.startsWith('minimized')||label==='hidden'));
});

test('an unrelated Dexi preference does not materialize the default as a manual resize', () => {
  const vm = require('node:vm'), source = read('src/main/browser.js');
  const select = (from,to) => {
    const a=source.indexOf(from),b=source.indexOf(to,a);
    assert(a>=0 && b>a);
    return source.slice(a,b);
  };
  const A={aiUi:{width:432,widthSizeVersion:2,aiLayout:'b'}};
  const st={id:7,accountId:'fixture'}, handlers={}, geometry=[], saves=[];
  vm.runInNewContext(select('  function aiUiPrefs(A)', '  // The page view is inset')+
    select("  ipcMain.handle('dex:ai-ui-get", "  ipcMain.handle('dex:ai-agent-run"), {
    aiUiPrefs:undefined, uiZoom:ui, AI_SIDEBAR_W:540, AI_SIDEBAR_MIN_W:320, AI_SIDEBAR_MAX_W:720,
    ipcMain:{handle:(name,fn)=>{handlers[name]=fn;}}, Aof:()=>({A,st}),
    layout:id=>geometry.push(id),saveAcc:id=>saves.push(id),
  });
  const get=() => handlers['dex:ai-ui-get']({});
  const set=patch => handlers['dex:ai-ui-set']({},patch);
  assert.equal(get().width,540);
  assert.equal(set({showUsage:false}).width,540);
  assert.equal(A.aiUi.width,432);
  assert.equal(A.aiUi.widthSizeVersion,2);
  assert.deepEqual(geometry,[]);
  assert.equal(set({width:432}).width,432);
  assert.equal(A.aiUi.widthSizeVersion,3);
  assert.equal(set({aiLayout:'c'}).width,432);
  assert.equal(get().aiLayout,'c');
  assert.deepEqual(geometry,[7]);
  assert.deepEqual(saves,['fixture','fixture','fixture']);
});
