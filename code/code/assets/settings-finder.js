'use strict';
(function initSettingsFinder(doc) {
  const form = doc.getElementById('settings-find');
  if (!form) return;
  const field = doc.getElementById('settings-query');
  const status = doc.getElementById('settings-search-status');
  const clearButton = doc.getElementById('settings-search-clear');
  const cards = [...doc.querySelectorAll('.settings-cards > .dx-card')];
  const nav = doc.querySelector('.settings-index');
  const sections = nav.querySelector('details');
  // Chromium resolves relative fragments differently on a nonstandard scheme:
  // a second click on dexerion://settings#appearance can append a second '#'.
  // Build real absolute hrefs once so modified clicks and Copy Link also work.
  const links = new Map();
  for (const anchor of doc.querySelectorAll('a[href^="#"]')) {
    const id = anchor.getAttribute('href').slice(1);
    const target = new URL(location.href);
    target.hash = id;
    anchor.href = target.href;
    if (nav.contains(anchor)) links.set(id, anchor);
  }
  const desktop = window.matchMedia?.('(min-width:980px)');
  let beforeSearchOpen = null;
  if (desktop) {
    sections.open = desktop.matches;
    desktop.addEventListener('change', e => {
      sections.open = e.matches;
      if (beforeSearchOpen !== null) {
        beforeSearchOpen = e.matches;
        draw();
      }
    });
  }
  const categoryFor = fragment => {
    // S-Release used ?section=search-settings and Beta already has narrower
    // anchors such as #search-shortcuts. Resolve both to their owning card.
    const target = doc.getElementById(fragment === 'search-settings' ? 'search' : fragment);
    const card = target?.closest('.settings-cards > .dx-card');
    return card && links.has(card.id) ? card : null;
  };
  const locationCategory = () => categoryFor(location.hash.slice(1) || new URL(location.href).searchParams.get('section') || 'search');
  const normalize = value => String(value ?? '').normalize('NFKC').toLowerCase().trim();
  // Index labels and help copy, not form values, passwords or dynamic rows.
  const index = cards.map(card => ({ card, labels: normalize([
    ...[...card.querySelectorAll('.dx-card-head h3,.dx-card-head p,.dx-row .tx > b,.dx-row .tx > small,legend,h4')].map(el => el.textContent),
    ...[...card.querySelectorAll('input[aria-label],select[aria-label],button[aria-label]')].map(el => el.getAttribute('aria-label')),
  ].join(' ')) }));
  function draw(requested = locationCategory()) {
    const terms = normalize(field.value).split(/\s+/u).filter(Boolean);
    const matching = index.filter(({ card, labels }) =>
      !card.hidden && terms.every(term => labels.includes(term))).map(({ card }) => card);
    const current = matching.includes(requested) ? requested : matching[0];
    for (const { card } of index) {
      card.toggleAttribute('data-settings-inactive', card !== current);
      const link = links.get(card.id);
      if (!link) continue;
      link.hidden = !matching.includes(card);
      if (card === current) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
    const count = matching.length;
    if (terms.length) {
      beforeSearchOpen ??= sections.open;
      if (!desktop?.matches && count > 1) sections.open = true;
    } else if (beforeSearchOpen !== null) {
      sections.open = desktop?.matches || beforeSearchOpen;
      beforeSearchOpen = null;
    }
    nav.hidden = count === 0;
    clearButton.hidden = !field.value;
    const summary = !terms.length ? '' : count
      ? count + (count === 1 ? ' matching section' : ' matching sections')
      : 'No settings match. Try a different search.';
    if (status.textContent !== summary) status.textContent = summary;
    return current;
  }
  function position(fragment, card) {
    const target = doc.getElementById(fragment);
    if (card && target && target !== card && card.contains(target)) target.scrollIntoView({ block:'start' });
    else window.scrollTo({ top:0, behavior:'instant' });
  }
  function focusSection(fragment, card) {
    const heading = card?.querySelector('.dx-card-head h3');
    if (!heading) return;
    requestAnimationFrame(() => {
      if (location.hash.slice(1) !== fragment) return;
      if (desktop && !desktop.matches) sections.open = false;
      position(fragment, card);
      heading.tabIndex = -1;
      heading.focus({ preventScroll:true });
    });
  }
  form.addEventListener('submit', event => event.preventDefault());
  field.addEventListener('input', event => { if (!event.isComposing) draw(); });
  field.addEventListener('compositionend', () => draw());
  field.addEventListener('keydown', event => {
    if (event.isComposing || !field.value) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      const destination = nav.querySelector('a[aria-current="page"]');
      if (!destination) return;
      const fragment = destination.hash.slice(1);
      if (location.hash !== destination.hash) location.hash = destination.hash;
      focusSection(fragment, categoryFor(fragment));
      return;
    }
    if (event.key !== 'Escape') return;
    event.preventDefault();
    field.value = '';
    draw();
  });
  clearButton.addEventListener('click', () => { field.value = ''; draw(); field.focus(); });
  // Plain local anchors preserve history and the current search query. Move
  // keyboard focus to the heading (also when the same link is reactivated).
  nav.addEventListener('click', event => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = event.target.closest('a[href]');
    if (!link || link.hidden) return;
    const fragment = link.hash.slice(1);
    const card = categoryFor(fragment);
    if (!card) return;
    draw(card);
    // Chromium's native fragment traversal runs after click and otherwise
    // clears focus back to body. Restore only the explicitly chosen heading.
    focusSection(fragment, card);
  });
  window.addEventListener('hashchange', () => {
    const card = locationCategory();
    // External deep links and Back still open a section hidden by a search.
    if (card && field.value && links.get(card.id)?.hidden) field.value = '';
    position(location.hash.slice(1), draw(card));
  });
  const initial = draw();
  const fragment = location.hash.slice(1);
  if (fragment) position(fragment, initial);
  if (fragment === 'sidebar' && initial?.id === 'sidebar') {
    initial.querySelector('h3')?.focus({ preventScroll:true });
  }
})(document);
