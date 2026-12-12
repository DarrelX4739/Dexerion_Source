'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash, generateKeyPairSync } = require('node:crypto');
const child = require('node:child_process');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs/promises');
const { FILES, MANIFEST } = require('../../code/code/src/main/update-feed');
const { identity, signedRelease } = require('./release.cjs');
const { verifyDraft } = require('./verify-draft.cjs');
const alias = 'Main_Exe_Dexerion.exe';
const row = (name, bytes) => ({ name, state:'uploaded', size:bytes.length,
  digest:'sha256:' + createHash('sha256').update(bytes).digest('hex') });

test('draft publication receipts agree with a freshly signed versioned release and the shipped client verifier', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dexerion-update-draft-'));
  t.after(() => fs.rm(dir, { force:true, recursive:true }));
  const keys = generateKeyPairSync('ed25519');
  const publicKey = keys.publicKey.export({ format:'pem', type:'spki' });
  const privateKey = keys.privateKey.export({ format:'pem', type:'pkcs8' });
  const run = 8, index = 0, source = '1'.repeat(40), version = '1.0.1';
  const received = [];
  for (const name of Object.values(FILES)) {
    const data = Buffer.from('local QA bytes, not an executable: ' + name);
    await fs.writeFile(path.join(dir, name), data);
    received.push(row(name, data));
    if (name === FILES['win32-x64']) received.push(row(alias, data));
  }
  const info = identity(run, index, source, publicKey, version);
  const { envelope, tag } = await signedRelease({ dir, publicKey, privateKey, run, index, source, version });
  const manifest = Buffer.from(JSON.stringify(envelope) + '\n');
  received.push(row(MANIFEST, manifest));
  assert.equal(verifyDraft([...received].reverse(), manifest, info), tag);

  await t.test('reject omitted, unfinished, substituted and extra assets for every public name', () => {
    for (const asset of received) {
      assert.throws(() => verifyDraft(received.filter(value => value !== asset), manifest, info));
      for (const override of [{ size:asset.size+1 }, { digest:'sha256:' + 'a'.repeat(64) },
        { state:'starter' }, { name:'other' }]) {
        assert.throws(() => verifyDraft(received.map(value => value === asset ? {...value,...override} : value), manifest, info));
      }
    }
    assert.throws(() => verifyDraft([...received, row('unexpected', Buffer.from('stale draft'))], manifest, info));
  });

  await t.test('require the signed stamp, complete source, release version and monotonic build to match', () => {
    for (const diff of [{ build:info.build+1 }, { source:source.slice(0,12)+'2'.repeat(28) }, { version:'1.0.2' }])
      assert.throws(() => verifyDraft(received, manifest, {...info,...diff}));
    assert.throws(() => verifyDraft(received, Buffer.from(JSON.stringify(envelope)), info));
  });

  await t.test('release CLI only admits the correct draft tag', async () => {
    const files = ['receipt.json', MANIFEST, 'stamp.json'].map(name => path.join(dir, name));
    await Promise.all([JSON.stringify(received), manifest, JSON.stringify(info)].map((value, i) => fs.writeFile(files[i], value)));
    const cli = given => child.spawnSync(process.execPath, [require.resolve('./verify-draft.cjs'), ...files, given], {encoding:'utf8'});
    assert.equal(cli(tag).status, 0);
    assert.notEqual(cli(tag+'-stale').status, 0);
  });
});
