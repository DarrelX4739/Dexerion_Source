'use strict';

// Use the isolated preload world, never a page-defined helper. Only a boolean
// is returned to main. Document generation is invalidated even on same-URL
// reloads; destination/origin strings are not document identities.
const WORLD = 999;
const CHECK = 'typeof globalThis.__dexerionSafeToDiscard === "function" && globalThis.__dexerionSafeToDiscard() === true';

// Bound a production sweep regardless of open-tab count. A timed-out batch may
// finish one per-probe timeout beyond the admission deadline; never start new
// work after it. The same budget may be consumed by several pressure groups.
function createProbeBudget({ max = 12, workers = 4, windowMs = 1500, now = Date.now } = {}) {
  let remaining = max;
  const deadline = now() + windowMs;
  const available = () => remaining > 0 && now() < deadline;
  async function run(items, visit) {
    let next = 0;
    async function work() {
      while (next < items.length && available()) {
        const item = items[next++]; remaining--;
        await visit(item);
      }
    }
    await Promise.all(Array.from({ length: Math.min(workers, remaining, items.length) }, work));
  }
  return { available, run };
}

function createSleepGuard(timeoutMs = 750) {
  // A timeout cannot cancel Chromium's evaluator. Keep at most one unresolved
  // query per view, and at most four concurrently awaited probes across sweeps.
  const pending = new WeakSet();
  let waiting = 0;
  const epochs = new WeakMap();
  function invalidate(wc) { epochs.set(wc, (epochs.get(wc) || 0) + 1); }
  function watch(wc) {
    for (const event of ['did-start-navigation', 'did-frame-navigate', 'before-input-event']) {
      wc.on(event, () => invalidate(wc));
    }
  }
  async function discardIfSafe(wc, eligible, discard) {
    const epoch = epochs.get(wc);
    const ready = () => epochs.get(wc) === epoch && eligible() && !wc.isDestroyed() &&
      !wc.isLoadingMainFrame() && wc.mainFrame.framesInSubtree.length === 1;
    let timer, admitted = false;
    try {
      if (waiting >= 4 || pending.has(wc) || !ready()) return false;
      waiting++; admitted = true;
      const frame = wc.mainFrame;
      const probe = wc.executeJavaScriptInIsolatedWorld(WORLD, [{ code: CHECK }]);
      pending.add(wc);
      const clear = await Promise.race([
        Promise.resolve(probe).finally(() => pending.delete(wc)),
        new Promise(resolve => { timer = setTimeout(() => resolve(false), timeoutMs); }),
      ]);
      if (clear !== true || !ready() || wc.mainFrame !== frame) return false;
      discard(); // same main-process turn as the final validation
      return true;
    } catch { return false; }
    finally { clearTimeout(timer); if (admitted) waiting--; }
  }
  return { invalidate, watch, discardIfSafe };
}

module.exports = { createProbeBudget, createSleepGuard };
