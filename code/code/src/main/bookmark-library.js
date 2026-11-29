'use strict';

// Scoped Library actions distinguish imported duplicates without changing the
// toolbar star's established URL-wide behaviour.
const { randomUUID } = require('node:crypto');
const bookmarkTree = require('../../assets/bookmark-tree');
const { parseBookmarkFile, BOOKMARK_LIMIT, BOOKMARK_FILE_LIMIT } = require('./bookmark-html');
const folders=new Set(['bar','other']);
function mutateBookmarkEntry(roots,action,target) {
  const {folder,id,url}=target??{};
  if(!folders.has(folder)||!['move','remove'].includes(action)||typeof id!=='string'||!id||
     typeof url!=='string'||!url||!Array.isArray(roots?.[folder]))return {ok:false,reason:'stale'};
  const source=roots[folder];
  const indices=[];
  for(let i=0;i<source.length;i++){
    if(source[i]?.id===id&&source[i]?.url===url)indices.push(i);
    if(indices.length>1)return {ok:false,reason:'ambiguous'};
  }
  if(!indices.length)return {ok:false,reason:'stale'};
  const index=indices[0];
  const next={...roots,[folder]:source.filter((_,i)=>i!==index)};
  if(action==='move'){
    const to=folder==='bar'?'other':'bar';
    if(!Array.isArray(roots[to]))return {ok:false,reason:'stale'};
    if(roots[to].some(row=>row?.id===id&&row?.url===url))return {ok:false,reason:'ambiguous'};
    next[to]=[...roots[to],source[index]];
  }
  return {ok:true,roots:next};
}
function webUrl(input) {
  if (typeof input !== 'string' || input.length > 8192) return null;
  try {
    const u = new URL(input);
    return ['http:', 'https:'].includes(u.protocol) && !u.username && !u.password ? u : null;
  } catch { return null; }
}

const escapeHtml = text => String(text).replace(/[&<>"']/g, c => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[c]);

function mergeBookmarkLibrary(input, bookmarks, now = Date.now()) {
  const parsed = parseBookmarkFile(input);
  if (!parsed) return null;
  const roots = bookmarks.roots;
  const previous = Array.isArray(bookmarks.tabFolders) ? bookmarks.tabFolders : [];
  const records = [...previous];
  const saved = bookmarkTree.build(previous);
  const byParent = new Map();
  function siblings(key) {
    if (!byParent.has(key)) byParent.set(key, new Map());
    return byParent.get(key);
  }
  for (const [id, folder] of saved.folders) {
    // A legacy malformed hierarchy is projected safely for display, but
    // never use its detached/cyclic path as an import destination.
    if (saved.ancestors(id).some(at => saved.parents.get(at) !== (saved.folders.get(at).parentId ?? null))) continue;
    const bucket = siblings(folder.parentId ?? saved.rootOf(id));
    const key = bookmarkTree.nameKey(saved.label(id).trim());
    if (!bucket.has(key)) bucket.set(key, id);
  }

  // Resolve every declared folder, not just folders with new links. This
  // preserves intentional empty folders and makes repeat imports idempotent.
  const base = { id: null, root: 'other', depth: 0 };
  const imported = [];
  for (const source of parsed.folders) {
    if (source.root && source.parent === null) {
      imported.push({ id: null, root: source.root, depth: 0 });
      continue;
    }
    const parent = imported[source.parent] || base;
    if (parent.depth >= bookmarkTree.MAX_DEPTH) return null;
    const bucket = siblings(parent.id ?? parent.root);
    const key = bookmarkTree.nameKey(source.name);
    let id = bucket.get(key);
    if (!id) {
      if (records.length >= bookmarkTree.MAX_FOLDERS) throw new Error('That file would exceed the bookmark folder limit.');
      id = randomUUID();
      const record = { id, name: source.name, parentId: parent.id, kind: 'custom' };
      if (parent.id === null && parent.root === 'bar') record.root = 'bar';
      records.push(record);
      bucket.set(key, id);
    }
    imported.push({ id, root: parent.root, depth: parent.depth + 1 });
  }

  const pending = { bar: [], other: [] };
  const seen = new Map();
  function destinationLinks(root, folderId) {
    const key = folderId === null ? root : folderId;
    if (!seen.has(key)) seen.set(key, new Set());
    return seen.get(key);
  }
  for (const root of ['bar', 'other']) for (const row of roots[root]) {
    const url = webUrl(row?.url);
    if (url) destinationLinks(root, saved.folders.has(row?.tabFolderId) ? row.tabFolderId : null).add(url.href);
  }
  let newCount = 0;
  for (const link of parsed.links) {
    const url = webUrl(link.href);
    if (!url) continue;
    const dest = imported[link.parent] || base;
    const links = destinationLinks(dest.root, dest.id);
    if (links.has(url.href)) continue;
    if (++newCount > BOOKMARK_LIMIT) throw new Error('That file exceeds the 20,000 bookmark import limit.');
    links.add(url.href);
    const entry = { id: randomUUID(), title: (link.title || url.hostname).replace(/[\u0000-\u001f\u007f]+/g, ' '), url: url.href, at: now, imported: true };
    if (dest.id !== null) entry.tabFolderId = dest.id;
    pending[dest.root].push(entry);
  }
  const added = pending.bar.length + pending.other.length;
  const foldersAdded = records.length - previous.length;
  if (!added && !foldersAdded) return { bookmarks, added, foldersAdded };
  return {
    bookmarks: {
      ...bookmarks,
      roots: {
        ...roots,
        bar: pending.bar.length ? [...roots.bar, ...pending.bar] : roots.bar,
        other: pending.other.length ? [...roots.other, ...pending.other] : roots.other,
      },
      tabFolders: records,
    },
    added, foldersAdded,
  };
}

function editBookmarkFolder(bookmarks, change) {
  const { action, id, name: rawName, parentId, root: requestedRoot } = change || {};
  if (action !== 'create' && action !== 'update') throw new Error('Unknown folder action.');
  const name = typeof rawName === 'string' ? rawName.trim().normalize('NFC') : '';
  if (!name || name.length > bookmarkTree.MAX_NAME || /[\u0000-\u001f\u007f]/.test(name)) {
    throw new Error('Enter a folder name of 1–120 characters on one line.');
  }
  const folders = Array.isArray(bookmarks.tabFolders) ? bookmarks.tabFolders : [];
  const tree = bookmarkTree.build(folders);
  if (parentId !== null && !tree.folders.has(parentId)) throw new Error('That destination folder no longer exists.');
  const parentPath = tree.ancestors(parentId);
  if (parentPath.some(ancestor => tree.parents.get(ancestor) !== (tree.folders.get(ancestor).parentId ?? null))) {
    throw new Error('Move that folder to Other bookmarks before using it as a destination.');
  }
  const current = action === 'update' ? tree.folders.get(id) : null;
  if (action === 'update' && !current) throw new Error('Choose an editable bookmark folder.');
  if (requestedRoot != null && requestedRoot !== 'bar' && requestedRoot !== 'other') throw new Error('Choose a bookmarks section.');
  if (action === 'create' && folders.length >= bookmarkTree.MAX_FOLDERS) throw new Error('The bookmark folder limit has been reached.');
  if (current && parentPath.includes(id)) throw new Error('A folder cannot be moved inside itself or one of its subfolders.');
  const root = parentId === null ? (requestedRoot ?? (current ? tree.rootOf(id) : 'other')) : tree.rootOf(parentId);
  if (current && root !== tree.rootOf(id)) throw new Error('Choose a destination in the same bookmarks section.');
  if (parentPath.length + (current ? tree.regionDepth(id) : 1) > bookmarkTree.MAX_DEPTH) {
    throw new Error('That destination is nested too deeply.');
  }
  const siblings = parentId === null ? tree.top(root) : (tree.children.get(parentId) || []);
  if ((!current || tree.parents.get(id) !== parentId || tree.label(id) !== name) &&
      siblings.some(sibling => sibling !== id && bookmarkTree.nameKey(tree.label(sibling)) === bookmarkTree.nameKey(name))) {
    throw new Error('A folder with that name already exists there.');
  }
  const folder = { ...current, id: current ? id : randomUUID(), name, parentId, kind: 'custom' };
  if (parentId === null && root === 'bar') folder.root = 'bar';
  else delete folder.root;
  const tabFolders = current ? folders.map(f => f === current ? folder : f) : [...folders, folder];
  return { folder, bookmarks: { ...bookmarks, tabFolders } };
}

function exportBookmarkHtml(roots, tabFolders = []) {
  const folder = (name, rows, attrs = '') => `<DT><H3${attrs}>${escapeHtml(name)}</H3>\n<DL><p>\n` + rows.join('\n') + '\n</DL><p>';
  const links = rows => rows.flatMap(row => {
    const url = webUrl(row?.url);
    return url ? [`<DT><A HREF="${escapeHtml(url.href)}">${escapeHtml(row.title || url.hostname)}</A>`] : [];
  });
  const tree = bookmarkTree.build(tabFolders);
  const groups = new Map(), plain = { bar: [], other: [] };
  for (const root of ['bar', 'other']) for (const row of roots[root] || []) {
    const id = row?.tabFolderId;
    if (tree.folders.has(id)) {
      const items = groups.get(id) || [];
      items.push(row);
      groups.set(id, items);
    } else plain[root].push(row);
  }
  const render = id => folder(tree.label(id), [
    ...links(groups.get(id) || []), ...(tree.children.get(id) || []).map(render),
  ]);
  const renderRoot = root => [...links(plain[root]), ...tree.top(root).map(render)];
  return '<!DOCTYPE NETSCAPE-Bookmark-file-1>\n<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">\n<TITLE>Bookmarks</TITLE>\n<H1>Bookmarks</H1>\n<DL><p>\n' +
    folder('Bookmarks bar', renderRoot('bar'), ' PERSONAL_TOOLBAR_FOLDER="true"') + '\n' +
    folder('Other bookmarks', renderRoot('other'), ' UNFILED_BOOKMARKS_FOLDER="true"') + '\n</DL><p>\n';
}

// Extend the existing exact-record mutation, not the donor's ID-only move.
function mutateBookmarkLibrary(bookmarks, action, target) {
  const roots = bookmarks?.roots;
  if (!roots || !target || typeof target !== 'object') return { ok:false, reason:'stale' };
  const { folder, id, url, destination } = target;
  // Older renderer builds have no folder metadata; any existing folder is
  // still cleared if a previously nested row is explicitly pinned/moved.
  if (!folders.has(folder) || !Array.isArray(roots[folder])) return { ok:false, reason:'stale' };
  const matches = roots[folder].filter(row => row?.id === id && row?.url === url);
  if (matches.length > 1) return { ok:false, reason:'ambiguous' };
  if (matches.length !== 1 || typeof id !== 'string' || !id || typeof url !== 'string' || !url) {
    return { ok:false, reason:'stale' };
  }
  const row = matches[0];
  if (Object.hasOwn(target, 'fromFolderId') && target.fromFolderId !== (row.tabFolderId ?? null)) {
    return { ok:false, reason:'stale' };
  }
  if (action === 'remove') {
    const result = mutateBookmarkEntry(roots, action, target);
    return result.ok ? { ok:true, bookmarks:{ ...bookmarks, roots:result.roots } } : result;
  }
  if (action !== 'move') return { ok:false, reason:'stale' };
  const to = destination ?? (folder === 'bar' ? 'other' : 'bar');
  const tree = folders.has(to) ? null : bookmarkTree.build(bookmarks.tabFolders);
  if (tree && (typeof to !== 'string' || !tree.folders.has(to) ||
      tree.ancestors(to).some(id => tree.parents.get(id) !== (tree.folders.get(id).parentId ?? null)))) {
    return { ok:false, reason:'stale' };
  }
  const root = tree ? tree.rootOf(to) : to;
  const folderId = tree ? to : null;
  if (!Array.isArray(roots[root])) return { ok:false, reason:'stale' };
  if (folder === root && (row.tabFolderId ?? null) === folderId) return { ok:true, bookmarks };
  if (root !== folder && roots[root].some(value => value?.id === id && value?.url === url)) {
    return { ok:false, reason:'ambiguous' };
  }
  const next = { ...row };
  if (folderId === null) delete next.tabFolderId;
  else next.tabFolderId = folderId;
  const nextRoots = { ...roots, [folder]:roots[folder].filter(value => value !== row) };
  nextRoots[root] = [...nextRoots[root], next];
  return { ok:true, bookmarks:{ ...bookmarks, roots:nextRoots } };
}

module.exports = { mutateBookmarkEntry, mutateBookmarkLibrary, mergeBookmarkLibrary, editBookmarkFolder, exportBookmarkHtml, BOOKMARK_FILE_LIMIT };
