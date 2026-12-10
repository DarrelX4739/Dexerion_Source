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
  function apply(value, palette = value) {
    if (!value) return;
    const mode = preview || palette.theme;
    if ((mode === 'light' || mode === 'dark') && root.dataset.theme !== mode) root.dataset.theme = mode;
    if (/^#[0-9a-f]{6}$/i.test(palette.accent || '') && root.style.getPropertyValue('--accent') !== palette.accent)
      root.style.setProperty('--accent', palette.accent);
    applyZoom(palette.uiZoom ?? value.uiZoom);
    const size = value.fontSize;
    if (size && root.dataset.textSize !== size) root.dataset.textSize = size;
  }
  let lastChange = null;
  // A tab-group toggle or drag end renders cached tab state. A committed
  // palette must survive that redraw, but newer snapshots still own text size.
  function applySnapshot(ui) { apply(ui, lastChange || ui); }
  window.DexShellAppearance = { applySnapshot, scale, get lastChange() { return lastChange; } };
  window.dexerion.on('dex:ui-theme', value => {
    if (!value || (value.theme !== 'light' && value.theme !== 'dark') ||
        !/^#[0-9a-f]{6}$/i.test(value.accent || '')) return;
    lastChange = value;
    apply(value);
    window.dispatchEvent(new Event('dex-ui-zoom-updated'));
  });
})();
