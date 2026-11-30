'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { JSDOM } = require('jsdom');
const { saveSiteEditorChange } = require('../../code/src/main/ai-artifact-edit');
const { createRequire } = require('node:module');
const { siteEditorUrl } = require('../../code/assets/ai-artifacts');
const js = fs.readFileSync(path.join(__dirname, '../../code/assets/site-source-editor.js'), 'utf8');
const html = '<!doctype html><main><h1>Low tide</h1></main>';
const edited = html.replace('Low tide', 'High tide');
const artifact = { kind:'site', title:'Tide clock', version:1, updatedAt:12, files:[
  {path:'index.html',content:html},{path:'assets/tide.mjs',content:'export const height = 2;'},
] };
function fixtures() {
  const chat = { id:'c1', updatedAt:12, messages:[{ id:'m1', role:'model', artifact }] };
  const payload = {chatId:'c1',index:0,expectedMessageId:'m1',expectedVersion:1,expectedUpdatedAt:12,files:[
    {path:'index.html',content:edited},artifact.files[1],
  ]};
  return { chat, list:[chat], index:0, payload };
}

test('project save atomically updates only chats.json, and restore creates a new persisted version',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'dex-source-editor-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const file=require.resolve('../../code/src/main/profile'), local=createRequire(file), mod={exports:{}};
  new Function('require','module','__dirname',fs.readFileSync(file,'utf8'))(
    id=>id==='electron'?{app:{getPath:()=>root}}:local(id),mod,path.dirname(file));
  const profile=new mod.exports.ProfileStore();
  const dir=profile.accountDir('default');
  fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(dir,'history.json'),'[]');
  const f=fixtures();
  const writeChats=list=>profile.saveAccountChats('default',list);
  const updated=saveSiteEditorChange({...f,writeChats});
  assert.equal(updated.ok,true);
  assert.equal(updated.durable,true);
  assert.equal(updated.version,2);
  assert.deepEqual(fs.readdirSync(dir).sort(),['chats.json','history.json']);
  const disk=()=>JSON.parse(fs.readFileSync(path.join(dir,'chats.json'),'utf8'))[0];
  assert.equal(disk().messages[0].artifact.files[0].content,edited);
  assert.equal(disk().messages[0].artifact.history[0].artifact.files[0].content,html);
  const restored=saveSiteEditorChange({...f,writeChats,restore:true,payload:{
    ...f.payload,expectedVersion:2,expectedUpdatedAt:updated.artifact.updatedAt,at:updated.artifact.history[0].at,
  }});
  assert.equal(restored.ok,true);
  assert.equal(disk().messages[0].artifact.version,3);
  assert.equal(disk().messages[0].artifact.files[0].content,html);
});

test('rejects stale revisions, shifted messages and refused file writes without altering the draft base',()=>{
  const f=fixtures(); let writes=0;
  const writeChats=()=>{writes++;return false};
  for(const incorrect of [{expectedVersion:2},{expectedUpdatedAt:0},{expectedMessageId:'other'}]){
    assert.match(saveSiteEditorChange({...f,writeChats,payload:{...f.payload,...incorrect}}).error,/another view/);
  }
  assert.match(saveSiteEditorChange({...f,writeChats,payload:{...f.payload,files:[...f.payload.files,{path:'styles.css',content:''}]}}).error,/files could not be saved/);
  assert.equal(writes,0);
  assert.match(saveSiteEditorChange({...f,writeChats}).error,/disk/);
  assert.equal(writes,1);
  assert.equal(f.chat.messages[0].artifact,artifact);
  assert.equal(f.chat.updatedAt,12);
});

test('save with chat persistence disabled is session-only',()=>{
  const f=fixtures();
  const result=saveSiteEditorChange({...f,writeChats:null});
  assert.equal(result.ok,true);
  assert.equal(result.durable,false);
  assert.equal(f.chat.messages[0].artifact.files[0].content,edited);
});

test('Open Code URL selects the exact message from the intended chat',()=>{
  assert.equal(siteEditorUrl('c1?a',4,'m1&Q'),'dexerion://artifact?view=code&chat=c1%3Fa&i=4&message=m1%26Q');
  for(const i of [-1,NaN,1.4,Infinity])assert.equal(siteEditorUrl('c1',i,'m1'),'');
});

test('a delayed preview swap keeps the newest viewport and its loaded frame',async t=>{
  const dom=new JSDOM('<main></main>',{url:'https://example.invalid',runScripts:'outside-only',pretendToBeVisual:true});
  t.after(()=>dom.window.close());
  const w=dom.window,doc=w.document;
  let id=0;
  w.dexerion={invoke:async name=>{
    assert.equal(name,'dex:ai-site-serve');
    return {ok:true,id:String(++id),entry:'index.html',pages:['index.html']};
  }};
  w.eval(fs.readFileSync(path.join(__dirname,'../../code/assets/ai-artifacts.js'),'utf8'));
  const site=w.DexArtifacts.renderBody(doc.querySelector('main'),artifact,{chatId:'c1'});
  await new Promise(resolve=>setImmediate(resolve));
  site.__dxaReload({...artifact,version:2});
  await new Promise(resolve=>setImmediate(resolve));
  const frames=[...site.querySelectorAll('iframe.dxa-frame')];
  assert.equal(frames.length,2);
  const [old,next]=frames, loadedContext=next.contentWindow;
  const buttons=site.querySelectorAll('.dxa-width-btn');
  buttons[0].click();
  buttons[1].click();
  assert.equal(next.style.visibility,'hidden');
  assert.equal(old.classList.contains('dxa-frame-tablet'),true);
  next.dispatchEvent(new w.Event('load'));
  assert.equal(site.querySelectorAll('iframe.dxa-frame').length,1);
  assert.equal(site.querySelector('iframe.dxa-frame'),next);
  assert.equal(next.contentWindow,loadedContext);
  assert.equal(next.style.visibility,'');
  assert.equal(buttons[1].getAttribute('aria-pressed'),'true');
  assert.equal(next.classList.contains('dxa-frame-phone'),false);
  assert.equal(next.classList.contains('dxa-frame-tablet'),true);

  site.__dxaReload({...artifact,version:3});
  await new Promise(resolve=>setImmediate(resolve));
  const superseded = site.querySelectorAll('iframe.dxa-frame')[1];
  assert.ok(superseded);
  site.__dxaReload({...artifact,version:4});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(superseded.isConnected,false);
  superseded.dispatchEvent(new w.Event('load'));
  assert.equal(site.querySelector('iframe.dxa-frame'),next);
  const final = site.querySelectorAll('iframe.dxa-frame')[1];
  final.dispatchEvent(new w.Event('load'));
  assert.deepEqual([...site.querySelectorAll('iframe.dxa-frame')],[final]);
  assert.equal(final.classList.contains('dxa-frame-tablet'),true);
});

test('renderer opens a standalone safely highlighted editor and refreshes preview only after confirmed save',async t=>{
  const dom=new JSDOM('<main></main>',{url:'https://example.invalid',runScripts:'outside-only',pretendToBeVisual:true});
  t.after(()=>dom.window.close());
  const w=dom.window,doc=w.document,requests=[],previews=[];
  const bridge={invoke:async(name,payload)=>{requests.push({name,payload});return {ok:true,durable:true,artifact:{...artifact,version:2,files:payload.files}}}};
  w.eval(js);
  const root=w.DexSiteEditor.mount(doc.querySelector('main'),{artifact,chatId:'c1',index:0,messageId:'m1',bridge,renderPreview:(box,source)=>{previews.push(source.files[0].content);box.textContent=source.files[0].content;return box}});
  const get=selector=>root.querySelector(selector),button=name=>[...root.querySelectorAll('button')].find(b=>b.textContent===name);
  assert.ok(get('.site-token-keyword'));
  assert.equal(get('.site-editor-highlight').textContent,html);
  assert.equal(get('.site-editor-highlight h1'),null);
  assert.equal(button('Save').disabled,true);
  const input=get('textarea');
  input.value=edited;
  input.dispatchEvent(new w.Event('input'));
  button('assets/tide.mjs').click();
  assert.equal(input.value,artifact.files[1].content);
  assert.ok(get('.site-token-number'));
  button('index.html').click();
  assert.equal(input.value,edited);
  button('Preview').click();
  assert.deepEqual(previews,[html]);
  assert.match(get('.site-editor-version').textContent,/Draft not shown/);
  button('Save').click();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(requests[0].name,'dex:ai-artifact-source-save');
  assert.equal(requests[0].payload.expectedMessageId,'m1');
  assert.equal(requests[0].payload.expectedVersion,1);
  assert.deepEqual(previews,[html,edited]);
  assert.equal(get('.site-editor-status').textContent,'Saved v2.');
});

test('line wrap only changes the view, without edits, clipboard changes or loss of selection',async t=>{
  const dom=new JSDOM('<main></main>',{url:'https://example.invalid',runScripts:'outside-only',pretendToBeVisual:true});
  t.after(()=>dom.window.close());
  const w=dom.window;w.eval(js);
  const source='<p data-label="'+'x'.repeat(400)+'">Title</p>\n';
  let calls=0, copied;
  const bridge={invoke:async()=>{calls++;return {ok:false}}};
  Object.defineProperty(w.navigator,'clipboard',{value:{writeText: async value=>{copied=value}}});
  const root=w.DexSiteEditor.mount(w.document.querySelector('main'),{
    artifact:{...artifact,files:[{path:'index.html',content:source}]},chatId:'c1',index:0,messageId:'m1',bridge,
    renderPreview:()=>true,
  });
  const btn=name=>[...root.querySelectorAll('button')].find(button=>button.textContent===name);
  const input=root.querySelector('textarea');
  const wrap=btn('Wrap lines');
  assert.equal(wrap.getAttribute('aria-pressed'),'true');
  assert.equal(input.wrap,'soft');
  input.setSelectionRange(100,110);
  wrap.click();
  assert.equal(wrap.getAttribute('aria-pressed'),'false');
  assert.equal(input.wrap,'off');
  wrap.click();
  assert.equal(input.wrap,'soft');
  assert.equal(input.value,source);
  assert.deepEqual([input.selectionStart,input.selectionEnd],[100,110]);
  btn('Copy file').click();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(copied,source);
  assert.equal(btn('Save').disabled,true);
  assert.equal(calls,0);
});

test('failed and duplicate saves keep the unsaved source and do not repaint the preview',async t=>{
  const dom=new JSDOM('<main></main>',{url:'https://example.invalid',runScripts:'outside-only',pretendToBeVisual:true});
  t.after(()=>dom.window.close());
  const w=dom.window;w.eval(js);
  let release,attempts=0,previews=0;
  const bridge={invoke(){attempts++;return new Promise(resolve=>{release=resolve})}};
  const root=w.DexSiteEditor.mount(w.document.querySelector('main'),{artifact,chatId:'c1',index:0,messageId:'m1',bridge,renderPreview:()=>{previews++;return true}});
  const input=root.querySelector('textarea'),save=root.querySelector('.site-editor-save');
  input.value=edited;input.dispatchEvent(new w.Event('input'));save.click();
  input.dispatchEvent(new w.KeyboardEvent('keydown',{ctrlKey:true,key:'s',bubbles:true}));
  assert.equal(attempts,1);
  release({ok:false,error:'Permission denied'});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(previews,0);assert.equal(input.value,edited);
  assert.equal(root.querySelector('.site-editor-status').textContent,'Permission denied');
  assert.equal(save.disabled,false);
});
