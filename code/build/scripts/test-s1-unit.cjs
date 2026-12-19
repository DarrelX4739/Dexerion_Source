'use strict';
// Offline release-candidate checking. Real windows, native installers and
// signed staged upgrades are separate hosted jobs, not represented here.
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const build = path.resolve(__dirname, '..');
const env = { ...process.env, NODE_PATH: [path.join(build, 'node_modules'), process.env.NODE_PATH]
  .filter(Boolean).join(path.delimiter) };
const groups = [
  'account-profile-preservation.cjs early-session-restore.cjs desktop-launch-args.js site-permissions.cjs windows-taskbar-restoration.cjs secret-storage.cjs credential-vault.js credential-fields.js credential-navigation.js sandbox-preload.cjs private-policy.js',
  'release-brand.cjs local-clock.cjs whats-new.cjs updater.cjs updater-settings-dom.cjs installer-journey.cjs',
  'model-ownership.cjs newtab-model-result.cjs settings-model-result.cjs',
  'ai-read-tabs.cjs ai-agent-tab-scope.cjs ai-active-page-binding.cjs page-limit-saves.cjs dexi-native-intents.cjs dexi-conversation-turn.cjs dexi-live-harness.cjs dexi-close-tabs.cjs dexi-native-tasks.cjs dexi-pomodoro.cjs pomo-render.cjs ai-pdf-attachment.cjs first-chat-draft.cjs',
  'draft-sleep.cjs adaptive-power.js power-benchmark-cleanup.cjs matched-resource-evidence.cjs graphics-restart.cjs memory-sweep-fastpath.cjs resource-startup.cjs startup-barrier-evidence.cjs native-bookmark-restart.cjs first-live-paint.cjs snip-preview-retention.cjs snip-window.cjs text-size.cjs ui-zoom.cjs website-zoom.cjs',
  'artifact-menu-focus.cjs report-look.cjs report-text-undo.cjs site-editor.cjs newtab-tasks-live.cjs extension-compat.cjs lucide-shell.cjs zip-runtime.cjs packaged-footprint.cjs',
  'browser-parity.js browser-parity-pages.js first-no-document.js appearance.js onboarding.js preference-transactions.cjs',
  'workspaces.js tab-selection.js split-view.js reader-appearance.js json-view.js search-keywords.js',
  'bookmark-membership.cjs dexi-direct-sidebar.cjs dexi-history-action.cjs dexi-extension-actions.cjs dexi-bookmark-tools.cjs dexi-settings-actions.cjs dexi-browser-tools.cjs dexi-capability-catalog.cjs bookmark-favicon-cap.cjs bookmark-icon-queue.cjs bookmark-transfer.cjs bookmark-editor-focus.cjs sidebar-bookmark-store.cjs recently-closed.cjs saved-sessions.cjs s1-library-integration.cjs library-page-dom.cjs task-references.cjs task-reference-ipc.cjs',
  'command-search.cjs options-menu.cjs history-race.cjs settings-finder.cjs download-delete-order.cjs download-filters.cjs',
  'downloads-progress-reuse.cjs download-transfer-controls.cjs download-routing.js t-rail-reuse.cjs t-bookmarks-bar-reuse.cjs sidebar-tools.js s1-shell-dom.cjs',
];
const repoSuites = [
  'rehearsal/hosted-ref.test.cjs', 'updates/verify-draft.test.cjs', 'updates/stable-predecessor.test.cjs', 'updates/windows-release-trust.test.cjs',
  'updates/windows-download-alias.test.cjs',
  // These fixtures call Linux shell scripts, use Unix file modes and require
  // process.getuid(). They are still exercised in the Linux integration and
  // updater jobs; Windows should never try to emulate them.
  ...(process.platform === 'linux' ? [
    'packaging/linux-installer/install.test.cjs', 'packaging/linux-launcher.test.cjs',
  ] : []),
].map(name => '../../.github/' + name);
for (const args of [
  ['scripts/verify-all.js'],
  ['--test', ...groups.flatMap(group => group.split(' ').map(name => 'scripts/test-' + name)),
    ...repoSuites, 'installer/branded/windows-signing.test.cjs'],
]) {
  const child = spawnSync(process.execPath, args, { cwd: build, env, stdio: 'inherit' });
  if (child.error) throw child.error;
  if (child.status !== 0) process.exit(child.status ?? 1);
}
