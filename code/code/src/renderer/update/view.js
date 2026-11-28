'use strict';
const el = id => document.getElementById(id);
const action = window.updatePrompt;
el('accept').onclick = () => action.accept();
el('cancel').onclick = () => action.dismiss();
document.addEventListener('keydown', event => { if (event.key === 'Escape') action.dismiss(); });
action.onState(({ phase, percent }) => {
  if (phase === 'download') {
    if (!el('accept').hidden) {
      el('heading').textContent = 'Downloading update';
      el('detail').textContent = 'Dexerion will check the installer before closing the browser.';
      el('status').textContent = 'Downloading the update. You may cancel before the browser closes.';
      el('accept').hidden = true;
      el('meter').hidden = false;
      el('cancel').textContent = 'Cancel download';
      el('cancel').focus();
    }
    const value = Math.round(Math.min(100, Math.max(0, Number(percent) || 0)));
    const meter = el('meter');
    el('progress').value = value;
    meter.style.setProperty('--dex-fraction', String(value / 100));
    meter.toggleAttribute('data-complete', value === 100);
    el('percent').textContent = value + '%';
  } else if (phase === 'error') {
    el('heading').textContent = 'Update interrupted';
    el('detail').textContent = 'Your installation hasn’t changed. You can try again in Settings → Auto Update.';
    el('status').textContent = 'The update could not be verified or downloaded.';
    el('cancel').textContent = 'Close';
    el('cancel').focus();
    el('meter').hidden = el('accept').hidden = true;
  }
});
