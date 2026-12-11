'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {MODELED, project, readCompact} = require('./ci_media_receipt.cjs');

function receipt() {
  return {status:'PASS', stage:'complete', cases:MODELED.map(([id, overlap, secondOwned, firstOutcome, secondOutcome]) =>
    ({case:id, firstOwned:true, secondInvokedWhileFirst:overlap, secondOwned,
      fakeDeviceSandbox:true, firstOutcome, secondOutcome}))};
}

test('all fixed-gate ordered rows and clean exit form the only pass', () => {
  const value = receipt();
  assert.deepEqual(project(value, 0), value);
  assert.throws(() => project(value, 1));
  assert.throws(() => project({...value, cases:value.cases.slice(0, 6)}, 0));
});

test('stock has no second prompt; explicit candidate Deny can open a separate prompt', () => {
  const value = receipt();
  assert.throws(() => project({...value, cases:[{...value.cases[0], secondOwned:true}, ...value.cases.slice(1)]},0));
  assert.throws(() => project({...value, cases:[value.cases[0], {...value.cases[1], secondOwned:false},
    ...value.cases.slice(2)]},0));
});

test('dismissal/fake-media/ownership proof cannot be replaced with unknown observations', () => {
  const value = receipt();
  for (const change of [{firstOwned:false}, {fakeDeviceSandbox:false}, {secondOwned:true},
    {secondOutcome:'allowed'}, {marker:'secret'}, {url:'http://127.0.0.1/'}]) {
    assert.throws(() => project({...value, cases:[...value.cases.slice(0,3), {...value.cases[3],...change},
      ...value.cases.slice(4)]},0));
  }
});

test('held receipt is typed verified prefix only, never extra top-level or free-text diagnostics', () => {
  const data = {status:'HOLD',stage:'prompt_missing',cases:receipt().cases.slice(0,2)};
  assert.deepEqual(project(data,1),data);
  assert.throws(() => project({...data, stage:'C:/private/user-data'},1));
  assert.throws(() => project({...data, raw:'unsafe'},1));
  assert.throws(() => project({...data, cases:[data.cases[1]]},1));
});

test('compact bytes are bounded ASCII without duplicate JSON keys', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'media-ci-projection-test-'));
  const file = path.join(dir,'input.json');
  try {
    const data = receipt();
    fs.writeFileSync(file,JSON.stringify(data)+'\n');
    assert.deepEqual(readCompact(file),data);
    for (const raw of ['{"status":"HOLD","status":"PASS","stage":"complete","cases":[]}',
      '{"status": "HOLD"}','x'.repeat(4097),Buffer.from([0xff,0x00])]) {
      fs.writeFileSync(file,raw);
      assert.throws(() => readCompact(file));
    }
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});
