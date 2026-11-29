'use strict';
(function initSettingsFinder(doc) {
  const form = doc.getElementById('settings-find');
  if (!form) return;
  const field = doc.getElementById('settings-query');
  const status = doc.getElementById('settings-search-status');
  const clearButton = doc.getElementById('settings-search-clear');
  const cards = [...doc.querySelectorAll('.dx-page > .dx-card')];
  const normalize = value => String(value ?? '').normalize('NFKC').toLowerCase().trim();
  // Index labels and help copy, not form values, passwords or dynamic rows.
  const index = cards.map(card => ({ card, labels: normalize([
    ...[...card.querySelectorAll('.dx-card-head h3,.dx-card-head p,.dx-row .tx > b,.dx-row .tx > small,legend,h4')].map(el => el.textContent),
    ...[...card.querySelectorAll('input[aria-label],select[aria-label],button[aria-label]')].map(el => el.getAttribute('aria-label')),
  ].join(' ')) }));
  function draw() {
    const terms = normalize(field.value).split(/\s+/u).filter(Boolean);
    let count = 0;
    for (const { card, labels } of index) {
      const matches = terms.every(term => labels.includes(term));
      card.toggleAttribute('data-settings-filtered', !matches);
      if (matches && !card.hidden) count++;
    }
    clearButton.hidden = !field.value;
    status.textContent = !terms.length ? '' : count
      ? count + (count === 1 ? ' matching section' : ' matching sections')
      : 'No settings match. Try a different search.';
  }
  form.addEventListener('submit', event => event.preventDefault());
  field.addEventListener('input', event => { if (!event.isComposing) draw(); });
  field.addEventListener('compositionend', draw);
  field.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.isComposing || !field.value) return;
    event.preventDefault();
    field.value = '';
    draw();
  });
  clearButton.addEventListener('click', () => { field.value = ''; draw(); field.focus(); });
  draw();
})(document);
