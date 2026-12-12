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
  for (const control of [show, hide]) {
    control.addEventListener('keydown', event => {
      // A held Enter follows focus to the inverse control. Require a new
      // press so one key gesture cannot hide and then immediately reopen.
      if (event.key === 'Enter' && event.repeat) event.preventDefault();
    });
  }
  hide.addEventListener('click', () => setOpen(false));
  show.addEventListener('click', () => setOpen(true));
})();
