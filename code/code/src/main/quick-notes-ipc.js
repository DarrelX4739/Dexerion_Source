'use strict';

const { createQuickNotes, APPEND_LIMIT, noteText } = require('./quick-notes');
const NOTE_ACTIONS = Object.freeze(['read', 'append']);
const CHANNEL = 'dex:quick-notes';
const CHANGED = 'dex:quick-note-changed';
const LEGACY_READ = 'window.localStorage.getItem("dexerion.sidebarTools.notes.v1")';
const READ_EXCERPT_LIMIT = 2500;
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u;
const errors = Object.freeze({
  unavailable: 'Quick Notes could not be read or saved in this account.',
  invalid: 'The Quick Notes request is invalid.',
  full: 'Quick Notes is full. Nothing was added.',
  cancelled: 'The Quick Notes action was not run.',
});

function exact(args, keys) {
  return args && typeof args === 'object' && !Array.isArray(args) &&
    Object.keys(args).length === keys.length && keys.every(key => Object.hasOwn(args, key));
}

function describe(args) {
  if (exact(args, ['action']) && args.action === 'read') {
    return { command: { action: 'read' }, title: 'Read your Quick Notes?',
      detail: 'Display the saved note for this account in this chat. It is not sent to the AI provider.' };
  }
  if (!exact(args, ['action', 'text']) || args.action !== 'append') return null;
  const text = noteText(args.text);
  if (text === null || !text.trim() || text.length > APPEND_LIMIT || CONTROL.test(text)) return null;
  return { command: { action: 'append', text }, title: 'Append to Quick Notes?',
    detail: 'Keep what is already saved in this account and add: ' + JSON.stringify(text) };
}

function localReply(note) {
  if (!note.text.trim()) return 'Your Quick Notes are empty.';
  // Treat notes as literal text even when they contain Markdown, links, or
  // snippets that resemble an artifact. Code bodies render via textContent.
  const characters = [...note.text];
  const sample = characters.slice(0, READ_EXCERPT_LIMIT).join('')
    .replace(/`{3,}/g, marker => [...marker].join('\u200b'));
  const limit = characters.length > READ_EXCERPT_LIMIT
    ? ' (first ' + READ_EXCERPT_LIMIT.toLocaleString() + ' characters; open Quick Notes for the rest)' : '';
  return 'Your saved Quick Notes' + limit + ':\n\n```text\n' + sample + '\n```';
}

function registerQuickNotes({ ipcMain, profile, needChrome, isShell, getAccountMeta, windows }) {
  const trusted = (event, st, accountId) => {
    try {
      const sender = event.sender;
      return !st.preview && !st.private && st.accountId === accountId && Boolean(getAccountMeta(accountId)) &&
        sender === st.win.webContents && !sender.isDestroyed() && event.senderFrame === sender.mainFrame &&
        isShell(event, st);
    } catch { return false; }
  };
  const store = createQuickNotes({
    load: id => profile.loadAccountQuickNote(id),
    save: (id, note) => profile.saveAccountQuickNote(id, note),
    notify(accountId, revision) {
      for (const st of windows.values()) {
        if (st.accountId !== accountId || st.private || st.preview) continue;
        try {
          const sender = st.win.webContents;
          const event = { sender, senderFrame: sender.mainFrame };
          if (trusted(event, st, accountId)) sender.send(CHANGED, revision);
        } catch { /* the shell closed */ }
      }
    },
  });

  async function readWithMigration(event, accountId, live) {
    if (!live()) return { ok: false, code: 'cancelled' };
    const before = store.read(accountId);
    if (before.revision > 0 || accountId !== 'default') return { ok: true, note: before };
    // The former note is one shared Chromium localStorage key. Only the
    // default account can import it; named profiles must never read it.
    // This fixed expression runs in the exact requesting shell, not a tab.
    const legacy = await event.senderFrame.executeJavaScript(LEGACY_READ);
    if (!live()) return { ok: false, code: 'cancelled' };
    return store.migrate(accountId, legacy);
  }

  ipcMain.handle(CHANNEL, async (event, args) => {
    const { st } = needChrome(event);
    const accountId = st.accountId;
    const live = () => trusted(event, st, accountId);
    if (!live()) throw new Error('denied');
    const read = exact(args, ['action']) && args.action === 'read';
    // Manual editing is separate from the model tool. It may replace a
    // revision the initiating widget actually read, never another profile.
    const save = exact(args, ['action', 'text', 'revision']) && args.action === 'save' &&
      noteText(args.text) !== null && Number.isSafeInteger(args.revision) && args.revision >= 0;
    if (!read && !save) return { ok: false, code: 'invalid' };
    try {
      const current = await readWithMigration(event, accountId, live);
      if (!live()) return { ok: false, code: 'cancelled' };
      return !current.ok || read ? current : store.replace(accountId, args.text, args.revision);
    } catch { return { ok: false, code: 'unavailable' }; }
  });

  async function run(event, st, command, approved) {
    const accountId = st?.accountId;
    const live = () => {
      try { return trusted(event, st, accountId) && approved() === true; }
      catch { return false; }
    };
    const valid = describe(command);
    if (!valid || !live()) return { ok: false, error: errors.cancelled };
    try {
      const current = await readWithMigration(event, accountId, live);
      if (!live()) return { ok: false, error: errors.cancelled };
      if (!current.ok) return { ok: false, error: errors[current.code] || errors.unavailable };
      if (valid.command.action === 'read') {
        // A synchronous append in a sibling may have landed while this
        // request was awaiting the default-profile migration check.
        return { ok: true, result: localReply(store.read(accountId)), summary: 'Read Quick Notes' };
      }
      const updated = store.append(accountId, valid.command.text);
      if (!updated.ok) return { ok: false, error: errors[updated.code] || errors.unavailable };
      return { ok: true, result: 'Added to this account’s Quick Notes.', summary: 'Appended to Quick Notes' };
    } catch { return { ok: false, error: errors.unavailable }; }
  }
  return { run };
}

module.exports = { registerQuickNotes, describe, NOTE_ACTIONS, APPEND_LIMIT };
