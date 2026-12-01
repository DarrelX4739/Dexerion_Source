'use strict';

const {calculate,convert,textCounts,numberText}=require('../renderer/sidebar-tools');
const {randomInt}=require('node:crypto');
const {validateArgs,skillOf}=require('./ai-skills');

const names=['sidebar_utility','manage_quick_notes','control_stopwatch','manage_now_playing'];
const result=text=>({ok:true,text});
const failure=text=>({ok:false,text});
const noFields=(input,fields)=>Object.keys(input).every(key=>key==='action'||fields.includes(key));

function utility(input) {
  switch(input.action) {
    case 'calculate': {
      if(!noFields(input,['a','b','operator'])) break;
      const n=input.operator==='percent_of' && [input.a,input.b].every(Number.isFinite)
        ? (input.a/100)*input.b : calculate(input.a,input.b,input.operator);
      return Number.isFinite(n)?result('Calculator: '+numberText(n)+'.'):failure('That calculation has no finite result.');
    }
    case 'convert': {
      if(!noFields(input,['a','measurement','from','to'])) break;
      const n=convert(input.a,input.measurement,input.from,input.to);
      return Number.isFinite(n)?result(numberText(input.a)+' '+input.from+' = '+numberText(n)+' '+input.to+'.'):failure('Those units aren’t supported by the sidebar converter.');
    }
    case 'time':
      if(noFields(input,['zone']) && typeof input.zone==='string') {
        try {
          const formatter=new Intl.DateTimeFormat(undefined,{timeZone:input.zone,dateStyle:'medium',timeStyle:'short'});
          return result(formatter.format(new Date())+' ('+formatter.resolvedOptions().timeZone+').');
        } catch { return failure('That time zone isn’t available.'); }
      }
      break;
    case 'flip':
      if(noFields(input,[])) return result(randomInt(2)?'Heads.':'Tails.');
      break;
    case 'roll':
      if(noFields(input,['a']) && [4,6,8,10,12,20].includes(input.a)) return result('Rolled '+randomInt(1,input.a+1)+' on a d'+input.a+'.');
      break;
    case 'count':
    case 'uppercase':
    case 'lowercase':
      if(!noFields(input,['text']) || typeof input.text!=='string') break;
      if(input.action==='uppercase') return result(input.text.toLocaleUpperCase());
      if(input.action==='lowercase') return result(input.text.toLocaleLowerCase());
      { const {words,characters,lines}=textCounts(input.text);
        return result(words+' words · '+characters+' characters · '+lines+' lines'); }
  }
  return failure('Dexi couldn’t use those values with the sidebar tool.');
}

function prepare(name,text,input,extras) {
  const checked=validateArgs(skillOf(name),input);
  if(!checked.ok) return null;
  for(const key of ['a','b']) if(Object.hasOwn(input,key) && !Number.isFinite(input[key])) return null;
  if(name==='sidebar_utility' && ['count','uppercase','lowercase'].includes(input.action) &&
     (typeof input.text!=='string' || !text.includes(input.text))) return null;
  const {action}=input;
  if(name==='sidebar_utility') return {run:()=>utility(input),approval:false};
  if(name==='manage_quick_notes' && extras?.notes) {
    const notes=extras.notes;
    if(action==='read' && noFields(input,[])) return {title:'Read Quick notes?',detail:'Show the saved note in this chat without sharing it with the AI provider.',
      run:()=>result(notes.read() || 'Quick notes is empty.')};
    if(action==='append' && noFields(input,['text']) && typeof input.text==='string' && input.text.trim() && text.includes(input.text))
      return {title:'Add to Quick notes?',detail:input.text,run:()=>{notes.append(input.text);return result('Added to Quick notes.');}};
  }
  if(name==='control_stopwatch' && extras?.stopwatch && noFields(input,[])) {
    const label={status:'Read',start:'Start',pause:'Pause',reset:'Reset'}[action];
    return {title:label+' the stopwatch?',detail:'Only the stopwatch in this window is affected.',
      run:()=>{const row=extras.stopwatch(action);return result('Stopwatch: '+formatElapsed(row.elapsed)+' · '+(row.running?'running':'stopped')+'.');}};
  }
  if(name==='manage_now_playing' && extras?.media) {
    const media=extras.media;
    if(action==='list' && noFields(input,[])) return {title:'See which tabs are playing audio?',detail:'Only media tabs in this window are listed; titles are not sent to the AI provider.',
      run:()=>{const rows=media.list();return result(rows.length?rows.map(x=>x.title+(x.muted?' (muted)':'')).join('\n'):'No tabs are playing audio in this window.');}};
    if(action!=='list' && noFields(input,['title']) && (input.title===undefined ||
       (typeof input.title==='string' && input.title.trim() && text.toLowerCase().includes(input.title.toLowerCase())))) {
      // A title is useful but not required when exactly one tab fits.
      const candidates=media.list().filter(x=>input.title===undefined ?
        (action==='mute' ? !x.muted : action==='unmute' ? x.muted : true) :
        x.title.toLowerCase().includes(input.title.toLowerCase()));
      if(candidates.length===1) {
        const row=candidates[0];
        const label={mute:'Mute',unmute:'Unmute',switch:'Switch to'}[action];
        return {title:label+' this media tab?',detail:row.title,run:()=>media.apply(row,action)
          ? result(label+': '+row.title+'.') : failure('That media tab changed. Nothing was done.')};
      }
    }
  }
  return null;
}
function formatElapsed(ms) {
  const seconds=Math.floor(ms/1000);
  return [Math.floor(seconds/3600),Math.floor(seconds/60)%60,seconds%60].map(n=>String(n).padStart(2,'0')).join(':');
}
module.exports={names,prepare};
