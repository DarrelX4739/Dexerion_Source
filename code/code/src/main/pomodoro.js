// Focus Timer (Pomodoro) engine — no Electron except the injected notify().
// Work/break state machine with display-aligned ticks, persisted settings, and a
// per-tab-session blocklist enforced by the browser's request guard while a
// work phase is active (running or paused — pausing the clock doesn't pause
// the commitment).
'use strict';
const { normalizeDomain, normalizeAllowlist, hostAllowed, isHttpUrl, hostOf } = require('./site-policy');

const SOUNDS = ['drizzlo', 'cuphaze', 'nodland', 'glidelo', 'white', 'rain', 'brown', 'pad', 'off'];
const DEFAULTS = { workMin: 25, breakMin: 5, sound: 'white', volume: 45, blocklist: [] };
// An untouched tab sleeps after this long. Exported (with the predicate) so
// the sweep is unit-testable without Electron.
const SLEEP_IDLE_MS = 5 * 60 * 1000;
// Pure sleep decision for one tab snapshot:
// { active, loading, lazy, sleeping, audible, hasView, lastActive }, nowMs.
// Returns 'sleep' (tear down the renderer), 'mark' (nothing worth freeing —
// a never-loaded tab — but show the zzz), or 'no'.
function shouldSleepTab(snap, nowMs, idleMs) {
  const idle = idleMs === undefined ? SLEEP_IDLE_MS : idleMs;
  if (!snap || snap.sleeping || snap.active || snap.loading) return 'no';
  if (snap.audible) return 'no';
  if ((nowMs - (snap.lastActive || 0)) < idle) return 'no';
  if (snap.lazy || !snap.hasView) return 'mark';
  return 'sleep';
}
const MIN_MS = 1000;

function clampInt(v, lo, hi, fb) {
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n)) return fb;
  return Math.min(hi, Math.max(lo, n));
}

function createPomodoro({ profile, notify, onChange }) {
  const state = {
    phase: 'idle', // idle | work | break
    running: false,
    remainMs: savedConfig().workMin * 60000,
    endsAt: 0,
    timer: null,
  };

  let session = null;
  // Main-process identity for a pending AI approval. Ordinary clock ticks,
  // defaults and blocklist edits do not replace a session or its phase.
  let controlRevision = 0;
  function savedConfig() {
    const s = (profile && profile.data && profile.data.settings) || {};
    return {
      workMin: clampInt(s.pomoWorkMin, 1, 180, DEFAULTS.workMin),
      breakMin: clampInt(s.pomoBreakMin, 1, 60, DEFAULTS.breakMin),
      sound: SOUNDS.includes(s.pomoSound) ? s.pomoSound : DEFAULTS.sound,
      volume: clampInt(s.pomoVolume, 0, 100, DEFAULTS.volume),
      blocklist: normalizeAllowlist(s.pomoBlocklist),
    };
  }
  function cfg() { return {...savedConfig(), ...session}; }
  function workMs(over) { return over && over > 0 ? Math.max(MIN_MS, Math.floor(over)) : cfg().workMin * 60000; }
  function breakMs(over) { return over && over > 0 ? Math.max(MIN_MS, Math.floor(over)) : cfg().breakMin * 60000; }

  function emit(kind) { try { onChange && onChange(kind || 'event', publicState()); } catch {} }
  function persist() { try { profile.saveSoon && profile.saveSoon(); } catch {} }

  function commitSettings(change) {
    try {
      return typeof profile.saveSettingsPatch === 'function' && profile.saveSettingsPatch(change,{requireFlush:true}) === true;
    } catch { return false; }
  }
  function applyConfig(patch, durable) {
    const p = patch || {}, change = {};
    if (p.workMin !== undefined) change.pomoWorkMin = clampInt(p.workMin, 1, 180, cfg().workMin);
    if (p.breakMin !== undefined) change.pomoBreakMin = clampInt(p.breakMin, 1, 60, cfg().breakMin);
    if (p.sound !== undefined && SOUNDS.includes(String(p.sound))) change.pomoSound = String(p.sound);
    if (p.volume !== undefined) change.pomoVolume = clampInt(p.volume, 0, 100, cfg().volume);
    if (p.blocklist !== undefined) change.pomoBlocklist = normalizeAllowlist(p.blocklist);
    if (durable) {
      // Do not publish an in-memory preference, reset any temporary override,
      // or confirm a save until just the approved Settings keys are committed.
      if (!commitSettings(change)) return null;
    } else {
      Object.assign(profile.data.settings || (profile.data.settings = {}), change);
    }
    if (session) for (const key of ['workMin','breakMin','sound','volume','blocklist']) {
      if (p[key] !== undefined) delete session[key];
    }
    if (state.phase === 'idle') state.remainMs = cfg().workMin * 60000;
    if (!durable) persist();
    emit();
    return publicState();
  }


  function publicState() {
    const c = cfg();
    return {
      phase: state.phase,
      running: state.running,
      remainMs: Math.max(0, Math.ceil(state.remainMs / 1000) * 1000),
      endsAt: state.running ? state.endsAt : 0,
      workMin: c.workMin, breakMin: c.breakMin,
      sound: c.sound, volume: c.volume,
      blocklist: c.blocklist,
      blocking: state.phase === 'work',
    };
  }

  function stopTick() {
    if (state.timer !== null) {
      clearTimeout(state.timer);
      state.timer = null;
    }
  }

  function armTick() {
    // Public state is rounded up to seconds. Wake at the next visible change,
    // not twice per second. Align to the absolute deadline rather than the
    // previous callback so a busy host or system suspend cannot add drift.
    const remaining = state.endsAt - Date.now();
    const nextChange = remaining > 0 ? (remaining % MIN_MS || MIN_MS) : 1;
    // A cancelled callback can already be queued, even for an identical deadline.
    const timer = setTimeout(function tick() {
      if (state.timer !== timer) return;
      state.timer = null;
      state.remainMs = state.endsAt - Date.now();
      if (state.remainMs > 0) {
        armTick();
        emit('tick');
        return;
      }
      completePhase();
    }, nextChange);
    state.timer = timer;
    timer.unref?.();
  }

  function startTick() {
    stopTick();
    armTick();
  }

  function completePhase() {
    controlRevision++;
    state.running = false;
    if (state.phase === 'work') {
      state.phase = 'break';
      state.remainMs = breakMs();
      state.endsAt = 0;
      try { notify && notify('Work done', 'Take a break — press start when ready.'); } catch {}
    } else if (state.phase === 'break') {
      session = null;
      state.phase = 'work';
      state.remainMs = workMs();
      state.endsAt = 0;
      try { notify && notify('Break over', 'Back to work — press start.'); } catch {}
    }
    emit();
  }

  function begin(phase, ms) {
    controlRevision++;
    state.phase = phase;
    state.remainMs = ms;
    state.endsAt = Date.now() + ms;
    state.running = true;
    startTick();
    emit();
  }

  const api = {
    state: publicState,
    captureControlApproval() {
      const expected = controlRevision;
      // A suspended or busy process can reach the deadline before its tick.
      return () => controlRevision === expected && (!state.running || Date.now() < state.endsAt);
    },
    savedConfig,
    startSession(phase, overrides) {
      if (state.phase !== 'idle') return null;
      session = {...overrides};
      begin(phase, phase === 'break' ? breakMs() : workMs());
      return publicState();
    },
    configure(patch) { return applyConfig(patch,false); },
    configureSaved(patch) { return applyConfig(patch,true); },
    changeSavedBlocklist(action, inputs) {
      if (!['block','unblock'].includes(action)) return null;
      const sites = normalizeAllowlist(inputs);
      const revise = list => action === 'block' ? normalizeAllowlist(list.concat(sites)) :
        list.filter(site => !sites.includes(site));
      const saved = revise(savedConfig().blocklist);
      if (!commitSettings({pomoBlocklist:saved})) return null;
      if (session?.blocklist) session.blocklist = revise(session.blocklist);
      emit();
      return publicState();
    },
    // opts.workMs/breakMs are ms overrides (used by the self-test; the UI
    // always passes minutes converted to ms).
    start(phase, opts) {
      const o = opts || {};
      const ph = phase === 'break' ? 'break' : 'work';
      begin(ph, ph === 'work' ? workMs(o.workMs) : breakMs(o.breakMs));
      return publicState();
    },
    toggle() {
      if (state.running) return api.pause();
      if (state.phase === 'idle') return api.start('work');
      controlRevision++;
      state.running = true;
      state.endsAt = Date.now() + Math.max(MIN_MS, state.remainMs);
      startTick();
      emit();
      return publicState();
    },
    pause() {
      if (!state.running) return publicState();
      const remaining = state.endsAt - Date.now();
      stopTick();
      if (remaining <= 0) {
        completePhase();
        return publicState();
      }
      controlRevision++;
      state.remainMs = remaining;
      state.running = false;
      state.endsAt = 0;
      emit();
      return publicState();
    },
    skip() {
      if (state.phase !== 'idle') controlRevision++;
      stopTick();
      state.running = false;
      state.endsAt = 0;
      if (state.phase === 'work') { state.phase = 'break'; state.remainMs = breakMs(); }
      else if (state.phase === 'break') { session = null; state.phase = 'work'; state.remainMs = workMs(); }
      emit();
      return publicState();
    },
    reset() {
      if (state.phase !== 'idle') controlRevision++;
      stopTick();
      session = null;
      state.phase = 'idle';
      state.running = false;
      state.endsAt = 0;
      state.remainMs = cfg().workMin * 60000;
      emit();
      return publicState();
    },
    addBlock(input) {
      const domain = normalizeDomain(input);
      if (!domain) return null;
      const saved = savedConfig().blocklist;
      const active = session?.blocklist;
      if (saved.includes(domain) && (!active || active.includes(domain))) return saved;

      // Keep session-only sites out of the saved list.
      const list = normalizeAllowlist(saved.concat([input]));
      const nextActive = active && normalizeAllowlist(active.concat([input]));
      if (!commitSettings({ pomoBlocklist: list })) return null;
      if (active) session.blocklist = nextActive;
      emit();
      return list;
    },
    removeBlock(input) {
      const domain = normalizeDomain(input);
      if (!domain) return null;
      const saved = savedConfig().blocklist;
      const active = session?.blocklist;
      if (!saved.includes(domain) && !active?.includes(domain)) return saved;

      const list = saved.filter(site => site !== domain);
      if (!commitSettings({ pomoBlocklist: list })) return null;
      if (active) session.blocklist = active.filter(site => site !== domain);
      emit();
      return list;
    },
    blocks(url) {
      if (state.phase !== 'work') return false;
      if (!isHttpUrl(url)) return false;
      return hostAllowed(hostOf(url), cfg().blocklist);
    },
    blockInfo(url) {
      const info = { host: hostOf(url) || String(url || '') };
      if (state.running && state.endsAt) info.endsAt = state.endsAt;
      return info;
    },
  };
  return api;
}

// Main-process-only adapter for an already authorised Dexi command. Keep the
// existing chrome controls unchanged and do not expose profile configuration.
function createDexiPomodoro(timer) {
  return function dexiPomodoro(action, input = {}) {
    const result = (ok, current, error) => {
      const { phase, running, remainMs, endsAt } = current;
      return { ok, state: { phase, running, remainMs, endsAt }, ...(error ? { error } : {}) };
    };
    const current = timer.state();
    const reject = message => result(false, current, message);
    if (!input || typeof input !== 'object' || Array.isArray(input)) return reject('Invalid Focus Timer options.');
    const keys = Object.keys(input);
    if (action === 'start' ? keys.some(k => k !== 'phase' && k !== 'minutes') : keys.length > 0) {
      return reject('Unsupported Focus Timer options.');
    }

    switch (action) {
      case 'status': return result(true, current);
      case 'start': {
        const phase = Object.hasOwn(input, 'phase') && input.phase !== undefined ? input.phase : 'work';
        const minutes = Object.hasOwn(input, 'minutes') ? input.minutes : undefined;
        if (phase !== 'work' && phase !== 'break') return reject('Choose work or break for the Focus Timer.');
        const max = phase === 'work' ? 180 : 60;
        if (minutes !== undefined && (!Number.isInteger(minutes) || minutes < 1 || minutes > max)) {
          return reject('Choose a whole number of minutes from 1 to ' + max + '.');
        }
        if (current.phase !== 'idle') {
          return reject(current.running
            ? 'The Focus Timer is already running. Reset it before starting over.'
            : 'A Focus Timer phase is already queued or paused. Resume or reset it first.');
        }
        const opts = minutes === undefined ? undefined : { [phase + 'Ms']: minutes * 60000 };
        return result(true, timer.start(phase, opts));
      }
      case 'pause': return result(true, current.running ? timer.pause() : current);
      case 'resume': {
        if (current.phase === 'idle') return reject('There is no Focus Timer phase to resume.');
        return result(true, current.running ? current : timer.toggle());
      }
      case 'reset': return result(true, current.phase === 'idle' ? current : timer.reset());
      case 'skip': return result(true, current.phase === 'idle' ? current : timer.skip());
      default: return reject('Unknown Focus Timer action.');
    }
  };
}

module.exports = { createPomodoro, createDexiPomodoro, SOUNDS, DEFAULTS, SLEEP_IDLE_MS, shouldSleepTab };
