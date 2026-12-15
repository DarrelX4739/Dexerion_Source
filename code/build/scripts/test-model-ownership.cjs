'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');
const { createRequire } = require('node:module');
const { resolve } = require('node:path');
const main = resolve(__dirname, '../../code/src/main');
const local = createRequire(main + '/ai.js');
const source = readFileSync(main + '/ai.js', 'utf8');
const browser = readFileSync(main + '/browser.js', 'utf8');
const start = browser.indexOf("ipcMain.handle('dex:ai-model-set'");
const handler = browser.slice(start, browser.indexOf('\n  });', start) + 6);
const tick = () => new Promise(resolve => setImmediate(resolve));
const missing = Object.assign(Error('missing'), { code: 'model_missing' });
function fixture(difficulty = 0) {
  const row = (model) => ({ key: 'synthetic', pinned: model, model });
  let disk = { providers: { nim: row('initial'), openai: row('other') } };
  const tests = [], chats = [], lists = [], writes = [], mirrors = [], timers = [];
  const queue = list => (id, { model }) => new Promise((ok, fail) => list.push({ id, model, ok, fail }));
  const storage = {
    secureBackend: () => true, requireBackend() {}, loadAiConfig: () => disk,
    saveAiConfig(_, file, next) {
      if (storage.fail) throw Error('write failed');
      disk = structuredClone(next);
      writes.push(disk.provider);
    },
  };
  const mocks = {
    electron: {}, './secret-storage': storage,
    './ai-providers': { ...local('./ai-providers'), testChat: queue(tests), chat: queue(chats), listModels: queue(lists) },
  };
  const mod = {};
  runInNewContext(source, { module: mod, require: id => mocks[id] || local(id), process: { env: {} },
    AbortController, performance, setTimeout(fn, ms) { if (ms < 15000) timers.push(fn); }, clearTimeout() {} });
  const settings = { aiModel: 'initial' };
  const profile = { dir: '/synthetic', saveSoon() { mirrors.push(settings.aiModel); } };
  const ai = mod.exports.createAi({ profile });
  let pick;
  runInNewContext(handler, { ipcMain: { handle(_, fn) { pick = fn; } }, ai, profile, S: { settings },
    Aof(e) { if (!e) throw Error('denied'); return { A: e }; }, difficultyOf: () => difficulty });
  return { ai, pick, settings, profile, storage, tests, chats, lists, writes, mirrors, timers, pin: (id = 'nim') => disk.providers[id].pinned };
}

const catalogue = { ids: ['old', 'fresh'], all: ['old', 'fresh'], recommended: ['fresh'],
  models: [{ id: 'old' }, { id: 'fresh' }] };
const warning = Error('temporarily unavailable');
async function loadCatalogue(f) {
  if (!f.ai.status().hasKey) f.ai.save({ key: 'synthetic' });
  const pending = f.ai.refreshModels();
  f.lists.at(-1).ok(catalogue);
  await pending;
  assert.equal(f.ai.status().modelsLoaded, true);
}
for (const first of [true, false]) {
  for (const outcome of [null, missing, warning]) {
    test('two windows, old first=' + first + ', old=' + (outcome?.message || 'success'), async () => {
      const f = fixture();
      const old = f.pick(1, 'old');
      const fresh = f.pick(2, 'fresh');
      const finish = async () => {
        f.tests[1].ok();
        assert.equal((await fresh).ok, true);
      };
      if (!first) await finish();
      if (outcome) f.tests[0].fail(outcome);
      else f.tests[0].ok();
      const stale = await old;
      assert.equal(stale.ok, false);
      assert.equal(stale.model, undefined);
      assert.equal(f.ai.status().warm, !first);
      if (first) await finish();
      assert.equal(f.pin(), 'fresh');
      assert.deepEqual(f.mirrors, ['fresh']);
      assert.equal(f.writes.length, 1);
      assert.equal(f.tests.length, 2);
      assert.equal(f.lists.length + f.chats.length, 0);
      await loadCatalogue(f);
      f.ai.save({ model: 'old', pinned: 'old' });
      assert.equal(f.ai.status().modelAvailable, true);
    });
  }
}
for (const [name, change] of Object.entries({
  provider: ai => ai.setProvider('openai'),
  providerABA: ai => { ai.setProvider('openai'); ai.setProvider('nim'); },
  keyABA: ai => { ai.save({ key: '' }); ai.save({ key: 'synthetic' }); },
  endpointABA: ai => { ai.save({ baseUrl: 'https://example.invalid' }); ai.save({ baseUrl: '' }); },
  key: ai => ai.save({ key: 'replacement' }),
  clear: ai => ai.save({ key: '' }),
  endpoint: ai => ai.save({ baseUrl: 'https://example.invalid' }),
  unpin: ai => ai.save({ pinned: '' }),
  same: ai => ai.setModel('old'),
  modelABA: ai => { ai.setMode('fresh'); ai.setModel('old'); },
})) {
  test(name + ' invalidates old verification', async () => {
    const f = fixture();
    const old = f.pick(1, 'old');
    change(f.ai);
    const n = f.writes.length;
    f.tests[0].fail(missing);
    assert.equal((await old).ok, false);
    assert.equal(f.writes.length, n);
    assert.deepEqual(f.mirrors, []);
    assert.equal(f.pin('openai'), 'other');
    assert.equal(f.pin(), name === 'unpin' ? '' : ['same', 'modelABA'].includes(name) ? 'old' : 'initial');
    await loadCatalogue(f);
    f.ai.save({ model: 'old', pinned: 'old' });
    assert.equal(f.ai.status().modelAvailable, true);
  });
}
test('denial, rejected provider and failed save preserve ownership', async () => {
  const f = fixture();
  const old = f.pick(1, 'old');
  await assert.rejects(f.pick(null, 'fresh'), /denied/);
  assert.throws(() => f.ai.setProvider('unknown'), /Unknown/);
  f.storage.fail = true;
  assert.throws(() => f.ai.save({ baseUrl: 'https://b.invalid' }), /write failed/);
  f.storage.fail = false;
  f.ai.setRouting({ mode: 'auto' });
  f.tests[0].ok();
  assert.equal((await old).ok, true);
  assert.equal(f.ai.status().warm, true);
  assert.equal(f.pin(), 'old');
  assert.equal(f.tests.length, 1);
  assert.deepEqual(f.mirrors, ['old']);
});
test('missing clears only current pin, failed repick retains block', async () => {
  const f = fixture();
  f.ai.setModel('old');
  await loadCatalogue(f);
  const pick = f.pick(1, 'old');
  f.tests[0].fail(missing);
  const result = await pick;
  assert.equal(result.ok, false);
  assert.equal(result.error, 'missing');
  assert.equal(f.pin(), '');
  assert.equal(f.pin('openai'), 'other');
  assert.deepEqual(f.mirrors, [result.model]);
  f.storage.fail = true;
  const repick = f.pick(2, 'old');
  assert.equal(f.tests.length, 2);
  assert.equal(f.ai.status().modelAvailable, false);
  f.tests[1].ok();
  assert.equal((await repick).ok, false);
  assert.equal(f.ai.status().modelAvailable, false);
  assert.equal(f.ai.status().warm, false);
});
test('failed fallback persistence never mirrors a fictitious revert', async () => {
  const f = fixture();
  const pick = f.pick(1, 'old');
  f.storage.fail = true;
  f.tests[0].fail(missing);
  assert.equal((await pick).ok, false);
  assert.equal(f.pin(), 'initial');
  assert.deepEqual(f.mirrors, []);
});
for (const cancel of [true, false]) test('bounded retry, unpin=' + cancel, async () => {
  const f = fixture();
  const pick = f.pick(1, 'old');
  f.tests[0].fail(Object.assign(Error('busy'), { code: 'rate_limit' }));
  await tick();
  if (cancel) assert.equal((await f.pick(2, '')).ok, true);
  f.timers.shift()();
  await tick();
  assert.equal(f.tests.length, cancel ? 1 : 2);
  if (!cancel) f.tests[1].ok();
  assert.equal((await pick).ok, !cancel);
  assert.equal(f.lists.length, 0);
});
async function warned(f) {
  const pick = f.pick(1, 'old');
  f.tests[0].fail(warning);
  const result = await pick;
  assert.equal(result.ok, true);
  assert.equal(result.warning, warning.message);
  assert.equal(f.pin(), 'old');
  assert.equal(f.lists.length, 1);
}
for (const shared of [true, false]) test('obsolete catalogue, independent caller=' + shared, async () => {
  const f = fixture();
  await warned(f);
  const joined = shared && f.ai.refreshModels();
  f.ai.setModel('fresh');
  f.lists[0].ok(catalogue);
  await joined;
  await tick();
  assert.equal(f.lists.length, 1);
  assert.equal(f.ai.status().modelsLoaded, shared);
  assert.equal(f.chats.length, 0);
  if (!shared) assert.equal(f.writes.length, 2);
});
for (const mode of ['current', 'late success', 'late failure']) test('warning warm ' + mode, async () => {
  const f = fixture();
  await warned(f);
  f.lists[0].ok(catalogue);
  await tick();
  assert.equal(f.chats.length, 1);
  assert.equal(f.chats[0].model, 'old');
  if (mode === 'late success') f.ai.save({ baseUrl: 'https://example.invalid' });
  if (mode === 'late failure') {
    const other = f.pick(2, 'fresh');
    f.tests[1].ok();
    await other;
    f.chats[0].fail(warning);
  } else f.chats[0].ok();
  await tick();
  assert.equal(f.ai.status().warm, mode !== 'late success');
});
test('ordinary keepWarm still uses one chat then cache', async () => {
  const f = fixture();
  const warm = f.ai.keepWarm();
  f.lists[0].ok(catalogue);
  await tick();
  f.chats[0].ok();
  assert.equal((await warm).ok, true);
  assert.equal((await f.ai.keepWarm()).cached, true);
  assert.equal(f.chats.length, 1);
});
test('connection details stay out of warning results and owner', async () => {
  const f = fixture();
  f.ai.save({ baseUrl: 'https://example.invalid' });
  const pick = f.pick(1, 'old');
  f.tests[0].fail(Error('synthetic https://example.invalid'));
  assert.doesNotMatch(JSON.stringify(await pick) + String(f.ai.beginModelPick('fresh')), /synthetic|example\.invalid/);
  f.lists[0].fail(warning);
  await tick();
});
test('provider switch plus newer pick retains both scoped preferences', async () => {
  const f = fixture();
  const old = f.pick(1, 'old');
  f.ai.setProvider('openai');
  const current = f.pick(2, 'fresh');
  f.tests[1].ok();
  await current;
  f.tests[0].fail(missing);
  await old;
  assert.equal(f.pin(), 'initial');
  assert.equal(f.pin('openai'), 'fresh');
  assert.deepEqual(f.mirrors, ['fresh']);
  assert.deepEqual(f.tests.map(test => test.id), ['nim', 'openai']);
});
test('another pick between probe resolution and IPC continuation', async () => {
  const f = fixture();
  const verify = f.ai.verifyModel;
  let fresh;
  f.ai.verifyModel = (...args) => {
    f.ai.verifyModel = verify;
    return verify(...args).then(result => {
      fresh = f.pick(2, 'fresh');
      return result;
    });
  };
  const old = f.pick(1, 'old');
  f.tests[0].ok();
  assert.equal((await old).ok, false);
  assert.equal(f.ai.status().warm, false);
  f.tests[1].ok();
  assert.equal((await fresh).ok, true);
});
test('owned missing verdict mirrors the effort tier fallback', async () => {
  const f = fixture('high');
  const tier = 'nvidia/nemotron-3-super-120b-a12b';
  const ids = ['old', tier];
  const pending = f.ai.refreshModels();
  f.lists[0].ok({ ids, all: ids, recommended: ids, models: ids.map(id => ({ id, tools: true, vision: true })) });
  await pending;
  const pick = f.pick(1, 'old');
  f.tests[0].fail(missing);
  const result = await pick;
  assert.equal(result.ok, false);
  assert.equal(result.model, tier);
  assert.equal(f.pin(), '');
  assert.deepEqual(f.mirrors, [tier]);
});

async function recordMiss(f, refuse = false) {
  f.ai.setModel('old');
  f.settings.aiModel = 'old';
  await loadCatalogue(f);
  const pending = f.pick(1, 'old');
  const count = f.writes.length;
  assert.equal(f.ai.status().modelAvailable, true);
  f.storage.fail = refuse;
  f.tests.at(-1).fail(missing);
  const result = await pending;
  assert.equal(result.ok, false);
  assert.equal(f.writes.length, count + (refuse ? 0 : 1));
  assert.equal(f.pin(), refuse ? 'old' : '');
  assert.equal(f.ai.status().modelAvailable, refuse);
  return result;
}

test('refused fallback preserves availability with a live catalogue', async () => {
  const f = fixture();
  const result = await recordMiss(f, true);
  assert.match(result.error, /Could not update/);
  assert.equal(f.settings.aiModel, 'old');
  assert.deepEqual(f.mirrors, []);
  f.storage.fail = false;
  await loadCatalogue(f);
  assert.equal(f.ai.status().modelAvailable, true);
});

for (const [field, replacement, identical] of [
  ['key', 'replacement', ' synthetic '],
  ['baseUrl', 'https://b.invalid', ' / '],
]) {
  test(field + ' rotation scopes a confirmed miss to the old connection', async () => {
    const f = fixture();
    await recordMiss(f);
    f.storage.fail = true;
    assert.throws(() => f.ai.save({ [field]: replacement }), /write failed/);
    f.storage.fail = false;
    assert.equal(f.ai.status().modelAvailable, false);
    f.ai.save({ [field]: identical });
    await loadCatalogue(f);
    assert.equal(f.ai.status().modelAvailable, false);
    f.ai.save({ [field]: replacement });
    await loadCatalogue(f);
    assert.equal(f.ai.status().modelAvailable, true);
    assert.equal(f.lists.length, 3);
    assert.equal(f.tests.length, 1);
    assert.equal(f.chats.length, 0);
  });
}

test('rotating one provider leaves another provider’s misses intact', async () => {
  const f = fixture();
  await recordMiss(f);
  f.ai.setProvider('openai');
  await recordMiss(f);
  f.ai.save({ baseUrl: 'https://b.invalid' });
  await loadCatalogue(f);
  assert.equal(f.ai.status().modelAvailable, true);
  f.ai.setProvider('nim');
  await loadCatalogue(f);
  assert.equal(f.ai.status().modelAvailable, false);
});

for (const join of ['none', 'before rotation', 'after rotation']) {
  test('warning catalogue across endpoint A-B-A, refresh=' + join, async () => {
    const f = fixture();
    await warned(f);
    const shared = join === 'before rotation' && f.ai.refreshModels();
    f.ai.save({ baseUrl: 'https://b.invalid' });
    f.ai.save({ baseUrl: '' });
    assert.equal(f.lists.length, 1);
    const writes = f.writes.length;
    const fresh = join === 'after rotation' && f.ai.refreshModels();
    f.lists[0].ok(catalogue);
    await shared;
    await tick();
    assert.equal(f.ai.status().modelsLoaded, false);
    assert.equal(f.writes.length, writes);
    assert.equal(f.lists.length, fresh ? 2 : 1);
    if (fresh) {
      f.lists[1].ok(catalogue);
      await fresh;
      assert.equal(f.ai.status().modelsLoaded, true);
    }
    assert.equal(f.tests.length, 1);
    assert.equal(f.chats.length, 0);
    assert.equal(f.ai.status().warm, false);
  });
}

test('mirror scheduling failure cannot undo a committed miss', async () => {
  const f = fixture();
  f.ai.setModel('old');
  await loadCatalogue(f);
  const pending = f.pick(1, 'old');
  f.profile.saveSoon = () => { throw Error('synthetic'); };
  f.tests[0].fail(missing);
  const result = await pending;
  assert.equal(result.ok, false);
  assert.match(result.error, /Pin removed.*profile update/);
  assert.equal(f.pin(), '');
  assert.equal(f.settings.aiModel, result.model);
  assert.equal(f.ai.status().modelAvailable, false);
  assert.deepEqual(f.mirrors, []);
});

test('independent catalogue first, obsolete warning second, same connection', async () => {
  const f = fixture();
  const independent = f.ai.refreshModels();
  await warned(f);
  f.ai.setModel('fresh');
  f.lists[0].ok(catalogue);
  await independent;
  await tick();
  assert.equal(f.ai.status().modelsLoaded, true);
  assert.equal(f.lists.length, 1);
  assert.equal(f.chats.length, 0);
});

for (const rotation of ['none', 'primary', 'fallback']) {
  test('send miss stays with its connection, rotation=' + rotation, async () => {
    const f = fixture();
    f.ai.setModel('old');
    const send = f.ai.stream('fake', [{ role: 'user', text: 'hello' }], () => {});
    const failed = assert.rejects(send, /missing/);
    function rotate() {
      f.ai.save({ baseUrl: 'https://b.invalid' });
      f.ai.save({ baseUrl: '' });
    }
    if (rotation === 'primary') rotate();
    f.chats[0].fail(missing);
    await tick();
    f.lists[0].ok(catalogue);
    await tick();
    assert.deepEqual(f.chats.map(c => c.model), ['old', 'fresh']);
    assert.equal(f.ai.status().modelAvailable, rotation === 'primary');
    if (rotation === 'fallback') rotate();
    f.chats[1].fail(missing);
    await failed;
    if (rotation === 'fallback') await loadCatalogue(f);
    f.ai.save({ model: 'fresh', pinned: '' });
    assert.equal(f.ai.status().modelAvailable, rotation === 'fallback');
    assert.equal(f.chats.length, 2);
    assert.equal(f.lists.length, rotation === 'fallback' ? 2 : 1);
    assert.equal(f.tests.length, 0);
  });
}

test('confirmed manual miss excluded from existing rescue candidates', async () => {
  const f = fixture();
  await recordMiss(f);
  f.ai.setModel('fresh');
  const send = f.ai.stream('fake', [{ role: 'user', text: 'hello' }], () => {});
  const failed = assert.rejects(send, /missing/);
  f.chats[0].fail(missing);
  await tick();
  f.lists[1].ok(catalogue);
  await tick();
  assert.deepEqual(f.chats.map(c => c.model), ['fresh']);
  await failed;
});

test('spelling out the same provider default does not discard a miss', async () => {
  const f = fixture();
  await recordMiss(f);
  f.ai.save({ baseUrl: ' ' + local('./ai-providers').PROVIDERS.nim.base + '/// ' });
  await loadCatalogue(f);
  assert.equal(f.ai.status().modelAvailable, false);
  f.ai.save({ baseUrl: '' });
  await loadCatalogue(f);
  assert.equal(f.ai.status().modelAvailable, false);
});

test('second window sees only accepted state until the current verdict', async () => {
  const f = fixture();
  const accepted = f.pick(1, 'old');
  f.tests[0].ok();
  await accepted;
  const next = f.pick(2, 'fresh');
  assert.equal(f.tests.length, 2);
  assert.equal(f.ai.status().model, 'old');
  assert.equal(f.pin(), 'old');
  assert.equal(f.settings.aiModel, 'old');
  assert.deepEqual(f.writes, ['nim']);
  assert.deepEqual(f.mirrors, ['old']);
  f.tests[1].ok();
  assert.equal((await next).model, 'fresh');
  assert.equal(f.pin(), 'fresh');
  assert.equal(f.ai.status().model, 'fresh');
  assert.deepEqual(f.writes, ['nim', 'nim']);
  assert.deepEqual(f.mirrors, ['old', 'fresh']);
  assert.equal(f.chats.length + f.lists.length, 0);
});

for (const outcome of [null, warning, missing]) {
  const label = outcome?.message || 'valid';
  test('durable refusal after ' + label + ' leaves the accepted state intact', async () => {
    const f = fixture();
    f.ai.setModel('old');
    f.settings.aiModel = 'old';
    await loadCatalogue(f);
    const writes = f.writes.length;
    const pending = f.pick(2, 'fresh');
    assert.equal(f.tests.length, 1);
    assert.equal(f.writes.length, writes);
    f.storage.fail = true;
    if (outcome) f.tests[0].fail(outcome);
    else f.tests[0].ok();
    const result = await pending;
    await tick();
    assert.equal(result.ok, false);
    assert.equal(result.model, undefined);
    assert.doesNotMatch(result.error, /write failed/);
    assert.equal(f.pin(), 'old');
    assert.equal(f.settings.aiModel, 'old');
    assert.equal(f.ai.status().model, 'old');
    assert.equal(f.ai.status().warm, false);
    assert.equal(f.ai.status().modelsLoaded, true);
    assert.equal(f.writes.length, writes);
    assert.deepEqual(f.mirrors, []);
    assert.equal(f.lists.length, 1);
    assert.equal(f.chats.length, 0);
    f.storage.fail = false;
    f.ai.save({ model: 'fresh', pinned: 'fresh' });
    assert.equal(f.ai.status().modelAvailable, true);
  });

  test('mirror fails after ' + label + ' commit, no replay', async () => {
    const f = fixture();
    let attempts = 0;
    f.profile.saveSoon = () => { attempts++; throw Error('private mirror diagnostic'); };
    const pending = f.pick(2, 'fresh');
    assert.equal(f.tests.length, 1);
    assert.equal(f.pin(), 'initial');
    assert.equal(f.settings.aiModel, 'initial');
    assert.equal(f.writes.length + attempts, 0);
    if (outcome) f.tests[0].fail(outcome);
    else f.tests[0].ok();
    const result = await pending;
    assert.equal(result.ok, outcome !== missing);
    assert.equal(result.model, outcome === missing ? 'initial' : 'fresh');
    assert.equal(f.settings.aiModel, result.model);
    assert.equal(f.pin(), outcome === missing ? '' : 'fresh');
    assert.equal(f.ai.status().warm, !outcome);
    assert.match(result.error || result.warning, /profile update could not be scheduled/);
    assert.doesNotMatch(JSON.stringify(result), /private|diagnostic|not saved/);
    if (outcome !== missing) {
      assert.match(result.warning, outcome ? /saved but unverified/ : /verified and saved/);
      assert.equal(result.warningKind, outcome ? 'unverified-and-profile-mirror' : 'profile-mirror');
    }
    assert.equal(attempts, 1);
    assert.deepEqual(f.writes, ['nim']);
    assert.equal(f.lists.length, outcome === warning ? 1 : 0);
    if (outcome === warning) f.lists[0].fail(warning);
    await tick();
    assert.equal(f.tests.length, 1);
    assert.equal(f.chats.length, 0);
    assert.equal(f.writes.length, 1);
  });
}

test('failed newer choice supersedes the older probe even when neither commits', async () => {
  const f = fixture();
  const first = f.pick(1, 'old');
  const next = f.pick(2, 'fresh');
  f.storage.fail = true;
  f.tests[1].ok();
  assert.equal((await next).ok, false);
  f.storage.fail = false;
  f.tests[0].ok();
  assert.equal((await first).ok, false);
  assert.equal(f.pin(), 'initial');
  assert.equal(f.ai.status().warm, false);
  assert.equal(f.mirrors.length + f.writes.length, 0);
});

test('explicit unpin commits immediately and dominates a later success', async () => {
  const f = fixture();
  const pending = f.pick(1, 'fresh');
  const cleared = await f.pick(2, '');
  assert.equal(cleared.ok, true);
  assert.equal(f.pin(), '');
  assert.equal(f.tests.length, 1);
  f.tests[0].ok();
  assert.equal((await pending).ok, false);
  assert.deepEqual(f.mirrors, [cleared.model]);
  assert.deepEqual(f.writes, ['nim']);
  assert.equal(f.ai.status().warm, false);
});

test('known miss stays blocked until a deliberate successful repick commits', async () => {
  const f = fixture();
  await recordMiss(f);
  const writes = f.writes.length;
  const pending = f.pick(2, 'old');
  assert.equal(f.tests.length, 2);
  assert.equal(f.tests[1].model, 'old');
  assert.equal(f.ai.status().modelAvailable, false);
  assert.equal(f.pin(), '');
  assert.equal(f.writes.length, writes);
  f.tests[1].ok();
  assert.equal((await pending).ok, true);
  assert.equal(f.ai.status().modelAvailable, true);
  assert.equal(f.pin(), 'old');
  assert.equal(f.writes.length, writes + 1);
});

test('one opaque owner can commit only its requested model once', () => {
  const f = fixture();
  const owner = f.ai.beginModelPick('old');
  assert.equal(typeof owner, 'symbol');
  assert.equal(f.ai.acceptVerification(owner, 'fresh', { ok: true }), null);
  assert.equal(f.writes.length, 0);
  f.storage.fail = true;
  assert.throws(() => f.ai.acceptVerification(owner, 'old', { ok: true }), /write failed/);
  f.storage.fail = false;
  assert.equal(f.ai.acceptVerification(owner, 'old', { ok: true }), null);
  assert.equal(f.writes.length, 0);
  assert.equal(f.ai.status().warm, false);
});

test('same model in two windows has distinct request identities', async () => {
  const f = fixture();
  const first = f.pick(1, 'old');
  const second = f.pick(2, 'old');
  f.tests[1].ok();
  assert.equal((await second).ok, true);
  f.tests[0].fail(missing);
  assert.equal((await first).ok, false);
  assert.equal(f.pin(), 'old');
  assert.deepEqual(f.mirrors, ['old']);
  assert.equal(f.writes.length, 1);
  await loadCatalogue(f);
  assert.equal(f.ai.status().modelAvailable, true);
});
