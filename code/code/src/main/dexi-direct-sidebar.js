'use strict';
const { randomUUID } = require('node:crypto');
const ext=require('./dexi-extension-actions');
const settings=require('./dexi-settings-actions');
const bookmarks=require('./dexi-bookmark-actions');
const { parseTheme, applyTheme } = require('./dexi-theme-actions');
const { explicitArtifact, workspaceCreation, readingListSave } = require('./dexi-route-intents');

const TTL = 120000;
const failed = error => ({ok:false, error});
const done = text => ({ok:true, model:'dexi-local', text});

// Closed set of local composer actions. No URLs, titles, account identifiers,
// preference names or bookmark records are accepted from a page or a model.
function parse(text) {
  if (typeof text !== 'string' || text.length > 220 ||
      /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(text)) return null;
  if (explicitArtifact(text)) return null;
  if (workspaceCreation(text)) return 'workspace_create_help';
  if (readingListSave(text)) return 'reading_list_save_help';
  const t = text.trim().replace(/^(?:ok(?:ay)?|alright)[, ]+\s*/i,'').replace(/^(?:(?:(?:can|could|would) you|please|dexi,?)\s+){1,3}/i,'')
    .replace(/(?:,?\s+please)?[.!?]?$/i,'').toLowerCase().trim();
  if (/^(?:(?:star|bookmark) (?:this|the current|my current|the active) (?:page|tab|site)(?: (?:in|on) (?:the|my) sidebar)?|(?:add|save) (?:this|the current|my current|the active) (?:page|tab|site) to (?:my |the )?(?:sidebar (?:bookmarks|stars)|bookmarks|starred (?:pages|sites)))$/.test(t)) return 'star_current';
  if (/^(?:open|show|list|view)(?: me)? (?:my |the )?(?:sidebar bookmarks|bookmarks(?: library)?|starred (?:pages|sites))$/.test(t)) return 'open_bookmarks';
  const bookmarkAction=bookmarks.parseBookmarkAction(t);
  if (bookmarkAction) return bookmarkAction;
  const remove=/^(?:(?:help me )?unstar (?:the |my )?(.+?)(?: (?:bookmark|(?:starred )?(?:tab|page|site)))?|(?:help me )?remove (?:the |my )?(.+?)(?: (?:bookmark|starred (?:tab|page|site))))$/.exec(t);
  const name=(remove?.[1] || remove?.[2] || '').trim();
  if (name && /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,79}$/u.test(name) &&
      !/\b(?:and|then|while|also)\b/.test(name) && !/^(?:all|everything|this|current|active|all bookmarks)$/.test(name))
    return 'unstar:' + name;
  if (/^(?:(?:do not|don['’]?t|never) (?:add|make|create)(?: me)? (?:a |any |a new |new )?tasks?)(?:$| (?:for|to|called|named|due) .+)$/.test(t))
    return 'no_task';
  return parseTheme(t) || ext.parseExtensionAction(t) || settings.parseSettings(t);
}

function createDirectSidebar(deps) {
  const previews = new WeakMap(), completed = new WeakMap();
  const regular = st => !st.private && !st.preview && deps.hasAccount(st.accountId);
  function target(st, action) {
    if (!regular(st)) return null;
    if (action.startsWith('unstar:')) return deps.named(st,action.slice(7));
    if (bookmarks.isNamedOpen(action)) return deps.named(st,action.slice('bookmark_open:'.length));
    if (action !== 'star_current' && action !== bookmarks.CURRENT) return {};
    const tab = st.tabs.get(st.active);
    if (!tab || !deps.belongs(st,tab) || !st.order.includes(tab.id) || tab.sleeping || tab.lazy || tab.failure) return null;
    const wc = tab.view?.webContents;
    if (!wc || wc.isDestroyed() || wc.isLoadingMainFrame()) return null;
    const url = wc.getURL();
    if (!deps.webUrl(url) || deps.siteOff(st,url)) return null;
    return {tab,wc,url,epoch:deps.epoch(wc)};
  }
  function preview(st,frame,text,action) {
    const pending = {frame, text, action, accountId:st.accountId, target:target(st,action), at:Date.now(), ticket:randomUUID()};
    previews.set(st,pending);
    return {accountId:st.accountId,ticket:pending.ticket};
  }
  function submit(st,frame,text,action,{ticket,reqId,accountId,fresh,message}) {
    const pending = previews.get(st), now = Date.now();
    if (!pending || pending.ticket !== ticket || pending.frame !== frame || pending.accountId !== accountId ||
        st.accountId !== accountId || pending.text !== text || pending.action !== action || typeof reqId !== 'string' ||
        !reqId || reqId.length > 100 || now-pending.at < 0 || now-pending.at >= TTL)
      return failed('That sidebar request expired. Please ask again.');
    previews.delete(st);
    if (!regular(st)) return failed('This action is available only in a regular profile window.');
    if (!fresh()) return failed('Please ask again directly in this sidebar.');
    const sent = message();
    if (typeof sent?.id !== 'string' || !sent.id || sent.createdAt < pending.at) return failed('Please make a fresh sidebar request.');
    let used = completed.get(st);
    if (!used) completed.set(st,used=new Map());
    for (const [id,at] of used) if (now-at>=TTL) used.delete(id);
    if (used.has(sent.id) || used.size>=256) return failed('That local request cannot be run again.');
    used.set(sent.id, now);
    const snap=pending.target, live=target(st,action);
    if (action.startsWith('unstar:')) {
      if (snap?.status === 'ambiguous' || live?.status === 'ambiguous')
        return done('More than one starred page matches. Ask using the exact bookmark title, or choose it in Bookmarks. Nothing was removed.');
      if (snap?.status === 'missing' && live?.status === 'missing')
        return done('I couldn’t find a starred page with that title or website. Nothing was removed.');
      if (snap?.status !== 'found' || live?.status !== 'found' || snap.url !== live.url)
        return failed('Your starred pages changed. Please ask again. Nothing was removed.');
      try {
        return deps.unstar(st,snap)
          ? done('Removed the matching star from your Dexerion bookmarks.')
          : failed('Your starred pages changed. Please ask again. Nothing was removed.');
      } catch { return failed('Could not save the change to your bookmarks.'); }
    }
    if (bookmarks.isNamedOpen(action)) return done(bookmarks.openSavedBookmark(deps.readBookmarks(st),snap,live,
      url=>deps.openStar(st,url),url=>deps.siteOff(st,url)));
    if (!snap || !live || snap.tab!==live.tab || snap.wc!==live.wc || snap.url!==live.url || snap.epoch!==live.epoch)
      return failed('Open the web page you want to star, wait for it to finish loading, and ask again. No bookmark was changed.');
    try {
      if (action === ext.OPEN || action === ext.LIST) return ext.runExtensionAction(st,action,deps.extensions);
      if (action === bookmarks.CURRENT) return done(deps.hasStar(st,live.url)?'This page is already starred.':'This page is not starred.');
      if (action === bookmarks.LIST) return done(bookmarks.describeRecentBookmarks(deps.recent(st)));
      if (action === 'no_task') return done('No task was added.');
      if (action === 'reading_list_save_help') return done('Did you mean the current web article? I can save an open web article to Reading List with your permission. You can also use Save to Reading List in the browser menu. Nothing was saved.');
      if (action === 'workspace_create_help') return done('I can list or switch your workspaces. To make a new one, use the workspace menu in the sidebar. Nothing was created.');
      if (action === 'star_current') return done(deps.star(st,live) ? 'Starred this page in your bookmarks.' : 'This page is already starred in your bookmarks.');
      if (action === 'open_bookmarks') return deps.open(st) ? done('Opened your Bookmarks library.') : failed('Could not open your Bookmarks library.');
      if (action === 'light_theme' || action === 'dark_theme') return applyTheme(st,action,deps.theme);
      if (settings.summarySettingsAction(action)) return settings.runSettings(st,action,deps.settings);
    } catch { return failed('Dexi could not complete that local browser action.'); }
    return failed('That sidebar action is not supported.');
  }
  return {preview,submit};
}

module.exports={parse,createDirectSidebar};
