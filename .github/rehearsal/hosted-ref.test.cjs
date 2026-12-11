'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { requireHostedRehearsal } = require('./hosted-ref.cjs');

const hosted = { CI: 'true', GITHUB_ACTIONS: 'true', GITHUB_REF: 'refs/heads/alpha' };
test('only the existing exact non-publishing hosted branch refs can run the rehearsal', () => {
  for (const branch of ['mock', 'S1', 'beta', 'alpha', 's1-github-update-rehearsal', 'release/public-readiness']) {
    assert.doesNotThrow(() => requireHostedRehearsal({ ...hosted, GITHUB_REF: 'refs/heads/' + branch }));
  }
  for (const ref of ['refs/heads/main', 'refs/heads/S-Release', 'refs/heads/beta-preview',
    'refs/heads/Beta', 'refs/heads/Alpha', 'refs/heads/alpha-preview', 'refs/tags/alpha', 'refs/tags/beta', 'refs/pull/22/merge', '', undefined]) {
    assert.throws(() => requireHostedRehearsal({ ...hosted, GITHUB_REF: ref }), /hosted/);
  }
  for (const env of [{ CI: 'false' }, { CI: undefined }, { GITHUB_ACTIONS: undefined }]) {
    assert.throws(() => requireHostedRehearsal({ ...hosted, ...env }), /hosted/);
  }
});

test('public review rehearsal is limited to pushes to the single approved branch and repository', () => {
  const env = { ...hosted, GITHUB_EVENT_NAME: 'push', GITHUB_REPOSITORY: 'DarrelX4739/Dexerion_Source',
    GITHUB_REF: 'refs/heads/review/dec07-native-qa' };
  assert.doesNotThrow(() => requireHostedRehearsal(env));
  for (const changed of [{ GITHUB_REF: 'refs/heads/review/unrelated' },
    { GITHUB_REF: 'refs/tags/review/dec07-native-qa' }, { GITHUB_EVENT_NAME: 'pull_request_target' },
    { GITHUB_EVENT_NAME: undefined }, { GITHUB_REPOSITORY: 'example/Dexerion_Source' },
    { GITHUB_REPOSITORY: undefined }, { GITHUB_ACTIONS: 'false' }, { CI: 'false' }]) {
    assert.throws(() => requireHostedRehearsal({ ...env, ...changed }), /hosted/);
  }
});

test('alpha rehearsal entrypoints create a disposable enrollment and preserve a synthetic profile; main creates neither', t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'dex-rehearsal-gate-'));
  t.after(() => fs.rmSync(temp, { force: true, recursive: true }));
  const keys = path.join(temp, 'fixture-keys');
  const profile = path.join(temp, 'profile');
  const run = (script, args, ref) => spawnSync(process.execPath, [path.join(__dirname, script), ...args], {
    encoding: 'utf8', timeout: 10000,
    env: { ...process.env, ...hosted, RUNNER_TEMP: temp, GITHUB_REF: ref },
  });
  for (const [script, args] of [['exercise-update.cjs', ['keygen', keys]],
    ['profile-fixture.cjs', ['seed', profile]]]) {
    const rejected = run(script, args, 'refs/heads/main');
    assert.equal(rejected.status, 1, rejected.stderr);
    assert.match(rejected.stderr, /Expected a hosted/);
    assert.equal(fs.existsSync(args[1]), false);
    const result = run(script, args, hosted.GITHUB_REF);
    assert.equal(result.status, 0, result.stderr);
  }
  assert(fs.statSync(path.join(keys, 'test-public.pem')).size > 0);
  const verified = run('profile-fixture.cjs', ['verify', profile], hosted.GITHUB_REF);
  assert.equal(verified.status, 0, verified.stderr);
  assert.match(verified.stdout, /survived/);
});
