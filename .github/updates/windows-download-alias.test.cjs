'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { verifyWindowsDownloadAlias } = require('./windows-download-alias.cjs');

const digest = 'sha256:' + 'a'.repeat(64);
const size = 512;
const alias = 'Main_Exe_Dexerion.exe';
const canonical = 'Dexerion-Setup-Branded.exe';
const row = name => ({ name, digest, size, state: 'uploaded' });
test('canonical and legacy downloads can point to the same verified installer without altering other assets', () => {
  assert.doesNotThrow(() => verifyWindowsDownloadAlias([row(canonical), row(alias), row('dexerion-update.json')], digest, size));
});
test('refuse an absent, duplicate, incomplete, or changed legacy alias', () => {
  for (const list of [[row(canonical)], [row(alias), row(alias), row(canonical)],
    [row(alias)], [row(canonical), {...row(alias), state:'starter'}],
    [row(canonical), {...row(alias), digest:'sha256:' + 'b'.repeat(64)}],
    [row(canonical), {...row(alias), size:655}]] ) {
    assert.throws(() => verifyWindowsDownloadAlias(list, digest, size));
  }
});
