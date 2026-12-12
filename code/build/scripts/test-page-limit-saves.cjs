'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const dir = path.resolve(__dirname, '../../code/src/renderer');
const source = fs.readFileSync(path.join(dir,'ai-sidebar.js'),'utf8');
const area = source.slice(source.indexOf('  const pageLimits ='), source.indexOf('  // Per-site switch for the active tab'));
assert.ok(area.includes('async function savePageLimit'));
const prefs = (contextChars, rest = {}) => ({contextChars,usePage:false,fullPage:false,useSelection:true,...rest});
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes,no) => { resolve=yes; reject=no; });
  return {promise,resolve,reject};
}
const tick = () => new Promise(resolve => setImmediate(resolve));
function setup() {
  const writes=[], reads=[], subscriptions=new Map();
  const select={value:'12000'}, status={textContent:''}, panel={hidden:false}, sheet={hidden:false};
  const context={
    panel,
    $:selector => ({'#ai-set-context-chars':select,'#ai-set-context-chars-status':status,'#ai-settings-sheet':sheet})[selector],
    window:{dexerion:{on:(event,fn)=>subscriptions.set(event,fn),invoke:(channel,patch) => {
      const wait=deferred();
      if (channel==='dex:ai-page-set') {
        assert.deepEqual(Object.keys(patch),['contextChars']);
        writes.push({want:patch.contextChars,...wait});
      } else {
        assert.equal(channel,'dex:ai-page-get');
        reads.push(wait);
      }
      return wait.promise;
    }}},
  };
  const actions=vm.runInNewContext(area+'({watchPageLimitRead,queuePageLimit,resetPageLimit})',context);
  return {writes,reads,select,status,panel,sheet,...actions,
    invalidate(){subscriptions.get('dex:ai-page-limit-updated')?.();},
    choose(value) {select.value=String(value); actions.queuePageLimit(select);},
    seed(value) {return actions.watchPageLimitRead(Promise.resolve(prefs(value)));}};
}

test('an old or older opening cap read cannot replace a confirmed native selection', async () => {
  const m=setup();
  await m.seed(12000);
  const pending=deferred();
  const read=m.watchPageLimitRead(pending.promise);
  m.choose(4000);
  m.writes[0].resolve(prefs(4000));
  await tick();
  pending.resolve(prefs(12000));
  await read;
  assert.equal(m.select.value,'4000');
  const older=deferred();
  const olderRead=m.watchPageLimitRead(older.promise);
  await m.seed(8000);
  older.resolve(prefs(12000));
  await olderRead;
  assert.equal(m.select.value,'8000');
  assert.equal(m.status.textContent,'');
});

test('a cold opening snapshot cannot repaint a newer keyboard choice or manufacture permission changes', async () => {
  const m=setup();
  const waitingStatus=deferred();
  const capReady=m.watchPageLimitRead(Promise.resolve(prefs(12000)));
  const opened=Promise.all([capReady,waitingStatus.promise]);
  await capReady;
  m.choose(4000);
  m.writes[0].resolve(prefs(4000));
  await tick();
  waitingStatus.resolve({online:false});
  const prior=await opened;
  assert.equal(prior[0].contextChars,12000); // the unrelated sheet still receives its ordinary snapshot
  assert.equal(m.select.value,'4000');
  assert.equal(m.status.textContent,'');
  assert.match(source,/watchPageLimitRead\(window\.dexerion\.invoke\('dex:ai-page-get'\)/);
  assert.doesNotMatch(source,/sel\('ai-set-context-chars',\s*page\.contextChars\)/);
});

test('rapid keyboard choices coalesce; latest rejected save restores the last acknowledged cap', async () => {
  const m=setup();
  await m.seed(12000);
  m.choose(4000);
  m.choose(8000);
  m.choose(60000);
  const readDuring=m.watchPageLimitRead(Promise.resolve(prefs(12000)));
  await readDuring;
  assert.deepEqual(m.writes.map(x=>x.want),[4000]);
  assert.equal(m.select.value,'60000');
  m.writes[0].resolve(prefs(4000));
  await tick();
  assert.deepEqual(m.writes.map(x=>x.want),[4000,60000]);
  assert.equal(m.select.value,'60000');
  m.writes[1].resolve(prefs(4000,{contextCharsSaveFailed:true}));
  await tick();
  assert.equal(m.select.value,'4000');
  assert.match(m.status.textContent,/Couldn’t save.*last confirmed limit/);
  m.choose(8000);
  m.writes[2].resolve(prefs(8000));
  await tick();
  assert.equal(m.select.value,'8000');
  assert.equal(m.status.textContent,'');
});

test('a superseded rejected write does not hide a newer choice or show a stale error', async () => {
  const m=setup();
  await m.seed(12000);
  m.choose(4000);
  m.choose(60000);
  m.writes[0].resolve(prefs(12000,{contextCharsSaveFailed:true}));
  await tick();
  assert.equal(m.select.value,'60000');
  assert.equal(m.status.textContent,'');
  m.writes[1].resolve(prefs(60000));
  await tick();
  assert.equal(m.select.value,'60000');
  assert.equal(m.status.textContent,'');
});

test('unknown failed IPC recovers a verified cap or truthfully leaves it unknown', async () => {
  for (const actual of [8000,null]) {
    const m=setup();
    m.choose(4000);
    m.writes[0].reject(Error('disposable failure'));
    await tick();
    if (actual===null) m.reads[0].reject(Error('not available'));
    else m.reads[0].resolve(prefs(actual));
    await tick();
    assert.equal(m.select.value,actual===null?'':String(actual));
    assert.match(m.status.textContent,actual===null?/save or confirm/:/last confirmed limit/);
  }
});

test('switching account discards pending old reads and writes without applying queued old choices', async () => {
  const m=setup();
  await m.seed(8000);
  const read=deferred();
  const old=m.watchPageLimitRead(read.promise);
  m.choose(4000);
  m.choose(60000);
  m.resetPageLimit();
  await m.seed(24000);
  read.resolve(prefs(8000));
  m.writes[0].resolve(prefs(4000));
  await old;
  await tick();
  assert.equal(m.select.value,'24000');
  assert.deepEqual(m.writes.map(x=>x.want),[4000]);
  assert.equal(m.status.textContent,'');
});

test('peer invalidation waits for the latest edit and preserves a failed-save notice', async () => {
  const m=setup();
  await m.seed(12000);
  m.choose(4000);
  m.choose(60000);
  m.invalidate();
  assert.equal(m.reads.length,0);
  m.writes[0].resolve(prefs(4000));
  await tick();
  assert.equal(m.select.value,'60000');
  assert.equal(m.reads.length,0);
  m.writes[1].resolve(prefs(4000,{contextCharsSaveFailed:true}));
  await tick();
  assert.equal(m.select.value,'4000');
  assert.equal(m.reads.length,1);
  const error=m.status.textContent;
  assert.match(error,/Couldn’t save.*last confirmed limit/);
  m.reads[0].resolve(prefs(8000));
  await tick();
  assert.equal(m.select.value,'8000');
  assert.equal(m.status.textContent,error);
});

test('peer read that overlaps a local choice is discarded and refreshed after acknowledgement', async () => {
  const m=setup();
  await m.seed(12000);
  m.invalidate();
  assert.equal(m.reads.length,1);
  m.choose(60000);
  m.reads[0].resolve(prefs(8000));
  await tick();
  assert.equal(m.select.value,'60000');
  m.writes[0].reject(Error('unavailable acknowledgement'));
  await tick();
  assert.match(m.status.textContent,/Couldn’t save/);
  assert.equal(m.reads.length,2);
  m.reads[1].resolve(prefs(8000));
  await tick();
  assert.equal(m.select.value,'8000');
  assert.match(m.status.textContent,/Couldn’t save/);
});

test('a closed Settings sheet is idle and discards a pending peer read on hide or account change', async () => {
  const m=setup();
  await m.seed(12000);
  m.sheet.hidden=true;
  m.invalidate();
  assert.equal(m.reads.length,0);
  m.sheet.hidden=false;
  await m.seed(8000); // ordinary opening GET already refreshes the value
  assert.equal(m.select.value,'8000');
  m.invalidate();
  assert.equal(m.reads.length,1);
  m.panel.hidden=true;
  m.reads[0].resolve(prefs(24000));
  await tick();
  assert.equal(m.select.value,'8000');
  m.panel.hidden=false;
  await m.seed(24000); // reopening the sidebar with a mounted sheet
  m.invalidate();
  assert.equal(m.reads.length,2);
  m.resetPageLimit();
  await m.seed(4000); // new account
  m.reads[1].resolve(prefs(60000));
  await tick();
  assert.equal(m.select.value,'4000');
});

test('the associated native select keeps its five choices and a scoped live status', () => {
  const html=fs.readFileSync(path.join(dir,'shell.html'),'utf8');
  const css=fs.readFileSync(path.join(dir,'shell.css'),'utf8');
  const fragment=html.match(/<select[^>]+id="ai-set-context-chars"[\s\S]+?<\/select>/)?.[0];
  assert.ok(fragment);
  assert.match(fragment,/aria-describedby="ai-set-context-chars-status"/);
  assert.deepEqual([...fragment.matchAll(/<option value="(\d+)"/g)].map(x=>Number(x[1])),[4000,8000,12000,24000,60000]);
  assert.match(html,/<label[^>]+for="ai-set-context-chars">Page text limit \(characters\)<\/label>/);
  assert.match(html,/<p[^>]+id="ai-set-context-chars-status" role="status" aria-atomic="true"><\/p>/);
  assert.match(css,/#ai-set-context-chars-status:empty\s*\{[^}]*position:absolute/);
});

test('shared committed cap reaches an already-open owned peer select, not another account', async t => {
  const os = require('node:os');
  const {createRequire} = require('node:module');
  const {JSDOM} = require('jsdom');
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'dex-page-cap-peers-'));
  t.after(() => fs.rmSync(root,{recursive:true,force:true}));
  const mainDir = path.resolve(dir,'../main');
  const profilePath = path.join(mainDir,'profile.js');
  const profileModule = {exports:{}};
  const local = createRequire(profilePath);
  new Function('require','module','__dirname',fs.readFileSync(profilePath,'utf8'))(
    name=>name==='electron' ? {app:{getPath:()=>root}} : local(name),profileModule,mainDir);
  const {ProfileStore,DEFAULT_AI_CONTEXT_CHARS,isAiContextChars} = profileModule.exports;
  const profile = new ProfileStore();
  const main = fs.readFileSync(path.join(mainDir,'browser.js'),'utf8');
  const pagePrefs = main.match(/  function pagePrefs\(A\) \{[\s\S]*?(?=  \/\/ ---------- per-site AI off)/)?.[0];
  const shellGuard = main.match(/  function isTabReadShell\(e, st\) \{[\s\S]*?(?=  const naturalNative)/)?.[0];
  const handlers = main.match(/  ipcMain\.handle\('dex:ai-page-get',[\s\S]*?(?=  \/\/ User-owned capability switches)/)?.[0];
  assert.ok(pagePrefs && shellGuard && handlers);
  const ipc = new Map(), windows = new Map(), accounts = new Map(), receipts = [];
  const url = 'file:///owned-page-cap-fixture/shell.html';
  const load = id => {
    if (!accounts.has(id)) accounts.set(id,profile.loadAccountData(id));
    return accounts.get(id);
  };
  const noPermissionChange = () => assert.fail('cap-only IPC must not change consent or queue general autosave');
  new Function('ipcMain','Aof','profile','DEFAULT_AI_CONTEXT_CHARS','isAiContextChars','nativeShellUrl',
    'getAccountMeta','saveAcc','setAiCap','broadcastCaps','windows',pagePrefs+shellGuard+handlers)(
    {handle:(key,fn)=>ipc.set(key,fn)}, e=>({st:e.st,A:load(e.st.accountId)}),profile,DEFAULT_AI_CONTEXT_CHARS,
    isAiContextChars,url,id=>['default','third'].includes(id)?{id}:null,noPermissionChange,noPermissionChange,
    noPermissionChange,windows);

  const html = fs.readFileSync(path.join(dir,'shell.html'),'utf8');
  const selectHtml = html.match(/<select[^>]+id="ai-set-context-chars"[\s\S]+?<\/select>/)?.[0];
  assert.ok(selectHtml);
  const makeWindow = (name, accountId, flags = {}) => {
    const dom = new JSDOM('<aside id="ai-sidebar"><div id="ai-settings-sheet">'+selectHtml+
      '<p id="ai-set-context-chars-status"></p></div></aside>');
    t.after(()=>dom.window.close());
    const document=dom.window.document, select=document.querySelector('select');
    const panel=document.querySelector('#ai-sidebar'), sheet=document.querySelector('#ai-settings-sheet');
    const listeners=new Map(), pending=[];
    const frame={url};
    const webContents={mainFrame:frame,isDestroyed:()=>!!flags.deadContents,
      getURL:()=>flags.otherSurface?'dexerion://other':url,send:(...args)=>{
      receipts.push({name,args});
      const [event,...payload]=args;
      queueMicrotask(()=>listeners.get(event)?.(...payload));
    }};
    const st={accountId,win:{webContents,isDestroyed:()=>!!flags.closed},...flags};
    windows.set(name,st);
    const event={st,sender:webContents,senderFrame:frame};
    const bridge={
      on:(channel,cb)=>listeners.set(channel,cb),
      invoke:(channel,patch)=>{
        const answer=ipc.get(channel)(event,patch);
        if (channel==='dex:ai-page-get') pending.push(answer);
        return Promise.resolve(answer);
      },
    };
    const actions=vm.runInNewContext(area+'({watchPageLimitRead,queuePageLimit})',{
      window:{dexerion:bridge},panel,document,$:sel=>document.querySelector(sel),
    });
    select.addEventListener('change',()=>actions.queuePageLimit(select));
    return {document,select,panel,sheet,pending,
      open:()=>{ sheet.hidden=false; return actions.watchPageLimitRead(bridge.invoke('dex:ai-page-get')); },
      choose(value){select.value=String(value);select.dispatchEvent(new dom.window.Event('change'));},
      authoritative:()=>ipc.get('dex:ai-page-get')(event)};
  };
  const origin=makeWindow('origin','default');
  const peer=makeWindow('peer','default');
  const other=makeWindow('other','third');
  const privatePeer=makeWindow('private','default',{private:true});
  const preview=makeWindow('preview','default',{preview:true});
  const closed=makeWindow('closed','default',{closed:true});
  const deadContents=makeWindow('dead','default',{deadContents:true});
  const wrongSurface=makeWindow('not-shell','default',{otherSurface:true});
  await Promise.all([origin.open(),peer.open(),other.open(),privatePeer.open(),preview.open(),closed.open(),
    deadContents.open(),wrongSurface.open()]);
  peer.select.focus();
  assert.equal(peer.document.activeElement,peer.select);
  assert.equal(peer.select.value,'12000');
  origin.choose(4000);
  await tick();
  assert.deepEqual(peer.authoritative(),prefs(4000));
  assert.equal(peer.select.value,'4000','the visible peer must agree without closing or reopening its sheet');
  assert.equal(peer.document.activeElement,peer.select);
  assert.equal(peer.sheet.hidden,false);
  assert.deepEqual(other.authoritative(),prefs(12000));
  assert.equal(other.select.value,'12000');
  assert.deepEqual(receipts,[{name:'peer',args:['dex:ai-page-limit-updated']}]);
  assert.equal(other.pending.length,1);
  assert.deepEqual(peer.pending.map(p=>p.contextChars),[12000,4000]);

  // Same setting is a no-op; a malformed sidecar rejects a new choice.
  // In neither case should another shell receive a notification.
  origin.choose(4000);
  const file=path.join(profile.accountDir('default'),'ai-context-chars.json');
  fs.writeFileSync(file,'owned invalid cap fixture\n');
  origin.choose(8000);
  await tick();
  assert.equal(origin.select.value,'4000');
  assert.equal(peer.select.value,'4000');
  assert.deepEqual(receipts,[{name:'peer',args:['dex:ai-page-limit-updated']}]);
  assert.equal(fs.readFileSync(file,'utf8'),'owned invalid cap fixture\n');
  peer.sheet.hidden=true;
  await peer.open();
  assert.deepEqual(peer.authoritative(),prefs(4000));
  assert.equal(peer.select.value,'4000');
});
