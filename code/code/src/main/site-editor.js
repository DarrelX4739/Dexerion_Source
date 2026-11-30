'use strict';
// An editor may read or commit only the site message originally opened for it.
// Drafts are window-local, weakly keyed to that message, and never persisted.
const { LIMITS, safeSitePath } = require('./ai-artifacts');
const { applySourceEdit } = require('./ai-artifact-edit');
function validateFiles(files, draft = false) {
  if (!Array.isArray(files) || !files.length || files.length > LIMITS.siteFiles) return 'Choose between 1 and ' + LIMITS.siteFiles + ' files.';
  let size = 0;
  const paths = new Set();
  for (const f of files) {
    if (!f || typeof f.path !== 'string' || !f.path || safeSitePath(f.path) !== f.path || !/\.(html?|css|js|mjs|json|svg|txt|md|xml)$/i.test(f.path)) return 'Use a supported relative file path.';
    if (paths.has(f.path.toLowerCase())) return 'Choose a different name for each file.';
    paths.add(f.path.toLowerCase());
    if (typeof f.content !== 'string' || f.content.length > LIMITS.siteFileChars || (size += f.content.length) > LIMITS.siteFileTotal) return 'The source exceeds the editor size limit.';
    if (!draft && !f.content.trim()) return 'Add content to ' + f.path + ' or remove the empty file.';
  }
  return '';
}
const version = (art) => Number(art?.version) || 1;
function save(current, payload) {
  if (!current || current.kind !== 'site' || payload?.baseVersion !== version(current)) return { ok: false, error: 'This website changed elsewhere. Your draft has not been overwritten. Copy your edits or reload the saved version.' };
  const error = validateFiles(payload.files);
  if (error) return { ok: false, error };
  const result = applySourceEdit(current, { files: payload.files, note: 'edited in Code' });
  if (result.ok) {
    // The general generator tolerates partial results and trims whitespace.
    // Human edits must never silently drop a file, truncate or trim its source.
    if (result.artifact.files?.length !== payload.files.length || result.artifact.files.some((f, i) => f.path !== payload.files[i].path || f.content !== payload.files[i].content.trim())) return { ok: false, error: 'The complete source could not be preserved. No changes were saved.' };
    result.artifact.files = payload.files.map(({path, content}) => ({path, content}));
  }
  return result;
}
// Compact mode is local to Code; other overlays keep their normal docking.
function presentation({ width, dock, aiOpen, chatSelected }) {
  const compact = dock.width < 360;
  const canSwitch = compact && aiOpen;
  const chatVisible = canSwitch && chatSelected === true;
  return {
    canSwitch,
    chatVisible,
    coversChat: canSwitch && !chatVisible,
    bounds: compact ? { ...dock, x: 0, width } : dock,
  };
}
module.exports = { validateFiles, save, presentation };
