'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { verify } = require('./windows-release-trust.cjs');
const h = n => n.repeat(64);
const pin = h('d');
function fixture() {
  const doc = {artifactSha256:h('a'), stockNsisSha256:h('b'), appExeSha256:h('c'), windowsSignatures:{}};
  for (const [name, hash] of [['setup','a'],['installer','b'],['browser','c']]) {
    doc.windowsSignatures[name] = {status:'Valid', type:'Authenticode', timestamped:true, certificateSha256:pin, fileSha256:h(hash)};
  }
  return doc;
}
test('publisher accepts a complete receipt for these exact bytes and a pinned, timestamped signer', () => {
  assert.doesNotThrow(() => verify(fixture(),h('a'),pin.toUpperCase()));
});
test('an unconfigured publisher, legacy receipt, or changed final installer cannot pass', () => {
  for (const p of [undefined,'', 'd'.repeat(40)]) assert.throws(() => verify(fixture(),h('a'),p));
  const doc = fixture(); delete doc.windowsSignatures;
  assert.throws(() => verify(doc,h('a'),pin));
  assert.throws(() => verify(fixture(),h('f'),pin));
});
for (const name of ['setup','installer','browser']) {
  test('rejects invalid publisher, trust, timestamp or bytes for '+name, () => {
    for (const patch of [{status:'NotSigned'}, {status:'UnknownError'}, {status:'NotTrusted'},
      {status:'HashMismatch'}, {type:'Catalog'}, {timestamped:false}, {fileSha256:h('f')}, {certificateSha256:h('f')}]) {
      const doc=fixture(); Object.assign(doc.windowsSignatures[name],patch);
      assert.throws(() => verify(doc,h('a'),pin));
    }
    const doc = fixture(); delete doc.windowsSignatures[name]; assert.throws(() => verify(doc,h('a'),pin));
  });
}

test('publisher CLI admits UTF-8 receipts with or without Windows BOM and emits a specific unsigned refusal', (t) => {
  const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
  const {spawnSync} = require('node:child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dex-publisher-trust-'));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  const file = path.join(dir,'provenance.json');
  const run = () => spawnSync(process.execPath,[require.resolve('./windows-release-trust.cjs'),file,h('a').toUpperCase()],
    {encoding:'utf8',env:{...process.env,DEX_WINDOWS_PUBLISHER_SHA256:pin}});
  for (const prefix of ['', '\uFEFF']) {
    const doc = fixture();
    fs.writeFileSync(file,prefix+JSON.stringify(doc));
    const accepted = run(); assert.equal(accepted.status,0,accepted.stderr);
    doc.windowsSignatures.setup.status = 'NotSigned';
    fs.writeFileSync(file,prefix+JSON.stringify(doc));
    const refused = run(); assert.equal(refused.status,1); assert.match(refused.stderr,/untrusted timestamped Windows signature: setup/);
  }
});
