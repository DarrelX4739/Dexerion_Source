'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const sessions = require('../../code/src/main/saved-sessions');
const tab = (url, title = 'Example tab') => ({ url, title });
const make = (rows = [], name = 'Research', timestamp = 1000) => sessions.save(rows, {
  name, tabs: [tab('https://example.test/a'), tab('https://example.test/b')], activeIndex: 1
}, timestamp);
const web = n => Array.from({ length: n }, (_, i) => tab('https://example.test/' + i));
const freeze = obj => {
  if (obj && typeof obj === 'object') {
    Object.values(obj).forEach(freeze);
    Object.freeze(obj);
  }
  return obj;
};

test('V05.1 explicit named window save preserves order and does not mutate input', () => {
  const tabs = freeze([
    { ...tab('https://example.test/a', 'First'), history: ['never capture'], cookies: ['never capture'] },
    tab('https://example.test/a', 'Duplicate with distinct position'),
    tab('http://example.test/b#anchor', 'Third')
  ]);
  const original = freeze([]);
  const result = sessions.save(original, {name:' Research ',tabs,activeIndex:1}, 42);
  assert.equal(result.ok, true);
  assert.match(result.session.id, /^[a-f0-9-]{36}$/);
  assert.equal(result.session.name,'Research');
  assert.deepEqual(result.session.tabs,[tab('https://example.test/a','First'),tabs[1],tabs[2]]);
  assert.equal(result.session.activeIndex,1);
  assert.equal(original.length,0);
  for (const name of ['', '   ', '\u0000', 'x'.repeat(81), 10, null]) {
    assert.deepEqual(sessions.save(original,{name,tabs}),{ok:false,code:'invalid-name'});
  }
});

test('V05.2 save accepts only absolute HTTP(S) without recognizable URL credentials', () => {
  const excluded = [
    'dexerion://sessions', 'about:blank', 'javascript:void(0)', 'file:///tmp/doc',
    'data:text/html,hello', 'ftp://example.test', '//example.test/path',
    'https:///example.test', 'https:example.test', 'https://u:p@example.test/',
    'https://@example.test/', 'https://example.test/has a space',
    'https://example.test/a?' + 'b'.repeat(2048),
    'https://example.test/?%61ccess_token=omitted',
    'https://example.test/?x-amz-signature=omitted',
    'https://example.test/?Signature=omitted&Key-Pair-Id=example',
    'https://example.test/?sig=omitted&sv=1&se=1',
    'https://example.test/?code=omitted&state=example',
    'https://example.test/?SAMLResponse=omitted',
    'https://example.test/#/route?ret=home&Refresh_Token=omitted',
    'https://example.test/#id_token=omitted', 'https://example.test/?token=omitted',
    'https://example.test/\r\nother',
    'https://example.test\\path'
  ];
  const saved = sessions.save([],{
    name:'Web',
    tabs:[tab('https://example.test/search?q=regular&code=gift#results','  '), ...excluded.map(x => tab(x)), tab('http://localhost:8080/')],
    activeIndex:excluded.length + 1
  },1);
  assert.equal(saved.ok,true);
  assert.deepEqual(saved.session.tabs,[
    tab('https://example.test/search?q=regular&code=gift#results','example.test'),tab('http://localhost:8080/')
  ]);
  assert.equal(saved.session.activeIndex,1);
  assert.deepEqual(sessions.save([],{name:'No web',tabs:excluded.map(x=>tab(x))}),{ok:false,code:'no-web-tabs'});
  assert.deepEqual(sessions.save([],{name:'No web',tabs:[]}),{ok:false,code:'no-web-tabs'});
  assert.deepEqual(sessions.save([],{name:'Too many',tabs:web(sessions.MAX_TABS + 1)}),{ok:false,code:'too-many-tabs'});
});

test('V05.3 summary reports exact count, stable ID, and created/updated dates without tab payload', () => {
  const first = make([], 'First', 1000);
  const second = make(first.sessions, 'Second', 2000);
  assert.deepEqual(sessions.list(second.sessions), [
    {id:second.session.id,name:'Second',tabCount:2,createdAt:2000,updatedAt:2000},
    {id:first.session.id,name:'First',tabCount:2,createdAt:1000,updatedAt:1000}
  ]);
  const capacity = Array.from({length:sessions.MAX_SESSIONS},(_,n)=>({
    id:'cap-'+n,name:'Saved '+n,createdAt:n+1,activeIndex:0,
    tabs:[tab('https://example.test/'+n)]
  }));
  assert.deepEqual(make(capacity),{ok:false,code:'capacity'});
  assert.equal(sessions.list([...capacity,null,undefined,{}]).length,sessions.MAX_SESSIONS);
});

test('V05.4 inspect is read-only; malformed, duplicate, and foreign IDs cannot open other data', () => {
  const workspace = make();
  const otherProfile = make([], 'Other profile');
  const { id } = workspace.session;
  const rows = freeze([
    null, { id:'baddate', name:'Date', createdAt:Infinity, tabs:web(2) },
    { id:'badrows', name:'Rows', createdAt:5, tabs:[tab('file:///ignored')] },
    { ...workspace.session, tabCount:99, tabs: [...workspace.session.tabs, tab('dexerion://internal')] },
    { ...workspace.session, name:'Second duplicate id' }
  ]);
  const details = sessions.detail(rows,id);
  assert.deepEqual(details,workspace.session);
  details.tabs[0].title = 'Mutation outside model';
  assert.deepEqual(sessions.detail(rows,id),workspace.session);
  assert.equal(sessions.detail(rows,otherProfile.session.id),null);
  assert.equal(sessions.detail(rows,'../invalid'),null);
  assert.equal(sessions.list(rows).length,1);
});

test('V06.1 restore returns an isolated safe snapshot plan, never current-window state', () => {
  const saved = make();
  const original = freeze(saved.sessions);
  const otherProfile = make([], 'Other profile').sessions;
  const plan = sessions.restore(original,saved.session.id);
  assert.deepEqual(plan,{tabs:saved.session.tabs,activeIndex:1});
  plan.tabs.splice(0,1);
  assert.equal(sessions.detail(original,saved.session.id).tabCount,2);
  assert.equal(sessions.restore(otherProfile,saved.session.id),null);
  assert.equal(sessions.restore(original,'not-found'),null);
});

test('V06.2 restore plan has one remapped active index and leaves inactive pages to native lazy loader', () => {
  const saved = sessions.save([],{
    name:'Mixed',activeIndex:2,tabs:[
      tab('dexerion://sessions'),tab('https://example.test/a'),tab('https://example.test/b'),tab('https://example.test/c')
    ]
  });
  const detail = saved.session;
  assert.equal(detail.activeIndex,1);
  assert.deepEqual(sessions.restore(saved.sessions,detail.id),{
    tabs:[tab('https://example.test/a'),tab('https://example.test/b'),tab('https://example.test/c')], activeIndex:1
  });
  const unretainedActive = sessions.save([],{name:'Viewer',activeIndex:1,tabs:[tab('https://example.test/z'),tab('about:blank')]});
  assert.equal(unretainedActive.session.activeIndex,0);
  const corruptedActive = [{...detail,activeIndex:99}];
  assert.equal(sessions.restore(corruptedActive,detail.id).activeIndex,0);
});

test('V06.3 rename changes name/update date only; invalid and stale requests cannot mutate', () => {
  const saved = make();
  const rows = freeze(saved.sessions);
  const result = sessions.rename(rows,saved.session.id,' Ship later ',2500);
  assert.deepEqual(result.session,{...saved.session,name:'Ship later',updatedAt:2500});
  assert.deepEqual(sessions.rename(result.sessions,saved.session.id,'Ship later',3000).session,result.session);
  assert.deepEqual(sessions.rename(rows,saved.session.id,' '),{ok:false,code:'invalid-name'});
  assert.deepEqual(sessions.rename(rows,'unknown','Other'),{ok:false,code:'not-found'});
  assert.equal(sessions.detail(rows,saved.session.id).name,'Research');
});

test('V06.4 remove only that saved record; duplicate names and previously opened plan survive', () => {
  const saved = make();
  const duplicateName = make(saved.sessions);
  const rows = freeze(duplicateName.sessions);
  const plan = sessions.restore(rows,saved.session.id);
  const result = sessions.remove(rows,saved.session.id);
  assert.deepEqual(result.sessions, [duplicateName.session]);
  assert.equal(result.session.id,saved.session.id);
  assert.equal(plan.tabs.length,2);
  assert.equal(rows.length,2);
  assert.deepEqual(sessions.remove(result.sessions,saved.session.id),{ok:false,code:'not-found'});
  assert.deepEqual(sessions.remove(rows,'<bad>'),{ok:false,code:'invalid-id'});
});
