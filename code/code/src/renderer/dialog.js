'use strict';

const byId = id => document.getElementById(id);

window.browserDialog.receive(data => {
  const root = document.documentElement;
  root.dataset.theme = data.theme === 'light' ? 'light' : 'dark';
  if (data.accent) root.style.setProperty('--accent', data.accent);
  if (data.fontSize) root.dataset.textSize = data.fontSize;
  if (Number.isInteger(data.uiZoom)) root.dataset.uiZoom = String(data.uiZoom);
  byId('title').textContent = data.title;
  byId('message').textContent = data.message;
  byId('detail').hidden = !data.detail;
  byId('detail').textContent = data.detail || '';
  if (data.detail) document.querySelector('main').setAttribute('aria-describedby', 'detail');
  const choose = index => window.browserDialog.choose(index);
  byId('close').onclick = () => choose(data.cancelId);
  const buttons = data.buttons.map((label, index) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.onclick = () => choose(index);
    if (index === data.defaultId) button.classList.add('primary');
    if (data.type === 'danger' && index !== data.cancelId) button.classList.add('danger');
    byId('actions').append(button);
    return button;
  });
  buttons[data.defaultId].focus({ preventScroll: true });
  document.addEventListener('keydown', event => {
    // A held Enter can cross from the opener into this window after Cancel
    // receives focus. Leave a fresh key and normal button activation intact.
    if (event.key === 'Enter' && event.repeat) {
      event.preventDefault();
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      choose(data.cancelId);
    }
  });
});
