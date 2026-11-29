'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const treeModel = require('../../code/assets/bookmark-tree');
const model = require('../../code/src/main/bookmark-library');
const { registerBookmarkLibraryHandlers } = require('../../code/src/main/bookmark-library-ipc');
const { parseBookmarkFile } = require('../../code/src/main/bookmark-html');

const fixtures = path.join(__dirname, '../e2e/fixtures');
const load = name => fs.readFile(path.join(fixtures, 'bookmarks-' + name + '.html'), 'utf8');
const blank = () => ({ roots:{ bar:[], other:[] } });
const byPath = snapshot => {
  const t = treeModel.build(snapshot.tabFolders);
  return [...t.folders.keys()].map(id => [t.rootOf(id), t.path(id)]).sort();
};
const byUrl = snapshot => {
  const t = treeModel.build(snapshot.tabFolders);
  return Object.entries(snapshot.roots).flatMap(([root, values]) =>
    values.map(({ url, title, tabFolderId }) => [root, t.path(tabFolderId), url, title])).sort();
};

test('nested Chromium and localized Firefox transfers preserve hierarchy, empty folders, distinct placements and duplicate titles', async () => {
  const chromium = await load('chromium');
  const firefox = await load('firefox');
  const original = blank();
  original.roots.other.push({ id:'keep', title:'Original', url:'https://bookmarks.example/already', at:1 });
  const first = model.mergeBookmarkLibrary(chromium, original, 2);
  assert.equal(first.added, 5);
  assert.equal(first.foldersAdded, 4);
  assert.equal(first.bookmarks.roots.other[0], original.roots.other[0]);
  assert.equal(original.roots.bar.length, 0);
  assert.equal(model.mergeBookmarkLibrary(chromium, first.bookmarks).bookmarks, first.bookmarks);
  const second = model.mergeBookmarkLibrary(firefox, first.bookmarks);
  assert.equal(second.added, 5);
  const shape = byPath(second.bookmarks);
  assert(shape.some(([root, name]) => root === 'bar' && name === 'Projects & Research › Deep'));
  assert(shape.some(([root, name]) => root === 'bar' && name === 'Empty toolbar folder'));
  assert(shape.some(([root, name]) => root === 'other' && name === 'Café › Shelf'));
  assert(shape.some(([root, name]) => root === 'other' && name === 'Projects & Research'));
  const seen = byUrl(second.bookmarks);
  assert.equal(seen.filter(x => x[2] === 'https://bookmarks.example/inside').length, 2, 'same URL in distinct folders is intentional');
  assert(seen.some(x => x[2] === 'https://bookmarks.example/bar?a=1&b=2'));
  assert(seen.some(x => x[3] === 'Coffee ☕'));
  const html = model.exportBookmarkHtml(second.bookmarks.roots, second.bookmarks.tabFolders);
  const round = model.mergeBookmarkLibrary(html, blank());
  assert.deepEqual(byPath(round.bookmarks), shape);
  assert.deepEqual(byUrl(round.bookmarks), seen);
});

test('parser is text-only and ignores inert, malformed, oversize and unsafe imports without mutating the old snapshot', () => {
  const original = blank();
  const html = [
    '<DL><p><DT><A HREF="https://safe.test/a?q=1&amp;x=2#mark">Escaped &lt;tag&gt;</A>',
    '<DT><A HREF="javascript:alert(0)">Active</A>',
    '<DT><A HREF="file:///workspace/secret">File</A>',
    '<DT><A HREF="https://user:secret@safe.test/">Credentials</A>',
    '<!-- <DT><A HREF="https://ignored.test/comment">Comment</A> -->',
    '<script><DT><A HREF="https://ignored.test/script">Script</A></script>',
    '<template><DT><A HREF="https://ignored.test/template">Inert</A></template>',
    '<DT><A HREF="https://safe.test/unique" TITLE="end > not a tag">Second</A></DL>',
  ].join('\n');
  const result = model.mergeBookmarkLibrary(html, original);
  assert.deepEqual(result.bookmarks.roots.other.map(row => [row.url,row.title,row.imported]), [
    ['https://safe.test/a?q=1&x=2#mark','Escaped <tag>',true],
    ['https://safe.test/unique','Second',true],
  ]);
  assert.match(model.exportBookmarkHtml(result.bookmarks.roots, []), /Escaped &lt;tag&gt;/);
  assert.deepEqual(original, blank());
  assert.equal(parseBookmarkFile('<html><a href="https://ordinary.test">Ordinary web page</a></html>'), null);
  assert.equal(parseBookmarkFile('x'.repeat(model.BOOKMARK_FILE_LIMIT+1)), null);
  assert.equal(parseBookmarkFile('<dl>'.repeat(35)), null);
});

test('folder edits reject cross-root moves, duplicate labels, cycles and stale locations', () => {
  const original = blank();
  const make = (bookmarks, name, parentId, root) => model.editBookmarkFolder(bookmarks, { action:'create',name,parentId,root });
  const parent = make(original,'Research',null,'bar');
  const child = make(parent.bookmarks,'Visuals',parent.folder.id,'bar');
  assert.throws(() => make(child.bookmarks,'research',null,'bar'),/already exists/);
  const edit = fields => model.editBookmarkFolder(child.bookmarks,{ action:'update',id:parent.folder.id,name:'Research',...fields });
  assert.throws(() => edit({ parentId:child.folder.id,root:'bar' }),/inside itself/);
  assert.throws(() => edit({ parentId:'stale',root:'bar' }),/no longer exists/);
  assert.throws(() => edit({ parentId:null,root:'other' }),/same bookmarks section/);
  assert.deepEqual(original, blank());
});

test('exact bookmark moves reject outdated folder identity and retain independent duplicates', () => {
  const url = 'https://fixture.test/same';
  const original = { roots:{ bar:[{ id:'keep', url }], other:[{ id:'move', url }] } };
  const folder = model.editBookmarkFolder(original,{ action:'create',name:'Research',parentId:null,root:'bar' });
  const move = model.mutateBookmarkLibrary(folder.bookmarks,'move',{folder:'other',id:'move',url,fromFolderId:null,destination:folder.folder.id});
  assert.equal(move.ok,true);
  assert.deepEqual(move.bookmarks.roots.bar.map(x=>x.id), ['keep','move']);
  assert.equal(move.bookmarks.roots.bar[1].tabFolderId,folder.folder.id);
  assert.deepEqual(model.mutateBookmarkLibrary(move.bookmarks,'remove',{folder:'bar',id:'move',url,fromFolderId:null}),{ok:false,reason:'stale'});
  const remove = model.mutateBookmarkLibrary(move.bookmarks,'remove',{folder:'bar',id:'move',url,fromFolderId:folder.folder.id});
  assert.deepEqual(remove.bookmarks.roots.bar,[original.roots.bar[0]]);
  assert.equal(remove.bookmarks.tabFolders.length,1,'an intentional empty folder persists');
  assert.equal(original.roots.other.length,1);
});

test('only an active authorized library can complete transfer, and the native path is not sent to renderer', async t => {
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'dex-bookmark-ipc-'));
  t.after(() => fs.rm(work,{recursive:true,force:true}));
  const input = path.join(fixtures,'bookmarks-chromium.html');
  const output = path.join(work,'export.html');
  const state = { accountId:'default', win:{} };
  let current = blank(), active = true, cancel = true, writes = 0, navigate = false, failCommit = false;
  const handles = new Map(), request = {};
  registerBookmarkLibraryHandlers({
    ipcMain:{handle:(name, fn)=>handles.set(name,fn)},
    authorize:event=>{if(event!==request||!active)throw Error('denied'); return state;},
    read:()=>current, commit:(_st,next)=>{if(failCommit)throw Error('Could not save your bookmarks.'); current=next; writes++;},
    dialog:{
      showOpenDialog:async()=>{if(navigate)active=false;return {canceled:cancel,filePaths:[input]};},
      showSaveDialog:async()=>({canceled:cancel,filePath:output}),
    },
  });
  const transfer = handles.get('dex:bookmark-transfer');
  await assert.rejects(transfer({},'import'),/denied/);
  assert.equal(await transfer(request,'import'),null);
  cancel=false;navigate=true;
  await assert.rejects(transfer(request,'import'),/denied/);
  active=true;navigate=false;failCommit=true;
  await assert.rejects(transfer(request,'import'),/Could not save/);
  assert.equal(writes,0);
  failCommit=false;
  const imported = await transfer(request,'import');
  assert.deepEqual(imported,{added:5,foldersAdded:4});
  await fs.writeFile(output,'previous archive');
  assert.deepEqual(await transfer(request,'export'),{exported:true});
  assert.deepEqual(byUrl(model.mergeBookmarkLibrary(await fs.readFile(output,'utf8'),blank()).bookmarks),byUrl(current));
  assert.deepEqual(await fs.readdir(work),['export.html']);
});
