// aloop configuration for the Brewtiful Beans roastery demo org.
//
// The gate runs on the host, which is signed in to the `bb-roastery` scratch org.
// Agents run on the same machine. Some of them can reach the org too, so use a
// scratch org that holds only demo data.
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
    'npm run demo:check',
    'sfd deploy -d force-app -o bb-roastery',
    'sfd test -l RunLocalTests -o bb-roastery',
  ],
  maxRounds: 3,
  timeoutMs: 30 * 60 * 1000,
  worktrees: true,
};
