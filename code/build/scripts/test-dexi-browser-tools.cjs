'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const library=require('../../code/src/main/dexi-browser-library');
const tools=require('../../code/src/main/dexi-browser-tools');
const natural=require('../../code/src/main/dexi-natural-request');
const skills=require('../../code/src/main/ai-skills');

test('real tool catalogue keeps browser actions out of general page tools while making them selectable by direct natural language',()=>{
  for(const [text,name] of [
    ['Please pull up my browsing history for wildlife','open_browser_library'],
    ['Could you find my saved browser sessions?','open_browser_library'],
    ['Could I see which browser extensions I have installed?','manage_extensions'],
    ['Give me an overview of my bookmarked pages','manage_bookmarks'],
    ['I would prefer that the browser use dark mode','manage_browser_settings'],
  ]){
    assert.ok(natural.topics(text).includes(name),text);
    assert.ok(natural.isNativeTool(name));
    const request=natural.toolRequest(text,natural.topics(text),skills.toolDefinitions());
    assert.deepEqual(request.messages,[{role:'user',content:text}]);
    assert.ok(request.tools.some(tool=>tool.function.name===name));
    assert.ok(!request.tools.some(tool=>tool.function.name==='execute_js'));
  }
  for(const text of ['Summarise the history of the browser','If I say open my browser history','Don’t show me installed extensions','“Open browser settings”'])
    assert.deepEqual(natural.topics(text),[],text);
});

test('browser surfaces support only fixed local destinations; history query must be literal and cannot be a URL argument',()=>{
  const requested='Please pull up my browsing history for wildlife & hiking';
  const p=library.prepare(requested,{section:'history',query:'wildlife & hiking'});
  assert.equal(new URL(p.url).hostname,'history');
  assert.equal(new URL(p.url).searchParams.get('q'),'wildlife & hiking');
  for(const args of [
    {section:'history',query:'password'},
    {section:'history',url:'file:///tmp/a'},
    {section:'downloads'},
    {section:'privacy?url=evil'},
    {section:'__proto__'},
  ]) assert.equal(library.prepare(requested,args),null);
  assert.equal(library.prepare('open my browsing history and downloads',{section:'history'}),null);
  assert.equal(library.prepare('open my browsing history and delete everything',{section:'history'}),null);
});

test('native provider function output is a proposal, and selected action, capability, one-time approval and cancellation are rechecked',async()=>{
  const text='Could I see which browser extensions I have installed?';
  let live=true,allow=false,cards=0,lookups=0,opens=0,provider=0;
  const browser={st:{},extensions:{records(){lookups++;return [{name:'Private fixture',enabled:true,path:'should-not-be-read'}]},open(){opens++;return true;}}};
  const run=(tool,confirmed)=>{
    allow=confirmed;
    return natural.handleNaturalRequest({text,live:()=>live,browser,confirm:async p=>{cards++;assert.equal(p.command.action,'list');return allow;},
      resolve:async (typed,names)=>{
        provider++;assert.equal(typed,text);assert.deepEqual(names,['manage_extensions']);
        return {toolCalls:[tool],text:'This browser has been changed already'};
      }});
  };
  const valid={name:'manage_extensions',input:{action:'list'}};
  assert.equal((await run(valid,false)).text,'No browser action was taken.');
  assert.equal(lookups,0);
  const done=await run(valid,true);
  assert.match(done.text,/Private fixture/);
  assert.doesNotMatch(done.text,/should-not-be-read/);
  assert.equal(lookups,1);
  await run({name:'manage_extensions',input:{action:'enable',id:'x'}},true);
  await run({name:'open_browser_library',input:{section:'history'}},true);
  assert.deepEqual([cards,lookups,opens,provider],[2,1,0,4]);
  live=false;
  assert.equal((await run(valid,true)).cancelled,true);
});

test('browser settings cannot switch invented themes, secret fields or credentials, and bookmarks cannot open invented targets',()=>{
  const deps={settings:{},bookmarks:{}}, r='I would prefer that the browser use dark mode';
  assert.equal(tools.prepare('manage_browser_settings',r,{action:'set_theme',theme:'light'},deps),null);
  assert.ok(tools.prepare('manage_browser_settings',r,{action:'set_theme',theme:'dark'},deps));
  assert.equal(tools.prepare('manage_browser_settings','Open browser settings',{action:'open',section:'security'},deps),null);
  assert.equal(tools.prepare('manage_browser_settings','Change the browser settings',{action:'set_theme',theme:'dark',extensions:false},deps),null);
  assert.equal(tools.prepare('manage_bookmarks','Can you open my bankruptcy bookmark?',{action:'open_saved',name:'Bank'},deps),null);
});

test('natural history clear is all-or-nothing in intent, and does not touch data before one-time consent',async()=>{
  const prompt='Would you wipe every site I have visited from my browsing history?';
  let clears=0, alive=true;
  const browser={live:()=>alive,clearHistory:()=>{clears++;return {ok:true};}};
  assert.equal(tools.prepare('manage_browsing_history','Clear all my browsing history from yesterday',{action:'clear_all'},browser),null);
  const resolve=async(t,names)=>{
    assert.equal(t,prompt);assert.ok(names.includes('manage_browsing_history'));
    return {toolCalls:[{name:'manage_browsing_history',input:{action:'clear_all'}}]};
  };
  const r=await natural.handleNaturalRequest({text:prompt,resolve,live:()=>alive,browser,
    confirm:async proposal=>{assert.equal(proposal.no,'Keep history');alive=false;return true;}});
  assert.equal(r.cancelled,true);
  assert.equal(clears,0);
  alive=true;
  const p=await natural.handleNaturalRequest({text:prompt,resolve,live:()=>alive,browser,confirm:async()=>true});
  assert.match(p.text,/Cleared browsing history/);
  assert.equal(clears,1);
});

test('provider tab changes apply only to the still-current visible page; pin explicitly discloses added bookmark',async()=>{
  const text='Could this tab be pinned?';
  const plan=tools.prepare('manage_browser_tabs',text,{action:'pin_current'},{tabs:{
    current:()=>null,
  }});
  // No visible native target: the result is informational, never a write.
  assert.match(plan.text,/regular web tab/);
  const original={tab:{},wc:{},url:'https://example.test/current',epoch:1};
  let current=original, writes=0;
  const p=tools.prepare('manage_browser_tabs','Please pin this tab',{action:'pin_current'},{tabs:{
    current:()=>current,apply(){writes++;return {ok:true,text:'Pinned.'};},
  }});
  assert.match(p.detail,/also saves the page to Bookmarks/);
  current={...original,epoch:2};
  assert.match(p.run().error,/changed/);
  assert.equal(writes,0);
  current=original;
  assert.equal(p.run().ok,true);
  assert.equal(writes,1);
  assert.equal(tools.prepare('manage_browser_tabs','Please pin this tab',{action:'pin_current',tabId:'another'},{}),null);
});

test('workspace tools stay in this window, keep names local and never guess a switch target',async()=>{
  const research={id:'known',name:'Research'};
  let rows=[{id:'main',name:'Main'},research,{id:'escaped',name:'<x> `not markup`'}], current='main', writes=[];
  const workspaces={inspect:()=>({rows:[...rows],active:current}),select:id=>{writes.push(id);current=id;return true;}};
  const name='manage_browser_workspaces', text='Could you take me to the Research workspace?';
  const allowed=natural.topics(text);
  assert.ok(allowed.includes(name));
  assert.equal(tools.prepare(name,text,{action:'switch',name:'Main'},{workspaces}),null);
  assert.equal(tools.prepare(name,'Could you move my tab to the Research workspace?',{action:'switch',name:'Research'},{workspaces}),null);
  assert.equal(tools.prepare(name,text,{action:'switch',name:'Research',id:'known'},{workspaces}),null);
  const plan=tools.prepare(name,text,{action:'switch',name:'Research'},{workspaces});
  assert.match(plan.detail,/split view.*open or wake/);
  rows[1]={...research};
  assert.match(plan.run().error,/changed/);
  assert.deepEqual(writes,[]);
  const call={name,input:{action:'switch',name:'Research'}};
  const attempt=allow=>natural.handleNaturalRequest({text,live:()=>true,browser:{workspaces},confirm:async()=>allow,
    resolve:async(typed,names)=>{assert.equal(typed,text);assert.deepEqual(names,[name]);return {toolCalls:[call]};}});
  assert.equal((await attempt(false)).text,'No browser action was taken.');
  assert.deepEqual(writes,[]);
  assert.match((await attempt(true)).text,/Switched.*Research/);
  assert.deepEqual(writes,['known']);
  const list=tools.prepare(name,'Could you show me my workspaces?',{action:'list'},{workspaces});
  assert.match(list.run().text,/Research` \(current\)/);
  assert.doesNotMatch(list.run().text,/<x>|known|escaped/);
});
