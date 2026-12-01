'use strict';

const {MAX_NAME_LENGTH}=require('./saved-sessions');
const ID='save_workspace_session';
const definition={id:ID,name:'Save a browser session',tier:2,availability:'ready',executor:'native_browser',
  description:'Save the current browser workspace as a new named local session. Use the exact name typed by the user. This does not restore, overwrite, reopen, delete or otherwise change any tabs.',
  params:{name:{type:'string',max:MAX_NAME_LENGTH,required:true}}};

const saveCue=/\b(?:save|snapshot|capture|keep a copy of)\b/i;
const currentCue=/\b(?:this|(?:my|the) current|my) (?:browser )?workspace\b/i;
const unsupported=/\b(?:restore|reopen|replace|overwrite|delete|rename|remove|all workspaces|other workspaces|or instead|and then|without saving)\b/i;
function topic(text) {
  return saveCue.test(text) && currentCue.test(text) && !unsupported.test(text);
}
function typedName(text) {
  const match=/\bworkspace\s+(?:as\s+(?:a\s+session\s+(?:named|called)\s+)?|into\s+a\s+session\s+(?:named|called)\s+)(.+?)\s*$/iu.exec(text);
  if (!match) return '';
  return match[1].replace(/[.!?]+$/u,'').trim()
    .replace(/^(?:"([^"]+)"|“([^”]+)”|'([^']+)')$/u,(_whole,a,b,c)=>a??b??c);
}
function display(name) {
  return name.replace(/[\\`*_{}\[\]<>~|]/g,'\\$&');
}
function prepare(text,args,deps) {
  if (!topic(text)||!args||typeof args!=='object'||Array.isArray(args)||Object.keys(args).length!==1||
      typeof args.name!=='string'||args.name.length>MAX_NAME_LENGTH||/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(args.name)) return null;
  const name=typedName(text);
  if (!name || name!==args.name || name.trim()!==name ||
      /\b(?:and (?:restore|open|close|switch|share|move|pin|save|start|clear)|then (?:restore|open|close|switch|share|move|pin|save|start|clear))\b/i.test(name)) return null;
  const approved=deps.capture();
  if (!approved.ok) return {text:approved.code==='no-web-tabs'?'There are no eligible web tabs to save in this workspace.':
    approved.code==='too-many-tabs'?'This workspace has too many eligible tabs for one saved session.':'Save sessions from a regular browser profile.'};
  const label=display(name);
  const count=approved.tabs.length;
  return {action:'save',title:'Save session “'+name+'”?',
    detail:'Save '+count+' eligible web '+(count===1?'tab':'tabs')+' from the current workspace to Saved Sessions in this account. No tabs are opened or sent to the AI provider.',
    run:()=>{
      const result=deps.save(approved,name);
      if (result.ok) return {ok:true,text:'Saved “'+label+'” to Saved Sessions.'};
      const error={stale:'The current workspace or its tabs changed. Nothing was saved.',
        'duplicate-name':'That session name is already in use. Nothing was overwritten.',
        capacity:'The Saved Sessions list is full. Nothing was saved.'}[result.code]||'Could not save the workspace session.';
      return {ok:false,error};
    }};
}

module.exports={ID,definition,topic,prepare};
