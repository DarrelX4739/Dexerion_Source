'use strict';

// Build the two first-party preload entrypoints without assuming Node module
// resolution inside a sandboxed renderer. Module sources stay independently
// testable under Node; the generated region is checked in for direct Electron
// launches and is also checked before packaging.
const fs = require('node:fs');
const path = require('node:path');
const app = path.resolve(__dirname, '../../code');
const entry = path.join(app, 'preload.js');
const read = file => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
const begin = '// BEGIN GENERATED SANDBOX PRELOAD';
const end = '// END GENERATED SANDBOX PRELOAD';

function moduleBody(relative, links = {}) {
  const source = read(path.join(app, relative)).trimEnd();
  for (const request of Object.keys(links)) {
    if (!source.includes("require('" + request + "')")) throw Error(relative + ' no longer declares ' + request);
  }
  const body = source.replace(/\brequire\('([^']+)'\)/g, (_expression, request) => {
    if (!Object.hasOwn(links, request)) throw Error(relative + ' has an unbundled dependency: ' + request);
    return links[request];
  });
  if (/\brequire\s*\(/.test(body) || (body.match(/module\.exports = /g) || []).length !== 1) {
    throw Error(relative + ' changed its import/export shape');
  }
  return body.replace('module.exports = ', 'return ').split('\n').map(line => line ? '  ' + line : '').join('\n');
}
function factory(name, relative, links) {
  return 'function ' + name + '() {\n' + moduleBody(relative, links) + '\n}';
}
function bundledPreload(file) {
  const source = read(file);
  const start = source.indexOf(begin), stop = source.indexOf(end);
  if (start < 0 || stop <= start || source.lastIndexOf(begin) !== start || source.lastIndexOf(end) !== stop) {
    throw Error('Expected a single generated sandbox preload region');
  }
  const region = [
    begin + ' (code/build/scripts/vendor-preload.cjs)',
    "// Sandboxed Electron's require cannot load relative modules. The bundled",
    '// factories stay in this isolated world and are invoked only where needed.',
    factory('credentialFields', 'src/preload/credential-fields.js'),
    factory('credentialController', 'src/preload/credential-controller.js', { './credential-fields': 'credentialFields()' }),
    factory('readerPreferences', 'src/main/reader-appearance.js'),
    factory('readerController', 'src/preload/reader-controller.js', { '../main/reader-appearance': 'readerPreferences()' }),
    end,
  ].join('\n');
  return source.slice(0, start) + region + source.slice(stop + end.length);
}

if (require.main === module) {
  const expected = bundledPreload(entry);
  if (process.argv.includes('--check')) {
    if (read(entry) !== expected) {
      console.error('Sandbox preload is stale; run node code/build/scripts/vendor-preload.cjs');
      process.exitCode = 1;
    }
  } else fs.writeFileSync(entry, expected);
}
module.exports = { bundledPreload };
