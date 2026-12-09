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
    ['nowPlaying', 'Now Playing', 'M3 12h2m2-4v8m4-12v16m4-12v8m4-6v4m2-2h1'],
  ].map(([id, title, iconPath]) => Object.freeze({ id, title, iconPath })));
  const storeKey = 'dexerion.sidebarTools.v1';
  const inlineCloseDelay = 1000;
  const notesKey = 'dexerion.sidebarTools.notes.v1';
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
  function textCounts(value) {
    return { words: value.trim().split(/\s+/u).filter(Boolean).length,
      characters: Array.from(value).length, lines: value ? value.split(/\r\n|[\r\n]/u).length : 0 };
  }

  const numberText = n => Number.isFinite(n) ? String(Number(n.toPrecision(12))) : '—';

  function mount(doc, win, rail, legacyHooks = {}) {
    const find = id => doc.getElementById(id);
    const tabstrip = find('tabstrip');
    const inline = find('sidebar-tool-inline'), dock = find('sidebar-tool-dock'), icons = find('sidebar-tool-icons');
    const popup = find('sidebar-tool-popup'), popupBody = find('sidebar-tool-popup-body');
    const stash = find('sidebar-tool-stash'), closeButton = find('sidebar-tool-close');
    const records = new Map();
    let prefs, active = null, expanded = rail.isExpanded();
    let revealed = null, hoveredLauncher = null, dismissedHover = null;
    let pointerInInline = false, closeTimer = null;
    const miniTasks = find('tm-open'), miniClock = find('rm-open');
    const inlineNative = id => (id === 'timer' || id === 'tasks') && prefs[id] === 'inline';
    const openFromRail = item => prefs[item.id] === 'inline' &&
      (expanded ? revealed === item.id : inlineNative(item.id));
    const preservesFocus = () => {
      const focused = doc.activeElement;
      if (!revealed || !focused) return false;
      const launcher = focused.closest('[data-tool-id]');
      return (icons.contains(launcher) && launcher.dataset.toolId === revealed) ||
        (inline.contains(focused) && records.get(revealed)?.wrapper.contains(focused));
    };
    function cancelInlineClose() {
      if (closeTimer !== null) { win.clearTimeout(closeTimer); closeTimer = null; }
    }
    function resetReveal() {
      cancelInlineClose();
      revealed = null;
      pointerInInline = false;
    }
    function scheduleInlineClose() {
      if (!revealed || pointerInInline || hoveredLauncher === revealed || preservesFocus()) {
        cancelInlineClose();
        return;
      }
      if (closeTimer !== null) return;
      const owner = revealed;
      closeTimer = win.setTimeout(() => {
        closeTimer = null;
        if (revealed !== owner || pointerInInline || hoveredLauncher === owner || preservesFocus()) return;
        resetReveal();
        render();
      }, inlineCloseDelay);
    }
    function reveal(id, focus = false) {
      if (!expanded || prefs[id] !== 'inline') return;
      if (active) dismiss(false);
      if (revealed !== id) { resetReveal(); revealed = id; render(); }
      if (focus) records.get(id).wrapper.focus();
      scheduleInlineClose();
    }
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
    // Import the old scratchpad even when the panel is closed, so Dexi
    // can use it on the first conversation after upgrading.
    const bridge=win.dexerion;
    let legacyImport=Promise.resolve();
    try {
      const legacy=win.localStorage.getItem(notesKey);
      if (legacy!==null && bridge) legacyImport=bridge.invoke('dex:quick-notes','import',legacy)
        .then(ok=>{if(ok && win.localStorage.getItem(notesKey)===legacy) win.localStorage.removeItem(notesKey);})
        .catch(()=>{});
    } catch {}
    function notesBody(body) {
      const t = field(body, 'Local notes', make('textarea'));
      t.rows = 5; t.maxLength = 20000; t.placeholder = 'Write a note…';
      const feedback = output(body, 'Notes status');
      feedback.textContent = 'Stored on this browser profile.';
      let baseline=null, revision=0, edits=0, cleanEdit=0;
      let pending=null, loading=false, checkingSave=false, conflict=false, shown=false;
      const hasDraft=()=>t.value!==baseline || edits!==cleanEdit;
      function showSaved(extra='') {
        feedback.textContent=(t.value===baseline?'Note saved.':'Earlier note saved. Your newer edits are not saved yet.')+
          (extra?' '+extra:'');
      }
      t.addEventListener('input',()=>{
        edits++;
        if(pending || conflict || baseline===null)return;
        if(t.value===baseline)cleanEdit=edits;
        feedback.textContent=hasDraft()?'Unsaved changes.':'Stored on this browser profile.';
      });
      async function load() {
        // Main broadcasts its writes before resolving Save. Read once the
        // exact write settles, so an echo can't repaint a newer local edit
        // and a later peer append isn't replaced by the save's older reply.
        if(pending){pending.refresh=true;return;}
        const id=++revision;
        loading=true;
        try {
          await legacyImport;
          if(id!==revision)return;
          const saved=await bridge.invoke('dex:quick-notes','read');
          if(id!==revision)return;
          const initial=baseline===null, changed=!initial && baseline!==saved;
          if(baseline!==null && hasDraft()){
            if(changed){
              conflict=true;
              feedback.textContent='Quick notes changed elsewhere. Your edits are still here. Copy them before reloading.';
            }else if(checkingSave)showSaved();
            return;
          }
          baseline=saved;
          cleanEdit=edits;
          conflict=false;
          if(t.value!==saved)t.value=saved;
          t.disabled=false;
          if(initial)feedback.textContent='Stored on this browser profile.';
          else if(changed)feedback.textContent='Quick notes updated elsewhere.';
          else if(checkingSave)showSaved();
        }catch{
          if(id!==revision)return;
          if(checkingSave)showSaved('Could not check for other changes.');
          else if(baseline===null)feedback.textContent='Could not load Quick notes.';
          else if(!hasDraft())feedback.textContent='Could not refresh Quick notes.';
        }finally{
          if(id===revision){loading=false;checkingSave=false;}
        }
      }
      t.disabled=true;
      const save=button(body,'Save note',async()=>{
        if(baseline===null || pending)return;
        const text=t.value, expected=baseline;
        const request={edit:edits,refresh:loading};
        pending=request;
        revision++;loading=false;checkingSave=false;
        save.setAttribute('aria-disabled','true');
        feedback.textContent='Saving note…';
        try {
          baseline=await bridge.invoke('dex:quick-notes','save',text,expected);
          // Do not adopt an external baseline for any later unsaved draft.
          // Even a user edit back to the old saved values is an edit.
          cleanEdit=request.edit;
          conflict=false;
          if(request.refresh){
            checkingSave=true;
            feedback.textContent='Checking Quick notes for other changes…';
          }else showSaved();
        }catch(error){
          const stale=/Quick notes changed before saving\./.test(String(error?.message||error));
          if(stale)conflict=true;
          feedback.textContent=stale?'Quick notes changed before saving. Your edits are still here.':
            'Could not save the note. Your edits are still here.';
        }finally{
          pending=null;
          save.removeAttribute('aria-disabled');
        }
        if(request.refresh)await load();
      });
      save.addEventListener('keydown',event=>{
        if(event.repeat && (event.key==='Enter'||event.key===' '))event.preventDefault();
      });
      bridge?.on('dex:quick-notes-changed',load);
      return visible=>{
        if(visible===shown)return;
        shown=visible;
        // Only opening an uninitialized editor can retry its initial read.
        // Layout/visibility repeats or reopening a loaded draft never reload it.
        if(visible && baseline===null && !loading){
          feedback.textContent='Loading Quick notes…';
          load();
        }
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
      let row={elapsed:0,running:false}, observed=0, ticker=null, visible=false;
      const display=output(body,'Elapsed time');
      const view=()=>{
        const total=Math.floor((row.elapsed+(row.running?win.performance.now()-observed:0))/1000);
        display.textContent=[Math.floor(total/3600),Math.floor(total/60)%60,total%60]
          .map(n=>String(n).padStart(2,'0')).join(':');
      };
      function update() {
        if(ticker!==null) {win.clearInterval(ticker);ticker=null;}
        view();
        if(visible && row.running && !doc.hidden) ticker=win.setInterval(view,250);
      }
      function receive(next) {
        if(!next) return;
        row=next;observed=win.performance.now();toggle.textContent=row.running?'Pause':'Start';update();
      }
      const run=action=>bridge?.invoke('dex:sidebar-stopwatch',action).then(receive).catch(()=>{});
      const actions=make('div');actions.className='sidebar-tool-actions';body.append(actions);
      const toggle=button(actions,'Start',()=>run(row.running?'pause':'start'));
      button(actions,'Reset',()=>run('reset'));
      bridge?.on('dex:sidebar-stopwatch-changed',receive);
      view();
      return show=>{visible=show;if(show) run('status');update();};
    }
    function worldClockBody(body) {
      const zone = selection(body, 'Time zone', [
        ['UTC', 'UTC'], ['Australia/Sydney', 'Sydney'], ['Europe/London', 'London'],
        ['Asia/Tokyo', 'Tokyo'], ['Asia/Kolkata', 'Kolkata'], ['America/New_York', 'New York'],
        ['America/Los_Angeles', 'Los Angeles'], ['Pacific/Auckland', 'Auckland'],
      ]);
      const display = output(body, 'Local time');
      let ticker = null, formatter;
      function view() { display.textContent = formatter.format(new Date()); }
      function bind() {
        formatter = new Intl.DateTimeFormat(undefined, {
          timeZone: zone.value, weekday: 'short', hour: 'numeric', minute: '2-digit',
        });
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
      const die = selection(body, 'Die sides', ['4', '6', '8', '10', '12', '20']);
      die.value = '6';
      const actions = make('div'); actions.className = 'sidebar-tool-actions'; body.append(actions);
      button(actions, 'Roll die', () => { display.textContent = String(1 + Math.floor(Math.random() * Number(die.value))); });
      button(actions, 'Flip coin', () => { display.textContent = Math.random() < .5 ? 'Heads' : 'Tails'; });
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
    function nowPlayingBody(body) {
      const status = make('div', 'No tabs are playing audio in this window.');
      status.className = 'sidebar-media-status';
      status.setAttribute('role', 'status');
      const list = make('ul');
      list.className = 'sidebar-media-list';
      list.addEventListener('keydown', event => {
        // A held key must not activate a different track if its first
        // focused row is replaced by a later audio snapshot.
        if (event.repeat && (event.key === 'Enter' || event.key === ' ')) event.preventDefault();
      });
      body.append(status, list);
      const rows = new Map();
      let watching = false;
      const bridge = win.dexerion;
      const run = (id, action) => bridge.invoke('dex:now-playing-action', id, action)
        .then(ok => { if (ok && action === 'switch' && active === 'nowPlaying') dismiss(false); })
        .catch(() => {});
      bridge.on('dex:now-playing-state', items => {
        if (!watching) return;
        const focused = doc.activeElement;
        const order = list.contains(focused) && doc.hasFocus() ? [...rows.values()] : [];
        const index = order.findIndex(row => row.go === focused || row.mute === focused);
        const keep = new Set(items.map(item => item.id));
        for (const [id, row] of rows) {
          if (!keep.has(id)) { row.root.remove(); rows.delete(id); }
        }
        for (const item of items) {
          let row = rows.get(item.id);
          if (!row) {
            const root = make('li'), title = make('strong'), detail = make('span');
            const actions = make('div');
            actions.className = 'sidebar-tool-actions';
            root.append(title, detail, actions);
            const go = button(actions, 'Switch tab', () => run(item.id, 'switch'));
            const mute = button(actions, 'Mute', () => run(item.id, row.muted ? 'unmute' : 'mute'));
            row = { root, title, detail, go, mute, muted: false };
            rows.set(item.id, row);
            list.append(root);
          }
          row.muted = item.muted;
          row.title.textContent = item.title;
          row.title.title = item.title;
          row.detail.textContent = (item.muted ? 'Muted' : 'Playing audio') + (item.active ? ' · Current tab' : '');
          row.mute.textContent = item.muted ? 'Unmute' : 'Mute';
          row.mute.setAttribute('aria-label', row.mute.textContent + ' ' + item.title);
          row.go.disabled = item.active;
          row.go.setAttribute('aria-label', 'Switch to ' + item.title);
        }
        status.textContent = items.length ? '' : 'No tabs are playing audio in this window.';
        status.hidden = items.length > 0;
        if (index >= 0 && !focused.isConnected && doc.activeElement === doc.body && doc.hasFocus()) {
          const action = order[index].go === focused ? 'go' : 'mute';
          const nearby = [...order.slice(index + 1), ...order.slice(0, index).reverse(), ...rows.values()];
          const replacement = nearby.find(row => row[action].isConnected && !row[action].disabled);
          // The existing named panel is a stable, non-activating anchor if
          // there is no matching action or another snapshot changes status.
          (replacement?.[action] || body.parentElement)?.focus();
        }
      });
      return show => {
        const next = show && !doc.hidden;
        if (next === watching) return;
        watching = next;
        status.hidden = false;
        status.textContent = next ? 'Checking for audio…' : '';
        if (!next) { rows.clear(); list.replaceChildren(); }
        bridge.invoke('dex:now-playing-watch', next).catch(() => {
          if (watching && next) status.textContent = 'Audio controls are unavailable.';
        });
      };
    }
    const builders = { notes: notesBody, calculator: calculatorBody, units: unitsBody, stopwatch: stopwatchBody,
      clock: worldClockBody, random: randomBody, text: textBody, nowPlaying: nowPlayingBody };
    function record(item) {
      if (records.has(item.id)) return records.get(item.id);
      const wrapper = make('section'); wrapper.className = 'sidebar-tool-panel'; wrapper.hidden = true;
      wrapper.setAttribute('aria-label', item.title);
      wrapper.tabIndex = -1;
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
      resetReveal();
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
        (mini || icons.querySelector('[data-tool-id="' + id + '"]') || full || find('rail-settings-btn') || find('rail-pin'))?.focus();
      }
    }
    function render() {
      if (revealed && (!expanded || prefs[revealed] !== 'inline')) resetReveal();
      const iconIds = catalog.filter(item => prefs[item.id] && (expanded || !inlineNative(item.id))).map(item => item.id);
      if (dismissedHover && !iconIds.includes(dismissedHover)) dismissedHover = null;
      if (active && !prefs[active]) { dismiss(false); return; }
      const iconKey = iconIds.join('|');
      if (icons.dataset.items !== iconKey) {
        icons.dataset.items = iconKey;
        hoveredLauncher = null;
        icons.replaceChildren(...iconIds.map(id => {
          const item = catalog.find(row => row.id === id), b = make('button');
          const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
          svg.setAttribute('viewBox', '0 0 24 24');
          svg.setAttribute('aria-hidden', 'true');
          const path = doc.createElementNS(svg.namespaceURI, 'path');
          path.setAttribute('d', item.iconPath); svg.append(path); b.append(svg);
          b.type = 'button'; b.dataset.toolId = id; b.title = item.title;
          b.setAttribute('aria-label', 'Open ' + item.title);
          b.addEventListener('pointerenter', e => {
            if (e.pointerType === 'touch') return;
            hoveredLauncher = id;
            if (dismissedHover !== id && !active && !preservesFocus()) reveal(id);
            scheduleInlineClose();
          });
          b.addEventListener('pointerleave', () => {
            if (hoveredLauncher === id) hoveredLauncher = null;
            if (dismissedHover === id) dismissedHover = null;
            scheduleInlineClose();
          });
          b.onclick = e => {
            if (dismissedHover === id) dismissedHover = null;
            if (expanded && prefs[id] === 'inline') reveal(id, e.detail === 0);
            else open(id);
          };
          return b;
        }));
      }
      for (const b of icons.children) {
        const id = b.dataset.toolId, inlinePlacement = prefs[id] === 'inline';
        b.dataset.placement = prefs[id];
        b.setAttribute('aria-expanded', String(id === active || id === revealed));
        if (expanded && inlinePlacement) b.removeAttribute('aria-haspopup');
        else b.setAttribute('aria-haspopup', 'dialog');
        b.setAttribute('aria-controls', expanded && inlinePlacement ? 'sidebar-tool-inline' : 'sidebar-tool-popup');
      }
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
    inline.addEventListener('pointerenter', e => {
      if (e.pointerType !== 'touch' && revealed) { pointerInInline = true; cancelInlineClose(); }
    });
    inline.addEventListener('pointerleave', () => { pointerInInline = false; scheduleInlineClose(); });
    for (const region of [inline, icons]) {
      region.addEventListener('focusin', scheduleInlineClose);
      region.addEventListener('focusout', () => win.queueMicrotask(scheduleInlineClose));
    }
    tabstrip.addEventListener('dexerion:rail-layout', e => { expanded = e.detail.expanded; render(); });
    doc.addEventListener('keydown', e => {
      if (e.key !== 'Escape' || !(active || revealed) || e.defaultPrevented ||
          e.isComposing || e.keyCode === 229 || e.target?.closest?.('dialog[open]')) return;
      e.preventDefault();
      if (e.repeat) return;
      if (active) { dismiss(); return; }
      const launcher = icons.querySelector('[data-tool-id="' + revealed + '"]');
      const restore = inline.contains(doc.activeElement);
      if (hoveredLauncher === revealed) dismissedHover = revealed;
      resetReveal();
      render();
      if (restore) launcher?.focus();
    }, true);
    doc.addEventListener('pointerdown', e => { if (active && !dock.contains(e.target) && !miniTasks?.contains(e.target) && !miniClock?.contains(e.target)) dismiss(false); });
    win.addEventListener('blur', () => {
      hoveredLauncher = null;
      dismissedHover = null;
      resetReveal();
      if (active) dismiss(false);
      else render();
    });
    doc.addEventListener('visibilitychange', () => {
      for (const [id, state] of records) if (builders[id]) state.changed?.(state.visible);
    });
    win.addEventListener('storage', e => { if (e.key === storeKey || e.key === null) read(); });
    read();
    return Object.freeze({
      read: () => ({ ...prefs }),
      readEffective: () => Object.fromEntries(catalog.map(({ id }) => [id, prefs[id] || 'off'])),
      apply: save,
    });
  }

  const api = { catalog, preferences, readPreferences, calculate, convert, textCounts, numberText, mount };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.DexSidebarTools = api;
})(globalThis);
