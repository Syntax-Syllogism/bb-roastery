import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline/promises';

export const CHECKR_PACKAGE_VERSION_ID = '04tfj000000qEV7AAM';
export const SUPPORTED_LAYERS = ['warden', 'checkr'];

export function runSf(args, { allowFailure = false } = {}) {
  const result = spawnSync('sf', args, {
    encoding: 'utf8',
    env: {
      ...process.env,
      SF_DISABLE_AUTOUPDATE: 'true',
      SF_NO_COLOR: 'true',
    },
  });

  if (result.error) {
    throw new Error(`Failed to execute sf CLI: ${result.error.message}`);
  }

  const stdout = (result.stdout || '').trim();
  const stderr = (result.stderr || '').trim();

  let parsed = null;
  if (args.includes('--json') && stdout) {
    try {
      parsed = JSON.parse(stdout);
    } catch {
      parsed = null;
    }
  }

  if (result.status !== 0 && !allowFailure) {
    const message = parsed?.message || stderr || stdout || `exit code ${result.status}`;
    throw new Error(`sf ${args.slice(0, 3).join(' ')} failed: ${message}`);
  }

  return { status: result.status, stdout, stderr, json: parsed };
}

export function deriveOrgSuffix(orgId) {
  const clean = String(orgId || '').replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
  if (!clean) {
    throw new Error('Cannot derive username suffix from an empty Organization Id.');
  }
  return clean.slice(-8);
}

export function suffixedUsername(templateUsername, orgId) {
  const suffix = deriveOrgSuffix(orgId);
  const [local, domain] = String(templateUsername).split('@');
  if (!local || !domain) {
    throw new Error(`Invalid username template: ${templateUsername}`);
  }
  return `${local}.${suffix}@${domain}`;
}

export function isAllowedOrg(orgRecord) {
  if (!orgRecord || typeof orgRecord !== 'object') {
    return { allowed: false, reason: 'Organization query returned no record.' };
  }
  const isSandbox = orgRecord.IsSandbox === true;
  const orgType = orgRecord.OrganizationType || 'Unknown';
  const hasTrialExpiration =
    orgRecord.TrialExpirationDate !== null &&
    orgRecord.TrialExpirationDate !== undefined &&
    String(orgRecord.TrialExpirationDate).trim() !== '';

  if (isSandbox && hasTrialExpiration) {
    return { allowed: true, kind: 'scratch org' };
  }
  if (!isSandbox && orgType === 'Developer Edition') {
    return { allowed: true, kind: 'Developer Edition' };
  }

  return {
    allowed: false,
    reason:
      `Refusing to modify org of type "${orgType}" (IsSandbox=${isSandbox}, ` +
      `TrialExpirationDate=${orgRecord.TrialExpirationDate ?? 'null'}). ` +
      'Only scratch orgs and Developer Edition orgs are allowed.',
  };
}

export function assertAllowedOrg(orgRecord) {
  const check = isAllowedOrg(orgRecord);
  if (!check.allowed) {
    throw new Error(check.reason);
  }
  return check.kind;
}

export function aliasExists(alias, { runSfFn = runSf } = {}) {
  const res = runSfFn(['alias', 'list', '--json']);
  const rows = res.json?.result || [];
  return rows.some((entry) => entry.alias === alias);
}

export function createScratchOrg(alias, definitionFile, { runSfFn = runSf } = {}) {
  if (aliasExists(alias, { runSfFn })) {
    throw new Error(
      `Alias "${alias}" already exists. Remove it or omit --create to reuse it.`
    );
  }
  runSfFn([
    'org',
    'create',
    'scratch',
    '--definition-file',
    definitionFile,
    '--alias',
    alias,
    '--duration-days',
    '30',
    '--wait',
    '15',
    '--json',
  ]);
}

export function getOrgInfo(alias, { runSfFn = runSf } = {}) {
  const display = runSfFn(['org', 'display', '--target-org', alias, '--json']);
  const username = display.json?.result?.username;
  const query = runSfFn([
    'data',
    'query',
    '--target-org',
    alias,
    '--query',
    'SELECT Id, IsSandbox, OrganizationType, TrialExpirationDate FROM Organization LIMIT 1',
    '--json',
  ]);
  const orgRecord = query.json?.result?.records?.[0];
  const kind = assertAllowedOrg(orgRecord);
  return {
    alias,
    username: username || '(unknown)',
    orgId: orgRecord.Id,
    kind,
    orgRecord,
  };
}

export async function confirmOrg(orgInfo, { yes = false, input = process.stdin, output = process.stdout } = {}) {
  output.write(`Target org: ${orgInfo.alias} (${orgInfo.kind})\n`);
  output.write(`Username:   ${orgInfo.username}\n`);
  if (yes) {
    return true;
  }
  if (!input.isTTY) {
    throw new Error('Refusing to proceed without interactive confirmation. Re-run with --yes.');
  }
  const rl = createInterface({ input, output });
  try {
    const answer = (await rl.question('Proceed? [y/N] ')).trim().toLowerCase();
    return answer === 'y' || answer === 'yes';
  } finally {
    rl.close();
  }
}

export function getFreeLicenses(alias, licenseName, { runSfFn = runSf } = {}) {
  const safeName = licenseName.replace(/'/g, "\\'");
  const res = runSfFn([
    'data',
    'query',
    '--target-org',
    alias,
    '--query',
    `SELECT Name, TotalLicenses, UsedLicenses FROM UserLicense WHERE Name = '${safeName}' LIMIT 1`,
    '--json',
  ]);
  const rec = res.json?.result?.records?.[0];
  if (!rec) {
    return 0;
  }
  return Math.max(0, Number(rec.TotalLicenses || 0) - Number(rec.UsedLicenses || 0));
}

export function isPackageInstalled(alias, versionId, { runSfFn = runSf } = {}) {
  const res = runSfFn(['package', 'installed', 'list', '--target-org', alias, '--json']);
  const rows = res.json?.result || [];
  return rows.some((row) => row.SubscriberPackageVersionId === versionId);
}

export function installCheckrPackage(alias, { runSfFn = runSf, log = console.log } = {}) {
  log(`CheckR layer package: unlocked package version ${CHECKR_PACKAGE_VERSION_ID} (admins-only access).`);
  if (isPackageInstalled(alias, CHECKR_PACKAGE_VERSION_ID, { runSfFn })) {
    log('CheckR package already installed; skipping.');
    return false;
  }
  log(`Installing CheckR (${CHECKR_PACKAGE_VERSION_ID}) into ${alias}...`);
  runSfFn([
    'package',
    'install',
    '--package',
    CHECKR_PACKAGE_VERSION_ID,
    '--target-org',
    alias,
    '--security-type',
    'AdminsOnly',
    '--wait',
    '20',
    '--publish-wait',
    '10',
    '--no-prompt',
    '--json',
  ]);
  return true;
}

export function deployMetadata(alias, sourceDir, { runSfFn = runSf } = {}) {
  runSfFn([
    'project',
    'deploy',
    'start',
    '--source-dir',
    sourceDir,
    '--target-org',
    alias,
    '--wait',
    '15',
    '--json',
  ]);
}

export function assignPermissionSet(alias, permsetName, { onBehalfOf, runSfFn = runSf } = {}) {
  const args = ['org', 'assign', 'permset', '--name', permsetName, '--target-org', alias, '--json'];
  if (onBehalfOf) {
    args.push('--on-behalf-of', onBehalfOf);
  }
  runSfFn(args, { allowFailure: true });
}
