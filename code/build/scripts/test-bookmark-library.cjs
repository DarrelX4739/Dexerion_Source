'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {mutateBookmarkEntry}=require('../../code/src/main/bookmark-library');
const row=(id,url='https://fixture.test/path')=>({id,url,title:id});
const state=()=>({bar:[row('first'),row('second')],other:[row('copy'),row('different','https://fixture.test/other')]});
const pick=(folder,id,url='https://fixture.test/path')=>({folder,id,url});
test('remove selects one exact row without changing another same-address bookmark or order',()=>{
  const original=state();
  const result=mutateBookmarkEntry(original,'remove',pick('bar','first'));
  assert.deepEqual(result,{ok:true,roots:{bar:[row('second')],other:original.other}});
  assert.deepEqual(original,state());
});
test('move selects its source folder and appends after existing pinned entries',()=>{
  const original=state();
  const result=mutateBookmarkEntry(original,'move',pick('other','copy'));
  assert.deepEqual(result,{ok:true,roots:{bar:[...original.bar,row('copy')],other:[original.other[1]]}});
  assert.deepEqual(original,state());
});
test('stale identities and unknown locations refuse mutation',()=>{
  for(const target of [pick('other','first'),pick('bar','first','https://wrong.test/'),
    pick('__proto__','first'),null]) {
    assert.deepEqual(mutateBookmarkEntry(state(),'remove',target),{ok:false,reason:'stale'});
  }
});
test('ambiguous exact duplicates are not mutated in either folder',()=>{
  let original=state();
  original.bar.push(row('first'));
  assert.deepEqual(mutateBookmarkEntry(original,'remove',pick('bar','first')),{ok:false,reason:'ambiguous'});
  original=state();
  original.bar.push(row('copy'));
  assert.deepEqual(mutateBookmarkEntry(original,'move',pick('other','copy')),{ok:false,reason:'ambiguous'});
  assert.equal(original.other[0].id,'copy');
});
