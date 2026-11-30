'use strict';
const {randomUUID} = require('node:crypto');
function webUrl(input) {
  if (typeof input !== 'string' || input.length>8192) return null;
  try { const u=new URL(input); return ['http:','https:'].includes(u.protocol) && !u.username && !u.password ? u : null; }
  catch { return null; }
}
function star(accountId,data,{tab,url},profile,publish) {
  if (!webUrl(url)) throw Error('Only web pages can be bookmarked.');
  const roots=data.bookmarks.roots;
  if (Object.values(roots).some(rows=>Array.isArray(rows) && rows.some(row=>row?.url===url))) return false;
  const row={id:randomUUID(),url,title:String(tab.title || url).slice(0,500),at:Date.now()};
  if (typeof tab.favicon==='string' && /^data:image\//i.test(tab.favicon) && tab.favicon.length<=512*1024) row.favicon=tab.favicon;
  const next={...data.bookmarks,roots:{...roots,other:[row,...roots.other]}};
  if (!profile.saveAccountBookmarks(accountId,next)) throw Error('Could not save your bookmark.');
  data.bookmarks=next;
  publish(accountId);
  return true;
}
// Distinguish an exact displayed title from an exact host. Never choose by
// substring or navigate a tab to resolve a saved bookmark.
function named(data,name) {
  const key=value=>String(value || '').normalize('NFKC').trim().toLowerCase().replace(/\s+/g,' ');
  // Product names may be shorter than the imported bookmark's page title.
  const aliases={'google drive':'drive.google.com'};
  const query=key(name), host=Object.hasOwn(aliases,query) ? aliases[query] : query;
  const exact=new Map(), byHost=new Map();
  for (const rows of Object.values(data.bookmarks.roots)) {
    if (!Array.isArray(rows)) continue;
    for (const row of rows) {
      const url=webUrl(row?.url);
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
  const rows=Object.values(data.bookmarks.roots).flat().filter(row=>row?.url===url);
  return {status:'found',url,rows};
}
function unstar(accountId,data,snapshot,profile,publish) {
  const roots=data.bookmarks.roots;
  const live=Object.values(roots).flat().filter(row=>row?.url===snapshot.url);
  if (live.length!==snapshot.rows.length || live.some((row,i)=>row!==snapshot.rows[i])) return false;
  const next={...data.bookmarks,roots:Object.fromEntries(Object.entries(roots).map(
    ([root,rows])=>[root,Array.isArray(rows)?rows.filter(row=>row?.url!==snapshot.url):rows],
  ))};
  if (!profile.saveAccountBookmarks(accountId,next)) throw Error('Could not save your bookmarks.');
  data.bookmarks=next;
  publish(accountId);
  return true;
}
module.exports={webUrl,star,named,unstar};
