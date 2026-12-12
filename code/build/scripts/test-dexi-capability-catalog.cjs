'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const skills = require('../../code/src/main/ai-skills');
const prompts = require('../../code/src/main/ai-prompts');
const {createSkillLoop} = require('../../code/src/main/ai-skill-loop');
const {parseTheme, applyTheme} = require('../../code/src/main/dexi-theme-actions');

test('every skill offered in ordinary chat has a dispatcher; dedicated local actions stay out', () => {
  const browser = fs.readFileSync(require.resolve('../../code/src/main/browser'), 'utf8');
  const dispatcher = browser.split('async function runSkill(')[1].split('The \' + skill + \' skill is not available')[0];
  const routed = [...dispatcher.matchAll(/case '([a-z_]+)':/g)].map(match => match[1]).sort();
  const catalog = [...prompts.SYSTEM_PROMPT.matchAll(/^- ([a-z_]+) \(T\d\)/gm)].map(match => match[1]).sort();
  const schema = skills.toolDefinitions().map(tool => tool.function.name)
    .filter(id => !require('../../code/src/main/dexi-natural-request').isNativeTool(id)).sort();
  assert.deepEqual(catalog,routed);
  assert.deepEqual(schema,routed);
  assert.match(prompts.SYSTEM_PROMPT,/Your name is Dexi\./);
  assert.match(prompts.SYSTEM_PROMPT,/built-in Tasks and a Pomodoro/);
  for (const unsupported of ['translate_page','agent']) {
    assert.equal(skills.proposalFromToolCall({name:unsupported,input:unsupported==='agent'?{goal:'act'}:{language:'English'}}),null);
  }
  for (const action of ['open_settings','show_usage','set_conversation_saving','set_site_off','enable_agent']) assert.ok(catalog.includes(action));
});

for (const transport of ['tool','fence']) {
  for (const scope of ['deny','timeout']) {
    test(transport+' '+scope+': approval decision matches the model input; no web search ran', async () => {
      const prop = {skill:'search_web',args:{query:'what makes a strong prompt'}};
      let next=0, modelNote, dispatches=0, log, event;
      const loop = createSkillLoop({
        turn: async messages => {
          if (++next === 1) return transport==='tool'
            ? {text:'',toolCalls:[{id:'t1',name:prop.skill,input:prop.args}]}
            : {text:'```dex-skill\n'+JSON.stringify(prop)+'\n```'};
          const last=messages.at(-1);
          modelNote=transport==='tool'?last.results[0].content:last.text;
          return {text:'Search did not run.'};
        },
        ask: async () => ({allow:false,scope}),
        dispatch: async () => { dispatches++; return {ok:true}; },
        record: data => { log=data; }, emit: data => { if(data.type==='skill-denied')event=data; },
      });
      const r=await loop.run([{role:'user',text:'Research what makes a strong prompt'}]);
      assert.equal(dispatches,0);
      assert.equal(r.skills[0].decision,scope);assert.equal(log.decision,scope);assert.equal(event.decision,scope);
      assert.match(modelNote,new RegExp('decision="'+scope+'"'));
      assert.match(modelNote,scope==='timeout'?/expired without a response/:/Approval was not granted/);
      if(scope==='timeout')assert.doesNotMatch(modelNote,/person declined|you declined/i);
    });
  }
}

test('only explicit whole-message light or dark requests are interpreted', () => {
  for (const [text,theme] of [['switch to dark mode','dark_theme'],['change my browser theme to light','light_theme'],['turn on light mode','light_theme'],['set the theme to dark','dark_theme']]) assert.equal(parseTheme(text),theme);
  for (const text of ['what is dark mode','if I say switch to light mode','switch to dark mode and clear history','turn off updates','change example.com to dark mode','switch\nto light mode','dark_theme','use dark mode on this website']) assert.equal(parseTheme(text),null);
});
test('theme saves only its allowed field and publishes only a committed change', () => {
  const state={theme:'light',accent:'#abcdef',autoUpdate:true};const seen=[];
  const deps={settings:state,saveSettingsPatch:patch=>{seen.push(patch);Object.assign(state,patch);return true;},publishTheme:()=>seen.push('live')};
  for (const st of [{private:true},{preview:true}]) assert.equal(applyTheme(st,'dark_theme',deps).ok,false);
  assert.equal(applyTheme({},'autoUpdate',deps).ok,false);
  assert.equal(applyTheme({},'light_theme',deps).ok,true);
  assert.equal(applyTheme({},'dark_theme',{...deps,saveSettingsPatch:()=>false}).ok,false);
  assert.deepEqual(seen,[]);
  assert.equal(applyTheme({},'dark_theme',deps).ok,true);
  assert.deepEqual(seen,[{theme:'dark'},'live']);
  assert.deepEqual(state,{theme:'dark',accent:'#abcdef',autoUpdate:true});
});
