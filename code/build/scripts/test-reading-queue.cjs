'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { createReadingQueue } = require('../../code/src/main/reading-queue');

function setup(t) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'dex-reading-queue-'));
  t.after(() => fs.rmSync(folder, { recursive:true, force:true }));
  const accountDir = id => path.join(folder, 'Accounts', id);
  const file = id => path.join(accountDir(id), 'read-later.json');
  let failing = false;
  const store = () => createReadingQueue({
    accountDir,
    write(name, data) {
      if (failing) throw new Error('Do not expose this error or file paths');
      const temp = name + '.tmp';
      fs.writeFileSync(temp, JSON.stringify(data, null, 2));
      fs.renameSync(temp, name);
    },
  });
  return { queue:store(), store, file, accountDir, failWrite:()=>{failing = true;} };
}

test('V07 starts empty without writing; explicitly saves only a bounded web link and plain title', t => {
  const { queue, file } = setup(t);
  assert.deepEqual(queue.list('default'), { ok:true, items:[] });
  assert.equal(fs.existsSync(file('default')), false);
  const url = 'https://example.test:443/docs/../guide?view=read#part-3';
  const reply = queue.save('default', { url, title:'  Survey\u0000 notes\u202E  ', summary:'no page body' });
  assert.equal(reply.ok, true);
  assert.equal(reply.added, true);
  assert.deepEqual(reply.item, {
    id:reply.item.id, url:'https://example.test/guide?view=read#part-3', site:'example.test',
    title:'Survey  notes', savedAt:reply.item.savedAt, finished:false,
  });
  assert.ok(Number.isSafeInteger(reply.item.savedAt));
  assert.equal(fs.readFileSync(file('default'), 'utf8').includes('no page body'), false);
  const before = fs.readFileSync(file('default'), 'utf8');
  for (const input of [
    'https://username:password@example.test/read', 'http://user@example.test/',
    'https://example.test/a\n', 'https://example.test/a b',
    'https://example.test\\@other.test/', 'https://example.test/' + 'x'.repeat(2048),
    'file:///secret', 'data:text/html,example', 'dexerion://read-later', 'javascript:alert(1)',
    'http:example.test', 'ftp://example.test', {}, null,
  ]) {
    assert.equal(queue.save('default', { url:input }).ok, false);
  }
  assert.equal(fs.readFileSync(file('default'), 'utf8'), before);
  const host = Array(4).fill('a'.repeat(61)).join('.');
  const long = queue.save('default', { url:'https://' + host }).item;
  assert.equal(long.title.length, 240);
  assert.equal(queue.list('default').items[0].id, long.id);
});

test('V07 deduplicates canonical addresses in one account without changing other accounts or hash routes', t => {
  const { queue, store } = setup(t);
  const first = queue.save('default', { url:'HTTPS://EXAMPLE.TEST:443/read/../notes#one', title:'Original' }).item;
  assert.equal(queue.mark('default', first.id, true).ok, true);
  const duplicate = queue.save('default', { url:'https://example.test/notes#one', title:'Not a rename' });
  assert.equal(duplicate.added, false);
  assert.deepEqual(duplicate.item, { ...first, finished:true });

  const otherAccount = queue.save('work', { url:first.url, title:'Work' }).item;
  const otherFragment = queue.save('default', { url:'https://example.test/notes#two' }).item;
  assert.notEqual(otherAccount.id, first.id);
  assert.notEqual(otherFragment.id, first.id);
  assert.deepEqual(store().list('default').items, [otherFragment, { ...first, finished:true }]);
  assert.deepEqual(store().list('work').items, [otherAccount]);
  assert.equal(queue.list('../work').ok, false);
  assert.equal(queue.mark('work', first.id, false).ok, false);
  assert.equal(queue.remove('work', first.id).ok, false);
  assert.equal(queue.source('work', first.id).ok, false);
});

test('recognizable credentials and signed access links never reach account storage', t => {
  const { queue, file } = setup(t);
  const credentialPairs = [
    ['?access_token=', 'SECRET_1'], ['?X-Amz-Signature=', 'SECRET_2'], ['?code=&state=b', 'SECRET_3'],
    ['#id_token=', 'SECRET_4'], ['#/callback?%72efresh_token=', 'SECRET_5'],
    ['?Key-Pair-Id=demo&Signature=', 'SECRET_6'], ['?sv=2030-01-01&sp=r&sig=', 'SECRET_7'],
    ['?session-id=', 'SECRET_8'], ['?oauthToken=', 'SECRET_9'],
  ];
  for (const [params, secret] of credentialPairs) {
    const result = queue.save('default', {
      url:'https://reference.test/' + params.replace(/=(?=&|$)/, '=' + secret),
      title:secret,
    });
    assert.equal(result.ok, false, params);
    assert.doesNotMatch(result.error, new RegExp(secret));
  }
  assert.equal(fs.existsSync(file('default')), false);
  const ordinary = 'https://reference.test/?chapter=3&code=example#section';
  assert.equal(queue.save('default', { url:ordinary }).ok, true);
  assert.match(fs.readFileSync(file('default'), 'utf8'), /chapter=3&code=example#section/);
  assert.doesNotMatch(fs.readFileSync(file('default'), 'utf8'), /SECRET_/);
});

test('V07 explicitly marks finished and unread, persists the transition, and never marks on open', t => {
  const { queue, store, file } = setup(t);
  const entry = queue.save('default', { title:'Coast atlas', url:'http://coast.test:81/atlas' }).item;
  assert.equal(queue.mark('default', entry.id, 'false').ok, false);
  assert.equal(queue.mark('default', entry.id, true).items[0].finished, true);
  assert.equal(store().list('default').items[0].finished, true);
  assert.equal(queue.mark('default', entry.id, false).items[0].finished, false);
  const prior = fs.readFileSync(file('default'), 'utf8');
  assert.deepEqual(store().source('default', entry.id), { ok:true, url:entry.url });
  assert.equal(fs.readFileSync(file('default'), 'utf8'), prior);
  assert.equal(store().list('default').items[0].finished, false);
});

test('V08 opening is stable-ID only; removal cannot change bookmarks and removed IDs go stale', t => {
  const { queue, accountDir, store } = setup(t);
  const a = queue.save('default', { url:'https://reference.test/a?locale=en#chapter', title:'Reference' }).item;
  const b = queue.save('default', { url:'https://reference.test/b', title:'Reference' }).item;
  const bookmarkFile = path.join(accountDir('default'), 'bookmarks.json');
  const bookmarkData = JSON.stringify({ roots:{ other:[{ id:'same-link', url:a.url }] } });
  fs.writeFileSync(bookmarkFile, bookmarkData);
  assert.deepEqual(queue.source('default', a.id), { ok:true, url:a.url });
  assert.equal(queue.source('default', a.url).ok, false);
  assert.deepEqual(queue.remove('default', a.id), { ok:true, items:[b] });
  assert.equal(queue.source('default', a.id).ok, false);
  assert.equal(queue.remove('default', a.id).ok, false);
  assert.equal(fs.readFileSync(bookmarkFile, 'utf8'), bookmarkData);
  assert.deepEqual(store().list('default').items, [b]);
});

test('V08 distinguishes an empty list from unreadable/unsupported contents and fails closed', t => {
  const { queue, file, accountDir } = setup(t);
  fs.mkdirSync(accountDir('default'), { recursive:true });
  for (const damaged of [
    '', '{', '{"version":2,"items":[]}', 'x'.repeat(1024 * 1024 + 1),
    JSON.stringify({ version:1, items:[{ id:randomUUID(), url:'javascript:navigate()', title:'Bad', savedAt:1, finished:false }] }),
  ]) {
    fs.writeFileSync(file('default'), damaged);
    assert.equal(queue.list('default').ok, false);
    assert.equal(queue.save('default', { url:'https://valid.test/' }).ok, false);
    assert.equal(queue.mark('default', randomUUID(), true).ok, false);
    assert.equal(queue.remove('default', randomUUID()).ok, false);
    assert.equal(fs.readFileSync(file('default'), 'utf8'), damaged);
  }
});

test('queue prevents silent item eviction or false success on a failed atomic save', t => {
  const { queue, file, accountDir, failWrite } = setup(t);
  fs.mkdirSync(accountDir('default'), { recursive:true });
  const items = Array.from({ length:250 }, (_,i) => ({
    id:randomUUID(), url:'https://reference.test/' + i, site:'reference.test', title:'Source ' + i,
    finished:false, savedAt:i + 1,
  }));
  fs.writeFileSync(file('default'), JSON.stringify({ version:1, items }));
  assert.equal(queue.list('default').items.length, 250);
  assert.equal(queue.save('default', { url:items[0].url }).added, false);
  assert.equal(queue.save('default', { url:'https://other.test/' }).ok, false);
  failWrite();
  const failed = queue.remove('default', items[0].id);
  assert.equal(failed.ok, false);
  assert.doesNotMatch(failed.error, /expose|file paths/);
  assert.deepEqual(queue.list('default').items, items);
});
