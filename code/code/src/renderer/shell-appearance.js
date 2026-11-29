// Synchronous, before chrome styles/first paint. Electron's nativeTheme
// already carries the saved app mode; the later state is authoritative.
(() => {
  'use strict';
  const root = document.documentElement;
  const params = new URLSearchParams(location.search);
  const preview = params.has('skin') && /^(dark|light)$/.test(params.get('mode') || '') ? params.get('mode') : '';
  root.dataset.theme = preview || (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
  function apply(value) {
    if (!value) return;
    const mode = preview || value.theme;
    if ((mode === 'light' || mode === 'dark') && root.dataset.theme !== mode) root.dataset.theme = mode;
    if (/^#[0-9a-f]{6}$/i.test(value.accent || '') && root.style.getPropertyValue('--accent') !== value.accent)
      root.style.setProperty('--accent', value.accent);
    const size = value.fontSize;
    if (size && root.dataset.textSize !== size) root.dataset.textSize = size;
  }
  let lastChange = null;
  window.DexShellAppearance = { apply, get lastChange() { return lastChange; } };
  window.dexerion.on('dex:ui-theme', value => {
    lastChange = value;
    apply(value);
  });
})();
