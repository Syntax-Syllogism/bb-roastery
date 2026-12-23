import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';

export const CHECKR_PACKAGE_VERSION_ID = '04tfj000000qEV7AAM';
export const CHECKR_PACKAGE_NAME_RE = /^checkr(?:\s|$|[-_])/i;
export const SUPPORTED_LAYERS = ['warden', 'checkr'];

// sf reports a failed deploy with no top-level message, and prints its update
// notice on stderr. Look for the component errors first so the real cause shows.
export function describeSfFailure({ parsed = null, stdout = '', stderr = '', status = null } = {}) {
  const details = parsed?.result?.details || {};
  const problems = [details.componentFailures, details.runTestResult?.failures]
    .flat()
    .filter(Boolean)
    .map((f) => {
      const name = [f.componentType, f.fullName || f.name].filter(Boolean).join(' ');
      return `${name || 'component'}: ${f.problem || f.message || 'unknown error'}`;
    });
  if (problems.length > 0) {
    const shown = problems.slice(0, 10).map((line) => `\n  - ${line}`);
    const more = problems.length > 10 ? `\n  (${problems.length - 10} more)` : '';
    return `${problems.length} component error${problems.length === 1 ? '' : 's'}${shown.join('')}${more}`;
  }
  const usefulStderr = stderr
    .split('\n')
    .filter((line) => !/update available from/i.test(line))
    .join('\n')
    .trim();
  return parsed?.message || parsed?.result?.errorMessage || usefulStderr || stdout || `exit code ${status}`;
}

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
    const message = describeSfFailure({ parsed, stdout, stderr, status: result.status });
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

export function preflightCreateScratchOrg(alias, definitionFile, { runSfFn = runSf } = {}) {
  if (!existsSync(definitionFile)) {
    throw new Error(`Scratch org definition file not found: ${definitionFile}`);
  }
  try {
    JSON.parse(readFileSync(definitionFile, 'utf8'));
  } catch (err) {
    throw new Error(`Invalid JSON in scratch org definition file ${definitionFile}: ${err.message}`);
  }
  if (aliasExists(alias, { runSfFn })) {
    throw new Error(
      `Alias "${alias}" already exists. To reuse that org, omit --create. ` +
        `If it points to an expired org, run "sf alias unset ${alias}" and try again.`
    );
  }
}

export function createScratchOrg(alias, definitionFile, { runSfFn = runSf } = {}) {
  preflightCreateScratchOrg(alias, definitionFile, { runSfFn });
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

export async function confirmCreate(
  alias,
  definitionFile,
  { yes = false, input = process.stdin, output = process.stdout } = {}
) {
  output.write(`Create scratch org: ${alias} (30 days, from ${definitionFile})\n`);
  output.write('Warning: This consumes a Dev Hub scratch org slot.\n');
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

export function findInstalledCheckrPackage(
  alias,
  { expectedPackageId = null, runSfFn = runSf } = {}
) {
  const res = runSfFn(['package', 'installed', 'list', '--target-org', alias, '--json']);
  const rows = res.json?.result || [];
  if (expectedPackageId) {
    const byId = rows.find((row) => row.SubscriberPackageId === expectedPackageId);
    if (byId) {
      return byId;
    }
  }
  const byVersion = rows.find((row) => row.SubscriberPackageVersionId === CHECKR_PACKAGE_VERSION_ID);
  if (byVersion) {
    return byVersion;
  }
  return (
    rows.find((row) => CHECKR_PACKAGE_NAME_RE.test(String(row.SubscriberPackageName || '').trim())) ||
    null
  );
}

export function formatInstalledPackage(pkgRow) {
  if (!pkgRow || typeof pkgRow !== 'object') {
    return 'unknown';
  }
  const parts = [];
  if (pkgRow.SubscriberPackageName) {
    parts.push(pkgRow.SubscriberPackageName);
  }
  if (pkgRow.SubscriberPackageVersionNumber) {
    parts.push(`v${pkgRow.SubscriberPackageVersionNumber}`);
  }
  if (pkgRow.SubscriberPackageVersionId) {
    parts.push(pkgRow.SubscriberPackageVersionId);
  }
  return parts.join(' ') || 'unknown';
}

export function assertCompatibleCheckrPackage(
  installedCheckr,
  { hasDemoState = false, required = false, alias = null } = {}
) {
  if (!installedCheckr) {
    if (required) {
      const target = alias ? ` on ${alias}` : '';
      throw new Error(
        `Refusing --reset --with checkr because CheckR (${CHECKR_PACKAGE_VERSION_ID}) is not installed${target}. ` +
          'Run without --reset first to install the CheckR layer, or omit --with checkr.'
      );
    }
    return;
  }
  if (installedCheckr.SubscriberPackageVersionId === CHECKR_PACKAGE_VERSION_ID) {
    return;
  }
  const installedLabel = formatInstalledPackage(installedCheckr);
  throw new Error(
    hasDemoState
      ? `Incompatible CheckR package version installed (${installedLabel}). ` +
        `This demo pins ${CHECKR_PACKAGE_VERSION_ID} and refuses to overwrite or modify the upgraded installation.`
      : `Incompatible CheckR package version already installed (${installedLabel}). ` +
        `This demo pins ${CHECKR_PACKAGE_VERSION_ID} and refuses to upgrade or claim ownership of an existing CheckR installation.`
  );
}

export function isPackageInstalled(alias, versionId, { runSfFn = runSf } = {}) {
  const res = runSfFn(['package', 'installed', 'list', '--target-org', alias, '--json']);
  const rows = res.json?.result || [];
  return rows.some((row) => row.SubscriberPackageVersionId === versionId);
}

export function installCheckrPackage(
  alias,
  { expectedPackageId = null, runSfFn = runSf, log = console.log } = {}
) {
  log(`CheckR layer package: unlocked package version ${CHECKR_PACKAGE_VERSION_ID} (admins-only access).`);
  const existing = findInstalledCheckrPackage(alias, { expectedPackageId, runSfFn });
  if (existing) {
    assertCompatibleCheckrPackage(existing, { hasDemoState: false });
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

export function queryUserId(alias, username, { runSfFn = runSf } = {}) {
  const safe = String(username).replace(/'/g, "\\'");
  const res = runSfFn([
    'data',
    'query',
    '--target-org',
    alias,
    '--query',
    `SELECT Id FROM User WHERE Username = '${safe}' LIMIT 1`,
    '--json',
  ]);
  return res.json?.result?.records?.[0]?.Id || null;
}

export function hasPermissionSetAssignment(alias, username, permsetName, { runSfFn = runSf } = {}) {
  const safeUser = String(username).replace(/'/g, "\\'");
  const safePermset = String(permsetName).replace(/'/g, "\\'");
  const res = runSfFn([
    'data',
    'query',
    '--target-org',
    alias,
    '--query',
    `SELECT Id FROM PermissionSetAssignment WHERE Assignee.Username = '${safeUser}' AND PermissionSet.Name = '${safePermset}' LIMIT 1`,
    '--json',
  ]);
  return (res.json?.result?.records || []).length > 0;
}

export function assignPermissionSet(alias, permsetName, { username, onBehalfOf, runSfFn = runSf } = {}) {
  const targetUsername = onBehalfOf || username;
  if (targetUsername && hasPermissionSetAssignment(alias, targetUsername, permsetName, { runSfFn })) {
    return false;
  }
  const args = ['org', 'assign', 'permset', '--name', permsetName, '--target-org', alias, '--json'];
  if (onBehalfOf) {
    args.push('--on-behalf-of', onBehalfOf);
  }
  const res = runSfFn(args);
  const failures = res.json?.result?.failures;
  if (Array.isArray(failures) && failures.length > 0) {
    const details = failures.map((f) => f.message || f.name || JSON.stringify(f)).join('; ');
    throw new Error(`Failed to assign permission set "${permsetName}": ${details}`);
  }
  return true;
}
