'use strict';

// New Tab can request icons for an imported library all at once. Keep four
// background workers and leave a fifth slot available for explicit stars.
function createBookmarkIconQueue() {
  const active = new Set();
  const background = new Map();
  const priority = new Map();
  let backgroundActive = 0;
  function pump() {
    for (;;) {
      const jobs = priority.size ? priority : backgroundActive < 4 ? background : null;
      const entry = jobs?.entries().next().value;
      if (!entry || active.size >= 5) return;
      const [key, job] = entry;
      jobs.delete(key);
      active.add(key);
      if (!job.urgent) backgroundActive++;
      const urgent = job.urgent;
      Promise.resolve().then(job.run).catch(() => {}).finally(() => {
        active.delete(key);
        if (!urgent) backgroundActive--;
        pump();
      });
    }
  }

  return function enqueue(key, run, urgent = false) {
    if (active.has(key) || priority.has(key)) return false;
    if (background.has(key)) {
      if (!urgent) return false;
      background.delete(key);
    }
    (urgent ? priority : background).set(key, { run, urgent });
    pump();
    return true;
  };
}

module.exports = { createBookmarkIconQueue };
