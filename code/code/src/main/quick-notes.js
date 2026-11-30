'use strict';

const NOTE_LIMIT = 20000;
const APPEND_LIMIT = 600;
const NOTES_FILE = 'quick-note.json';
const EMPTY_NOTE = Object.freeze({ text: '', revision: 0 });
const LINE_ENDINGS = /\r\n?/g;

function noteText(value) {
  if (typeof value !== 'string' || value.length > NOTE_LIMIT) return null;
  return value.replace(LINE_ENDINGS, '\n');
}

function validSavedNote(note) {
  return Boolean(note && Object.hasOwn(note, 'text') && Object.hasOwn(note, 'revision') &&
    !Array.isArray(note) && Object.keys(note).length === 2 && noteText(note.text) !== null &&
    Number.isSafeInteger(note.revision) && note.revision > 0);
}

// All operations are synchronous after entering the main process. A save
// checks its revision and writes without yielding; a second window cannot
// race a stale draft past an approved append.
function createQuickNotes({ load, save, notify }) {
  function read(accountId) {
    const note = load(accountId);
    if (note == null) return EMPTY_NOTE;
    if (!validSavedNote(note)) throw new Error('Could not read stored Quick Notes.');
    return { text: noteText(note.text), revision: note.revision };
  }

  function write(accountId, text, before) {
    if (before.revision >= Number.MAX_SAFE_INTEGER) return { ok: false, code: 'unavailable' };
    const next = { text, revision: before.revision + 1 };
    if (!save(accountId, next)) return { ok: false, code: 'unavailable' };
    try { notify?.(accountId, next.revision); } catch {}
    return { ok: true, note: next };
  }

  function migrate(accountId, legacyText) {
    const before = read(accountId);
    if (accountId !== 'default' || before.revision > 0 || legacyText === null || legacyText === '') {
      return { ok: true, note: before };
    }
    const text = noteText(legacyText);
    if (text === null) return { ok: false, code: 'unavailable' };
    return write(accountId, text, before);
  }

  function replace(accountId, value, revision) {
    const text = noteText(value);
    if (text === null || !Number.isSafeInteger(revision) || revision < 0) return { ok: false, code: 'invalid' };
    const before = read(accountId);
    if (revision !== before.revision) return { ok: false, code: 'conflict', note: before };
    if (before.revision > 0 && text === before.text) return { ok: true, note: before };
    return write(accountId, text, before);
  }

  function append(accountId, value) {
    const text = noteText(value);
    if (text === null || !text.trim() || text.length > APPEND_LIMIT) return { ok: false, code: 'invalid' };
    const before = read(accountId);
    const separator = before.text && !before.text.endsWith('\n') ? '\n' : '';
    const combined = before.text + separator + text;
    if (combined.length > NOTE_LIMIT) return { ok: false, code: 'full' };
    return write(accountId, combined, before);
  }

  return { read, migrate, replace, append };
}

module.exports = { createQuickNotes, NOTE_LIMIT, APPEND_LIMIT, NOTES_FILE, validSavedNote, noteText };
