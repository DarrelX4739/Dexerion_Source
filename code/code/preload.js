// Preload: controlled bridge for the shell UI + future AI hook point.
// contextIsolated; the shell never gets raw Node access. Future Dexerion
// Assist/Agent/Vision systems will call window.dexerion.* which routes
// through permission checks in the main process.
const { contextBridge, ipcRenderer } = require('electron');

// This function lives only in Electron's isolated preload world, not in the
// contextBridge. The main process queries it only for background sleep candidates.
// Remember edits even for SPAs that replace the input node. Never copy, send,
// log or persist a field's contents. Losing track of an editor means keep awake.
if (process.isMainFrame) {
  let edited = false;
  for (const event of ['beforeinput', 'input', 'change', 'compositionstart', 'paste', 'cut', 'drop']) {
    window.addEventListener(event, () => { edited = true; }, { capture: true, once: true });
  }
  globalThis.__dexerionSafeToDiscard = () => {
    if (edited || document.readyState !== 'complete' || document.designMode === 'on') return false;
    const walk = document.createTreeWalker(document, NodeFilter.SHOW_ELEMENT);
    let count = 0;
    for (let el = walk.nextNode(); el; el = walk.nextNode()) {
      // Bound work on very large documents. Don't inspect frames/shadow trees
      // or try to infer whether rich/custom editors have saved their contents.
      const tag = el.localName;
      if (++count > 4096 || tag.includes('-') || el.shadowRoot ||
          el.isContentEditable || (el.hasAttribute('contenteditable') && el.getAttribute('contenteditable') !== 'false') || el.hasAttribute('is') ||
          /^(iframe|frame|embed|object|canvas)$/.test(tag) ||
          (el.getAttribute('role') === 'textbox' && tag !== 'input' && tag !== 'textarea')) return false;
      if (tag === 'textarea' && el.value !== el.defaultValue) return false;
      if (tag === 'input') {
        if (el.type === 'file') { if (el.files?.length !== 0) return false; continue; }
        // Never read a password or a file path. An explicit visible placeholder
        // proves an empty password; without that signal stay conservative.
        if (el.type === 'password') {
          if (!el.hasAttribute('placeholder') || !el.matches(':placeholder-shown')) return false;
          continue;
        }
        if (el.type === 'checkbox' || el.type === 'radio') {
          if (el.checked !== el.defaultChecked || el.indeterminate) return false;
        } else if (!['button', 'submit', 'image', 'reset', 'hidden'].includes(el.type)
                   && el.value !== el.defaultValue) return false;
      }
      if (tag === 'select') {
        // With no explicit default, single-selects start at the first enabled
        // option, not at 'none'. Check selection flags, never option values.
        if (el.options.length > 4096) return false;
        let lastDefault = -1, firstEnabled = -1;
        for (let i = 0; i < el.options.length; i++) {
          const o = el.options[i];
          if (el.multiple && o.selected !== o.defaultSelected) return false;
          if (o.defaultSelected) lastDefault = i;
          if (firstEnabled < 0 && !o.matches(':disabled')) firstEnabled = i;
        }
        if (!el.multiple && el.selectedIndex !== (lastDefault >= 0 ? lastDefault : (el.size <= 1 ? firstEnabled : -1))) return false;
      }
    }
    return true;
  };
}

// Dexerion's own renderers may call any channel: the shell (file://) and the
// internal pages (dexerion://) are first-party code, and every privileged
// handler re-checks the sender in the main process (needChrome/chromeSender)
// before it acts.
//
// A page on the WEB is different. It runs in the same preload, so without a
// rule here concrete page script could request privileged operations. Only
// Google sign-in detection is public. Credential IPC belongs exclusively to
// the isolated top-frame preload and is never reachable via this bridge.
const WEB_CHANNELS = new Set(['dex:google-detected']);

// BEGIN GENERATED SANDBOX PRELOAD (code/build/scripts/vendor-preload.cjs)
// Sandboxed Electron's require cannot load relative modules. The bundled
// factories stay in this isolated world and are invoked only where needed.
function credentialFields() {
  'use strict';

  // This runs in an isolated top-level preload, not in page script. Never
  // inspect child frames or accept CSS selectors supplied by the website.
  function visibleInput(input) {
    const view = input.ownerDocument.defaultView;
    if (!input.isConnected || input.disabled || input.readOnly ||
        input.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
    for (let el = input; el && el !== input.ownerDocument.documentElement; el = el.parentElement) {
      const css = view.getComputedStyle(el);
      if (css.display === 'none' || css.visibility === 'hidden' || css.visibility === 'collapse') return false;
    }
    return true;
  }

  function token(input, value) {
    return String(input.autocomplete || '').toLowerCase().split(/\s+/).includes(value);
  }

  function loginFields(doc, preferred = null) {
    const entries = [...doc.querySelectorAll('input[type="password"]')].slice(0, 20);
    const active = entries.filter(visibleInput);
    const inspectedForm = preferred?.tagName === 'FORM' ? preferred : preferred?.form;
    const scope = inspectedForm || (active.length === 1 ? active[0].form : null);
    // Automatically treat only one current-password input as a login. Avoid
    // overwriting new-password, confirmation, or password-reset fields.
    const candidates = scope ? active.filter(input => input.form === scope) : active;
    if (candidates.length !== 1) return null;
    const password = candidates[0];
    if (token(password, 'new-password') || token(password, 'one-time-code')) return null;
    if (inspectedForm && password.form !== inspectedForm) return null;

    // Explicit username/email candidates only; do not fill search, payment,
    // or arbitrary text controls near a password manager prompt.
    const inputs = scope ? Array.from(scope.elements) : [...doc.querySelectorAll('input')];
    const ids = inputs.filter(el => el.tagName === 'INPUT' && el !== password &&
      ['text', 'email', 'tel'].includes(el.type) && visibleInput(el));
    const username = ids.find(el => token(el, 'username')) ||
      ids.find(el => (el.type === 'email' || token(el, 'email')) && !token(el, 'one-time-code')) ||
      ids.find(el => /(?:^|[-_])(?:user(?:name)?|login|email)(?:$|[-_])/i.test(el.name || el.id)) || null;
    return { form: password.form, password, username };
  }

  function hasSameOriginAction(fields, url, submitter = null) {
    try {
      const here = new URL(url);
      const doc = fields.form?.ownerDocument || fields.password.ownerDocument;
      const resolveFrom = doc.baseURI || here.href;
      const matches = action => {
        const dest = action ? new URL(action, resolveFrom) : here;
        return dest.origin === here.origin && !dest.username && !dest.password;
      };
      if (submitter?.hasAttribute('formaction')) return matches(submitter.getAttribute('formaction'));
      if (!matches(fields.form?.getAttribute('action'))) return false;
      if (submitter || !fields.form) return true;
      // Autofill happens before a submit button has been chosen. An associated
      // submitter can even sit outside the form and override its destination.
      const alternatives = doc.querySelectorAll('[formaction]');
      if (alternatives.length > 40) return false;
      return [...alternatives].every(el => el.disabled || el.form !== fields.form ||
        !(['BUTTON', 'INPUT'].includes(el.tagName) && ['submit', 'image'].includes(el.type)) ||
        matches(el.getAttribute('formaction')));
    } catch { return false; }
  }

  function rendered(el) {
    if (!visibleInput(el)) return false;
    const { width, height } = el.getBoundingClientRect();
    if (width < 4 || height < 4) return false;
    for (let parent = el; parent; parent = parent.parentElement) {
      if (parent.ownerDocument.defaultView.getComputedStyle(parent).opacity === '0') return false;
    }
    return true;
  }

  function safeCredentialForm(fields, url) {
    const form = fields?.form;
    if (!form || !hasSameOriginAction(fields, url)) return false;
    const basicMethod = form.getAttribute('method');
    const basicTarget = form.getAttribute('target') ?? form.ownerDocument.querySelector('base[target]')?.getAttribute('target');
    const safe = (method, target) => method?.toLowerCase() === 'post' && (!target || target.toLowerCase() === '_self');
    if (!safe(basicMethod, basicTarget)) return false;
    const alternatives = form.ownerDocument.querySelectorAll('[formmethod], [formtarget]');
    return alternatives.length <= 40 && [...alternatives].every(el => el.disabled || el.form !== form ||
      !(['BUTTON', 'INPUT'].includes(el.tagName) && ['submit', 'image'].includes(el.type)) ||
      safe(el.getAttribute('formmethod') ?? basicMethod, el.getAttribute('formtarget') ?? basicTarget));
  }

  function canChooseLogin(fields, url) {
    return Boolean(fields?.username && fields?.password && rendered(fields.username) &&
      rendered(fields.password) && safeCredentialForm(fields, url));
  }

  function actionFor(form, url, submitter = null) {
    try {
      const action = submitter?.getAttribute('formaction') ?? form.getAttribute('action');
      return action ? new URL(action, form.ownerDocument.baseURI).href : url;
    } catch { return null; }
  }

  function stepField(input, url) {
    const form = input?.form;
    if (!form || !rendered(input) || form.elements.length > 32 || !safeCredentialForm({ form }, url)) return null;
    const entries = Array.from(form.elements);
    const submitters = entries.filter(el => ['BUTTON', 'INPUT'].includes(el.tagName) && el.type === 'submit' && !el.disabled);
    if (!submitters.length || entries.some(el => el !== input && el.tagName !== 'BUTTON' &&
        !(el.tagName === 'INPUT' && ['hidden', 'submit'].includes(el.type)))) return null;
    const doc = input.ownerDocument;
    const signIn = text => /^(?:sign[ -]?in|log[ -]?in)(?:\s+to\s+.{1,80})?$/i.test(String(text ?? '').trim());
    const heading = form.querySelector('h1, h2, [role="heading"]') ||
      form.closest('main, [role="main"]')?.querySelector('h1, h2, [role="heading"]') ||
      doc.querySelector('h1');
    const labelId = form.getAttribute('aria-labelledby');
    const label = labelId && doc.getElementById(labelId);
    if (!signIn(form.getAttribute('aria-label')) && !signIn(label?.textContent) && !signIn(heading?.textContent)) return null;
    if (!submitters.every(el => {
      const text = el.getAttribute('aria-label') || (el.tagName === 'INPUT' ? el.value : el.textContent);
      return signIn(text) || /^(?:continue|next)$/i.test(String(text ?? '').trim());
    })) return null;
    if (['email', 'text'].includes(input.type) && token(input, 'username') &&
        !token(input, 'one-time-code') && !entries.some(el => el !== input && token(el, 'username'))) return 'identifier';
    if (input.type === 'password' && token(input, 'current-password') &&
        !token(input, 'new-password') && !entries.some(el => token(el, 'username'))) return 'password';
    return null;
  }

  function fillInput(input, value) {
    const view = input.ownerDocument.defaultView;
    const setter = Object.getOwnPropertyDescriptor(view.HTMLInputElement.prototype, 'value')?.set;
    if (!setter || !input.isConnected || input.value) return false;
    setter.call(input, value);
    input.dispatchEvent(new view.Event('input', { bubbles: true, composed: true }));
    input.dispatchEvent(new view.Event('change', { bubbles: true }));
    return input.value === value;
  }

  function fillEmpty(fields, record, recheck = null) {
    if (!fields || !record || typeof record.password !== 'string' ||
        typeof record.username !== 'string' || !record.password || fields.password.value) return false;
    if (fields.username && fields.username.value && fields.username.value !== record.username) return false;
    if (fields.username && record.username && !fields.username.value) fillInput(fields.username, record.username);
    // The first event may have replaced/changed the form. Re-check origin
    // and active inputs before inserting a secret, rather than forcing focus.
    if (!visibleInput(fields.password) ||
        !hasSameOriginAction(fields, fields.password.ownerDocument.location.href) || (recheck && !recheck())) return false;
    if (fields.username && (!fields.username.isConnected ||
        (fields.username.value && fields.username.value !== record.username))) return false;
    return fillInput(fields.password, record.password);
  }

  return { loginFields, hasSameOriginAction, canChooseLogin, actionFor, stepField, fillInput, fillEmpty };
}
function credentialController() {
  'use strict';

  const { loginFields, hasSameOriginAction, canChooseLogin, actionFor, stepField, fillInput, fillEmpty } = credentialFields();

  const ACTIVATION_TTL_MS = 2000;
  const OBSERVE_MS = 8000;

  // Instantiate only in the private preload of a real top-level tab. The
  // document can see form values once filled, as it can with ordinary typing,
  // but the bridge for requesting credential records is not exposed to it.
  function installCredentialController(win, ipc) {
    const doc = win.document;
    const { protocol, hostname } = win.location;
    if (!doc || (protocol !== 'https:' &&
        (protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(hostname)))) return;
    const edited = new WeakSet();
    const filled = new WeakSet();
    let activeForm = null;
    let activeAt = 0;
    let activeInput = null;
    let activeSubmitter = null;
    let timer = null;
    let observingUntil = 0;
    let observer;
    let requesting = false;
    let navEpoch = 0;
    let choice = null;
    let identifier = null;

    function oncePageReady() {
      // A successful normal navigation is only a candidate. The main process
      // also correlates it to the submitting tab, origin and HTTP response.
      ipc.send('dex:credential-document-ready', {
        hasPasswordField: Boolean(doc.querySelector('input[type="password"]')),
        hasAlert: Boolean(doc.querySelector('form [role="alert"], form [aria-invalid="true"]')),
      });
    }
    function eligible(fields, target) {
      return fields && !fields.password.value && !edited.has(fields.password) &&
        !filled.has(fields.password) && (!target || target === fields.username || target === fields.password) &&
        hasSameOriginAction(fields, win.location.href);
    }
    function checkChoice(draft) {
      if (!draft || doc.hidden || draft.href !== win.location.href) return null;
      if (draft.mode !== 'login') {
        const input = draft.stepInput;
        return input.form === draft.form && !input.value && !edited.has(input) && !filled.has(input) &&
          stepField(input, draft.href) === draft.mode && actionFor(draft.form, draft.href) === draft.action ? draft : null;
      }
      const current = loginFields(doc, draft.form);
      return current?.form === draft.form && current.username === draft.username && current.password === draft.password &&
        eligible(current) && canChooseLogin(current, draft.href) ? current : null;
    }
    function cancelChoice() {
      if (!choice) return;
      const { intent } = choice;
      choice = null;
      ipc.send('dex:credential-choice-cancel', intent);
    }
    function offerChoices(target, keyboard) {
      cancelChoice();
      if (doc.hidden || target.value || edited.has(target) || filled.has(target)) return;
      const href = win.location.href;
      const mode = stepField(target, href);
      const fields = mode ? null : loginFields(doc, target);
      if (!mode && (!eligible(fields, target) || !canChooseLogin(fields, href) || fields.username.value)) return;
      const intent = win.crypto.randomUUID();
      choice = mode ? { mode, stepInput: target, form: target.form, action: actionFor(target.form, href), intent, href }
        : { ...fields, mode: 'login', intent, href };
      ipc.send('dex:credential-choices', { intent, keyboard, mode: choice.mode, action: choice.action });
    }
    ipc.on('dex:credential-choice-check', (_event, intent) => {
      if (intent !== choice?.intent) return;
      const current = checkChoice(choice);
      // A website script can mutate the form after the bar opens. Wait for a
      // fresh isolated confirmation, so stale choices do not unlock a record.
      if (!current || current.username?.value) { cancelChoice(); return; }
      ipc.send('dex:credential-choice-ready', intent);
    });
    ipc.on('dex:credential-choice-fill', (_event, intent, record) => {
      if (intent !== choice?.intent) return;
      const draft = choice;
      choice = null;
      const current = checkChoice(draft);
      if (!current || current.username?.value) return;
      if (draft.mode === 'identifier') {
        if (typeof record?.username !== 'string' || record.password !== undefined) return;
        if (fillInput(draft.stepInput, record.username)) identifier = { ...draft, username: record.username };
        else ipc.send('dex:credential-identifier-cancel');
      } else if (draft.mode === 'password') {
        if (typeof record?.password === 'string' && fillInput(draft.stepInput, record.password)) filled.add(draft.stepInput);
      } else if (fillEmpty(current, record, () => Boolean(checkChoice(draft)))) filled.add(current.password);
    });
    ipc.on('dex:credential-choice-close', (_event, intent) => {
      if (choice?.intent === intent) choice = null;
    });
    async function autofill(preferred, target) {
      if (requesting || doc.hidden) return;
      const fields = loginFields(doc, preferred);
      // A directly visited password-only document is indistinguishable from a
      // second step. It must not use the ordinary two-field auto-fill path.
      if (!fields?.username || !eligible(fields, target)) return;
      const epoch = navEpoch;
      const origin = win.location.origin;
      requesting = true;
      try {
        // The main process returns at most one credential. It can resolve an
        // exact username if typed; ambiguous matches are not filled silently.
        const candidate = await ipc.invoke('dex:credential-suggest', { username: fields.username?.value || '' });
        if (!candidate || epoch !== navEpoch || win.location.origin !== origin) return;
        const current = loginFields(doc, preferred);
        if (current?.username === fields.username && current?.password === fields.password && eligible(current, target) && fillEmpty(current, candidate)) {
          filled.add(current.password);
        }
      } catch {
        // The OS vault may be locked or the tab may have navigated away.
      } finally { requesting = false; }
    }
    function schedule() {
      if (timer) return;
      timer = win.setTimeout(() => {
        timer = null;
        if (Date.now() <= observingUntil) void autofill();
      }, 120);
    }
    function start() {
      oncePageReady();
      observeWhileMounting();
    }
    function observeWhileMounting() {
      observingUntil = Date.now() + OBSERVE_MS;
      schedule();
      if (!doc.documentElement || observer) return;
      observer = new win.MutationObserver(schedule);
      observer.observe(doc.documentElement, { childList: true, subtree: true });
      win.setTimeout(() => { observer?.disconnect(); observer = null; }, OBSERVE_MS);
    }

    doc.addEventListener('input', event => {
      if (!event.isTrusted || event.target?.tagName !== 'INPUT') return;
      cancelChoice();
      if (event.target === identifier?.stepInput) {
        identifier = null;
        ipc.send('dex:credential-identifier-cancel');
      }
      if (event.target.type === 'password') edited.add(event.target);
      else if (event.target.value) void autofill(event.target, event.target);
    }, true);
    doc.addEventListener('focusin', event => {
      if (event.isTrusted && event.target?.tagName === 'INPUT') void autofill(event.target, event.target);
    }, true);
    doc.addEventListener('click', event => {
      if (event.isTrusted) {
        if (event.target?.tagName === 'INPUT') offerChoices(event.target, false);
        else cancelChoice();
      }
      const button = event.target?.closest?.('button,input[type="submit"],input[type="image"]');
      if (event.isTrusted && button?.form && ['submit', 'image'].includes(button.type)) {
        activeForm = button.form;
        activeInput = null;
        activeSubmitter = button;
        activeAt = Date.now();
      }
    }, true);
    doc.addEventListener('keydown', event => {
      if (event.isTrusted && !event.isComposing && event.key === 'Escape') cancelChoice();
      if (event.isTrusted && !event.isComposing && event.key === 'ArrowDown' && event.altKey &&
          event.target?.tagName === 'INPUT') offerChoices(event.target, true);
      if (event.isTrusted && !event.isComposing && event.key === 'Enter' && event.target?.form) {
        activeForm = event.target.form;
        activeInput = event.target;
        activeSubmitter = null;
        activeAt = Date.now();
      }
    }, true);
    doc.addEventListener('submit', event => {
      if (!event.isTrusted || event.target !== activeForm || Date.now() - activeAt > ACTIVATION_TTL_MS) return;
      const submitter = event.submitter;
      const trustedStep = (activeSubmitter && activeSubmitter === submitter) || activeInput === identifier?.stepInput;
      activeForm = null;
      activeAt = 0;
      activeInput = null;
      activeSubmitter = null;
      if (identifier) {
        const step = identifier;
        identifier = null;
        if (trustedStep && event.target === step.form && step.stepInput.form === step.form &&
            win.location.href === step.href && step.stepInput.value === step.username &&
            stepField(step.stepInput, step.href) === 'identifier' &&
            actionFor(step.form, step.href, submitter) === step.action) {
          ipc.send('dex:credential-identifier-submit', { intent: step.intent, action: step.action });
        } else ipc.send('dex:credential-identifier-cancel');
        return;
      }
      const fields = loginFields(doc, event.target);
      if (!fields || (!edited.has(fields.password) && !filled.has(fields.password)) ||
          !fields.password.value || !hasSameOriginAction(fields, win.location.href, event.submitter)) return;
      const form = fields.form;
      const method = submitter?.getAttribute('formmethod') ?? form?.getAttribute('method');
      const target = submitter?.getAttribute('formtarget') ?? form?.getAttribute('target') ??
        doc.querySelector('base[target]')?.getAttribute('target');
      if (method?.toLowerCase() !== 'post' || (target && target.toLowerCase() !== '_self')) return;
      const action = submitter?.getAttribute('formaction') ?? form?.getAttribute('action');
      // This has not saved anything. Only a confirmed later document and an
      // explicit action in browser chrome can commit a credential to disk.
      ipc.send('dex:credential-submission', {
        action: action ? new URL(action, doc.baseURI).href : win.location.href,
        username: fields.username?.value || '',
        password: fields.password.value,
      });
    }, true);

    doc.addEventListener('visibilitychange', () => {
      if (!doc.hidden) observeWhileMounting();
      else cancelChoice();
    });
    win.addEventListener('pagehide', () => {
      cancelChoice();
      navEpoch++;
      identifier = null;
      activeInput = null;
      activeSubmitter = null;
      activeForm = null;
      activeAt = 0;
      observer?.disconnect();
      if (timer) win.clearTimeout(timer);
      observer = null;
      timer = null;
    });
    if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', start, { once: true });
    else start();
  }

  return { installCredentialController };
}
function readerPreferences() {
  'use strict';

  const OPTIONS = Object.freeze({
    theme: Object.freeze(['system', 'light', 'dark']),
    size: Object.freeze(['small', 'medium', 'large', 'larger']),
    spacing: Object.freeze(['tight', 'normal', 'relaxed']),
    width: Object.freeze(['narrow', 'medium', 'wide']),
  });
  const DEFAULTS = Object.freeze({ theme: 'system', size: 'medium', spacing: 'normal', width: 'medium' });

  function readerAppearance(input) {
    const output = { ...DEFAULTS };
    for (const [key, options] of Object.entries(OPTIONS)) {
      if (options.includes(input?.[key])) output[key] = input[key];
    }
    return output;
  }

  function readerPatch(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
    const keys = Object.keys(input);
    const key = keys[0];
    if (keys.length !== 1 || !Object.hasOwn(OPTIONS, key) || !OPTIONS[key].includes(input[key])) return null;
    return { [key]: input[key] };
  }

  function readerSurface(input, systemDark = false) {
    const options = readerAppearance(input);
    return { ...options, palette: options.theme === 'system' ? (systemDark ? 'dark' : 'light') : options.theme };
  }

  return { OPTIONS, DEFAULTS, readerAppearance, readerPatch, readerSurface };
}
function readerController() {
  'use strict';

  const { readerAppearance } = readerPreferences();

  function installReaderController(win, ipc) {
    const doc = win.document;
    const host = doc.documentElement;
    const form = doc.getElementById('reader-appearance');
    const feedback = doc.getElementById('reader-feedback');
    if (!form || !feedback || !host) return;
    const keys = ['theme', 'size', 'spacing', 'width'];
    const controls = Object.fromEntries(keys.map(k => [k, doc.getElementById('reader-' + k)]));
    if (keys.some(k => !controls[k])) return;

    let current, sequence = 0;
    function paint(prefs) {
      const display = readerAppearance(prefs);
      for (const k of keys) {
        host.setAttribute('data-reader-' + k, display[k]);
        controls[k].value = display[k];
      }
      host.dataset.readerPalette = prefs?.palette === 'dark' ? 'dark' : 'light';
      current = { ...display, palette: host.dataset.readerPalette };
    }

    paint({
      theme: host.dataset.readerTheme, size: host.dataset.readerSize,
      spacing: host.dataset.readerSpacing, width: host.dataset.readerWidth, palette: host.dataset.readerPalette,
    });
    form.disabled = false;
    ipc.on('dex:reader-appearance-changed', (_event, prefs) => { paint(prefs); });
    for (const key of keys) {
      controls[key].addEventListener('change', async () => {
        const request = ++sequence;
        feedback.textContent = '';
        try {
          const saved = await ipc.invoke('dex:reader-appearance-save', { [key]: controls[key].value });
          if (request === sequence) paint(saved);
        } catch {
          if (request === sequence) {
            paint(current);
            feedback.textContent = 'Could not save the reading appearance.';
          }
        }
      });
    }
  }

  return { installReaderController };
}
// END GENERATED SANDBOX PRELOAD

if (process.isMainFrame && (window.location.protocol === 'https:' || window.location.protocol === 'http:')) {
  // The main process independently checks attached tab, origin and consent.
  try { credentialController().installCredentialController(window, ipcRenderer); } catch {}
}

if (process.isMainFrame && window.location.protocol === 'dexerion:' && window.location.hostname === 'reader') {
  // Keep the article scriptless: only its isolated preload wires controls.
  window.addEventListener('DOMContentLoaded', () => {
    try { readerController().installReaderController(window, ipcRenderer); } catch {}
  }, { once: true });
}

function isWebPage() {
  try {
    const proto = String(window.location.protocol || '').toLowerCase();
    return proto !== 'file:' && proto !== 'dexerion:';
  } catch {
    // If the protocol cannot be read, treat the page as untrusted.
    return true;
  }
}

// Main-process -> renderer events have their own allowlist. They are one-way
// notifications for first-party pages only; web pages keep the WEB_CHANNELS
// restriction above and cannot subscribe here.
const RENDERER_EVENTS = new Set([
  'dex:window-fullscreen', // BrowserWindow has entered or left OS fullscreen
  'dex:overlay-fullscreen-changed', // preview overlay button label/aria-pressed
]);

function refused(ch) {
  return new Error('Dexerion: "' + ch + '" is not available to this page.');
}

contextBridge.exposeInMainWorld('dexerion', {
  invoke: (ch, ...args) => {
    if (isWebPage() && !WEB_CHANNELS.has(ch)) return Promise.reject(refused(ch));
    return ipcRenderer.invoke(ch, ...args);
  },
  on: (ch, fn) => {
    if (isWebPage() && !WEB_CHANNELS.has(ch)) return;
    ipcRenderer.on(ch, (e, ...a) => fn(...a));
  },
  // Allowlisted, one-way renderer events. Kept separate from `on` so adding a
  // main->renderer notification never widens the web-page channel set.
  onRendererEvent: (ch, fn) => {
    if (isWebPage() || !RENDERER_EVENTS.has(ch)) return;
    ipcRenderer.on(ch, (e, ...a) => fn(...a));
  },
  // Namespaced future-AI capability API (deny-by-default, see permissions.js).
  ai: {
    request: (perm) => {
      if (isWebPage()) return Promise.reject(refused('dex:ai-request'));
      return ipcRenderer.invoke('dex:ai-request', perm);
    },
  },
});
