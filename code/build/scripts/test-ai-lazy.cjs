'use strict';

const { test } = require('node:test');
const { execFileSync } = require('node:child_process');
const path = require('node:path');

// A fresh process per mode avoids cache pollution from other AI tests.
function probe() {
  const assert = require('node:assert/strict');
  const Module = require('node:module');
  const load = Module._load;
  Module._load = function (id, ...args) {
    return id === 'electron' ? {} : load.call(this, id, ...args);
  };

  const eager = process.env.DEX_EAGER_AI === '1';
  const loaded = name => Boolean(require.cache[require.resolve('./' + name)]);
  const artifactModules = ['ai-artifacts', 'ai-site-quality'];
  const siteModules = ['site-interactivity', 'site-research-assets', 'ai-search-read', 'ai-search-rank'];
  require('./browser');
  const ai = require('./ai');
  ai.createAi({ profile: { dir: process.cwd() } });
  for (const name of [...artifactModules, ...siteModules]) assert.equal(loaded(name), eager, name);

  const { parseArtifactBlock, normalizeArtifact } = ai;
  for (const name of artifactModules) assert.ok(loaded(name), name);
  for (const name of siteModules) assert.equal(loaded(name), eager, name);
  const artifacts = require('./ai-artifacts');
  assert.equal(parseArtifactBlock, artifacts.parseArtifactBlock);
  assert.equal(normalizeArtifact, artifacts.normalizeArtifact);

  const { lazyModule } = require('./ai-lazy');
  const assets = lazyModule('./site-research-assets');
  assert.equal(assets.inlineSiteAssets, require('./site-research-assets').inlineSiteAssets);
  assert.ok(loaded('ai-search-read') && loaded('ai-search-rank'));
  const checks = lazyModule('./site-interactivity');
  assert.equal(checks.analyze, require('./site-interactivity').analyze);
}

for (const eager of ['0', '1']) {
  test('AI startup and first-use exports with DEX_EAGER_AI=' + eager, () => {
    execFileSync(process.execPath, ['-e', '(' + probe.toString() + ')()'], {
      cwd: path.resolve(__dirname, '../../code/src/main'),
      env: { ...process.env, DEX_EAGER_AI: eager, NODE_PATH: path.resolve(__dirname, '../node_modules') },
    });
  });
}
