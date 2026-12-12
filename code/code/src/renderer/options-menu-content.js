// The popup and command palette share action labels, not visibility.
// Keep fixed application markup here; dynamic labels use textContent.
const menuActionRows = {
  'accounts': `<button role="menuitem" tabindex="-1" class="mitem" data-m="accounts" aria-label="Account" aria-describedby="dmenu-acc"><span class="ic"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="3.6"/><path d="M4.5 20a7.5 7.5 0 0 1 15 0"/></svg></span><span class="tx" id="dmenu-acc">Account</span><kbd>switch</kbd></button>`,
  'new-tab': `<button role="menuitem" tabindex="-1" class="mitem" data-m="new-tab"><span class="ic"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg></span><span class="tx">New tab</span><kbd>Ctrl T</kbd></button>`,
  'new-window': `<button role="menuitem" tabindex="-1" class="mitem" data-m="new-window"><span class="ic"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"><rect x="3" y="5" width="12" height="14" rx="2"/><path d="M9 3h10a2 2 0 0 1 2 2v10"/></svg></span><span class="tx">New window</span><kbd>Ctrl N</kbd></button>`,
  'new-private-window': `<button role="menuitem" tabindex="-1" class="mitem" data-m="new-private-window"><span class="ic"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6Zm7 0a3 3 0 1 0 6 0 3 3 0 0 0-6 0Z"/></svg></span><span class="tx">New private window</span><kbd>Ctrl ⇧ P</kbd></button>`,
  'reopen-tab': `<button role="menuitem" tabindex="-1" class="mitem" data-m="reopen-tab"><span class="ic"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 10a8 8 0 1 1 1.6 6"/><path d="M4 4v6h6"/></svg></span><span class="tx">Reopen closed tab</span><kbd>Ctrl ⇧ T</kbd></button>`,
  'bookmark': `<button role="menuitem" tabindex="-1" class="mitem" data-m="bookmark"><span class="ic" aria-hidden="true">☆</span><span class="tx">Toggle bookmark for this page</span><kbd>Ctrl D</kbd></button>`,
  'bookmarks': `<button role="menuitem" tabindex="-1" class="mitem" data-m="bookmarks"><span class="ic"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"><path d="m12 4 2.4 4.9 5.4.8-3.9 3.8.9 5.4-4.8-2.5-4.8 2.5.9-5.4L4.2 9.7l5.4-.8z"/></svg></span><span class="tx">Bookmarks</span></button>`,
  'task-references': `<button role="menuitem" tabindex="-1" class="mitem" data-m="task-references"><span class="ic"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="m10 14 4-4m-7 5-1 1a3 3 0 0 0 4 4l3-3m4-8 1-1a3 3 0 0 0-4-4l-3 3"/></svg></span><span class="tx">Task references</span></button>`,
  'attach-task-reference': `<button role="menuitem" tabindex="-1" class="mitem" data-m="attach-task-reference"><span class="ic"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M5 7h14M6 12h5m-5 5h5m5-5v7m-3.5-3.5h7"/></svg></span><span class="tx">Attach page to a task…</span></button>`,
  'bookmark-all-tabs': `<button role="menuitem" tabindex="-1" class="mitem" data-m="bookmark-all-tabs"><span class="ic" aria-hidden="true">☆</span><span class="tx">Bookmark all tabs</span><kbd>Ctrl Shift D</kbd></button>`,
  'history': `<button role="menuitem" tabindex="-1" class="mitem" data-m="history"><span class="ic"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8"/><path d="M12 8v4.4l3 1.8"/></svg></span><span class="tx">History</span></button>`,
  'recently-closed': `<button role="menuitem" tabindex="-1" class="mitem" data-m="recently-closed"><span class="ic" aria-hidden="true">↶</span><span class="tx">Recently closed tabs</span></button>`,
  'saved-sessions': `<button role="menuitem" tabindex="-1" class="mitem" data-m="saved-sessions"><span class="ic" aria-hidden="true">▣</span><span class="tx">Saved sessions</span></button>`,
  'downloads': `<button role="menuitem" tabindex="-1" class="mitem" data-m="downloads"><span class="ic"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v10M8 10.5l4 4 4-4"/><path d="M5 19h14"/></svg></span><span class="tx">Downloads</span></button>`,
  'extensions': `<button role="menuitem" tabindex="-1" class="mitem" data-m="extensions"><span class="ic"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"><path d="M10 4.5a2 2 0 1 1 4 0V6h2.5a2 2 0 1 1 0 4H16v3.5a2 2 0 1 1-4 0V13H9.5a2 2 0 1 1 0-4H10z"/></svg></span><span class="tx">Extensions</span></button>`,
  'settings': `<button role="menuitem" tabindex="-1" class="mitem" data-m="settings"><span class="ic"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M12 3v2.2M12 18.8V21M21 12h-2.2M5.2 12H3M18.4 5.6l-1.6 1.6M7.2 16.8l-1.6 1.6M18.4 18.4l-1.6-1.6M7.2 7.2 5.6 5.6"/></svg></span><span class="tx">Settings</span></button>`,
  'find-page': `<button role="menuitem" tabindex="-1" class="mitem" data-m="find-page"><span class="ic" aria-hidden="true">⌕</span><span class="tx">Find in page</span><kbd>Ctrl F</kbd></button>`,
  'reader': `<button role="menuitem" tabindex="-1" class="mitem" data-m="reader"><span class="ic" aria-hidden="true">¶</span><span class="tx">Reader view</span><kbd>F9</kbd></button>`,
  'save-reading': `<button role="menuitem" tabindex="-1" class="mitem" data-m="save-reading"><span class="ic" aria-hidden="true">＋</span><span class="tx">Save to reading list</span></button>`,
  'reading': `<button role="menuitem" tabindex="-1" class="mitem" data-m="reading"><span class="ic" aria-hidden="true">▤</span><span class="tx">Reading list</span></button>`,
  'privacy': `<button role="menuitem" tabindex="-1" class="mitem" data-m="privacy"><span class="ic" aria-hidden="true">◈</span><span class="tx">Privacy controls</span></button>`,
  'site-autoplay': `<button role="menuitem" tabindex="-1" class="mitem" data-m="site-autoplay"><span class="ic" aria-hidden="true">▷</span><span class="tx">Autoplay for this site</span></button>`,
  'json-view': `<button role="menuitem" tabindex="-1" class="mitem" data-m="json-view"><span class="ic" aria-hidden="true">{ }</span><span class="tx">View JSON tree</span></button>`,
  'print': `<button role="menuitem" tabindex="-1" class="mitem" data-m="print"><span class="ic" aria-hidden="true">▧</span><span class="tx">Print page</span><kbd>Ctrl P</kbd></button>`,
  'save-page': `<button role="menuitem" tabindex="-1" class="mitem" data-m="save-page"><span class="ic" aria-hidden="true">↓</span><span class="tx">Save page as HTML or MHTML</span><kbd>Ctrl S</kbd></button>`,
  'picture-in-picture': `<button role="menuitem" tabindex="-1" class="mitem" data-m="picture-in-picture"><span class="ic" aria-hidden="true">▣</span><span class="tx">Picture-in-picture</span></button>`,
  'zoom-in': `<button role="menuitem" tabindex="-1" class="mitem" data-m="zoom-in"><span class="ic" aria-hidden="true">＋</span><span class="tx">Zoom in</span><kbd>Ctrl +</kbd></button>`,
  'zoom-out': `<button role="menuitem" tabindex="-1" class="mitem" data-m="zoom-out"><span class="ic" aria-hidden="true">−</span><span class="tx">Zoom out</span><kbd>Ctrl −</kbd></button>`,
  'zoom-reset': `<button role="menuitem" tabindex="-1" class="mitem" data-m="zoom-reset"><span class="ic" aria-hidden="true">◎</span><span class="tx">Reset zoom</span><kbd>Ctrl 0</kbd></button>`,
  'fullscreen': `<button role="menuitem" tabindex="-1" class="mitem" data-m="fullscreen"><span class="ic" aria-hidden="true">⛶</span><span class="tx">Toggle full screen</span><kbd>F11</kbd></button>`,
  'minimize-window': `<button role="menuitem" tabindex="-1" class="mitem" data-m="minimize-window"><span class="ic" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M5 16h14"/></svg></span><span class="tx">Minimize window</span></button>`,
  'maximize-restore-window': `<button role="menuitem" tabindex="-1" class="mitem" data-m="maximize-restore-window"><span class="ic" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><rect x="4.5" y="4.5" width="15" height="15" rx="1.5"/></svg></span><span class="tx">Maximize or restore window</span></button>`,
  'close-window': `<button role="menuitem" tabindex="-1" class="mitem" data-m="close-window"><span class="ic" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="m6 6 12 12M18 6 6 18"/></svg></span><span class="tx">Close window</span></button>`,
  'quit': `<button role="menuitem" tabindex="-1" class="mitem" data-m="quit"><span class="ic" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M12 4v8M7.5 6.8a7.5 7.5 0 1 0 9 0"/></svg></span><span class="tx">Quit Dexerion</span></button>`,
};
const commandPaletteMenuMarkup = Object.values(menuActionRows).join('');
const optionGroup = (label, actions) => `<div class="mgroup">${label ? `<div class="mlabel">${label}</div>` : ''}
  ${actions.map(action => menuActionRows[action]).join('')}</div>`;
const graphicsModes = ['adaptive', 'hardware', 'software'];
const graphicsLabels = { adaptive: 'Adaptive', hardware: 'Prefer hardware', software: 'Software only' };
const graphicsDescriptions = {
  adaptive: 'Lets Chromium use hardware where it helps. Background rendering is reduced.',
  hardware: 'Prefers GPU rasterisation when supported. May use more power.',
  software: 'Turns off hardware acceleration. Some games and video may work less well.',
};
const graphicsMenuEntry = `<button type="button" role="menuitem" tabindex="-1" class="mitem" data-m="graphics"
    aria-label="Graphics" aria-haspopup="menu"><span class="ic" aria-hidden="true">◇</span><span class="tx">Graphics</span>
    <span id="graphics-summary" class="mstatus" aria-hidden="true"></span><span aria-hidden="true">›</span></button>`;
const graphicsMenuMarkup = ({ chosen, active }) => `<div id="dmenu" role="menu" aria-label="Graphics mode">
  <button type="button" role="menuitem" tabindex="-1" class="mitem" data-m="graphics-back">
    <span class="ic" aria-hidden="true">‹</span><span class="tx">Back to options</span></button>
  <div class="mgroup" role="group" aria-label="Choose graphics mode">
    ${graphicsModes.map(mode => `<button type="button" role="menuitemradio" aria-checked="${mode === chosen}"
        tabindex="-1" class="mitem mgraphics" data-m="graphics-${mode}" aria-describedby="graphics-detail-${mode}">
        <span class="ic" aria-hidden="true">${mode === chosen ? '✓' : '○'}</span>
        <span class="tx">${graphicsLabels[mode]}<small id="graphics-detail-${mode}">${graphicsDescriptions[mode]}</small></span>
        ${mode === active ? '<span class="mstatus" aria-hidden="true">In use</span>' : ''}
      </button>`).join('')}
  </div>
  ${chosen !== active ? '<div class="mgroup"><button type="button" role="menuitem" tabindex="-1" class="mitem" data-m="graphics-restart"><span class="ic" aria-hidden="true">↻</span><span class="tx">Restart to apply…</span></button></div>' : ''}
  <p class="mgraphics-help">${chosen === active ? 'Manual choices apply after quitting and reopening Dexerion.'
    : `Restart Dexerion when ready to switch to ${graphicsLabels[chosen]}. Currently using ${graphicsLabels[active]}.`}</p>
</div>`;
const optionsMenuMarkup = `<div id="dmenu" role="menu" aria-label="Dexerion options">
  ${optionGroup('', ['settings', 'extensions', 'accounts', 'downloads', 'history'])}
  <div class="mgroup" id="graphics-entry">${graphicsMenuEntry}</div>
  ${optionGroup('Tabs &amp; windows', ['new-tab', 'new-window', 'new-private-window', 'reopen-tab'])}
  ${optionGroup('Window controls', ['fullscreen', 'minimize-window', 'maximize-restore-window', 'close-window', 'quit'])}
  <div class="mfoot"><span class="mdot"></span><span id="menu-release">Dexerion</span></div>
</div>`;
