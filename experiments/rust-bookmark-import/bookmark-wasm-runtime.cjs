'use strict';
// Synthetic local transport; no browser entry point or site-facing mechanism.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { MAX_OUTPUT, HEADER, parseBookmarkFile, selectPacket } = require('./bookmark-boundary.cjs');
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

function openRuntime(payload, expectedSha256) {
  assert.match(expectedSha256, /^[a-f0-9]{64}$/u, 'pass the exact trusted test-build digest');
  const bytes = fs.readFileSync(payload);
  assert.equal(digest(bytes), expectedSha256, 'test artifact does not match supplied digest');
  const module = new WebAssembly.Module(bytes);
  assert.deepEqual(WebAssembly.Module.imports(module), [], 'the scanner must not have any imports');
  const instance = new WebAssembly.Instance(module);
  const e = instance.exports;
  assert.ok(e.memory instanceof WebAssembly.Memory && e.memory.buffer instanceof ArrayBuffer);
  assert.equal(typeof e.dx_bookmark_reserve_index, 'function');
  assert.equal(typeof e.dx_bookmark_scan, 'function');
  assert.equal(typeof e.dx_bookmark_result, 'function');
  assert.equal(typeof e.dx_bookmark_clear, 'function');
  assert.equal(e.dx_bookmark_abi_version(), 1);
  let quarantined = false;

  function region(pointer, length) {
    // Every reserve/scan can grow memory. Never reuse a JS cached view.
    const buffer = e.memory.buffer;
    assert.ok(Number.isSafeInteger(length) && length > 0);
    assert.ok(Number.isSafeInteger(pointer) && pointer > 0 && pointer % 2 === 0);
    assert.ok(pointer + length <= buffer.byteLength && buffer instanceof ArrayBuffer);
    return Buffer.from(buffer, pointer, length);
  }
  function packet(input) {
    assert.equal(typeof input, 'string');
    const length = input.length;
    assert.ok(length <= 10 * 1024 * 1024);
    const address = e.dx_bookmark_reserve_index(length);
    if (length && !address) return Buffer.alloc(0);
    if (length) {
      const target = region(address, length * 2);
      assert.equal(target.write(input, 0, length * 2, 'utf16le'), length * 2, 'incomplete transfer');
    } else {
      assert.equal(address, 0);
    }
    const size = e.dx_bookmark_scan();
    if (size === 0) return Buffer.alloc(0);
    assert.ok(Number.isSafeInteger(size) && size >= HEADER && size <= MAX_OUTPUT, 'invalid output byte count');
    return region(e.dx_bookmark_result(), size);
  }
  return {
    bytes: bytes.length,
    digest: expectedSha256,
    parse(input) {
      if (quarantined) return { route: 'quarantined', result: parseBookmarkFile(input) };
      try {
        // No asynchronous gap. Read/materialize this packet against the exact
        // argument just copied; never return a Wasm Buffer or stale offsets.
        const answer = selectPacket(input, packet);
        if (answer.route === 'packet' || answer.route === 'transport') quarantined = true;
        return answer;
      } finally {
        try { e.dx_bookmark_clear(); }
        catch { quarantined = true; }
      }
    },
    heapBytes() { return e.memory.buffer.byteLength; },
  };
}

module.exports = { openRuntime };
