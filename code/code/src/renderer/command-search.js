'use strict';
(function expose(root) {
  const normalize = value => String(value ?? '').normalize('NFKC').toLowerCase().trim().replace(/\s+/gu, ' ');
  const termsOf = query => normalize(query).split(' ').filter(Boolean);
  function rank(rows, input, limit = 80) {
    const query = normalize(input);
    const terms = termsOf(query);
    const matches = [];
    for (const row of rows) {
      const title = normalize(row.title), domain = normalize(row.domain);
      const full = [title, domain, normalize(row.meta), normalize(row.aliases)].join(' ');
      if (!terms.every(term => full.includes(term))) continue;
      const score = !query ? 0 : title === query ? 6 : domain === query ? 5
        : title.startsWith(query) ? 4 : domain.startsWith(query) ? 3 : title.includes(query) ? 2 : 1;
      matches.push({ row, score });
    }
    return matches.sort((a, b) => b.score - a.score).slice(0, limit).map(result => result.row);
  }
  const ignoresKey = (event, composing) => composing || event.isComposing || event.keyCode === 229;
  const api = { rank, ignoresKey };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.DexCommandSearch = api;
})(globalThis);
