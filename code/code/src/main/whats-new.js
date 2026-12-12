'use strict';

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

function releaseHighlights(version) {
  return Object.hasOwn(HIGHLIGHTS, version) ? HIGHLIGHTS[version] : [];
}

function isUsable(win) {
  return win && !win.isDestroyed() && !win.isMinimized() && win.isVisible();
}

// Automatic checking still waits for an interactive restored window.
function scheduleReleaseStartup(win, { check, defer = setImmediate }) {
  if (!win || win.isDestroyed() || !check) return;
  const run = () => {
    if (!isUsable(win)) {
      if (!win.isDestroyed()) win.once('focus', run);
      return;
    }
    check(win);
  };
  if (isUsable(win)) defer(run);
  else win.once('focus', run);
}

module.exports = { releaseHighlights, scheduleReleaseStartup };
