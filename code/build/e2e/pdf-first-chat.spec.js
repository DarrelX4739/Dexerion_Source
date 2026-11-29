'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { _electron: electron, test, expect } = require('@playwright/test');
const { startAiMock } = require('./ai-mock');
const { launchDexerion, keyringArgs } = require('./app');
const { syntheticPdf, PDF_TEXT } = require('./synthetic-pdf.cjs');

async function launchForPdf(aiBase) {
  if (!process.env.DEX_REFRESHED_PACKED_EXE) return launchDexerion({ aiBase, chromiumSandbox: process.env.DEX_PDF_SANDBOX === '1' });
  // Optional exact packaged arm, following refreshed-packaged-boot.spec.js.
  const exe = path.resolve(process.env.DEX_REFRESHED_PACKED_EXE);
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'dex-pdf-attachment-'));
  let app;
  try {
    app = await electron.launch({
      executablePath: exe, cwd: path.dirname(exe),
      args: ['--user-data-dir=' + profile, '--gpu=off', ...keyringArgs(),
        ...(process.platform === 'linux' ? ['--ozone-platform=x11'] : [])],
      env: { ...process.env, DEX_AI_TEST: '1', DEX_AI_BASE: aiBase },
      timeout: 60000,
    });
    const info = await app.evaluate(({ app }) => ({
      packaged: app.isPackaged, asar: app.getAppPath(), electron: process.versions.electron,
    }));
    expect(info).toEqual({
      packaged: true, asar: path.join(path.dirname(exe), 'resources', 'app.asar'),
      electron: require('../package-lock.json').packages['node_modules/electron'].version,
    });
    return { app, win: await app.firstWindow(), profile };
  } catch (error) {
    try { await app?.close(); } finally { await fs.rm(profile, { recursive: true, force: true, maxRetries: 5 }); }
    throw error;
  }
}

test('first chat sends the exact extracted text from a real two-page PDF', async () => {
  const answer = 'Both synthetic PDF pages arrived.';
  const mock = await startAiMock({ reply: answer });
  let launched;
  try {
    launched = await launchForPdf(mock.url);
    const { app, win } = launched;
    if (process.env.DEX_PDF_SANDBOX === '1') {
      expect(await app.evaluate(({ app }) => app.commandLine.hasSwitch('no-sandbox'))).toBe(false);
    }
    await win.evaluate(async () => {
      await window.dexerion.invoke('dex:ai-key-set', 'nvapi-e2e-pdf-attachment');
      await window.dexerion.invoke('dex:ai-open');
    });
    await expect(win.locator('#ai-sidebar:not([hidden])')).toBeVisible();
    await expect(win.locator('#ai-setup')).toBeHidden();
    const chats = () => win.evaluate(() => window.dexerion.invoke('dex:ai-chats-list'));
    expect(await chats()).toHaveLength(0);

    await win.locator('#ai-files').setInputFiles({
      name: 'local-sample.pdf', mimeType: 'application/pdf', buffer: syntheticPdf()
    });
    await expect(win.locator('#ai-pending')).toContainText('local-sample.pdf', { timeout: 35000 });
    await expect(win.locator('#ai-input')).toHaveValue('');
    await win.press('#ai-input', 'Enter');
    await expect(win.locator('#ai-messages')).toContainText(answer, { timeout: 30000 });
    await expect(win.locator('#ai-pending')).toBeHidden();

    const list = await chats();
    expect(list).toHaveLength(1);
    const stored = await win.evaluate(async id => {
      const chat = await window.dexerion.invoke('dex:ai-chat-open', id);
      return chat.messages.find(message => message.role === 'user');
    }, list[0].id);
    const expected = ['[PDF: local-sample.pdf]', PDF_TEXT[0], '', PDF_TEXT[1]].join('\n');
    expect(stored.text.trim()).toBe(expected);
    expect(stored.images).toEqual([]);
    const userMessages = mock.requests.flatMap(req => req.body.stream
      ? req.body.messages.filter(m => m.role === 'user' && typeof m.content === 'string').map(m => m.content)
      : []);
    expect(userMessages.some(content => content.includes(expected))).toBe(true);
  } finally {
    try { if (launched) await launched.app.close(); } finally {
      await mock.close();
      if (launched) await fs.rm(launched.profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 });
    }
  }
});
