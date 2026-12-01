// aloop configuration for the Brewtiful Beans roastery demo org.
//
// The gate runs on the host, which is authorised to the `bb-roastery` scratch
// org; the agents themselves have no network or Salesforce auth.
// Engines match ~/projects/syntax-syllogism/aloop/loop.config.mjs.
export default {
  baseBranch: 'main',
  branchPrefix: 'feat/',
  remote: 'origin',
  engines: {
    default: { name: 'codex', model: 'gpt-6.2-sol', effort: 'medium' },
    review: { name: 'codex', model: 'gpt-6-luna', effort: 'high' },
    'pr-description': { name: 'claude', model: 'claude-haiku-5-5', effort: 'high' },
    docs: { name: 'claude', model: 'claude-haiku-5-5', effort: 'high' },
  },
  phases: ['implement', 'docs', 'gate', 'review', 'address', 'pr-description', 'publish'],
  gate: [
    'sfd deploy -d force-app -o bb-roastery',
    'sfd test -n GiftSubscriptionRenewalServiceTest -o bb-roastery',
  ],
  maxRounds: 3,
  timeoutMs: 30 * 60 * 1000,
  worktrees: true,
};
