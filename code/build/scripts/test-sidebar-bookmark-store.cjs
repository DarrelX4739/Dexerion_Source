'use strict';

const {test}=require('node:test'), assert=require('node:assert/strict');
const fs=require('node:fs'), os=require('node:os'), path=require('node:path'), vm=require('node:vm');
const {createRequire}=require('node:module');
const workspaceTabs=require('../../code/src/main/workspaces');
const pinnedTabs=require('../../code/src/main/pinned-tabs');
const parity=require('../../code/src/main/browser-parity');
const source=fs.readFileSync(require.resolve('../../code/src/main/browser'),'utf8');
function between(start,end) {
  const a=source.indexOf(start), b=source.indexOf(end,a+1);
  assert.ok(a>=0&&b>a);return source.slice(a,b);
}
const copy=value=>JSON.parse(JSON.stringify(value));
const empty=()=>({bookmarks:{roots:{bar:[],other:[]},tabFolders:[]}});
function fixture() {
  const windows=new Map(), data=new Map([['default',empty()],['work',empty()]]);
  const writes=[],events=[],starts=[];
  let save=true;
  function win(id, accountId) {
    const st={id,accountId,active:'web',activeWorkspace:'main',workspaces:new Map([['main',{}]]),order:['web','new'],
      tabs:new Map([['web',{id:'web',url:'https://fixture.test/',title:'Fixture',workspaceId:'main',groupId:'group'}],
        ['new',{id:'new',url:'dexerion://newtab',workspaceId:'main',
          view:{webContents:{isDestroyed:()=>false,send:channel=>events.push([id,channel])}}}]]),
      win:{webContents:{send:channel=>events.push([id,channel])}},
    };
    windows.set(id,st);return st;
  }
  const a=win(1,'default'), b=win(2,'default'), c=win(3,'work');
  const ctx=vm.createContext({windows,workspaceTabs,pinnedTabs,parity,crypto:require('node:crypto'),
    S:{settings:{showBookmarksBar:false}},getAccountMeta:aid=>data.has(aid),accData:aid=>data.get(aid),
    profile:{saveAccountBookmarks(aid,state){writes.push([aid,copy(state)]);return save;}},
    resolveBookmarkFavicon:(_aid,url)=>starts.push(url), sweepGroups(){},persistSoon(){},
    pushStateForAccount:aid=>events.push([aid,'state']),pushState:id=>events.push([id,'state']),
  });
  vm.runInContext(between('  function setTabPinned(', "  ipcMain.handle('dex:tab-pin'")+
    between('  function publishBookmarks(', '  function bookmarkAllTabs(')+
    between('  const starredCache', "  ipcMain.handle('dex:bookmark-add'"),ctx);
  return {a,b,c, data,writes,events,starts, pin:(st,id,value)=>ctx.setTabPinned(st,id,value),
    project:(aid,sidebarOnly=false)=>ctx.starredShortcuts(data.get(aid).bookmarks,sidebarOnly), file:()=>{save=false;},
    existing: (aid,url)=>ctx.findPageBookmark(data.get(aid).bookmarks,url),
    unstar: (st,url)=>ctx.removePageBookmark(st,data.get(st.accountId),url)};
}

test('pinning a real web tab durably stars it and updates only New Tabs in its own account',()=>{
  const f=fixture();
  assert.equal(f.pin(f.a,'web',true),true);
  assert.equal(f.a.tabs.get('web').pinned,true);
  assert.equal(f.a.tabs.get('web').groupId,null);
  assert.equal(f.writes[0][0],'default');
  assert.equal(f.writes[0][1].roots.other[0].url,'https://fixture.test/');
  assert.equal(f.writes[0][1].roots.bar.length,0);
  assert.deepEqual(f.events,[['default','state'],[1,'dex:bookmarks-changed'],[2,'dex:bookmarks-changed']]);
  assert.equal(f.project('work').rows.length,0);
  assert.equal(f.pin(f.a,'web',false),true);
  assert.equal(f.a.tabs.get('web').pinned,false);
  assert.equal(f.project('default').rows[0].url,'https://fixture.test/');
  assert.equal(f.project('default',true).rows.length,0,'unpin removes the shortcut entirely');
  assert.equal(f.writes.length,2,'one pin plus one sidebar preference save');
  const savedBookmark=f.writes[0][1].roots.other[0];
  assert.deepEqual(f.writes[1][1].roots.other[0],{...savedBookmark,hideFromPinnedSection:true});
  assert.equal(f.pin(f.a,'web',true),true);
  assert.equal(f.writes.length,3);
  assert.deepEqual(f.writes[2][1].roots.other,[savedBookmark]);
  assert.equal(f.project('default',true).rows.length,1,'explicit re-pin restores its shortcut');
  assert.equal(f.pin(f.a,'new',true),true,'the existing internal tab pin remains usable');
  assert.equal(f.writes.length,3,'internal URLs are never saved to the library');
});

test('an existing nested duplicate is reused without moving it; failed save never partly pins',()=>{
  const f=fixture();
  const state=f.data.get('default').bookmarks;
  const nested={id:'bookmark',url:'https://fixture.test/',title:'Filed',at:1,tabFolderId:'folder'};
  state.roots.bar.push(nested);
  state.tabFolders.push({id:'folder',name:'Keep this',kind:'custom',root:'bar'});
  assert.equal(f.pin(f.a,'web',true),true);
  assert.equal(f.writes.length,0);
  assert.equal(f.project('default').rows[0],nested);
  assert.equal(f.existing('default',nested.url).folderId,'folder');
  assert.deepEqual(state.tabFolders,[{id:'folder',name:'Keep this',kind:'custom',root:'bar'}]);
  assert.notEqual(f.project('default'),f.project('work'));
  f.file();
  assert.equal(f.pin(f.c,'web',true),false);
  assert.equal(f.c.tabs.get('web').pinned,undefined);
  assert.equal(f.data.get('work').bookmarks.roots.other.length,0);
  assert.ok(f.events.some(x=>x[0]===3&&x[1]==='dex:bookmark-error'));
});

test('the projected rail is capped, ordered, deduplicated, and retains no live page handles',()=>{
  const f=fixture(), roots=f.data.get('default').bookmarks.roots;
  for(let i=0;i<100;i++) roots.other.push({id:'old-'+i,url:'https://valid.test/'+i,title:'Item '+i,at:i});
  const newest={id:'recent',url:'https://valid.test/10',title:'Pinned once',at:1000};
  roots.bar.push(newest,{id:'off',url:'file:///internal/profile.txt',at:2000});
  const p=f.project('default');
  assert.equal(p.rows.length,60);
  assert.equal(p.rows[0],newest);
  assert.equal(p.more,true);
  assert.equal(p.rows.some(x=>x.url.startsWith('file:')),false);
  assert.equal(new Set(p.rows.map(x=>x.url)).size,p.rows.length);
  assert.equal(f.project('default'),p,'identical object cached during ordinary tab events');
  assert.deepEqual(f.events,[]);assert.deepEqual(f.starts,[]);
});

test('fresh profiles hide the strip without overriding explicit true or false',t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'dex-bookmark-strip-'));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  const file=require.resolve('../../code/src/main/profile');
  const use=createRequire(file), mod={exports:{}};
  new Function('require','module','__dirname',fs.readFileSync(file,'utf8'))(
    spec=>spec==='electron'?{app:{getPath:()=>directory}}:use(spec),mod,path.dirname(file));
  function bookmarkBar(setting) {
    if(setting!==undefined)fs.writeFileSync(path.join(directory,'settings.json'),JSON.stringify({showBookmarksBar:setting}));
    const profile=new mod.exports.ProfileStore();
    profile.load();return profile.data.settings.showBookmarksBar;
  }
  assert.equal(bookmarkBar(),false);
  assert.equal(bookmarkBar(true),true);
  assert.equal(bookmarkBar(false),false);
});

test('toolbar unstar clears that URL across roots without unpinning or changing another account',()=>{
  const f=fixture(), url='https://fixture.test/';
  assert.equal(f.pin(f.a,'web',true),true);
  const state=f.data.get('default').bookmarks;
  state.roots.bar.push({id:'nested',url,tabFolderId:'folder'},{id:'keep',url:'https://keep.test/'});
  state.tabFolders.push({id:'folder',name:'Empty after unstar',kind:'custom',root:'bar'});
  assert.equal(f.project('default').rows.some(row=>row.url===url),true);
  f.unstar(f.a,url);
  const updated=f.data.get('default').bookmarks;
  assert.notEqual(updated,state);
  assert.deepEqual(copy(updated.roots),{bar:[{id:'keep',url:'https://keep.test/'}],other:[]});
  assert.equal(updated.tabFolders[0].name,'Empty after unstar');
  assert.equal(f.a.tabs.get('web').pinned,true);
  assert.equal(f.project('default').rows.some(row=>row.url===url),false);
  assert.equal(f.writes.every(([aid])=>aid==='default'),true);
});

test('unpin hides all saved shortcuts for the originally pinned URL, never a different visited URL or account',()=>{
  const f=fixture(), url='https://fixture.test/', visited='https://other.test/';
  const roots=f.data.get('default').bookmarks.roots;
  roots.bar.push({id:'first',url,tabFolderId:'work'});
  roots.other.push({id:'second',url},{id:'visited',url:visited});
  f.data.get('work').bookmarks.roots.other.push({id:'other-account',url});
  assert.equal(f.pin(f.a,'web',true),true);
  f.a.tabs.get('web').url=visited;
  assert.equal(f.pin(f.a,'web',false),true);
  assert.equal(f.a.active,'web');
  assert.equal(f.a.tabs.get('web').url,visited);
  assert.equal(f.a.tabs.get('web').pinned,false);
  assert.equal(f.project('default',true).rows[0].url,visited);
  assert.equal(f.project('default',true).rows.length,1);
  assert.equal(f.project('default').rows.length,2);
  assert.equal(f.project('work',true).rows[0].url,url);
  assert.equal(f.data.get('default').bookmarks.roots.bar[0].tabFolderId,'work');
  f.data.get('default').bookmarks=copy(f.writes.at(-1)[1]);
  assert.equal(f.project('default',true).rows.some(row=>row.url===url),false,'survives profile rehydration');
});

test('a failed hide write leaves the pin, tab and bookmarks unchanged',()=>{
  const f=fixture();
  assert.equal(f.pin(f.a,'web',true),true);
  const bookmarks=copy(f.data.get('default').bookmarks), order=[...f.a.order];
  f.file();
  assert.equal(f.pin(f.a,'web',false),false);
  assert.equal(f.a.tabs.get('web').pinned,true);
  assert.deepEqual(f.a.order,order);
  assert.deepEqual(copy(f.data.get('default').bookmarks),bookmarks);
});
