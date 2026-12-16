'use strict';

(function expose(root) {
  const catalog = Object.freeze([
    ['timer', 'Focus timer', 'M5 3h14M5 21h14M7 3v4l5 5-5 5v4m10-18v4l-5 5 5 5v4'],
    ['tasks', 'Tasks', 'm3 7 2 2 3-4m-5 9 2 2 3-4m3-5h10m-10 7h10m-10 7h10'],
    ['notes', 'Quick notes', 'M5 4h14v16H5zM8 8h8m-8 4h8m-8 4h4'],
    ['stopwatch', 'Stopwatch', 'M9 3h6m-3 0v3m7 1 2-2m-9 5v4m8 0a8 8 0 1 1-16 0 8 8 0 0 1 16 0Z'],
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
      body.classList.add('sidebar-notes');
      const t = field(body, 'Local notes', make('textarea'));
      t.rows = 5; t.maxLength = 20000; t.placeholder = 'Write a note…';
      const footer = make('div'); footer.className = 'sidebar-notes-footer'; body.append(footer);
      const feedback = output(footer, 'Notes status');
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
      let retry=null;
      function preventHeldActivation(event){
        if(event.repeat && (event.key==='Enter'||event.key===' '))event.preventDefault();
      }
      function retryInitialRead(){
        if(shown && baseline===null && !loading)load();
      }
      async function load() {
        // Main broadcasts its writes before resolving Save. Read once the
        // exact write settles, so an echo can't repaint a newer local edit
        // and a later peer append isn't replaced by the save's older reply.
        if(pending){pending.refresh=true;return;}
        const id=++revision;
        loading=true;
        if(baseline===null){
          feedback.textContent='Loading Quick notes…';
          retry?.setAttribute('aria-disabled','true');
        }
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
          if(initial){
            feedback.textContent='Stored on this browser profile.';
            if(retry){
              // A held Enter must not type into the editor or activate Save.
              if(shown && doc.activeElement===retry && doc.hasFocus())body.parentElement.focus();
              retry.remove();
              retry=null;
            }
          }
          else if(changed)feedback.textContent='Quick notes updated elsewhere.';
          else if(checkingSave)showSaved();
        }catch{
          if(id!==revision)return;
          if(checkingSave)showSaved('Could not check for other changes.');
          else if(baseline===null){
            feedback.textContent='Could not load Quick notes.';
            if(!retry){
              retry=button(footer,'Retry',retryInitialRead);
              retry.addEventListener('keydown',event=>{
                // Space activates on release, which may follow a failed read.
                if(loading && event.key===' ')event.preventDefault();
                else preventHeldActivation(event);
              });
            }
            retry.removeAttribute('aria-disabled');
          }
          else if(!hasDraft())feedback.textContent='Could not refresh Quick notes.';
        }finally{
          if(id===revision){loading=false;checkingSave=false;}
        }
      }
      t.disabled=true;
      const save=button(footer,'Save note',async()=>{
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
      save.addEventListener('keydown',preventHeldActivation);
      bridge?.on('dex:quick-notes-changed',load);
      return visible=>{
        if(visible===shown)return;
        shown=visible;
        if(visible)retryInitialRead();
      };
    }
    function stopwatchBody(body) {
      body.classList.add('sidebar-stopwatch');
      let row={elapsed:0,running:false}, observed=0, ticker=null, visible=false;
      const readout=make('div'); readout.className='sidebar-stopwatch-readout'; body.append(readout);
      const heading=make('div'); heading.className='sidebar-stopwatch-heading'; readout.append(heading);
      const caption=make('span','Elapsed time'); caption.className='sidebar-stopwatch-caption';
      caption.setAttribute('aria-hidden','true'); heading.append(caption);
      const status=make('span'); status.className='sidebar-stopwatch-status';
      status.setAttribute('role','status'); heading.append(status);
      const display=output(readout,'Elapsed time');
      // Announce state changes rather than speaking over the user on every tick.
      display.setAttribute('aria-live','off');
      const view=()=>{
        const total=Math.floor((row.elapsed+(row.running?win.performance.now()-observed:0))/1000);
        const elapsed=[Math.floor(total/3600),Math.floor(total/60)%60,total%60]
          .map(n=>String(n).padStart(2,'0')).join(':');
        if(display.textContent!==elapsed) display.textContent=elapsed;
      };
      function update() {
        if(ticker!==null) {win.clearInterval(ticker);ticker=null;}
        view();
        if(visible && row.running && !doc.hidden) ticker=win.setInterval(view,250);
      }
      function paintState() {
        const phase=row.running?'running':row.elapsed>0?'paused':'ready';
        if(readout.dataset.phase===phase)return;
        readout.dataset.phase=phase;
        status.textContent=row.running?'Running':phase==='paused'?'Paused':'Ready';
        toggleLabel.textContent=row.running?'Pause':'Start';
        toggleIcon.setAttribute('d',row.running?'M9 5v14m6-14v14':'m8 5 11 7-11 7z');
      }
      // Main broadcasts before replying. Its matching reply must not restart
      // the elapsed clock or overwrite a later change in this window.
      let sequence=0, applied=0, latestStatus=0;
      function receive(next,order) {
        if(!next || order<=applied) return;
        applied=order;
        row=next;observed=win.performance.now();paintState();update();
      }
      function run(action) {
        const order=++sequence;
        if(action==='status') latestStatus=order;
        bridge?.invoke('dex:sidebar-stopwatch',action).then(next=>{
          if(action==='status' && (!visible || order!==latestStatus)) return;
          receive(next,order);
        }).catch(()=>{});
      }
      const actions=make('div');actions.className='sidebar-stopwatch-actions';body.append(actions);
      function transport(iconPath,label,act) {
        const control=button(actions,'',act);
        const svg=doc.createElementNS('http://www.w3.org/2000/svg','svg');
        svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');svg.setAttribute('focusable','false');
        const path=doc.createElementNS(svg.namespaceURI,'path');path.setAttribute('d',iconPath);svg.append(path);
        const text=make('span',label);control.replaceChildren(svg,text);
        return [control,text,path];
      }
      const [toggle,toggleLabel,toggleIcon]=transport('m8 5 11 7-11 7z','Start',()=>run(row.running?'pause':'start'));
      toggle.className='sidebar-stopwatch-primary';
      transport('M4 11a8 8 0 1 1 2 6m-2-6V5m0 6h6','Reset',()=>run('reset'));
      bridge?.on('dex:sidebar-stopwatch-changed',next=>receive(next,++sequence));
      paintState();view();
      return show=>{visible=show;if(show) run('status');update();};
    }
    function nowPlayingBody(body) {
      body.classList.add('sidebar-now-playing');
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
      const feedback = make('p');
      feedback.className = 'sidebar-media-feedback';
      feedback.setAttribute('role','status');
      feedback.hidden = true;
      body.append(status, list, feedback);
      const rows = new Map();
      let watching = false, watchGeneration = 0;
      const bridge = win.dexerion;
      const run = (id, action) => bridge.invoke('dex:now-playing-action', id, action)
        .then(ok => { if (ok && action === 'switch' && active === 'nowPlaying') dismiss(false); })
        .catch(() => {});
      async function playback(id, row) {
        if (row.transport.hasAttribute('aria-disabled')) return;
        const action = row.paused ? 'resume' : 'pause';
        const generation = watchGeneration;
        row.transport.setAttribute('aria-disabled', 'true');
        feedback.hidden = true;
        const ok = await bridge.invoke('dex:now-playing-action', id, action, row.documentId).catch(() => false);
        row.transport.removeAttribute('aria-disabled');
        if (!watching || watchGeneration !== generation || ok) return;
        feedback.textContent = action === 'pause'
          ? 'Could not pause this player. Try its controls in the tab.'
          : 'Could not resume all playback. Try the controls in the tab.';
        feedback.hidden = false;
      }
      bridge.on('dex:now-playing-state', items => {
        if (!watching) return;
        const focused = doc.activeElement;
        const order = list.contains(focused) && doc.hasFocus() ? [...rows.values()] : [];
        const index = order.findIndex(row => row.go === focused || row.mute === focused || row.transport === focused);
        const keep = new Set(items.map(item => item.id));
        for (const [id, row] of rows) {
          if (!keep.has(id)) { row.root.remove(); rows.delete(id); }
        }
        for (const item of items) {
          let row = rows.get(item.id);
          if (!row) {
            const root = make('li'), title = make('strong'), detail = make('span');
            const track = make('div'), actions = make('div'), metadata = make('div');
            track.className = 'sidebar-media-track';
            metadata.className = 'sidebar-media-metadata';
            const art = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
            art.setAttribute('viewBox', '0 0 24 24');
            art.setAttribute('aria-hidden', 'true');
            art.setAttribute('focusable', 'false');
            const signal = doc.createElementNS(art.namespaceURI, 'path');
            signal.setAttribute('d', 'M5 10v4m5-8v12m5-16v20m5-13v6');
            art.append(signal);
            metadata.append(title, detail);
            track.append(art, metadata);
            actions.className = 'sidebar-tool-actions';
            root.append(track, actions);
            const transport = button(actions, 'Pause', () => void playback(item.id, row));
            transport.className = 'sidebar-media-transport';
            const go = button(actions, 'Switch tab', () => run(item.id, 'switch'));
            const mute = button(actions, 'Mute', () => run(item.id, row.muted ? 'unmute' : 'mute'));
            row = { root, title, detail, go, mute, transport, muted: false, paused: false };
            rows.set(item.id, row);
            list.append(root);
          }
          row.muted = item.muted;
          row.documentId = item.documentId;
          row.paused = Boolean(item.paused);
          row.root.toggleAttribute('data-playing-paused', row.paused);
          row.root.toggleAttribute('data-current', item.active);
          row.root.toggleAttribute('data-muted', item.muted);
          row.title.textContent = item.title;
          row.title.title = item.title;
          const state = row.paused ? (item.muted ? 'Player paused · Tab muted' : 'Player paused')
            : item.muted ? 'Muted' : 'Playing audio';
          row.detail.textContent = state + (item.active ? ' · Current tab' : '');
          const playbackLabel = row.paused ? 'Resume' : 'Pause';
          if (row.transport.textContent !== playbackLabel) row.transport.textContent = playbackLabel;
          row.transport.setAttribute('aria-label', playbackLabel + ' ' + item.title);
          row.mute.textContent = item.muted ? 'Unmute' : 'Mute';
          row.mute.setAttribute('aria-label', row.mute.textContent + ' ' + item.title);
          row.go.disabled = item.active;
          row.go.setAttribute('aria-label', 'Switch to ' + item.title);
        }
        status.textContent = items.length ? '' : 'No tabs are playing audio in this window.';
        status.hidden = items.length > 0;
        if (index >= 0 && !focused.isConnected && doc.activeElement === doc.body && doc.hasFocus()) {
          const action = order[index].go === focused ? 'go' : order[index].mute === focused ? 'mute' : 'transport';
          const nearby = [...order.slice(index + 1), ...order.slice(0, index).reverse(), ...rows.values()];
          const replacement = nearby.find(row => row[action].isConnected && !row[action].disabled && !row[action].hasAttribute('aria-disabled'));
          // The existing named panel is a stable, non-activating anchor if
          // there is no matching action or another snapshot changes status.
          (replacement?.[action] || body.parentElement)?.focus();
        }
      });
      return show => {
        const next = show && !doc.hidden;
        if (next === watching) return;
        watching = next;
        watchGeneration++;
        feedback.hidden = true;
        status.hidden = false;
        status.textContent = next ? 'Checking for audio…' : '';
        if (!next) { rows.clear(); list.replaceChildren(); }
        bridge.invoke('dex:now-playing-watch', next).catch(() => {
          if (watching && next) status.textContent = 'Audio controls are unavailable.';
        });
      };
    }
    const builders = { notes: notesBody, stopwatch: stopwatchBody, nowPlaying: nowPlayingBody };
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
