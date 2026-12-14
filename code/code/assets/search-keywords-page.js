'use strict';
(() => {
  const id = key => document.getElementById('keyword-' + key);
  const form = id('form'), fields = id('fields'), word = id('word'), kind = id('kind'), target = id('target');
  const list = id('list'), status = id('status'), save = id('save'), cancel = id('cancel');
  let previous = null, busy = false;
  function help() {
    const search = kind.value === 'search';
    target.placeholder = search ? 'https://example.com/search?q=%s' : 'https://example.com/docs';
    id('help').textContent = search
      ? 'Use HTTPS and put %s in one whole query value, for example ?q=%s. HTTP only works on loopback.'
      : 'Use an HTTPS address, or HTTP on loopback. The keyword is one word of letters, digits or hyphens, starting with a letter.';
  }
  function paint(rules) {
    id('empty').hidden = rules.length !== 0;
    list.replaceChildren(...rules.sort((a, b) => a.keyword.localeCompare(b.keyword)).map(rule => {
      const row = document.createElement('li');
      const detail = document.createElement('span');
      const key = document.createElement('code');
      key.textContent = '!' + rule.keyword;
      detail.append(key, (rule.kind === 'search' ? 'Search ' : 'Open ') + new URL(rule.target).host);
      const button = (label, click) => {
        const el = document.createElement('button');
        el.className = 'btn ghost';
        el.type = 'button';
        el.textContent = label;
        el.setAttribute('aria-label', label + ' !' + rule.keyword);
        if (label === 'Remove') el.onkeydown = event => {
          if ((busy || event.repeat) && (event.key === 'Enter' || event.key === ' ')) event.preventDefault();
        };
        el.onclick = click;
        return el;
      };
      row.append(detail, button('Edit', () => {
        previous = rule.keyword;
        word.value = rule.keyword;
        kind.value = rule.kind;
        target.value = rule.target;
        save.textContent = 'Save shortcut';
        cancel.hidden = false;
        status.textContent = '';
        help();
        word.focus();
      }), button('Remove', event => update({ action: 'remove', keyword: rule.keyword }, event.currentTarget)));
      return row;
    }));
  }
  function resetForm() {
    previous = null;
    form.reset();
    save.textContent = 'Add shortcut';
    cancel.hidden = true;
    help();
  }
  function watchRemoval(origin) {
    const section = document.getElementById('search-shortcuts');
    const hash = location.hash;
    const visible = () => !document.hidden && document.hasFocus() && location.hash === hash &&
      section?.isConnected && section.contains(list) && section.contains(word) &&
      !origin.closest('[hidden],[inert],[data-settings-inactive]') &&
      !word.closest('[hidden],[inert],[data-settings-inactive]') &&
      section.checkVisibility?.({ visibilityProperty: true }) !== false;
    if (document.activeElement !== origin || !list.contains(origin) || !visible()) return;
    // Native disabling blurs a focused button in Chromium. busy still gates every invocation.
    origin.setAttribute('aria-disabled', 'true');
    const controller = new AbortController();
    const options = { signal: controller.signal };
    const abandon = () => controller.abort();
    origin.addEventListener('blur', abandon, options);
    document.addEventListener('visibilitychange', abandon, options);
    for (const type of ['blur', 'pagehide', 'hashchange']) window.addEventListener(type, abandon, options);
    // Finder can leave and return without changing the hash or moving focus.
    const interrupted = records => records.some(record => record.type === 'attributes' ||
      [...record.removedNodes].some(node => node.contains(origin)));
    const changes = new MutationObserver(records => { if (interrupted(records)) abandon(); });
    for (let node = origin; node; node = node.parentElement) {
      changes.observe(node, { attributeFilter: ['hidden', 'inert', 'data-settings-inactive', 'style'], childList: true });
    }
    return () => {
      const owned = !controller.signal.aborted && !interrupted(changes.takeRecords()) &&
        document.activeElement === origin && list.contains(origin) && visible();
      changes.disconnect();
      controller.abort();
      origin.removeAttribute('aria-disabled');
      return owned;
    };
  }
  // A held Enter can otherwise submit the form after focus moves to Keyword.
  function focusKeyword() {
    const controller = new AbortController();
    const options = { signal: controller.signal };
    const stop = () => controller.abort();
    word.addEventListener('keydown', event => {
      if (event.key !== 'Enter') return;
      if (event.repeat) event.preventDefault();
      else stop();
    }, options);
    word.addEventListener('keyup', event => { if (event.key === 'Enter') stop(); }, options);
    word.addEventListener('blur', stop, options);
    word.focus();
    if (document.activeElement !== word) stop();
  }
  async function update(patch = null, origin = null) {
    if (busy) return;
    busy = true;
    const finish = origin && watchRemoval(origin);
    fields.disabled = true;
    for (const button of list.querySelectorAll('button')) {
      if (!finish || button !== origin) button.disabled = true;
    }
    let restore = false;
    try {
      let rules;
      try { rules = await window.dexerion.invoke('dex:search-keywords', patch); }
      finally { restore = finish?.(); }
      if (restore && rules.some(rule => rule.keyword === patch.keyword)) restore = false;
      paint(rules);
      if (patch?.action === 'save' || (patch?.action === 'remove' && patch.keyword === previous)) resetForm();
      status.textContent = patch?.action === 'remove' ? 'Shortcut removed.' : patch ? 'Shortcut saved.' : '';
    } catch (err) { status.textContent = err.message; return; }
    finally {
      fields.disabled = false;
      for (const button of list.querySelectorAll('button')) button.disabled = false;
      busy = false;
    }
    if (restore && document.activeElement === document.body) focusKeyword();
  }
  kind.onchange = help;
  cancel.onclick = () => { resetForm(); status.textContent = ''; };
  form.onsubmit = event => {
    event.preventDefault();
    update({ action: 'save', previous, keyword: word.value, kind: kind.value, target: target.value.trim() });
  };
  resetForm();
  update();
})();
