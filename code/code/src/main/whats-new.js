'use strict';

const { releaseIdentity } = require('./branding');

// Keep highlights tied to their release. When shipping a new version, add
// its verified highlights here; never replay old notes under a new number.
const HIGHLIGHTS = Object.freeze({
  '1.0.0': Object.freeze([
    'Ask Dexi to add dated tasks or run a Focus Timer session in plain language.',
    'Open Code on a Dexi website to edit its files and preview the saved changes beside the chat.',
    'Save the current article to your Reading List or take a snapshot of a named workspace from Dexi.',
    'Switch between light and dark appearance across the sidebar and address bar.',
  ]),
});

function isNewer(version, lastSeen) {
  const before = releaseIdentity(lastSeen).version;
  if (!before) return true;
  const a = version.split('.').map(Number);
  const b = before.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return false;
}

function releaseNotice(version, lastSeen) {
  const identity = releaseIdentity(version);
  if (!identity.version || !isNewer(identity.version, lastSeen)) return null;
  const highlights = HIGHLIGHTS[identity.version];
  const detail = highlights
    ? highlights.map(item => '• ' + item).join('\n\n')
    : 'There are no highlights bundled with this version.';
  return { type: 'info', title: 'What’s New', message: `What’s New in ${identity.name}`,
    detail, buttons: ['Got it'], defaultId: 0, cancelId: 0, noLink: true };
}

// One attempt per process, one acknowledged notice per numeric release for
// the whole local profile, not once per tab/window or account.
function createReleaseNotice({ version, readSeen, saveSeen, show }) {
  let pending = null;
  return function showOnce(parent) {
    if (pending) return pending;
    if (!isUsable(parent)) {
      return Promise.resolve(false);
    }
    pending = Promise.resolve().then(async () => {
      if (!isUsable(parent)) return false;
      const notice = releaseNotice(version, readSeen());
      if (!notice) return false;
      const result = await show(parent, notice);
      if (result?.response !== 0 || parent.isDestroyed()) return false;
      // A newly imported or migrated settings value must not move backward
      // while the dialog was open.
      if (!isNewer(version, readSeen())) return false;
      return saveSeen(version) === true;
    }).catch(() => false);
    return pending;
  };
}

function isUsable(win) {
  return win && !win.isDestroyed() && !win.isMinimized() && win.isVisible();
}

// Start only after the first restored interactive window. Don't cover a
// requested URL or block the updater if the OS cannot present this dialog.
function scheduleReleaseStartup(win, { notice, hasLaunchTarget = () => false, check, defer = setImmediate }) {
  if (!win || win.isDestroyed() || (!notice && !check)) return;
  const run = async () => {
    if (!isUsable(win)) {
      if (!win.isDestroyed()) win.once('focus', run);
      return;
    }
    if (notice && !hasLaunchTarget()) {
      try { await notice(win); } catch {}
    }
    if (check && !win.isDestroyed()) check(win);
  };
  if (isUsable(win)) defer(run);
  else win.once('focus', run);
}

module.exports = { createReleaseNotice, releaseNotice, scheduleReleaseStartup };
