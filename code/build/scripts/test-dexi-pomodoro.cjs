'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { createPomodoro, createDexiPomodoro } = require('../../code/src/main/pomodoro');

function fixture(t) {
  let saves = 0;
  const profile = {
    data: { settings: { pomoWorkMin: 37, pomoBreakMin: 8, pomoBlocklist: ['example.test'], pomoSound: 'off' } },
    saveSoon() { saves++; },
  };
  const original = structuredClone(profile.data.settings);
  const changes = [];
  const timer = createPomodoro({ profile, onChange: (kind, state) => changes.push({ kind, state }) });
  const dexi = createDexiPomodoro(timer);
  t.after(() => { timer.reset(); assert.equal(saves, 0); assert.deepEqual(profile.data.settings, original); });
  return { dexi, timer, changes };
}

test('Dexi and the existing native timer control the same clock and native blocking', t => {
  const { dexi, timer, changes } = fixture(t);
  const meta = dexi('status');
  assert.deepEqual(Object.keys(meta.state), ['phase', 'running', 'remainMs', 'endsAt']);
  assert.equal(meta.state.phase, 'idle');
  assert.equal(changes.length, 0);
  const start = dexi('start', { minutes: 19 });
  assert.equal(start.ok, true);
  assert.equal(start.state.phase, 'work');
  assert.equal(start.state.remainMs, 19 * 60000);
  assert.equal(timer.state().endsAt, start.state.endsAt);
  assert.equal(timer.blocks('https://example.test'), true);
  assert.equal(changes.at(-1).state.running, true);
  // Pause via the native control; see it from Dexi.
  timer.pause();
  const paused = dexi('status');
  assert.equal(paused.state.running, false);
  assert.equal(paused.state.endsAt, 0);
  assert.equal(dexi('resume').ok, true);
  assert.equal(timer.state().running, true);
  assert.equal(dexi('skip').state.phase, 'break');
  assert.equal(timer.state().remainMs, 8 * 60000);
  assert.equal(timer.blocks('https://example.test'), false);
  assert.equal(dexi('resume').state.running, true);
  assert.equal(dexi('reset').state.phase, 'idle');
  assert.equal(timer.state().remainMs, 37 * 60000);
});

test('defaults use current native preferences; a one-off duration does not persist', t => {
  const { dexi, timer } = fixture(t);
  assert.equal(dexi('start').state.remainMs, 37 * 60000);
  dexi('reset');
  const startBreak = dexi('start', { phase: 'break', minutes: 16 });
  assert.equal(startBreak.state.phase, 'break');
  assert.equal(startBreak.state.remainMs, 16 * 60000);
  assert.equal(timer.state().breakMin, 8);
});

test('start never replaces a running or paused phase; repeated commands cannot toggle a phase inadvertently', t => {
  const { timer, dexi, changes } = fixture(t);
  assert.equal(dexi('resume').ok, false, 'must not start an idle session');
  assert.equal(dexi('pause').state.phase, 'idle');
  assert.equal(dexi('skip').state.phase, 'idle');
  assert.equal(changes.length, 0, 'idle no-ops should not broadcast transitions');
  const first = dexi('start', { phase: 'work', minutes: 14 }).state;
  assert.equal(dexi('start', { phase: 'break' }).ok, false);
  assert.deepEqual(dexi('resume').state, first, 'resume must not pause a running phase');
  dexi('pause');
  assert.equal(dexi('start').ok, false);
  assert.equal(timer.state().phase, 'work');
  assert.equal(timer.state().running, false);
  assert.equal(changes.length, 2, 'only the successful start and pause caused transitions');
});

test('rejects invalid duration and unsupported commands/settings, without mutating native state', t => {
  const { timer, dexi, changes } = fixture(t);
  for (const options of [null, [], '1', { phase:'lunch' }, { minutes:0 }, { minutes:-1 },
    { minutes:1.1 }, { minutes:Infinity }, { minutes:NaN }, { minutes:'5' }, { minutes:181 },
    { phase:'break', minutes:61 }, { workMs:1000 }, { blocklist:[] }, { workMin:50 }]) {
    assert.equal(dexi('start', options).ok, false);
  }
  assert.equal(dexi('configure', {}).ok, false);
  assert.equal(dexi('reset', { blocklist: [] }).ok, false);
  assert.equal(timer.state().phase, 'idle');
  assert.equal(changes.length, 0);
});
