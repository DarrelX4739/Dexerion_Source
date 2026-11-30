// Shared bootstrap for dexerion:// pages: apply the browser theme + accent,
// keep it live, and give the pages a shared failure surface.
(function () {
  // Electron sets nativeTheme before creating tab views. Use that colour
  // immediately; persisted appearance and later broadcasts are authoritative.
  const state = { theme: window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark' };
  const darkLogo = 'dexerion://assets/logo.png';
  const lightLogo = 'dexerion://assets/logo-light.png';
  const brandLogo = `img[src="${darkLogo}"], img[src="${lightLogo}"]`;

  function paintLogo(image) {
    const src = state.theme === 'light' ? lightLogo : darkLogo;
    if (image.getAttribute('src') !== src) image.setAttribute('src', src);
  }

  let paintedTheme;
  function applyTheme(ui) {
    if (ui?.fontSize) document.documentElement.dataset.textSize = ui.fontSize;
    if (ui?.accent) document.documentElement.style.setProperty('--accent', ui.accent);
    if (ui?.theme === 'light' || ui?.theme === 'dark') state.theme = ui.theme;
    if (document.documentElement.dataset.theme !== state.theme) document.documentElement.dataset.theme = state.theme;
    if (paintedTheme !== state.theme) {
      paintedTheme = state.theme;
      document.querySelectorAll(brandLogo).forEach(paintLogo);
    }
  }

  applyTheme(state);
  // A streaming report or chat may mutate the document many times. Examine
  // only added elements; never rewrite user images or favicons named logo.png.
  new MutationObserver(records => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (node.nodeType !== 1) continue;
        if (node.matches(brandLogo)) paintLogo(node);
        else if (node.childElementCount) node.querySelectorAll(brandLogo).forEach(paintLogo);
      }
    }
  }).observe(document.documentElement, { childList: true, subtree: true });

  // A setting may change while the initial snapshot is in flight. A newer
  // committed event wins, field by field, even if that first read rejects.
  let pendingChanges = {};
  try {
    window.dexerion.on('dex:ui-theme', ui => {
      if (!ui) return;
      if (pendingChanges) Object.assign(pendingChanges, ui);
      applyTheme(ui);
    });
  } catch {}
  (async () => {
    try {
      const snapshot = await window.dexerion.invoke('dex:get-state');
      applyTheme({ ...snapshot?.ui, ...pendingChanges });
    } catch { /* Keep the native fallback or the last committed appearance. */ }
    finally { pendingChanges = null; }
  })();

  // ---------- shared failure surface ----------
  // "You have no bookmarks" and "the bookmarks could not be loaded" are
  // different statements and only one of them is true. A load that fails
  // used to leave the page blank - an unhandled rejection and a list that
  // looked empty. DexPage.fail shows what went wrong and offers a retry;
  // DexPage.guard puts a load behind that surface.
  function failBox(message, retry) {
    const box = document.createElement('div');
    box.className = 'dx-error';
    const b = document.createElement('b');
    b.textContent = 'This page could not load';
    const p = document.createElement('span');
    p.textContent = message || 'Something went wrong.';
    box.append(b, p);
    if (retry) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn';
      btn.textContent = 'Try again';
      btn.onclick = () => { box.remove(); retry(); };
      box.appendChild(btn);
    }
    return box;
  }
  function failHost() {
    return document.getElementById('list')
      || document.querySelector('.dx-list')
      || document.querySelector('.dx-page')
      || document.body;
  }
  window.DexPage = {
    fail(err, retry, host) {
      const msg = String((err && (err.message || err)) || 'Something went wrong.');
      const target = host || failHost();
      try {
        target.replaceChildren(failBox(msg, retry));
      } catch {
        document.body.appendChild(failBox(msg, retry));
      }
    },
    async guard(fn, retry, host) {
      try {
        return await fn();
      } catch (e) {
        window.DexPage.fail(e, retry, host);
        return null;
      }
    },
    // ---------- back affordance ----------
    // The internal pages are tabs of their own. A dexerion:// tab has no
    // navigation history, so the browser's Back button does nothing on it
    // and the only way out was to close the tab by hand. A page with a
    // header gets a Back control that returns it to the New Tab page.
    back() {
      if (document.querySelector('.dx-back')) return;
      const head = document.querySelector('.dx-head');
      if (!head) return;
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'btn ghost dx-back';
      b.textContent = 'Back';
      b.title = 'Back to the New Tab page';
      b.onclick = () => {
        window.dexerion.invoke('dex:navigate', null, 'dexerion://newtab').catch(() => {});
      };
      head.insertBefore(b, head.firstChild);
    },
  };
  window.DexPage.back();
})();
