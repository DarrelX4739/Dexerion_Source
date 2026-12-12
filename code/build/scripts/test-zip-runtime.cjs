'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Zip = require('adm-zip');
const {artifactZip} = require('../../code/src/main/ai-artifact-zip');
const {extractZipSafely} = require('../../code/src/main/safe-unzip');

test('archive dependency keeps nested extension files and Unicode names byte-exact', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dexerion-zip-'));
  t.after(() => fs.rmSync(root, {recursive:true, force:true}));
  const source = path.join(root, 'extension.zip');
  const target = path.join(root, 'installed');
  const manifest = Buffer.from('{"manifest_version":3,"name":"Fixture","version":"1.0.0"}');
  const icon = Buffer.from([0,255,32,64]);
  const zip = new Zip();
  zip.addFile('manifest.json', manifest);
  zip.addFile('icons/café.bin', icon);
  zip.writeZip(source);
  assert.deepEqual(extractZipSafely(Zip, source, target), {files:2,bytes:manifest.length+icon.length,skipped:[]});
  assert.deepEqual(fs.readFileSync(path.join(target, 'manifest.json')), manifest);
  assert.deepEqual(fs.readFileSync(path.join(target, 'icons', 'café.bin')), icon);
  if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(target, 'manifest.json')).mode & 0o777, 0o600);
});

test('artifact archive exports editable source, a site preview and exact PDF bytes', () => {
  const pdf = Buffer.from('%PDF-1.7\n% offline archive fixture\n%%EOF');
  const artifact = {kind:'site',title:'Release fixture',html:'<p>offline content</p>',
    files:[{path:'index.html',content:'<!doctype html><title>Fixture</title><p>offline content</p>'}]};
  const result = artifactZip(artifact, {pdfs:[{name:'index.pdf',buffer:pdf}]});
  assert.equal(result.ok,true);
  const zip = new Zip(result.buffer);
  const prefix = result.name + '/';
  assert.equal(zip.readAsText(prefix + 'index.html'),artifact.files[0].content);
  assert.match(zip.readAsText(prefix + 'preview.html'),/offline content/);
  assert.deepEqual(zip.readFile(prefix + 'pdf/index.pdf'),pdf);
});

test('extraction keeps one stable original path for canonically equal display names', t => {
  const target = fs.mkdtempSync(path.join(os.tmpdir(), 'dexerion-zip-name-'));
  t.after(() => fs.rmSync(target, {recursive:true, force:true}));
  const entries = ['café.txt','cafe\u0301.txt'].map(entryName => ({
    entryName, header:{size:3}, getData:()=>Buffer.from('tea')
  }));
  class NamesFixture { getEntries() { return entries; } }
  const result = extractZipSafely(NamesFixture, 'fixture', target);
  assert.equal(result.files, 1);
  assert.deepEqual(result.skipped, [entries[1].entryName]);
  assert.equal(fs.readFileSync(path.join(target, entries[0].entryName), 'utf8'), 'tea');
});
