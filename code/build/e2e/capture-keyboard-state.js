'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

// Read real compositor pixels, not another DOM readiness assertion. Capture
// only when the frame agrees with the expected DOM on both sides of the call.
async function captureKeyboardState(run, info, { url, name, snapshot, accept, absentTitle }) {
  if (process.env.DEX_E2E_DESKTOP_PIXELS !== '1') return null;
  const read = source => run.app.evaluate(({ webContents }, [url, source]) =>
    webContents.getAllWebContents().find(wc => wc.getURL() === url).executeJavaScript(source), [url, source]);
  const deadline = Date.now() + 4500;
  let why = 'no frame matched the asserted keyboard state';
  do {
    await read(`Promise.race([
      new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      new Promise(resolve => setTimeout(resolve, 200))
    ])`);
    const before = await read(snapshot);
    if (!accept(before)) { why = 'DOM changed before capture'; continue; }
    const evidence = await run.app.evaluate(async ({ webContents }, { url, probe, absentTitle }) => {
      const wc = webContents.getAllWebContents().find(wc => wc.getURL() === url);
      let timer;
      const image = await Promise.race([
        wc.capturePage(),
        new Promise(resolve => { timer = setTimeout(resolve, 1800); }),
      ]).finally(() => clearTimeout(timer));
      if (!image) return { why: 'compositor capture timed out', unsupported: true };
      const { width, height } = image.getSize();
      const bitmap = image.toBitmap();
      if (!width || !height || bitmap.length !== width * height * 4) return { why: 'unsupported capture scale' };
      const sx = width / probe.viewport[0], sy = height / probe.viewport[1];
      const pixel = (x, y) => {
        const i = (Math.round(y * sy) * width + Math.round(x * sx)) * 4;
        return [bitmap[i + 2], bitmap[i + 1], bitmap[i]];
      };
      const within = (x, y) => x >= 0 && y >= 0 &&
        Math.round(x * sx) < width && Math.round(y * sy) < height;
      const distance = (a, b) => Math.max(...a.map((value, i) => Math.abs(value - b[i])));
      const { left, right, top, width: ringWidth, offset, rgba } = probe.ring;
      const y = top - offset - ringWidth / 2;
      let ringMatches = 0;
      for (const fraction of [.3, .4, .5, .6, .7]) {
        const x = left + (right - left) * fraction;
        const outside = top - offset - ringWidth - 2;
        if (!within(x, y) || !within(x, outside)) continue;
        const bg = pixel(x, outside);
        const expected = bg.map((value, i) => value + (rgba[i] - value) * rgba[3] / 255);
        if (distance(bg, expected) >= 18 && distance(pixel(x, y), expected) <= 18) ringMatches++;
      }
      if (ringMatches < 3) return { why: 'focus outline not visible in the captured frame' };

      const titleHasInk = box => {
        if (!box || !within(box.left, box.top) || !within(box.right + 4, box.bottom)) return null;
        let ink = 0;
        for (let y = Math.ceil(box.top); y < box.bottom; y++) {
          const background = pixel(box.right + 4, y);
          for (let x = Math.ceil(box.left); x < box.right; x++) {
            if (distance(pixel(x, y), background) >= 50) ink++;
          }
        }
        return ink >= 8;
      };
      if (!probe.titles.every(box => titleHasInk(box) === true)) return { why: 'expected row title ink missing' };
      if (absentTitle && titleHasInk(absentTitle) !== false) return { why: 'deleted row still visible or outside capture' };
      return { png: image.toPNG().toString('base64') };
    }, { url, probe: before, absentTitle }).catch(error => {
      if (process.platform === 'linux' && String(error).includes('UnknownVizError')) return { why: 'Linux child compositor capture unavailable', unsupported: true };
      throw error;
    });
    why = evidence.why || 'DOM changed while capturing';
    if (evidence.png) {
      const after = await read(snapshot);
      if (accept(after) && JSON.stringify(before) === JSON.stringify(after)) {
        const output = info.outputPath(name + '.png');
        fs.mkdirSync(path.dirname(output), { recursive: true });
        fs.writeFileSync(output, Buffer.from(evidence.png, 'base64'));
        return before;
      }
    }
    if (evidence.unsupported) break;
    await delay(125);
  } while (Date.now() < deadline);
  info.annotations.push({ type: 'appearance-unverified', description: `${name}: ${why}; native keyboard assertions checked separately.` });
  console.warn(`[appearance-unverified] ${name}: ${why}`);
  return null;
}

const keyboardPixelProbe = `(rows, titleSelector, data) => {
  const active = document.activeElement;
  const rect = active.getBoundingClientRect(), style = getComputedStyle(active);
  const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently:true });
  ctx.fillStyle = style.outlineColor;
  ctx.fillRect(0,0,1,1);
  const titles = rows.map(row => {
    const range = document.createRange();
    range.selectNodeContents(row.querySelector(titleSelector));
    const { left, top, right, bottom } = range.getBoundingClientRect();
    return { left, top, right, bottom };
  });
  return {
    ...data, titles, viewport:[innerWidth, innerHeight],
    ring:{left:rect.left,right:rect.right,top:rect.top,width:parseFloat(style.outlineWidth),
      offset:parseFloat(style.outlineOffset),rgba:Array.from(ctx.getImageData(0,0,1,1).data)}
  };
}`;

module.exports = { captureKeyboardState, keyboardPixelProbe };
