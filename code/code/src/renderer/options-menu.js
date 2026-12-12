'use strict';
const params = new URLSearchParams(location.search);
const zoom = params.get('uiZoom');
if (zoom !== null && /^(?:[0-9]|10)$/.test(zoom)) document.documentElement.dataset.uiZoom = zoom;
window.dexOptions?.onZoom?.(level => { document.documentElement.dataset.uiZoom = String(level); });
document.documentElement.dataset.theme = params.get('theme') === 'light' ? 'light' : 'dark';
const accent = params.get('accent') || '';
if (/^#[\da-f]{6}$/i.test(accent)) document.documentElement.style.setProperty('--accent', accent);
const skin = params.get('skin') || '';
if (/^[a-z0-9-]+$/.test(skin) && skin !== 'dexerion') {
  document.documentElement.dataset.skin = skin;
  const stylesheet = document.createElement('link');
  stylesheet.rel = 'stylesheet';
  stylesheet.href = 'skins/' + skin + '.css';
  document.head.appendChild(stylesheet);
}
const initialGraphicsChoice = params.get('graphicsMode');
const initialGraphicsActive = params.get('graphicsActive');
const hasGraphics = graphicsModes.includes(initialGraphicsChoice) && graphicsModes.includes(initialGraphicsActive);
let graphicsOpen = false, items = [];
function select(item) {
  for (const button of items) button.tabIndex = button === item ? 0 : -1;
  item.focus();
  item.scrollIntoView({ block: 'nearest' });
}
function render() {
  document.body.innerHTML = graphicsOpen
    ? graphicsMenuMarkup({ chosen: initialGraphicsChoice, active: initialGraphicsActive })
    : optionsMenuMarkup;
  if (!graphicsOpen) {
    document.getElementById('dmenu-acc').textContent = params.get('account') || 'Account';
    const release = params.get('release') || '';
    if (/^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/.test(release)) {
      document.getElementById('menu-release').textContent = 'Dexerion S' + release;
    }
    if (!hasGraphics) document.getElementById('graphics-entry').remove();
    else {
      document.getElementById('graphics-summary').textContent = initialGraphicsChoice === initialGraphicsActive
        ? graphicsLabels[initialGraphicsActive] : 'Restart to apply';
    }
  }
  items = [...document.getElementById('dmenu').querySelectorAll('[data-m]')];
  items[0].tabIndex = 0;
  for (const item of items) {
    item.addEventListener('focus', () => {
      for (const button of items) button.tabIndex = button === item ? 0 : -1;
    });
    item.addEventListener('click', () => {
      if (item.dataset.m === 'graphics' || item.dataset.m === 'graphics-back') {
        switchGraphics(item.dataset.m === 'graphics');
      } else window.dexOptions.choose(item.dataset.m);
    });
  }
}
function switchGraphics(open) {
  if (!hasGraphics || open === graphicsOpen) return;
  graphicsOpen = open;
  render();
  select(items.find(item => item.dataset.m === (open ? 'graphics-' + initialGraphicsChoice : 'graphics')) || items[0]);
}
document.addEventListener('keydown', e => {
  const index = items.indexOf(document.activeElement);
  if (e.key === 'Escape' || e.key === 'Tab') {
    e.preventDefault();
    if (graphicsOpen && e.key === 'Escape') switchGraphics(false);
    else window.dexOptions.choose(null);
  } else if ((graphicsOpen && e.key === 'ArrowLeft') || (e.key === 'ArrowRight' && items[index]?.dataset.m === 'graphics')) {
    e.preventDefault();
    switchGraphics(!graphicsOpen);
  } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    select(items[index < 0 ? (e.key === 'ArrowDown' ? 0 : items.length - 1) :
      (index + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]);
  } else if (e.key === 'Home' || e.key === 'End') {
    e.preventDefault();
    select(items[e.key === 'Home' ? 0 : items.length - 1]);
  }
});
render();
if (params.get('keyboard') === '1') select(items[0]);
