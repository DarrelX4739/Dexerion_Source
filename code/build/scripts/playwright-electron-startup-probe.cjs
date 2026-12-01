'use strict';

// Opt-in CI fixture for the locked Playwright 1.65.0 server bundle. Add
// boundary markers in memory only. No changes to the app or installed files.
const Module = require('node:module');
const { readFileSync } = require('node:fs');
const path = require('node:path');

const points = [
  ['const browser = await progress2.race(CRBrowser.connect(this.attribution.playwright, chromeTransport, browserOptions));',
    'chromium:initialize:begin', 'chromium:initialize:ok'],
  ['await session.send("Target.getTargetInfo");', 'chromium:target-barrier:begin', 'chromium:target-barrier:ok'],
  ['await browser._waitForAllPagesToBeInitialized();', 'chromium:initial-pages:begin', 'chromium:initial-pages:ok'],
  ['await progress2.race(app.initialize());', 'node:initialize:begin', 'node:initialize:ok'],
  ['await this._nodeSession.send("Runtime.enable", {});', 'node:runtime-enable:begin', 'node:runtime-enable:ok'],
  ['await this._nodeSession.send("Runtime.evaluate", { expression: "__playwright_run()" });',
    'node:playwright-run:begin', 'node:playwright-run:ok'],
];
const marker = staticName => 'process.stderr.write(' + JSON.stringify('[startup-boundary] ' + staticName + '\n') + ');';

function instrument(source) {
  if (!points.every(([anchor]) => source.indexOf(anchor) >= 0 && source.indexOf(anchor) === source.lastIndexOf(anchor))) return null;
  for (const [anchor, begin, end] of points) source = source.replace(anchor, marker(begin) + anchor + marker(end));
  return source;
}

function install() {
  // Resolve relative to Playwright's package so hoisted and nested installs
  // both identify the same locked module that @playwright/test uses.
  const fromTests = Module.createRequire(require.resolve('@playwright/test/package.json'));
  const fromPlaywright = Module.createRequire(fromTests.resolve('playwright/package.json'));
  const corePackage = fromPlaywright.resolve('playwright-core/package.json');
  if (JSON.parse(readFileSync(corePackage, 'utf8')).version !== '1.65.0') {
    process.stderr.write('[startup-boundary] probe-unavailable\n');
    return;
  }
  const core = path.join(path.dirname(corePackage), 'lib', 'coreBundle.js');
  const original = Module._extensions['.js'];
  Module._extensions['.js'] = function (module, filename) {
    if (filename !== core) return original(module, filename);
    Module._extensions['.js'] = original;
    const next = instrument(readFileSync(filename, 'utf8'));
    if (next === null) {
      process.stderr.write('[startup-boundary] probe-unavailable\n');
      return original(module, filename);
    }
    process.stderr.write('[startup-boundary] probe-active\n');
    return module._compile(next, filename);
  };
}

if (process.env.DEX_E2E_STARTUP_DETAIL === '1') install();
module.exports = { instrument };
