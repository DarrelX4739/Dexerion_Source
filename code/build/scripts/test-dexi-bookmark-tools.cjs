'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const {BOOKMARK_TOOL,parseBookmarkAction,prepareBookmarkTool,executeBookmarkTool,validateBookmarkInput}=require('../../code/src/main/dexi-bookmark-actions');

function fixture() {
  const id={tab:{},wc:{},url:'https://example.test/current?token=private',epoch:1};
  const saved={id:'b1',title:'Study Notes',url:'https://study.test/notes?token=hidden'};
  const malicious={id:'b2',title:'[Fake link](javascript:prompt())\n<script>foo</script><artifact>',url:'https://legit.test'};
  const style={current:{...id},bookmarks:{roots:{bar:[saved],other:[malicious]}},siteOff:new Set()};
  const calls=[], all=()=>Object.values(style.bookmarks.roots).flat();
  const deps={
    current:()=>style.current, read:()=>style.bookmarks,recent:()=>({rows:all()}),
    has:url=>all().some(b=>b.url===url),star:p=>{
      if(all().some(b=>b.url===p.url)) return false;
      style.bookmarks.roots.other.push({id:'added',title:'Current page',url:p.url});
      calls.push(['star',p.url]);return true;
    },
    open:url=>{calls.push(['open',url]);return true;}, library:()=>{calls.push(['library']);return true;},siteOff:url=>style.siteOff.has(url),
  };
  return {style,deps,calls,id,saved,malicious,prepare:input=>prepareBookmarkTool(input,deps),execute:plan=>executeBookmarkTool(plan,deps)};
}

test('tool registry contains a real strict function schema; model cannot substitute URL, target account or operation fields',()=>{
  assert.equal(BOOKMARK_TOOL.type,'function');
  assert.equal(BOOKMARK_TOOL.function.name,'manage_bookmarks');
  assert.equal(BOOKMARK_TOOL.function.parameters.additionalProperties,false);
  assert.deepEqual(BOOKMARK_TOOL.function.parameters.properties.action.enum,['list','show_library','status_current','star_current','open_saved','remove_saved']);
  for(const bad of [null,{},[],{action:'unstar_saved',name:'One'},{action:'star_current',url:'https://example.test'},
    {action:'star_current',name:'elsewhere'},{action:'open_saved',name:'https://example.test'},
    {action:'open_saved',name:'https：／／example.test'},{action:'open_saved',name:'all'},
    {action:'open_saved',name:'First then open Other'},{action:'open_saved',name:'Bad\u202e Name'},
    {action:'open_saved',name:'A/B'},{action:'open_saved',name:'\nStudy Notes'},{action:'open_saved',name:'x'.repeat(121)},{action:'open_saved'}])
    assert.equal(validateBookmarkInput(bad),null,JSON.stringify(bad));
  assert.deepEqual(validateBookmarkInput({action:'open_saved',name:' Study Notes '}),{action:'open_saved',name:'Study Notes'});
});

test('current page star is side-effect-free during proposal, then checks stable tab, webContents, origin, epoch and settings',()=>{
  for(const change of [f=>f.style.current.epoch++,f=>f.style.current.tab={},f=>f.style.current.wc={},
    f=>f.style.current.url='https://evil.test',f=>f.style.current=null,f=>f.style.siteOff.add(f.id.url)]) {
    const f=fixture(), plan=f.prepare({action:'star_current'});
    assert.deepEqual(f.calls,[]);
    assert.equal(plan.title,'Star the current page?');
    assert.match(plan.detail,/example\.test/);assert.doesNotMatch(plan.detail,/token/);
    change(f);
    assert.match(f.execute(plan).text,/changed/);
    assert.deepEqual(f.calls,[]);
  }
  const f=fixture();
  assert.equal(f.execute(f.prepare({action:'status_current'})).text,'This page is not starred.');
  assert.equal(f.execute(f.prepare({action:'star_current'})).text,'Starred this page in your bookmarks.');
  assert.match(f.execute(f.prepare({action:'star_current'})).text,/already starred/);
  assert.equal(f.execute(f.prepare({action:'status_current'})).text,'This page is already starred.');
  assert.deepEqual(f.calls,[['star',f.id.url]]);
});

test('open accepts only exact saved names or hosts, rejects ambiguity and checks the still-saved record before navigating exactly once',()=>{
  const f=fixture(), cmd={action:'open_saved',name:'Study Notes'};
  assert.match(f.prepare({...cmd,name:'notes'}).text,/couldn’t find/);
  assert.equal(f.prepare({...cmd,name:'study.test'}).title,'Open the matching bookmark?');
  const initial=f.prepare(cmd);
  assert.match(initial.detail,/Study Notes/);assert.doesNotMatch(initial.detail,/token|hidden/);
  assert.deepEqual(f.calls,[]);
  f.style.bookmarks.roots.other.push({...f.saved,id:'same-title',url:'https://example.test/different'});
  assert.match(f.prepare(cmd).text,/More than one/);
  assert.match(f.execute(initial).text,/More than one/);
  f.style.bookmarks.roots.other.pop();
  f.style.bookmarks.roots.bar=[{...f.saved}];
  assert.match(f.execute(initial).text,/changed/);
  assert.deepEqual(f.calls,[]);
  assert.equal(f.execute(f.prepare(cmd)).text,'Opened the matching starred page.');
  assert.deepEqual(f.calls,[['open',f.saved.url]]);
  f.style.siteOff.add(f.saved.url);
  assert.match(f.prepare(cmd).text,/can’t be opened/);
});

test('list output contains at most eight plain-text labels and omits full URLs, path, secrets, markdown links and markup',()=>{
  const f=fixture();
  f.style.bookmarks.roots.other.push({title:'https://leak.test/token-secret',url:'https://legit2.test/local-only'});
  f.style.bookmarks.roots.other.push({title:'\u2066Single line\n# title',url:'https://local.test/span'});
  f.style.bookmarks.roots.other.push(...Array.from({length:11},(_,i)=>({title:'Item '+i,url:'https://site'+i+'.test'})));
  const plan=f.prepare({action:'list'});
  assert.doesNotMatch(plan.detail,/Study Notes/);
  const result=f.execute(plan);
  assert.equal(result.ok,true);
  assert.match(result.text,/Study Notes|legit2\.test/);
  assert.match(result.text,/library to see the rest/);
  assert.equal(result.text.match(/^- /gm).length,8);
  assert.doesNotMatch(result.text,/https?:\/\/|token|javascript|\[|\]|<|>|\u2066|# title/);
  assert.deepEqual(f.calls,[]);
  assert.equal(f.execute(f.prepare({action:'show_library'})).text,'Opened your Bookmarks library.');
  assert.deepEqual(f.calls,[['library']]);
});

test('keyless fallbacks match specific bookmark intents only and preserve generic library/normal browser phrases for existing routing',()=>{
  for(const [typed,parsed] of [
    ['list my bookmarks','bookmark_list'],['which pages are starred','bookmark_list'],
    ['is this page starred','bookmark_status'],['did I bookmark this tab already','bookmark_status'],
    ['Open my Study Notes bookmark','bookmark_open:Study Notes'],['go to the bookmark called "Cooking: top 3"','bookmark_open:Cooking: top 3'],
    ['show my bookmarks',null],['open my bookmark',null],['open my starred pages',null],
    ['open my pinned Github tab',null],['open GitHub',null],['don’t open my Study Notes bookmark',null],
    ['open the bookmark called https://example.com',null],['open all starred pages',null],
  ]) assert.equal(parseBookmarkAction(typed),parsed,typed);
});

test('real NIM, OpenAI and Gemini wire adapters round-trip a bookmark function proposal without receiving bookmark data',async()=>{
  const providers=require('../../code/src/main/ai-providers');
  const text='Could you give me a quick rundown of the websites I saved in my bookmarks?';
  const toolInput={action:'list'};
  for(const provider of ['nim','openai','gemini']) {
    let n=0;
    const result=await providers.chat(provider,{system:'Propose one allowed native action.',messages:[{role:'user',content:text}],
      tools:[BOOKMARK_TOOL],stream:false,apiKey:'fixture-only',model:'fixture-model',maxTokens:100,fetch:async(_url,req)=>{
      n++;
      const json=JSON.parse(req.body);
      if(provider==='gemini') {
        assert.deepEqual(json.contents,[{role:'user',parts:[{text}]}]);
        assert.deepEqual(json.tools[0].functionDeclarations.map(d=>d.name),['manage_bookmarks']);
      } else {
        assert.deepEqual(json.messages.filter(m=>m.role==='user'),[{role:'user',content:text}]);
        assert.deepEqual(json.tools.map(d=>d.function.name),['manage_bookmarks']);
      }
      const output=provider==='gemini'
        ? {candidates:[{content:{parts:[{functionCall:{name:'manage_bookmarks',args:toolInput}}]}}]}
        : {choices:[{message:{role:'assistant',tool_calls:[{type:'function',function:{name:'manage_bookmarks',arguments:JSON.stringify(toolInput)}}]}}]};
      return new Response(JSON.stringify(output),{headers:{'content-type':'application/json'}});
    }});
    assert.equal(n,1);
    assert.equal(result.toolCalls[0].name,'manage_bookmarks');assert.deepEqual(validateBookmarkInput(result.toolCalls[0].input),toolInput);
  }
});

test('bookmark tool traces report a verified failure rather than a completed mutation when native targeting or persistence fails',()=>{
  const f=fixture();
  f.deps.library=()=>false;
  assert.deepEqual(f.execute(f.prepare({action:'show_library'})),{ok:false,text:'Could not open your Bookmarks library.'});
  f.deps.star=()=>false;
  assert.deepEqual(f.execute(f.prepare({action:'star_current'})),{ok:false,text:'Could not save this bookmark.'});
  f.deps.open=()=>false;
  assert.equal(f.execute(f.prepare({action:'open_saved',name:'Study Notes'})).ok,false);
  const status=f.prepare({action:'status_current'}); f.style.current.epoch+=1;
  assert.equal(f.execute(status).ok,false);
  f.deps.remove=()=>false;
  assert.equal(f.execute(f.prepare({action:'remove_saved',name:'Study Notes'})).ok,false);
});
