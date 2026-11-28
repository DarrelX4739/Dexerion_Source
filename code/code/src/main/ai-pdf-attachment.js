'use strict';

// Untrusted PDFs are parsed in a disposable, sandboxed renderer without a
// preload. Reuse the same bundled PDF.js assets on every platform, including
// packaged builds where the development-only pdfjs-dist is not installed.
const { BrowserWindow, session } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');

const ORIGIN = 'dexsite://pdf-text-extractor.invalid';
const PAGE = ORIGIN + '/';
const LIB = ORIGIN + '/pdf.min.mjs';
const WORKER = ORIGIN + '/pdf.worker.min.mjs';
const ALLOWED = new Set([PAGE, LIB, WORKER]);
const MAX_BYTES = 50 * 1024 * 1024; // match the existing file-picker limit
const MAX_ENCODED = Math.ceil(MAX_BYTES / 3) * 4;
const MAX_TEXT = 20000; // same cap as a persisted assistant chat message
const TIMEOUT_MS = 30000;
let isolatedSession;
let busy = false;

function getSession() {
  if (isolatedSession) return isolatedSession;
  // No persist: prefix, no shared account cookies/cache/extensions, no preload.
  const ses = session.fromPartition('dex-ai-pdf-attachment', { cache: false });
  ses.setPermissionCheckHandler(() => false);
  ses.setPermissionRequestHandler((_wc, _permission, done) => done(false));
  ses.webRequest.onBeforeRequest(({ url }, done) => done({ cancel: !ALLOWED.has(url) }));
  ses.protocol.handle('dexsite', async request => {
    const url = request.url;
    if (request.method !== 'GET' || !ALLOWED.has(url)) return new Response(null, { status: 404 });
    const headers = {
      'Content-Security-Policy': "default-src 'none'; script-src 'self'; worker-src 'self'; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    };
    if (url === PAGE) return new Response('<!doctype html><meta charset=utf-8><title>PDF text extractor</title>', {
      headers: { ...headers, 'Content-Type': 'text/html; charset=utf-8' },
    });
    const asset = url === LIB ? 'pdf.min.mjs' : 'pdf.worker.min.mjs';
    return new Response(await fs.readFile(path.join(__dirname, '../../assets/pdf/', asset)), {
      headers: { ...headers, 'Content-Type': 'text/javascript; charset=utf-8' },
    });
  });
  isolatedSession = ses;
  return ses;
}

// Source is serialised into the dedicated renderer. Only standard base64 bytes
// (never a filename, URL, or PDF-derived text) are supplied to this function.
async function parsePdf(base64, maxText, libraryUrl, workerUrl) {
  const { getDocument, GlobalWorkerOptions } = await import(libraryUrl);
  GlobalWorkerOptions.workerSrc = workerUrl;
  const task = getDocument({
    data: Uint8Array.fromBase64(base64),
    enableXfa: false, useWorkerFetch: false, useWasm: false,
  });
  try {
    const pdf = await task.promise;
    let text = '';
    for (let p = 1; p <= pdf.numPages && text.length < maxText; ++p) {
      const page = await pdf.getPage(p);
      const reader = page.streamTextContent().getReader();
      let first = true;
      try {
        while (text.length < maxText) {
          const { value, done } = await reader.read();
          if (done) break;
          for (const item of value.items) {
            if (typeof item.str !== 'string') continue;
            if (!first) text += ' ';
            text += item.str.slice(0, Math.max(0, maxText - text.length));
            first = false;
            if (text.length >= maxText) break;
          }
        }
      } finally {
        if (text.length >= maxText) await reader.cancel();
        reader.releaseLock();
      }
      text += '\n\n';
    }
    if (!text.trim()) throw new Error('PDF contains no extractable text.');
    return { text: text.slice(0, maxText), pages: pdf.numPages };
  } finally {
    await task.destroy();
  }
}

function validateBase64(value) {
  if (typeof value !== 'string' || !value.length || value.length > MAX_ENCODED || value.length % 4) return false;
  const pad = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0;
  if ((value.length / 4) * 3 - pad > MAX_BYTES) return false;
  return !/[^A-Za-z0-9+/]/.test(pad ? value.slice(0, -pad) : value);
}

async function extractPdfAttachment(owner, base64) {
  if (busy) throw new Error('Wait for the current PDF to finish, then try again.');
  if (!validateBase64(base64)) throw new Error('Invalid PDF data or file exceeds the 50 MB limit.');
  if (owner.isDestroyed()) throw new Error('The assistant window closed.');
  busy = true;
  let workerWindow, timer, ownerClosed;
  try {
    const { promise: stop, reject } = Promise.withResolvers();
    ownerClosed = () => reject(new Error('The assistant window closed.'));
    owner.once('destroyed', ownerClosed);
    timer = setTimeout(() => reject(new Error('PDF extraction took too long.')), TIMEOUT_MS);
    workerWindow = new BrowserWindow({
      show: false,
      webPreferences: {
        session: getSession(), sandbox: true, contextIsolation: true,
        nodeIntegration: false, webSecurity: true, backgroundThrottling: false,
      },
    });
    const wc = workerWindow.webContents;
    wc.on('will-navigate', event => event.preventDefault());
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    await Promise.race([workerWindow.loadURL(PAGE), stop]);
    const parse = wc.executeJavaScript('(' + parsePdf.toString() + ')(...' + JSON.stringify([base64, MAX_TEXT, LIB, WORKER]) + ')')
      .catch(() => { throw new Error('Could not extract text from this PDF.'); });
    const result = await Promise.race([parse, stop]);
    if (!result || typeof result.text !== 'string' || result.text.length > MAX_TEXT
      || !Number.isSafeInteger(result.pages) || result.pages < 1) throw new Error('Invalid PDF extraction result.');
    return result;
  } finally {
    clearTimeout(timer);
    if (ownerClosed) owner.removeListener('destroyed', ownerClosed);
    try {
      if (workerWindow && !workerWindow.isDestroyed()) workerWindow.destroy();
    } finally {
      busy = false;
    }
  }
}

module.exports = { extractPdfAttachment };
