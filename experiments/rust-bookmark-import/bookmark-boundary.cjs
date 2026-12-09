'use strict';
// Trusted test-worker decoder. The original app never imports this file.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');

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
    const name = kind === FOLDER ? 'h3' : 'a';
    const openAt = attrsAt - name.length - 1;
    assert.ok(openAt >= 0 && input[openAt] === '<');
    const opening = tagAt(input, openAt);
    assert.ok(opening && !opening.closing && opening.name === name && opening.attrsAt === attrsAt &&
      opening.attrsEnd === attrsEnd && opening.end === open);
    const closing = tagAt(input, close);
    assert.ok(closing && closing.closing && closing.name === name);
    if (kind === FOLDER) {
      const emitting = tagAt(input, emit);
      assert.ok(emitting && !emitting.closing && emitting.name === 'dl');
    }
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
module.exports = {
  parseBookmarkFile, BOOKMARK_FILE_LIMIT, TARGET_BLOB, HEADER, RECORD, SPAN,
  MAX_OUTPUT, MAX_RECORDS, MAX_SPANS, NONE, FOLDER, LINK, MAGIC, inspect, selectPacket, stockTagOracle: { tagAt, rawNames, rawEnds },
};
