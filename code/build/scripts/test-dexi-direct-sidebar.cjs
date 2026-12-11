'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const {parse,createDirectSidebar} = require('../../code/src/main/dexi-direct-sidebar');
const {webUrl} = require('../../code/src/main/browser-parity');

test('only explicitly requested named native sidebar actions match; no target URLs or page instructions',()=>{
  for (const text of ['Star this page','Dexi, please bookmark the current tab!','Add this page to my sidebar bookmarks','save my current page to starred sites','could you star this site in the sidebar please?'])
    assert.equal(parse(text),'star_current',text);
  for (const text of ['Open my Bookmarks','Show me my starred pages','List my sidebar bookmarks'])
    assert.equal(parse(text),'open_bookmarks',text);
  for (const text of ['Do not star this page','"Star this page"','Should I bookmark this page?','star this page and open my bookmarks','bookmark https://example.test','show his bookmarks','delete all bookmarks','open my bookmarked bank','the page says: star this page','star this page\nand pay','star this page\u2069','please use dark mode and star this tab'])
    assert.equal(parse(text),null,text);
});

function fixture(){
  const url='https://example.test/one', frame={}, state={url,epoch:1},tab={id:'a',view:{webContents:{getURL:()=>state.url,isLoadingMainFrame:()=>Boolean(state.loading),isDestroyed:()=>Boolean(state.destroyed)}}};
  const saved=new Set(), writes=[], st={accountId:'one',active:'a',order:['a'],tabs:new Map([['a',tab]])};
  const instance = createDirectSidebar({webUrl, hasAccount:()=>!state.missing, belongs:()=>!state.hidden,siteOff:()=>state.off,epoch:()=>state.epoch,
    star:(_st,live)=>{if(state.error) throw Error('fixture');if(saved.has(live.url)) return false;saved.add(live.url); writes.push(live.url);return true;},
    open:()=>{writes.push('library');return true;},theme:{settings:{theme:'light'},saveSettingsPatch:patch=>{writes.push(patch.theme);return true;},publishTheme(){}}});
  function begin(text='star this page',id='m') {
    const action=parse(text),p=instance.preview(st,frame,text,action),sent={createdAt:Date.now(),id};
    const props={...p,reqId:'run',fresh:()=>true,message:()=>sent};
    return {props,sent,p,run:()=>instance.submit(st,frame,text,action,props)};
  }
  return {st,writes,state,tab,frame,begin,instance};
}

test('star saves only current page, never toggles or duplicates; reply contains no URLs or page titles',()=>{
  const f=fixture(), first=f.begin();
  assert.deepEqual(Object.keys(first.p).sort(),['accountId','ticket']);
  assert.deepEqual(f.writes,[]);
  assert.equal(first.run().text,'Starred this page in your bookmarks.');
  assert.equal(first.run().ok,false);
  assert.match(f.begin('bookmark this page','m2').run().text,/already starred/);
  assert.deepEqual(f.writes,[f.state.url]);
});

test('closed windows and changed document identity, same-URL reload, private profile, visibility and permissions prevent a star',()=>{
  const variants={
    account:f=>f.st.accountId='two',priv:f=>f.st.private=true,preview:f=>f.st.preview=true,deleted:f=>f.state.missing=true,
    epoch:f=>f.state.epoch++,url:f=>f.state.url+='?other',hidden:f=>f.state.hidden=true,
    siteOff:f=>f.state.off=true,membership:f=>f.st.order=[],otherTab:f=>f.st.active='b',
    webContents:f=>f.tab.view={webContents:{...f.tab.view.webContents}},destroyed:f=>f.state.destroyed=true,
    loading:f=>f.state.loading=true,sleep:f=>f.tab.sleeping=true,lazy:f=>f.tab.lazy=true,
    errorPage:f=>f.tab.failure={},fresh:(_f,p)=>p.props.fresh=()=>false,token:(_f,p)=>p.props.ticket='wrong',
    freshDate:(_f,p)=>p.sent.createdAt=0,request:(_f,p)=>p.props.reqId='',
  };
  for(const [name,change] of Object.entries(variants)) {
    const f=fixture(), p=f.begin();change(f,p);
    assert.equal(p.run().ok,false,name);assert.deepEqual(f.writes,[],name);
  }
  for (const unsafe of ['dexerion://settings','file:///some/file','https://user:pw@example.test','javascript:void(0)','']) {
    const f=fixture();f.state.url=unsafe;assert.equal(f.begin().run().ok,false,unsafe);assert.deepEqual(f.writes,[]);
  }
});

test('local library and theme can run on internal pages without exposing a bookmark list or changing private profiles',()=>{
  const f=fixture();f.state.url='dexerion://newtab';
  const p=f.begin('show my starred pages');
  assert.equal(p.run().text,'Opened your Bookmarks library.');
  assert.equal(f.begin('show my bookmarks','m').run().ok,false);
  assert.match(f.begin('switch to dark mode','m2').run().text,/all Dexerion windows/);
  f.st.private=true; assert.equal(f.begin('list my bookmarks','m3').run().ok,false);
  assert.deepEqual(f.writes,['library','dark']);
});

test('a failed save is not reported as success and a later replacement preview invalidates the older ticket',()=>{
  const f=fixture(),first=f.begin(),second=f.begin('star this page','m2'); assert.equal(first.run().ok,false);
  f.state.error=true;assert.equal(second.run().ok,false);assert.deepEqual(f.writes,[]);
});

// Exercise each branch's production IPC route against its own profile API.
// No model, tool-loop dispatch or arbitrary URL is available to this fixture.
test('real main-process IPC route requires the live shell and fresh typed turn; star and library use the native stores',async()=>{
  const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path'),{pathToFileURL}=require('node:url');
  const filename=require.resolve('../../code/src/main/browser'),source=fs.readFileSync(filename,'utf8');
  const lo=source.indexOf('  function isTabReadShell('),hi=source.indexOf('  // Streams the reply',lo);
  assert.ok(lo>0 && hi>lo);
  const url='https://example.test/visible',other='https://example.test/not-selected',writes=[],opens=[],chat={messages:[]};
  const data={bookmarks:{roots:{bar:[],other:[]}}},frame={url:pathToFileURL(path.join(path.dirname(filename),'../renderer/shell.html')).href};
  const sender={mainFrame:frame,isDestroyed:()=>false},event={sender,senderFrame:frame};
  const tab={id:'active',title:'Visible',view:{webContents:{getURL:()=>url,isDestroyed:()=>false,isLoadingMainFrame:()=>false}}};
  const st={id:'window',accountId:'one',active:'active',order:['active'],tabs:new Map([['active',tab]]),win:{webContents:sender}};
  let handler;
  const env={nativeShellUrl:frame.url,pathToFileURL,path,__dirname:path.dirname(filename),require:require('node:module').createRequire(filename),
    ipcMain:{handle:(name,fn)=>{assert.equal(name,'dex:ai-native-action');handler=fn;}},
    needChrome:()=>({st,shell:true}),tabReadDocumentEpoch:new WeakMap(),getAccountMeta:id=>id===st.accountId,
    accData:id=>{assert.equal(id,'one');return data;},chatStore:()=>({find:id=>id==='chat'?chat:null}),
    S:{settings:{}},workspaceTabs:{belongs:()=>true},siteAiOff:()=>false,parity:{webUrl},
    findPageBookmark:(b,target)=>b.roots.other.find(row=>row.url===target),
    addPageBookmark:(_st,d,bm,folder)=>{assert.equal(folder,'other');d.bookmarks.roots.other.push({...bm});writes.push(bm.url);},
    profile:{saveAccountBookmarks:(account,b)=>{assert.equal(account,'one');writes.push(b.roots.other[0].url);return true;}},
    pushStateForAccount:()=>{},newTab:(_wid,u)=>{opens.push(u);return 'library';},
    crypto:require('node:crypto'),AbortController,Date,URL,ai:{status:()=>({hasKey:false})},
  };
  vm.runInNewContext(source.slice(lo,hi),env);
  async function submit(text,id='m',extra={},conversation=false) {
    const p=await handler(event,{text,preview:true,conversation});assert.equal(typeof p.ticket,'string');
    chat.messages.push({role:'user',text,model:'dexi-local',id,createdAt:Date.now(),...extra});
    return handler(event,{...p,text,preview:false,chatId:'chat',messageId:id,reqId:'run',url:other});
  }
  for(const [i,extra] of [{replyTo:'older'},{model:'provider'},{context:{text:'bookmark'}},{forwardedFrom:'old'},{images:[{}]},{createdAt:Date.now()+30000}].entries()){
    assert.equal((await submit('bookmark this page','bad'+i,extra)).ok,false);
  }
  assert.deepEqual(writes,[]);
  assert.equal((await submit('bookmark this page','m1')).text,'Starred this page in your bookmarks.');
  assert.match((await submit('star this page','m2')).text,/already starred/);assert.deepEqual(writes,[url]);
  assert.equal((await submit('list my sidebar bookmarks','m3')).text,'Opened your Bookmarks library.');
  assert.deepEqual(opens,['dexerion://bookmarks']);
  for (const hasKey of [false,true]) {
    env.ai.status=()=>({hasKey});
    assert.equal(await handler(event,{text:'Make me a website that can show bookmarks',preview:true}),null);
    assert.match((await submit('Could you save this to the reading list?','read-'+hasKey)).text,/Nothing was saved/);
    assert.match((await submit('Make a study workspace for me','workspace-'+hasKey)).text,/Nothing was created/);
  }
  // The real composer sends conversation:true, unlike explicitly local IPC.
  // With a provider connected, only unsupported/ambiguous requests stay
  // local. A definite save is still the model-selectable native skill.
  env.ai.status=()=>({hasKey:true});
  assert.match((await submit('Could you save this to the reading list?','ambiguous',{},true)).text,/Nothing was saved/);
  assert.match((await submit('Make a study workspace for me','unsupported',{},true)).text,/Nothing was created/);
  for(const text of [
    'Could you stash this article in my Reading List?',
    'Could you save the page I’m on to my reading list for later?',
    'Keep this article in my reading list for later.',
    'I’d like this page saved to my reading list.',
  ]) assert.equal(await handler(event,{text,preview:true,conversation:true}),null,text);
  env.ai.status=()=>({hasKey:false});
  assert.match((await submit('Could you save the page I’m on to my reading list for later?','offline-reading',{},true)).text,
    /Nothing was saved/);
  env.ai.status=()=>({hasKey:true});
  assert.equal(await handler(event,{text:'Add a Reading List section to this website',preview:true,conversation:true}),null);
  assert.deepEqual(writes,[url]);
  assert.deepEqual(opens,['dexerion://bookmarks']);
  const child={...event,senderFrame:{url:frame.url}};
  await assert.rejects(handler(child,{text:'star this page',preview:true}),/denied/);
});

test('the shipped sidebar asks trusted main about plain local commands without requiring task or timer keywords', async () => {
  const { readFileSync } = require('node:fs');
  const path = require('node:path');
  const source = readFileSync(path.resolve(__dirname,'../../code/src/renderer/ai-sidebar.js'),'utf8');
  const begin = source.indexOf('    let nativeCommand = null;');
  const end = source.indexOf('    // The setup card starts hidden',begin);
  assert(begin > 0 && end > begin);
  const AsyncFunction = (async function(){}).constructor;
  const probe = new AsyncFunction('window','text','files','preset','target','isTabComparison','agentPrefs = {}','pagePrefs = {}',
    source.slice(begin,end) + '\nreturn nativeCommand;');
  const calls=[];
  const fixture={dexerion:{invoke:async (...params)=>{calls.push(params);return {accountId:'one',ticket:'fixture'};}}};
  for(const text of ['Star this page','Switch to light mode','Add them in Dexerion']) {
    assert.deepEqual(await probe(fixture,text,[],null,null,()=>false),{text,accountId:'one',ticket:'fixture',preview:false});
  }
  for (const context of [
    ['Star this page',[{}],null,null,()=>false],
    ['Star this page',[],{},null,()=>false],
    ['Star this page',[],null,{},()=>false],
    ['Compare my open tabs',[],null,null,()=>true],
    ['x'.repeat(701),[],null,null,()=>false],
  ]) assert.equal(await probe(fixture,...context),null);
  assert.deepEqual(calls.map(([channel,{text,preview}])=>[channel,text,preview]),[
    ['dex:ai-native-action','Star this page',true],
    ['dex:ai-native-action','Switch to light mode',true],
    ['dex:ai-native-action','Add them in Dexerion',true],
  ]);
});

test('exact reported requests use keyless named bookmark, theme and no-op rather than general skills',()=>{
  assert.equal(parse('could you help me remove the google drive starred tab?'),'unstar:google drive');
  assert.equal(parse('can you change my browser settings to light mode'),'light_theme');
  assert.equal(parse('ok can you please dont make a new task for sunning hte clothes due 7 pm'),'no_task');
  for (const unsafe of ['remove all bookmarks','do not unstar Google Drive','"unstar Google Drive"','remove the Dropbox bookmark and the Google Drive starred tab','unstar https://drive.google.com/']) assert.equal(parse(unsafe),null,unsafe);
  const f=fixture();
  assert.equal(f.begin('ok can you please dont make a new task for sunning hte clothes due 7 pm').run().text,'No task was added.');
  assert.deepEqual(f.writes,[]);
});

test('named unstar matches a unique saved bookmark and invalidates replaced rows',()=>{
  const store=require('../../code/src/main/dexi-named-bookmark');
  const drive={title:'My Drive',url:'https://drive.google.com/drive/my-drive'};
  const distractor={title:'Drive lookalike',url:'https://drive.google.com.example.test/'};
  const second={title:'Shared with me',url:'https://drive.google.com/drive/shared-with-me'};
  const bookmarks={roots:{bar:[distractor],other:[drive,second]}};
  assert.equal(store.named(bookmarks,'Google Drive').status,'ambiguous');
  const snap=store.named(bookmarks,'My Drive');
  assert.equal(snap.url,drive.url);
  assert.equal(store.stillMatches(bookmarks,snap),true);
  bookmarks.roots.other[0]={...drive};
  assert.equal(store.stillMatches(bookmarks,snap),false);
  const current=store.named(bookmarks,'My Drive');
  assert.equal(store.stillMatches(bookmarks,current),true);
  bookmarks.roots.other.shift();
  assert.equal(store.stillMatches(bookmarks,current),false);
  assert.equal(store.named(bookmarks,'Google Drive').url,second.url);
  assert.equal(store.named(bookmarks,'oogle drive').status,'missing');
});

test('Retry retains the connected local receipt before any transcript write or provider call', async()=>{
  const {readFileSync}=require('node:fs');
  const {runInNewContext}=require('node:vm');
  const {resolve}=require('node:path');
  const source=readFileSync(resolve(__dirname,'../../code/src/renderer/ai-sidebar.js'),'utf8');
  const from=source.indexOf('  async function retryLast()');
  const to=source.indexOf('  // One-click starters',from);
  assert.ok(from>=0 && to>from);
  const user={role:'user',text:'Please start my focus session'};
  const local={role:'model',model:'dexi-local',text:'Focus session started.'};
  const remote={role:'model',model:'test-provider',text:'Here is an answer.'};
  for(const [rows,canRetry] of [[[user,local],false],[[user,local,{role:'user',text:'Question'},remote],true]]){
    const calls=[],hint=[],activeChat={id:'chat',messages:rows};
    await runInNewContext(source.slice(from,to)+'\nretryLast()',{
      busy:false,localAskPending:()=>false,pendingChatNavigation:false,activeChat,send:{},
      hintNote:x=>hint.push(x),renderList:()=>{},renderMessages:()=>{},
      deliver:async()=>{calls.push('provider');},window:{dexerion:{invoke:async(key,...args)=>{
        calls.push(key);
        if(key==='dex:ai-chat-open') return activeChat;
        if(key==='dex:ai-chat-append' && args[0].message.model==='dexi-local')
          assert.equal(args[0].message.text,local.text);
      }}}
    });
    if(canRetry){
      assert.equal(calls[0],'dex:ai-chat-clear');
      assert.equal(calls.at(-1),'provider');
      assert.equal(calls.filter(x=>x==='dex:ai-chat-append').length,3);
    } else {
      assert.deepEqual(calls,[]);
      assert.match(hint[0],/Send a new message/);
    }
  }
});
