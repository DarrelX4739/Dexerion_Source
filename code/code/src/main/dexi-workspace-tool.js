'use strict';

const {MAX_NAME, MAX_WORKSPACES}=require('./workspaces');
const ID='manage_browser_workspaces';
const definition={id:ID,name:'Use browser workspaces',tier:2,availability:'ready',executor:'native_browser',
  description:'Show the workspace names in the current browser window locally, or switch to a workspace explicitly named by the user. Provide only the exact name (not a tab or workspace ID). Does not create, delete, rename, or move tabs or workspaces.',
  params:{action:{type:'string',enum:['list','switch'],required:true},name:{type:'string',max:MAX_NAME*2}}};
const refers=/\bworkspaces?\b/i;
const requestList=/\b(?:list|show|what|which|overview|see|view)\b/i;
const requestSwitch=/\b(?:switch|jump|navigate|go|take me|move me)\s+(?:back\s+)?(?:to|into)\b/i;
const excluded=/\b(?:create|rename|delete|remove|close|move (?:my|the|this) tab|never|instead of|rather than|and then|or)\b/i;
const hasControls=/[\p{Cc}\p{Cf}\u2028\u2029]/u;
const label=value=>String(value || '').slice(0,180).replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu,' ')
  .replace(/[`<>]/g,c=>({ '`':'ˋ','<':'‹','>':'›' })[c]).trim()||'Unnamed workspace';
const normal=value=>value.normalize('NFKC').toLowerCase().replace(/\s+/g,' ').trim();
const fail=error=>({ok:false,error});
const done=text=>({ok:true,text});

function topic(text) {
  return refers.test(text) && !excluded.test(text) && (requestList.test(text) || requestSwitch.test(text));
}
function prepare(text,args,deps,nameInText) {
  if (!topic(text)||!args||typeof args!=='object'||Array.isArray(args)||
      !Object.hasOwn(args,'action')||Object.keys(args).some(k=>k!=='action'&&k!=='name')) return null;
  if (args.action==='list') {
    if (!requestList.test(text)||requestSwitch.test(text)||Object.hasOwn(args,'name')) return null;
    return {action:'list',title:'Show workspaces for this window?',detail:'Names stay local in Dexi; nothing will switch.',
      run:()=>{
        const {rows,active}=deps.inspect();
        return done(rows.length?'Workspaces in this window:\n\n'+rows.slice(0,MAX_WORKSPACES)
          .map(row=>'- `'+label(row.name)+'`'+(active===row.id?' (current)':'')).join('\n'):'There are no workspaces in this window.');
      }};
  }
  if (args.action!=='switch'||!requestSwitch.test(text)||typeof args.name!=='string'||hasControls.test(args.name)||
      Array.from(args.name).length>MAX_NAME) return null;
  const name=normal(args.name);
  if (!name || !nameInText(text,name)) return null;
  const request=deps.inspect();
  const matches=request.rows.filter(row=>normal(row.name)===name);
  if (matches.length!==1) return {text:matches.length?'More than one workspace matches. Nothing switched.':'I couldn’t find a workspace with that name in this window.'};
  const target=matches[0], originalName=target.name;
  return {action:'switch',title:'Switch to “'+label(originalName)+'”?',detail:'This changes this window only. If split view is open, it ends; the selected workspace may open or wake its current tab.',
    run:()=>{
      const now=deps.inspect();
      if (now.active!==request.active || !now.rows.includes(target)||target.name!==originalName)
        return fail('The workspace changed. Nothing was switched.');
      if (now.active===target.id) return done('That workspace is already open.');
      return deps.select(target.id)?done('Switched to “'+label(originalName)+'”.'):fail('Could not switch workspaces.');
    }};
}

module.exports={ID,definition,topic,prepare};
