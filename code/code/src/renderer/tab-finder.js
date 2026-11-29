'use strict';
// Local only: filter current window state without navigating or waking tabs.
(function expose(root) {
  const catalogue=typeof module!=='undefined'&&module.exports?require('../../assets/browser-shortcuts'):root.DexBrowserShortcuts;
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
      matches.push({ id: tab.id, title, host, group, active: tab.id === active, sleeping: tab.sleeping === true, score });
    }
    // Stable sort preserves tab order for equal relevance, including duplicate titles.
    matches.sort((a,b)=>b.score-a.score);
    return { matches: matches.slice(0,limit), count: matches.length };
  }
  // This catalogue contains only explicit, non-destructive browser actions.
  // A query is never a command, URL, JavaScript, or direct IPC channel.
  const commands = [
    ['new-tab','New tab','Tabs & windows','open page blank'],
    ['new-window','New window','Tabs & windows','open separate window'],
    ['reopen-tab','Reopen last closed tab','Tabs & windows','restore recover undo close'],
    ['find-tab','Find an open tab','Tabs & windows','switch tab search title'],
    ['focus-url','Focus address bar','Browse','location omnibox URL search'],
    ['reload','Reload page','Browse','refresh current page'],
    ['bookmark','Toggle bookmark for this page','Browse','star favorite save'],
    ['bookmarks','Open Bookmarks','Library','favorites starred saved pages'],
    ['history','Open History','Library','visited pages browsing'],
    ['downloads','Open Downloads','Library','transfers downloaded files'],
    ['recently-closed','Open Recently Closed','Library','restore web tab history undo'],
    ['sessions','Open Saved Sessions','Library','save tabs project snapshot restore window'],
    ['read-later','Open Read Later','Library','reading queue unread articles'],
    ['save-reading','Save page to Read Later','Library','queue article remember'],
    ['task-references','Open Task References','Library','links sources project tasks'],
    ['attach-task-reference','Attach page to a task','Library','add page source link existing task'],
    ['files','Open Files','Library','reports artifacts chats'],
    ['settings','Open Settings','Browser','preferences options configure'],
    ['about','About Dexerion','Browser','browser version update'],
    ['shortcuts','Open Keyboard Shortcuts','Browser','help keyboard keys chords'],
    ['extensions','Manage extensions','Browser','add-ons installed plugins'],
    ['ai-panel','Toggle Dexerion AI sidebar','Dexi','assistant chat side panel'],
    ['ai-new-chat','Start a new Dexi chat','Dexi','assistant empty conversation'],
    ['ai-settings','Open Dexerion AI settings','Dexi','assistant configure provider'],
  ];
  function findCommands(raw) {
    const query = normalize(raw), terms = query.split(/\s+/u).filter(Boolean);
    const shortcut = /^(?:⌘|ctrl|control|cmd|command|meta)\b|^⌘/u.test(query)
      ? query.replace(/^(?:⌘|ctrl|control|cmd|command|meta)[\s+]*/u, '')
        .replace(/(?:shift|⇧)[\s+]*/u, 'shift+').replace(/[\s+]+$/u, '')
      : null;
    return commands.map(([id,title,group,aliases])=>{
      const chord=catalogue.commandChord(id);
      if (shortcut !== null && (!shortcut || normalize(chord) !== shortcut)) return null;
      const label = normalize(title), value = [label, normalize(group), aliases].join(' ');
      if (shortcut === null && !terms.every(term => value.includes(term))) return null;
      const score = !query ? 0 : label === query ? 5 : label.startsWith(query) ? 4
        : label.includes(query) ? 3 : normalize(group)===query ? 2 : 1;
      return { id, title, group, chord: chord || '', score };
    }).filter(Boolean).sort((a,b)=>b.score-a.score);
  }
  const api = { findTabs, findCommands };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.DexTabFinder = api;
})(globalThis);
