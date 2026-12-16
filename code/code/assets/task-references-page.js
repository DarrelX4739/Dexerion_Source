'use strict';

(() => {
  const get = id => document.getElementById(id);
  const $task = get('task');
  const $list = get('references');
  const $query = get('task-query');
  const $clear = get('task-query-clear');
  const $manualCopy=get('ref-copy-manual');
  const $copyText=get('ref-copy-text');
  const $feedback = get('feedback');
  const $attach = get('attach');
  const $retry = get('retry');
  const invoke = (...args) => window.dexerion.invoke(...args);
  const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
  const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  const reasonText = {
    duplicate: 'This page is already attached to the selected task.',
    full: 'This task has reached its link limit. Remove a link before adding another.',
    'account-full': 'This account has reached its link limit. Remove a link before adding another.',
    unavailable: 'This page can’t be attached. Open an HTTP or HTTPS page and try again.',
    stale: 'That task, page or link is no longer available. Choose a task or reopen the page and try again.',
    'write-failed': 'The change couldn’t be saved. Your tasks and links weren’t changed.',
  };
  let rows = [];
  let source = null;
  let maxPerTask = 12;
  let chosenTask = '';
  let busy = false;
  let requestId = 0;
  let copyRevision=0,copyOrigin=null;

  get('source').querySelector('.reference-glyph').append(glyph());

  function glyph() {
    return get('link-symbol').content.cloneNode(true);
  }

  function showMessage(message) {
    $feedback.textContent = message;
  }

  function selected() {
    return rows.find(task => task.id === $task.value);
  }

  function setBlocked(button, blocked) {
    if (blocked) button.setAttribute('aria-disabled', 'true');
    else button.removeAttribute('aria-disabled');
  }

  function infoForURL(value) {
    try {
      const parsed = new URL(value);
      if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  function shownURL(url){
    return url.host+(url.pathname==='/'?'':url.pathname);
  }

  function render() {
    const task = selected();
    const list = task?.references || [];
    const stagedURL = infoForURL(source?.url);
    const duplicate = task && list.some(row => row.url === stagedURL?.href);
    const full = task && list.length >= maxPerTask;
    const hasOpen = rows.some(row => !row.done);
    const blockedBySearch=Boolean($query.value.trim())&&$task.disabled&&rows.length>0;

    get('task-detail').textContent = task
      ? [task.done ? 'Completed' : 'Open', Number.isFinite(task.dueMs) && Math.abs(task.dueMs) <= 8.64e15 && 'Due ' + (task.hasTime ? dateTime : date).format(task.dueMs)]
        .filter(Boolean).join(' · ')
       : blockedBySearch ? '' : hasOpen ? 'Open tasks appear in their current task-list order.' : 'There are no open tasks. Add a task in Tasks to attach a page.';
    get('source').hidden = !stagedURL;
    get('source-name').textContent = stagedURL ? source.title || stagedURL.hostname : '';
    get('source-site').textContent = stagedURL ? shownURL(stagedURL) : '';
    get('source-hint').textContent = !stagedURL
      ? 'To attach a link, choose “Attach page to a task…” while viewing a website.'
      : duplicate ? reasonText.duplicate : full ? reasonText.full
        : task?.done ? 'Completed tasks keep existing links, but can’t receive new ones.'
          : blockedBySearch ? 'Clear the search or try another name.'
            : !task && hasOpen ? 'Choose the task you want to attach this page to.' : '';
    setBlocked($attach, busy || !stagedURL || !task || task.done || Boolean(duplicate || full));

    get('total').textContent = task ? list.length + (list.length === 1 ? ' link' : ' links') : '';
    const fragment = document.createDocumentFragment();
    const duplicateNames=new Map();
    for(const ref of list){
      const label=(ref.title||infoForURL(ref.url)?.hostname||'').toLocaleLowerCase();
      duplicateNames.set(label,(duplicateNames.get(label)||0)+1);
    }
    for (const ref of list) {
      const url = infoForURL(ref.url);
      if (!url) continue;
      const item = document.createElement('li');
      item.className = 'reference-item';
      const icon = document.createElement('span');
      icon.className = 'reference-glyph';
      icon.setAttribute('aria-hidden', 'true');
      icon.append(glyph());
      const text = document.createElement('div');
      text.className = 'ref-text';
      const name = document.createElement('b');
      name.className = 'ref-name';
      name.dir = 'auto';
      const label = ref.title || url.hostname;
      name.textContent = label;
      const site = document.createElement('span');
      site.className = 'ref-site';
      site.dir = 'ltr';
      // Keep titles recognisable while showing the actual destination host.
      // No anchor/href, favicon, preconnect or any automatic request.
      site.textContent = shownURL(url);
      text.append(name, site);
      if(Number.isFinite(ref.savedAt)&&Math.abs(ref.savedAt)<=8.64e15){
        const saved=new Date(ref.savedAt);
        const when=document.createElement('time');
        when.className='ref-saved';
        when.dateTime=saved.toISOString();
        when.textContent='Saved '+date.format(saved);
        text.append(when);
      }
      const actions = document.createElement('div');
      actions.className = 'ref-actions';
      for (const [action, verb] of [['open', 'Open'], ['copy', 'Copy link'], ['remove', 'Remove']]) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'btn ghost';
        button.textContent = verb;
        button.dataset.action = action;
        button.dataset.id = ref.id;
        const duplicate=(duplicateNames.get(label.toLocaleLowerCase())||0)>1;
        button.setAttribute('aria-label', verb + ' reference: ' + label + (duplicate?' · '+shownURL(url):''));
        if (action === 'remove') button.title = 'Remove this link only';
        if (action === 'copy') button.title = 'Copy the original address without opening it';
        actions.append(button);
      }
      item.append(icon, text, actions);
      fragment.append(item);
    }
    $list.replaceChildren(fragment);
    get('empty').hidden = $list.childElementCount > 0;
    get('empty').textContent = task ? 'No links saved for this task.' : 'Choose a task to see its links.';
  }

  const normalize = text => String(text||'').normalize('NFC').toLocaleLowerCase();
  function listTasks(){
    const terms=normalize($query.value.trim()).split(/\s+/u).filter(Boolean);
    const matches=rows.filter(task=>terms.every(term=>normalize(task.title).includes(term)));
    const hasFilter=rows.length>=8||Boolean($query.value);
    get('task-filter').hidden=!hasFilter;
    $clear.hidden=!$query.value;
    get('task-count').textContent=terms.length
      ? matches.length+' of '+rows.length+' tasks'
      : '';
    $task.replaceChildren(new Option(matches.length?'Choose a task':rows.length?'No matching tasks':'No tasks to show',''));
    for (const [done, label] of [[false, 'Open tasks'], [true, 'Completed tasks with links']]) {
      const group = document.createElement('optgroup');
      group.label = label;
      for (const task of matches) {
        if (Boolean(task.done) === done) group.append(new Option(task.title, task.id));
      }
      if (group.childElementCount) $task.append(group);
    }
    $task.value = chosenTask;
    if ($task.selectedIndex < 0) $task.value = '';
    $task.disabled = !matches.length;
    render();
  }

  function applySnapshot(snapshot, preferred, { initial = false } = {}) {
    if (!snapshot || !Array.isArray(snapshot.tasks)) throw new Error('Unavailable');
    rows = snapshot.tasks;
    source = snapshot.source || null;
    if (Number.isSafeInteger(snapshot.maxPerTask) && snapshot.maxPerTask > 0) maxPerTask = snapshot.maxPerTask;
    const proposed = preferred || (initial ? snapshot.initialTaskId : '') || chosenTask;
    chosenTask=rows.some(task=>task.id===proposed)?proposed:'';
    listTasks();
  }

  async function read(preferred, { initial = false, retry = false } = {}) {
    const seq = ++requestId;
    if (initial || retry) get('loading').hidden = false;
    try {
      const snapshot = await invoke('dex:task-references-list');
      if (seq !== requestId) return false;
      applySnapshot(snapshot, preferred, { initial });
      get('load-error').hidden = true;
      get('select-pane').hidden = get('saved-pane').hidden = false;
      if (retry) ($task.disabled ? get('saved-heading') : $task).focus();
      return true;
    } catch {
      if (seq === requestId && (initial || retry)) {
        get('load-error').hidden = false;
        if (retry) $retry.focus();
      }
      return false;
    } finally {
      if (seq === requestId) get('loading').hidden = true;
    }
  }

  async function action(kind, refId = '') {
    const task = selected();
    if (busy || !task || (kind === 'attach' && $attach.hasAttribute('aria-disabled'))) return;
    const before = task.references || [];
    const oldIndex = before.findIndex(row => row.id === refId);
    busy = true;
    setBlocked($attach, true);
    const command = 'dex:task-reference-' + kind;
    try {
      const result = await invoke(command, task.id, ...(refId ? [refId] : []));
      if (!result?.ok) {
        if (result?.reason === 'stale' || (kind === 'attach' && result?.reason === 'unavailable')) {
          const selectedId = chosenTask;
          await read(selectedId);
          if (document.activeElement === document.body) ($task.disabled ? get('saved-heading') : $task).focus();
        }
        showMessage(kind === 'open' && result?.reason === 'unavailable'
          ? 'The saved page couldn’t open. Try again.' : reasonText[result?.reason] || 'The change couldn’t be made. Try again.');
        return;
      }
      if (kind === 'open') return;
      const preferred = chosenTask;
      const snapshot = Array.isArray(result.tasks)
        ? (applySnapshot(result, preferred), true)
        : await read(preferred);
      showMessage(snapshot
        ? kind === 'attach' ? 'Page attached.' : 'Reference removed. The task is unchanged.'
        : 'The link was updated. Reload this page to refresh the list.');
      // Removing an item should not dump native keyboard focus on the body.
      // Do not steal focus if the person already moved to a different control.
      if (snapshot && document.activeElement === document.body && preferred === task.id) {
        const remove = [...$list.querySelectorAll('[data-action="remove"]')];
        if (kind === 'remove' && remove.length) remove[Math.max(0, Math.min(oldIndex, remove.length - 1))].focus();
        else if (!$task.disabled) $task.focus();
        else get('saved-heading').focus();
      }
    } catch {
      showMessage('The action couldn’t be completed. Try again.');
    } finally {
      busy = false;
      const current = selected();
      const links = current?.references || [];
      setBlocked($attach, !source || !current || current.done || links.length >= maxPerTask ||
        links.some(row => row.url === source.url));
    }
  }

  // One set of page listeners, even if a clipboard promise never settles.
  // A later interaction retires only fallback, not the requested write.
  let fallbackRevision=0;
  const modifiers=new Set(['Shift','Control','Alt','Meta','AltGraph']);
  function retireFallback(event){
    if(event.type==='keydown'&&modifiers.has(event.key))return;
    ++fallbackRevision;
  }
  for(const type of ['blur','focus','pointerdown','mousedown','keydown','selectstart']){
    window.addEventListener(type,retireFallback,true);
  }

  function selectionSnapshot(){
    try{
      const selection=window.getSelection();
      if(selection===null)return [];
      return [selection.anchorNode,selection.anchorOffset,selection.focusNode,selection.focusOffset];
    }catch{
      // An unavailable probe must never prevent the explicit write.
      return null;
    }
  }

  // Only retire the message we actually placed in the shared status region.
  let copyMessage=null;
  function clearCopyMessage(){
    if(copyMessage?.parentNode===$feedback)copyMessage.remove();
    copyMessage=null;
  }

  function dismissCopy(){
    ++copyRevision;
    $manualCopy.hidden=true;
    $copyText.value='';
  }
  async function copyLink(button){
    const reference=selected()?.references?.find(row=>row.id===button.dataset.id);
    if(!reference||!infoForURL(reference.url))return;
    dismissCopy();
    const revision=copyRevision;
    copyOrigin=button;
    clearCopyMessage();
    // showMessage replaces the text node even when two errors read alike.
    // Keep the prior message until this copy has a result to replace it.
    const status=$feedback.firstChild;
    const ownsStatus=()=>revision===copyRevision&&status===$feedback.firstChild;
    function reportCopy(message){
      if(!ownsStatus())return;
      showMessage(message);
      copyMessage=$feedback.firstChild;
    }
    const text=reference.url;
    if(navigator.clipboard?.writeText){
      const interaction=fallbackRevision;
      const before=selectionSnapshot();
      try{
        await navigator.clipboard.writeText(text);
        reportCopy('Link copied.');
        return;
      }catch{}
      if(!ownsStatus()||interaction!==fallbackRevision)return;
      if(!button.isConnected||!$list.contains(button)||button.matches(':disabled,[aria-disabled="true"]'))return;
      const after=selectionSnapshot();
      if(!before||!after||before.length!==after.length||before.some((value,i)=>value!==after[i]))return;
    }
    // Dexerion's opaque first-party scheme may not expose the clipboard API.
    // Use the explicit click's activation and never read the clipboard.
    const scratch=document.createElement('textarea');
    scratch.className='ref-copy-temp';
    scratch.readOnly=true;
    scratch.tabIndex=-1;
    scratch.value=text;
    document.body.append(scratch);
    scratch.select();
    let copied=false;
    try{copied=document.execCommand('copy');}catch{}
    if(document.activeElement===scratch&&button.isConnected)button.focus({preventScroll:true});
    scratch.remove();
    if(!ownsStatus())return;
    if(copied){reportCopy('Link copied.');return;}
    $copyText.value=text;
    $manualCopy.hidden=false;
    $copyText.select();
    $manualCopy.scrollIntoView({block:'nearest',inline:'nearest'});
    reportCopy('Automatic copy unavailable. Copy the selected address.');
  }
  $copyText.addEventListener('keydown',event=>{
    if(event.key!=='Escape'||event.isComposing||event.keyCode===229)return;
    event.preventDefault();
    event.stopPropagation();
    dismissCopy();
    (copyOrigin?.isConnected?copyOrigin:$task).focus();
    clearCopyMessage();
  });

  get('saved-heading').tabIndex = -1;
  $task.addEventListener('change', () => { chosenTask=$task.value; dismissCopy(); showMessage(''); render(); });
  function resetTaskSearch(){
    $query.value='';
    listTasks();
    (get('task-filter').hidden?($task.disabled?get('saved-heading'):$task):$query).focus();
  }
  $query.addEventListener('input',()=>{dismissCopy();listTasks();});
  $clear.addEventListener('click',resetTaskSearch);
  $query.addEventListener('keydown',event=>{
    if(event.isComposing||event.keyCode===229)return;
    if(event.key==='Escape'&&$query.value){
      event.preventDefault();
      event.stopPropagation();
      resetTaskSearch();
    } else if(event.key==='ArrowDown'&&!$task.disabled&&!event.altKey&&!event.ctrlKey&&!event.metaKey&&!event.shiftKey){
      event.preventDefault();
      $task.focus();
    }
  });
  $attach.addEventListener('click', () => action('attach'));
  $retry.addEventListener('click', () => read('', { initial: true, retry: true }));
  $list.addEventListener('keydown', event => {
    // Focus can advance to another Remove button while a key is still held.
    // Only the initial key press or a new press can remove a reference.
    if (event.repeat && (event.key === 'Enter' || event.key === ' ') &&
        event.target.closest?.('button[data-action="remove"]')) event.preventDefault();
  });
  $list.addEventListener('click', event => {
    const button = event.target.closest('button[data-action]');
    if(!button||!$list.contains(button))return;
    if(button.dataset.action==='copy')void copyLink(button);
    else {dismissCopy();action(button.dataset.action,button.dataset.id);}
  });
  read('', { initial: true });
})();
