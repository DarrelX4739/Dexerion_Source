'use strict';
// Local only: filter current window state without navigating or waking tabs.
(function expose(root) {
  const normalize = value => String(value ?? '').normalize('NFKC').toLowerCase().trim();
  function tabHost(url) {
    try {
      const u = new URL(url);
      return ['http:', 'https:'].includes(u.protocol) ? u.hostname.replace(/^www\./i, '') : 'Dexerion';
    } catch { return 'Dexerion'; }
  }
  function findTabs(tabs, groups, active, raw, limit = 80) {
    const names = new Map(groups.map(g => [g.id, g.name || '']));
    const query = normalize(raw), terms = query.split(/\s+/u).filter(Boolean);
    const matches = [];
    for (const tab of tabs) {
      const title = tab.title || tab.url || 'New Tab';
      const host = tabHost(tab.url);
      const group = names.get(tab.groupId) || '';
      const t = normalize(title), h = normalize(host), g = normalize(group);
      const value = [t, h, g, normalize(tab.url)].join(' ');
      if (!terms.every(term => value.includes(term))) continue;
      const score = !query ? Number(tab.id === active)
        : t === query ? 6 : h === query ? 5 : t.startsWith(query) ? 4
          : h.startsWith(query) ? 3 : t.includes(query) ? 2 : g.includes(query) ? 1 : 0;
      matches.push({ id: tab.id, title, host, group, active: tab.id === active, score });
    }
    // Stable sort preserves tab order for equal relevance, including duplicate titles.
    matches.sort((a,b)=>b.score-a.score);
    return { matches: matches.slice(0,limit), count: matches.length };
  }
  const api = { findTabs };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.DexTabFinder = api;
})(globalThis);
