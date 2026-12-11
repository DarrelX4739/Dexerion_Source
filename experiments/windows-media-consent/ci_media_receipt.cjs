'use strict';

// Exact public projection for synthetic consent QA. Never echo the raw receipt.
const fs = require('node:fs');

const MODELED = Object.freeze([
  Object.freeze(['stock_audio_overlap',     true, false, 'allowed', 'denied']),
  Object.freeze(['candidate_audio_overlap', true, true,  'denied',  'allowed']),
  Object.freeze(['candidate_video_overlap', true, true,  'allowed', 'denied']),
  Object.freeze(['candidate_dismiss_overlap', true, false, 'denied', 'denied']),
  Object.freeze(['candidate_single_audio', false, false, 'allowed', null]),
  Object.freeze(['candidate_single_video', false, false, 'allowed', null]),
  Object.freeze(['candidate_combined',     false, false, 'allowed', null]),
]);

const STOP = new Set([
  'unsupported_host', 'stock_launch_unverified', 'candidate_launch_unverified',
  'synthetic_trigger_unverified', 'prompt_missing', 'prompt_ownership_unverified',
  'consent_outcome_unverified', 'cleanup_unverified',
]);

function requireThat(yes) {
  if (!yes) throw new Error('consent projection refused');
}

function hasKeys(obj, keys) {
  return obj !== null && typeof obj === 'object' && Object.getPrototypeOf(obj) === Object.prototype &&
    Object.keys(obj).length === keys.length && keys.every(key => Object.hasOwn(obj, key));
}

function project(data, nativeExit) {
  requireThat(hasKeys(data, ['status', 'stage', 'cases']));
  requireThat(Array.isArray(data.cases) && data.cases.length <= MODELED.length);
  const cases = data.cases.map((row, i) => {
    const [id, overlapping, secondOwned, firstOutcome, secondOutcome] = MODELED[i];
    requireThat(hasKeys(row, ['case', 'firstOwned', 'secondInvokedWhileFirst', 'secondOwned',
      'fakeDeviceSandbox', 'firstOutcome', 'secondOutcome']));
    requireThat(row.case === id && row.firstOwned === true && row.fakeDeviceSandbox === true &&
      row.secondInvokedWhileFirst === overlapping && row.secondOwned === secondOwned &&
      row.firstOutcome === firstOutcome && row.secondOutcome === secondOutcome);
    return {case: id, firstOwned: true, secondInvokedWhileFirst: overlapping, secondOwned,
      fakeDeviceSandbox: true, firstOutcome, secondOutcome};
  });
  if (data.status === 'HOLD') {
    requireThat(STOP.has(data.stage));
    return {status:'HOLD', stage:data.stage, cases};
  }
  requireThat(data.status === 'PASS' && data.stage === 'complete' &&
    nativeExit === 0 && cases.length === MODELED.length);
  return {status:'PASS', stage:'complete', cases};
}

function readCompact(file) {
  requireThat(fs.lstatSync(file).isFile());
  const fd = fs.openSync(file, 'r');
  try {
    const bytes = Buffer.alloc(4097);
    const stat = fs.fstatSync(fd);
    requireThat(stat.isFile() && stat.size > 0 && stat.size <= 4096);
    const n = fs.readSync(fd, bytes, 0, bytes.length, 0);
    requireThat(n === stat.size && bytes.subarray(0, n).every(c => c < 128));
    const raw = bytes.subarray(0, n).toString('ascii').replace(/\r?\n$/, '');
    const decoded = JSON.parse(raw);
    // Equality also refuses duplicate keys and overbroad encodings.
    requireThat(JSON.stringify(decoded) === raw);
    return decoded;
  } finally {
    fs.closeSync(fd);
  }
}

function run(args) {
  let out;
  try {
    requireThat(args.length === 2 && /^-?(?:0|[1-9][0-9]{0,9})$/.test(args[1]));
    out = project(readCompact(args[0]), Number(args[1]));
  } catch {
    out = {status:'HOLD', stage:'receipt_missing_or_rejected', cases:[]};
  }
  console.log('DEX_MEDIA_QA_RECEIPT ' + JSON.stringify(out));
  return out.status === 'PASS' ? 0 : 1;
}

if (require.main === module) process.exitCode = run(process.argv.slice(2));
module.exports = { MODELED, project, readCompact };
