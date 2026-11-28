/* Hover for exploration; a click pins open; touch/pen and keyboard retain the
   native details control. Bound only to actual pickers, not global pointer moves. */
globalThis.DexPalette = Object.freeze({
  bind(el) {
    if (!el || el.dataset.dxBound) return;
    el.dataset.dxBound = '1';
    const head = el.querySelector('summary');
    let hoverOpened = false;
    el.addEventListener('pointerenter', e => {
      if (e.pointerType === 'mouse' && !el.open && matchMedia('(any-hover:hover)').matches) {
        el.open = true; hoverOpened = true;
      }
    });
    el.addEventListener('pointerleave', e => {
      if (e.pointerType === 'mouse' && hoverOpened && !el.contains(document.activeElement)) el.open = false;
      hoverOpened = false;
    });
    head.addEventListener('click', e => {
      if (e.detail && hoverOpened) { e.preventDefault(); hoverOpened = false; }
    });
    el.addEventListener('keydown', e => {
      if (e.key === 'Escape' && el.open) {
        e.preventDefault(); e.stopPropagation(); el.open = false; hoverOpened = false; head.focus({preventScroll:true});
      }
    });
    el.addEventListener('focusout', e => {
      if (e.relatedTarget && !el.contains(e.relatedTarget)) { el.open = false; hoverOpened = false; }
    });
  }
});
document.querySelectorAll('details.dx-palette').forEach(el => DexPalette.bind(el));
