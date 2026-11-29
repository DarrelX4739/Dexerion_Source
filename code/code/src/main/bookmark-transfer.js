'use strict';

const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const { BOOKMARK_FILE_LIMIT, exportBookmarkHtml, mergeBookmarkLibrary } = require('./browser-parity');

async function readSelectedFile(file) {
  const input = await fs.open(file, constants.O_RDONLY | (constants.O_NONBLOCK || 0));
  try {
    const stat = await input.stat();
    if (!stat.isFile() || stat.size > BOOKMARK_FILE_LIMIT) {
      throw new Error('Choose an HTML bookmark file no larger than 10 MB.');
    }
    const bytes = Buffer.alloc(stat.size + 1); // bounded check for growth after stat
    let count = 0;
    while (count < bytes.length) {
      const { bytesRead } = await input.read(bytes, count, bytes.length - count, count);
      if (!bytesRead) break;
      count += bytesRead;
    }
    if (count !== stat.size) throw new Error('The bookmark file changed while it was being read.');
    return bytes.subarray(0, count).toString('utf8');
  } finally {
    await input.close();
  }
}

async function writeSelectedFile(file, html, checkOwner) {
  // Same directory/volume as the destination, so there is no partial
  // overwrite if a write fails, or the original page leaves the profile.
  const dir = await fs.mkdtemp(path.join(path.dirname(file), '.dexerion-bookmarks-'));
  try {
    const staged = path.join(dir, 'bookmarks.html');
    await fs.writeFile(staged, html, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    checkOwner();
    await fs.rename(staged, file);
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

function registerBookmarkTransfer({ ipcMain, dialog, authorize, read, commit }) {
  const openTransfers = new Set();
  ipcMain.handle('dex:bookmark-transfer', async (event, action) => {
    const state = authorize(event);
    const accountId = state.accountId;
    const checkOwner = () => {
      let current;
      try { current = authorize(event); } catch {}
      if (current !== state || current.accountId !== accountId) {
        throw new Error('The bookmark page or profile changed. Open Bookmarks and try again.');
      }
    };
    if (action !== 'import' && action !== 'export') throw new Error('Invalid bookmark action.');
    if (openTransfers.has(accountId)) throw new Error('A bookmark transfer is already open for this profile.');
    openTransfers.add(accountId);
    try {
      const filters = [{ name: 'HTML', extensions: ['html', 'htm'] }];
      if (action === 'export') {
        const { canceled, filePath } = await dialog.showSaveDialog(state.win, {
          title: 'Export bookmarks', defaultPath: 'dexerion-bookmarks.html', filters,
        });
        if (canceled || !filePath) return null;
        checkOwner();
        const { bookmarks } = read(state);
        await writeSelectedFile(filePath, exportBookmarkHtml(bookmarks.roots, bookmarks.tabFolders), checkOwner);
        return { exported: true };
      }
      const { canceled, filePaths } = await dialog.showOpenDialog(state.win, {
        title: 'Import bookmarks', properties: ['openFile'], filters,
      });
      if (canceled || !filePaths?.[0]) return null;
      checkOwner();
      const raw = await readSelectedFile(filePaths[0]);
      checkOwner();
      const data = read(state);
      const result = mergeBookmarkLibrary(raw, data.bookmarks);
      if (!result) throw new Error('That HTML bookmark file could not be read or is nested too deeply.');
      commit(state, data, result.bookmarks);
      return { added: result.added, foldersAdded: result.foldersAdded };
    } catch (error) {
      if (error?.code) throw new Error('Could not read or write the selected bookmark file.');
      throw error;
    } finally {
      openTransfers.delete(accountId);
    }
  });
}

module.exports = { registerBookmarkTransfer };
