'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const selector = require('../e2e/settings-section');
const read = file => fs.readFileSync(path.join(__dirname,'../../code',file),'utf8');
const html = read('src/renderer/pages/settings.html');
const finder = read('assets/settings-finder.js');

for (const url of ['dexerion://settings','dexerion://settings/']) {
  for (const id of ['about','library-tools','privacy']) {
    test('installed selector reaches '+id+' after finder initialization at '+url, t => {
      const dom = new JSDOM(html,{url,runScripts:'outside-only',pretendToBeVisual:true});
      t.after(()=>dom.window.close());
      const {document:d} = dom.window;
      dom.window.scrollTo = ()=>{};
      dom.window.HTMLElement.prototype.scrollIntoView = ()=>{};
      assert.ok(d.querySelector('.settings-links a[href="#'+id+'"]'));
      dom.window.eval(finder);
      const links = d.querySelectorAll(selector(id));
      assert.equal(links.length,1);
      const link = links[0];
      assert.equal(link.getAttribute('href'),url+'#'+id);
      const index = link.closest('details');
      if (!index.open) index.querySelector('summary').click();
      link.click();
      assert.equal(link.getAttribute('aria-current'),'page');
      assert.equal(d.getElementById(id).hasAttribute('data-settings-inactive'),false);
      link.href = 'https://example.invalid/#'+id;
      assert.equal(d.querySelector(selector(id)),null);
    });
  }
}
