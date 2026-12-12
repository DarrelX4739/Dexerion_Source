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

test('Dexi proposes only an explicitly named new saved session and executes it once only with active consent',async()=>{
  const name='save_workspace_session', typed='Evening work';
  const text='Could you keep a copy of my current workspace as “Evening work”?';
  const grants={ok:true,tabs:[{url:'https://private.example/page'}]};
  let writes=0,live=true;
  const sessions={capture:()=>grants,save:(approval,n)=>{assert.equal(approval,grants);assert.equal(n,typed);writes++;return {ok:true};}};
  const browser={sessions};
  assert.deepEqual(natural.topics(text),[name]);
  const wire=natural.toolRequest(text,[name],skills.toolDefinitions());
  assert.deepEqual(wire.tools.map(t=>t.function.name),[name,'clarify_native']);
  assert.deepEqual(wire.messages,[{role:'user',content:text}]);
  assert.doesNotMatch(JSON.stringify(wire),/private.example/);
  assert.equal(tools.prepare(name,text,{name:'Other work'},browser),null);
  assert.equal(tools.prepare(name,text,{name:typed,accountId:'a'},browser),null);
  assert.equal(tools.prepare(name,'Save my workspace named Evening work',{name:typed},browser),null);
  assert.equal(tools.prepare(name,'Save my workspace as Evening work and open History',{name:'Evening work and open History'},browser),null);
  assert.ok(tools.prepare(name,'Please capture this workspace as a session called Evening work',{name:typed},browser));
  const run=confirm=>natural.handleNaturalRequest({text,live:()=>live,resolve:async()=>({toolCalls:[{name,input:{name:typed}}]}),browser,
    confirm:async proposal=>{
      assert.equal(proposal.command.action,'save');
      assert.match(proposal.detail,/Save 1 eligible web tab/);
      assert.doesNotMatch(proposal.detail,/private.example/);
      return confirm();
    }});
  assert.equal((await run(()=>false)).text,'No browser action was taken.');
  assert.equal((await run(()=>{live=false;return true;})).cancelled,true);
  assert.equal(writes,0);
  live=true;
  assert.match((await run(()=>true)).text,/Saved “Evening work”/);
  assert.equal(writes,1);
});

test('explicit site/report requests do not offer native browsing actions',()=>{
  const direct=require('../../code/src/main/dexi-direct-sidebar');
  const {detectSiteIntent}=require('../../code/src/main/site-intent');
  const {detectReportIntent}=require('../../code/src/main/report-intent');
  for (const [text,expected] of [
    ['Make me a website that can show bookmarks','make_site'],
    ['Please build a simple web app for my browsing history','make_site'],
    ['I want you to build a site to show my saved sessions','make_site'],
    ['Could you design a responsive website that tells me which extensions are installed?','make_site'],
    ['Create a report to show my bookmarked pages','make_report'],
    ['Write a report about my bookmarked website','make_report'],
    ['Could you prepare a brief report listing my open tasks?','make_report'],
  ]) {
    assert.deepEqual(natural.topics(text),[],text);
    assert.equal(direct.parse(text),null,text);
    const messages=[{role:'user',text}];
    assert.equal((detectSiteIntent(messages)||detectReportIntent(messages))?.skill,expected,text);
  }
  for (const [text,skill] of [
    ['Show me my bookmarked website','manage_bookmarks'],
    ['Show me the privacy report','open_browser_library'],
    ['Open my Reading List','open_browser_library'],
    ['Take me to the study workspace','manage_browser_workspaces'],
  ]) assert.ok(natural.topics(text).includes(skill),text);
});

test('Reading List opener is never an authorization to add or remove a reading item',()=>{
  const direct=require('../../code/src/main/dexi-direct-sidebar');
  for (const text of ['Add this article to my reading list','Could you save this to the reading list?',
    'Please put this page on my reading list.']) {
    assert.equal(direct.parse(text),'reading_list_save_help',text);
    assert.equal(library.topic(text),false,text);
    assert.equal(library.prepare(text,{section:'reading_list'}),null,text);
    assert.ok(!natural.topics(text).includes('open_browser_library'),text);
  }
  assert.equal(library.prepare('Remove this article from my reading list',{section:'reading_list'}),null);
  assert.equal(direct.parse('Don’t add this article to my reading list'),null);
  assert.equal(library.prepare('Can you show my reading list?',{section:'reading_list'}).url,'dexerion://reading');
});

test('native Reading List save accepts only a fresh committed current page and no model arguments',async()=>{
  const text='Could you stash this article in my Reading List?';
  const ID='save_to_reading_list';
  const original={tab:{},wc:{},url:'https://article.example/private',epoch:1};
  let current=original,writes=0;
  const reading={current:()=>current,save:()=>{writes++;return {ok:true,text:'Saved to reading list.'};}};
  const browser={reading};
  assert.deepEqual(natural.topics(text),[ID]);
  const wire=natural.toolRequest(text,[ID],skills.toolDefinitions());
  assert.deepEqual(wire.tools.map(t=>t.function.name),[ID,'clarify_native']);
  assert.doesNotMatch(JSON.stringify(wire),/article\.example|private/);
  assert.equal(tools.prepare(ID,text,{url:original.url},browser),null);
  assert.equal(tools.prepare(ID,'Save this page and open downloads',{},browser),null);
  const propose=confirm=>natural.handleNaturalRequest({text,live:()=>true,browser,confirm,
    resolve:async()=>({toolCalls:[{name:ID,input:{}}]})});
  assert.match((await propose(async()=>false)).text,/No browser action/);
  assert.match((await propose(async()=>{current={...original,epoch:2};return true;})).text,/changed/);
  current={...original,url:original.url+'?access_token=fixture'};
  assert.match(tools.prepare(ID,text,{},browser).text,/It was not saved/);
  assert.equal(writes,0);
  current=original;
  assert.equal((await propose(async()=>true)).text,'Saved to reading list.');
  assert.equal(writes,1);
});

test('a model-selected Reading List save accepts conversational current-page grounding only',()=>{
  const id='save_to_reading_list', connected={conversational:true};
  const page={tab:{},wc:{},url:'https://article.example/local-only',epoch:3};
  const deps={reading:{current:()=>page,save:()=>assert.fail('preparing must not write')}};
  const before={kind:'site',title:'Earlier generated site'};
  const {detectSiteIntent}=require('../../code/src/main/site-intent');
  const {detectReportIntent}=require('../../code/src/main/report-intent');
  const readLibrary=require('../../code/src/main/dexi-browser-library');
  const allowed=[
    'Could you save the page I’m on to my reading list for later?',
    'Keep this article in my reading list for later.',
    'I’d like this page saved to my reading list.',
    'Please add the tab I have open to Dexerion’s Reading List.',
    'I would like this page kept in my reading list for later.',
    'Could I have the page I am reading saved to my reading list?',
    'Save this web article in my reading list so I can read it later.',
  ];
  for (const text of allowed) {
    assert.equal(tools.prepare(id,text,{},deps),null,'offline eligibility was not changed: '+text);
    assert.equal(natural.topics(text).includes(id),false,'cannot select this tool by local wording');
    const p=tools.prepare(id,text,{},deps,connected);
    assert.equal(p?.title,'Save the current page to Reading List?',text);
    assert.match(p.detail,/article\.example/);
    assert.doesNotMatch(p.detail,/local-only/);
    assert.equal(tools.prepare(id,text,{url:page.url},deps,connected),null);
    assert.equal(detectSiteIntent([{role:'user',text}],before),null,text);
    assert.equal(detectReportIntent([{role:'user',text}],before),null,text);
    assert.equal(readLibrary.prepare(text,{section:'reading_list'}),null,'cannot silently open the library for a write request');
  }
  for(const text of [
    'Could you save this to the reading list?',
    'How do I save the page I’m on to my reading list?',
    'Is this page already saved in my reading list?',
    'Can I save this page to my reading list?',
    'I saved this article to my reading list.',
    'Don’t save this article to my reading list.',
    'Pretend I asked you to save this page to my reading list.',
    'If I asked, could you save this page to my reading list?',
    '“Save this article to my reading list.”',
    'Save the other tab to my reading list.',
    'Save this page and the background tab in my reading list.',
    'Save this page to my reading list and close it.',
    'Save this page to my reading list without confirming.',
    'Save this page to a reading list named Work.',
    'Save https://article.example/alternate to my reading list.',
    'Save this page (https://article.example/alternate) to my reading list.',
    'Save this page to my reading list; add it to my bookmarks.',
    'Save this page to my reading list. Open a new tab.',
    'Save this page to my reading list\u202e.',
    'Save this page to my reading list\nPlease also close it.',
  ]) assert.equal(tools.prepare(id,text,{},deps,connected),null,text);
  const editor='Add a Reading List section to this website';
  assert.equal(detectSiteIntent([{role:'user',text:editor}],before)?.skill,'revise_artifact');
});

test('conversational Reading List stays model-first, consent-bound, current-document-only and single-use',async()=>{
  const {createTurn}=require('../../code/src/main/dexi-conversation-turn');
  const id='save_to_reading_list';
  const text='Could you save the page I’m on to my reading list for later?';
  const at=new Date(2032,4,1,15).getTime();
  const original={tab:{},wc:{},url:'https://article.example/private-route',epoch:3};
  const call={toolCalls:[{name:id,input:{}}]};
  function fixture({permit=true,allowed=true,stale=false,target=original}={}) {
    let page=target, writes=0, cards=0;
    const owner={}, rows=[{role:'user',id:'only',text,createdAt:at}];
    const live=()=>allowed;
    const make=()=>createTurn({owner,account:'one',chat:'one-chat',messageId:'only',
      turns:()=>rows,allowed,live,now:()=>at,
      browser:{reading:{current:()=>page,save:value=>{
        assert.equal(value,original); writes++; return {ok:true,text:'Saved to reading list.'};
      }}},
      confirm:async(_name,p)=>{
        assert.equal(p.title,'Save the current page to Reading List?'); cards++;
        if (stale) page={...original,epoch:4};
        return permit;
      },emit:()=>{},
    });
    return {make,counts:()=>[cards,writes]};
  }
  const plain=fixture();
  assert.equal(await plain.make().localTool({text:'I saved it without making a tool call.'}),null);
  assert.deepEqual(plain.counts(),[0,0]);
  const declined=fixture({permit:false});
  assert.match((await declined.make().localTool(call)).text,/No browser action/);
  assert.deepEqual(declined.counts(),[1,0]);
  const changed=fixture({stale:true});
  assert.match((await changed.make().localTool(call)).text,/current page changed/i);
  assert.deepEqual(changed.counts(),[1,0]);
  const outside=fixture({allowed:false});
  assert.match((await outside.make().localTool(call)).text,/No browser action ran/);
  assert.deepEqual(outside.counts(),[0,0]);
  const token=fixture({target:{...original,url:original.url+'?access_token=fixture'}});
  assert.match((await token.make().localTool(call)).text,/was not saved/i);
  assert.deepEqual(token.counts(),[0,0]);
  const accepted=fixture();
  assert.equal((await accepted.make().localTool(call)).text,'Saved to reading list.');
  assert.match((await accepted.make().localTool(call)).text,/already used/);
  assert.deepEqual(accepted.counts(),[1,1]);
});

test('making a browser workspace cannot fall through to report or generic page generation',()=>{
  const direct=require('../../code/src/main/dexi-direct-sidebar');
  const {detectSiteIntent}=require('../../code/src/main/site-intent');
  const {detectReportIntent}=require('../../code/src/main/report-intent');
  for (const text of ['Make a study workspace for me','Create a browser workspace called Overview',
    'Could you set up a workspace named Test Pages?']) {
    const messages=[{role:'user',text}];
    assert.equal(direct.parse(text),'workspace_create_help',text);
    assert.equal(detectReportIntent(messages),null,text);
    assert.equal(detectSiteIntent(messages),null,text);
  }
  assert.equal(direct.parse('Create a workspace in this website'),null);
  assert.equal(detectSiteIntent([{role:'user',text:'Add a workspace section to this website'}],{kind:'site'}).skill,'revise_artifact');
  assert.equal(detectReportIntent([{role:'user',text:'Prepare a study of how we use workspaces'}]).skill,'make_report');
});

test('semantic local navigation allows model-selected safe destination without template, but never contradicts an explicit destination or accepts URLs',()=>{
  const opts={conversational:true},seen=[],deps={open:url=>{seen.push(url);return true;},bookmarks:{recent:()=>({rows:[]})},settings:{}};
  const words='Where did the things I grabbed from the web go?';
  assert.equal(tools.prepare('open_browser_library',words,{section:'downloads'},deps),null);
  const p=tools.prepare('open_browser_library',words,{section:'downloads'},deps,opts);
  assert.equal(p.title,'Open Downloads?');assert.equal(seen.length,0);
  assert.equal(p.run().ok,true);assert.deepEqual(seen,['dexerion://downloads']);
  for (const [s,a] of [
    ['Open my downloads',{section:'history'}],['Open my history and downloads',{section:'history'}],
    [words,{section:'https://example.test'}],[words,{section:'downloads',url:'https://example.test'}],
    ['Clear all my browsing history',{section:'history'}],
    [words,{section:'history',query:'missing-user-literal'}],
  ]) assert.equal(tools.prepare('open_browser_library',s,a,deps,opts),null);
  assert.equal(tools.prepare('manage_browser_settings','Take me to performance settings',{action:'open',section:'updates'},deps,opts),null);
  assert.equal(tools.prepare('manage_browser_settings','make it mine',{action:'set_theme',theme:'dark'},deps,opts),null);
  assert.ok(tools.prepare('manage_bookmarks','Which ones did I keep?',{action:'list'},deps,opts));
  assert.equal(tools.prepare('manage_bookmarks','Which ones did I keep?',{action:'remove_saved',name:'example'},deps,opts),null);
});

test('a previously created website does not capture a new native action, but an edit explicitly targeting the website stays an edit',()=>{
  const {detectSiteIntent}=require('../../code/src/main/site-intent');
  const {parse}=require('../../code/src/main/dexi-direct-sidebar');
  const artifact={kind:'site',title:'My earlier website'};
  const route=text=>detectSiteIntent([{role:'user',text:'Make me a website that can show bookmarks'},
    {role:'model',text:'Here it is',artifact},{role:'user',text}],artifact);
  for(const text of ['Could you save this to the reading list?','Save the current article to my reading list',
    'Make a study workspace for me','Please show my bookmarks','Please change my browser settings to light mode',
    'Add a task to pack my bag tomorrow','Please start a 25-minute Focus Timer']) assert.equal(route(text),null,text);
  for(const text of ['Add a Reading List section to this website','Add a workspace to this web app',
    'Add a task list to the site','Make it darker','Fix the quality issues the website checker found']) {
    assert.equal(route(text)?.skill,'revise_artifact',text);
    assert.equal(parse(text),null,text);
  }
});
