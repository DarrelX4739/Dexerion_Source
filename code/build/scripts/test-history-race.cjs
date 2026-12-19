'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const {JSDOM} = require('jsdom'), fs=require('node:fs'), path=require('node:path');
const html=fs.readFileSync(path.join(__dirname,'../../code/src/renderer/pages/history.html'),'utf8');
const preload=fs.readFileSync(path.join(__dirname,'../../code/preload.js'),'utf8');
const drain=()=>new Promise(resolve => setImmediate(resolve));
function fixture() {
  const requests=[], failures=[], events=new Map();
  const dom=new JSDOM(html,{url:'dexerion://history/',runScripts:'dangerously',beforeParse(win){
    win.process={isMainFrame:true};
    win.require=()=>({
      contextBridge:{exposeInMainWorld(name,api){win[name]=api;}},
      ipcRenderer:{
        on:(name,fn)=>events.set(name,fn),
        invoke(channel,query){return new Promise((resolve,reject)=>requests.push({channel,query,resolve,reject}));},
      },
    });
    win.eval(preload);
    win.DexPage={fail(err,retry){win.retry=retry;failures.push(err.message);}};
  }});
  const q=dom.window.document.getElementById('q'), list=dom.window.document.getElementById('list');
  return {requests,failures,list,q,clear:()=>events.get('dex:settings-history-cleared')(),document:dom.window.document,search(value){q.value=value;q.dispatchEvent(new dom.window.Event('input'));},close:()=>dom.window.close()};
}
test('an older success or error cannot replace the newer search results', async t=>{
  const f=fixture();t.after(f.close);
  f.search('old');f.search('new');
  const at=new Date(2026,10,28,21).valueOf();
  f.requests[2].resolve([{title:'New hit',url:'https://new.example/',at}]);await drain();
  f.requests[1].reject(Error('Stale error'));f.requests[0].resolve([{title:'Stale hit',url:'https://old.example/',at}]);await drain();
  assert.equal(f.list.querySelector('.main').tagName,'BUTTON');
  assert.match(f.list.textContent,/New hit/);assert.doesNotMatch(f.list.textContent,/Stale hit/);
  assert.deepEqual(f.failures,[]);assert.equal(f.list.querySelectorAll('.history-day').length,1);
});
test('the current failed request still offers the error path',async t=>{
  const f=fixture();t.after(f.close);
  f.requests[0].reject(Error('Current error'));await drain();
  assert.deepEqual(f.failures,['Current error']);
});

const entry = title => ({title,url:`https://${title}.example/`,at:new Date(2026,10,28).valueOf()});
const buttons = f => [...f.list.querySelectorAll('.actions button')];
const focusedRow = f => f.document.activeElement.closest('.dx-item')?.querySelector('b')?.textContent;

test('keyboard deletion restores focus to the next, previous, then the search control', async t=>{
  const f=fixture();t.after(f.close);
  f.requests[0].resolve(['first','middle','last'].map(entry));await drain();
  async function remove(index,remaining){
    const button=buttons(f)[index];button.focus();button.click();
    const deletion=f.requests.at(-1);assert.equal(deletion.channel,'dex:history-delete');
    deletion.resolve(true);await drain();
    const refresh=f.requests.at(-1);assert.equal(refresh.channel,'dex:history');
    refresh.resolve(remaining.map(entry));await drain();
  }
  await remove(1,['first','last']);assert.equal(focusedRow(f),'last');
  await remove(1,['first']);assert.equal(focusedRow(f),'first');
  await remove(0,[]);assert.equal(f.document.activeElement,f.q);
});

test('a pending deletion does not take focus from a newer filter', async t=>{
  const f=fixture();t.after(f.close);
  f.requests[0].resolve(['first','second'].map(entry));await drain();
  const first=buttons(f)[0];first.focus();first.click();
  const deletion=f.requests.at(-1);
  f.q.focus();f.search('second');
  const filtered=f.requests.at(-1);
  deletion.resolve(true);await drain();
  f.requests.at(-1).resolve([entry('second')]);await drain();
  filtered.resolve([entry('old')]);await drain();
  assert.equal(f.document.activeElement,f.q);
  assert.match(f.list.textContent,/second/);assert.doesNotMatch(f.list.textContent,/old/);
});

test('focus moved during the refreshed query is not stolen', async t=>{
  const f=fixture();t.after(f.close);
  f.requests[0].resolve(['first','second'].map(entry));await drain();
  const first=buttons(f)[0];first.focus();first.click();
  f.requests.at(-1).resolve(true);await drain();
  f.q.focus();
  f.requests.at(-1).resolve([entry('second')]);await drain();
  assert.equal(f.document.activeElement,f.q);
});

test('pointer deletion does not start keyboard focus restoration', async t=>{
  const f=fixture();t.after(f.close);
  f.requests[0].resolve(['first','second'].map(entry));await drain();
  const first=buttons(f)[0];first.focus();
  first.dispatchEvent(new f.document.defaultView.MouseEvent('click',{bubbles:true,detail:1}));
  f.requests.at(-1).resolve(true);await drain();
  f.requests.at(-1).resolve([entry('second')]);await drain();
  assert.equal(f.document.activeElement,f.document.body);
});


for(const historyFocus of ['Open','Delete','missing','older duplicate','newer duplicate']){
  test('a filtered keyboard-delete refresh preserves only its surviving moved control: '+historyFocus,async t=>{
    const f=fixture();t.after(f.close);
    f.requests[0].resolve([]);await drain();
    f.q.focus();f.search('match');
    const first=entry('match-first'), peer=entry('match-peer');
    const earlier={...peer,at:peer.at-1,title:'matching previous visit'};
    const sameTime={...peer,title:'matching duplicate'};
    const before=[first,earlier,peer];
    if(historyFocus==='older duplicate')before.push(sameTime);
    f.requests.at(-1).resolve(before);await drain();
    const del=buttons(f)[0];del.focus();del.click();
    const write=f.requests.at(-1);assert.equal(write.channel,'dex:history-delete');assert.equal(write.query,first.url);
    write.resolve(true);await drain();
    const read=f.requests.at(-1);assert.equal(read.channel,'dex:history');assert.equal(read.query,'match');
    const role=historyFocus==='Delete'?'.actions button':'.main';
    const oldControl=f.list.querySelectorAll(role)[2];
    oldControl.focus();
    assert.equal(f.document.activeElement,oldControl);
    assert.equal(focusedRow(f),peer.title);
    const remaining=historyFocus==='missing'?[earlier]:historyFocus==='newer duplicate'?[earlier,peer,sameTime]:[earlier,peer];
    read.resolve(remaining);await drain();
    assert.equal(f.q.value,'match');
    assert.deepEqual(f.failures,[]);
    assert.equal(f.list.querySelectorAll('.dx-item').length,remaining.length);
    assert.equal(oldControl.isConnected,false);
    if(historyFocus==='Open'||historyFocus==='Delete'){
      assert.equal(f.document.activeElement,f.list.querySelectorAll(role)[1],
        'retain the intended control for the exact visit, not a different visit to the same URL');
      assert.equal(focusedRow(f),peer.title);
    }else{
      assert.equal(f.document.activeElement,f.document.body,'do not substitute a different or ambiguous visit');
    }
  });
}


test('a prior keyboard deletion does not transfer focus in a newer applied filter',async t=>{
  const f=fixture();t.after(f.close);
  f.requests[0].resolve([]);await drain();
  const old=entry('old-entry'), peer=entry('new-peer');
  f.q.focus();f.search('old');
  f.requests.at(-1).resolve([old]);await drain();
  const del=buttons(f)[0];del.focus();del.click();
  const write=f.requests.at(-1);
  assert.equal(write.channel,'dex:history-delete');
  f.q.focus();f.search('new');
  const current=f.requests.at(-1);assert.equal(current.query,'new');
  current.resolve([peer]);await drain();
  const newer=f.list.querySelector('.main');newer.focus();
  assert.equal(f.document.activeElement,newer);
  write.resolve(true);await drain();
  const refreshed=f.requests.at(-1);assert.equal(refreshed.query,'new');
  refreshed.resolve([peer]);await drain();
  assert.equal(f.q.value,'new');
  assert.equal(f.list.querySelector('b').textContent,peer.title);
  assert.equal(f.document.activeElement,f.document.body,'old delete cannot acquire focus in a newer filter');
});

for(const order of ['older ack first','newer ack first','newer starts during read']){
  test('an older keyboard delete does not transfer focus after a newer pointer delete: '+order,async t=>{
    const f=fixture();t.after(f.close);
    const first=entry('match-first'), second=entry('match-second'), peer=entry('match-peer');
    f.requests[0].resolve([]);await drain();
    f.q.focus();f.search('match');
    f.requests.at(-1).resolve([first,second,peer]);await drain();
    const del=buttons(f)[0];del.focus();del.click();
    const old=f.requests.at(-1);
    assert.equal(old.channel,'dex:history-delete');
    const startNew=()=>{
      const pointer=new f.document.defaultView.MouseEvent('click',{bubbles:true,detail:1});
      buttons(f)[1].dispatchEvent(pointer);
      const newer=f.requests.at(-1);
      assert.equal(newer.channel,'dex:history-delete');
      assert.equal(newer.query,second.url);
      return newer;
    };
    let newer, refreshed;
    if(order==='newer starts during read'){
      old.resolve(true);await drain();
      refreshed=f.requests.at(-1);
      newer=startNew();
    }else{
      newer=startNew();
      if(order==='newer ack first'){
        newer.resolve(true);await drain();
        f.requests.at(-1).resolve([first,peer]);await drain();
      }
    }
    const target=[...f.list.querySelectorAll('.main')].at(-1);target.focus();
    assert.equal(f.document.activeElement,target);
    assert.equal(focusedRow(f),peer.title);
    if(!refreshed){
      old.resolve(true);await drain();
      refreshed=f.requests.at(-1);
    }
    assert.equal(refreshed.channel,'dex:history');
    assert.equal(refreshed.query,'match');
    refreshed.resolve(order==='newer ack first'?[peer]:[second,peer]);await drain();
    assert.equal(f.document.activeElement,f.document.body,'old delete cannot acquire focus after a newer delete');
    assert.equal(f.q.value,'match');
    assert.equal(f.list.querySelectorAll('.main').length,order==='newer ack first'?1:2);
    if(order!=='newer ack first'){
      newer.resolve(false);await drain();
      assert.match(f.document.getElementById('delete-error').textContent,/could not delete.*try again/i);
      assert.equal(f.document.activeElement,f.document.body);
    }
  });
}

test('pre-existing History status emits one message per committed empty transition', async t=>{
  const f=fixture();t.after(f.close);
  const status=f.document.getElementById('search-status');
  assert.equal(status.getAttribute('role'),'status');
  assert.equal(status.getAttribute('aria-atomic'),'true');
  assert.equal(status.textContent,'');
  const mutations=[];
  const observer=new f.document.defaultView.MutationObserver(()=>mutations.push(status.textContent));
  observer.observe(status,{childList:true});
  t.after(()=>observer.disconnect());
  f.requests[0].resolve([]);await drain();
  assert.equal(status.textContent,'','ordinary empty history is not filtered feedback');
  f.q.focus();
  f.search('stale');const stale=f.requests.at(-1);
  f.search('nothing');f.requests.at(-1).resolve([]);await drain();
  assert.equal(status.textContent,'No matches');
  stale.resolve([entry('stale')]);await drain();
  f.search('still nothing');f.requests.at(-1).resolve([]);await drain();
  assert.deepEqual(mutations,['No matches']);
  const count=f.requests.length;
  const win=f.document.defaultView;
  f.q.value='music';
  f.q.dispatchEvent(new win.InputEvent('input',{isComposing:true}));
  assert.equal(f.requests.length,count);
  f.q.dispatchEvent(new win.CompositionEvent('compositionend'));
  f.q.dispatchEvent(new win.InputEvent('input'));
  assert.equal(f.requests.length,count+1,'one query on composition commit');
  f.requests.at(-1).resolve([entry('music')]);await drain();
  f.search('none again');f.requests.at(-1).resolve([]);await drain();
  assert.deepEqual(mutations,['No matches','','No matches']);
  assert.equal(f.document.activeElement,f.q);
});

for (const detail of [0,1]) for (const refusal of ['false','reject']) {
  test('History Delete '+(detail?'mouse':'keyboard')+' '+refusal+' keeps the filtered row for deliberate retry',async t=>{
    const f=fixture();t.after(f.close);
    f.requests[0].resolve([]);await drain();
    f.search('match');
    f.requests.at(-1).resolve(['match1','match2'].map(entry));await drain();
    const first=buttons(f)[0], status=f.document.querySelector('[role="alert"]');
    const activate=()=>first.dispatchEvent(new f.document.defaultView.MouseEvent('click',{bubbles:true,detail}));
    first.focus();
    for(const key of ['Enter',' ']){
      const repeat=new f.document.defaultView.KeyboardEvent('keydown',{key,repeat:true,cancelable:true});
      assert.equal(first.dispatchEvent(repeat),false);
    }
    activate();
    const deletion=f.requests.at(-1);
    assert.equal(deletion.channel,'dex:history-delete');
    assert.equal(deletion.query,entry('match1').url);
    if(refusal==='false')deletion.resolve(false);
    else deletion.reject(Error('/private/path https://secret.test/'));
    await drain();
    assert.equal(f.requests.length,3);
    assert.equal(buttons(f)[0],first);
    assert.equal(f.document.activeElement,first);
    assert.match(status.textContent,/could not delete.*try again/i);
    assert.doesNotMatch(status.textContent,/private|secret/);
    activate();
    assert.equal(status.textContent,'');
    assert.equal(f.requests.length,4);
    assert.equal(f.requests.at(-1).channel,'dex:history-delete');
    f.requests.at(-1).resolve(true);await drain();
    assert.equal(f.requests.at(-1).query,'match');
    f.requests.at(-1).resolve([entry('match2')]);await drain();
    assert.equal(buttons(f).length,1);
    assert.equal(f.q.value,'match');
    assert.equal(focusedRow(f),detail?undefined:'match2');
    assert.equal(status.textContent,'');
  });
}

test('History Delete ignores stale refusal and keeps read errors separate after success',async t=>{
  const f=fixture();t.after(f.close);
  f.requests[0].resolve(['first','second'].map(entry));await drain();
  buttons(f)[0].click();
  const stale=f.requests.at(-1);
  f.q.focus();f.search('second');
  f.requests.at(-1).resolve([entry('second')]);await drain();
  f.search('');
  f.requests.at(-1).resolve(['first','second'].map(entry));await drain();
  stale.resolve(false);await drain();
  assert.equal(f.requests.length,4);
  assert.equal(f.document.activeElement,f.q);
  const status=f.document.querySelector('[role="alert"]');
  assert.equal(status.textContent,'');
  buttons(f)[0].click();
  f.requests.at(-1).resolve(true);await drain();
  f.requests.at(-1).reject(Error('refresh failed'));await drain();
  assert.deepEqual(f.failures,['refresh failed']);
  assert.equal(status.textContent,'');
});

for(const refusal of ['false','reject']){
  test('History Delete keeps '+refusal+' feedback across another row’s same-search refresh',async t=>{
    const f=fixture();t.after(f.close);
    f.search('match');
    f.requests.at(-1).resolve(['match1','match2'].map(entry));await drain();
    const status=f.document.querySelector('[role="alert"]');
    const writes=()=>f.requests.filter(r=>r.channel==='dex:history-delete');
    const [first,second]=buttons(f);
    first.click();second.click();
    f.q.focus();
    assert.deepEqual(writes().map(r=>r.query),['match1','match2'].map(title=>entry(title).url));
    writes()[0].resolve(true);await drain();
    const refresh=f.requests.at(-1);
    assert.equal(refresh.channel,'dex:history');
    assert.equal(refresh.query,'match');
    if(refusal==='false')writes()[1].resolve(false);
    else writes()[1].reject(Error('/private/path https://secret.test/'));
    await drain();
    refresh.resolve([entry('match2')]);await drain();
    assert.match(status.textContent,/could not delete.*try again/i);
    assert.doesNotMatch(status.textContent,/private|secret/);
    assert.equal(f.document.activeElement,f.q);
    assert.equal(f.q.value,'match');
    assert.equal(buttons(f).length,1);
    assert.equal(writes().length,2);
    buttons(f)[0].click();
    assert.equal(status.textContent,'');
    assert.equal(writes()[2].query,entry('match2').url);
    writes()[2].resolve(true);await drain();
    f.requests.at(-1).resolve([]);await drain();
    assert.equal(writes().length,3);
    assert.equal(buttons(f).length,0);
    assert.equal(status.textContent,'');
  });
}

test('Settings clear removes actions immediately and supersedes A-B-A results and errors', async t=>{
  const f=fixture();t.after(f.close);
  f.search('a');
  f.requests[1].resolve([entry('past')]);await drain();
  buttons(f)[0].focus();
  f.search('b');f.search('a');
  f.clear();
  assert.equal(f.document.activeElement,f.q);
  assert.equal(f.list.childElementCount,0);
  assert.equal(f.q.value,'a');
  assert.equal(f.requests.length,5);
  assert.equal(f.requests[4].query,'a');
  f.requests[4].resolve([entry('after')]);await drain();
  f.requests[0].reject(Error('late'));f.requests[2].reject(Error('late'));
  f.requests[3].resolve([entry('past')]);await drain();
  assert.deepEqual(f.failures,[]);
  assert.equal(f.list.querySelector('b').textContent,'after');
});

test('nested clear supersedes a pending refresh, preserves toolbar focus and permits retry', async t=>{
  const f=fixture();t.after(f.close);
  f.requests[0].resolve([entry('past')]);await drain();
  const toolbar=f.document.body.appendChild(f.document.createElement('button'));
  toolbar.focus();
  const win=f.document.defaultView, invoke=win.dexerion.invoke;
  win.dexerion.invoke=(...args)=>{
    win.dexerion.invoke=invoke;
    const old=invoke(...args);
    f.clear();
    return old;
  };
  f.clear();
  f.requests[2].reject(Error('failed'));await drain();
  assert.deepEqual(f.failures,['failed']);
  assert.equal(f.list.childElementCount,0);
  win.retry();
  f.requests[3].resolve([]);await drain();
  f.requests[1].resolve([entry('past')]);await drain();
  assert.match(f.list.textContent,/No history yet/);
  assert.equal(f.document.activeElement,toolbar);
});

test('clear does not take focus from outside the document', async t=>{
  const f=fixture();t.after(f.close);
  f.requests[0].resolve([entry('past')]);await drain();
  f.list.querySelector('.main').focus();
  f.document.hasFocus=()=>false;
  f.clear();
  f.requests[1].resolve([]);await drain();
  assert.notEqual(f.document.activeElement,f.q);
});

// Drive the actual main-process handlers with independent WebContents clocks.
function visitFixture() {
  const source = fs.readFileSync(require.resolve('../../code/src/main/browser'), 'utf8');
  const section = (a, b) => {
    const i = source.indexOf('  function ' + a + '('), j = source.indexOf('  function ' + b + '(', i);
    assert(i >= 0 && j > i);
    return source.slice(i, j);
  };
  const windows = new Map(), accountCache = new Map(), saves = [], noop = () => {};
  // Keep the production scheduler. Only fake its clock and persistence endpoints.
  let now = 0;
  const timers = new Set(), accountTimers = new Map(), disk = new Map();
  function advance(to) {
    assert(to >= now);
    for (;;) {
      const next = [...timers].sort((a, b) => a.at - b.at)[0];
      if (!next || next.at > to) break;
      timers.delete(next);
      now = next.at;
      next.fn();
    }
    now = to;
  }
  const env = {
    windows, accountCache, accountTimers, accData: id => accountCache.get(id),
    performance: { now: () => now },
    setTimeout(fn, delay) {
      const timer = { at: now + delay, fn, unref: noop };
      timers.add(timer);
      return timer;
    },
    clearTimeout: timer => timers.delete(timer),
    profile: {
      saveAccountData(id, data, options) {
        saves.push([id, options?.navigationOnly ? 'navigation' : 'full', now]);
        disk.set(id, structuredClone(data));
        return true;
      },
      saveAccountBookmarks(id) { saves.push([id, 'bookmarks', now]); },
    },
    tabReadDocumentEpoch: new WeakMap(), sleepGuard: { watch: noop }, watchOptionsMenuKeys: noop,
    textSize: { bindTabDocuments: noop }, websiteZoom: { bind: noop }, tabNet: noop,
    onboardingThemeDrafts: new WeakMap(), firstNoDocument: { didCommit: noop, started: noop, cancel: noop },
    clearCredentialChoice: noop, clearTabIdentifier: noop, advanceTabCredential: noop,
    clearSizingPreview: noop, sizingGesture: new WeakMap(), advanceTabIdentifier: noop,
    playingMedia: new WeakMap(), nowPlaying: { forgetDocument: noop, sync: noop },
    clearCredentialPrompt: noop, pushState: noop, applySelectionAccent: noop,
  };
  const { wireTabEvents, saveAcc, flushAccounts } = new Function(...Object.keys(env),
    section('saveAcc', 'sesFor') + section('wireTabEvents', 'pushClosed') +
    'return { wireTabEvents, saveAcc, flushAccounts };')(...Object.values(env));
  function open(id = 1, tabId = 1, accountId = 'one') {
    if (!accountCache.has(accountId)) accountCache.set(accountId, { history: [], topSites: {} });
    if (!windows.has(id)) windows.set(id, { accountId, tabs: new Map(), win: { webContents: { send: noop } } });
    const st = windows.get(id), wc = new (require('node:events').EventEmitter)();
    const tab = { view: { webContents: wc } };
    st.tabs.set(tabId, tab);
    const url = 'https://local.invalid/landing';
    Object.assign(wc, { getTitle: () => wc.title, getURL: () => url, isDestroyed: () => false });
    wireTabEvents(id, tabId, wc);
    const data = accountCache.get(accountId);
    return {
      wc, st, tab, data,
      start: () => wc.emit('did-start-navigation', {}, url, false, true),
      finish(frame = wc.mainFrame) {
        wc.emit('did-frame-finish-load', {}, true, frame.processId, frame.routingId);
        wc.emit('did-finish-load');
      },
      commit(title = 'landing', status = 200) {
        wc.mainFrame = { processId: id, routingId: (wc.mainFrame?.routingId || 0) + 1,
          detached: false, isDestroyed: () => false };
        wc.title = title;
        wc.emit('did-navigate', {}, url, status);
        return data.history[0];
      },
      title(value) { wc.title = value; wc.emit('page-title-updated', {}, value); },
    };
  }
  return { open, saves, advance, saveAcc, flushAccounts, windows, accountCache, disk };
}

test('History keeps the final title, including a literal URL title, without duplicate saves', () => {
  const { open, saves, advance } = visitFixture(), a = open();
  const row = a.commit(), original = { ...row };
  a.wc.title = 'Loaded';
  a.finish();
  assert.equal(row.title, 'Loaded');
  a.title('Final');
  a.title('Final');
  a.title('  ');
  assert.equal(row.title, 'Final');
  a.title(row.url);
  assert.deepEqual(a.data.history, [{ ...original, title: row.url }]);
  advance(1200);
  assert.deepEqual(saves, [['one', 'navigation', 400]]);
});

test('History binds redirects, same-URL reloads and parallel tabs to individual visits', () => {
  const { open } = visitFixture(), a = open(), b = open(1, 2), c = open(2);
  a.wc.emit('did-start-navigation', {}, 'https://local.invalid/start', false, true);
  a.wc.emit('did-redirect-navigation', {}, a.wc.getURL(), false, true);
  const first = a.commit();
  a.title('First');
  a.start();
  a.title('Between');
  const second = a.commit(), third = b.commit(), fourth = c.commit();
  a.wc.emit('page-title-updated', {}, 'Stale');
  assert.equal(second.title, 'landing');
  c.title('Fourth');
  b.title('Third');
  a.title('Second');
  assert.deepEqual(a.data.history, [fourth, third, second, first]);
  assert.deepEqual(a.data.history.map(r => r.title), ['Fourth', 'Third', 'Second', 'First']);
});

test('History abandons detached, replaced, deleted, cleared and evicted visits', () => {
  for (const invalidate of [
    a => { a.tab.view = null; }, a => { a.st.accountId = 'other'; },
    a => { a.wc.isDestroyed = () => true; }, a => { a.tab.failure = {}; },
    a => a.wc.emit('did-navigate-in-page', {}, a.wc.getURL(), true),
    a => { a.data.history = a.data.history.filter(r => r.url !== a.wc.getURL()); },
    a => { a.data.history = []; }, a => { a.data.history[0] = { ...a.data.history[0] }; },
  ]) {
    const { open, saves, advance } = visitFixture(), a = open(), row = a.commit();
    advance(450);
    invalidate(a);
    a.title('Late');
    assert.equal(row.title, 'landing');
    advance(1200);
    assert.equal(saves.length, 1);
  }
});

test('History isolates accounts and keeps a surviving row after unrelated deletion', () => {
  const { open, saves, advance } = visitFixture(), a = open(), b = open(2, 1, 'two');
  const own = a.commit(), other = b.commit();
  a.data.history.unshift({ url: "https://removed.invalid/" });
  a.data.history = a.data.history.filter(r => r.url === own.url);
  a.wc.emit('did-navigate-in-page', {}, 'about:blank', false);
  advance(450);
  a.title('Independent');
  assert.equal(own.title, 'Independent');
  assert.equal(other.title, 'landing');
  advance(1200);
  assert.deepEqual(saves, [['one', 'navigation', 400], ['two', 'navigation', 400], ['one', 'navigation', 850]]);
});

test('History retention evicts the old binding without rewriting a newer duplicate', () => {
  const { open, saves, advance } = visitFixture(), a = open(), b = open(2);
  const oldest = a.commit();
  a.data.history.unshift(...Array(4999).fill({ title: 'Other' }));
  const latest = b.commit();
  advance(450);
  a.title('Evicted');
  assert.equal(a.data.history.length, 5000);
  assert.equal(a.data.history.includes(oldest), false);
  assert.equal(oldest.title, 'landing');
  assert.equal(latest.title, 'landing');
  advance(1200);
  assert.equal(saves.length, 1);
});

for (const interval of [200, 1000]) {
  test('History bounds live title changes every ' + interval + ' ms', () => {
    const { open, saves, advance, disk } = visitFixture(), a = open();
    const row = a.commit();
    a.title('Start');
    for (let t = interval; t <= 5000; t += interval) {
      advance(t);
      a.title('Count ' + t);
    }
    advance(6000);
    assert.equal(a.tab.title, 'Count 5000');
    assert.equal(row.title, interval === 200 ? 'Count 800' : 'Start');
    assert.deepEqual(disk.get('one').history, [row]);
    assert.deepEqual(saves.map(s => s[2]), interval === 200 ? [400, 800, 1200] : [400]);
  });
}

for (const scope of ['bookmarks', 'full']) {
  test('History merges a delayed title without moving a pending ' + scope + ' save', () => {
    const { open, saves, advance, saveAcc, disk } = visitFixture(), a = open();
    const row = a.commit('Initial');
    advance(500);
    saveAcc('one', scope);
    advance(700);
    a.title('Settled');
    advance(899);
    assert.equal(saves.length, 1);
    advance(900);
    assert.deepEqual(disk.get('one').history, [row]);
    assert.equal(row.title, 'Settled');
    advance(1000);
    a.title('Live only');
    advance(2000);
    assert.equal(a.tab.title, 'Live only');
    assert.equal(row.title, 'Settled');
    assert.deepEqual(saves.slice(1), scope === 'full' ? [['one', 'full', 900]] :
      [['one', 'navigation', 900], ['one', 'bookmarks', 900]]);
  });
}

test('History limits bursts, resets on reload and preserves the last correction on close', () => {
  const { open, advance, flushAccounts, disk, accountCache, windows } = visitFixture();
  const a = open(), first = a.commit();
  for (let i = 1; i <= 8; i++) { advance(i * 10); a.title('Title ' + i); }
  assert.equal(first.title, 'Title 5');
  assert.equal(a.tab.title, 'Title 8');
  a.start();
  const second = a.commit();
  advance(780);
  a.title('Reloaded');
  windows.delete(1);
  a.title('Closed');
  flushAccounts();
  accountCache.set('one', structuredClone(disk.get('one')));
  const restored = open();
  restored.title('No commit');
  assert.deepEqual(restored.data.history, [second, first]);
  assert.deepEqual(restored.data.history.map(r => r.title), ['Reloaded', 'Title 5']);
});

test('History accepts one slow main-frame finish without delaying bookmarks or following counters', () => {
  const { open, advance, saveAcc, disk, saves } = visitFixture(), a = open();
  const row = a.commit('local.invalid/landing');
  advance(1100);
  saveAcc('one', 'bookmarks');
  advance(1200);
  a.title('Silver Kestrel');
  assert.equal(row.title, 'local.invalid/landing');
  advance(1300);
  a.finish();
  assert.equal(row.title, 'Silver Kestrel');
  a.title('Counter');
  a.finish();
  advance(2000);
  assert.equal(a.tab.title, 'Counter');
  assert.equal(row.title, 'Silver Kestrel');
  assert.deepEqual(disk.get('one').history, [row]);
  assert.deepEqual(saves, [['one', 'navigation', 400], ['one', 'navigation', 1500], ['one', 'bookmarks', 1500]]);
});

test('History consumes a no-op finish and keeps the original post-load grace only', () => {
  for (const title of ['Useful', '', '  ', 'https://local.invalid/landing', 'local.invalid/landing']) {
    const { open, advance, saves } = visitFixture(), a = open();
    const row = a.commit('Useful');
    advance(1200);
    a.wc.title = title;
    a.finish();
    a.title('Late');
    a.finish();
    advance(2000);
    assert.equal(row.title, 'Useful');
    assert.equal(saves.length, 1);
  }
  const { open, advance } = visitFixture(), a = open(), row = a.commit('Early');
  a.finish();
  advance(700);
  a.title('Settled');
  advance(1200);
  a.title('Late');
  a.finish();
  assert.equal(row.title, 'Settled');
});

test('History rejects displaced finishes before and after a same-URL reload', () => {
  const { open, advance, saves } = visitFixture(), a = open();
  const old = a.commit('Old'), frame = a.wc.mainFrame;
  a.start();
  a.start();
  a.wc.title = 'Displaced';
  a.finish(frame);
  const next = a.commit('Loading');
  advance(1200);
  a.title('Waiting');
  a.finish(frame);
  a.wc.emit('did-frame-finish-load', {}, false, 1, 2);
  assert.equal(next.title, 'Loading');
  a.title('Correct');
  a.finish();
  advance(2000);
  assert.equal(old.title, 'Old');
  assert.equal(next.title, 'Correct');
  assert.deepEqual(a.data.history, [next, old]);
  assert.deepEqual(saves, [['one', 'navigation', 400], ['one', 'navigation', 1600]]);
});

test('History never finishes a retired or removed visit, even after the early budget runs out', () => {
  for (const retire of [
    a => a.start(), a => a.wc.emit('did-navigate-in-page', {}, a.wc.getURL(), true),
    a => a.wc.emit('did-fail-load', {}, -3, '', a.wc.getURL(), true),
    a => { a.tab.failure = {}; }, a => { a.st.accountId = 'two'; },
    a => { a.tab.view = null; }, a => { a.wc.mainFrame.detached = true; },
    a => { a.data.history = []; }, a => { a.data.history[0] = { ...a.data.history[0] }; },
  ]) {
    const { open, advance, saves } = visitFixture(), a = open(), row = a.commit();
    for (let i = 1; i <= 5; i++) a.title('Early ' + i);
    advance(1200);
    retire(a);
    a.title('Wrong');
    a.finish();
    advance(2000);
    assert.equal(row.title, 'Early 5');
    assert.equal(saves.length, 1);
  }
});

test('History keeps one healthy finish after five changes and ignores HTTP error finishes', () => {
  for (const status of [200, 503]) {
    const { open, advance, saves } = visitFixture(), a = open();
    const row = a.commit('Initial', status);
    for (let i = 1; i <= 5; i++) a.title('Early ' + i);
    advance(1200);
    a.title('Finished');
    a.finish();
    a.title('Later');
    a.finish();
    advance(1800);
    assert.equal(row.title, status === 200 ? 'Finished' : 'Early 5');
    assert.equal(a.tab.title, 'Later');
    assert.equal(saves.length, status === 200 ? 2 : 1);
  }
});

function addressHistorySuggestions(history) {
  const source = fs.readFileSync(path.join(__dirname,'../../code/src/main/browser.js'),'utf8');
  const begin = source.indexOf('  function buildSuggestLocal(');
  const end = source.indexOf('  async function enrichSuggestions(',begin);
  assert.ok(begin >= 0 && end > begin,'the actual local suggestion builder is required');
  const row = (title, n) => ({title,url:'https://fixture.invalid/visit-'+n});
  const b = row('Notebook bookmark',900);
  const A = {history,bookmarks:{roots:{bar:[row('Notebook duplicate',1),b],
    other:[b,row('Notebook other',901)]}}};
  return new Function('Aof',source.slice(begin,end)+'\nreturn buildSuggestLocal;')(() => ({A}));
}
function observedAddressHistory(rows) {
  const reads = [], slices = [];
  const history = new Proxy(rows,{get(target, key, receiver) {
    if (key === 'slice') return (from, to) => {
      slices.push([from,to]);
      return Array.prototype.slice.call(receiver,from,to);
    };
    if (typeof key === 'string' && /^\d+$/.test(key)) reads.push(Number(key));
    return Reflect.get(target,key,receiver);
  }});
  return {history, reads, slices};
}
const suggestionVisit = (title,n) => ({title,url:'https://fixture.invalid/visit-'+n});
const localSuggestionUrls = result => result.slice(1).map(row => row.url);

test('local address suggestions use only demanded leading history rows without changing result order', () => {
  const rows = Array.from({length:700},(_,i)=>suggestionVisit('Unrelated entry',i));
  for (const i of [1,2,3,4,5]) rows[i].title = 'Notebook '+i;
  rows[2].url = rows[1].url;
  const {history, reads, slices} = observedAddressHistory(rows);
  const build = addressHistorySuggestions(history);
  const result = build({},'  NoTeBoOk  ');
  assert.deepEqual(result[0],{label:'NoTeBoOk',sub:'Search',icon:'⌕',kind:'search',phrase:'NoTeBoOk'});
  assert.deepEqual(localSuggestionUrls(result),[1,3,4,5,900].map(i=>suggestionVisit('',i).url));
  assert.deepEqual(result.slice(1).map(row=>row.icon),['◷','◷','◷','◷','★']);
  assert.deepEqual(slices,[]);
  assert.ok(reads.length <= 7,'enforce bounded reads before the first four accepted visits');
});

test('local address suggestion misses stop before index 500 and preserve late results and bookmarks', () => {
  const rows = Array.from({length:800},(_,i)=>suggestionVisit('Unrelated entry',i));
  rows[499].title = 'Notebook final included visit';
  rows[500].title = 'Notebook first excluded visit';
  const {history, reads, slices} = observedAddressHistory(rows);
  const build = addressHistorySuggestions(history);
  assert.deepEqual(localSuggestionUrls(build({},'notebook',10)),[499,1,900,901].map(i=>suggestionVisit('',i).url));
  assert.equal(reads.length,500);
  assert.equal(reads.at(-1),499);
  assert.deepEqual(slices,[]);
  reads.length = 0;
  assert.deepEqual(localSuggestionUrls(build({},'first excluded',10)),[]);
  assert.equal(reads.length,500);
  assert.equal(reads.at(-1),499);
  assert.deepEqual(slices,[]);
});

test('local address suggestions retain search-only cap, zero query, short and empty history fallback', () => {
  const short = addressHistorySuggestions([suggestionVisit('Notebook one',1),suggestionVisit('Notebook two',2)]);
  assert.deepEqual(short({},'   '),[]);
  assert.deepEqual(localSuggestionUrls(short({},'notebook')), [1,2,900,901].map(i=>suggestionVisit('',i).url));
  assert.deepEqual(localSuggestionUrls(short({},'notebook',1)),[]);
  assert.deepEqual(localSuggestionUrls(short({},'notebook',2)),[suggestionVisit('',1).url]);
  const expected = [1,900,901].map(i=>suggestionVisit('',i).url);
  assert.deepEqual(localSuggestionUrls(addressHistorySuggestions([])({},'notebook')),expected);
  assert.deepEqual(localSuggestionUrls(addressHistorySuggestions('old visit '.repeat(80))({},'notebook')),expected);
});
