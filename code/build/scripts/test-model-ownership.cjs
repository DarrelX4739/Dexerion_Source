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
function fixture(difficulty = 0, stored) {
  const row = (model) => ({ key: 'synthetic', pinned: model, model });
  let disk = stored || { providers: { nim: row('initial'), openai: row('other') } };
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
    AbortController, AbortSignal, performance, setTimeout(fn, ms) { if (ms < 15000) timers.push(fn); }, clearTimeout() {} });
  const settings = { aiModel: 'initial' };
  const profile = { dir: '/synthetic', saveSoon() { mirrors.push(settings.aiModel); } };
  const ai = mod.exports.createAi({ profile });
  let pick;
  runInNewContext(handler, { ipcMain: { handle(_, fn) { pick = fn; } }, ai, profile, S: { settings },
    Aof(e) { if (!e) throw Error('denied'); return { A: e }; }, difficultyOf: () => difficulty });
  return { ai, pick, settings, profile, storage, tests, chats, lists, writes, mirrors, timers,
    restart: () => fixture(difficulty, structuredClone(disk)), pin: (id = 'nim') => disk.providers[id].pinned };
}

const catalogue = { ids: ['old', 'fresh'], all: ['old', 'fresh'], recommended: ['fresh'],
  models: [{ id: 'old' }, { id: 'fresh' }] };
const warning = Error('temporarily unavailable');
async function loadCatalogue(f, list = catalogue) {
  if (!f.ai.status().hasKey) f.ai.save({ key: 'synthetic' });
  const pending = f.ai.refreshModels();
  f.lists.at(-1).ok(list);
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

const custom = 'custom-text';
const fallback = local('./ai-providers').PROVIDERS.nim.defaultModel;
function modelList(...ids) {
  return { ids, all: ids, recommended: ids, models: ids.map(id => ({ id, vision: id === fallback })) };
}
const omitted = modelList(fallback);
async function verified(f, model = custom) {
  const pick = f.pick(1, model);
  assert.equal(f.tests.at(-1).model, model);
  f.tests.at(-1).ok(true);
  assert.equal((await pick).ok, true);
  assert.equal(f.pin(), model);
}
function message(f, images) {
  return f.ai.stream('ordinary', [{ role: 'user', text: 'hello', images }], () => {}, { difficulty: 'high' });
}
async function checkText(f, expected) {
  const status = f.ai.status('high');
  assert.equal(status.model, expected);
  if (expected === custom) assert.equal(status.modelAvailable, true);
  const n = f.chats.length;
  const reply = message(f);
  assert.equal(f.chats[n].id, 'nim');
  assert.equal(f.chats[n].model, expected);
  f.chats[n].ok({ text: 'answer' });
  assert.equal((await reply).model, expected);
  assert.equal(f.chats.length, n + 1);
}

test('verified manual text pin survives catalogue omission without adding a catalogue entry', async () => {
  const f = fixture();
  await loadCatalogue(f, omitted);
  await verified(f);
  assert.deepEqual(f.mirrors, [custom]);
  await checkText(f, custom);
  assert.deepEqual(f.ai.status().allModels, [fallback]);
  await loadCatalogue(f, modelList(custom, fallback));
  await checkText(f, custom);
  await loadCatalogue(f, modelList());
  await checkText(f, custom);
  await loadCatalogue(f, omitted);
  await checkText(f, custom);
  const restarted = f.restart();
  assert.equal(restarted.pin(), custom);
  await loadCatalogue(restarted, omitted);
  await checkText(restarted, fallback);
});

for (const [name, change] of Object.entries({
  provider: ai => { ai.setProvider('openai'); ai.setProvider('nim'); },
  account: ai => { ai.save({ key: 'replacement' }); ai.save({ key: 'synthetic' }); },
  endpoint: ai => { ai.save({ baseUrl: 'https://b.invalid' }); ai.save({ baseUrl: '' }); },
  unpin: ai => ai.save({ pinned: '' }),
  direct: ai => ai.setModel(custom),
  restore: ai => ai.save({ model: custom, pinned: custom }),
})) {
  test('omitted pin loses verification on ' + name, async () => {
    const f = fixture();
    await verified(f);
    await loadCatalogue(f, omitted);
    await checkText(f, custom);
    change(f.ai);
    await loadCatalogue(f, omitted);
    await checkText(f, fallback);
  });
}

test('same-ID warning replaces proof, late success and prewarm cannot restore it', async () => {
  const f = fixture();
  await loadCatalogue(f, omitted);
  await verified(f);
  const late = f.pick(1, custom);
  const current = f.pick(2, custom);
  f.tests[2].fail(warning);
  assert.ok((await current).warning);
  assert.equal(f.pin(), custom);
  assert.equal(f.chats[0].model, fallback);
  f.chats[0].ok({ text: 'warm' });
  f.tests[1].ok(true);
  assert.equal((await late).ok, false);
  await checkText(f, fallback);
});

test('catalogue membership and a generic connect test cannot verify a manual pin', async () => {
  const f = fixture();
  f.ai.setModel(custom);
  await loadCatalogue(f, modelList(custom, fallback));
  const connect = f.ai.test();
  f.tests[0].ok(true);
  await connect;
  await loadCatalogue(f, omitted);
  await checkText(f, fallback);
});

test('automatic probes and memory keep catalogue routing, vision requires a vision candidate', async () => {
  const f = fixture();
  await loadCatalogue(f, omitted);
  await verified(f);
  const connect = f.ai.test();
  assert.equal(f.tests[1].model, fallback);
  f.tests[1].ok(true);
  await connect;
  const warm = f.ai.prewarm(true);
  assert.equal(f.chats[0].model, fallback);
  f.chats[0].ok({ text: 'warm' });
  await warm;
  const memory = f.ai.extractMemory([], 'hello', []);
  assert.equal(f.chats[1].model, fallback);
  f.chats[1].ok({ text: 'NONE' });
  await memory;
  await checkText(f, custom);
  const vision = message(f, [{ url: 'data:image/png;base64,AA==' }]);
  assert.equal(f.chats.at(-1).model, fallback);
  f.chats.at(-1).ok({ text: 'image' });
  await vision;
});

for (const newer of ['none', 'before miss', 'during rescue']) {
  test('omitted model missing rescues once and respects newer verification: ' + newer, async () => {
    const f = fixture();
    await loadCatalogue(f, omitted);
    await verified(f);
    const send = message(f);
    assert.equal(f.chats[0].model, custom);
    if (newer === 'before miss') await verified(f);
    f.chats[0].fail(missing);
    await tick();
    f.lists[1].ok(omitted);
    await tick();
    assert.deepEqual(f.chats.map(c => [c.id, c.model]), [['nim', custom], ['nim', fallback]]);
    if (newer === 'during rescue') await verified(f);
    f.chats[1].ok({ text: 'rescued' });
    assert.equal((await send).model, fallback);
    await checkText(f, newer === 'none' ? fallback : custom);
  });
}

test('failed rescue revokes proof even without a winner or a config write', async () => {
  const f = fixture();
  await loadCatalogue(f, omitted);
  await verified(f);
  const failed = assert.rejects(message(f), /missing/);
  f.chats[0].fail(missing);
  await tick();
  f.lists[1].ok(omitted);
  await tick();
  f.chats[1].fail(missing);
  await failed;
  assert.deepEqual(f.chats.map(c => c.id), ['nim', 'nim']);
  await loadCatalogue(f, modelList('alternative'));
  await checkText(f, 'alternative');
});

test('late missing reply cannot rescue an omitted pin on a different endpoint', async () => {
  const f = fixture();
  await loadCatalogue(f, omitted);
  await verified(f);
  const failed = assert.rejects(message(f), /missing/);
  f.chats[0].fail(missing);
  await tick();
  f.ai.save({ baseUrl: 'https://other.invalid' });
  await loadCatalogue(f, omitted);
  f.lists[1].ok(omitted);
  await failed;
  assert.equal(f.chats.length, 1);
  await checkText(f, fallback);
});

test('delayed retry cannot reuse proof after endpoint A-B-A', async () => {
  const f = fixture();
  await loadCatalogue(f, omitted);
  await verified(f);
  const failed = assert.rejects(message(f), /selection changed/);
  f.chats[0].fail(Object.assign(Error('busy'), { retryable: true }));
  await tick();
  f.ai.save({ baseUrl: 'https://other.invalid' });
  f.ai.save({ baseUrl: '' });
  f.timers.at(-1)();
  await failed;
  assert.equal(f.chats.length, 1);
});

test('memory rescue after a listed model miss cannot revive it on later omission', async () => {
  const f = fixture();
  await loadCatalogue(f, modelList(custom, fallback));
  await verified(f);
  const memory = f.ai.extractMemory([], 'hello', []);
  assert.equal(f.chats[0].model, custom);
  f.chats[0].fail(missing);
  await tick();
  f.lists[1].ok(omitted);
  await tick();
  assert.equal(f.chats[1].model, fallback);
  f.chats[1].ok({ text: 'NONE' });
  await memory;
  await checkText(f, fallback);
});

test('a refused save or a copied verdict cannot mint proof', async () => {
  const f = fixture();
  f.ai.setModel(custom);
  await loadCatalogue(f, omitted);
  const pick = f.pick(1, custom);
  f.storage.fail = true;
  f.tests[0].ok(true);
  assert.equal((await pick).ok, false);
  f.storage.fail = false;
  await checkText(f, fallback);
  const owner = f.ai.beginModelPick(custom);
  const probe = f.ai.verifyModel(custom, owner);
  f.tests[1].ok(true);
  f.ai.acceptVerification(owner, custom, { ...await probe });
  await checkText(f, fallback);
});

test('explicit missing repick releases the omitted pin without a warm request', async () => {
  const f = fixture();
  await loadCatalogue(f, omitted);
  await verified(f);
  const repick = f.pick(1, custom);
  f.tests[1].fail(missing);
  assert.equal((await repick).ok, false);
  assert.equal(f.pin(), '');
  assert.equal(f.chats.length, 0);
  await checkText(f, fallback);
});

test('a newer accepted ID replaces the old proof even if an old chat succeeds later', async () => {
  const f = fixture();
  await loadCatalogue(f, omitted);
  await verified(f);
  const old = message(f);
  assert.equal(f.chats[0].model, custom);
  await verified(f, 'another-text');
  f.chats[0].ok({ text: 'late' });
  await old;
  await checkText(f, 'another-text');
});

const imageInput = [{ url: 'data:image/png;base64,AA==' }];
for (const outcome of ['success', 'failure', 'cancel', 'rescue', 'repick', 'endpoint ABA']) {
  test('temporary vision route keeps text selection isolated: ' + outcome, async () => {
    const f = fixture();
    await loadCatalogue(f, omitted);
    await verified(f);
    await checkText(f, custom);
    const writes = f.writes.length;
    const send = message(f, imageInput);
    const image = f.chats.at(-1);
    assert.equal(image.model, fallback);
    assert.equal(f.writes.length, writes);
    assert.equal(f.ai.status().model, custom);
    let expected = custom;
    if (outcome === 'cancel') {
      f.ai.cancel('ordinary');
      image.fail(Object.assign(Error('cancelled'), { name: 'AbortError' }));
      assert.equal((await send).cancelled, true);
    } else if (outcome === 'failure') {
      image.fail(Error('image failed'));
      await assert.rejects(send, /image failed/);
    } else if (outcome === 'success') {
      image.ok({ text: 'image' });
      assert.equal((await send).model, fallback);
    } else {
      image.fail(missing);
      await tick();
      const list = modelList('vision-alt');
      list.models[0].vision = true;
      f.lists.at(-1).ok(list);
      await tick();
      const rescue = f.chats.at(-1);
      assert.equal(rescue.model, 'vision-alt');
      if (outcome === 'repick') {
        expected = 'new-text';
        await verified(f, expected);
      }
      if (outcome === 'endpoint ABA') {
        f.ai.save({ baseUrl: 'https://other.invalid' });
        f.ai.save({ baseUrl: '' });
        await loadCatalogue(f, omitted);
        expected = fallback;
      }
      const count = f.writes.length;
      rescue.ok({ text: 'image' });
      assert.equal((await send).model, 'vision-alt');
      assert.equal(f.writes.length, count);
    }
    assert.equal(f.pin(), outcome === 'repick' ? expected : custom);
    await checkText(f, expected);
  });
}

test('unverified legacy vision substitution still saves its model', async () => {
  const f = fixture();
  await loadCatalogue(f, omitted);
  f.ai.setModel(custom);
  const writes = f.writes.length;
  const send = message(f, imageInput);
  assert.equal(f.chats[0].model, fallback);
  assert.equal(f.writes.length, writes + 1);
  f.chats[0].ok({ text: 'image' });
  await send;
  assert.equal(f.ai.status().providers.find(p => p.active).model, fallback);
});

test('known empty catalogue keeps verified text available without automatic requests', async () => {
  const f = fixture();
  await verified(f);
  await loadCatalogue(f, modelList());
  await checkText(f, custom);
  const connect = f.ai.test();
  const denied = assert.rejects(connect, /No models to try/);
  assert.equal(f.tests.length, 1);
  await denied;
  assert.equal((await f.ai.prewarm(true)).warmed, false);
  await assert.rejects(f.ai.extractMemory([], 'hello', []), /No models to try/);
  assert.equal(f.chats.length, 1);
  assert.equal(f.lists.length, 1);
  await checkText(f, custom);
  await loadCatalogue(f, omitted);
  const warm = f.ai.prewarm(true);
  assert.equal(f.chats.at(-1).model, fallback);
  f.chats.at(-1).ok({ text: 'warm' });
  await warm;
  await checkText(f, custom);
});

test('no catalogue yet retains saved-model behavior and Connect fetches before deciding', async () => {
  const f = fixture();
  await verified(f);
  assert.equal(f.ai.status().modelsLoaded, false);
  const memory = f.ai.extractMemory([], 'hello', []);
  assert.equal(f.chats[0].model, custom);
  f.chats[0].ok({ text: 'NONE' });
  await memory;
  const connect = f.ai.test();
  assert.equal(f.tests.length, 1);
  f.lists[0].ok(omitted);
  await tick();
  assert.equal(f.tests[1].model, fallback);
  f.tests[1].ok(true);
  await connect;
  await checkText(f, custom);
});

for (const kind of ['warning', 'restart']) {
  test('empty catalogue preserves legacy automatic behavior after ' + kind, async () => {
    let f = fixture();
    await verified(f);
    if (kind === 'restart') f = f.restart();
    await loadCatalogue(f, modelList());
    if (kind === 'warning') {
      const pick = f.pick(1, custom);
      f.tests.at(-1).fail(warning);
      assert.ok((await pick).warning);
      assert.equal(f.chats[0].model, custom);
      f.chats[0].ok({ text: 'warm' });
    }
    const connect = f.ai.test();
    assert.equal(f.tests.at(-1).model, custom);
    f.tests.at(-1).ok(true);
    await connect;
  });
}

for (const change of ['repick', 'account ABA']) {
  test('Connect and prewarm abandon stale shared catalogue after ' + change, async () => {
    const f = fixture();
    await verified(f);
    const connect = assert.rejects(f.ai.test(), /selection changed/);
    const warm = f.ai.prewarm(true);
    assert.equal(f.lists.length, 1);
    if (change === 'repick') await verified(f, 'replacement-text');
    else {
      f.ai.save({ key: 'different' });
      f.ai.save({ key: 'synthetic' });
    }
    const probes = f.tests.length;
    f.lists[0].ok(modelList());
    await connect;
    assert.equal((await warm).warmed, false);
    assert.equal(f.tests.length, probes);
    assert.equal(f.chats.length, 0);
    if (change === 'repick') await checkText(f, 'replacement-text');
  });
}

test('vision notes cannot continue under a replacement connection', async () => {
  const f = fixture();
  await loadCatalogue(f, omitted);
  await verified(f);
  const failed = assert.rejects(message(f, [...imageInput, ...imageInput]), /selection changed/);
  assert.equal(f.chats[0].model, fallback);
  f.ai.save({ baseUrl: 'https://other.invalid' });
  f.chats[0].ok({ text: 'note' });
  await failed;
  assert.equal(f.chats.length, 1);
});

// Explicit callers use their original plans. A probe grants no extra
// capability and background eligibility does not control a user request.
for (const state of ['empty', 'listed default', 'unloaded', 'failed fetch', 'warning']) {
  async function selection() {
    const f = fixture();
    if (state === 'failed fetch') {
      const fetch = f.ai.refreshModels();
      f.lists[0].fail(warning);
      await assert.rejects(fetch, /temporarily unavailable/);
    } else if (state !== 'unloaded') {
      await loadCatalogue(f, state === 'listed default' ? omitted : modelList());
    }
    if (state === 'warning') {
      const pick = f.pick(1, custom);
      f.tests[0].fail(warning);
      assert.ok((await pick).warning);
      f.chats[0].ok({ text: 'warm' });
      await tick();
    } else await verified(f);
    return f;
  }
  const expected = state === 'listed default' ? fallback : custom;

  test('explicit parity: marked quiz score with ' + state, async () => {
    const f = await selection();
    const n = f.chats.length;
    const grade = f.ai.gradeShort({ question: '2 + 2', answer: '4', expected: '4' });
    f.chats[n]?.ok({ text: '{"verdict":"correct","score":1,"feedback":"Correct"}' });
    const result = await grade;
    assert.equal(f.chats.length, n + 1);
    assert.equal(f.chats[n].model, expected);
    assert.equal(result.verdict, 'correct');
    assert.equal(result.score, 1);
  });

  test('explicit parity: confirmed native task list with ' + state, async () => {
    const f = await selection();
    const natural = local('./dexi-natural-request');
    const skills = local('./ai-skills');
    const text = 'Which to-dos are still outstanding?';
    const events = [];
    const n = f.chats.length;
    const request = natural.handleNaturalRequest({
      text, live: () => true,
      resolve: (typed, names) => f.ai.proposeNative(
        natural.toolRequest(typed, names, skills.toolDefinitions()), new AbortController().signal),
      confirm: async proposal => { events.push('confirm ' + proposal.name); return true; },
      tasks: action => { events.push(action); return []; },
    });
    f.chats[n]?.ok({ toolCalls: [{ name: 'manage_tasks', input: { action: 'list' } }] });
    const result = await request;
    assert.equal(f.chats.length, n + 1);
    assert.equal(f.chats[n].model, expected);
    assert.deepEqual(events, ['confirm manage_tasks', 'list']);
    assert.equal(result.text, 'You have no open tasks.');
  });
}
