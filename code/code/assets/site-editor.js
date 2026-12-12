// First-party code workspace. Never evaluates or inserts source as HTML.
(() => {
  'use strict';
  const $ = id => document.getElementById(id), bridge = window.dexerion;
  const file = $('file'), code = $('code'), hi = $('highlight'), gutter = $('gutter');
  let saved, baseVersion, files = [], active = 0, busy = false, dirty = false, ticket = 0, previewInfo = null;
  let animation = 0, confirmAction = '', lastStatus = '', sessionOnly = false;
  const dataFiles = art => art.files?.length ? art.files : [{ path: 'index.html', content: art.html || '' }];
  const capture = () => files.map(f => ({ path: f.path, content: f.area ? f.area.value : f.content }));
  const notify = (text, error = false) => {
    if (lastStatus !== text) $('status').textContent = lastStatus = text;
    $('status').classList.toggle('error', error);
  };
  function state() {
    $('state').textContent = dirty ? 'Unsaved changes' : (sessionOnly ? 'Session only · v' : 'Saved · v') + baseVersion;
    $('save').disabled = !!busy || !dirty;
    $('code').querySelectorAll('textarea').forEach(area => { area.readOnly = busy; });
  }
  function changed() { if (!dirty) { dirty = true; state(); } confirmAction = ''; notify(''); }
  function option(label, value) { const o = document.createElement('option'); o.textContent = label; o.value = String(value); return o; }
  function tabs() {
    file.replaceChildren(...files.map((f, i) => option(f.path, i)));
    file.value = String(active);
  }
  // Only colour the visible lines (+ scroll margin), even for large generated
  // files. Source characters always become text nodes. No third-party runtime.
  const rules = {
    markup: /<!--[^\n]*?(?:-->|$)|<\/?[\w:-]+|\/?>|"[^"\n]*"|'[^'\n]*'/g,
    css: /\/\*[^\n]*?(?:\*\/|$)|#[a-fA-F0-9]{3,8}\b|[\w-]+(?=\s*:)|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\b\d+(?:\.\d+)?(?:px|em|rem|s|%)?/g,
    js: /\/\/[^\n]*|\/\*[^\n]*?(?:\*\/|$)|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b(?:const|let|var|function|return|if|else|for|while|switch|class|async|await|new|true|false|null|import|export|try|catch|throw|this)\b|\b\d+(?:\.\d+)?\b/g,
    json: /"(?:\\.|[^"\\])*"|\b(?:true|false|null|\d+(?:\.\d+)?)\b/g
  };
  function highlight(line, ext, frag) {
    const rule = /^(html?|xml|svg)$/.test(ext) ? rules.markup : /^(js|mjs)$/.test(ext) ? rules.js : rules[ext];
    if (!rule) { frag.append(line); return; }
    const sample = line.slice(0, 3000); let last = 0;
    for (const m of sample.matchAll(rule)) {
      const token = m[0], span = document.createElement('span');
      span.className = 'tok-' + (/^(?:<!--|\/\/|\/\*)/.test(token) ? 'comment' : /^[<\/>]/.test(token) ? 'tag' : /^["'`]/.test(token) ? 'string' : /^[#\d]/.test(token) ? 'number' : 'key');
      frag.append(sample.slice(last,m.index)); span.textContent = token; frag.append(span); last = m.index + token.length;
    }
    frag.append(line.slice(last));
  }
  let painted = null;
  function paint() {
    animation = 0;
    const f = files[active], a = f?.area;
    if (!a) return;
    const lines = f.lines || (f.lines = a.value.split('\n'));
    const start = Math.min(lines.length - 1, Math.max(0, Math.floor(a.scrollTop / 20) - 1));
    const end = Math.min(lines.length, start + Math.ceil(code.clientHeight / 20) + 4);
    // Horizontal scroll or a fractional row need only move the existing
    // viewport. Re-tokenize only when source or visible line range changes.
    if (!painted || painted.lines !== lines || painted.start !== start || painted.end !== end) {
      const ext = f.path.split('.').pop().toLowerCase(), out = document.createDocumentFragment(), nums = [];
      for (let i = start; i < end; ++i) { highlight(lines[i],ext,out); out.append('\n'); nums.push(i+1); }
      const txt = document.createElement('span'), num = document.createElement('span');
      txt.append(out); hi.replaceChildren(txt); num.textContent = nums.join('\n'); gutter.replaceChildren(num);
      painted = { lines, start, end, txt, num };
    }
    const dy = (start*20-a.scrollTop) + 'px';
    painted.txt.style.transform = 'translate(' + (-a.scrollLeft) + 'px,' + dy + ')';
    painted.num.style.transform = 'translateY(' + dy + ')';
  }
  function later() { if (!animation) animation = requestAnimationFrame(paint); }
  function insert(a, text) {
    // Native undo/redo stays intact when a keyboard helper inserts text.
    if (!document.execCommand('insertText', false, text)) {
      a.setRangeText(text,a.selectionStart,a.selectionEnd,'end');
      a.dispatchEvent(new Event('input',{bubbles:true}));
    }
  }
  function select(i, focus = false) {
    if (!files[i]) return;
    files[active]?.area?.setAttribute('hidden','');
    active = i; const f = files[i];
    if (!f.area) {
      const a = document.createElement('textarea'); f.area = a;
      a.className = 'dxa-code-edit'; a.value = f.content; a.wrap = 'off'; a.spellcheck = false; a.maxLength = 120000; a.autocapitalize = 'off'; a.setAttribute('autocomplete','off'); a.setAttribute('aria-label','Edit ' + f.path);
      a.addEventListener('scroll',later,{passive:true});
      a.addEventListener('input',() => { f.lines = null; changed(); later(); });
      a.addEventListener('keydown',e => {
        if (busy || e.isComposing) return;
        // Tab remains available for keyboard navigation. Ctrl/Cmd+] indents.
        if ((e.ctrlKey || e.metaKey) && e.key === ']') { e.preventDefault(); insert(a,'  '); }
        if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
          const left = a.value.slice(a.value.lastIndexOf('\n', Math.max(0,a.selectionStart-1))+1,a.selectionStart);
          const indent = left.match(/^[ \t]*/)[0] + (/[{[(]\s*$/.test(left) ? '  ' : '');
          if (indent) { e.preventDefault(); insert(a,'\n'+indent); }
        }
      });
      code.append(a);
    }
    f.area.hidden = false; file.value = String(i); confirmAction = '';
    if (focus) f.area.focus(); later();
  }
  function loadFiles(rows, idx = 0) {
    files.forEach(f => f.area?.remove()); files = rows.map(({path,content}) => ({path,content}));
    active = Math.max(0,Math.min(files.length-1,Number(idx)||0)); tabs(); select(active);
  }
  function versions() {
    const hist = Array.isArray(saved.history) ? saved.history : [];
    $('versions').replaceChildren(...hist.map(h => option('Version ' + (h.artifact?.version || 1),h.at)));
    $('restore').disabled = !hist.length; $('versions').disabled = !hist.length;
  }
  function apply(result) {
    saved = result.artifact; baseVersion = Number(saved.version) || 1; dirty = false;
    sessionOnly = result.sessionOnly === true;
    versions(); state(); serve();
  }
  function confirm(key,text) {
    if (confirmAction === key) { confirmAction = ''; return true; }
    confirmAction = key; notify(text); return false;
  }
  function showPreviewError(message) { $('preview-status').hidden = !message; $('preview-status').textContent = message; }
  function navigate(path) {
    if (!previewInfo || !previewInfo.pages.includes(path)) return;
    const viewport = $('viewport');
    const src = 'dexsite://' + previewInfo.id + '/' + path.split('/').map(encodeURIComponent).join('/');
    let frame = viewport.querySelector('iframe');
    if (frame && new URL(frame.src).hostname === previewInfo.id) {
      frame.src = src;
      return;
    }
    // A new revision has a different isolated origin. On Windows, Chromium
    // sometimes leaves the old remote frame attached during same-element
    // cross-origin navigation. Start the new document in a fresh frame.
    frame = document.createElement('iframe'); frame.title = 'Saved website preview';
    frame.referrerPolicy = 'no-referrer'; frame.setAttribute('sandbox','allow-scripts allow-same-origin allow-forms'); frame.setAttribute('allow','');
    frame.addEventListener('error', () => {
      if (frame.parentElement === viewport) showPreviewError('Preview unavailable. Your source is unchanged.');
    });
    frame.src = src;
    viewport.replaceChildren(frame);
  }
  async function serve() {
    const id = ++ticket, oldPage = $('pages').value;
    try {
      // Serve only saved files through the existing isolated virtual host; no
      // arbitrary URL, file:// fallback, network, preload, or parent scripts.
      const result = await bridge.invoke('dex:ai-site-serve',{artifact:{kind:'site',title:saved.title,files:dataFiles(saved)}});
      if (id !== ticket) return;
      if (!result?.ok || !/^(?:(?=[a-f0-9]*[a-f])[a-f0-9]{8}|site-[0-9]{8})$/.test(result.id) || !Array.isArray(result.pages) || !result.pages.includes(result.entry)) throw new Error();
      previewInfo = result; const select = $('pages');
      select.replaceChildren(...result.pages.map(p => option(p,p))); select.hidden = result.pages.length < 2;
      select.value = result.pages.includes(oldPage) ? oldPage : result.entry;
      showPreviewError(''); navigate(select.value);
    } catch { if (id === ticket) { previewInfo = null; $('viewport').replaceChildren(); $('pages').hidden = true; showPreviewError('The saved website could not be previewed. Use Reload to try again.'); } }
  }
  window.addEventListener('message', event => {
    // Preview diagnostics are untrusted text; they can never invoke an action.
    if (!previewInfo || event.source !== $('viewport').querySelector('iframe')?.contentWindow ||
        event.origin !== 'dexsite://' + previewInfo.id || event.data?.dexPreview !== 1 ||
        !['blocked','error'].includes(event.data.kind) || typeof event.data.message !== 'string') return;
    showPreviewError('Preview: ' + event.data.message.slice(0,240));
  });
  async function save() {
    if (!dirty || busy) return;
    busy = true; state();
    try {
      const result = await bridge.invoke('dex:site-editor-save',{baseVersion,files:capture()});
      if (!result?.ok) throw new Error(result?.error || 'No changes were saved.');
      apply(result);
      const message = result.sessionOnly ? 'Saved for this session only.' : 'All files saved.';
      notify(message + (result.warnings?.length ? ' ' + result.warnings[0] : ''));
    } catch (e) { notify(e.message || 'Save failed. Your draft is still open.',true); }
    finally { busy = false; state(); }
  }
  async function close() {
    if (busy) return;
    if (!saved) { await bridge?.invoke('dex:site-editor-dismiss').catch(()=>{}); return; }
    if (confirmAction === 'leave-unavailable') { await bridge.invoke('dex:site-editor-dismiss').catch(()=>{}); return; }
    busy = true; state();
    try {
      const result = await bridge.invoke('dex:site-editor-close',dirty ? {baseVersion,files:capture(),active} : null);
      if (!result?.ok) throw new Error(result?.error || 'Could not close the workspace.');
    } catch (e) {
      busy = false; state();
      if (/no longer|not available/i.test(String(e.message))) {
        confirmAction = 'leave-unavailable';
        notify('This website is no longer available. Copy any edits you need. Click Close again to leave without saving.',true);
      } else notify(e.message,true);
    }
  }
  function showChatControl(canSwitch) {
    $('show-chat').hidden = canSwitch !== true;
  }
  bridge?.on?.('dex:site-editor-switch-visible', showChatControl);
  $('show-chat').onclick = async () => {
    if (busy) return;
    try { await bridge.invoke('dex:site-editor-show-chat'); }
    catch { notify('Could not show Dexi. Your source draft is still open.', true); }
  };
  $('close').onclick = close; $('save').onclick = save; file.onchange = e => select(Number(e.target.value),true);
  $('refresh').onclick = () => serve(); $('pages').onchange = e => navigate(e.target.value);
  $('copy').onclick = async () => { try { await navigator.clipboard.writeText(files[active].area.value); notify('File copied.'); } catch { notify('Copy unavailable. Select the source and use Ctrl/Cmd+C.',true); } };
  $('add').onclick = () => {
    if (busy) return; const p = $('newpath').value.trim();
    if (!/^[\w./-]{1,160}$/.test(p) || p.split('/').some(s=>!s || s==='.' || s==='..') || !/\.(html?|css|js|mjs|json|svg|txt|md|xml)$/i.test(p) || files.length>=24 || files.some(f=>f.path.toLowerCase()===p.toLowerCase())) { notify('Choose a unique relative file name with a supported extension (up to 24 files).',true); return; }
    files.push({path:p,content:''}); tabs(); select(files.length-1,true); $('actions').open=false; $('newpath').value=''; changed();
  };
  $('remove').onclick = () => {
    if (busy) return;
    if (files.length === 1) { notify('Keep at least one file.',true); return; }
    if (!confirm('remove:'+active,'Click Remove selected file again to remove ' + files[active].path + '.')) return;
    files[active].area?.remove(); files.splice(active,1); active=0; tabs(); select(0,true); $('actions').open=false; changed();
  };
  $('revert').onclick = async () => {
    if (busy || (dirty && !confirm('revert','Click Reload saved files again to discard your unsaved edits.'))) return;
    busy=true; state();
    try {
      const result=await bridge.invoke('dex:site-editor-load'); loadFiles(dataFiles(result.artifact)); apply(result); $('actions').open=false; notify('Loaded saved files.');
    } catch (e) { notify(e.message,true); } finally { busy=false; state(); }
  };
  $('restore').onclick = async () => {
    if (busy || !confirm('restore','Click Restore version again to replace the current files with that version.')) return;
    busy=true; state();
    try {
      const result=await bridge.invoke('dex:site-editor-restore',{baseVersion,at:Number($('versions').value)});
      if (!result?.ok) throw new Error(result?.error || 'Restore failed.');
      loadFiles(dataFiles(result.artifact)); apply(result); $('actions').open=false;
      notify(result.sessionOnly ? 'Earlier version restored for this session only.' : 'Earlier version restored.');
    } catch(e) { notify(e.message,true); } finally { busy=false; state(); }
  };
  $('versions').onchange = () => { confirmAction=''; };
  document.addEventListener('keydown',e => {
    if ((e.ctrlKey||e.metaKey) && e.key.toLowerCase()==='s') { e.preventDefault(); save(); }
    if (e.key==='Escape' && !e.isComposing) {
      e.preventDefault();
      const actions=$('actions');
      if (!actions.open) { close(); return; }
      const summary=actions.querySelector('summary');
      const focused=document.activeElement;
      const restoreFocus=summary && actions.contains(focused) && !summary.contains(focused);
      actions.open=false;
      if (restoreFocus) summary.focus({preventScroll:true});
    }
  });
  window.addEventListener('resize',later,{passive:true});
  (async () => {
    try {
      const result=await bridge.invoke('dex:site-editor-load'); saved=result.artifact;
      showChatControl(result.canSwitch);
      sessionOnly = result.sessionOnly === true;
      baseVersion = result.draft?.baseVersion || Number(saved.version) || 1;
      $('title').textContent=saved.title || 'Untitled website'; document.title = $('title').textContent + ' · Website code';
      $('workspace').hidden=false; loadFiles(result.draft?.files || dataFiles(saved),result.draft?.active);
      dirty=!!result.draft; versions(); state(); serve();
      notify(dirty ? 'Draft restored. Save to update the preview.' : 'Preview updates when you save.');
    } catch { $('title').textContent='Website unavailable'; notify('Open Code from the website in your Dexi conversation.',true); }
  })();
})();
