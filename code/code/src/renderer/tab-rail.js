'use strict';

(function expose(root) {
  const defaults = Object.freeze({ railMode: 'auto', railWidth: 220, railHoverDelay: 280, railCloseDelay: 380, railAnimate: false });
  function preferences(input = {}, base = defaults) {
    const result = { ...defaults };
    for (const [key, min, max] of [['railWidth', 176, 300], ['railHoverDelay', 0, 900], ['railCloseDelay', 0, 1500]]) {
      const n = input[key];
      result[key] = Number.isFinite(n) ? Math.round(Math.max(min, Math.min(max, n))) : base[key];
    }
    result.railMode = ['auto', 'expanded', 'compact'].includes(input.railMode) ? input.railMode : base.railMode;
    result.railAnimate = typeof input.railAnimate === 'boolean' ? input.railAnimate : base.railAnimate;
    return result;
  }
  function createRailController(onChange, { setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
    let prefs = defaults, open = false, pointer = false, focus = false, dragging = false, suppressed = false;
    let timer = null, pending = null;
    function cancel() { if (timer !== null) clearTimer(timer); timer = null; pending = null; }
    function transition(next) {
      cancel();
      if (open === next) return;
      open = next;
      onChange(open);
    }
    function reconcile(immediate = false) {
      if (prefs.railMode === 'expanded') { transition(true); return; }
      if (prefs.railMode === 'compact') { transition(!suppressed && (focus || dragging)); return; }
      if (suppressed) { transition(false); return; }
      const next = pointer || focus || dragging;
      if (next === open) { cancel(); return; }
      const delay = next ? (focus || dragging ? 0 : prefs.railHoverDelay) : prefs.railCloseDelay;
      if (immediate || !delay) { transition(next); return; }
      if (pending === next) return;
      cancel(); pending = next;
      timer = setTimer(() => transition(next), delay);
    }
    return {
      setPreferences(input) {
        const next = preferences(input);
        if (Object.keys(defaults).every(key => next[key] === prefs[key])) return;
        const changedMode = next.railMode !== prefs.railMode;
        prefs = next; cancel();
        if (changedMode) suppressed = false;
        reconcile(changedMode);
      },
      pointerOver(value) {
        pointer = value;
        if (!value && !focus) suppressed = false;
        reconcile();
      },
      keyboardFocus(value) {
        focus = value;
        if (!value && !pointer) suppressed = false;
        reconcile();
      },
      drag(value) { dragging = value; reconcile(); },
      dismiss() { suppressed = pointer || focus; reconcile(true); },
    };
  }
  function mount(doc, win, reportWidth) {
    const rail = doc.getElementById('tabstrip');
    const storageKey = 'dexerion.tabSidebar.v1';
    let prefs = defaults, policyOpen = false, toolPopup = false, groupEditor = false;
    let motion = null, compactPeek = false;
    const reduced = win.matchMedia('(prefers-reduced-motion: reduce)');
    function applyWidth() {
      const open = policyOpen || toolPopup || groupEditor;
      rail.classList.toggle('rail-open', open);
      rail.classList.toggle('rail-collapsed', !open);
      reportWidth();
      rail.dispatchEvent(new win.CustomEvent('dexerion:rail-layout', { detail: { expanded: policyOpen } }));
    }
    function stopMotion() {
      if (!motion) return;
      motion.onfinish = null;
      motion.cancel();
      motion = null;
    }
    function transition(open) {
      const wasOpen = rail.classList.contains('rail-open');
      const wasAnimating = Boolean(motion);
      stopMotion();
      policyOpen = open;
      if (wasOpen === open || !prefs.railAnimate || prefs.railMode !== 'auto' || toolPopup || groupEditor || reduced.matches || typeof rail.animate !== 'function') {
        applyWidth();
        return;
      }
      // Resize the native page only at the transition boundary. The optional
      // motion is a compositor reveal of the rail, not a stream of JS resizes.
      if (open) applyWidth();
      const cut = Math.max(0, Math.round(rail.getBoundingClientRect().width) - 48);
      if (!cut || (open && wasAnimating)) { applyWidth(); return; }
      const full = 'inset(0 0 0 0)', compact = 'inset(0 ' + cut + 'px 0 0)';
      motion = rail.animate(
        [{ clipPath: open ? compact : full }, { clipPath: open ? full : compact }],
        { duration: 140, easing: 'ease-out' },
      );
      motion.onfinish = () => {
        motion = null;
        if (!open) applyWidth();
      };
    }
    const policy = createRailController(transition);
    function show(next) {
      prefs = next;
      rail.style.setProperty('--tab-rail-width', next.railWidth + 'px');
      stopMotion();
      policy.setPreferences(next);
      if (!motion) applyWidth();
    }
    function read() {
      try {
        const value = JSON.parse(win.localStorage.getItem(storageKey) || '{}');
        return preferences(value && typeof value === 'object' ? value : {});
      } catch { return prefs; }
    }
    function save(patch) {
      const next = preferences(patch, read());
      try {
        win.localStorage.setItem(storageKey, JSON.stringify(next));
      } catch { return false; }
      show(next);
      return true;
    }
    show(read());
    win.addEventListener('storage', e => { if (e.key === storageKey || e.key === null) show(read()); });
    const compactTool = el => rail.classList.contains('rail-collapsed') &&
      Boolean(el?.closest?.('[data-compact-sidebar-tool]'));
    // Sidebar mini controls must not vanish from underneath the pointer or
    // keyboard focus as the enclosed rail's auto-expand timer elapses.
    const reportPointer = e => {
      if (e.pointerType !== 'touch') policy.pointerOver(!compactTool(e.target));
    };
    rail.addEventListener('pointerenter', reportPointer);
    rail.addEventListener('pointerover', reportPointer);
    rail.addEventListener('pointerleave', e => {
      if (e.pointerType === 'touch') return;
      compactPeek = false;
      policy.pointerOver(false);
      reportFocus();
    });
    const reportFocus = () => {
      const active = doc.activeElement;
      const inside = Boolean(active && rail.contains(active));
      if (!inside) compactPeek = false;
      policy.keyboardFocus(inside && !compactTool(active) &&
        !active.closest('#sidebar-tool-popup') && (compactPeek || active.matches(':focus-visible')));
    };
    // Compact is manually revealable even when the pointer policy is off.
    rail.addEventListener('click', e => {
      if (rail.classList.contains('rail-collapsed') && !e.target.closest('button, input, select, textarea, a')) {
        compactPeek = prefs.railMode === 'compact';
        rail.focus({ preventScroll: true });
        policy.keyboardFocus(true);
      }
    });
    rail.addEventListener('focusin', reportFocus);
    rail.addEventListener('focusout', () => queueMicrotask(reportFocus));
    rail.addEventListener('dragstart', () => policy.drag(true));
    doc.addEventListener('dragend', () => policy.drag(false));
    doc.addEventListener('drop', () => policy.drag(false));
    doc.addEventListener('keydown', e => {
      if (e.defaultPrevented || e.key !== 'Escape' || !rail.contains(doc.activeElement)) return;
      e.preventDefault();
      compactPeek = false;
      if (doc.activeElement !== rail) rail.focus({ preventScroll: true });
      policy.dismiss();
    });
    win.addEventListener('blur', () => { policy.pointerOver(false); policy.keyboardFocus(false); policy.drag(false); });
    reduced.addEventListener('change', () => {
      if (!reduced.matches || !motion) return;
      stopMotion();
      applyWidth();
    });
    return { isExpanded: () => policyOpen, read: () => ({ ...prefs }), apply: save, setToolPopup(open) {
      if (toolPopup === open) return;
      toolPopup = open;
      stopMotion();
      applyWidth();
    }, setGroupEditor(open) {
      if (groupEditor === open) return;
      groupEditor = open;
      stopMotion();
      applyWidth();
    } };
  }

  const api = { defaults, preferences, createRailController, mount };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.DexTabRail = api;
})(globalThis);
