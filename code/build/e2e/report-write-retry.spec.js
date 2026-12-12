'use strict';
// A report build is one visible step. If the model answers the arming turn
// with prose instead of the dex-artifact block, the loop nudges it once in the
// same run; it must not add another "Run Make a report" row or ask again.

const { test, expect } = require('@playwright/test');
const { startAiMock } = require('./ai-mock');
const { launchDexerion } = require('./app');

const ARTIFACT = {
  kind: 'report',
  title: 'Retry report',
  summary: 'Written after the nudge.',
  blocks: [{ type: 'paragraph', text: 'The artifact landed on the retried write turn.' }],
  theme: 'clean',
};

async function waitForCompletedReport(win) {
  // During a live reply this same button is enabled as Stop; that does not
  // mean the report has been rendered or the chat mutation has completed.
  await expect(win.locator('#ai-send')).toHaveAttribute('aria-label', 'Send', { timeout: 60000 });
  await expect(win.locator('#ai-messages .dxa-card[data-kind="report"]')).toContainText(ARTIFACT.title);
}

test('a missing report artifact is retried inside the same single run', async () => {
  const mock = await startAiMock({});
  let writeTurns = 0;
  mock.replyFor = (body) => {
    const messages = Array.isArray(body.messages) ? body.messages : [];
    const blob = messages
      .filter((m) => m && m.role !== 'system')
      .map((m) => String(m.content || ''))
      .join('\n');
    if (blob.includes('<skill-result skill="make_report"') && !blob.includes('"kind":"report"')) {
      writeTurns += 1;
      if (writeTurns === 1) return 'I am about to write the report now.';
      return '```dex-artifact\n' + JSON.stringify(ARTIFACT) + '\n```';
    }
    if (/build me a report/i.test(blob) && !/skill-(?:result|denied|note)/.test(blob)) {
      return '```dex-skill\n' + JSON.stringify({ skill: 'make_report', args: { preset: 'standard' } }) + '\n```';
    }
    return 'Done.';
  };

  const { app, win } = await launchDexerion({ aiBase: mock.url });
  try {
    await win.evaluate(async () => {
      await window.dexerion.invoke('dex:ai-key-set', 'nvapi-e2e-write-retry-key');
    });
    await win.evaluate(() => window.dexerion.invoke('dex:ai-open'));
    await win.waitForSelector('#ai-sidebar:not([hidden])', { timeout: 15000 });

    await win.fill('#ai-input', 'Please build me a report');
    await win.press('#ai-input', 'Enter');
    await win.waitForSelector('#ai-ask:not([hidden])', { timeout: 30000 });
    await expect(win.locator('#ai-ask-what')).toContainText('Make a report');
    await win.click('#ai-ask-yes');
    await waitForCompletedReport(win);

    const saved = await win.evaluate(async () => {
      const list = await window.dexerion.invoke('dex:ai-chats-list');
      const chat = await window.dexerion.invoke('dex:ai-chat-open', list[0].id);
      const last = chat && Array.isArray(chat.messages) ? chat.messages[chat.messages.length - 1] : null;
      return {
        steps: (last && Array.isArray(last.steps)) ? last.steps : [],
        artifact: last && last.artifact ? last.artifact : null,
        log: await window.dexerion.invoke('dex:ai-skill-log'),
      };
    });

    expect(writeTurns).toBe(2);
    const writer = mock.requests.find(({body}) => body.messages?.some(m =>
      String(m.content || '').includes('<skill-result skill="make_report"')));
    expect(writer.body.messages.find(m => m.role==='system').content).toContain('distinguish planned checks from observations');
    expect(writer.body.messages.some(m => String(m.content || '').includes('omit the results column and completion claims'))).toBe(true);
    expect(saved.artifact).not.toBeNull();
    expect(saved.artifact.kind).toBe('report');
    expect(saved.artifact.title).toBe(ARTIFACT.title);
    expect(saved.steps.filter((s) => s.name === 'make_report').length).toBe(1);
    expect(saved.steps.find((s) => s.name === 'make_report').status).toBe('ok');
    expect(saved.log.filter((r) => r.skill === 'make_report').length).toBe(1);
  } finally {
    await app.close().catch(() => {});
    await mock.close();
  }
});

test('a source-only summary and checklist omits extra provider claims and unchecks the proposed work', async () => {
  const brief='Create a short report titled Retry report. Include a summary and a three-item checklist. Use only the information in this prompt.';
  const checklist={type:'checklist',items:['Inspect the housing','Check the controls','Record observations']
    .map(text=>({text,done:true}))};
  const mock=await startAiMock({replyFor(body){
    if (body.messages?.some(m=>String(m.content).includes('<skill-result skill="make_report"'))) {
      return '```dex-artifact\n'+JSON.stringify({...ARTIFACT,blocks:[
        {type:'paragraph',text:'Assumed specification: 317 controls.'},checklist,
      ],references:[{title:'Unrequested source',url:'https://example.com/'}]})+'\n```';
    }
    return '```dex-skill\n'+JSON.stringify({skill:'make_report',args:{preset:'standard'}})+'\n```';
  }});
  const {app,win}=await launchDexerion({aiBase:mock.url});
  try {
    await win.evaluate(async ()=>{
      await window.dexerion.invoke('dex:ai-key-set','nvapi-e2e-scope-key');
      await window.dexerion.invoke('dex:ai-open');
    });
    await win.fill('#ai-input',brief);
    await win.press('#ai-input','Enter');
    await expect(win.locator('#ai-ask')).toBeVisible();
    await win.click('#ai-ask-yes');
    await waitForCompletedReport(win);
    const report=win.locator('#ai-messages .dxa-card[data-kind="report"]');
    await expect(report).not.toContainText('317 controls');
    await expect(report).not.toContainText('Unrequested source');
    const checks=report.getByRole('checkbox');
    await expect(checks).toHaveCount(3);
    for (const check of await checks.all()) await expect(check).not.toBeChecked();
    const proposal=mock.requests.find(({body})=>body.tools?.some(tool=>tool.function.name==='make_report'));
    expect(proposal.body.tools.map(tool=>tool.function.name)).toEqual(['make_report']);
  } finally {
    await app.close().catch(()=>{});
    await mock.close();
  }
});

test('an empty model turn on an explicit report request still builds one report', async () => {
  const mock = await startAiMock({});
  mock.replyFor = (body) => {
    const messages = Array.isArray(body.messages) ? body.messages : [];
    const blob = messages
      .filter((m) => m && m.role !== 'system')
      .map((m) => String(m.content || ''))
      .join('\n');
    if (blob.includes('<skill-result skill="make_report"') && !blob.includes('"kind":"report"')) {
      return '```dex-artifact\n' + JSON.stringify(ARTIFACT) + '\n```';
    }
    // Nemotron sometimes thinks about the call but emits an empty turn.
    return '';
  };

  const { app, win } = await launchDexerion({ aiBase: mock.url });
  try {
    await win.evaluate(async () => {
      await window.dexerion.invoke('dex:ai-key-set', 'nvapi-e2e-empty-report-key');
    });
    await win.evaluate(() => window.dexerion.invoke('dex:ai-open'));
    await win.waitForSelector('#ai-sidebar:not([hidden])', { timeout: 15000 });

    await win.fill('#ai-input', 'Write me a report on three types of internet');
    await win.press('#ai-input', 'Enter');
    await win.waitForSelector('#ai-ask:not([hidden])', { timeout: 30000 });
    await expect(win.locator('#ai-ask-what')).toContainText('Make a report');
    await win.click('#ai-ask-yes');
    await waitForCompletedReport(win);

    const saved = await win.evaluate(async () => {
      const list = await window.dexerion.invoke('dex:ai-chats-list');
      const chat = await window.dexerion.invoke('dex:ai-chat-open', list[0].id);
      const last = chat && Array.isArray(chat.messages) ? chat.messages[chat.messages.length - 1] : null;
      return {
        steps: (last && Array.isArray(last.steps)) ? last.steps : [],
        artifact: last && last.artifact ? last.artifact : null,
        log: await window.dexerion.invoke('dex:ai-skill-log'),
      };
    });

    expect(saved.artifact).not.toBeNull();
    expect(saved.artifact.title).toBe(ARTIFACT.title);
    expect(saved.steps.filter((s) => s.name === 'make_report').length).toBe(1);
    expect(saved.log.filter((r) => r.skill === 'make_report').length).toBe(1);
  } finally {
    await app.close().catch(() => {});
    await mock.close();
  }
});

test('an approved source-only report repairs a malformed checklist from the same brief', async () => {
  const brief='Create a short report titled Retry report. Include a summary and a three-item checklist. Use only the information in this prompt.';
  const items=[{text:'Check the controls'},{text:'Inspect the housing'},{text:'Record observations'}];
  let repaired=0;
  const mock=await startAiMock({replyFor(body){
    const messages=body.messages || [];
    if (messages.some(m=>m.role==='system' && String(m.content).includes('A check to perform'))) {
      repaired++;
      return JSON.stringify({kind:'report',title:ARTIFACT.title,blocks:[{type:'checklist',items}]});
    }
    if (messages.some(m=>String(m.content).includes('<skill-result skill="make_report"')))
      return '```dex-artifact\n'+JSON.stringify(ARTIFACT)+'\n```';
    return '```dex-skill\n'+JSON.stringify({skill:'make_report',args:{preset:'standard'}})+'\n```';
  }});
  const {app,win}=await launchDexerion({aiBase:mock.url});
  try {
    await win.evaluate(async ()=>{
      await window.dexerion.invoke('dex:ai-key-set','nvapi-e2e-scope-repair');
      await window.dexerion.invoke('dex:ai-open');
    });
    await win.fill('#ai-input',brief);
    await win.press('#ai-input','Enter');
    await expect(win.locator('#ai-ask')).toBeVisible();
    await win.click('#ai-ask-yes');
    await waitForCompletedReport(win);
    expect(repaired).toBe(1);
    await expect(win.locator('#ai-ask')).toBeHidden();
    const report=win.locator('#ai-messages .dxa-card[data-kind="report"]');
    await expect(report.getByRole('checkbox')).toHaveCount(3);
    await expect(report).not.toContainText('Written after the nudge.');
  } finally {
    await app.close().catch(()=>{});
    await mock.close();
  }
});
