'use strict';

const { stopwatchTime } = require('../renderer/sidebar-tools');

const actions = Object.freeze(['status', 'start', 'pause', 'reset']);
// Only these fixed, first-party expressions cross into the trusted shell.
// The provider never supplies source, a selector, a route, or a frame.
const shellCalls = Object.freeze({
  status: 'window.DexSidebarToolSettings?.runStopwatch("status")',
  start: 'window.DexSidebarToolSettings?.runStopwatch("start")',
  pause: 'window.DexSidebarToolSettings?.runStopwatch("pause")',
  reset: 'window.DexSidebarToolSettings?.runStopwatch("reset")',
});
const details = Object.freeze({
  status: ['Check the Stopwatch?', 'Show elapsed time for this window without changing the stopwatch.'],
  start: ['Start the Stopwatch?', 'Start or resume timing in this window without clearing the elapsed time.'],
  pause: ['Pause the Stopwatch?', 'Pause timing in this window and keep the elapsed time.'],
  reset: ['Reset the Stopwatch?', 'Stop timing and clear this window’s elapsed time.'],
});

function describe(args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)
      || Object.keys(args).length !== 1 || !Object.hasOwn(args, 'action') || !actions.includes(args.action)) return null;
  const [title, detail] = details[args.action];
  return { command: { action: args.action }, title, detail: detail + ' Other windows are unaffected.' };
}

const failure = error => ({ ok: false, error });

// Called only after the owner accepted the already validated proposal.
// The caller supplies the standard receipt/cancellation check for this send.
async function run(event, st, command, { isShell, live }) {
  if (!describe(command)) return failure('The stopwatch action was not run.');
  const sender = event?.sender;
  const frame = event?.senderFrame;
  const account = st?.accountId;
  const current = () => {
    try {
      return !st?.private && !st?.preview && st?.accountId === account && sender && frame &&
        sender === st.win?.webContents && !sender.isDestroyed() && sender.mainFrame === frame &&
        isShell(event, st) && live();
    } catch { return false; }
  };
  if (!current() || typeof frame.executeJavaScript !== 'function') return failure('The stopwatch action was not run.');
  const action = command.action;
  let state;
  try {
    state = await frame.executeJavaScript(shellCalls[action]);
  } catch {
    return failure('Could not verify the Stopwatch in this window.');
  }
  if (!current()) return failure('The window changed before the Stopwatch result could be verified.');
  if (typeof state?.running !== 'boolean' || !Number.isSafeInteger(state.elapsedMs) || state.elapsedMs < 0
      || (action === 'start' && !state.running) || (action === 'pause' && state.running)
      || (action === 'reset' && (state.running || state.elapsedMs !== 0))) {
    return failure('Could not verify the Stopwatch in this window.');
  }
  const elapsed = stopwatchTime(state.elapsedMs);
  const status = state.running ? 'running' : 'stopped';
  return {
    ok: true,
    result: 'The Stopwatch is ' + status + ' at **' + elapsed + '** in this window.',
    summary: action === 'status' ? 'Checked the Stopwatch' : 'Updated the Stopwatch',
  };
}

module.exports = { actions, describe, run };
