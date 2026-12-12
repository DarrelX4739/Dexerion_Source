// Synchronous, before chrome styles/first paint. Electron's nativeTheme
// already carries the saved app mode; the later state is authoritative.
(() => {
  'use strict';
  const root = document.documentElement;
  const params = new URLSearchParams(location.search);
  const preview = params.has('skin') && /^(dark|light)$/.test(params.get('mode') || '') ? params.get('mode') : '';
  const savedZoom = params.get('uiZoom');
  if (savedZoom !== null && /^(?:[0-9]|10)$/.test(savedZoom)) root.dataset.uiZoom = savedZoom;
  function applyZoom(value) {
    if (Number.isInteger(value) && value >= 0 && value <= 10) root.dataset.uiZoom = String(value);
  }
  let cachedLevel, cachedScale = 1;
  function scale() {
    const active = root.dataset.uiZoom;
    if (!active || active === '5') return 1;
    if (active !== cachedLevel) {
      const value = Number(getComputedStyle(root).getPropertyValue('--dx-ui-scale'));
      if (!(value >= .8 && value <= 1.32)) return 1; // stylesheet not loaded yet
      cachedLevel = active;
      cachedScale = value;
    }
    return cachedScale;
  }
  root.dataset.theme = preview || (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
  // Resize controls inside the current shell footprint during a gesture.
  // Moving an outer seam would leave a gap or cover the native Settings view.
  const previewFootprint = [
    ['tabstrip', 'w'], ['ai-sidebar', 'w'], ['toolbar', 'h'], ['bookmarkbar', 'h'],
    ['store-banner', 'h'], ['loginbar', 'h'], ['loginchoice', 'h'], ['membar', 'h'], ['tab-failure', 'h'],
  ];
  function freezeSizingFootprints() {
    const boxes = previewFootprint.map(([id, axis]) => {
      const box = document.getElementById(id);
      const rect = box?.getBoundingClientRect();
      const size = rect?.[axis === 'w' ? 'width' : 'height'];
      if (!(size > 0)) return null;
      const style = getComputedStyle(box);
      return { box, axis, size, top: style.marginTop, bottom: style.marginBottom, reserve: style.paddingBottom };
    }).filter(Boolean);
    for (const { box, axis, size, top, bottom, reserve } of boxes) {
      box.setAttribute('data-sizing-preview-box', axis);
      box.style.setProperty('--sizing-preview-size', size + 'px');
      if (axis === 'h') {
        box.style.setProperty('--sizing-preview-margin-top', top || '0px');
        box.style.setProperty('--sizing-preview-margin-bottom', bottom || '0px');
        if (box.id === 'toolbar') box.style.setProperty('--sizing-preview-address-reserve', reserve || '0px');
      }
    }
    root.toggleAttribute('data-sizing-preview', true);
  }
  function releaseSizingFootprints() {
    root.removeAttribute('data-sizing-preview');
    for (const [id] of previewFootprint) {
      const box = document.getElementById(id);
      if (!box?.hasAttribute('data-sizing-preview-box')) continue;
      box.removeAttribute('data-sizing-preview-box');
      for (const name of ['--sizing-preview-size', '--sizing-preview-margin-top', '--sizing-preview-margin-bottom', '--sizing-preview-address-reserve']) box.style.removeProperty(name);
    }
  }
  let previewZoom = null, onboardingTheme = null;
  let committedZoom = /^[0-9]$|^10$/.test(savedZoom || '') ? Number(savedZoom) : 5;
  function apply(value, palette = value) {
    if (!value) return;
    const mode = preview || onboardingTheme || palette.theme;
    if ((mode === 'light' || mode === 'dark') && root.dataset.theme !== mode) root.dataset.theme = mode;
    if (/^#[0-9a-f]{6}$/i.test(palette.accent || '') && root.style.getPropertyValue('--accent') !== palette.accent)
      root.style.setProperty('--accent', palette.accent);
    const level = palette.uiZoom ?? value.uiZoom;
    if (Number.isInteger(level) && level >= 0 && level <= 10) committedZoom = level;
    applyZoom(previewZoom ?? committedZoom);
    const size = value.fontSize;
    if (size && root.dataset.textSize !== size) root.dataset.textSize = size;
  }
  let lastChange = null;
  // A tab-group toggle or drag end renders cached tab state. A committed
  // palette must survive that redraw, but newer snapshots still own text size.
  function applySnapshot(ui) {
    const mode = ui?.onboardingTheme;
    onboardingTheme = mode === 'light' || mode === 'dark' ? mode : null;
    apply(ui, lastChange || ui);
  }
  window.DexShellAppearance = { applySnapshot, scale, get lastChange() { return lastChange; } };
  window.dexerion.on('dex:sizing-preview-paint', level => {
    if (level !== null && !(Number.isInteger(level) && level >= 0 && level <= 10)) return;
    if (previewZoom === level) return;
    if (level === null) releaseSizingFootprints();
    else if (previewZoom === null) freezeSizingFootprints();
    previewZoom = level;
    applyZoom(previewZoom ?? committedZoom);
    window.dispatchEvent(new Event('dex-ui-zoom-updated'));
  });
  window.dexerion.on('dex:ui-theme', value => {
    if (!value || (value.theme !== 'light' && value.theme !== 'dark') ||
        !/^#[0-9a-f]{6}$/i.test(value.accent || '')) return;
    lastChange = value;
    apply(value);
    window.dispatchEvent(new Event('dex-ui-zoom-updated'));
  });
})();
