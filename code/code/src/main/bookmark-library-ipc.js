'use strict';

const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const {
  BOOKMARK_FILE_LIMIT, editBookmarkFolder, exportBookmarkHtml, mergeBookmarkLibrary, mutateBookmarkLibrary,
} = require('./bookmark-library');

async function readSelectedFile(file) {
  const input = await fs.open(file, constants.O_RDONLY | (constants.O_NONBLOCK || 0));
  try {
    const stat = await input.stat();
    if (!stat.isFile() || stat.size > BOOKMARK_FILE_LIMIT) throw new Error('Choose an HTML bookmark file no larger than 10 MB.');
    // One extra byte catches growth between stat and read without allocating
    // based on a size controlled by a changing file.
    const bytes = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await input.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== stat.size) throw new Error('The selected bookmark file changed while being read.');
    return bytes.subarray(0, offset).toString('utf8');
  } finally { await input.close(); }
}

async function writeSelectedFile(file, html) {
  const tmp = path.join(path.dirname(file), '.dexerion-bookmarks-' + randomUUID() + '.tmp');
  try {
    await fs.writeFile(tmp, html, { encoding:'utf8', flag:'wx', mode:0o600 });
    await fs.rename(tmp, file);
  } finally { await fs.unlink(tmp).catch(() => {}); }
}

function registerBookmarkLibraryHandlers({ipcMain, authorize, read, commit, dialog}) {
  const transferring = new Set();
  ipcMain.handle('dex:bookmark-library-mutate', (e, action, target) => {
    const st = authorize(e);
    const result = mutateBookmarkLibrary(read(st), action, target);
    if (!result.ok) return result;
    commit(st, result.bookmarks);
    return { ok:true };
  });
  ipcMain.handle('dex:bookmark-folder-edit', (e, change) => {
    const st = authorize(e);
    const result = editBookmarkFolder(read(st), change);
    commit(st, result.bookmarks);
    return { ok:true, folder:result.folder };
  });
  ipcMain.handle('dex:bookmark-transfer', async (e, action) => {
    const st = authorize(e);
    const account = st.accountId;
    const recheck = () => {
      const active = authorize(e);
      if (active !== st || st.accountId !== account) throw new Error('The bookmark profile changed.');
    };
    if (action !== 'import' && action !== 'export') throw new Error('Invalid bookmark action.');
    if (transferring.has(account)) throw new Error('A bookmark transfer is already open.');
    transferring.add(account);
    try {
      const filters = [{ name:'HTML bookmarks', extensions:['html', 'htm'] }];
      if (action === 'export') {
        const { canceled, filePath } = await dialog.showSaveDialog(st.win, {
          title:'Export bookmarks', defaultPath:'dexerion-bookmarks.html', filters,
        });
        if (canceled || !filePath) return null;
        recheck();
        const data = read(st);
        const html = exportBookmarkHtml(data.roots, data.tabFolders);
        await writeSelectedFile(filePath, html);
        return { exported:true };
      }
      const { canceled, filePaths } = await dialog.showOpenDialog(st.win, {
        title:'Import bookmarks', properties:['openFile'], filters,
      });
      if (canceled || !filePaths?.[0]) return null;
      recheck();
      const raw = await readSelectedFile(filePaths[0]);
      recheck();
      const result = mergeBookmarkLibrary(raw, read(st));
      if (!result) throw new Error('The file is not a supported HTML bookmark export, or is nested too deeply.');
      commit(st, result.bookmarks);
      return { added:result.added, foldersAdded:result.foldersAdded };
    } catch (error) {
      // Do not expose filesystem error messages (which can include native
      // paths) to the renderer. Model/controller errors are user phrased.
      if (error?.code) throw new Error('Could not read or write the selected bookmark file.');
      throw error;
    } finally { transferring.delete(account); }
  });
}

module.exports = { registerBookmarkLibraryHandlers };
