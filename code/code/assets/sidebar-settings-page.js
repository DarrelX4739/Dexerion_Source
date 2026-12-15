'use strict';
(() => {
  const root = document.getElementById('sidebar');
  if (!root) return;
  const status = root.querySelector('#sidebar-save-status');
  const toolRows = root.querySelector('#sidebar-tool-rows');
  const rail = [...root.querySelectorAll('[data-sidebar]')];
  const toolControls = new Map();
  let saving = Promise.resolve(), ready = false;

  // Reserve focus ownership before waiting on saves. A later edit or focus
  // supersedes even a refresh that has not started its IPC yet.
  let focusRevision = 0, editRevision = 0;
  let paintedRail, draft = null;

  // Focus alone must not cancel reconciliation of an invalid edit.
  function beginEdit() {
    focusRevision++;
    return ++editRevision;
  }

  function setStatus(message, error = false) {
    status.textContent = message;
    status.toggleAttribute('data-error', error);
  }
  function paint(state) {
    if (!toolControls.size) for (const item of state.catalog) {
      const row = document.createElement('div'); row.className = 'dx-row';
      const text = document.createElement('div'); text.className = 'tx';
      const title = document.createElement('b'); title.textContent = item.title;
      const control = document.createElement('div'); control.className = 'ctl';
      const select = document.createElement('select'); select.setAttribute('aria-label', item.title + ' placement');
      for (const [value, label] of [['off', 'Off'], ['inline', 'Inline'], ['popup', 'Icon / popup']]) {
        const option = document.createElement('option'); option.value = value; option.textContent = label; select.append(option);
      }
      select.onchange = () => save({ tools: { [item.id]: select.value } });
      text.append(title); control.append(select); row.append(text, control); toolRows.append(row);
      toolControls.set(item.id, select);
    }
    for (const [id, input] of toolControls) input.value = state.tools[id] || 'off';
    for (const input of rail) {
      const key = input.dataset.sidebar;
      if (input.type === 'checkbox') input.checked = state.rail[key];
      else input.value = state.rail[key];
      input.disabled = (key === 'railHoverDelay' || key === 'railCloseDelay' || key === 'railAnimate') && state.rail.railMode !== 'auto';
    }
    paintedRail = state.rail;
    draft = null;
    root.dataset.ready = 'true';
    ready = true;
  }
  async function read(attempts = 1, stale = () => false) {
    for (let i = 0; i < attempts; i++) {
      try {
        const state = await window.dexerion.invoke('dex:sidebar-settings');
        if (!stale()) paint(state);
        return;
      } catch (err) {
        if (stale()) return;
        if (i + 1 === attempts) setStatus('Sidebar settings could not be loaded. Reload this page to try again.', true);
        else await new Promise(resolve => setTimeout(resolve, 125));
      }
    }
  }
  function save(patch) {
    beginEdit();
    const perform = async () => {
      try {
        paint(await window.dexerion.invoke('dex:sidebar-settings', patch));
        setStatus('Sidebar settings saved.');
      } catch (err) {
        await read();
        setStatus('Could not save the sidebar setting. Try again.', true);
      }
    };
    saving = saving.then(perform, perform);
  }
  // Number fields can have uncommitted text across a window focus cycle.
  // Restoring the painted value may never produce a change event.
  for (const input of rail) if (input.type === 'number') {
    input.oninput = () => {
      if (!ready) return;
      beginEdit();
      draft = input.value === String(paintedRail[input.dataset.sidebar]) ? null : input;
    };
    input.onblur = () => {
      if (draft === input && document.activeElement !== input) draft = null;
    };
  }
  for (const input of rail) input.onchange = async () => {
    if (draft === input) draft = null;
    const value = input.type === 'checkbox' ? input.checked : input.type === 'number' ? input.valueAsNumber : input.value;
    if (input.type === 'number' && (!Number.isFinite(value) || !input.checkValidity())) {
      const revision = beginEdit();
      const stale = () => revision !== editRevision;
      await read(1, stale);
      if (stale()) return;
      setStatus('Enter a value between ' + input.min + ' and ' + input.max + '.', true);
      return;
    }
    save({ rail: { [input.dataset.sidebar]: value } });
  };
  window.addEventListener('focus', () => {
    if (!ready || draft) return;
    const revision = ++focusRevision;
    const stale = () => revision !== focusRevision;
    saving.then(() => {
      if (!stale()) return read(1, stale);
    });
  });
  read(6);
})();
