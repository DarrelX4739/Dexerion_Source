'use strict';

const assert = require('node:assert/strict');
const { mkdtempSync, writeFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { pathToFileURL } = require('node:url');
const { findLaunchUrls, secondInstanceUrls } = require('../../code/src/main/defaultbrowser');

test('desktop activation accepts multiple web and file URLs, but not arbitrary schemes or flags', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dexerion-launch-args-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'a page #1.html');
  writeFileSync(file, 'local fixture');
  assert.deepEqual(findLaunchUrls([
    'dexerion', '--user-data-dir=somewhere', 'http://', 'javascript:alert(0)',
    'https://example.com/?x=a%20b&y=2', 'http://localhost:8000/next',
    file, 'file:///already-encoded.htm', path.join(dir, 'missing.htm'),
  ]), ['https://example.com/?x=a%20b&y=2', 'http://localhost:8000/next',
    pathToFileURL(file).href, 'file:///already-encoded.htm']);
});

test('bulk inputs have a startup budget', () => {
  const args = Array.from({ length: 200 }, (_, i) => 'https://example.com/' + i);
  assert.deepEqual(findLaunchUrls(['dexerion', ...args]), args.slice(0, 100));
});

test('the forwarded targets keep order when Electron reorders argv, without opening unsafe schemes', () => {
  const first='https://first.example/path?src=windows&x=a%20b';
  const next='file:///already-encoded.xhtml';
  assert.deepEqual(
    secondInstanceUrls(['dexerion','https://should-not-be-duplicated.example/',first], '', {
      launchUrls:[first,{},'dexerion://settings','javascript:alert(0)','http://',next],
    }),
    [first,next],
  );
  assert.deepEqual(secondInstanceUrls(['dexerion',first], null, {launchUrls:['dexerion://settings']}),[first]);
  assert.deepEqual(secondInstanceUrls(['dexerion'], null, {launchUrls: {unexpected: true}}), []);
});

test('Open With resolves a relative XHTML filename against the invoking directory', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dexerion-launch-cwd-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = 'new tab # ü.xhtml';
  writeFileSync(path.join(dir,file), '<?xml version="1.0"?>');
  assert.deepEqual(secondInstanceUrls(['dexerion',file,'missing.xhtml'],dir),[pathToFileURL(path.join(dir,file)).href]);
});
