'use strict';
const path = require('node:path');

// The self-test creates accounts, writes history/bookmarks and calls
// profile.save(). Running it against the real userData directory meant every
// test run rewrote the user's own accounts.json (losing their accounts), so
// point it at a throwaway profile first — before ProfileStore resolves its dir.
function prepareProfile(app) {
  const selfTest = process.argv.includes('--run-selftest');
  if (!selfTest && process.argv.some(arg => arg.startsWith('--user-data-dir='))) return;
  const os = require('os');
  const fs = require('node:fs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), selfTest ? 'dexerion-selftest-' : 'dexerion-preview-'));
  app.setPath('userData', dir);
}

async function run({ app, ai, browser, extensions, profile }) {
  if (process.argv.includes('--preview-skins') || process.argv.includes('--capture-skins')) {
    browser.openSkinPreview();
    if (process.argv.includes('--capture-skins')) {
      // Design review: write one PNG per skin, then quit. Used to check the
      // directions myself rather than trusting that the CSS did what it says.
      const dir = process.env.DEX_SKIN_DIR || path.join(require('os').tmpdir(), 'dex-skins');
      const shots = await browser.capturePreviewShots(dir);
      console.log('DEX_SKIN_SHOTS ' + JSON.stringify(shots));
      app.exit(shots.some(s => !String(s).startsWith('ERR')) ? 0 : 1);
      return true;
    }
    return true;
  }
  if (process.argv.includes('--run-selftest')) {
    await require('./self-test')({ app, ai, browser, extensions, profile });
    return true;
  }
  return false;
}

module.exports = { prepareProfile, run };
