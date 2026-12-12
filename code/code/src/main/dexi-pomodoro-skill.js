'use strict';

// AI proposals are validated again in the main process, independently of the
// provider schema. The existing timer owns playback, persistence and blocking.
const { SOUNDS } = require('./pomodoro');
const { normalizeDomain } = require('./site-policy');

const LIMITS = { workMin:[1,180], breakMin:[1,60], volume:[0,100] };
const startTimings=['now','scheduled','unclear'];
const noScheduledStart='I can’t schedule the Focus Timer to start later. No timer was started. Ask me to start it when you’re ready.';
function startTimingProblem({action,startTiming}) {
  if (action!=='start' || startTiming===undefined || startTiming==='now') return '';
  return startTiming==='scheduled' ? noScheduledStart :
    'Should I start the Focus Timer now? Dexerion can’t schedule it for later. No timer was started.';
}
const labels = { drizzlo:'Drizzlo', cuphaze:'Cuphaze', nodland:'Nodland', glidelo:'Glidelo',
  white:'White noise', rain:'Rain', brown:'Deep hum', pad:'Ambient pad', off:'Silent' };
const verbs = { status:'Check', start:'Start', pause:'Pause', resume:'Resume', skip:'Skip a phase of',
  reset:'Reset', configure:'Change defaults for', block:'Add blocked sites to', unblock:'Remove blocked sites from' };

function validatePomodoroSkill(params) {
  if (!params || !Object.hasOwn(verbs, params.action)) return null;
  const {action} = params;
  const config = ['workMin','breakMin','sound','volume'];
  const allowed = action === 'start' ? [...config,'phase','sites','startTiming'] :
    action === 'configure' ? config : ['block','unblock'].includes(action) ? ['sites'] : [];
  if (Object.keys(params).some(key => key !== 'action' && !allowed.includes(key))) return null;
  if (Object.hasOwn(params,'startTiming') && !startTimings.includes(params.startTiming)) return null;
  const patch = {};
  for (const key of config) if (params[key] !== undefined) {
    const value = params[key];
    if (key === 'sound' ? !SOUNDS.includes(value) :
        !Number.isInteger(value) || value < LIMITS[key][0] || value > LIMITS[key][1]) return null;
    patch[key] = value;
  }
  if (action === 'configure' && !Object.keys(patch).length) return null;
  const phase = params.phase ?? 'work';
  if (!['work','break'].includes(phase)) return null;
  let sites = [];
  if (params.sites !== undefined) {
    if (typeof params.sites !== 'string' || params.sites.length > 500) return null;
    const list = params.sites.split(',').map(s => s.trim());
    if (list.length > 12 || list.some(s => !s || /[\s@*]/.test(s))) return null;
    sites = [...new Set(list.map(normalizeDomain))];
    if (sites.some(d => !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(d) || d.length > 253)) return null;
  }
  if (['block','unblock'].includes(action) && !sites.length) return null;
  return {action,phase,patch,sites,...(params.startTiming===undefined ? {} : {startTiming:params.startTiming})};
}

function controls(patch) {
  const {workMin,breakMin,sound,volume} = patch;
  return [workMin !== undefined && (workMin + ' min work'), breakMin !== undefined && (breakMin + ' min break'),
    sound !== undefined && labels[sound], volume !== undefined && ('volume ' + volume + '%')].filter(Boolean).join(', ');
}

function describePomodoroSkill(command) {
  const {action,phase,patch,sites} = command;
  const title = verbs[action] + ' the Focus Timer?';
  const settings = controls(patch);
  const domains = sites.join(', ');
  let detail = 'This affects the shared Focus Timer across Dexerion windows.';
  if (action === 'start') detail = 'Starts now when you approve, not on a schedule. Start ' + phase + (settings ? ': ' + settings : '') +
    (domains ? '. Also block during work: ' + domains : '') + '. Applies across Dexerion windows. Saved defaults stay unchanged.';
  if (action === 'configure') detail = 'Save these defaults: ' + settings + '. This does not restart the current countdown.';
  if (action === 'block' || action === 'unblock') detail = (action === 'block' ? 'Add ' : 'Remove ') + domains + ' in the saved work-phase blocklist for Dexerion.';
  if (action === 'status') detail = 'Show local timer status, settings and up to 12 blocked domains in this chat. No timer data is sent to the provider.';
  if (['configure','block','unblock'].includes(action)) detail += ' This is the shared timer across Dexerion windows.';
  return {title,detail};
}

const staleTimerApproval = 'The Focus Timer changed before approval. Nothing changed. Ask again to control the current timer.';
function bindPomodoroApproval(command, timer) {
  return ['pause','resume','skip','reset'].includes(command.action) ? timer.captureControlApproval() : null;
}

function executePomodoroSkill(command, timer, basic) {
  const {action,phase,patch,sites} = command;
  const timingProblem=startTimingProblem(command);
  if (timingProblem) return {ok:false,error:timingProblem};
  let current = timer.state();
  if (action === 'start') {
    if (current.phase !== 'idle') return {ok:false,error:'A focus phase is already active or queued. Resume or reset it before starting another.'};
    current = timer.startSession(phase, {...patch,...(sites.length ? {blocklist:[...new Set([...current.blocklist,...sites])]} : {})});
  } else if (action === 'configure' || action === 'block' || action === 'unblock') {
    current = action === 'configure' ? timer.configureSaved(patch) : timer.changeSavedBlocklist(action,sites);
    if (!current) return {ok:false,error:'Dexerion couldn’t save the Focus Timer settings. Nothing changed.'};
  } else if (action !== 'status') {
    const result = basic(action);
    if (!result.ok) return result;
    current = timer.state();
  }
  if (!current) return {ok:false,error:'The timer could not be started.'};
  const seconds = Math.ceil(current.remainMs / 1000);
  let result = current.phase === 'idle' ? 'The Focus Timer is idle.' : 'The ' + current.phase + ' phase is ' +
    (current.running ? 'running' : 'paused or queued') + ' with ' + Math.floor(seconds/60) + ':' + String(seconds%60).padStart(2,'0') + ' remaining.';
  if (action === 'status' || action === 'configure' || (action === 'start' && Object.keys(patch).length)) result += ' ' + controls(action === 'status' ? current : patch) + '.';
  if (action === 'start' && sites.length) result += ' Added to the work blocklist for this session: ' + sites.join(', ') + '.';
  if (action === 'status') result += ' Work-phase blocklist: ' + (current.blocklist.slice(0,12).join(', ') || 'none') + (current.blocklist.length > 12 ? ' (first 12)' : '') + '.';
  if (action === 'block' || action === 'unblock') result += ' ' + (action === 'block' ? 'Added ' : 'Removed ') + sites.join(', ') + ' in the saved work blocklist.';
  return {ok:true,result,summary: action === 'start' ? 'Started the Focus Timer' : action === 'status' ? 'Checked the Focus Timer' : 'Updated the Focus Timer'};
}
module.exports = {validatePomodoroSkill, describePomodoroSkill, bindPomodoroApproval, staleTimerApproval, executePomodoroSkill, startTimingProblem, noScheduledStart};
