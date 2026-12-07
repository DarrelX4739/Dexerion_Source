'use strict';
// Shared by the synthetic, non-publishing updater rehearsal only. The public
// release workflow does not import this module. Refuse tags, PR and main refs.
const REHEARSAL_REFS = new Set([
  'refs/heads/mock', 'refs/heads/S1', 'refs/heads/beta', 'refs/heads/alpha',
  'refs/heads/s1-github-update-rehearsal', 'refs/heads/release/public-readiness',
]);
function requireHostedRehearsal(env = process.env) {
  if (env.GITHUB_ACTIONS !== 'true' || env.CI !== 'true' || !REHEARSAL_REFS.has(env.GITHUB_REF)) {
    throw new Error('Expected a hosted, non-publishing update rehearsal branch');
  }
}
if (require.main === module) {
  try { requireHostedRehearsal(); }
  catch (err) { console.error(err.message); process.exitCode = 1; }
}
module.exports = { requireHostedRehearsal };
