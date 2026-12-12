'use strict';

// Parse only a whole, fresh user command from the trusted sidebar. This is a
// bundled Focus Timer, not a media search or a general website blocker.
const { SOUNDS } = require('./pomodoro');
const sites = new Map(Object.entries({
  facebook:'facebook.com', instagram:'instagram.com', isntagram:'instagram.com', youtube:'youtube.com',
}));
const sounds = new Map(SOUNDS.map(s => [s,s]).concat([
  ['gidelo','glidelo'], ['white noise','white'], ['brown noise','brown'], ['ambient pad','pad'],
]));
const labels = { drizzlo:'Drizzlo', cuphaze:'Cuphaze', nodland:'Nodland', glidelo:'Glidelo',
  white:'white noise', rain:'rain', brown:'brown noise', pad:'ambient pad', off:'off' };
const host = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const unit = '(\\d{1,3})[ -]?(?:minutes?|mins?)';
const start = '(?:start|set(?: up)?) (?:me )?(?:(?:a|the|my) )?';
const name = '(?:pomodoro(?: timer)?|focus (?:timer|session)|timer)';
const pair = unit+' (?:of )?(?:work|focus)(?:\\s*[,/]\\s*|\\s+)(?:(?:and then|and|then|with|followed by)\\s+)?(?:a )?'+unit+' (?:of )?break';
const leading = new RegExp('^'+start+name+' (?:for |with )?'+pair+'(?:$|(?=[ ,]))');
const trailing = new RegExp('^'+start+pair+' '+name+'(?:$|(?=[ ,]))');
const conversationStart = new RegExp('^'+start+unit+' (?:of )?'+name+
  '(?: work session)? (?:with|and) (?:a )?'+unit+' (?:of )?break(?:$|(?=[ ,.;]))');
const help = error => ({error});
function parse(text, { conversational = false, explicitSessionOnly = false } = {}) {
  if (typeof text !== 'string' || text.length > 500 || /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(text)) return null;
  let t = text.trim().toLowerCase().replace(/^(?:(?:ok(?:ay)?,?|hey dexi,?|dexi,?|(?:can|could|would) you|please|help me)\s+){1,5}/,'')
    .replace(/(?:,?\s+please)?[.!?]?$/,'').trim();
  const explicit = conversational && conversationStart.exec(t);
  const match = explicit || (!explicitSessionOnly && (leading.exec(t) || trailing.exec(t)));
  if (!match) return null;
  const workMin = Number(match[1]), breakMin = Number(match[2]);
  if (!workMin || workMin > 180 || !breakMin || breakMin > 60)
    return help('Choose 1–180 minutes of work and 1–60 minutes of break. No timer was started.');
  const plan = {workMin,breakMin};
  t = t.slice(match[0].length).trim().replace(conversational ? /^[,.;]\s*/ : /^,\s*/, '');
  if (conversational) t = t.replace(/\s+(?:during (?:focus|work)|while (?:i work|focusing))$/, '');
  if (!t) return plan;
  // Anchored clauses in either order; only accept all alternatives, never
  // silently apply the valid prefix of an unknown or negated action.
  const clauses = t.replace(/^(?:and |while |with )/,'').split(/(?:\s*,\s*|\s+)(?:(?:and|then)\s+)?(?=(?:block(?:ing)?|play(?:ing)?)\s)/);
  if (clauses.length > 2) return help('Please use one list of sites and one built-in sound. No timer was started.');
  for (const clause of clauses) {
    const op = /^(block(?:ing)?|play(?:ing)?)\s+(.+)$/.exec(clause.trim());
    if (!op) return help('I couldn’t match those focus options. No timer was started.');
    if (op[1].startsWith('block')) {
      const words = op[2].replace(/,\s*(?:and\s+)?|\s+and\s+/g,' ').trim().split(/\s+/);
      if (plan.blocklist || words.length > 12) return help('Choose up to 12 sites to block. No timer was started.');
      const list = words.map(w => sites.get(w) || (w.length<=253 && host.test(w) ? w.replace(/^www\./,'') : ''));
      if (list.some(w=>!w)) return help('I couldn’t identify every site. Use domain names such as facebook.com. No timer was started.');
      plan.blocklist = [...new Set(list)];
    } else {
      const choices = op[2].split(/\s+or\s+/);
      if (plan.sound || choices.length > 4 || choices.some(s=>!sounds.has(s)))
        return help('Choose a built-in sound such as Drizzlo or Glidelo. No timer was started.');
      // “A or B” explicitly gives us a choice. Prefer the first one.
      plan.sound = sounds.get(choices[0]);
    }
  }
  return plan;
}
function execute(plan,timer) {
  if (plan.error) return plan.error;
  const {workMin,breakMin,sound,blocklist} = plan;
  const state = timer.startSession('work', {
    workMin, breakMin, ...(sound ? {sound} : {}),
    ...(blocklist ? {blocklist:[...new Set([...timer.savedConfig().blocklist,...blocklist])]} : {}),
  });
  if (!state) return 'A Focus Timer is already active. Resume or reset it before starting another session.';
  return 'Started a '+plan.workMin+'-minute work timer with a '+plan.breakMin+'-minute break.'+
    (plan.blocklist ? ' Blocked during work: '+plan.blocklist.join(', ')+'.' : '')+
    (plan.sound ? ' Sound: '+labels[plan.sound]+'.' : '');
}
module.exports = {parse,execute};
