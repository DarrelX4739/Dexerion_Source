'use strict';
const parity=require('./browser-parity');

// Distinguish an exact displayed title from an exact host. Never choose by
// substring or navigate a tab to resolve a saved bookmark.
function named(bookmarks,name) {
  const key=value=>String(value || '').normalize('NFKC').trim().toLowerCase().replace(/\s+/g,' ');
  // Product names may be shorter than the imported bookmark's page title.
  const aliases={'google drive':'drive.google.com'};
  const query=key(name), host=Object.hasOwn(aliases,query) ? aliases[query] : query;
  const exact=new Map(), byHost=new Map();
  for (const rows of Object.values(bookmarks.roots)) {
    if (!Array.isArray(rows)) continue;
    for (const row of rows) {
      const url=parity.webUrl(row?.url);
      if (!url) continue;
      if (key(row.title)===query) exact.set(row.url,row);
      if (url.hostname.replace(/^www\./,'')===host.replace(/^www\./,'')) byHost.set(row.url,row);
    }
  }
  const matches=exact.size ? exact : byHost;
  if (matches.size!==1) return {status:matches.size ? 'ambiguous' : 'missing'};
  const url=matches.keys().next().value;
  // Include all copies, even with differing titles, to reject replacement
  // between the preview and commit and match the existing URL-star toggle.
  const rows=Object.values(bookmarks.roots).flat().filter(row=>row?.url===url);
  return {status:'found',url,rows};
}

function stillMatches(bookmarks,snapshot) {
  const live=Object.values(bookmarks.roots).flat().filter(row=>row?.url===snapshot.url);
  return live.length===snapshot.rows.length && live.every((row,i)=>row===snapshot.rows[i]);
}

module.exports={named,stillMatches};
