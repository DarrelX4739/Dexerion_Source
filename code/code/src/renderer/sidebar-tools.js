'use strict';

(function expose(root) {
  const catalog = Object.freeze([
    ['timer', 'Focus timer', 'M12 3v3m-3-3h6m4 4 1-1M12 10v4l2 1m-2 7a8 8 0 1 0 0-16 8 8 0 0 0 0 16Z'],
    ['tasks', 'Tasks', 'm3 7 2 2 3-4m-5 9 2 2 3-4m3-5h10m-10 7h10m-10 7h10'],
    ['notes', 'Quick notes', 'M5 4h14v16H5zM8 8h8m-8 4h8m-8 4h4'],
    ['calculator', 'Calculator', 'M6 3h12v18H6zM9 7h6m-6 4h1m4 0h1m-6 3h1m4 0h1m-6 3h1m4 0h1'],
    ['units', 'Unit converter', 'M3 8h17l-4-4m4 4-4 4m5 4H4l4-4m-4 4 4 4'],
    ['stopwatch', 'Stopwatch', 'M9 3h6m-3 0v3m7 1 2-2m-9 5v4m8 0a8 8 0 1 1-16 0 8 8 0 0 1 16 0Z'],
    ['clock', 'World clock', 'M3 12h18m-9-9c2 2 3 5 3 9s-1 7-3 9c-2-2-3-5-3-9s1-7 3-9Zm9 9a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z'],
    ['random', 'Dice and coin', 'M5 4h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Zm3 4h.01M12 12h.01M16 16h.01'],
    ['text', 'Text tools', 'M3 5h18M12 5v14m-4 0h8'],
  ].map(([id, title, iconPath]) => Object.freeze({ id, title, iconPath })));
  const worldClockCities = Object.freeze({
    UTC: 'UTC', 'Australia/Sydney': 'Sydney', 'Europe/London': 'London',
    'Asia/Tokyo': 'Tokyo', 'Asia/Kolkata': 'Kolkata', 'America/New_York': 'New York',
    'America/Los_Angeles': 'Los Angeles', 'Pacific/Auckland': 'Auckland',
  });
  function worldClockFormatter(zone, locale) {
    if (typeof zone !== 'string' || !Object.hasOwn(worldClockCities, zone)) return null;
    return new Intl.DateTimeFormat(locale, { timeZone: zone, weekday: 'short', hour: 'numeric', minute: '2-digit' });
  }
  const storeKey = 'dexerion.sidebarTools.v1';
  const unitTypes = {
    Length: { m: 1, km: 1000, cm: .01, mi: 1609.344, yd: .9144, ft: .3048, in: .0254 },
    Mass: { kg: 1, g: .001, lb: .45359237, oz: .028349523125 },
    Temperature: { '°C': null, '°F': null, K: null },
  };
  function preferences(input) {
    const prefs = {};
    for (const { id } of catalog) if (['inline', 'popup'].includes(input?.[id])) prefs[id] = input[id];
    return prefs;
  }
  function readPreferences(raw) {
    // Restore the original sidebar tools on an uncustomized profile. Any
    // saved placement, including a missing key (Off), remains the user's.
    return raw === null ? {timer:'inline', tasks:'inline'} : preferences(JSON.parse(raw));
  }
  function calculate(a, b, operation) {
    if (![a, b].every(Number.isFinite)) return null;
    if (operation === '/' && b === 0) return null;
    const n = operation === '+' ? a + b : operation === '-' ? a - b :
      operation === '*' ? a * b : operation === '/' ? a / b : NaN;
    return Number.isFinite(n) ? n : null;
  }
  function convert(value, kind, from, to) {
    const group = unitTypes[kind];
    if (!Number.isFinite(value) || !group || !Object.hasOwn(group, from) || !Object.hasOwn(group, to)) return null;
    if (kind !== 'Temperature') return value * group[from] / group[to];
    const c = from === '°F' ? (value - 32) * 5 / 9 : from === 'K' ? value - 273.15 : value;
    return to === '°F' ? c * 9 / 5 + 32 : to === 'K' ? c + 273.15 : c;
  }
  const diceSides = Object.freeze([4, 6, 8, 10, 12, 20]);
  function randomOutcome(action, sides, random = Math.random) {
    if (action === 'flip' && sides === undefined) return random() < .5 ? 'Heads' : 'Tails';
    if (action === 'roll' && diceSides.includes(sides)) return 1 + Math.floor(random() * sides);
    return null;
  }
  function textCounts(value) {
    return { words: value.trim().split(/\s+/u).filter(Boolean).length,
      characters: Array.from(value).length, lines: value ? value.split(/\r\n|[\r\n]/u).length : 0 };
  }
  const numberText = n => Number.isFinite(n) ? String(Number(n.toPrecision(12))) : '—';

  function stopwatchTime(elapsedMs) {
    const seconds = Math.floor(elapsedMs / 1000);
    return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
      .map(value => String(value).padStart(2, '0')).join(':');
  }

  function createStopwatch(now) {
    let startedAt = null, elapsedMs = 0;
    const state = () => ({
      running: startedAt !== null,
      elapsedMs: Math.floor(elapsedMs + (startedAt === null ? 0 : now() - startedAt)),
    });
    function run(action) {
      switch (action) {
        case 'status': break;
        case 'start':
          if (startedAt === null) startedAt = now();
          break;
        case 'pause':
          if (startedAt !== null) { elapsedMs += now() - startedAt; startedAt = null; }
          break;
        case 'reset': startedAt = null; elapsedMs = 0; break;
        default: return null;
      }
      return state();
    }
    return Object.freeze({ state, run });
  }

  function mount(doc, win, rail, legacyHooks = {}) {
    const find = id => doc.getElementById(id);
    const tabstrip = find('tabstrip');
    const inline = find('sidebar-tool-inline'), dock = find('sidebar-tool-dock'), icons = find('sidebar-tool-icons');
    const popup = find('sidebar-tool-popup'), popupBody = find('sidebar-tool-popup-body');
    const stash = find('sidebar-tool-stash'), closeButton = find('sidebar-tool-close');
    const records = new Map();
    // This is the only stopwatch for the shell. Ticks paint it but do not
    // advance its clock, so hiding the panel does not stop elapsed time.
    const stopwatch = createStopwatch(() => win.performance.now());
    let repaintStopwatch;
    function runStopwatch(action) {
      const state = stopwatch.run(action);
      if (state && action !== 'status') repaintStopwatch?.(state);
      return state;
    }
    let prefs, active = null, expanded = rail.isExpanded();
    const miniTasks = find('tm-open'), miniClock = find('rm-open');
    const inlineNative = id => (id === 'timer' || id === 'tasks') && prefs[id] === 'inline';
    const openFromRail = item => prefs[item.id] === 'inline' && (expanded || inlineNative(item.id));
    function make(name, text) {
      const e = doc.createElement(name);
      if (text != null) e.textContent = text;
      return e;
    }
    function field(parent, label, el) {
      el.setAttribute('aria-label', label);
      const row = make('label', label);
      row.append(el); parent.append(row);
      return el;
    }
    function button(parent, label, action) {
      const b = make('button', label);
      b.type = 'button'; b.onclick = action; parent.append(b);
      return b;
    }
    function selection(parent, label, entries) {
      const s = field(parent, label, make('select'));
      replaceOptions(s, entries);
      return s;
    }
    function replaceOptions(select, entries) {
      select.replaceChildren(...entries.map(entry => {
        const opt = make('option', Array.isArray(entry) ? entry[1] : entry);
        opt.value = Array.isArray(entry) ? entry[0] : entry;
        return opt;
      }));
    }
    function numeric(parent, label, initial) {
      const input = make('input');
      input.type = 'number'; input.step = 'any'; input.value = initial;
      return field(parent, label, input);
    }
    function output(parent, label) {
      const o = make('output'); o.setAttribute('aria-label', label); parent.append(o);
      return o;
    }
    function notesBody(body) {
      const t = field(body, 'Local notes', make('textarea'));
      t.rows = 5; t.maxLength = 20000; t.placeholder = 'Write a note…';
      const bridge = win.dexerion;
      const feedback = output(body, 'Notes status');
      feedback.setAttribute('aria-live', 'polite');
      feedback.textContent = 'Loading this account’s Quick Notes…';
      let saved = null, newer = null, saving = false, visible = false, refreshId = 0, announcedRevision = -1;
      const knownRevision = () => newer?.revision ?? saved?.revision ?? -1;
      const updateControls = () => {
        t.disabled = !saved || saving;
        saveButton.disabled = !saved || Boolean(newer) || saving;
        reloadButton.hidden = !newer;
        reloadButton.disabled = saving;
      };
      const adopt = (note, status) => {
        saved = note;
        newer = null;
        t.value = note.text;
        feedback.textContent = status || 'Stored on this device for this account.';
        updateControls();
      };
      const receive = (note, status) => {
        if (typeof note?.text !== 'string' || !Number.isSafeInteger(note.revision) ||
            note.revision < (newer?.revision ?? saved?.revision ?? 0)) return;
        if (!saved || t.value === saved.text || t.value === note.text) {
          adopt(note, status);
        } else if (note.revision > saved.revision) {
          newer = note;
          feedback.textContent = 'The saved note changed. Your draft is still here. Copy it before loading the saved note.';
          updateControls();
        }
      };
      async function refresh() {
        const id = ++refreshId;
        try {
          const result = await bridge.invoke('dex:quick-notes', { action: 'read' });
          if (id !== refreshId) return;
          if (result?.ok) receive(result.note);
          else throw new Error('not available');
        } catch {
          if (id === refreshId && !newer) feedback.textContent = 'Could not load Quick Notes.';
        }
      }
      const saveButton = button(body, 'Save note', async () => {
        if (!saved || newer || saving) return;
        saving = true;
        updateControls();
        try {
          const result = await bridge.invoke('dex:quick-notes', { action: 'save', text: t.value, revision: saved.revision });
          if (result?.ok) receive(result.note, 'Note saved.');
          else if (result?.code === 'conflict') receive(result.note);
          else feedback.textContent = 'Could not save the note. Your draft is still here.';
        } catch {
          feedback.textContent = 'Could not save the note. Your draft is still here.';
        } finally {
          saving = false;
          updateControls();
          if (visible && announcedRevision > knownRevision()) void refresh();
        }
      });
      const reloadButton = button(body, 'Discard draft and load saved note', () => {
        if (newer && !saving) adopt(newer, 'Loaded the saved note.');
      });
      t.addEventListener('input', () => {
        if (newer && t.value === newer.text) adopt(newer);
      });
      bridge?.on?.('dex:quick-note-changed', revision => {
        if (!Number.isSafeInteger(revision)) return;
        announcedRevision = Math.max(announcedRevision, revision);
        // The main process may notify us before our own save acknowledgment.
        // Keep its feedback unless a genuinely newer revision then lands.
        if (visible && !saving && announcedRevision > knownRevision()) void refresh();
      });
      updateControls();
      return show => {
        if (show && !visible) void refresh();
        visible = show;
      };
    }
    function calculatorBody(body) {
      const a = numeric(body, 'First number', '0');
      const op = selection(body, 'Operation', [['+', 'Add (+)'], ['-', 'Subtract (−)'], ['*', 'Multiply (×)'], ['/', 'Divide (÷)']]);
      const b = numeric(body, 'Second number', '0');
      const answer = output(body, 'Calculator result');
      function update() { answer.textContent = numberText(calculate(a.valueAsNumber, b.valueAsNumber, op.value)); }
      body.addEventListener('input', update); body.addEventListener('change', update); update();
    }
    function unitsBody(body) {
      const kind = selection(body, 'Measurement', Object.keys(unitTypes));
      const value = numeric(body, 'Amount', '1');
      const from = selection(body, 'From unit', []), to = selection(body, 'To unit', []);
      const answer = output(body, 'Conversion result');
      function update() { answer.textContent = numberText(convert(value.valueAsNumber, kind.value, from.value, to.value)); }
      function changeKind() {
        const entries = Object.keys(unitTypes[kind.value]);
        replaceOptions(from, entries); replaceOptions(to, entries); to.selectedIndex = 1;
        update();
      }
      kind.addEventListener('change', changeKind); body.addEventListener('input', update);
      body.addEventListener('change', update); changeKind();
    }
    function stopwatchBody(body) {
      let ticker = null, visible = false;
      const display = output(body, 'Elapsed time');
      const view = (state = stopwatch.state()) => { display.textContent = stopwatchTime(state.elapsedMs); };
      const actions = make('div'); actions.className = 'sidebar-tool-actions'; body.append(actions);
      const toggle = button(actions, 'Start', () => runStopwatch(stopwatch.state().running ? 'pause' : 'start'));
      button(actions, 'Reset', () => runStopwatch('reset'));
      repaintStopwatch = (state = stopwatch.state()) => {
        if (ticker !== null) { win.clearInterval(ticker); ticker = null; }
        toggle.textContent = state.running ? 'Pause' : 'Start';
        view(state);
        if (visible && state.running && !doc.hidden) ticker = win.setInterval(view, 250);
      };
      repaintStopwatch();
      return show => {
        visible = show;
        repaintStopwatch();
      };
    }
    function worldClockBody(body) {
      const zone = selection(body, 'Time zone', Object.entries(worldClockCities));
      const display = output(body, 'Local time');
      let ticker = null, formatter;
      function view() { display.textContent = formatter.format(new Date()); }
      function bind() {
        formatter = worldClockFormatter(zone.value);
        view();
      }
      zone.addEventListener('change', bind); bind();
      return visible => {
        if (ticker != null) { win.clearInterval(ticker); ticker = null; }
        if (visible && !doc.hidden) { view(); ticker = win.setInterval(view, 15000); }
      };
    }
    function randomBody(body) {
      const display = output(body, 'Roll or flip result'); display.textContent = '—';
      const die = selection(body, 'Die sides', diceSides.map(String));
      die.value = '6';
      const actions = make('div'); actions.className = 'sidebar-tool-actions'; body.append(actions);
      button(actions, 'Roll die', () => { display.textContent = String(randomOutcome('roll', Number(die.value))); });
      button(actions, 'Flip coin', () => { display.textContent = randomOutcome('flip'); });
    }
    function textBody(body) {
      const t = field(body, 'Text to inspect', make('textarea')); t.rows = 4; t.maxLength = 20000;
      const display = output(body, 'Text counts');
      function update() {
        const { words, characters, lines } = textCounts(t.value);
        display.textContent = words + ' words · ' + characters + ' chars · ' + lines + ' lines';
      }
      t.addEventListener('input', update); update();
      const actions = make('div'); actions.className = 'sidebar-tool-actions'; body.append(actions);
      button(actions, 'UPPERCASE', () => { t.value = t.value.toLocaleUpperCase().slice(0, t.maxLength); update(); });
      button(actions, 'lowercase', () => { t.value = t.value.toLocaleLowerCase().slice(0, t.maxLength); update(); });
    }
    const builders = { notes: notesBody, calculator: calculatorBody, units: unitsBody, stopwatch: stopwatchBody,
      clock: worldClockBody, random: randomBody, text: textBody };
    function record(item) {
      if (records.has(item.id)) return records.get(item.id);
      const wrapper = make('section'); wrapper.className = 'sidebar-tool-panel'; wrapper.hidden = true;
      wrapper.setAttribute('aria-label', item.title);
      wrapper.dataset.sidebarTool = item.id;
      const title = make('h3', item.title);
      const existing = find(item.id === 'timer' ? 'rail-timer' : item.id === 'tasks' ? 'rail-tasks' : '');
      let changed;
      if (existing) {
        wrapper.append(title, existing);
        changed = visible => {
          existing.hidden = !visible;
          // A restored inline tool can mount while the shell's own handlers
          // are still initializing. Paint legacy state only after that stack
          // completes so the widget cannot interrupt mounting the next tool.
          if (visible) win.queueMicrotask(() => {
            if (!existing.hidden && existing.isConnected) legacyHooks[item.id]?.();
          });
        };
      } else {
        const body = make('div'); body.className = 'sidebar-tool-fields'; wrapper.append(title, body);
        changed = builders[item.id](body);
      }
      const state = { wrapper, title, changed, visible: false };
      records.set(item.id, state);
      return state;
    }
    function display(item, parent, show) {
      const state = show ? record(item) : records.get(item.id);
      if (!state) return;
      if (state.wrapper.parentElement !== parent) parent.append(state.wrapper);
      state.title.hidden = parent === popupBody || inlineNative(item.id);
      state.wrapper.hidden = !show;
      if (state.visible !== show) { state.visible = show; state.changed?.(show); }
    }
    function open(id) {
      if (active === id) { dismiss(); return; }
      active = id;
      rail.setToolPopup(true);
      render();
      closeButton.focus();
    }
    function dismiss(restore = true) {
      if (!active) return;
      const id = active; active = null;
      rail.setToolPopup(false);
      render();
      if (restore) {
        const inline = inlineNative(id);
        const miniTimer = find('rm-run')?.hidden ? find('rm-start') : miniClock;
        const mini = inline && !expanded ? (id === 'tasks' ? miniTasks : miniTimer) : null;
        const full = inline ? find(id === 'tasks' ? 'tk-add-toggle' : 'rt-toggle') : null;
        (mini || icons.querySelector('[data-tool-id="' + id + '"]') || full || tabstrip)?.focus();
      }
    }
    function render() {
      const iconIds = catalog.filter(item => prefs[item.id] && (!inlineNative(item.id) &&
        (prefs[item.id] === 'popup' || !expanded || active === item.id))).map(item => item.id);
      if (active && !prefs[active]) { dismiss(false); return; }
      const iconKey = iconIds.join('|');
      if (icons.dataset.items !== iconKey) {
        icons.dataset.items = iconKey;
        icons.replaceChildren(...iconIds.map(id => {
          const item = catalog.find(row => row.id === id), b = make('button');
          const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
          svg.setAttribute('viewBox', '0 0 24 24');
          svg.setAttribute('aria-hidden', 'true');
          const path = doc.createElementNS(svg.namespaceURI, 'path');
          path.setAttribute('d', item.iconPath); svg.append(path); b.append(svg);
          b.type = 'button'; b.dataset.toolId = id; b.title = item.title;
          b.setAttribute('aria-label', 'Open ' + item.title);
          b.setAttribute('aria-haspopup', 'dialog'); b.setAttribute('aria-controls', 'sidebar-tool-popup');
          b.onclick = () => open(id);
          return b;
        }));
      }
      for (const b of icons.children) b.setAttribute('aria-expanded', String(b.dataset.toolId === active));
      for (const item of catalog) {
        const inPopup = item.id === active;
        const inRail = openFromRail(item) && !inPopup;
        display(item, inPopup ? popupBody : inRail ? inline : stash, inRail || inPopup);
      }
      inline.hidden = !catalog.some(item => openFromRail(item) && item.id !== active);
      dock.hidden = iconIds.length === 0 && !active;
      miniTasks?.setAttribute('aria-expanded',String(active === 'tasks'));
      miniClock?.setAttribute('aria-expanded',String(active === 'timer'));
      popup.hidden = !active;
      if (active) find('sidebar-tool-popup-title').textContent = catalog.find(item => item.id === active).title;
    }
    function save(changes) {
      const next = preferences({ ...prefs, ...changes });
      try {
        win.localStorage.setItem(storeKey, JSON.stringify(next));
        prefs = next;
        render();
        return true;
      } catch { return false; }
    }
    function read() {
      try { prefs = readPreferences(win.localStorage.getItem(storeKey)); } catch { prefs ||= readPreferences(null); }
      render();
    }
    closeButton.onclick = () => dismiss();
    if (miniClock) miniClock.onclick = () => { if (inlineNative('timer')) open('timer'); };
    if (miniTasks) miniTasks.onclick = () => { if (inlineNative('tasks')) open('tasks'); };
    tabstrip.addEventListener('dexerion:rail-layout', e => { expanded = e.detail.expanded; render(); });
    doc.addEventListener('keydown', e => {
      if (e.key !== 'Escape' || !active) return;
      e.preventDefault(); dismiss();
    }, true);
    doc.addEventListener('pointerdown', e => { if (active && !dock.contains(e.target) && !miniTasks?.contains(e.target) && !miniClock?.contains(e.target)) dismiss(false); });
    win.addEventListener('blur', () => dismiss(false));
    doc.addEventListener('visibilitychange', () => {
      for (const [id, state] of records) if (builders[id]) state.changed?.(state.visible);
    });
    win.addEventListener('storage', e => { if (e.key === storeKey || e.key === null) read(); });
    read();
    return Object.freeze({
      read: () => ({ ...prefs }),
      readEffective: () => Object.fromEntries(catalog.map(({ id }) => [id, prefs[id] || 'off'])),
      apply: save,
      runStopwatch,
    });
  }

  const api = { catalog, preferences, readPreferences, calculate, convert, textCounts, numberText, diceSides, randomOutcome, worldClockCities, worldClockFormatter, createStopwatch, stopwatchTime, mount };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.DexSidebarTools = api;
})(globalThis);
