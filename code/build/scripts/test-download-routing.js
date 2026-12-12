'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  extensionRule, storedRule, routedDirectory, nativeDirectory, safeDownloadName, uniqueSavePath, sameSavePath,
  stageRoutedPdf, discardStagedPdf, publishStagedPdf,
} = require('../../code/src/main/download-routing');

test('download rules accept one case-insensitive terminal extension and no path or wildcard', () => {
  assert.equal(extensionRule(' .PDF '), 'pdf');
  for (const value of ['*', '*.pdf', 'pdf,txt', 'pdf.exe', '../pdf', 'p df', 'pdf\0', 2, {}]) assert.equal(extensionRule(value), null);
  const folder = path.join(os.tmpdir(), 'rule-folder');
  assert.deepEqual(storedRule({ extension: 'PDF', folder }), { extension: 'pdf', folder });
  assert.equal(storedRule({ extension: 'pdf', folder: 'relative' }), null);
  assert.equal(storedRule({ extension: 'pdf', folder, host: 'example.test' }), null);
  assert.equal(nativeDirectory('relative'), null);
});

test('approved download directories must still exist and resolve to the same location', t => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'dex-download-unit-'));
  t.after(() => fs.rmSync(parent, { force: true, recursive: true }));
  const folder = path.join(parent, 'chosen');
  fs.mkdirSync(folder);
  const rule = { extension: 'pdf', folder: nativeDirectory(folder) };
  assert.equal(routedDirectory(rule, 'reader.PDF'), rule.folder);
  assert.equal(routedDirectory(rule, 'reader.pdf.exe'), null);
  assert.equal(routedDirectory(rule, 'no-extension'), null);
  fs.rmdirSync(folder);
  assert.equal(routedDirectory(rule, 'reader.PDF'), null);
  const other = path.join(parent, 'elsewhere');
  fs.mkdirSync(other);
  fs.symlinkSync(other, folder, process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(routedDirectory(rule, 'reader.PDF'), null);
});

test('safe save paths strip path pieces and avoid files, links, and active downloads', t => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'dex-download-unit-'));
  t.after(() => fs.rmSync(parent, { force: true, recursive: true }));
  assert.equal(safeDownloadName('C:\\web\\..\\report.pdf'), 'report.pdf');
  assert.equal(safeDownloadName('../../report.pdf'), 'report.pdf');
  assert.equal(safeDownloadName('report.pdf:stream'), 'report.pdf_stream');
  assert.equal(safeDownloadName('Con.txt'), '_Con.txt');
  assert.equal(safeDownloadName('..'), 'download');
  fs.writeFileSync(path.join(parent, 'report.pdf'), 'original');
  const running = [path.join(parent, process.platform === 'win32' ? 'report (1).PDF' : 'report (1).pdf')];
  assert.equal(uniqueSavePath(parent, 'report.pdf', running), path.join(parent, 'report (2).pdf'));
  if (process.platform !== 'win32') {
    fs.symlinkSync(path.join(parent, 'missing.pdf'), path.join(parent, 'report (2).pdf'));
    assert.equal(uniqueSavePath(parent, 'report.pdf', running), path.join(parent, 'report (3).pdf'));
    assert.equal(fs.existsSync(path.join(parent, 'missing.pdf')), false);
  }
});

test('download reservations follow a renamed directory alias without reusing an old record name', t => {
  const parent=fs.mkdtempSync(path.join(os.tmpdir(),'dex-download-alias-'));
  t.after(()=>fs.rmSync(parent,{recursive:true,force:true}));
  const target=path.join(parent,'Downloads'), alias=path.join(parent,'Older downloads');
  fs.mkdirSync(target);
  fs.symlinkSync(target,alias,process.platform==='win32'?'junction':'dir');
  const name='shared.pdf', slot=path.join(target,name), old=path.join(alias,name);
  assert.equal(sameSavePath(old,slot),true);
  assert.equal(sameSavePath(old,path.join(target,'other.pdf')),false);
  assert.equal(sameSavePath(null,slot),false);
  assert.equal(uniqueSavePath(target,name,[old]),path.join(target,'shared (1).pdf'));
  assert.equal(uniqueSavePath(alias,name,[slot]),path.join(alias,'shared (1).pdf'));
});

test('long ASCII download names retain the extension used for folder routing', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dex-long-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const folder = nativeDirectory(root);
  const filename = safeDownloadName('a'.repeat(185) + '.PDF');
  assert.equal(filename, 'a'.repeat(176) + '.PDF');
  assert.equal(routedDirectory({ extension: 'pdf', folder }, filename), folder);
  assert.equal(safeDownloadName('ordinary.PDF'), 'ordinary.PDF');
});

test('long Unicode names and numbered copies fit the byte budget without splitting code points', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dex-long-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const ext = '.pdf';
  const name = safeDownloadName('漢'.repeat(83) + ext);
  const stem = name.slice(0, -ext.length);
  assert.equal(name, '漢'.repeat(81) + ext);
  assert.equal(safeDownloadName('漢'.repeat(90) + ext), name);
  assert.equal(safeDownloadName('😀'.repeat(90) + ext), '😀'.repeat(61) + ext);
  assert.equal(safeDownloadName('con.' + 'x'.repeat(250)).startsWith('_con.'), true);
  const first = uniqueSavePath(root, name, []);
  fs.writeFileSync(first, 'first', { flag: 'wx' });
  const second = uniqueSavePath(root, name, []);
  assert.equal(path.basename(second), stem + ' (1)' + ext);
  fs.writeFileSync(second, 'second', { flag: 'wx' });
  const running = Array.from({ length: 998 }, (_, i) => path.join(root, `${stem} (${i + 2})${ext}`));
  const last = uniqueSavePath(root, name, running);
  assert.equal(path.basename(last), stem + ' (1000)' + ext);
  assert.ok(Buffer.byteLength(path.basename(last)) <= 255);
  fs.writeFileSync(last, 'last', { flag: 'wx' });
  assert.equal(uniqueSavePath(root, name, running), null);
  assert.equal(fs.readFileSync(first, 'utf8'), 'first');
});

test('Windows long routed PDF publication preserves the file streams and an occupied destination', {
  skip: process.platform !== 'win32',
}, t => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'dex-pdf-stage-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const folder = path.join(root, 'd'.repeat(80));
  fs.mkdirSync(folder);
  const name = 'a'.repeat(176) + '.PDF';
  const target = path.join(folder, name);
  const stage = stageRoutedPdf(target);
  assert.ok(stage);
  assert.ok(stage.file.length < 260);
  assert.equal(path.dirname(stage.directory), folder);
  assert.equal(stageRoutedPdf(path.join(folder, 'short.pdf')), null);
  fs.writeFileSync(target, 'original');
  fs.writeFileSync(stage.file, 'finished');
  fs.writeFileSync(stage.file + ':Zone.Identifier', '[ZoneTransfer]\r\nZoneId=3');
  const final = publishStagedPdf(stage, target, name, [], 8);
  assert.equal(final, path.join(folder, 'a'.repeat(176) + ' (1).PDF'));
  discardStagedPdf(stage);
  assert.equal(fs.existsSync(stage.directory), false);
  assert.equal(fs.readFileSync(target, 'utf8'), 'original');
  assert.equal(fs.readFileSync(final, 'utf8'), 'finished');
  assert.equal(fs.readFileSync(final + ':Zone.Identifier', 'utf8'), '[ZoneTransfer]\r\nZoneId=3');
});

test('Windows long routed PDFs reject publication after the approved directory is replaced', {
  skip: process.platform !== 'win32',
}, t => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'dex-pdf-stage-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const chosen = path.join(root, 'd'.repeat(80));
  const elsewhere = path.join(root, 'elsewhere');
  fs.mkdirSync(chosen);
  fs.mkdirSync(elsewhere);
  const name = 'a'.repeat(176) + '.PDF';
  const target = path.join(chosen, name);
  const stage = stageRoutedPdf(target);
  assert.ok(stage);
  fs.writeFileSync(stage.file, 'finished');
  assert.throws(() => publishStagedPdf(stage, target, name, [], 9), /missing or incomplete/);
  fs.renameSync(chosen, path.join(root, 'old'));
  fs.symlinkSync(elsewhere, chosen, 'junction');
  assert.throws(() => publishStagedPdf(stage, target, name, [], 8), /folder changed/);
  discardStagedPdf(stage);
  assert.deepEqual(fs.readdirSync(elsewhere), []);
});
