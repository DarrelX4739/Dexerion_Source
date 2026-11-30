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
module.exports={webUrl,star};
