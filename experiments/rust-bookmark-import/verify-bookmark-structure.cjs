'use strict';
// Independent synthetic fixture harness. No browser registration, file
// picker, real bookmarks or saved profile; all inputs below are literals.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const { spawnSync } = require('node:child_process');

const TARGET_BLOB = '6f67b45451271a95b9b8051aaf0ff1589a1380fd';
const STOCK = path.resolve(__dirname, '../../code/code/src/main/bookmark-html.js');
const canonical = fs.readFileSync(STOCK, 'utf8').replace(/\r\n/g, '\n');
const canonicalBytes = Buffer.from(canonical, 'utf8');
const gitBlob = createHash('sha1').update('blob ' + canonicalBytes.length + '\0').update(canonicalBytes).digest('hex');
assert.equal(gitBlob, TARGET_BLOB, 'stock parser source changed; requalify the exact experiment');
const { parseBookmarkFile, BOOKMARK_FILE_LIMIT } = require(STOCK);
const boundary = canonical.indexOf('function parseBookmarkFile(');
assert.ok(boundary > 0);
// Evaluate shipped *source*, never bookmark text. This keeps private JS
// helpers byte-identical without changing any shipping module/export.
const { attributes, decode, MAX_NAME, RAW_LINK_LIMIT, tagAt, rawNames, rawEnds } = new Function('require',
  canonical.slice(0, boundary) + '\nreturn { attributes, decode, MAX_NAME, RAW_LINK_LIMIT, tagAt, rawNames, rawEnds };')(createRequire(STOCK));

const stockTagOracle = { tagAt, rawNames, rawEnds };

const HEADER = 32, RECORD = 36, SPAN = 8;
const MAX_RECORDS = 177_004, MAX_SPANS = 700_000, MAX_FOLDERS = 2_004;
const MAX_OUTPUT = 12 * 1024 * 1024, MAX_TEXT = 16_384;
const MAGIC = 0x53425844, NONE = 0xffff_ffff, FOLDER = 1, LINK = 2;

function inspect(input, packet) {
  assert.ok(Buffer.isBuffer(packet) && packet.length >= HEADER && packet.length <= MAX_OUTPUT);
  const read = offset => packet.readUInt32LE(offset);
  assert.equal(read(0), MAGIC);
  assert.equal(read(4), 1);
  assert.equal(read(8), 0);
  assert.equal(read(12), input.length);
  const records = read(16), spans = read(20), folders = read(24);
  assert.equal(read(28), 0);
  assert.ok(records <= MAX_RECORDS && spans <= MAX_SPANS && folders <= MAX_FOLDERS);
  assert.equal(packet.length, HEADER + records * RECORD + spans * SPAN);
  const spanBase = HEADER + records * RECORD;
  let nextSpan = 0, seenFolders = 0, priorEmit = -1;
  const foldersResult = [], linksResult = [];
  for (let i = 0; i < records; i++) {
    const offsets = HEADER + i * RECORD;
    const [kind, attrsAt, attrsEnd, first, count, parent, open, close, emit] =
      Array.from({ length: 9 }, (_, j) => read(offsets + j * 4));
    assert.ok(kind === FOLDER || kind === LINK);
    assert.ok((parent === NONE || parent < seenFolders) && attrsAt <= attrsEnd && attrsEnd + 1 === open);
    assert.ok(open <= close && close <= emit && emit < input.length && emit > priorEmit);
    assert.ok(input[attrsEnd] === '>' && input[close] === '<' && input[emit] === '<');
    assert.equal(kind === FOLDER, close < emit);
    priorEmit = emit;
    assert.equal(first, nextSpan);
    assert.ok(count <= spans - first);
    const parts = [];
    let units = 0, end = open - 1;
    for (let j = first; j < first + count; j++) {
      const start = read(spanBase + SPAN * j), len = read(spanBase + SPAN * j + 4);
      assert.ok(len > 0 && start > end && start + len <= close);
      end = start + len;
      units += len;
      assert.ok(units <= MAX_TEXT);
      parts.push(input.slice(start, end));
    }
    nextSpan += count;
    const attr = attributes(input, { attrsAt, attrsEnd });
    const label = decode(parts.join('')).trim();
    const owner = parent === NONE ? null : parent;
    if (kind === FOLDER) {
      const root = /^true$/i.test(attr.get('personal_toolbar_folder') || '') ? 'bar'
        : /^true$/i.test(attr.get('unfiled_bookmarks_folder') || '') ? 'other' : null;
      const name = label.replace(/[\u0000-\u001f\u007f]+/g, ' ').normalize('NFC').trim().slice(0, MAX_NAME) || 'Folder';
      foldersResult.push({ name, root, parent: owner });
      seenFolders++;
    } else if (attr.get('href')) {
      // Do not consider provisional anchors without decoded nonblank href.
      linksResult.push({ href: attr.get('href'), title: label.slice(0, 500), parent: owner });
    }
  }
  assert.equal(nextSpan, spans);
  assert.equal(seenFolders, folders);
  if (linksResult.length > RAW_LINK_LIMIT) return null;
  const top = foldersResult.filter(f => f.parent === null);
  if (top.length === 2 && !top.some(f => f.root) && !linksResult.some(b => b.parent === null) &&
      top[0].name === 'Bookmarks bar' && top[1].name === 'Other bookmarks') {
    top[0].root = 'bar';
    top[1].root = 'other';
  }
  return { folders: foldersResult, links: linksResult };
}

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


function selectPacket(input, obtain, onFallback = parseBookmarkFile) {
  const fallback = route => ({ route, result: onFallback(input) });
  if (typeof input !== 'string' || Buffer.byteLength(input) > BOOKMARK_FILE_LIMIT) return fallback('input');
  let packet;
  try { packet = obtain(input); }
  catch { return fallback('transport'); }
  if (Buffer.isBuffer(packet) && !packet.length) return fallback('scanner');
  let result;
  try { result = inspect(input, packet); }
  catch { return fallback('packet'); }
  // A validated packet may finalize to stock's null raw-link overflow.
  return { route: 'rust', result };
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
  return { corrupt: 20, routes: 5 };
}
const negatives = syntheticPacketControls();
const [binary, receiptPath] = process.argv.slice(2);
assert.ok(binary, 'use: node verify-bookmark-structure.cjs [--source-only | executable [receipt.json]]');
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
      const finding = selectPacket(f.input, original => nativePacket(binary, original));
      assert.deepEqual(finding.result, reference, `${f.name}: output differs from exact stock`);
      assert.equal(finding.route, f.fallback || 'rust', `${f.name}: wrong route (including native process failure/invalid bytes)`);
      counts[finding.route]++;
    }
  } catch (error) {
    error.message = f.name + ': ' + error.message;
    throw error;
  }
}
const receipt = { schema: 1, platform: process.platform, node: process.version, stockGitBlob: gitBlob, ...counts,
  grammarCases: 256, adversarialGrammarFallbackCases: requiredFallback.size,
  expectedRoutes: { rust: scenarios.filter(f => !f.fallback).length, scanner: scenarios.filter(f => f.fallback === 'scanner').length, input: scenarios.filter(f => f.fallback === 'input').length },
  malformedPacketControls: negatives.corrupt, fallbackRoutingControls: negatives.routes, scope: binary === '--source-only'
    ? 'stock-source and packet reader controls only; Rust not executed'
    : 'synthetic standalone native structure + exact stock materializer only; not Wasm, a packaged browser or performance' };
if (binary !== '--source-only') receipt.binarySha256 = createHash('sha256').update(fs.readFileSync(binary)).digest('hex');
const json = JSON.stringify(receipt, null, 2) + '\n';
if (receiptPath) fs.writeFileSync(receiptPath, json);
process.stdout.write(json);
