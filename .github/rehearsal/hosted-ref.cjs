'use strict';
// Shared by the synthetic, non-publishing updater rehearsal only. The public
// release workflow does not import this module. Refuse tags, PR and main refs.
// This temporary public review ref is restricted to a push in the owning repo.
const REVIEW_REF = 'refs/heads/review/dec07-native-qa';
const REHEARSAL_REFS = new Set([
  'refs/heads/mock', 'refs/heads/S1', 'refs/heads/beta', 'refs/heads/alpha',
  'refs/heads/s1-github-update-rehearsal', 'refs/heads/release/public-readiness', REVIEW_REF,
]);
function requireHostedRehearsal(env = process.env) {
  if (env.GITHUB_ACTIONS !== 'true' || env.CI !== 'true' || !REHEARSAL_REFS.has(env.GITHUB_REF) ||
      (env.GITHUB_REF === REVIEW_REF && (env.GITHUB_EVENT_NAME !== 'push' ||
        env.GITHUB_REPOSITORY !== 'DarrelX4739/Dexerion_Source'))) {
    throw new Error('Expected a hosted, non-publishing update rehearsal branch');
  }
}
if (require.main === module) {
  try { requireHostedRehearsal(); }
  catch (err) { console.error(err.message); process.exitCode = 1; }
}
module.exports = { requireHostedRehearsal };
