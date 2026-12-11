'use strict';

// Shipping first-party page + shared appearance assets + real pure model.
// The disposable IPC fixture records writes and opens. No outgoing URLs.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { parseArgs } = require('node:util');
const { chromium } = require('playwright');
const model = require('../../code/src/main/task-references');

const root = path.resolve(__dirname, '../../code');
const location = 'https://dex.test/src/renderer/pages/task-references.html';
const options = parseArgs({ options: { browser: { type: 'string' }, output: { type: 'string' } } }).values;
const ts = Date.UTC(2031, 0, 17, 1, 15);
const task = (id, title, offset, done = false) => ({ id, title, dueMs: ts + offset, createdAt: ts, done, hasTime: false });
const site = (title, url) => ({ title, url });

async function capture(page, name) {
  if (options.output) await page.screenshot({ path: path.join(options.output, name + '.png'), animations: 'disabled' });
}

async function validate(browser, prefs) {
  const ctx = await browser.newContext({
    viewport: { width: prefs.width, height: prefs.height },
    deviceScaleFactor: prefs.scale, locale: 'en-AU', timezoneId: 'UTC', reducedMotion: 'reduce',
    forcedColors: prefs.forced ? 'active' : 'none',
  });
  const doneTask = task('done', 'Confirm rollout', 1400, true);
  const taskList = [task('launch', 'Check the launch notes', 1000), doneTask,
    task('rehearsal', 'Prepare the release rehearsal', 300), task('sharing', 'Share the review', 1200)];
  const stage = site('Release notes / Candidate checklist', 'https://review.example.test/release?phase=validation#gate');
  const history = site('Installer smoke test guide', 'https://docs.example.test/quality/installer');
  const another = site('Typography QA notes', 'https://design.example.test/accessibility/type');
  const dangerTitle = '<b>Literal site title, not markup</b>';
  const refs = model.attachTaskReference(taskList, {}, 'launch', history, ts);
  const doneRefs = model.attachTaskReference([{ ...doneTask, done: false }, ...taskList.filter(row => row.id !== 'done')],
    refs.referencesByTask, 'done', site(dangerTitle, 'https://final.example.test/'), ts);
  const fixture = { index: doneRefs.referencesByTask, source: stage, calls: [], opened: [], failLoad: true };
  const before = structuredClone(taskList);
  const blocked = [], errors = [];
  await ctx.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.hostname !== 'dex.test') { blocked.push(url.hostname); return route.abort(); }
    const file = path.resolve(root, '.' + url.pathname);
    if (!file.startsWith(root + path.sep)) return route.abort();
    const data = await fs.readFile(file).catch(() => null);
    if (!data) return route.fulfill({ status: 404, body: '' });
    const extension = path.extname(file);
    const type = { '.css': 'text/css', '.html': 'text/html', '.js': 'text/javascript', '.woff2': 'font/woff2' }[extension] || 'application/octet-stream';
    const body = ['.css', '.html'].includes(extension) ? data.toString().replaceAll('dexerion://assets/', 'https://dex.test/assets/') : data;
    await route.fulfill({ contentType: type, body });
  });
  await ctx.exposeBinding('fixtureInvoke', (_source, channel, ...args) => {
    fixture.calls.push([channel, ...args]);
    const [taskId, referenceId] = args;
    switch (channel) {
      case 'dex:get-state': return { ui: { theme: prefs.theme, accent: '#1f6f6b', fontSize: prefs.type } };
      case 'dex:task-references-list':
        if (fixture.failLoad) { fixture.failLoad = false; throw new Error('Staging test'); }
        return { tasks: model.listTaskReferences(taskList, fixture.index), source: fixture.source,
          maxPerTask: model.MAX_TASK_REFERENCES };
      case 'dex:task-reference-attach': {
        assert.equal(referenceId, undefined, 'cannot pass a destination URL to attach');
        const result = model.attachTaskReference(taskList, fixture.index, taskId, fixture.source, ts);
        if (result.ok) fixture.index = result.referencesByTask;
        return { ok: result.ok, reason: result.reason };
      }
      case 'dex:task-reference-remove': {
        const result = model.removeTaskReference(taskList, fixture.index, taskId, referenceId);
        if (result.ok) fixture.index = result.referencesByTask;
        return { ok: result.ok, reason: result.reason };
      }
      case 'dex:task-reference-open': {
        const reference = model.findTaskReference(taskList, fixture.index, taskId, referenceId);
        if (!reference) return { ok: false, reason: 'stale' };
        fixture.opened.push(reference.url);
        return { ok: true };
      }
      default: return null;
    }
  });
  await ctx.addInitScript(({manual}) => {
    window.dexerion = { invoke: (...args) => window.fixtureInvoke(...args), on() {} };
    window.copiedLinks=[];
    Object.defineProperty(navigator,'clipboard',{value:manual?undefined:{
      async writeText(text){window.copiedLinks.push(text);},
    }});
    if(manual)document.execCommand=()=>false;
  },{manual:Boolean(prefs.forced)});
  const page = await ctx.newPage();
  page.on('pageerror', error => errors.push(error.message));
  const select = page.getByRole('combobox', { name: 'Task', exact: true });
  const attach = page.getByRole('button', { name: 'Attach page', exact: true });
  const retry = page.getByRole('button', { name: 'Try again' });
  const feedback = page.locator('#feedback');
  const press = (locator, key = 'Enter') => locator.press(key);
  const call = c => fixture.calls.filter(([channel]) => c === channel);
  try {
    await page.goto(location);
    await retry.waitFor();
    assert.equal(await page.getByText('Choose a task to see its links.').isVisible(), false);
    await press(retry);
    await select.waitFor();
    assert.equal(await select.evaluate(el => document.activeElement === el), true);
    assert.equal(await attach.getAttribute('aria-disabled'), 'true');
    assert.equal(await select.inputValue(), '');
    assert.deepEqual(await select.locator('option').allTextContents(),
      ['Choose a task', 'Prepare the release rehearsal', 'Check the launch notes', 'Share the review', 'Confirm rollout']);
    await press(attach);
    assert.equal(call('dex:task-reference-attach').length, 0);
    assert.equal(fixture.opened.length, 0);

    await select.selectOption('done');
    assert.equal(await page.getByText(dangerTitle, { exact: true }).count(), 1);
    assert.equal(await page.locator('.ref-name > *').count(), 0, 'page title is represented as literal text');
    assert.equal(await attach.getAttribute('aria-disabled'), 'true');

    await select.selectOption('launch');
    await press(attach);
    await feedback.getByText('Page attached.', { exact: true }).waitFor();
    assert.equal(await attach.getAttribute('aria-disabled'), 'true');
    assert.match(await page.locator('#total').innerText(), /2 links/);
    assert.equal(fixture.opened.length, 0);
    assert.deepEqual(call('dex:task-reference-attach'), [['dex:task-reference-attach', 'launch']]);
    await press(attach);
    assert.equal(call('dex:task-reference-attach').length, 1, 'duplicates do not trigger writes');

    fixture.source = another;
    fixture.index = JSON.parse(JSON.stringify(fixture.index)); // exact disk-shaped payload after restart
    await page.reload();
    await select.selectOption('launch');
    await page.getByRole('button', { name: 'Open reference: ' + stage.title }).waitFor();
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    if (prefs.forced) {
      assert.equal(await select.evaluate(el => getComputedStyle(el).appearance), 'auto');
      await select.focus();
      assert.equal(await select.evaluate(el => getComputedStyle(el).outlineStyle), 'solid');
    }
    await capture(page, prefs.name);
    const copy=page.getByRole('button',{name:'Copy link reference: '+stage.title});
    assert.equal(await page.locator('.ref-saved').first().getAttribute('datetime'),new Date(ts).toISOString());
    const openedBefore=call('dex:task-reference-open').length;
    await press(copy,'Space');
    if(prefs.forced){
      const manual=page.getByRole('textbox',{name:'Copy this link manually'});
      await manual.waitFor();
      assert.equal(await manual.inputValue(),stage.url);
      assert.equal(await manual.evaluate(el=>el.value.slice(el.selectionStart,el.selectionEnd)),stage.url);
      await capture(page,prefs.name+'-manual-copy');
      await manual.press('Escape');
      assert.equal(await manual.isVisible(),false);
    }else{
      await feedback.getByText('Link copied.',{exact:true}).waitFor();
      assert.deepEqual(await page.evaluate(()=>copiedLinks),[stage.url]);
    }
    assert.equal(await copy.evaluate(el=>document.activeElement===el),true);
    assert.equal(call('dex:task-reference-open').length,openedBefore);
    const open = page.getByRole('button', { name: 'Open reference: ' + stage.title });
    assert.equal(fixture.opened.length, 0);
    await press(open);
    await page.waitForFunction(() => document.activeElement.textContent === 'Open');
    assert.deepEqual(fixture.opened, [stage.url]);

    const remove = page.getByRole('button', { name: 'Remove reference: ' + stage.title });
    await page.evaluate(()=>{
      window.referenceRepeatFixture=[];
      document.addEventListener('keydown',event=>{
        if(event.key==='Enter')window.referenceRepeatFixture.push([event.repeat,event.isTrusted]);
      },true);
    });
    const removals = call('dex:task-reference-remove').length;
    const opens = call('dex:task-reference-open').length;
    await remove.focus();
    await page.keyboard.down('Enter');
    await feedback.getByText('Reference removed. The task is unchanged.').waitFor();
    assert.equal(await remove.count(), 0);
    const survivor = page.getByRole('button', { name: 'Remove reference: ' + history.title });
    assert.equal(await survivor.evaluate(el => document.activeElement === el), true);
    assert.equal(await survivor.evaluate(el => { const r = el.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; }), true);
    await page.keyboard.down('Enter');
    await page.keyboard.down('Enter');
    await page.waitForFunction(()=>window.referenceRepeatFixture.length===3);
    await page.keyboard.up('Enter');
    assert.deepEqual(await page.evaluate(()=>window.referenceRepeatFixture),[[false,true],[true,true],[true,true]]);
    assert.equal(call('dex:task-reference-remove').length,removals+1);
    assert.equal(call('dex:task-reference-open').length,opens);
    assert.equal(await survivor.evaluate(el => document.activeElement === el), true);
    await press(survivor);
    await page.getByText('No links saved for this task.', { exact: true }).waitFor();
    assert.equal(await select.evaluate(el => document.activeElement === el), true);
    assert.deepEqual(taskList, before);
    fixture.source = null;
    await page.reload();
    await page.getByText('To attach a link,', { exact: false }).waitFor();
    assert.equal(await attach.isVisible(), false);
    assert.equal(await page.getByRole('searchbox',{name:'Find a task'}).count(),0);

    // Only longer lists show a task filter; it must neither change ranking
    // nor silently attach to the formerly selected task if a query hides it.
    taskList.push(...Array.from({length:17},(_,i)=>task('extra'+i,'Project review '+i,2000+i)));
    fixture.source=stage;
    for(const suffix of ['installer','code']){
      const result=model.attachTaskReference(taskList,fixture.index,'sharing',
        site('Shared checklist','https://docs.example.test/'+suffix),ts);
      assert.equal(result.ok,true);
      fixture.index=result.referencesByTask;
    }
    await page.reload();
    const query=page.getByRole('searchbox',{name:'Find a task'});
    await query.waitFor();
    assert.equal(await page.locator('#source-site').textContent(),'review.example.test/release');
    await select.selectOption('sharing');
    await page.getByRole('button',{name:'Open reference: Shared checklist · docs.example.test/installer'}).waitFor();
    await page.getByRole('button',{name:'Open reference: Shared checklist · docs.example.test/code'}).waitFor();
    const attachmentCount=call('dex:task-reference-attach').length;
    await query.fill('review 14');
    assert.deepEqual(await select.locator('option').allTextContents(),['Choose a task','Project review 14']);
    assert.equal(await select.inputValue(),'');
    assert.equal(await attach.getAttribute('aria-disabled'),'true');
    await query.dispatchEvent('keydown',{key:'Escape',isComposing:true,keyCode:229,bubbles:true});
    assert.equal(await query.inputValue(),'review 14');
    await query.press('Escape');
    assert.equal(await select.inputValue(),'sharing');
    await page.getByRole('button',{name:'Open reference: Shared checklist · docs.example.test/installer'}).waitFor();
    await query.fill('review 14');
    await query.press('ArrowDown');
    assert.equal(await select.evaluate(el=>el===document.activeElement),true);
    await select.selectOption('extra14');
    await query.focus();
    await query.press('Escape');
    assert.equal(await query.inputValue(),'');
    assert.equal(await select.inputValue(),'extra14');
    assert.equal(call('dex:task-reference-attach').length,attachmentCount);
    await query.fill('No matching fixture item');
    await page.getByText('0 of 21 tasks',{exact:true}).waitFor();
    assert.equal(await select.isDisabled(),true);
    await capture(page, prefs.name+'-task-filter');
    await page.getByRole('button',{name:'Clear task search'}).click();
    assert.equal(await query.inputValue(),'');
    assert.equal(await query.evaluate(el=>el===document.activeElement),true);
    assert.equal(await select.isDisabled(),false);
    assert.deepEqual(blocked, []);
    assert.deepEqual(errors, []);
  } finally { await ctx.close(); }
}

(async () => {
  if (options.output) await fs.mkdir(options.output, { recursive: true });
  const b = await chromium.launch(options.browser ? { executablePath: options.browser } : {});
  try {
    for (const scenario of [
      { name: 'Task-references-dark', theme: 'dark', type: 'small', width: 1080, height: 760, scale: 1 },
      { name: 'Task-references-light-narrow', theme: 'light', type: 'large', width: 340, height: 680, scale: 1.25 },
      { name: 'Task-references-forced-colors', theme: 'dark', type: 'medium', width: 480, height: 480, scale: 1.5, forced: true },
    ]) await validate(b, scenario);
    console.log('Task references renderer: explicit selection/attach, retain exact URLs, safe title display, reload, permission-free network, error retry, held-key safety and keyboard recovery passed in three viewports.');
  } finally { await b.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
