'use strict';
const { test } = require('node:test');
const { deepEqual, equal } = require('node:assert/strict');
const { BRAND, releaseIdentity } = require('../../code/src/main/branding');

test('S1.0.0, S1.0.1 and S1.0.2 reflect the installed numeric version, not a constant label', () => {
  for (const [version, label] of [['1.0.0','S1.0.0'],['1.0.1','S1.0.1'],['1.0.2','S1.0.2']]) {
    deepEqual(releaseIdentity(version, '136.0.1.11'), { name:'Dexerion '+label, version, chromium:'136.0.1.11' });
  }
  equal(BRAND.name, 'Dexerion', 'preserves native app/profile identity');
});
test('bad, packed-version-like, and missing metadata cannot impersonate a stable version', () => {
  for (const value of [null, undefined, 100, 'S1', 'S1.0.0', '1.0.01', '1.0.1-beta.3', '1.0.0\nname']) {
    deepEqual(releaseIdentity(value, 'not chrome'), {name:'Dexerion', version:null, chromium:null});
  }
});
