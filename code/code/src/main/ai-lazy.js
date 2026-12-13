'use strict';

// These helpers resolve sibling modules in src/main only. Use lazyModule
// for property access, not enumeration or passing the module object through.
// DEX_EAGER_AI=1 keeps the eager startup path available for comparison.
const EAGER_AI = process.env.DEX_EAGER_AI === '1';
const lazyModule = (name) => {
  if (EAGER_AI) return require(name);
  let mod = null;
  return new Proxy({}, {
    get: (_t, prop) => { if (!mod) mod = require(name); return mod[prop]; },
    has: (_t, prop) => { if (!mod) mod = require(name); return prop in mod; },
  });
};
// Same seam for a single function export (the call sites keep the bare name).
const lazyFn = (name, prop) => {
  if (EAGER_AI) return require(name)[prop];
  let fn = null;
  return (...args) => {
    if (!fn) fn = require(name)[prop];
    return fn(...args);
  };
};

module.exports = { lazyModule, lazyFn };
