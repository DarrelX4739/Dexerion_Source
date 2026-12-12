'use strict';
// The exact hosted review browser, on its own D-Bus session. Source by default;
// the explicitly opted-in staged portable AppImage has a separate receipt.
// This file is outside ordinary Playwright discovery.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { createHash, randomBytes } = require('node:crypto');
const { performance } = require('node:perf_hooks');

const build = path.resolve(__dirname, '..');
const script = path.join(__dirname, 'task-notification-private-service.py');
const receiptPath = path.join(build, 'task-notifications-linux.json');
const packagedReceiptPath = path.join(build, 'task-notifications-linux-appimage.json');
const rehearsalRoot = path.resolve(build, '../..');
const packagedVersion = '1.0.0';
const branch = 'refs/heads/review/dec07-native-qa';
const tags = ['withheld', 'delayed', 'immediate', 'refused', 'restart'];
const phases = ['private-bus-verified', 'peer-live-before-registered', 'name-registered',
  'withheld-notify-received', 'peer-task-ipc-completed', 'peer-task-file-verified-before-ack',
  'delayed-and-immediate-accepted', 'source-flags-verified', 'restart-positive-control-no-duplicate'];
const packedPhases = [phases[0], 'packaged-fixture-verified', 'packaged-initial-runtime-and-updater-verified',
  ...phases.slice(1, -1), 'packaged-restart-runtime-and-updater-verified', phases.at(-1), 'packaged-artifact-unchanged-after-close'];
const digestPattern = /^[a-f0-9]{64}$/;
const appImageName = 'browser.AppImage';
const packedFlags = ['no-sandbox', 'disable-namespace-sandbox', 'disable-seccomp-filter-sandbox',
  'disable-setuid-sandbox', 'disable-web-security'];

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

function ciOnly() {
  assert(process.platform === 'linux' && process.env.GITHUB_ACTIONS === 'true' &&
    process.env.RUNNER_OS === 'Linux' && process.env.GITHUB_REF === branch &&
    process.env.DEX_E2E_PRIVATE_NOTIFICATIONS === '1', 'Expected the opted-in hosted Linux review lane');
  const packaged = packageMode(process.env);
  if (packaged) {
    require(path.join(rehearsalRoot, '.github/rehearsal/hosted-ref.cjs')).requireHostedRehearsal();
    assert.notEqual(process.getuid(), 0, 'Only a non-root AppImage launch can be qualified');
    for (const key of ['ELECTRON_DISABLE_SANDBOX', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_NO_ASAR'])
      assert(!process.env[key], 'Packaged fixture cannot inherit a loader or sandbox override');
  }
  assert.match(process.env.GITHUB_SHA || '', /^[a-f0-9]{40}$/);
  assert.match(process.env.GITHUB_RUN_ID || '', /^[1-9]\d{0,19}$/);
  return packaged;
}

function packageMode(env) {
  const flag = env.DEX_E2E_PRIVATE_NOTIFICATIONS_PACKAGED;
  const packaged = flag === '1';
  assert(!flag || packaged, 'Unrecognized packaged witness mode');
  assert.equal(Boolean(env.DEX_E2E_PACKAGED_EXECUTABLE), packaged, 'Packaged witness and exact executable must be opted into together');
  return packaged;
}

function packedIdentity(runNumber, source) {
  assert.match(runNumber || '', /^[1-9]\d{0,15}$/);
  const numericBuild = Number(runNumber) * 256; // staged slot a has DEX_MATRIX_INDEX=0
  assert(Number.isSafeInteger(numericBuild));
  assert.match(source, /^[a-f0-9]{40}$/);
  return { source, version: packagedVersion, build: numericBuild };
}

function selectFixture(runnerTemp, imagePath) {
  const slot = path.join(runnerTemp, 'dex-rehearsal', 'a');
  const image = path.join(slot, appImageName);
  assert.equal(imagePath, image, 'Only the exact slot a portable AppImage can be launched');
  return { slot, image, stampPath: path.join(slot, 'update-build-info.json') };
}

function ownedFileStat(stat, mode = 0) {
  assert(stat.isFile() && stat.uid === process.getuid() && stat.nlink === 1 && (stat.mode & 0o022) === 0);
  assert((stat.mode & mode) === mode);
  return stat;
}

const hashBytes = buffer => createHash('sha256').update(buffer).digest('hex');
async function imageDigest(image) {
  assert.equal(await fs.realpath(image), image);
  const file = await fs.open(image, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = ownedFileStat(await file.stat(), 0o100);
    assert(stat.size > 0 && stat.size <= 1024 ** 3);
    const hash = createHash('sha256'), chunk = Buffer.allocUnsafe(1024 ** 2);
    for (let at = 0; at < stat.size;) {
      const { bytesRead } = await file.read(chunk, 0, Math.min(chunk.length, stat.size - at), at);
      assert(bytesRead > 0, 'Staged AppImage changed while hashing');
      hash.update(chunk.subarray(0, bytesRead));
      at += bytesRead;
    }
    const after = ownedFileStat(await fs.lstat(image), 0o100);
    for (const key of ['dev', 'ino', 'size', 'mtimeMs', 'ctimeMs']) assert.equal(after[key], stat[key]);
    return { appImageBytes: stat.size, appImageSha256: hash.digest('hex') };
  } finally { await file.close(); }
}

function requireStamp(stamp, expected) {
  assert.deepEqual({ source: stamp?.source, version: stamp?.version, build: stamp?.build }, expected);
}

async function loadPortableFixture(runnerTemp, identity) {
  const f = selectFixture(runnerTemp, process.env.DEX_E2E_PACKAGED_EXECUTABLE);
  for (const dir of [path.dirname(f.slot), f.slot]) {
    const stat = await fs.lstat(dir);
    assert(stat.isDirectory() && stat.uid === process.getuid() && (stat.mode & 0o022) === 0);
  }
  assert.equal(await fs.realpath(f.slot), f.slot);
  // AppImage runtimes may otherwise redirect HOME/XDG_CONFIG_HOME to these siblings.
  for (const suffix of ['.home', '.config'])
    await assert.rejects(fs.lstat(f.image + suffix), { code: 'ENOENT' });
  const details = packedIdentity(process.env.GITHUB_RUN_NUMBER, identity.candidateSha);
  const stampStat = ownedFileStat(await fs.lstat(f.stampPath));
  assert(stampStat.size > 0 && stampStat.size <= 4096);
  const stamp = await fs.readFile(f.stampPath);
  requireStamp(JSON.parse(stamp), details);
  const appRun = await fs.readFile(path.join(rehearsalRoot, '.github/packaging/appimage-launcher.sh'));
  const receipt = { fixture: 'staged-a-portable', mode: 'extract-and-run', ...await imageDigest(f.image),
    embeddedStampSha256: hashBytes(stamp), appRunSha256: hashBytes(appRun), ...details };
  return { image: f.image, receipt };
}

function requireRuntimePaths(runtime, image) {
  assert.equal(runtime.appIsPackaged, true);
  assert.equal(runtime.version, packagedVersion);
  assert.equal(runtime.platform, 'linux');
  assert.equal(runtime.arch, 'x64');
  assert.equal(runtime.sandbox, true);
  assert.equal(runtime.sandboxEnv, false);
  assert.equal(runtime.extractAndRun, true);
  assert.equal(runtime.managedHint, false);
  assert(path.isAbsolute(runtime.executable) && path.normalize(runtime.executable) === runtime.executable);
  assert.equal(path.basename(runtime.executable), 'dexerion-bin');
  const root = path.dirname(runtime.executable);
  assert.equal(runtime.resources, path.join(root, 'resources'));
  assert.equal(runtime.archive, path.join(root, 'resources', 'app.asar'));
  if (runtime.image) assert.equal(runtime.image, image, 'AppImage launcher identity must match the exact portable file');
  return root;
}

const rpc = (win, channel, ...params) => win.evaluate(([name, args]) => window.dexerion.invoke(name, ...args), [channel, params]);

async function verifyPackagedLaunch(owned, fixture) {
  const runtime = await owned.app.evaluate(({ app }, switches) => ({
    appIsPackaged: app.isPackaged, version: app.getVersion(), platform: process.platform, arch: process.arch,
    executable: process.execPath, archive: app.getAppPath(), resources: process.resourcesPath,
    image: process.env.APPIMAGE || null, appDir: process.env.APPDIR || null,
    extractAndRun: process.env.APPIMAGE_EXTRACT_AND_RUN === '1', managedHint: Boolean(process.env.DEXERION_INSTALLED_APPIMAGE),
    home: process.env.HOME, configHome: process.env.XDG_CONFIG_HOME, temp: process.env.TMPDIR,
    sandbox: !switches.some(s => app.commandLine.hasSwitch(s)), sandboxEnv: Boolean(process.env.ELECTRON_DISABLE_SANDBOX),
  }), packedFlags);
  assert.deepEqual([runtime.home, runtime.configHome, runtime.temp], [process.env.HOME, process.env.XDG_CONFIG_HOME, process.env.TMPDIR]);
  const liveRoot = requireRuntimePaths(runtime, fixture.image);
  assert.equal(path.dirname(liveRoot), process.env.TMPDIR, 'Expected an AppImage extraction in the owned private temp directory');
  assert.equal(await fs.realpath(liveRoot), liveRoot);
  if (runtime.appDir) assert.equal(await fs.realpath(runtime.appDir), liveRoot);
  const dirStat = await fs.lstat(liveRoot);
  assert(dirStat.isDirectory() && dirStat.uid === process.getuid() && (dirStat.mode & 0o022) === 0);
  const appRun = path.join(liveRoot, 'AppRun');
  ownedFileStat(await fs.lstat(runtime.executable), 0o100);
  ownedFileStat(await fs.lstat(appRun), 0o100);
  ownedFileStat(await fs.lstat(runtime.archive));
  assert.equal(await fs.realpath(runtime.archive), runtime.archive);
  assert.equal(hashBytes(await fs.readFile(appRun)), fixture.receipt.appRunSha256);
  const { extractFile } = require('@electron/asar');
  const embedded = extractFile(runtime.archive, 'update-build-info.json');
  assert.equal(hashBytes(embedded), fixture.receipt.embeddedStampSha256);
  requireStamp(JSON.parse(embedded), { source: fixture.receipt.source, version: packagedVersion, build: fixture.receipt.build });

  await requirePortableUpdaterOff(owned);
  return { appIsPackaged: true, executable: 'dexerion-bin', archive: 'resources/app.asar',
    imageEnvironment: runtime.image ? 'present-and-matched' : 'not-exposed', managedUpdaterSupported: false, shellSandbox: true };
}

async function requirePortableUpdaterOff(owned) {
  // Only the actual, presented Settings child may read the guarded status.
  // The portable name plus absent installer hint are independently enforced;
  // seeded autoUpdate:false also prevents automatic traffic if startup failed this check.
  const { win } = owned;
  const state = () => rpc(win, 'dex:get-state');
  const initialTabs = (await poll(async () => {
    const tabs = (await state()).tabs;
    return tabs?.length ? tabs : null;
  }, 9000, 'Booted owned package shell')).map(tab => tab.id);
  const owner = await owned.app.browserWindow(win);
  const url = 'dexerion://settings?section=auto-update';
  let tab;
  try {
    assert.equal(await owner.evaluate(w => w.webContents.getLastWebPreferences().sandbox), true);
    tab = await rpc(win, 'dex:new-tab', url, false);
    assert(typeof tab === 'string' && !initialTabs.includes(tab));
    const status = await poll(() => owner.evaluate(async (w, target) => {
      if (w.isDestroyed() || !w.isVisible()) return null;
      const views = w.contentView.children.filter(v => v.getVisible?.() && !v.webContents?.isDestroyed() &&
        v.webContents?.getURL() === target && v.webContents.mainFrame?.url === target);
      if (views.length !== 1 || views[0].webContents.isLoadingMainFrame()) return null;
      return views[0].webContents.executeJavaScript(
        'typeof window.dexerion?.invoke === "function" ? window.dexerion.invoke("dex:update-status") : null');
    }, url), 9000, 'Owned packaged Settings updater status');
    assert.deepEqual(status, { supported: false, build: null, busy: false });
  } finally {
    try {
      if (typeof tab === 'string' && !initialTabs.includes(tab)) await rpc(win, 'dex:close-tab', tab);
    } finally { await owner.dispose(); }
  }
  await poll(async () => {
    const ids = (await state()).tabs.map(tab => tab.id);
    return initialTabs.every(id => ids.includes(id)) && !ids.includes(tab);
  }, 4000, 'Retained package shell after closing only the test Settings tab');
}

function ownedAddress(address, socket) {
  if (typeof address !== 'string' || !/^unix:/.test(address) || address.includes(';')) return false;
  const entries = address.slice(5).split(',');
  if (entries.some(x => !/^path=.+$|^guid=[a-f0-9]{32}$/i.test(x))) return false;
  const paths = entries.filter(x => x.startsWith('path='));
  if (paths.length !== 1 || entries.filter(x => x.startsWith('guid=')).length > 1) return false;
  try { return decodeURIComponent(paths[0].slice(5)) === socket; } catch { return false; }
}

function validateSuccess(result, identity, expectedPackage = null) {
  assert.equal(result.schemaVersion, 1);
  assert.equal(result.status, 'pass');
  assert.equal(result.candidateSha, identity.candidateSha);
  assert.equal(result.githubRunId, identity.githubRunId);
  assert.deepEqual(result.phases, expectedPackage ? packedPhases : phases);
  for (const field of ['sandboxed', 'privateBus', 'retainedFirstAccount', 'peerBeforeAck', 'positiveAfterRestart'])
    assert.equal(result[field], true);
  assert.deepEqual(result.acceptedCounts, { delayed: 1, immediate: 1, restart: 1 });
  assert.equal(result.withheldRefusedAfterPeer, true);
  assert.deepEqual(result.senderContinuity, { initialSame: true, initialStillConnected: true,
    restartDifferent: true, initialGoneAfterRestart: true, restartConnected: true });
  assert.deepEqual(result.unsettled, { withheldFlag: false, refusedFlag: false, observedServiceRefusal: true,
    clientTimeoutProven: false });
  if (!expectedPackage) { assert.equal(result.packaged, undefined); return; }
  const packed = result.packaged;
  assert.equal(packed.fixture, 'staged-a-portable');
  assert.equal(packed.mode, 'extract-and-run');
  requireStamp(packed, expectedPackage);
  for (const field of ['appImageSha256', 'embeddedStampSha256', 'appRunSha256']) assert.match(packed[field], digestPattern);
  assert(Number.isSafeInteger(packed.appImageBytes) && packed.appImageBytes > 0 && packed.appImageBytes <= 1024 ** 3);
  assert.equal(packed.bytesUnchanged, true);
  for (const boot of [packed.initial, packed.restart]) {
    assert.deepEqual(boot, { appIsPackaged: true, executable: 'dexerion-bin', archive: 'resources/app.asar',
      imageEnvironment: boot.imageEnvironment, managedUpdaterSupported: false, shellSandbox: true });
    assert(['present-and-matched', 'not-exposed'].includes(boot.imageEnvironment));
  }
}

function limit(promise, ms, name) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(name + ' exceeded its fixture deadline')), ms);
  })]).finally(() => clearTimeout(timer));
}

async function poll(fn, ms, label) {
  const stop = performance.now() + ms;
  while (true) {
    const value = await fn();
    if (value) return value;
    if (performance.now() > stop) throw new Error(label + ' was not observed');
    await delay(50);
  }
}

function exited(proc) {
  return new Promise(resolve => {
    proc.once('error', () => resolve({ code: 127, signal: null }));
    proc.once('exit', (code, signal) => resolve({ code, signal }));
  });
}

async function stopApp(run) {
  if (!run) return;
  const proc = run.app.process();
  try { await limit(run.app.close(), 8500, 'Owned Electron close'); }
  finally { if (proc?.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL'); }
}

function startService(nonce, socket) {
  const child = spawn('/usr/bin/python3', [script, nonce, socket], { stdio: ['pipe', 'pipe', 'inherit'] });
  const exit = exited(child), events = [];
  let fragment = '', broken = false;
  child.stdin.on('error', () => { broken = true; });
  child.stdout.setEncoding('utf8').on('data', chunk => {
    if (broken) return;
    fragment += chunk;
    if (fragment.length > 16000) { broken = true; return; }
    for (let i = fragment.indexOf('\n'); i !== -1; i = fragment.indexOf('\n')) {
      const line = fragment.slice(0, i); fragment = fragment.slice(i + 1);
      try {
        const row = JSON.parse(line);
        if (!row || typeof row !== 'object' || events.length >= 80 ||
            !['listening-private-session', 'registered', 'requested', 'accepted', 'refused', 'peer-durable-confirmed',
              'live-sender-proof', 'restart-sender-proof'].includes(row.kind))
          throw new Error('unrecognised service event');
        if (['requested', 'accepted', 'refused'].includes(row.kind) &&
            (!tags.includes(row.tag) || !Number.isSafeInteger(row.ordinal) || row.ordinal < 1))
          throw new Error('unrecognised notice event');
        events.push({ ...row, observedAtMs: Math.round(performance.now()) });
      } catch { broken = true; return; }
    }
  });
  const check = () => {
    if (broken || child.exitCode !== null || child.signalCode !== null)
      throw new Error('The owned private notification service failed');
  };
  return {
    send(op) { check(); child.stdin.write(JSON.stringify({ op }) + '\n'); },
    all(kind, tag) { check(); return events.filter(row => row.kind === kind && (tag === undefined || row.tag === tag)); },
    async close() {
      if (child.exitCode === null && child.signalCode === null && !broken) child.stdin.end('{"op":"stop"}\n');
      try { await limit(exit, 2200, 'Owned service close'); }
      catch { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); }
    },
  };
}

function fields(minutesFromNow) {
  const local = new Date(Date.now() + minutesFromNow * 60000);
  const pad = n => String(n).padStart(2, '0');
  return {date: local.getFullYear() + '-' + pad(local.getMonth()+1) + '-' + pad(local.getDate()),
    time: pad(local.getHours()) + ':' + pad(local.getMinutes())};
}

async function isolated(root, identity, packaged) {
  const progress = { schemaVersion: 1, ...identity, status: 'failed', phases: [] };
  const profile = path.join(root, 'profile');
  const socket = path.join(root, 'bus.sock');
  const step = phase => { progress.phases.push(phase); process.stdout.write('[private-notification] '+phase+'\n'); };
  let service, run, fixture, stage = 'session-safety';
  try {
    const dirStat = await fs.lstat(root), sockStat = await fs.lstat(socket);
    assert(dirStat.isDirectory() && dirStat.uid === process.getuid() && (dirStat.mode & 0o077) === 0);
    assert(sockStat.isSocket() && sockStat.uid === process.getuid());
    assert(ownedAddress(process.env.DBUS_SESSION_BUS_ADDRESS, socket), 'No owned private bus address');
    progress.privateBus = true;
    step('private-bus-verified');
    if (packaged) {
      stage = 'packaged-fixture';
      fixture = await loadPortableFixture(path.dirname(root), identity);
      progress.packaged = fixture.receipt;
      step('packaged-fixture-verified');
    }

    stage = 'launch';
    const { launchDexerion } = require('../e2e/app');
    const lock = JSON.parse(await fs.readFile(path.join(build, 'package-lock.json'), 'utf8'));
    const requiredElectron = lock.packages['node_modules/electron'].version;
    progress.electronVersion = requiredElectron;
    const launch = async () => {
      const owned = await launchDexerion({ profile, attempts: 1, chromiumSandbox: true });
      try {
        assert.deepEqual(await owned.app.evaluate(({ app }) => ({
          profile: app.getPath('userData'), electron: process.versions.electron,
          sandbox: !app.commandLine.hasSwitch('no-sandbox') && !app.commandLine.hasSwitch('disable-web-security'),
        })), { profile, electron: requiredElectron, sandbox: true });
        return owned;
      } catch (error) { await stopApp(owned); throw error; }
    };
    const nonce = randomBytes(8).toString('hex');
    const title = kind => 'DexNotify_' + nonce + '_' + kind;
    const accountOf = win => rpc(win, 'dex:get-state').then(s => s.account?.id);
    const store = async id => {
      assert.match(id, /^[a-zA-Z0-9_-]{1,80}$/);
      return JSON.parse(await fs.readFile(path.join(profile, 'Accounts', id, 'tasks.json'), 'utf8'));
    };
    await fs.mkdir(profile, { mode: 0o700 });
    await fs.writeFile(path.join(profile, 'settings.json'), JSON.stringify({
      onboardingDecision: 'finished', restoreSession: false, welcomeDaily: false,
      ...(packaged ? { autoUpdate: false } : {}),
    }));
    service = startService(nonce, socket);
    const observe = (kind, tag, ms) => poll(() => service.all(kind, tag).at(0), ms, kind + (tag ? ':' + tag : ''));
    await observe('listening-private-session', undefined, 7000);
    run = await launch();
    if (fixture) {
      stage = 'packaged-initial-runtime';
      progress.packaged.initial = await verifyPackagedLaunch(run, fixture);
      step('packaged-initial-runtime-and-updater-verified');
    }
    progress.sandboxed = true;
    const { app, win: primary } = run;
    assert.equal(await accountOf(primary), 'default');
    assert.equal((await rpc(primary,'dex:ai-status')).hasKey, false);
    const peerAccount = await rpc(primary, 'dex:account-create', { name: 'Owned notification peer' });
    assert(peerAccount.id !== 'default');
    const [peer] = await Promise.all([
      app.waitForEvent('window', { timeout: 12000 }),
      rpc(primary, 'dex:account-switch', peerAccount.id),
    ]);
    await peer.waitForURL(url => url.protocol === 'file:' && url.pathname.endsWith('/renderer/shell.html'), { timeout: 12000 });
    await poll(async () => await accountOf(peer) === peerAccount.id, 7000, 'Owned peer account');
    assert.deepEqual(await limit(rpc(peer, 'dex:tasks-list'), 3500, 'Peer Tasks before delayed registration'), []);
    assert.equal(service.all('registered').length, 0);
    step('peer-live-before-registered');

    stage = 'notification-registration';
    service.send('register');
    await observe('registered', undefined, 7000);
    step('name-registered');
    const overdue = fields(-5);
    const future = fields(7 * 24 * 60);
    await limit(Promise.all(tags.slice(0, -1).map(tag =>
      rpc(primary, 'dex:tasks-add', { title: title(tag), ...overdue }))), 6500, 'Stage owned overdue fixture Tasks');
    stage = 'hold-started';
    const held = await observe('requested', 'withheld', 43000);
    assert.equal(held.ordinal, 1);
    step('withheld-notify-received');

    stage = 'peer-write-while-notify-held';
    const peerTitle = 'Owned peer future task, no notification';
    const peerTasks = await limit(rpc(peer, 'dex:tasks-add', { title: peerTitle, ...future }), 6200, 'Peer task IPC while Notify is awaiting a reply');
    assert.equal(peerTasks.filter(t => t.title === peerTitle && !t.done).length, 1);
    step('peer-task-ipc-completed');
    const peerOnDisk = await store(peerAccount.id);
    assert.deepEqual(peerOnDisk.map(t => t.title), [peerTitle]);
    assert.equal(service.all('accepted', 'delayed').length, 0);
    assert.equal(service.all('accepted', 'withheld').length, 0);
    assert.equal(service.all('refused', 'withheld').length, 0);
    progress.peerBeforeAck = true;
    progress.peerCompleteAfterWithheldRequestMs = Math.max(0, Math.round(performance.now()) - held.observedAtMs);
    step('peer-task-file-verified-before-ack');
    service.send('peer-durable');
    await observe('peer-durable-confirmed', undefined, 4000);
    const withheldRefusal = await observe('refused', 'withheld', 4000);
    assert.equal(withheldRefusal.ordinal, 1);
    progress.withheldRefusedAfterPeer = true;

    stage = 'settlement';
    const [delayed, immediate, refused] = await Promise.all([
      observe('accepted', 'delayed', 25000), observe('accepted', 'immediate', 25000), observe('refused', 'refused', 25000),
    ]);
    assert(delayed.positiveId === true && immediate.positiveId === true && refused.ordinal === 1);
    assert.equal(service.all('requested', 'delayed').length, 1);
    assert.equal(service.all('requested', 'immediate').length, 1);
    step('delayed-and-immediate-accepted');
    const ownedRows = await poll(async () => {
      const rows = await store('default');
      const byTag = Object.fromEntries(tags.slice(0,-1).map(tag => [tag, rows.find(row => row.title === title(tag))]));
      return byTag.delayed?.remindedDue && byTag.immediate?.remindedDue ? byTag : null;
    }, 10000, 'Exact accepted flags on Tasks disk');
    assert.equal(ownedRows.withheld.remindedDue, false);
    assert.equal(ownedRows.refused.remindedDue, false);
    assert.notEqual(ownedRows.withheld.id, ownedRows.refused.id);
    assert.deepEqual((await store(peerAccount.id)).map(t => t.title), [peerTitle]);
    progress.unsettled = { withheldFlag: false, refusedFlag: false, observedServiceRefusal: true, clientTimeoutProven: false };
    progress.retainedFirstAccount = true;
    step('source-flags-verified');

    stage = 'initial-sender-continuity';
    service.send('prove-live-sender');
    const live = await observe('live-sender-proof', undefined, 5500);
    assert.equal(live.initialSame, true);
    assert.equal(live.connected, true);
    stage = 'restart';
    // Suppress the two still-unaccepted controls through normal owned UI
    // mutations. Otherwise they would compete with the separate reboot sentinel.
    await rpc(primary, 'dex:tasks-toggle', ownedRows.withheld.id, true);
    await rpc(primary, 'dex:tasks-toggle', ownedRows.refused.id, true);
    await stopApp(run);
    run = null;
    run = await launch();
    if (fixture) {
      stage = 'packaged-restart-runtime';
      progress.packaged.restart = await verifyPackagedLaunch(run, fixture);
      step('packaged-restart-runtime-and-updater-verified');
    }
    stage = 'restart';
    assert.equal(await accountOf(run.win), 'default');
    await rpc(run.win, 'dex:tasks-add', { title: title('restart'), ...fields(-5) });
    const restart = await observe('accepted', 'restart', 43000);
    assert.equal(restart.positiveId, true);
    await poll(async () => (await store('default')).some(t => t.title === title('restart') && t.remindedDue),
      10000, 'Restart sentinel flag on disk');
    for (const tag of ['delayed', 'immediate', 'restart']) {
      assert.equal(service.all('requested', tag).length, 1);
      assert.equal(service.all('accepted', tag).length, 1);
    }
    assert.equal(service.all('accepted', 'withheld').length, 0);
    assert.equal(service.all('accepted', 'refused').length, 0);
    const first = (await store('default')).filter(t => [title('delayed'), title('immediate')].includes(t.title));
    assert.equal(first.length, 2);
    assert(first.every(t => t.remindedDue && !t.done));
    service.send('prove-restart-sender');
    const reboot = await observe('restart-sender-proof', undefined, 5500);
    progress.senderContinuity = { initialSame: live.initialSame, initialStillConnected: live.connected,
      restartDifferent: reboot.different, initialGoneAfterRestart: reboot.oldGone, restartConnected: reboot.connected };
    progress.acceptedCounts = { delayed: 1, immediate: 1, restart: 1 };
    progress.positiveAfterRestart = true;
    step('restart-positive-control-no-duplicate');
    progress.status = 'pass';
    if (!fixture) validateSuccess(progress, identity);
  } catch (error) {
    progress.failureStage = stage;
    progress.failureKind = error instanceof assert.AssertionError ? 'assertion' :
      /fixture deadline|was not observed/.test(String(error?.message || '')) ? 'deadline' : 'infrastructure-or-action';
    // Raw URLs/profile paths may be present in a Playwright exception.
    process.stderr.write('[private-notification] failed stage: ' + stage + '\n');
    if (error instanceof assert.AssertionError) process.stderr.write('[private-notification] assertion not satisfied\n');
    process.exitCode = 1;
  } finally {
    try { if (service) await service.close(); }
    finally {
      try { await stopApp(run); }
      catch { progress.status = 'failed'; progress.failureStage ||= 'cleanup'; process.exitCode = 1; }
      if (fixture && progress.status === 'pass') {
        try {
          assert.deepEqual(await imageDigest(fixture.image), {
            appImageBytes: fixture.receipt.appImageBytes, appImageSha256: fixture.receipt.appImageSha256,
          });
          progress.packaged.bytesUnchanged = true;
          step('packaged-artifact-unchanged-after-close');
          validateSuccess(progress, identity, packedIdentity(process.env.GITHUB_RUN_NUMBER, identity.candidateSha));
        } catch {
          progress.status = 'failed'; progress.failureStage = 'packaged-final-artifact-or-receipt'; process.exitCode = 1;
        }
      }
      await fs.writeFile(path.join(root, 'receipt.json'), JSON.stringify(progress, null, 2) + '\n');
    }
  }
}

async function main() {
  if (process.argv[2] === '--self-test') {
    const socket = '/tmp/dex-task-bus.A1b2C3/bus.sock';
    assert(ownedAddress('unix:path=' + socket, socket));
    assert(ownedAddress('unix:path=' + encodeURIComponent(socket) + ',guid=' + 'a'.repeat(32), socket));
    for (const bad of ['unix:path=/run/user/1001/bus', 'unix:path=' + socket + ';tcp:localhost', 'unix:path=' + socket + ',path=' + socket,
      'unix:abstract=' + socket, 'unix:path=' + socket + '%ZZ', 'tcp:host=localhost'])
      assert.equal(ownedAddress(bad, socket), false);
    const identity = { candidateSha: 'a'.repeat(40), githubRunId: '123' };
    const green = { schemaVersion: 1, ...identity, status: 'pass', phases: [...phases], sandboxed: true,
      privateBus: true, retainedFirstAccount: true, peerBeforeAck: true, positiveAfterRestart: true,
      acceptedCounts: { delayed: 1, immediate: 1, restart: 1 }, unsettled: { withheldFlag: false, refusedFlag: false,
        observedServiceRefusal: true, clientTimeoutProven: false }, withheldRefusedAfterPeer: true,
      senderContinuity: { initialSame: true, initialStillConnected: true, restartDifferent: true,
        initialGoneAfterRestart: true, restartConnected: true } };
    assert.doesNotThrow(() => validateSuccess(green, identity));
    for (const invalid of [{candidateSha:'b'.repeat(40)}, {githubRunId:'124'}, {peerBeforeAck: false}, {sandboxed:false},
      {phases:[...phases].reverse()}, {acceptedCounts:{...green.acceptedCounts, delayed: 2}},
      {unsettled:{...green.unsettled,clientTimeoutProven:true}}, {withheldRefusedAfterPeer:false},
      {senderContinuity:{...green.senderContinuity,initialStillConnected:false}},
      {senderContinuity:{...green.senderContinuity,restartDifferent:false}}])
      assert.throws(() => validateSuccess({...green,...invalid}, identity));
    const expected = packedIdentity('42', identity.candidateSha);
    assert.deepEqual(expected, {source: identity.candidateSha, version: '1.0.0', build: 10752});
    for (const bad of ['', '0', '4.2', 'Infinity', '9007199254740991'])
      assert.throws(() => packedIdentity(bad, identity.candidateSha));
    const temp = '/tmp/owned-review', image = temp + '/dex-rehearsal/a/browser.AppImage';
    assert.equal(selectFixture(temp, image).image, image);
    assert.equal(packageMode({}), false);
    assert.equal(packageMode({DEX_E2E_PRIVATE_NOTIFICATIONS_PACKAGED:'1', DEX_E2E_PACKAGED_EXECUTABLE:image}), true);
    for (const bad of [{DEX_E2E_PACKAGED_EXECUTABLE:image}, {DEX_E2E_PRIVATE_NOTIFICATIONS_PACKAGED:'1'},
      {DEX_E2E_PRIVATE_NOTIFICATIONS_PACKAGED:'source', DEX_E2E_PACKAGED_EXECUTABLE:image}])
      assert.throws(() => packageMode(bad));
    for (const bad of ['browser.AppImage', image.replace('/a/', '/b/'), image.replace('browser', 'Dexerion')])
      assert.throws(() => selectFixture(temp, bad));
    const runtime = { appIsPackaged:true, version:'1.0.0', platform:'linux', arch:'x64', sandbox:true,
      sandboxEnv:false, extractAndRun:true, managedHint:false, image, executable:temp + '/dexerion-bin',
      resources:temp + '/resources', archive:temp + '/resources/app.asar' };
    assert.equal(requireRuntimePaths(runtime, image), temp);
    assert.equal(requireRuntimePaths({...runtime,image:null}, image), temp);
    for (const bad of [{appIsPackaged:false}, {version:'1.0.1'}, {platform:'win32'}, {sandbox:false},
      {sandboxEnv:true}, {extractAndRun:false}, {managedHint:true}, {image:image.replace('/a/','/b/')},
      {executable:'dexerion-bin'}, {executable:temp+'/./dexerion-bin'}, {executable:temp+'/dexerion'},
      {resources:temp+'/other'}, {archive:temp+'/resources/app'}])
      assert.throws(() => requireRuntimePaths({...runtime, ...bad}, image));
    const hex = '1'.repeat(64);
    const boot = { appIsPackaged:true, executable:'dexerion-bin', archive:'resources/app.asar',
      imageEnvironment:'present-and-matched', managedUpdaterSupported:false, shellSandbox:true };
    const packed = { ...expected, fixture:'staged-a-portable', mode:'extract-and-run', appImageSha256:hex, appImageBytes:42,
      embeddedStampSha256:hex, appRunSha256:hex, initial:boot, restart:{...boot,imageEnvironment:'not-exposed'}, bytesUnchanged:true };
    const packedGreen = {...green, phases:[...packedPhases], packaged:packed};
    assert.doesNotThrow(() => validateSuccess(packedGreen, identity, expected));
    assert.throws(() => validateSuccess(green, identity, expected)); // source cannot masquerade as packaged
    assert.throws(() => validateSuccess(packedGreen, identity)); // and vice versa
    for (const bad of [{fixture:'slot-b'}, {build:expected.build+1}, {source:'b'.repeat(40)}, {version:'1.0.2'},
      {appImageSha256:'x'.repeat(64)}, {appImageBytes:0}, {bytesUnchanged:false}, {appRunSha256:''},
      {initial:{...boot,managedUpdaterSupported:true}}, {restart:{...boot,shellSandbox:false}},
      {restart:{...boot,imageEnvironment:'assumed'}}])
      assert.throws(() => validateSuccess({...packedGreen,packaged:{...packed,...bad}}, identity, expected));
    console.log('private native source and packaged receipt self-tests passed (no bus or Electron)');
    return;
  }
  const packaged = ciOnly();
  const identity = { candidateSha: process.env.GITHUB_SHA, githubRunId: process.env.GITHUB_RUN_ID };
  const runnerTemp = await fs.realpath(process.env.RUNNER_TEMP);
  assert.match(runnerTemp, /^\/[A-Za-z0-9_./-]+$/);
  if (process.argv[2] === '--isolated-child') {
    assert.equal(process.argv.length, 4);
    const root = await fs.realpath(process.argv[3]);
    assert.equal(path.dirname(root), runnerTemp);
    assert.match(path.basename(root), /^dex-task-bus\.[A-Za-z0-9]+$/);
    return isolated(root, identity, packaged);
  }
  assert.equal(process.argv.length, 2);
  assert.equal(execFileSync('git', ['rev-parse', 'HEAD'], {cwd:build,encoding:'utf8',timeout:3000}).trim(), identity.candidateSha);
  const output = packaged ? packagedReceiptPath : receiptPath;
  await fs.rm(output, {force:true}); // never let an earlier receipt attest this invocation
  if (packaged) selectFixture(runnerTemp, process.env.DEX_E2E_PACKAGED_EXECUTABLE);
  const root = await fs.mkdtemp(path.join(runnerTemp, 'dex-task-bus.'));
  try {
    const socket = path.join(root, 'bus.sock'), config = path.join(root, 'bus.conf');
    assert(Buffer.byteLength(socket) <= 100);
    for (const dir of ['runtime', 'config', 'data', 'cache', ...(packaged ? ['home', 'tmp'] : [])])
      await fs.mkdir(path.join(root, dir), {mode:0o700});
    // No inherited session or activation directories. Socket reachability is
    // limited by the new 0700 root; the worker double-checks pathname and UID.
    await fs.writeFile(config, '<busconfig><type>session</type><listen>unix:path=' + socket +
      '</listen><auth>EXTERNAL</auth><policy context="default"><allow send_destination="*"/>' +
      '<allow receive_sender="*"/><allow own="*"/></policy></busconfig>\n');
    const env = { ...process.env, XDG_RUNTIME_DIR: path.join(root,'runtime'), XDG_CONFIG_HOME:path.join(root,'config'),
      XDG_DATA_HOME: path.join(root,'data'), XDG_CACHE_HOME: path.join(root,'cache'), E2E_LAUNCH_TIMEOUT_MS:'35000' };
    for (const key of ['DBUS_SESSION_BUS_ADDRESS','DBUS_SESSION_BUS_PID','DEX_TEST_OS_KEYRING','DEX_E2E_REQUIRE_OS_VAULT','DEX_AI_BASE'])
      delete env[key];
    if (packaged) {
      for (const key of ['APPIMAGE', 'APPDIR', 'APPIMAGE_EXIT_AFTER_INSTALL', 'TARGET_APPIMAGE', 'NO_CLEANUP',
        'DEXERION_INSTALLED_APPIMAGE', 'NODE_PATH', 'NODE_OPTIONS', 'DEX_AI_TEST', 'CHROME_DEVEL_SANDBOX']) delete env[key];
      Object.assign(env, { APPIMAGE_EXTRACT_AND_RUN: '1', HOME: path.join(root, 'home'), TMPDIR: path.join(root, 'tmp'),
        E2E_LAUNCH_TIMEOUT_MS: '55000' });
    }
    const child = spawn('dbus-run-session', ['--config-file', config, '--', process.execPath, __filename, '--isolated-child', root],
      { env, stdio:'inherit' });
    let result;
    try { result = await limit(exited(child), packaged ? 300000 : 190000, 'Private hosted Electron witness'); }
    catch (error) { if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM'); throw error; }
    const text = await fs.readFile(path.join(root,'receipt.json'),'utf8');
    assert(text.length < 8000);
    const raw = JSON.parse(text);
    await fs.writeFile(output, JSON.stringify(raw, null, 2) + '\n');
    assert.equal(result.code, 0, 'Private hosted witness did not pass');
    validateSuccess(raw, identity, packaged ? packedIdentity(process.env.GITHUB_RUN_NUMBER, identity.candidateSha) : null);
  } finally { await fs.rm(root, {recursive:true,force:true}); }
}

main().catch(() => { process.stderr.write('[private-notification] unmet source/bus/fixture prerequisite or witness failure\n'); process.exitCode = 1; });
