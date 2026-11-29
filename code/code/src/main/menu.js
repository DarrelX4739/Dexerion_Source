// Application menu with Chrome-familiar accelerators.
const { Menu } = require('electron');
const { accelerator } = require('../../assets/browser-shortcuts');

function buildAppMenu({ browser }) {
  const activeTab = (fn) => {
    const { BrowserWindow } = require('electron');
    const w = BrowserWindow.getFocusedWindow();
    if (!w) return;
    w.webContents.send('dex:menu', fn);
  };
  const tpl = [
    {
      label: 'File',
      submenu: [
        { label: 'New tab', accelerator: accelerator('new-tab'), click: () => activeTab('new-tab') },
        { label: 'New window', accelerator: accelerator('new-window'), click: () => browser.newWindow() },
        { label: 'New private window', accelerator: accelerator('new-private-window'), click: () => browser.newPrivateWindow() },
        { label: 'Bookmark this page', accelerator: accelerator('bookmark'), click: () => activeTab('bookmark') },
        { label: 'Close tab', accelerator: accelerator('close-tab'), click: () => activeTab('close-tab') },
        { label: 'Reopen closed tab', accelerator: accelerator('reopen-tab'), click: () => activeTab('reopen-tab') },
        { type: 'separator' },
        { label: 'Quit Dexerion', accelerator: accelerator('quit'), role: 'quit' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { label: 'Reload', accelerator: accelerator('reload'), click: () => activeTab('reload') },
        { label: 'Hard reload', accelerator: accelerator('hard-reload'), click: () => activeTab('hard-reload') },
        { label: 'Screenshot / record…', accelerator: accelerator('snip'), click: () => activeTab('snip') },
        { label: 'Command launcher…', accelerator: accelerator('find-command'), click: () => activeTab('find-command') },
        { label: 'Find open tab…', accelerator: accelerator('find-tab'), click: () => activeTab('find-tab') },
        { label: 'Focus address bar', accelerator: accelerator('focus-url'), click: () => activeTab('focus-url') },
        { label: 'Dexerion AI', accelerator: accelerator('ai-panel'), click: () => activeTab('ai-panel') },
        { label: 'New AI chat', accelerator: accelerator('ai-new-chat'), click: () => activeTab('ai-new-chat') },
        { label: 'Assistant settings', click: () => activeTab('ai-settings') },
        { label: 'Files — reports and chats', click: () => activeTab('files') },
        { type: 'separator' },
        { label: 'Inspector', accelerator: accelerator('inspector'), click: () => activeTab('inspector') },
        { label: 'Inspect element', accelerator: accelerator('inspect-element'), click: () => activeTab('inspect-element') },
        { type: 'separator' },
        { label: 'Next tab', accelerator: accelerator('next-tab'), click: () => activeTab('next-tab') },
        { label: 'Previous tab', accelerator: accelerator('prev-tab'), click: () => activeTab('prev-tab') },
        { type: 'separator' },
        ...[1, 2, 3, 4, 5, 6, 7, 8].map(n => ({
          label: `Go to tab ${n}`, accelerator: accelerator(`tab-${n - 1}`),
          click: () => activeTab(`tab-${n - 1}`),
        })),
        { label: 'Go to last tab', accelerator: accelerator('tab-last'), click: () => activeTab('tab-last') },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(tpl));
}

module.exports = { buildAppMenu };
