'use strict';

const OPEN = 'open_extensions';
const LIST = 'list_extensions';
const MAX_DISPLAY = 12;

// The model may choose these two operations. There is no record identifier,
// URL, mutation, file operation or permission argument to smuggle through.
const extensionSkill = Object.freeze({
  id:'manage_extensions', name:'Manage extensions', executor:'extensions', tier:1, availability:'ready',
  description:'Open the local Extensions manager or show the installed extension names and enabled status in the Dexi sidebar. Extension details are displayed locally and are not returned to you. This does not install, remove, enable, disable or change permissions for any extension.',
  params:Object.freeze({action:Object.freeze({type:'string', enum:Object.freeze(['open','list']), required:true})}),
});

// This receives normalized text from the trusted direct sidebar parser. The
// model entry point uses the enum above, never this parser.
function parseExtensionAction(text) {
  if (typeof text !== 'string' || text.length > 220 || /[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u.test(text)) return null;
  if (/^(?:(?:open|go to|take me to|show me) (?:the |my |dexerion )?(?:(?:manage )?(?:browser |chrome )?extensions (?:page|settings|manager)|extension (?:settings|manager))|(?:open|manage) (?:my |the )?(?:browser |chrome )?extensions)$/.test(text)) return OPEN;
  if (/^(?:(?:show|list|view|check)(?: me)? (?:my |the )?(?:installed )?(?:browser |chrome )?extensions|(?:which|what) (?:browser |chrome )?extensions (?:do i have(?: installed)?|(?:are|have i) installed))$/.test(text)) return LIST;
  return null;
}

function safeName(raw) {
  if (typeof raw !== 'string') return 'Unnamed extension';
  // Extension manifest fields are untrusted. Keep a bounded single line
  // inside an inline code span, with no characters that close it or allow
  // a manifest name to impersonate a status or produce a clickable link.
  const name = raw.slice(0,256).replace(/[\p{Cc}\p{Bidi_Control}\u2028\u2029]+/gu,' ')
    .replace(/`/g,'ˋ').replace(/[<>]/g,c=>c==='<'?'‹':'›').replace(/\s+/g,' ').trim();
  const chars=Array.from(name);
  return (chars.length > 100 ? chars.slice(0,99).join('')+'…' : name) || 'Unnamed extension';
}

function localInventory(records) {
  if (!Array.isArray(records)) throw Error('Extension records unavailable.');
  const items = records.filter(record=>record && typeof record==='object' && !Array.isArray(record));
  if (!items.length) return 'No extensions are installed in Dexerion.';
  const rows=items.slice(0,MAX_DISPLAY).map(row=>{
    const status=row.enabled===false ? 'Disabled' : row.loadError ? 'Needs attention' : 'Enabled';
    return '- `'+safeName(row.name)+'`: '+status;
  });
  return ['Installed extensions (all Dexerion profiles):', '', ...rows,
    ...(items.length>MAX_DISPLAY?['','Showing '+MAX_DISPLAY+' of '+items.length+'. Open Extensions settings to see the rest.']:[]),
  ].join('\n');
}

const denied = error => ({ok:false,error});
function runExtensionAction(st, action, deps) {
  if (!st || st.private || st.preview) return denied('Extension management is available only in a regular Dexerion window.');
  if (action!==OPEN && action!==LIST) return denied('That extension action is not supported.');
  try {
    const text = action===OPEN
      ? (deps.open(st)===true ? 'Opened Extensions settings.' : '')
      : localInventory(deps.records());
    if (!text) return denied('Could not open Extensions settings.');
    return {ok:true,model:'dexi-local',text};
  } catch {
    return denied(action===OPEN ? 'Could not open Extensions settings.' : 'Could not read the installed extensions.');
  }
}

// Only `result` accompanies the native tool response to the provider. Local
// display must go to a separate trusted renderer path as a `dexi-local` reply.
function runExtensionTool(st, args, deps) {
  if (!args || typeof args!=='object' || Array.isArray(args) ||
      Object.keys(args).length!==1 || !Object.hasOwn(args,'action') ||
      (args.action!=='open' && args.action!=='list')) return denied('Choose to open Extensions settings or list the installed extensions.');
  const opened=args.action==='open';
  const local=runExtensionAction(st,opened?OPEN:LIST,deps);
  if (!local.ok) return local;
  if (opened) return {ok:true,summary:'Opened Extensions settings',result:local.text};
  return {ok:true,summary:'Displayed extensions locally',
    result:'Dexi displayed the installed extensions and their status locally. Do not claim to know specific extension names or statuses.',
    localText:local.text};
}

module.exports={OPEN,LIST,extensionSkill,parseExtensionAction,runExtensionAction,runExtensionTool};
