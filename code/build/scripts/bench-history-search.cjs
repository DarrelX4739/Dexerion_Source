'use strict';
// Run from code/build with the original browser.js path as argv[2].
const fs = require('node:fs');
const assert = require('node:assert/strict');
function extract(file) {
  const src = fs.readFileSync(file, 'utf8');
  const start = src.indexOf("  ipcMain.handle('dex:history',");
  const end = src.indexOf("  ipcMain.handle('dex:history-delete',", start);
  assert(start >= 0 && end > start);
  let handler;
  new Function('ipcMain', 'Aof', src.slice(start, end))({
    handle(name, fn) { assert.equal(name, 'dex:history'); handler = fn; }
  }, A => ({ A }));
  return handler;
}
module.exports = extract;
if (require.main === module) {
  const base = extract(process.argv[2]), same = extract(process.argv[2]);
  const candidate = extract(require.resolve('../../code/src/main/browser'));
  for (const size of [100, 1200, 2500]) {
    const account = { history: Array.from({length:size}, (_, i) => ({
      title: 'Reading list item ' + i, url: 'https://' + (i%4 ? 'daily' : 'other') + '.example.test/story/' + i, at:i
    })) };
    for (const [name, query, limit] of [
      ['broad', 'daily.example', 300], ['narrow', '/story/73', 300],
      ['miss', 'absent', 300], ['negative', 'daily.example', -3], ['string', 'daily.example', '17']
    ]) {
      const queries = Array.from({length:320}, (_, i) => i%2 ? query : query.toUpperCase());
      const expected = queries.map(q => base(account, q, limit));
      function run(fn) {
        const results = new Array(queries.length);
        const start = process.cpuUsage();
        for (let i=0; i<queries.length; i++) results[i] = fn(account, queries[i], limit);
        const {user, system} = process.cpuUsage(start);
        for (let i=0; i<results.length; i++) {
          assert.equal(results[i].length, expected[i].length);
          for (let j=0; j<expected[i].length; j++) assert.equal(results[i][j], expected[i][j]);
        }
        return (user+system)/queries.length;
      }
      for (let i=0; i<4; i++) for (const fn of [base,same,candidate]) run(fn);
      for (let i=0; i<20; i++) {
        for (const fn of i%4<2 ? [same,candidate] : [candidate,same]) {
          const times = i%2 ? [run(fn),run(base)].reverse() : [run(base),run(fn)];
          console.log(size, name, fn===same?'AA':'AB', i, ...times);
        }
      }
    }
  }
}
