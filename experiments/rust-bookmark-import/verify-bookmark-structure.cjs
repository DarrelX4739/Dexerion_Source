'use strict';
// Independent synthetic fixture harness. No browser registration, file
// picker, real bookmarks or saved profile; all inputs below are literals.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');

const {
  BOOKMARK_FILE_LIMIT, TARGET_BLOB, HEADER, RECORD, SPAN, MAX_OUTPUT, MAX_RECORDS,
  NONE, LINK, MAGIC, parseBookmarkFile, inspect, selectPacket, stockTagOracle,
} = require('./bookmark-boundary.cjs');

function any(body) { return 'https://fixture.invalid/' + body; }
function anchor(name, label = name) { return '<A HREF="' + any(name) + '">' + label + '</A>'; }
const wrap = (label, contents = '') => '<H3>' + label + '</H3><DL>' + contents + '</DL>';
const oldWrap = wrap('Bookmarks bar', anchor('inside')) + wrap('Other bookmarks');
const protectedRaw = name => '<' + name + '>' + anchor('no') + '</' + name + 'x>' + anchor('no2');
const scenarios = [
  { name: 'valid-empty', input: '', expect: { folders: [], links: [] } },
  { name: 'wrappers', input: oldWrap, roots: ['bar', 'other'] },
  { name: 'root-ftp-stops-implicit-wrappers', input: oldWrap + '<a href=ftp://fixture.invalid/>file</a>', roots: [null, null] },
  { name: 'decoded-blank-root-does-not-stop-wrappers', input: oldWrap + '<a HREF="&nbsp;">skip</a>', roots: ['bar', 'other'] },
  { name: 'marker-kelvin-first-duplicate', input: "<h3 UNFILED_BOOKMARKS_FOLDER='TrUe' unfiled_bookmarks_folder='false'> J̇\0\u0001 K </h3><dl></dl>",
    expect: { folders: [{ name: 'J̇  K', parent: null, root: 'other' }], links: [] } },
  { name: 'quote-and-span-join', input: "<a HREF='https://fixture.invalid/1>2'>  E&#x<!-- gap -->301; &<b>amp</b>; a<2  </a>", titles: ['E\u0301 & a<2'] },
  { name: 'inherited-and-empty-folder', input: '<DL>' + wrap('Folder', '<DL>' + anchor('nested') + '</DL>' + wrap('Empty')) + '</DL>', parents: [0] },
  { name: 'capture-replaced-dangling-plaintext', input: '<A href=x>unclosed<H3>lost</H3><DT><DL>' + anchor('kept') + '</DL><plaintext>' + anchor('no'), titles: ['kept'] },
  { name: 'raw-nbsp-mixed-case', input: protectedRaw('script') + '</sCrIpT\u00a0>' + anchor('visible'), titles: ['visible'] },
  { name: 'raw-bom-vt', input: '<STYLE>' + anchor('ignored') + '</style\uFEFF>' + protectedRaw('xmp') + '</XMP\u000b>' + anchor('visible'), titles: ['visible'] },
  { name: 'raw-not-nel-or-mvs', input: '<style></style\u0085>' + anchor('no') + '</STYLE\u180e>' + anchor('no2'), titles: [] },
  { name: 'inert-closing-only-matching-top', input: '<a href=x>A<template><svg></template>B</svg>C</template>D</a>', titles: ['AD'] },
  { name: 'malformed-tag-and-dangling-comment', input: '<a href=x>before < 3 and <!fake x> after</a><!--' + anchor('no'), titles: ['before < 3 and  after'] },
  { name: 'explicit-nonascii-tag-fallback', input: anchor('previous') + '<DŁ>' + anchor('later'), fallback: 'scanner', titles: ['previous', 'later'] },
  { name: 'long-pseudo-tag-skips-quoting', input: '<a href=x>L<x' + 'y'.repeat(35) + "ö name='>'>R</a>", titles: ['LR'] },
  { name: 'first-href-wins', input: "<a href href='https://fixture.invalid/ignored'>Blank</a><a HREF='https://fixture.invalid/left' href='https://fixture.invalid/right'>Left</a>", titles: ['Left'] },
  { name: 'attribute-character-cap', input: '<a href=x ' + 'a'.repeat(32769) + '>skip</a>' + anchor('ok'), titles: ['ok'] },
  { name: 'label-slice-invalid-utf16', input: '<a href=x>' + 'a'.repeat(499) + '🚀z</a>', titles: ['a'.repeat(499) + '\ud83d'] },
  { name: 'inert-depth-declines', input: '<SVG>'.repeat(25), expect: null, fallback: 'scanner' },
  { name: 'list-depth-declines', input: '<DL>'.repeat(29), expect: null, fallback: 'scanner' },
  { name: 'folder-count-declines', input: wrap('x').repeat(2005), expect: null, fallback: 'scanner' },
  { name: 'terminal-text-is-token', input: '<br>'.repeat(350000) + 'text', expect: null, fallback: 'scanner' },
  { name: 'input-byte-cap', input: '界'.repeat(Math.ceil(BOOKMARK_FILE_LIMIT / 3)), expect: null, fallback: 'input' },
  { name: 'provisional-count-does-not-use-raw-limit', input: '<a>x</a>'.repeat(50001) + anchor('kept'), titles: ['kept'] },
  { name: 'raw-count-exceeded-materializer', input: '<a href=raw>x</a>'.repeat(50001), expect: null },
  { name: 'raw-count-max', input: '<a href=raw>x</a>'.repeat(50000) + '<a href="&nbsp;">skip</a>', links: 50000 },
  { name: 'inert-depth-at-cap', input: '<template>'.repeat(24), expect: { folders: [], links: [] } },
  { name: 'list-depth-at-cap', input: '<DL>'.repeat(28), expect: { folders: [], links: [] } },
  { name: 'folders-at-cap', input: wrap('x').repeat(2004), folders: 2004 },
  { name: 'recoverable-steps-at-cap', input: '<'.repeat(350000), expect: { folders: [], links: [] } },
  { name: 'large-comment-is-one-step', input: '<!--' + '<'.repeat(350001) + '-->' + anchor('yes'), titles: ['yes'] },
  { name: 'capped-text-cut-before-decode', input: '<a href=x>' + ' '.repeat(16381) + '&amp;</a>', titles: ['&am'] },
  { name: 'unicode-and-controls-folder-name', input: wrap('Cafe&#769;\u0001 Shelf') + wrap('CAFÉ SHELF') + wrap('&#1;\u0002'),
    names: ['Café  Shelf', 'CAFÉ SHELF', 'Folder'] },
  { name: 'astral-folder-title-limit', input: wrap('v'.repeat(119) + '🚀'),
    names: ['v'.repeat(119) + '\ud83d'] },
  { name: 'attribute-cap-exact', input: '<a' + ' href=x ' + ' '.repeat(32760) + '>yes</a>', titles: ['yes'] },
  { name: 'replacement-utf8-reencoded-size-at-cap', input: 'é'.repeat(BOOKMARK_FILE_LIMIT / 2), expect: { folders: [], links: [] } },
  { name: 'malformed-native-decode-input', input: '<a href=x>' + Buffer.from([0xff, 0xe2, 0x82, 0x41]).toString('utf8') + '</a>',
    titles: ['��A'] },
  { name: 'unclosed-quoted-tag-eats-eof', input: anchor('yes') + "<a href='x> " + anchor('no'), titles: ['yes'] },
  { name: 'reversed-wrappers-are-ordinary-roots', input: wrap('Other bookmarks') + wrap('Bookmarks bar'), roots: [null, null] },
];
let prng = 0x783345a1;
const random = limit => {
  prng = (Math.imul(prng, 1664525) + 1013904223) >>> 0;
  return prng % limit;
};
const lexemes = ['<a hrEF=x>', '</a>', '<H3>', '</h3>', '<DL>', '</DL>', '<DT>', '</DT>',
  "<A HrEF='x>/' HREF='dup'>", '🚀&#38;', '&nb<!-- split -->sp;', '\ud800', 'A\0B', '< 2',
  '<script>', '</script\u00a0>', '<svg>', '<template>', '</svg>', '</template>', '<p>', '</p>',
  '<object/>', '</object>', '<!-- a -->', '<a', '\t \r\n', '<p title="x>y">'];
// Independently classify unsupported original inputs using the exact stock
// lexer/raw closing routine, before any native/WasM actor is started.
function shortNonAsciiTag(input, { tagAt, rawNames, rawEnds }) {
  let cursor = 0;
  while (cursor < input.length) {
    const at = input.indexOf('<', cursor);
    if (at < 0) break;
    if (input.startsWith('<!--', at)) {
      const end = input.indexOf('-->', at + 4);
      cursor = end < 0 ? input.length : end + 3;
      continue;
    }
    const tag = tagAt(input, at);
    if (!tag) { cursor = at + 1; continue; }
    cursor = tag.end;
    const spelling = input.slice(at + 1 + Number(tag.closing), tag.attrsAt);
    if (tag.attrsEnd < input.length && spelling.length <= 32 && /[^\u0000-\u007f]/u.test(spelling)) return true;
    if (!tag.closing && tag.name === 'plaintext') break;
    if (!tag.closing && rawNames.has(tag.name)) {
      const ending = rawEnds.get(tag.name);
      ending.lastIndex = cursor;
      const found = ending.exec(input);
      cursor = found ? tagAt(input, found.index).end : input.length;
    }
  }
  return false;
}
const requiredFallback = new Set([0,5,7,11,15,16,18,19,20,21,23,24,25,28,29,30,32,33,35,36,37,40,42,
  43,45,48,49,50,52,53,54,56,58,60,61,62,68,69,71,73,76,78,79,81,85,88,90,94,98,
  105,109,110,112,113,114,115,116,117,118,119,121,123,124,125,127]);
const conservative = lexemes.map(s => s === '</script\u00a0>' ? '</script>' : s === '<a' ? '<a >' : s);
for (const [prefix, alphabet] of [['grammar-', lexemes], ['grammar-supported-', conservative]]) {
  prng = 0x783345a1;
  for (let i = 0; i < 128; i++) {
    let input = '';
    const length = 10 + random(55);
    for (let j = 0; j < length; j++) input += alphabet[random(alphabet.length)];
    const declared = prefix === 'grammar-' && requiredFallback.has(i);
    const name = prefix + i;
    assert.equal(shortNonAsciiTag(input, stockTagOracle), declared, name + ': independent fallback classification');
    scenarios.push({ name, input, fallback: declared ? 'scanner' : undefined });
  }
}


function nativePacket(binary, input) {
  const output = spawnSync(binary, [], { input: Buffer.from(input, 'utf16le'), maxBuffer: MAX_OUTPUT + 512, timeout: 10_000 });
  if (output.error) throw output.error;
  assert.equal(output.status, 0, 'standalone scanner exited unexpectedly');
  assert.equal(output.stderr.length, 0, 'standalone scanner wrote unintended diagnostics');
  return output.stdout;
}

function syntheticPacketControls() {
  const input = '<a href=x>L</a>';
  const packet = Buffer.alloc(HEADER + RECORD + SPAN);
  [MAGIC, 1, 0, input.length, 1, 1, 0, 0, LINK, 2, 9, 0, 1, NONE, 10, 11, 11, 10, 1]
    .forEach((v, i) => packet.writeUInt32LE(v, 4 * i));
  assert.deepEqual(inspect(input, packet), parseBookmarkFile(input));
  for (const [at, replacement] of [[0, 0], [4, 2], [8, 1], [12, 0], [16, MAX_RECORDS + 1],
    [20, 0], [24, 1], [28, 1], [32, 77], [36, 18], [40, 18], [44, 1], [48, 2], [52, 0],
    [56, 0], [60, 10], [64, 15], [68, 9], [72, 0]]) {
    const bad = Buffer.from(packet);
    bad.writeUInt32LE(replacement, at);
    assert.throws(() => inspect(input, bad), assert.AssertionError);
  }
  assert.throws(() => inspect(input, packet.subarray(0, packet.length - 1)), assert.AssertionError);
  const checkFallback = (makePacket, route, raw = input) => {
    let calls = 0;
    const selected = selectPacket(raw, makePacket, unchanged => {
      assert.strictEqual(unchanged, raw);
      calls++;
      return parseBookmarkFile(unchanged);
    });
    assert.deepEqual(selected, { route, result: parseBookmarkFile(raw) });
    assert.equal(calls, 1);
  };
  checkFallback(() => Buffer.alloc(0), 'scanner');
  checkFallback(() => null, 'packet');
  checkFallback(() => packet.subarray(0, HEADER), 'packet');
  checkFallback(() => { throw new Error('synthetic failed transport'); }, 'transport');
  checkFallback(() => assert.fail('must not send an over-byte-limit payload'), 'input', scenarios.find(f => f.name === 'input-byte-cap').input);
  const valid = selectPacket(input, () => packet, () => assert.fail('valid packet cannot be counted as fallback'));
  assert.deepEqual(valid, { route: 'rust', result: parseBookmarkFile(input) });
  assert.throws(() => inspect(input.replace('<a', '<b'), packet), assert.AssertionError);
  assert.throws(() => inspect(input.replace('</a>', '</b>'), packet), assert.AssertionError);
  return { corrupt: 22, routes: 5 };
}
const negatives = syntheticPacketControls();
const [binary, payloadOrReceipt, expectedSha, wasmReceipt] = process.argv.slice(2);
assert.ok(binary, 'use: verify-bookmark-structure.cjs [--source-only | executable [receipt.json] | --wasm payload sha256 [receipt.json]]');
const wasm = binary === '--wasm'
  ? require('./bookmark-wasm-runtime.cjs').openRuntime(payloadOrReceipt, expectedSha)
  : null;
const receiptPath = wasm ? wasmReceipt : payloadOrReceipt;
const counts = { stock: 0, rust: 0, scanner: 0, input: 0 };
for (const f of scenarios) {
  try {
    const reference = parseBookmarkFile(f.input);
    counts.stock++;
    if (Object.hasOwn(f, 'expect')) assert.deepEqual(reference, f.expect);
    if (f.roots) assert.deepEqual(reference.folders.map(row => row.root), f.roots);
    if (f.titles) assert.deepEqual(reference.links.map(row => row.title), f.titles);
    if (f.parents) assert.deepEqual(reference.links.map(row => row.parent), f.parents);
    if (f.names) assert.deepEqual(reference.folders.map(row => row.name), f.names);
    if (f.links !== undefined) assert.equal(reference.links.length, f.links);
    if (f.folders !== undefined) assert.equal(reference.folders.length, f.folders);
    if (binary !== '--source-only') {
      const finding = wasm ? wasm.parse(f.input) : selectPacket(f.input, original => nativePacket(binary, original));
      assert.deepEqual(finding.result, reference, `${f.name}: output differs from exact stock`);
      assert.equal(finding.route, f.fallback || 'rust', `${f.name}: wrong route (including native process failure/invalid bytes)`);
      counts[finding.route]++;
    }
  } catch (error) {
    error.message = f.name + ': ' + error.message;
    throw error;
  }
}
const receipt = { schema: 1, platform: process.platform, node: process.version, stockGitBlob: TARGET_BLOB, ...counts,
  grammarCases: 256, adversarialGrammarFallbackCases: requiredFallback.size,
  expectedRoutes: { rust: scenarios.filter(f => !f.fallback).length, scanner: scenarios.filter(f => f.fallback === 'scanner').length, input: scenarios.filter(f => f.fallback === 'input').length },
  malformedPacketControls: negatives.corrupt, fallbackRoutingControls: negatives.routes, scope: binary === '--source-only'
    ? 'stock-source and packet reader controls only; Rust not executed'
    : wasm ? 'synthetic in-process Wasm and exact stock materializer only; no worker timing or browser'
      : 'synthetic standalone native structure + exact stock materializer only; not Wasm, a packaged browser or performance' };
if (wasm) {
  receipt.binarySha256 = wasm.digest;
  receipt.wasmLinearBytes = wasm.heapBytes();
} else if (binary !== '--source-only') {
  receipt.binarySha256 = createHash('sha256').update(fs.readFileSync(binary)).digest('hex');
}
const json = JSON.stringify(receipt, null, 2) + '\n';
if (receiptPath) fs.writeFileSync(receiptPath, json);
process.stdout.write(json);
