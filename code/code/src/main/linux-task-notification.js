'use strict';

// Electron's Linux libnotify call can wait synchronously for the session
// daemon. Keep it in one on-demand child, never in the browser's Tasks IPC.
// Keep its bus sender until quit: some desktops remove accepted notifications
// when the sender disconnects, so do not exit/reopen per successful notice.
const { spawn } = require('node:child_process');
const { mkdtemp, rm } = require('node:fs/promises');
const { homedir, tmpdir } = require('node:os');
const path = require('node:path');

const WORKER_FLAG = '--dexerion-task-notification-worker';
const WORKER_HOME = 'DEXERION_TASK_NOTIFICATION_HOME';
const MAX_QUEUED = 24;
const WATCHDOG_MS = 30000;
const QUIT_GRACE_MS = 1500;
const PACKET_BYTES = 2048;

function workerRequested(argv = process.argv, env = process.env, platform = process.platform) {
  const home = env[WORKER_HOME];
  return platform === 'linux' && argv.at(-1) === WORKER_FLAG &&
    typeof home === 'string' && path.isAbsolute(home) && argv.at(-2) === '--user-data-dir=' + home &&
    /^dexerion-notification-[A-Za-z0-9]{6}$/.test(path.basename(home));
}

function childEnvironment(parent, home) {
  // Session/display and packaged libraries only. No API settings, inherited
  // debugging flags, Node overrides or updater/profile environment.
  const env = { HOME: home, XDG_CONFIG_HOME: home, XDG_CACHE_HOME: home, XDG_DATA_HOME: home, [WORKER_HOME]: home };
  for (const key of ['DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'DBUS_SESSION_BUS_ADDRESS', 'XDG_RUNTIME_DIR',
    'XDG_CURRENT_DESKTOP', 'XDG_SESSION_TYPE', 'XDG_DATA_DIRS', 'XDG_CONFIG_DIRS', 'GDK_BACKEND',
    'GSETTINGS_SCHEMA_DIR', 'CHROME_DESKTOP', 'LANG', 'LANGUAGE', 'LC_ALL', 'LC_CTYPE', 'LD_LIBRARY_PATH', 'ELECTRON_USE_UBUNTU_NOTIFIER']) {
    if (typeof parent[key] === 'string') env[key] = parent[key];
  }
  if (!env.XAUTHORITY && env.DISPLAY) env.XAUTHORITY = path.join(homedir(), '.Xauthority');
  return env;
}

async function* lines(stream) {
  stream.setEncoding('utf8');
  let buffer = '';
  for await (const chunk of stream) {
    buffer += chunk;
    if (Buffer.byteLength(buffer) > PACKET_BYTES) throw new Error('Invalid reminder packet.');
    let at;
    while ((at = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, at);
      buffer = buffer.slice(at + 1);
      yield line;
    }
  }
  if (buffer) throw new Error('Incomplete reminder packet.');
}

async function runWorker(app, Notification, { input = process.stdin, output = process.stdout, env = process.env } = {}) {
  const reply = text => new Promise((resolve, reject) => output.write(text + '\n', err => err ? reject(err) : resolve()));
  try {
    // No normal startup, profile, protocol, lock, renderer, updater or UI.
    // The parent also supplied this private directory as --user-data-dir.
    app.setPath('userData', env[WORKER_HOME]);
    app.setName(require('./branding').BRAND.name);
    app.disableHardwareAcceleration();
    output.on?.('error', () => app.exit(1));
    await app.whenReady();
    await reply('ready');
    let lastTicket = 0;
    for await (const line of lines(input)) {
      const row = JSON.parse(line);
      if (!row || typeof row !== 'object' || Object.keys(row).length !== 3 ||
          !Number.isSafeInteger(row.ticket) || row.ticket <= lastTicket ||
          !['due', 'pre'].includes(row.kind) || typeof row.body !== 'string' ||
          !row.body.trim() || row.body.length > 200) throw new Error('Invalid reminder request.');
      lastTicket = row.ticket;
      const accepted = await new Promise(resolve => {
        try {
          const notice = new Notification({
            title: row.kind === 'due' ? 'Dexerion Tasks — due now' : 'Dexerion Tasks — due in 30 minutes',
            body: row.body.replaceAll('\0', '\ufffd'),
          });
          notice.once('show', () => resolve(true));
          notice.once('failed', () => resolve(false));
          notice.show();
        } catch { resolve(false); }
      });
      // Protocol acceptance only: the daemon may decide not to show a toast.
      await reply(row.ticket + ':' + Number(accepted));
    }
    app.exit(0);
  } catch { app.exit(1); }
}

function createNotifier({ app, launch = spawn, makeTemp = mkdtemp, remove = rm,
  executable = process.execPath, env = process.env, temp = tmpdir(), schedule = setTimeout, clear = clearTimeout }) {
  const queue = [];
  let broker = null, closing = false, sequence = 0;
  const settle = (job, value) => { if (job && !job.cancelled) try { job.settle(value); } catch {} };
  const discardQueue = () => { for (const job of queue.splice(0)) settle(job, false); };
  function stop(owner) {
    if (owner.stopping) return;
    owner.stopping = true;
    clear(owner.timer);
    try { owner.child?.kill('SIGKILL'); } catch {}
  }
  async function exited(owner) {
    if (broker !== owner || owner.exited) return;
    owner.exited = true;
    clear(owner.timer);
    if (!closing) settle(owner.job, false);
    if (!owner.ready) discardQueue(); // An unavailable runtime must not spin up per queued task.
    if (owner.home) try { await remove(owner.home, { recursive: true, force: true }); } catch {}
    if (broker !== owner) return;
    broker = null;
    owner.afterCleanup?.();
    pump();
  }
  function watchdog(owner) {
    clear(owner.timer);
    owner.timer = schedule(() => stop(owner), WATCHDOG_MS);
    owner.timer?.unref?.();
  }
  async function receive(owner) {
    try {
      for await (const line of lines(owner.child.stdout)) {
        if (broker !== owner || owner.stopping || owner.exited) return;
        if (!owner.ready) {
          if (line !== 'ready') break;
          owner.ready = true;
          clear(owner.timer);
        } else {
          const ack = /^(\d{1,16}):([01])$/.exec(line);
          const job = owner.job;
          if (!ack || !job || Number(ack[1]) !== job.ticket) break;
          clear(owner.timer);
          owner.job = null;
          settle(job, ack[2] === '1');
        }
        pump();
      }
    } catch { /* A broken private transport cannot confirm delivery. */ }
    if (!closing) stop(owner);
  }
  async function start(owner) {
    try {
      owner.home = await makeTemp(path.join(temp, 'dexerion-notification-'));
      if (closing) { await exited(owner); return; }
      const args = [...(app.isPackaged ? [] : [app.getAppPath()]), '--user-data-dir=' + owner.home, WORKER_FLAG];
      owner.child = launch(executable, args, {
        env: childEnvironment(env, owner.home), shell: false, stdio: ['pipe', 'pipe', 'ignore'],
      });
      owner.child.once('error', () => stop(owner));
      owner.child.once('close', () => { void exited(owner); });
      owner.child.stdin.on('error', () => stop(owner));
      watchdog(owner);
      void receive(owner);
    } catch { if (owner.child) stop(owner); else await exited(owner); }
  }
  function pump() {
    if (closing || !queue.length) return;
    if (!broker) {
      broker = { home: null, child: null, job: null, ready: false, timer: null };
      void start(broker);
      return;
    }
    const owner = broker;
    if (!owner.ready || owner.job || owner.stopping || owner.exited) return;
    while (queue.length) {
      const job = queue.shift();
      if (job.cancelled) continue;
      let packet;
      // Recheck account, task and phase after the previous notice. The
      // callback stamps this notice's own ACK window just before delivery.
      try { packet = job.begin(); } catch { settle(job, false); continue; }
      if (!packet || job.cancelled) continue;
      job.ticket = ++sequence;
      owner.job = job;
      watchdog(owner);
      try { owner.child.stdin.write(JSON.stringify({ ...packet, ticket: job.ticket }) + '\n'); }
      catch { stop(owner); }
      return;
    }
  }
  app.once('will-quit', event => {
    closing = true;
    queue.length = 0;
    const owner = broker;
    if (!owner) return;
    // This once-listener is already removed. If another handler (e.g. the
    // updater) owns shutdown, never start a second quit or cut off its handoff.
    if (typeof event?.preventDefault === 'function' && !event.defaultPrevented && app.listenerCount('will-quit') === 0) {
      event.preventDefault();
      let waiting = true;
      const finish = () => {
        if (!waiting) return;
        waiting = false;
        clear(deadline);
        // Run after Electron has left the canceled will-quit dispatch.
        setImmediate(() => app.quit());
      };
      const deadline = schedule(() => { stop(owner); finish(); }, QUIT_GRACE_MS);
      owner.afterCleanup = finish;
    }
    if (!owner.child || owner.exited) return;
    if (owner.ready && !owner.job && !owner.stopping) {
      try { owner.child.stdin.end(); } catch { stop(owner); }
    } else stop(owner);
  });
  return (begin, onResult) => {
    if (closing || queue.length >= MAX_QUEUED) return null;
    const job = { begin, settle: onResult, cancelled: false };
    queue.push(job);
    pump();
    return () => {
      // A canceled in-flight notice cannot settle the task, but canceling an
      // edit does not kill the bus sender and dismiss other accepted toasts.
      job.cancelled = true;
      const index = queue.indexOf(job);
      if (index >= 0) queue.splice(index, 1);
    };
  };
}
module.exports = { createNotifier, runWorker, workerRequested };
