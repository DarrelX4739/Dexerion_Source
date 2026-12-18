'use strict';

(() => {
  const $ = selector => document.querySelector(selector);
  const page = $('#page'), primary = $('#primary'), back = $('#back'), cancel = $('#cancel'), close = $('#close');
  const icon = {
    arrow: 'M1 6h10m-4-4 4 4-4 4',
    back: 'M11 6H1m4-4L1 6l4 4',
    up: 'M6 11V1M2 5l4-4 4 4',
    check: 'm1 6 3.5 3.5L11 3',
    folder: 'M1 3h4l2 2h6v7H1zm0 3h12',
    open: 'M1 11V4h4l2 2h6v5z'
  };
  const svg = name => `<svg aria-hidden="true" viewBox="0 0 ${name === 'folder' || name === 'open' ? '14 14' : '12 12'}"><path d="${icon[name]}"/></svg>`;
  let info, current, destination, folder, queued = false, errorMessage = '', readyWarning = '';

  let installPathRevision = 0;

  function element(tag, text) {
    const item = document.createElement(tag);
    if (text != null) item.textContent = text;
    return item;
  }

  function lead(title, description, into = page) {
    const heading = element('h1', title);
    heading.id = 'heading';
    heading.tabIndex = -1;
    const note = element('p', description);
    note.className = 'description';
    into.append(heading, note);
  }

  function stepLabel(text, into = page) {
    const item = element('p', text);
    item.className = 'stage-label';
    into.append(item);
  }

  function choose(label, type, checked, disabled = false) {
    const choice = element('label');
    choice.className = 'choice';
    const control = element('input');
    control.type = type;
    control.checked = checked;
    control.disabled = disabled;
    control.name = type === 'radio' ? 'scope' : 'launch';
    const indicator = element('span');
    indicator.className = 'indicator';
    indicator.setAttribute('aria-hidden', 'true');
    if (type === 'checkbox') indicator.innerHTML = svg('check');
    choice.append(control, indicator, element('span', label));
    return choice;
  }

  function action(label, glyph, handler) {
    const button = element('button');
    if (glyph) button.innerHTML = svg(glyph);
    button.append(document.createTextNode(label));
    button.addEventListener('click', handler);
    return button;
  }

  function status(text, parent = page) {
    const note = element('p', text);
    note.className = 'status';
    note.setAttribute('role', 'status');
    parent.append(note);
    return note;
  }

  function show(stage) {
    current = stage;
    document.body.dataset.stage = stage;
    page.replaceChildren();
    page.scrollTop = 0;
    back.hidden = !['options', 'browse', 'error'].includes(stage);
    cancel.hidden = ['installing', 'ready'].includes(stage);
    primary.hidden = stage === 'installing';
    primary.disabled = false;
    close.disabled = stage === 'installing';
    $('#action-icon').setAttribute('d', icon[stage === 'ready' ? 'check' : stage === 'error' ? 'back' : 'arrow']);
    $('#action-label').textContent = { welcome: 'Continue', options: 'Install', browse: 'Use this folder',
      ready: 'Finish', error: 'Back to options', installing: '' }[stage];
    switch (stage) {
      case 'welcome': {
        const lockup = element('div');
        lockup.className = 'lockup';
        const mark = element('img');
        mark.className = 'hero-logo';
        mark.alt = 'Dexerion logo';
        mark.src = 'logo.png';
        const intro = element('div');
        stepLabel('Step 1 of 2  ·  Welcome', intro);
        lead('Install Dexerion', info.preview
          ? 'Walk through Setup without installing Dexerion or changing this computer.'
          : 'A focused desktop browser for your tabs, tasks and projects.', intro);
        const note = element('p', info.preview
          ? 'Preview only. You can try the same steps without changing your apps or files.'
          : 'Next, review the install folder. Setup keeps your existing Dexerion profile.');
        note.className = 'install-note';
        intro.append(note);
        lockup.append(mark, intro);
        page.append(lockup);
        primary.focus();
        break;
      }
      case 'options': {
        stepLabel('Step 2 of 2  ·  Review');
        lead('Install options', 'Review the folder below. Installation starts only when you choose Install.');
        const scope = element('p', 'For your account only · No administrator approval needed');
        scope.className = 'install-scope';
        const label = element('label', 'Installation folder');
        label.htmlFor = 'install-path';
        label.className = 'path-label';
        const slot = element('div');
        slot.className = 'path-slot';
        const input = element('input');
        input.id = 'install-path';
        input.autocomplete = 'off';
        input.spellcheck = false;
        input.value = destination;
        input.addEventListener('input', () => { installPathRevision++; });
        const browse = action('Browse', 'folder', async () => {
          if (queued) return;
          const request = captureInstallPath(input);
          const next = await runBrowse(request.path);
          if (!request.isCurrent()) return;
          destination = request.path;
          if (!next.error) { folder = next; show('browse'); }
          else $('#path-status').textContent = next.error;
        });
        browse.id = 'browse-button';
        slot.append(input, browse);
        page.append(scope, label, slot);
        status('').id = 'path-status';
        primary.focus();
        break;
      }
      case 'browse': {
        lead('Choose a folder', 'Open a folder, go up a level, or enter a path in Install options.');
        const bar = element('div');
        bar.className = 'browse-bar';
        const label = element('span', folder.current);
        label.className = 'current-folder';
        const up = action('Up one level', 'up', () => enter(folder.parent));
        up.disabled = !folder.parent;
        bar.append(label, up);
        const list = element('div');
        list.className = 'folders';
        list.setAttribute('aria-label', 'Folders');
        list.setAttribute('role', 'group');
        if (!folder.folders.length) {
          const note = status('No folders to show.', list);
          note.classList.add('empty');
        }
        folder.folders.forEach(child => {
          const button = action('', 'open', () => enter(child.path));
          button.append(element('span', child.name));
          list.append(button);
        });
        page.append(bar, list);
        status('').id = 'folder-status';
        (up.disabled ? primary : up).focus();
        break;
      }
      case 'installing': {
        stepLabel(info.updating ? 'Update in progress' : 'Setup in progress');
        lead(info.updating ? 'Updating Dexerion' : 'Installing Dexerion', info.updating
          ? 'Keep this window open. Your browser will reopen automatically.' : 'Keep this window open until Setup finishes.');
        const meter = element('div');
        meter.className = 'dex-meter';
        const track = element('div');
        track.className = 'dex-meter-track';
        const indicator = element('progress');
        indicator.className = 'dex-meter-bar';
        indicator.max = 100;
        indicator.value = 0;
        indicator.setAttribute('aria-label', info.updating ? 'Update stages completed' : 'Installation stages completed');
        const runner = element('span');
        runner.className = 'dex-meter-runner';
        runner.setAttribute('aria-hidden', 'true');
        const sprite = element('span');
        sprite.className = 'dex-meter-sprite';
        runner.append(sprite);
        track.append(indicator, runner);
        const label = element('span', '0%');
        label.className = 'dex-meter-label';
        label.setAttribute('aria-hidden', 'true');
        meter.append(track, label);
        page.append(meter);
        $('#heading').focus();
        break;
      }
      case 'ready':
        stepLabel('Complete');
        lead(info.preview ? 'Preview complete' : 'Dexerion is installed', info.preview
          ? 'Nothing was installed or changed on this computer.'
          : readyWarning
            ? 'Leave “Launch Dexerion” selected, then choose Finish to try opening it.'
            : 'Finish to open Dexerion now, or find it later in your applications menu.');
        page.append(choose('Launch Dexerion', 'checkbox', !info.preview, info.preview));
        status(readyWarning).id = 'ready-status';
        primary.focus();
        break;
      case 'error':
        stepLabel(info?.updating ? 'Update not completed' : 'Setup not completed');
        if (info?.updating) {
          back.hidden = true;
          $('#action-label').textContent = 'Close';
        }
        lead(info?.updating ? 'Dexerion could not finish the update' : 'Installation could not be verified', errorMessage);
        primary.focus();
        break;
    }
  }

  function captureInstallPath(input) {
    const path = input.value, revision = installPathRevision;
    return { path, isCurrent: () => current === 'options' && $('#install-path') === input &&
      installPathRevision === revision && input.value === path };
  }

  async function runBrowse(path) {
    queued = true;
    document.body.setAttribute('aria-busy', 'true');
    try { return await window.setup.browse(path); }
    catch { return { error: 'Setup could not list this folder.' }; }
    finally { queued = false; document.body.removeAttribute('aria-busy'); }
  }

  async function enter(path) {
    if (!path || queued) return;
    const next = await runBrowse(path);
    if (next.error) $('#folder-status').textContent = next.error;
    else { folder = next; show('browse'); }
  }

  async function proceed() {
    if (queued) return;
    switch (current) {
      case 'welcome':
        show('options'); return;
      case 'browse':
        destination = folder.current;
        show('options'); return;
      case 'error':
        if (info?.updating) { await window.setup.close(); return; }
        show('options'); return;
      case 'options': {
        const input = $('#install-path');
        const request = captureInstallPath(input), entered = request.path;
        queued = true;
        document.body.setAttribute('aria-busy', 'true');
        try {
          const target = await window.setup.target(entered);
          if (!request.isCurrent()) return;
          if (target.error) { $('#path-status').textContent = target.error; return; }
          destination = target.target;
          if (destination !== entered) {
            input.value = destination;
            $('#path-status').textContent = 'Dexerion will use the app folder shown above. Select Install again to confirm.';
            return;
          }
          show('installing');
          const result = await window.setup.install(destination);
          if (result.error) { errorMessage = result.error; show('error'); }
          else { readyWarning = result.warning; show('ready'); }
        } catch {
          if (current === 'options' && !request.isCurrent()) return;
          errorMessage = 'Setup could not complete the installation. Return to Install options and try again.';
          show('error');
        } finally {
          queued = false;
          document.body.removeAttribute('aria-busy');
        }
        return;
      }
      case 'ready': {
        queued = true;
        const launch = $('input[name="launch"]');
        const requestedLaunch = launch.checked && !launch.disabled;
        try {
          const result = await window.setup.finish(requestedLaunch);
          if (result.error) {
            $('#ready-status').textContent = result.error;
            launch.checked = false;
          }
        } catch {
          // A lost Finish response cannot tell us whether the app already started.
          const notice = requestedLaunch
            ? 'Setup could not confirm that Dexerion opened. Check for its window before opening it manually.'
            : 'Setup could not confirm Finish. You can close this window.';
          $('#ready-status').textContent = [notice, readyWarning].filter(Boolean).join(' ');
          launch.checked = false;
          launch.disabled = true;
        } finally { queued = false; }
        return;
      }
    }
  }

  primary.addEventListener('click', proceed);
  back.addEventListener('click', () => {
    if (queued) return;
    if (current === 'options') { destination = $('#install-path').value; show('welcome'); }
    else show('options');
  });
  [cancel, close].forEach(button => button.addEventListener('click', () => window.setup.close()));
  $('#minimize').addEventListener('click', () => window.setup.minimize());
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && current !== 'installing' && !queued) window.setup.close();
    if (event.key === 'Enter' && !primary.hidden && event.target?.id === 'install-path') {
      event.preventDefault();
      proceed();
    }
  });

  window.setup.onProgress(value => {
    if (current !== 'installing' || ![25, 50, 75, 100].includes(value)) return;
    const meter = $('.dex-meter');
    $('.dex-meter-bar').value = value;
    $('.dex-meter-label').textContent = value + '%';
    meter.style.setProperty('--dex-fraction', String(value / 100));
    meter.toggleAttribute('data-complete', value === 100);
  });

  window.setup.info().then(async result => {
    info = result;
    destination = info.defaultPath;
    $('#preview').hidden = !info.preview;
    if (info.updating) {
      document.title = 'Dexerion Update';
      $('.title').textContent = 'Update';
      show('installing');
      try {
        const result = await window.setup.install(destination);
        if (result.error) throw Error(result.error);
        const restart = await window.setup.finish(true);
        if (restart.error) throw Error(restart.error);
      } catch (error) {
        errorMessage = error.message || 'The update could not finish.';
        show('error');
      }
    } else show('welcome');
  }).catch(() => {
    errorMessage = 'Setup could not start. Close this window and try again.';
    show('error');
    primary.hidden = true;
    back.hidden = true;
  });
})();
