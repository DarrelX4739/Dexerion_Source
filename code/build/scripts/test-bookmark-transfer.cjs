'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { registerBookmarkTransfer } = require('../../code/src/main/bookmark-transfer');

const contents = '<!DOCTYPE NETSCAPE-Bookmark-file-1><DL><p><DT><A HREF="https://fixture.example/a">Documentation</A></DL>';
function deferred() {
  let resolve;
  const promise = new Promise(fn => { resolve = fn; });
  return { promise, resolve };
}
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dex-bookmark-transfer-'));
  t.after(() => fs.rm(root, {recursive:true,force:true}));
  const input = path.join(root, 'source.html'), target = path.join(root, 'destination.html');
  await fs.writeFile(input, contents);
  await fs.writeFile(target, 'existing export');
  const states = [{accountId:'personal',win:{}},{accountId:'work',win:{}}];
  const profiles = new Map(states.map(state => [state.accountId,{bookmarks:{roots:{bar:[],other:[]},tabFolders:[]}}]));
  const dialog = {
    showOpenDialog: async () => ({filePaths:[input]}),
    showSaveDialog: async () => ({filePath:target}),
  };
  const event = {};
  let call, current = states[0], accesses = 0, revokeAt = -1;
  registerBookmarkTransfer({
    ipcMain:{handle(name,fn){assert.equal(name,'dex:bookmark-transfer');call=fn;}},
    dialog,
    authorize(value) {
      assert.equal(value,event);
      if (++accesses === revokeAt) throw new Error('Access is no longer available');
      return current;
    },
    read: state => profiles.get(state.accountId),
    commit(_state, data, next) { data.bookmarks = next; },
  });
  return {root,input,target,dialog,profiles,states,run: a => call(event,a),
    move: state => { current=state; }, revokeAfter: n => { revokeAt=accesses+n; }};
}

test('bookmark import merges and export replaces the chosen file only with complete HTML',async t=>{
  const f=await fixture(t);
  assert.deepEqual(await f.run('import'),{added:1,foldersAdded:0});
  const personal=f.profiles.get('personal').bookmarks;
  assert.equal(personal.roots.other[0].url,'https://fixture.example/a');
  assert.deepEqual(await f.run('export'),{exported:true});
  assert.match(await fs.readFile(f.target,'utf8'),/Documentation/);
  assert.deepEqual((await fs.readdir(f.root)).sort(),['destination.html','source.html']);
  assert.deepEqual(f.profiles.get('work').bookmarks.roots.other,[]);
});

test('changing profiles while the file dialog is open does not import into either profile',async t=>{
  const f=await fixture(t), selection=deferred();
  f.dialog.showOpenDialog=()=>selection.promise;
  const pending=f.run('import');
  await assert.rejects(f.run('export'),/already open for this profile/);
  f.move(f.states[1]);
  selection.resolve({filePaths:[f.input]});
  await assert.rejects(pending,/page or profile changed/);
  for(const profile of f.profiles.values()) assert.deepEqual(profile.bookmarks.roots.other,[]);
  f.move(f.states[0]);
  assert.deepEqual(await f.run('import'),{added:1,foldersAdded:0},'the owner guard releases after interruption');
});

test('losing the original page just before export commit preserves an existing file',async t=>{
  const f=await fixture(t);
  f.revokeAfter(3);
  await assert.rejects(f.run('export'),/page or profile changed/);
  assert.equal(await fs.readFile(f.target,'utf8'),'existing export');
  assert.deepEqual((await fs.readdir(f.root)).sort(),['destination.html','source.html']);
});

test('a cancelled or unavailable export keeps the chosen directory and reports no path to the page',async t=>{
  const f=await fixture(t);
  f.dialog.showSaveDialog=async()=>({canceled:true,filePath:f.target});
  assert.equal(await f.run('export'),null);
  f.dialog.showSaveDialog=async()=>({filePath:path.join(f.root,'missing','secret-location.html')});
  await assert.rejects(f.run('export'),{message:'Could not read or write the selected bookmark file.'});
  assert.equal(await fs.readFile(f.target,'utf8'),'existing export');
});
