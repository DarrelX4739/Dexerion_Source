'use strict';
// Real DownloadItem events, first-party UI and disposable bytes; no mocked
// production IPC. The fixture stays on loopback and does not launch the files.
const fs = require('node:fs/promises');
const path = require('node:path');
const http = require('node:http');
const { createHash } = require('node:crypto');
const { once } = require('node:events');
const { test, expect } = require('@playwright/test');
const { launchDexerion } = require('./app');

const chunkSize = 64 * 1024;
const holdBytes = 512 * 1024;
const fixedModified = 'Wed, 21 Oct 2015 07:28:00 GMT';
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function bytesFor(length, seed) {
  const bytes = Buffer.alloc(length);
  let value = seed;
  for (let i = 0; i < bytes.length; i++) {
    value ^= value << 13; value ^= value >>> 17; value ^= value << 5;
    bytes[i] = value & 255;
  }
  return bytes;
}

function selection(header, length) {
  const range = /^bytes=(\d+)-(\d*)$/.exec(header || '');
  if (!range) return null;
  const start = Number(range[1]);
  const end = range[2] ? Math.min(Number(range[2]), length - 1) : length - 1;
  return { start, end, valid: start < length && start <= end };
}

async function transferFixture() {
  const resources = new Map([
    ['known.bin', { bytes: bytesFor(4 * 1024 * 1024, 0x14573), known: true }],
    ['unknown.bin', { bytes: bytesFor(768 * 1024, 0x12477), known: false }],
    ['retry.bin', { bytes: bytesFor(2 * 1024 * 1024, 0x12617), known: true }],
    ['arrival.bin', { bytes: bytesFor(256 * 1024, 0x12411), known: true }],
  ]);
  for (const value of resources.values()) {
    value.etag = '"' + sha256(value.bytes) + '"';
    value.flights = new Set();
    value.hits = [];
    value.released = false;
  }
  const server = http.createServer((req, res) => {
    const resource = resources.get(req.url?.slice(1));
    if (!resource || !['GET', 'HEAD'].includes(req.method)) { res.writeHead(404).end(); return; }
    const total = resource.bytes.length;
    const requested = req.headers['if-range'];
    const matches = !requested || requested === resource.etag || requested === fixedModified;
    const range = req.method === 'GET' && resource.known && matches
      ? selection(req.headers.range, total) : null;
    const headers = {
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': 'attachment; filename="' + req.url.slice(1) + '"',
      'Cache-Control': 'no-store',
    };
    if (resource.known) Object.assign(headers, {
      'Accept-Ranges': 'bytes', 'Last-Modified': fixedModified, ETag: resource.etag,
    });
    if (range && !range.valid) {
      headers['Content-Range'] = 'bytes */' + total;
      resource.hits.push({ method: req.method, range: req.headers.range, code: 416 });
      res.writeHead(416, headers).end();
      return;
    }
    let offset = range?.start ?? 0;
    const end = (range?.end ?? total - 1) + 1;
    if (resource.known) headers['Content-Length'] = end - offset;
    if (range) headers['Content-Range'] = 'bytes ' + offset + '-' + (end - 1) + '/' + total;
    const code = range ? 206 : 200;
    resource.hits.push({ method: req.method, range: req.headers.range || null, code, start: offset });
    res.writeHead(code, headers);
    if (req.method === 'HEAD') { res.end(); return; }
    res.flushHeaders();
    let timer = null;
    let closed = false;
    // Each flight is throttled until a fixed prefix has arrived. The test can
    // act while the item is genuinely in flight rather than racing a sleep.
    const heldAt = Math.min(end, offset + holdBytes);
    function pump() {
      if (closed || timer) return;
      if (offset >= end) { res.end(); return; }
      const stop = Math.min(end, offset + chunkSize, resource.released ? end : heldAt);
      if (stop === offset) return;
      const more = res.write(resource.bytes.subarray(offset, stop));
      offset = stop;
      if (!more) res.once('drain', schedule);
      else schedule();
    }
    function schedule() {
      if (!closed && !timer) timer = setTimeout(() => { timer = null; pump(); }, 18);
    }
    resource.flights.add(pump);
    res.once('close', () => {
      closed = true;
      clearTimeout(timer);
      resource.flights.delete(pump);
    });
    pump();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  return {
    url: name => base + '/' + name,
    resource: name => resources.get(name),
    release(name) {
      const value = resources.get(name);
      value.released = true;
      for (const pump of value.flights) pump();
    },
    async close() {
      const done = once(server, 'close');
      server.close();
      server.closeAllConnections();
      await done;
    },
  };
}

test('Transfer Centre loopback fixture serves validated ranges and honest chunked length', async () => {
  const fixture = await transferFixture();
  try {
    const known = fixture.resource('known.bin');
    const head = await fetch(fixture.url('known.bin'), { method: 'HEAD' });
    expect(head.headers.get('content-length')).toBe(String(known.bytes.length));
    expect(head.headers.get('accept-ranges')).toBe('bytes');
    expect(head.headers.get('etag')).toBe(known.etag);
    expect(head.headers.get('last-modified')).toBe(fixedModified);
    const range = await fetch(fixture.url('known.bin'), {
      headers: { Range: 'bytes=65536-65791', 'If-Range': known.etag },
    });
    expect(range.status).toBe(206);
    expect(range.headers.get('content-range')).toBe('bytes 65536-65791/' + known.bytes.length);
    expect(Buffer.from(await range.arrayBuffer())).toEqual(known.bytes.subarray(65536, 65792));
    const impossible = await fetch(fixture.url('known.bin'), {
      headers: { Range: 'bytes=' + known.bytes.length + '-' },
    });
    expect(impossible.status).toBe(416);
    expect(impossible.headers.get('content-range')).toBe('bytes */' + known.bytes.length);
    await impossible.arrayBuffer();
    fixture.release('known.bin');
    const changed = await fetch(fixture.url('known.bin'), {
      headers: { Range: 'bytes=65536-', 'If-Range': '"expired-version"' },
    });
    expect(changed.status).toBe(200);
    expect(sha256(Buffer.from(await changed.arrayBuffer()))).toBe(sha256(known.bytes));
    fixture.release('unknown.bin');
    const unknown = await fetch(fixture.url('unknown.bin'));
    expect(unknown.headers.get('content-length')).toBeNull();
    expect(unknown.headers.get('transfer-encoding')).toBe('chunked');
    expect(sha256(Buffer.from(await unknown.arrayBuffer()))).toBe(sha256(fixture.resource('unknown.bin').bytes));
  } finally {
    await fixture.close();
  }
});

test('Transfer Centre keeps real native byte streams, controls, retries and trash scoped', async ({}, testInfo) => {
  const fixture = await transferFixture();
  let launched;
  try {
    launched = await launchDexerion({ chromiumSandbox: true, attempts: 1 });
    const { app, win, profile } = launched;
    const dest = path.join(profile, 'transfer-fixtures');
    await fs.mkdir(dest);
    await win.waitForURL(url => url.protocol === 'file:' && url.pathname.endsWith('/shell.html'));
    await expect(win.locator('.tab.active')).toBeVisible();

    const shell = (channel, ...args) => win.evaluate(({ channel, args }) =>
      window.dexerion.invoke(channel, ...args), { channel, args });
    expect((await shell('dex:settings-save', { downloadDir: dest, welcomeDaily: false })).downloadDir).toBe(dest);
    expect(await shell('dex:downloads')).toEqual([]);
    await shell('dex:new-tab', 'dexerion://downloads', false);

    const view = expression => app.evaluate(async ({ webContents }, script) => {
      const wc = webContents.getAllWebContents().find(w => /^dexerion:\/\/downloads\/?(?:[?#].*)?$/.test(w.getURL()));
      return wc && !wc.isLoadingMainFrame() ? wc.executeJavaScript(script, true) : null;
    }, expression);
    await expect.poll(() => view('document.querySelector("#q")?.type')).toBe('search');
    const all = () => shell('dex:downloads');
    const forURL = async name => (await all()).filter(record => record.url === fixture.url(name));
    const first = async name => (await forURL(name))[0];
    const byID = async id => (await all()).find(record => record.id === id);

    const findRow = (fileName, badge) => `[...document.querySelectorAll('.dl-row')].find(row =>
      row.querySelector('.dl-title')?.textContent === ${JSON.stringify(fileName)} &&
      (!${JSON.stringify(badge || '')} || row.querySelector('.st')?.textContent === ${JSON.stringify(badge || '')}))`;
    const uiState = (fileName, badge) => view(`(() => {
      const row = ${findRow(fileName, badge)};
      if (!row) return null;
      const p = row.querySelector('.dl-progress:not([hidden])');
      return { badge: row.querySelector('.st')?.textContent, percentage: row.querySelector('.dl-percent')?.textContent,
        current: p?.getAttribute('aria-valuenow') ?? null, description: p?.getAttribute('aria-valuetext') ?? null,
        text: row.innerText, focused: row.contains(document.activeElement) ? document.activeElement.textContent : null,
        buttons: [...row.querySelectorAll('button')].map(b => ({ name: b.textContent, disabled: b.disabled || b.getAttribute('aria-disabled') === 'true' })) };
    })()`);
    const click = async (fileName, name, badge) => {
      const clicked = await view(`(() => {
        const row = ${findRow(fileName, badge)};
        const button = [...(row?.querySelectorAll('button') || [])].find(b => b.textContent === ${JSON.stringify(name)});
        if (!button || button.disabled || button.getAttribute('aria-disabled') === 'true') return false;
        button.focus(); button.click(); return true;
      })()`);
      expect(clicked, fileName + ': ' + name + ' enabled in the production page').toBe(true);
    };
    const begin = name => shell('dex:start-download', fixture.url(name));
    const owned = record => {
      const relative = path.relative(path.resolve(dest), path.resolve(record.path));
      expect(relative).toBe(path.basename(relative));
      expect(relative).not.toMatch(/^(?:\.\.?|)$/);
      expect(path.isAbsolute(relative)).toBe(false);
      return record.path;
    };
    const verifyFile = async (record, name) => {
      const bytes = await fs.readFile(owned(record));
      expect(bytes.length).toBe(fixture.resource(name).bytes.length);
      expect(sha256(bytes)).toBe(sha256(fixture.resource(name).bytes));
    };
    const saveScreenshot = async fileName => {
      const png = await app.evaluate(async ({ webContents }) => {
        const wc = webContents.getAllWebContents().find(w => /^dexerion:\/\/downloads\/?(?:[?#].*)?$/.test(w.getURL()));
        return wc ? (await wc.capturePage()).toPNG().toString('base64') : null;
      });
      expect(png).toBeTruthy();
      await fs.writeFile(testInfo.outputPath(fileName), Buffer.from(png, 'base64'));
    };

    let known, unknown, cancelled, retried;
    await test.step('observe known and chunked native transfers before completion', async () => {
      await begin('known.bin');
      await expect.poll(async () => {
        const item = await first('known.bin');
        return item && item.state === 'progressing' && item.received > 0 && item.total === fixture.resource('known.bin').bytes.length;
      }).toBe(true);
      known = await first('known.bin');
      await expect.poll(async () => Number((await uiState(known.fileName))?.current)).toBeGreaterThan(0);
      await begin('unknown.bin');
      await expect.poll(async () => {
        const item = await first('unknown.bin');
        return item && item.state === 'progressing' && item.received > 0 && item.total === 0;
      }).toBe(true);
      unknown = await first('unknown.bin');
      await expect.poll(() => uiState(unknown.fileName)).toMatchObject({
        badge: 'Downloading', current: null, description: 'Total size unknown',
      });
      await saveScreenshot('s101-transfer-live-native.png');
      fixture.release('unknown.bin');
      await expect.poll(async () => (await byID(unknown.id))?.state).toBe('completed');
      await verifyFile(await byID(unknown.id), 'unknown.bin');
    });

    await test.step('pause and resume the same known download, then verify every byte', async () => {
      // CanResume is not a predicate for Pause on a progressing Chromium
      // item. Expect the real Pause action here; do not mark it realm-skipped.
      await expect.poll(async () => (await uiState(known.fileName))?.buttons
        .find(b => b.name === 'Pause')?.disabled).toBe(false);
      await click(known.fileName, 'Pause', 'Downloading');
      await expect.poll(async () => (await byID(known.id))?.state).toBe('paused');
      await expect.poll(async () => (await uiState(known.fileName))?.buttons
        .find(b => b.name === 'Resume')?.disabled).toBe(false);
      await expect.poll(async () => (await uiState(known.fileName))?.focused).toBe('Resume');
      await click(known.fileName, 'Resume', 'Paused');
      await expect.poll(async () => (await byID(known.id))?.state).toBe('progressing');
      fixture.release('known.bin');
      await expect.poll(async () => (await byID(known.id))?.state).toBe('completed');
      await verifyFile(await byID(known.id), 'known.bin');
      // Chromium may continue the existing HTTP exchange after Pause/Resume.
      // If it asks for a byte range instead, it must be correctly answered.
      for (const hit of fixture.resource('known.bin').hits.filter(hit => hit.range))
        expect(hit.code).toBe(206);
    });

    await test.step('cancel then retry into a separate record with the original still cancelled', async () => {
      await begin('retry.bin');
      await expect.poll(async () => (await first('retry.bin'))?.received ?? 0).toBeGreaterThan(0);
      const attempt = await first('retry.bin');
      await expect.poll(async () => (await uiState(attempt.fileName))?.badge).toBe('Downloading');
      await click(attempt.fileName, 'Cancel', 'Downloading');
      await expect.poll(async () => (await byID(attempt.id))?.state).toBe('cancelled');
      cancelled = await byID(attempt.id);
      const priorRequests = fixture.resource('retry.bin').hits.filter(hit => hit.method === 'GET').length;
      await expect.poll(async () => (await uiState(cancelled.fileName, 'Cancelled'))?.buttons
        .some(b => b.name === 'Retry' && !b.disabled)).toBe(true);
      fixture.release('retry.bin');
      await click(cancelled.fileName, 'Retry', 'Cancelled');
      await expect.poll(async () => (await forURL('retry.bin')).map(item => item.state)).toEqual(['completed', 'cancelled']);
      retried = await first('retry.bin');
      expect(retried.id).not.toBe(cancelled.id);
      expect(fixture.resource('retry.bin').hits.filter(hit => hit.method === 'GET').length).toBeGreaterThan(priorRequests);
      await verifyFile(retried, 'retry.bin');
    });

    await test.step('a real Cancel confirmation keeps files; a real Confirm trashes only the owned target', async () => {
      const target = await byID(known.id);
      await verifyFile(target, 'known.bin');
      // Direct capability probe first: some headless Linux runners have no
      // host trash provider. Never substitute unlink or stub shell.trashItem.
      const probe = path.join(dest, 'trash-capability-probe.bin');
      await fs.writeFile(probe, 'owned test fixture');
      const trash = await app.evaluate(async ({ shell: electronShell }, fileName) => {
        try { await electronShell.trashItem(fileName); return { supported: true }; }
        catch (error) { return { supported: false, reason: String(error?.message || error) }; }
      }, probe);
      if (!trash.supported) testInfo.annotations.push({ type: 'trash-provider-unavailable', description: trash.reason });

      async function choose(label) {
        const opened = app.waitForEvent('window', { timeout: 10000 });
        await click(target.fileName, 'Delete', 'Complete');
        const popup = await opened;
        await popup.waitForURL(url => url.protocol === 'file:' && url.pathname.endsWith('/ctxmenu.html'));
        const notice = popup.locator('#menu-notice');
        await expect(notice).toBeVisible();
        await expect(notice).toContainText(target.fileName);
        await expect(notice).toContainText(/If the file still exists.*move it to the trash/);
        await popup.getByRole('button', { name: label, exact: true }).click();
      }
      await choose('Cancel');
      await expect.poll(async () => (await uiState(target.fileName, 'Complete'))?.buttons
        .find(b => b.name === 'Delete')?.disabled).toBe(false);
      await verifyFile(target, 'known.bin');

      fixture.release('arrival.bin');
      await begin('arrival.bin');
      await expect.poll(async () => (await first('arrival.bin'))?.state).toBe('completed');
      const arrival = await first('arrival.bin');
      await choose('Confirm');
      if (trash.supported) {
        await expect.poll(async () => Boolean(await byID(target.id))).toBe(false);
        await expect(fs.stat(owned(target))).rejects.toMatchObject({ code: 'ENOENT' });
      } else {
        await expect.poll(async () => (await byID(target.id))?.error || '').not.toBe('');
        await verifyFile(target, 'known.bin');
      }
      await verifyFile(await byID(arrival.id), 'arrival.bin');
      await verifyFile(await byID(unknown.id), 'unknown.bin');
      await verifyFile(await byID(retried.id), 'retry.bin');
      expect((await byID(cancelled.id)).state).toBe('cancelled');
      await saveScreenshot('s101-transfer-final-native.png');
    });
  } finally {
    try {
      if (launched) {
        try { await launched.app.close(); }
        finally { await fs.rm(launched.profile, { recursive: true, force: true, maxRetries: 5 }); }
      }
    } finally {
      await fixture.close();
      const traces = Object.fromEntries(['known.bin', 'unknown.bin', 'retry.bin', 'arrival.bin']
        .map(name => [name, fixture.resource(name).hits]));
      await testInfo.attach('transfer-loopback-requests', {
        body: JSON.stringify(traces, null, 2), contentType: 'application/json',
      });
    }
  }
});
