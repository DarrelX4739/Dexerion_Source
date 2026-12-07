// Viewer-only disclosure. The report document and sandboxed site frame stay
// mounted, with their selection, scroll position and unsaved values intact.
(() => {
  const menu = document.getElementById('bar');
  const hide = document.getElementById('hidePreviewMenu');
  const show = document.getElementById('showPreviewMenu');
  function setOpen(open) {
    menu.toggleAttribute('data-menu-collapsed', !open);
    show.hidden = open;
    for (const control of [show, hide]) control.setAttribute('aria-expanded', String(open));
    (open ? hide : show).focus({ preventScroll: true });
  }
  hide.addEventListener('click', () => setOpen(false));
  show.addEventListener('click', () => setOpen(true));
})();
