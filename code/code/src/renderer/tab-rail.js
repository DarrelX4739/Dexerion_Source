'use strict';

(function expose(root) {
  const defaults = Object.freeze({ railMode: 'auto', railWidth: 230, railHoverDelay: 280, railCloseDelay: 380, railAnimate: false });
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
  function storedPreferences(input) {
    // Rebalance only earlier defaults; a width chosen in the new Settings is
    // still its literal pixel value, including a deliberate choice of a previous default after this update.
    if ((input?.railWidth === 204 && !input.railSizeVersion)
        || (input?.railWidth === 256 && input.railSizeVersion !== 3))
      return preferences({ ...input, railWidth: defaults.railWidth });
    return preferences(input && typeof input === 'object' ? input : {});
  }
  function createRailController(onChange, { setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
    let prefs = defaults, open = false, pointer = false, focus = false, dragging = false, suppressed = false;
    let compactPinTray = false;
    let timer = null, pending = null;
    function cancel() { if (timer !== null) clearTimer(timer); timer = null; pending = null; }
    function transition(next) {
      cancel();
      if (open === next) return;
      open = next;
      onChange(open);
    }
    function reconcile(immediate = false) {
      if (prefs.railMode !== 'auto') { transition(prefs.railMode === 'expanded'); return; }
      if (suppressed || compactPinTray) { transition(false); return; }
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
      setCompactPinTray(value) {
        if (compactPinTray === value) return;
        compactPinTray = value;
        if (!value && prefs.railMode === 'auto') suppressed = pointer || focus;
        reconcile(true);
      },
      dismiss() { suppressed = pointer || focus; reconcile(true); },
    };
  }
  // Derive context from the current workspace snapshot only. Parse URLs
  // only for visually identical titles, and never expose URL details.
  function duplicateTabContext(tabs) {
    const byTitle = new Map(), result = new Map();
    for (const tab of tabs) {
      if (tab.pinned) continue;
      const title = String(tab.title || tab.url || 'New Tab').trim().replace(/\s+/g, ' ');
      const group = byTitle.get(title);
      if (!group) byTitle.set(title, tab);
      else if (Array.isArray(group)) group.push(tab);
      else byTitle.set(title, [group, tab]);
    }
    for (const group of byTitle.values()) {
      if (!Array.isArray(group)) continue;
      // Label every duplicate, including different hosts. App IDs are
      // allocated as t1, t2, ...; these numbers do not jump on reorder.
      const id = tab => String(tab.id);
      group.sort((a, b) => id(a).length - id(b).length || (id(a) > id(b) ? 1 : id(a) < id(b) ? -1 : 0));
      group.forEach((tab, index) => {
        let host = '';
        try {
          const url = new URL(tab.url);
          if (url.protocol === 'https:' || url.protocol === 'http:') host = url.hostname;
        } catch {}
        result.set(id(tab), { host, number: index + 1 });
      });
    }
    return result;
  }
  function mount(doc, win, reportWidth) {
    const rail = doc.getElementById('tabstrip');
    const pin = doc.getElementById('rail-pin');
    const settingsButton = doc.getElementById('rail-settings-btn');
    const storageKey = 'dexerion.tabSidebar.v1';
    let prefs = defaults, lastUnpinned = 'auto', policyOpen = false, toolPopup = false, groupEditor = false;
    let motion = null;
    const reduced = win.matchMedia('(prefers-reduced-motion: reduce)');
    function applyWidth() {
      const open = policyOpen || toolPopup || groupEditor;
      const previousFocus = rail.classList.contains('rail-open') !== open ? doc.activeElement : null;
      rail.classList.toggle('rail-open', open);
      rail.classList.toggle('rail-collapsed', !open);
      reportWidth();
      rail.dispatchEvent(new win.CustomEvent('dexerion:rail-layout', {
        detail: { expanded: policyOpen, previousFocus },
      }));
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
      const factor = win.DexShellAppearance?.scale() || 1;
      // A CSS custom property contains its unevaluated calc. Native and
      // renderer geometry agree on the authored compact baseline of 54 DIPs.
      const compactWidth = 54 * factor;
      const cut = Math.max(0, rail.offsetWidth - compactWidth);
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
      if (next.railMode !== 'expanded') lastUnpinned = next.railMode;
      rail.style.setProperty('--tab-rail-width', next.railWidth + 'px');
      const pinned = next.railMode === 'expanded';
      const pinLabel = pinned ? 'Unpin tab sidebar' : 'Keep tab sidebar expanded';
      pin.setAttribute('aria-pressed', String(pinned));
      pin.setAttribute('aria-label', pinLabel);
      pin.title = pinLabel;
      stopMotion();
      policy.setPreferences(next);
      if (!motion) applyWidth();
    }
    function read() {
      try {
        const value = JSON.parse(win.localStorage.getItem(storageKey) || '{}');
        return storedPreferences(value);
      } catch { return prefs; }
    }
    function save(patch) {
      const next = preferences(patch, read());
      try {
        win.localStorage.setItem(storageKey, JSON.stringify({ ...next, railSizeVersion: 3 }));
      } catch { return false; }
      show(next);
      return true;
    }
    show(read());
    win.addEventListener('storage', e => { if (e.key === storageKey || e.key === null) show(read()); });
    const compactTool = el => rail.classList.contains('rail-collapsed') &&
      Boolean(el?.closest?.('[data-compact-sidebar-tool]'));
    // Hover the entire rail, even the pinned area. Delay only while a
    // pointer is held down on a compact target, so it can finish its click.
    let overRail = false, press = null;
    function pointerOver(value) {
      overRail = value;
      if (!press) policy.pointerOver(value);
    }
    rail.addEventListener('pointerover', e => { if (e.pointerType !== 'touch') pointerOver(true); });
    rail.addEventListener('pointerleave', e => { if (e.pointerType !== 'touch') pointerOver(false); });
    rail.addEventListener('pointerdown', e => {
      if (e.button !== 0 || e.pointerType === 'touch' || !rail.classList.contains('rail-collapsed')) return;
      press = { id:e.pointerId };
      policy.pointerOver(false);
    }, true);
    function release(e) {
      const owned = press;
      if (!owned || owned.id !== e.pointerId) return;
      // Click runs after pointerup. Let it open the explicit compact pin tray
      // before Auto can replace the compact button with the expanded grid.
      win.setTimeout(() => {
        if (press !== owned) return;
        press = null;
        policy.pointerOver(overRail);
      }, 0);
    }
    doc.addEventListener('pointerup', release, true);
    doc.addEventListener('pointercancel', release, true);
    const reportFocus = () => {
      const active = doc.activeElement;
      policy.keyboardFocus(Boolean(active && rail.contains(active) && !compactTool(active) &&
        !active.closest('#sidebar-tool-popup') && active.matches(':focus-visible')));
    };
    rail.addEventListener('focusin', reportFocus);
    rail.addEventListener('focusout', () => queueMicrotask(reportFocus));
    rail.addEventListener('dragstart', () => policy.drag(true));
    doc.addEventListener('dragend', () => policy.drag(false));
    doc.addEventListener('drop', () => policy.drag(false));
    doc.addEventListener('keydown', e => {
      if (e.defaultPrevented || e.key !== 'Escape' || !rail.contains(doc.activeElement)) return;
      policy.dismiss();
    });
    win.addEventListener('blur', () => { press = null; pointerOver(false); policy.keyboardFocus(false); policy.drag(false); });
    pin.addEventListener('click', () => save({ railMode: prefs.railMode === 'expanded' ? lastUnpinned : 'expanded' }));
    settingsButton.addEventListener('click', () => {
      win.dexerion.invoke('dex:new-tab', 'dexerion://settings#sidebar', false).catch(() => {});
    });
    reduced.addEventListener('change', () => {
      if (!reduced.matches || !motion) return;
      stopMotion();
      applyWidth();
    });
    return { isExpanded: () => policyOpen, read: () => ({ ...prefs }), apply: save,
      setCompactPinTray: policy.setCompactPinTray, setToolPopup(open) {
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

  const api = { defaults, preferences, storedPreferences, createRailController, duplicateTabContext, mount };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.DexTabRail = api;
})(globalThis);
