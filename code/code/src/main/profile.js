// JSON-file profile store. Own data dir via app.getPath('userData').
// Persists: settings, bookmarks, history, downloads, tabs/session, extensions.
const { app } = require('electron');
const fs = require('fs');
const { randomUUID } = require('node:crypto');
const path = require('path');
const adaptivePower = require('./adaptive-power');
const { DEFAULT_THEME, DEFAULT_ACCENT, appearancePatch } = require('./appearance');
const { normalizeSize } = require('./text-size');
const uiZoom = require('./ui-zoom');
const { MAX_MEDIA_RULE_BYTES } = require('./media-site-permissions');

// Read one profile JSON file. A file written by another tool (PowerShell's
// -Encoding UTF8, some editors) can carry a byte-order mark, and JSON.parse
// rejects it — the profile then silently loads as DEFAULTS, which looks exactly
// like "Dexerion reset my settings". Strip the mark before parsing.
function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
}

// A denied stat or a dangling symlink isn't proof that the store is absent.
function isMissingFile(file) {
  try { fs.lstatSync(file); return false; }
  catch (e) { return e.code === 'ENOENT'; }
}

function validChatList(rows) {
  return Array.isArray(rows) && rows.every(row => row && typeof row.id === 'string' && row.id.trim());
}

function validReadingList(rows) {
  return Array.isArray(rows) && rows.every(row => {
    if (!row || typeof row.id !== 'string' || !row.id || typeof row.url !== 'string') return false;
    try { return ['http:', 'https:'].includes(new URL(row.url).protocol); } catch { return false; }
  });
}

// Atomic write: a crash or power loss mid-write must never truncate a store —
// a torn file loads as DEFAULTS, which reads as "Dexerion reset my data". The
// temp file is written and flushed first, then renamed over the real one, so
// the loader only ever sees a complete document (the new one or the previous).
// Every profile write (shared files and per-account files) goes through here.
function writeJsonAtomic(file, value, { requireFlush = false } = {}) {
  return writeJsonTextAtomic(file, JSON.stringify(value, null, 2), requireFlush);
}
function writeJsonTextAtomic(file, text, requireFlush) {
  const tmp = file + (requireFlush ? '.explicit-' + randomUUID() : '') + '.tmp';
  let ownsTemp = false, flushed = true;
  try {
    const fd = requireFlush ? fs.openSync(tmp, 'wx', 0o600) : fs.openSync(tmp, 'w');
    ownsTemp = requireFlush;
    try {
      fs.writeFileSync(fd, text);
      if (requireFlush) fs.fsyncSync(fd);
      else { try { fs.fsyncSync(fd); } catch { flushed = false; } }
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, file);   // Node's rename replaces an existing file on Windows too
    return flushed; // Only after the replacement succeeded.
  } catch (error) {
    if (ownsTemp) { try { fs.unlinkSync(tmp); } catch {} }
    throw error;
  }
}

const DEFAULT_SETTINGS = {
  searchEngine: 'google', // google | bing | duckduckgo | custom
  customSearchUrl: 'https://www.google.com/search?q=%s',
  homepage: 'dexerion://newtab',
  restoreSession: true,
  autoUpdate: true,
  showBookmarksBar: false,
  // Search With Dexerion AI (fullscreen search): suggestions are off until the
  // user turns them on; the counts stay inside the supported 4-16 / 2-8.
  aiSearchSuggest: false,
  aiSearchSources: 10,
  aiSearchAdaptations: 5,
  downloadDir: '',
  clearOnExit: [],
  trackingMode: 'off',
  trackingExceptions: [],
  httpsOnly: false,
  httpsExceptions: [],
  autoplayDefault: 'allow',
  autoplayAllowedHosts: [],
  autoplayBlockedHosts: [],
  theme: DEFAULT_THEME, // dark | light
  accent: DEFAULT_ACCENT,
  fontSize: 'small', // Independent website reading-size preference.
  uiZoom: uiZoom.DEFAULT_LEVEL,
  // V51+ interface density: compact | comfortable | spacious.
  uiDensity: 'comfortable',
  verticalTabs: true, // Dexerion is vertical-tabs only (migrated on launch)
  // Chrome theme (src/renderer/skins/<name>.css). 'dexerion' is the shipped
  // look — the default — and the others are directions the user can pick.
  skin: 'dexerion',
  // Focus Timer (Pomodoro) settings, edited from the rail timer panel.
  pomoWorkMin: 25,
  pomoBreakMin: 5,
  pomoSound: 'white', // drizzlo | cuphaze | nodland | glidelo | white | rain | brown | pad | off
  pomoVolume: 45, // 0..100
  pomoBlocklist: [], // bare hostnames, e.g. ['youtube.com']
  // Memory Saver: sleep background tabs when the app's total working set is
  // over this budget (1-4 GB, user-chosen). On by default.
  memorySaver: true,
  memoryCapMB: 2048,
  // Show the welcome page when Dexerion launches (Settings > Appearance).
  welcomeDaily: true,
  onboardingDecision: null, // null | skipped | finished (independent of the daily welcome)
  // Graphics mode is device-local and applied on launch. Legacy preferences
  // still migrate to Adaptive; manual overrides use distinct stored keys.
  gpuMode: 'adaptive',
};

const SEARCH_ENGINES = {
  google: { name: 'Google', url: 'https://www.google.com/search?q=%s' },
  bing: { name: 'Bing', url: 'https://www.bing.com/search?q=%s' },
  duckduckgo: { name: 'DuckDuckGo', url: 'https://duckduckgo.com/?q=%s' },
};

// Focus modes defaults. Each mode is a user-named profile: an allowed-or-blocked
// site list plus either a timer or a daily time frame. Focus is OFF until the
// user creates a mode. Kept in focus.json so it survives restarts independently
// of the browsing session.
const DEFAULT_FOCUS = {
  version: 4,
  modes: [],
  config: {
    enabled: false,
  },
};

const ACCOUNT_FILES = {
  bookmarks: 'bookmarks.json', history: 'history.json', topSites: 'topsites.json',
  closedTabs: 'closed-tabs.json', chats: 'chats.json', memory: 'memory.json',
  tasks: 'tasks.json', missions: 'missions.json', projects: 'projects.json',
  readingList: 'readingList.json',
};

const AI_CONTEXT_CHARS_FILE = 'ai-context-chars.json';
const DEFAULT_AI_CONTEXT_CHARS = 12000;
const AI_CONTEXT_CHARS_VALUES = new Set([4000, 8000, DEFAULT_AI_CONTEXT_CHARS, 24000, 60000]);
function isAiContextChars(value) { return AI_CONTEXT_CHARS_VALUES.has(value); }

function readAiContextChars(file) {
  // Only an absent entry is writable without a valid previous value. A
  // directory, symlink, malformed value or failed read must not be replaced.
  let stat;
  try { stat = fs.lstatSync(file); }
  catch (error) { return error.code === 'ENOENT' ? undefined : null; }
  if (!stat.isFile() || stat.size > 128) return null;
  try {
    const value = readJson(file);
    return isAiContextChars(value) ? value : null;
  } catch { return null; }
}

const AI_OFF_SITES_FILE = 'ai-off-sites.json';
const MAX_AI_OFF_SITES = 200;
const AI_SITE_HOST = /^[a-z0-9.-]{1,120}$/;

function readAiOffSites(file) {
  try {
    if (fs.statSync(file).size > 32 * 1024) return null;
    const rows = readJson(file);
    if (!Array.isArray(rows) || rows.length > MAX_AI_OFF_SITES ||
        rows.some(host => typeof host !== 'string' || !AI_SITE_HOST.test(host))) return null;
    return [...new Set(rows)];
  } catch (error) {
    // A missing setting is not an error. For an unreadable one, retain the
    // original bytes and don't guess which sites the user had paused.
    return error.code === 'ENOENT' && isMissingFile(file) ? [] : null;
  }
}

class ProfileStore {
  constructor() {
    this.dir = app.getPath('userData');
    this._unreadableAccountFiles = new Map();
    this.pendingSettingsHistoryClears = new Set();
    this._unreadableSessionFiles = new Set();
    this._accountRegistryWitness = undefined;
    this._unreadableSettings = false;
    this._unreadableFocus = false;
    this._unreadableLogins = new Set();
    this.files = {
      settings: 'settings.json',
      bookmarks: 'bookmarks.json',
      history: 'history.json',
      downloads: 'downloads.json',
      tabs: 'tabs.json',
      closedTabs: 'closed-tabs.json',
      extensions: 'extensions.json',
      topSites: 'topsites.json',
      accounts: 'accounts.json',
      focus: 'focus.json',
    };
    this.data = {
      settings: { ...DEFAULT_SETTINGS },
      // Legacy global stores (pre-accounts). Migrated into Accounts/default
      // on first launch; per-account files below are authoritative afterwards.
      bookmarks: { roots: { bar: [], other: [] } },
      history: [],
      downloads: [],
      tabs: { windows: [] },
      closedTabs: [],
      extensions: [],
      topSites: {},
      accounts: [],
      defaultAccountId: 'default',
      focus: JSON.parse(JSON.stringify(DEFAULT_FOCUS)),
    };
  }

  _path(key) { return path.join(this.dir, this.files[key]); }

  // ---------- accounts ----------
  get accountRegistryNeedsRecovery() { return this._unreadableSessionFiles.has('accounts'); }

  requireAccountRegistry() {
    if (this.accountRegistryNeedsRecovery) {
      throw new Error('The account list could not be read. Restore accounts.json and restart Dexerion before changing accounts.');
    }
  }

  _writeAccountRegistry(defaultAccountId, requireFlush = false) {
    const text = JSON.stringify({ accounts: this.data.accounts, defaultAccountId }, null, 2);
    writeJsonTextAtomic(this._path('accounts'), text, requireFlush);
    this._accountRegistryWitness = text;
  }

  setDefaultAccount(id) {
    this.requireAccountRegistry();
    if (!this.data.accounts.some(a => a.id === id)) return false;
    // A confirmed first-run absence is different from a missing restored file.
    const prior = this._accountRegistryWitness;
    if (prior === undefined) return false;
    const file = this._path('accounts');
    try {
      let bytes;
      try { bytes = fs.readFileSync(file); }
      catch (error) {
        if (error.code !== 'ENOENT' || !isMissingFile(file)) throw error;
        bytes = null;
      }
      // A load records raw bytes (including any BOM). Our own writer emits
      // UTF-8 from the retained serialized text.
      if (prior === null ? bytes !== null : !bytes?.equals(
        typeof prior === 'string' ? Buffer.from(prior) : prior)) return false;
      this._writeAccountRegistry(id, true);
      this.data.defaultAccountId = id;
      return true;
    } catch { return false; }
  }

  accountDir(id) { return path.join(this.dir, 'Accounts', String(id).replace(/[^a-zA-Z0-9-_]/g, '')); }

  ensureAccounts() {
    if (!Array.isArray(this.data.accounts)) this.data.accounts = [];
    if (!this.data.accounts.find(a => a.id === 'default')) {
      this.data.accounts.unshift({
        id: 'default', name: 'Personal', email: '',
        color: '#35c4ff', createdAt: Date.now(),
      });
    }
    if (!this.data.accounts.some(a => a.id === this.data.defaultAccountId)) this.data.defaultAccountId = 'default';
    // First-run migration: seed the default account from legacy globals.
    const d = this.accountDir('default');
    if (isMissingFile(path.join(d, ACCOUNT_FILES.bookmarks))) {
      const seed = this.blankAccountData();
      for (const k of ['bookmarks', 'history', 'topSites', 'closedTabs']) {
        seed[k] = this.data[k] ?? seed[k];
      }
      try {
        fs.mkdirSync(d, { recursive: true });
        // A partially restored account may have no bookmarks but still have
        // newer history, chats or tasks. Seed each missing store separately.
        for (const [key, name] of Object.entries(ACCOUNT_FILES)) {
          const file = path.join(d, name);
          if (isMissingFile(file)) writeJsonAtomic(file, seed[key]);
        }
      } catch (e) {
        console.warn('[dexerion] default account migration failed', e.message);
      }
    }
  }

  blankAccountData() {
    return {
      bookmarks: { roots: { bar: [], other: [] } },
      history: [], topSites: {}, closedTabs: [], logins: [], chats: [], memory: [], tasks: [],
      // Assistant missions (agent runs: plan, steps, result) and research
      // projects (user-approved goals, sources, findings, decisions,
      // questions). Both are separate from personal memory.
      missions: [], projects: [], readingList: [], aiOffSites: [],
    };
  }

  loadAccountData(id) {
    const d = this.accountDir(id);
    const data = this.blankAccountData();
    data.aiOffSites = readAiOffSites(path.join(d, AI_OFF_SITES_FILE));
    const contextChars = readAiContextChars(path.join(d, AI_CONTEXT_CHARS_FILE));
    if (isAiContextChars(contextChars)) data.aiPage = { contextChars };
    const unreadable = new Set();
    for (const [key, name] of Object.entries(ACCOUNT_FILES)) {
      const file = path.join(d, name);
      try {
        data[key] = readJson(file);
        if ((key === 'closedTabs' && !Array.isArray(data[key])) ||
            (key === 'chats' && !validChatList(data[key])) ||
            (key === 'readingList' && !validReadingList(data[key]))) {
          data[key] = [];
          unreadable.add(key);
        }
      } catch (e) {
        // Defaults can still be displayed, but must never replace data that
        // wasn't successfully read. Account reload or successful scoped
        // Reading List recovery can clear the corresponding read failure.
        if (e.code !== 'ENOENT' || !isMissingFile(file)) unreadable.add(key);
      }
    }
    if (unreadable.size) this._unreadableAccountFiles.set(id, unreadable);
    else this._unreadableAccountFiles.delete(id);
    // Credential rows are persisted independently of ordinary account data.
    // A missing file is empty, while errors keep the file unwritable until
    // a subsequent successful read. Ordinary account saves never rewrite it.
    const loginFile = path.join(d, 'logins.json');
    try {
      data.logins = readJson(loginFile);
      if (!Array.isArray(data.logins)) throw new Error('Invalid logins file');
      this._unreadableLogins.delete(id);
    } catch (e) {
      data.logins = [];
      if (e.code !== 'ENOENT' || !isMissingFile(loginFile)) this._unreadableLogins.add(id);
      else this._unreadableLogins.delete(id);
    }
    // Valid JSON isn't necessarily a valid bookmark store. Restore the two
    // expected roots without discarding an intact sibling or custom root.
    const roots = data.bookmarks?.roots;
    if (!roots || typeof roots !== 'object' || Array.isArray(roots)) {
      data.bookmarks = this.blankAccountData().bookmarks;
    } else {
      data.bookmarks.roots = {
        bar: [],
        other: [],
        ...Object.fromEntries(Object.entries(roots).filter(([, rows]) => Array.isArray(rows))),
      };
    }
    return data;
  }

  canReadReadingList(id) {
    return !this._unreadableAccountFiles.get(id)?.has('readingList');
  }

  retryReadingList(id) {
    const unreadable = this._unreadableAccountFiles.get(id);
    if (!unreadable?.has('readingList')) return null;
    // Only valid bytes from this account's Reading List can clear this latch.
    // A missing file after a read error is not proof that the list is empty.
    try {
      const file = path.join(this.accountDir(id), ACCOUNT_FILES.readingList);
      if (!fs.lstatSync(file).isFile()) return null;
      const rows = readJson(file);
      if (!validReadingList(rows)) return null;
      unreadable.delete('readingList');
      if (!unreadable.size) this._unreadableAccountFiles.delete(id);
      return rows;
    } catch { return null; }
  }

  saveReadingList(id, entries) {
    if (!Array.isArray(entries) || !this.canReadReadingList(id)) return false;
    try {
      const dir=this.accountDir(id);
      fs.mkdirSync(dir,{recursive:true});
      writeJsonAtomic(path.join(dir,ACCOUNT_FILES.readingList),entries);
      return true;
    } catch { return false; }
  }

  canReadClosedTabs(id) {
    return !this._unreadableAccountFiles.get(id)?.has('closedTabs');
  }

  saveClosedTabs(id, entries) {
    if (!Array.isArray(entries) || !this.canReadClosedTabs(id)) return false;
    try {
      const dir = this.accountDir(id);
      fs.mkdirSync(dir, { recursive: true });
      writeJsonAtomic(path.join(dir, ACCOUNT_FILES.closedTabs), entries);
      return true;
    } catch { return false; }
  }

  // Check both current files even if one fails. Keep failed keys protected
  // from batched saves until loadAccountData reads the account again.
  checkSettingsHistoryStores(id) {
    const dir = this.accountDir(id);
    const unreadable = this._unreadableAccountFiles.get(id) || new Set();
    for (const key of ['history', 'topSites']) {
      const file = path.join(dir, ACCOUNT_FILES[key]);
      try {
        const stat = fs.lstatSync(file);
        if (!stat.isFile()) { unreadable.add(key); continue; }
        const value = readJson(file);
        // Clearing replaces whole containers. Legacy entries and counts
        // accepted by the loader must not disable ordinary saves.
        const valid = key === 'history' ? Array.isArray(value)
          : value && typeof value === 'object' && !Array.isArray(value);
        if (!valid) unreadable.add(key);
      } catch (error) {
        if (error.code !== 'ENOENT' || !isMissingFile(file)) unreadable.add(key);
      }
    }
    if (unreadable.size) this._unreadableAccountFiles.set(id, unreadable);
    return !unreadable.has('history') && !unreadable.has('topSites');
  }

  // Settings requires a fresh preflight and explicit flush for each store.
  // Dexi keeps its existing write policy and result contract.
  clearAccountHistory(id, data, { strict = false } = {}) {
    if (strict && !this.checkSettingsHistoryStores(id)) return {ok:false, unreadable:true};
    const unreadable = this._unreadableAccountFiles.get(id);
    if (unreadable?.has('history') || unreadable?.has('topSites') ||
        !Array.isArray(data?.history) || !data.topSites || typeof data.topSites !== 'object' || Array.isArray(data.topSites)) return {ok:false};
    const d = this.accountDir(id);
    let clearedVisits = false;
    try {
      fs.mkdirSync(d, {recursive:true});
      writeJsonAtomic(path.join(d, ACCOUNT_FILES.history), [], { requireFlush: strict });
      data.history = [];
      clearedVisits = true;
      writeJsonAtomic(path.join(d, ACCOUNT_FILES.topSites), {}, { requireFlush: strict });
      data.topSites = {};
      return {ok:true};
    } catch {
      return {ok:false, partial:clearedVisits};
    }
  }

  deleteHistoryUrl(id, data, url) {
    // A failed read can look like an empty history. Check before the no-op.
    if (this._unreadableAccountFiles.get(id)?.has('history') || !Array.isArray(data.history)) return false;
    const next = data.history.filter(visit => visit.url !== url);
    if (next.length === data.history.length) return true;
    try {
      const dir = this.accountDir(id);
      fs.mkdirSync(dir, { recursive: true });
      writeJsonAtomic(path.join(dir, ACCOUNT_FILES.history), next, { requireFlush: true });
    } catch {
      return false;
    }
    // Pending navigation and quit saves read this same account object.
    data.history = next;
    return true;
  }

  saveAccountBookmarks(id, bookmarks) {
    if (this._unreadableAccountFiles.get(id)?.has('bookmarks')) return false;
    try {
      const dir = this.accountDir(id);
      fs.mkdirSync(dir, { recursive: true });
      writeJsonAtomic(path.join(dir, 'bookmarks.json'), bookmarks);
      return true;
    } catch (e) {
      this.lastError = String((e && e.message) || e);
      console.warn('[dexerion] bookmark save failed', id, this.lastError);
      return false;
    }
  }

  loadAccountKeywords(id) {
    try {
      const file = path.join(this.accountDir(id), 'search-keywords.json');
      return fs.statSync(file).size <= 128 * 1024 ? readJson(file) : [];
    } catch { return []; }
  }

  saveAccountKeywords(id, rules) {
    try {
      const dir = this.accountDir(id);
      fs.mkdirSync(dir, { recursive: true });
      writeJsonAtomic(path.join(dir, 'search-keywords.json'), rules);
      return true;
    } catch { return false; }
  }

  loadAccountPopupBlocks(id) {
    try {
      const file = path.join(this.accountDir(id), 'popup-blocks.json');
      return fs.statSync(file).size <= 128 * 1024 ? readJson(file) : [];
    } catch { return []; }
  }

  saveAccountPopupBlocks(id, origins) {
    try {
      const dir = this.accountDir(id);
      fs.mkdirSync(dir, { recursive: true });
      writeJsonAtomic(path.join(dir, 'popup-blocks.json'), origins);
      return true;
    } catch { return false; }
  }

  loadAccountReaderAppearance(id) {
    try {
      const file = path.join(this.accountDir(id), 'reader-appearance.json');
      return fs.statSync(file).size <= 1024 ? readJson(file) : null;
    } catch { return null; }
  }

  saveAccountReaderAppearance(id, prefs) {
    try {
      const dir = this.accountDir(id);
      fs.mkdirSync(dir, { recursive: true });
      writeJsonAtomic(path.join(dir, 'reader-appearance.json'), prefs);
      return true;
    } catch { return false; }
  }

  loadAccountMediaPermissions(id) {
    const file = path.join(this.accountDir(id), 'media-permissions.json');
    try {
      const stat = fs.lstatSync(file);
      return stat.isFile() && stat.size <= MAX_MEDIA_RULE_BYTES ? readJson(file) : null;
    } catch (error) {
      return error.code === 'ENOENT' && isMissingFile(file) ? [] : null;
    }
  }

  saveAccountMediaPermissions(id, rows) {
    try {
      const dir = this.accountDir(id);
      const file = path.join(dir, 'media-permissions.json');
      const stat = fs.lstatSync(file, { throwIfNoEntry: false });
      if (stat && (!stat.isFile() || stat.size > MAX_MEDIA_RULE_BYTES)) return false;
      if (Buffer.byteLength(JSON.stringify(rows, null, 2)) > MAX_MEDIA_RULE_BYTES) return false;
      fs.mkdirSync(dir, { recursive: true });
      writeJsonAtomic(file, rows, { requireFlush: true });
      return true;
    } catch { return false; }
  }

  loadAccountDownloadRule(id) {
    try {
      const file = path.join(this.accountDir(id), 'download-rule.json');
      return fs.statSync(file).size <= 32 * 1024 ? readJson(file) : null;
    } catch { return null; }
  }

  saveAccountDownloadRule(id, rule) {
    try {
      const dir = this.accountDir(id);
      fs.mkdirSync(dir, { recursive: true });
      writeJsonAtomic(path.join(dir, 'download-rule.json'), rule);
      return true;
    } catch { return false; }
  }

  saveAccountLogins(id, logins) {
    if (this._unreadableLogins.has(id)) return false;
    try {
      const dir = this.accountDir(id);
      fs.mkdirSync(dir, { recursive: true });
      writeJsonAtomic(path.join(dir, 'logins.json'), logins);
      return true;
    } catch {
      return false; // no site, username, or credential contents in logs
    }
  }

  // Deliberately separate from ACCOUNT_FILES: only an explicit saved choice
  // writes this scalar, never the in-memory page/vision permissions.
  saveAccountAiContextChars(id, value) {
    if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(id) || !isAiContextChars(value)) return false;
    const dir = this.accountDir(id);
    const file = path.join(dir, AI_CONTEXT_CHARS_FILE);
    const previous = readAiContextChars(file);
    if (previous === null) return false;
    if (value === previous || (previous === undefined && value === DEFAULT_AI_CONTEXT_CHARS)) return true;
    try {
      fs.mkdirSync(dir, { recursive: true });
      writeJsonAtomic(file, value, { requireFlush: true });
      return true;
    } catch { return false; }
  }

  // Save only this restriction, not unrelated settings or browsing data.
  // Apply the in-memory change only after the old file is safely replaced.
  setAccountAiSitePaused(id, data, host, paused) {
    const off = Boolean(host && (data.aiOffSites === null || data.aiOffSites?.includes(host)));
    if (typeof host !== 'string' || !AI_SITE_HOST.test(host)) return { ok: false, off, error: 'This site is not supported by the per-site AI switch.' };
    if (typeof paused !== 'boolean') return { ok: false, off, error: 'No site AI setting was specified.' };
    if (!Array.isArray(data.aiOffSites)) {
      return { ok: false, off, error: 'Could not read your site AI settings. AI remains paused for safety.' };
    }
    if (off === paused) return { ok: true, off };
    if (paused && data.aiOffSites.length >= MAX_AI_OFF_SITES) {
      return { ok: false, off, error: 'You have paused AI for 200 sites. No site settings changed.' };
    }
    const next = paused ? [host, ...data.aiOffSites] : data.aiOffSites.filter(item => item !== host);
    try {
      const dir = this.accountDir(id);
      fs.mkdirSync(dir, { recursive: true });
      writeJsonAtomic(path.join(dir, AI_OFF_SITES_FILE), next, { requireFlush: true });
    } catch {
      return { ok: false, off, error: 'Could not save this site’s AI setting. No site settings changed.' };
    }
    data.aiOffSites = next;
    return { ok: true, off: paused };
  }

  // A native Dexi task change is acknowledged only after the dedicated
  // task file is replaced. Avoid writing unrelated profile data.
  saveTasks(id, tasks) {
    if (this._unreadableAccountFiles.get(id)?.has('tasks')) return false;
    try {
      const d = this.accountDir(id);
      fs.mkdirSync(d, { recursive: true });
      writeJsonAtomic(path.join(d, ACCOUNT_FILES.tasks), tasks);
      return true;
    } catch {
      return false;
    }
  }

  // Quick notes has a separate per-account, atomic store. A corrupt file
  // never looks like an empty note and is never overwritten implicitly.
  quickNotesRecord(id) {
    const file=path.join(this.accountDir(id),'quick-notes.json');
    if (isMissingFile(file)) return {text:'',legacyImported:false};
    const note=readJson(file);
    if (typeof note?.text!=='string' || note.text.length>20000 || typeof note.legacyImported!=='boolean')
      throw new Error('Could not read Quick notes.');
    return note;
  }

  readQuickNotes(id) { return this.quickNotesRecord(id).text; }

  writeQuickNotes(id,text,{legacyImported=this.quickNotesRecord(id).legacyImported}={}) {
    if (typeof text!=='string' || text.length>20000) throw new Error('Quick notes is limited to 20,000 characters.');
    const dir=this.accountDir(id);
    fs.mkdirSync(dir,{recursive:true});
    writeJsonAtomic(path.join(dir,'quick-notes.json'),{text,legacyImported},{requireFlush:true});
  }

  importQuickNotes(id,legacy) {
    const previous=this.quickNotesRecord(id);
    if (previous.legacyImported) return true;
    const combined=!previous.text || previous.text===legacy ? legacy : legacy+'\n'+previous.text;
    this.writeQuickNotes(id,combined,{legacyImported:true});
    return true;
  }

  // Explicit Code Save/Restore acknowledges only this account's committed
  // chat file. Independently recheck it: accountCache can predate a broken
  // or partially restored disk file.
  saveAccountChats(id, chats) {
    if (this.accountRegistryNeedsRecovery || this._unreadableAccountFiles.get(id)?.has('chats') || !validChatList(chats)) return false;
    const dir = this.accountDir(id), file = path.join(dir, ACCOUNT_FILES.chats);
    try {
      if (!fs.lstatSync(file).isFile() || !validChatList(readJson(file))) throw new Error('Invalid chat list');
    } catch (error) {
      if (error.code !== 'ENOENT' || !isMissingFile(file)) {
        const unreadable = this._unreadableAccountFiles.get(id) || new Set();
        unreadable.add('chats');
        this._unreadableAccountFiles.set(id, unreadable);
        return false;
      }
    }
    try {
      fs.mkdirSync(dir, { recursive: true });
      writeJsonAtomic(file, chats, { requireFlush: true });
      return true;
    } catch { return false; }
  }

  // Returns true when every account file was written, false when any write
  // failed (the reason stays in lastError). Navigation changes only its
  // two stores; full account mutations and the quit checkpoint are unchanged.
  saveAccountData(id, data, { navigationOnly = false } = {}) {
    try {
      const d = this.accountDir(id);
      fs.mkdirSync(d, { recursive: true });
      // A queued save can fire while the Settings dialog is still open.
      if (this.pendingSettingsHistoryClears.has(id)) this.checkSettingsHistoryStores(id);
      const unreadable = this._unreadableAccountFiles.get(id);
      const keys = navigationOnly ? ['history', 'topSites'] : Object.keys(ACCOUNT_FILES);
      const skipped = [];
      for (const key of keys) {
        const name = ACCOUNT_FILES[key];
        if (unreadable?.has(key)) { skipped.push(name); continue; }
        writeJsonAtomic(path.join(d, name), data[key] ?? this.blankAccountData()[key]);
      }
      this.lastError = skipped.length
        ? 'Could not read ' + skipped.join(', ') + '; original data kept'
        : '';
      return !skipped.length;
    } catch (e) {
      this.lastError = String((e && e.message) || e);
      console.warn('[dexerion] account save failed', id, this.lastError);
      return false;
    }
  }

  load() {
    this._savedGraphicsMode = null;
    fs.mkdirSync(this.dir, { recursive: true });
    // Migrate the legacy schedule.json to focus.json once (data preserved).
    let retryLegacyFocusCopy = false;
    try {
      const legacy = path.join(this.dir, 'schedule.json'), focus = this._path('focus');
      if (fs.existsSync(legacy) && isMissingFile(focus)) {
        try { fs.copyFileSync(legacy, focus, fs.constants.COPYFILE_EXCL); }
        catch { retryLegacyFocusCopy = !isMissingFile(legacy); }
      }
    } catch {}
    // The session and its account registry form a pair. Never open tabs
    // with a guessed owner, or overwrite the original on an unrelated save.
    this._unreadableSessionFiles.clear();
    this._accountRegistryWitness = undefined;
    this._unreadableSettings = false;
    this._unreadableFocus = false;
    this.data.settings = { ...DEFAULT_SETTINGS };
    this.data.accounts = [];
    this.data.defaultAccountId = 'default';
    this.data.tabs = { windows: [] };
    let accountsMissing = false;
    for (const key of Object.keys(this.files)) {
      try {
        const p = this._path(key);
        if (key === 'tabs' || key === 'accounts') {
          let raw, registryBytes;
          try {
            if (key === 'accounts') {
              registryBytes = fs.readFileSync(p);
              raw = JSON.parse(registryBytes.toString('utf8').replace(/^\uFEFF/, ''));
            } else raw = readJson(p);
          } catch (e) {
            if (e.code === 'ENOENT' && isMissingFile(p)) {
              if (key === 'accounts') accountsMissing = true;
              continue;
            }
            throw e;
          }
          if (key === 'tabs') {
            if (!Array.isArray(raw?.windows)) throw new Error('Invalid session window list');
            this.data.tabs = raw;
          } else {
            if (!Array.isArray(raw?.accounts) || raw.accounts.some(a => typeof a?.id !== 'string' || !a.id)) {
              throw new Error('Invalid account list');
            }
            this.data.accounts = raw.accounts;
            this.data.defaultAccountId = raw.defaultAccountId || 'default';
            this._accountRegistryWitness = registryBytes;
          }
          continue;
        }
        if (key === 'settings' || key === 'focus' || fs.existsSync(p)) {
          let raw;
          try { raw = readJson(p); }
          catch (error) {
            if ((key === 'settings' || key === 'focus') && error.code === 'ENOENT' && isMissingFile(p)) {
              // Do not let the GPU migration write defaults over a retryable legacy seed.
              if (key === 'focus' && retryLegacyFocusCopy) this._unreadableFocus = true;
              continue;
            }
            throw error;
          }
          if (key === 'settings') {
            if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid settings data');
            this.data.settings = {
              ...DEFAULT_SETTINGS, ...raw, theme: DEFAULT_THEME, accent: DEFAULT_ACCENT, ...appearancePatch(raw),
            };
            this.data.settings.restoreSession = raw?.restoreSession !== false;
            this.data.settings.fontSize = normalizeSize(this.data.settings.fontSize);
            this.data.settings.uiZoom = uiZoom.fromSettings(raw);
            // One-time migration of the old off/balanced/full GPU picker:
            // 'off' keeps its meaning (legal choice again), balanced/full map
            // to Adaptive. The write is deferred to the end of load() (after
            // every file has been read) so it can never flush defaults over a
            // file that has not been read yet.
            const migratedGpu = adaptivePower.migrateGpuMode(this.data.settings.gpuMode);
            if (adaptivePower.GPU_MODES.includes(raw.gpuMode)) this._savedGraphicsMode = raw.gpuMode;
            if (migratedGpu.changed) {
              this.data.settings.gpuMode = migratedGpu.value;
              this._migratedGpuMode = true;
            }
          }
          else if (key === 'focus') {
            if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid focus data');
            this.data.focus = {
              ...DEFAULT_FOCUS,
              ...raw,
              modes: Array.isArray(raw.modes) ? raw.modes : undefined,
              config: { ...DEFAULT_FOCUS.config, ...(raw.config || {}) },
            };
            // Legacy modes data is preserved on disk untouched (Focus Timer
            // replaced modes; nothing reads this anymore).
            if (raw.modes === undefined && raw.sessions === undefined) {
              this.data.focus.modes = [];
            }
          }
          else this.data[key] = raw;
        }
      } catch (e) {
        if (key === 'tabs' || key === 'accounts') this._unreadableSessionFiles.add(key);
        if (key === 'settings') this._unreadableSettings = true;
        if (key === 'focus') this._unreadableFocus = true;
        console.warn('[dexerion] profile load failed for', key, e.message);
      }
    }
    // Old, single-account sessions legitimately have no registry. A session
    // containing named account IDs is instead evidence of a partial restore.
    // An unreadable session cannot establish legacy ownership either.
    // Seeding Personal now would discard named rows on the next readable boot.
    if (accountsMissing && (this._unreadableSessionFiles.has('tabs') ||
        this.data.tabs.windows.some(w => w?.accountId != null && w.accountId !== 'default'))) {
      this._unreadableSessionFiles.add('accounts');
    }
    if (this._unreadableSessionFiles.has('accounts')) {
      this._unreadableSessionFiles.add('tabs');
      this.data.tabs = { windows: [] };
    } else if (accountsMissing) this._accountRegistryWitness = null;
    if (!this.data.settings.downloadDir) {
      this.data.settings.downloadDir = app.getPath('downloads');
    }
    this.ensureAccounts();
    // Persist the one-time Adaptive GPU migration (all files are read by now,
    // so the write reflects the complete on-disk state, not defaults).
    if (this._migratedGpuMode) {
      this._migratedGpuMode = false;
      try { this.saveNow(); } catch {}
    }
  }

  hasSavedGraphicsMode(mode) {
    return !this._unreadableSettings && adaptivePower.GPU_MODES.includes(mode)
      && this._savedGraphicsMode === mode && this.data.settings.gpuMode === mode;
  }

  // Both settings writers report the exact field after flush and replacement.
  // A partial patch to another field may preserve evidence, never create it.
  _writeSettings(value, requireFlush, includesGraphics) {
    const mode = value.gpuMode;
    const flushed = writeJsonAtomic(this._path('settings'), value, { requireFlush });
    this._savedGraphicsMode = flushed && adaptivePower.GPU_MODES.includes(mode)
      && (includesGraphics || this._savedGraphicsMode === mode) ? mode : null;
  }

  // Settings controls write only their approved fields. Unrelated tab or
  // history failures must not turn a committed preference into a false error.
  saveSettingsPatch(change,{requireFlush=false}={}) {
    if (this._unreadableSettings || !change || typeof change !== 'object' || Array.isArray(change)) return false;
    if (!Object.keys(change).length) return true;
    const file = this._path('settings');
    let current;
    try {
      current = readJson(file);
      if (current?.gpuMode !== this._savedGraphicsMode) this._savedGraphicsMode = null;
      if (!current || typeof current !== 'object' || Array.isArray(current)) return false;
    } catch (error) {
      this._savedGraphicsMode = null;
      if (error.code !== 'ENOENT' || !isMissingFile(file)) return false;
      current = {};
    }
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      this._writeSettings({ ...current, ...change }, requireFlush, Object.hasOwn(change, 'gpuMode'));
      Object.assign(this.data.settings, change);
      return true;
    } catch {
      return false;
    }
  }

  saveSessionRestorePreference(enabled) {
    return typeof enabled === 'boolean' && this.saveSettingsPatch({ restoreSession: enabled });
  }

  // A voluntary Graphics restart needs an exact session-file receipt. The
  // ordinary profile-wide save may report an error before or after tabs.
  saveGraphicsRestartSession() {
    if (this._unreadableSessionFiles.size) return 'unavailable';
    const file = this._path('tabs');
    const preserveForRecovery = () => {
      // A save may already be queued in this profile. Reuse the normal
      // recovery fence so refusing Restart doesn't leave those bytes exposed.
      this._unreadableSessionFiles.add('tabs');
      return 'unavailable';
    };
    for (let attempt = 0; ; attempt++) {
      try {
        const saved = readJson(file);
        // The restore reader requires a tabs array for every usable window.
        // Leave optional old fields and empty/workspace-only rows compatible.
        if (!Array.isArray(saved?.windows) || saved.windows.some(row => !Array.isArray(row?.tabs)))
          return preserveForRecovery();
        break;
      } catch (error) {
        if (error.code === 'ENOENT' && isMissingFile(file)) break;
        if (error instanceof SyntaxError || attempt !== 0) return preserveForRecovery();
        // One immediate retry for a transient read failure, never a timer.
      }
    }
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      return writeJsonAtomic(file, this.data.tabs, { requireFlush: true }) ? 'saved' : 'retry';
    } catch { return 'retry'; }
  }

  // Write the profile to disk NOW and report whether it worked.
  // The deferred saveSoon() below stays for the high-frequency mutations
  // (history, session, tab churn) where a 400 ms delay is fine. A page
  // that tells the user "Saved" needs the durable write, not a promise
  // of one - otherwise a full disk leaves the UI claiming a change that
  // is not on disk. Returns false and keeps the reason in lastError.
  saveNow() {
    clearTimeout(this._t);
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      for (const key of Object.keys(this.files)) {
        if (this._unreadableSessionFiles.has(key) || (key === 'settings' && this._unreadableSettings) ||
            (key === 'focus' && this._unreadableFocus)) continue;
        if (key === 'accounts') this._writeAccountRegistry(this.data.defaultAccountId);
        else if (key === 'settings') this._writeSettings(this.data[key], false, true);
        else writeJsonAtomic(this._path(key), this.data[key]);
      }
      const recovery = [];
      if (this._unreadableSessionFiles.size) {
        recovery.push('Session recovery needed; kept ' + [...this._unreadableSessionFiles].map(k => this.files[k]).join(', ') + ' unchanged');
      }
      if (this._unreadableSettings) recovery.push('Settings recovery needed; kept settings.json unchanged');
      if (this._unreadableFocus) recovery.push('Focus recovery needed; kept focus.json unchanged');
      this.lastError = recovery.join(' · ');
      return !recovery.length;
    } catch (e) {
      this.lastError = String((e && e.message) || e);
      console.warn('[dexerion] profile save failed', this.lastError);
      return false;
    }
  }

  save() {
    this.saveNow();
  }

  saveSoon() {
    clearTimeout(this._t);
    this._t = setTimeout(() => this.save(), 400);
  }
}

module.exports = { ProfileStore, DEFAULT_SETTINGS, DEFAULT_FOCUS, SEARCH_ENGINES, writeJsonAtomic, readJson,
  DEFAULT_AI_CONTEXT_CHARS, isAiContextChars };
