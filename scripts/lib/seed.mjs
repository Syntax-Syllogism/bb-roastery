import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CHECKR_PACKAGE_VERSION_ID,
  assertCompatibleCheckrPackage,
  assignPermissionSet,
  deriveOrgSuffix,
  findInstalledCheckrPackage,
  getFreeLicenses,
  hasPermissionSetAssignment,
  queryUserId,
  runSf,
  suffixedUsername,
} from './org.mjs';

export const DEMO_KEY_PREFIX = 'bb-';
export const CHECKR_TEMPLATE_DEVELOPER_NAME = 'Wholesale_Buyer_Onboarding';
export const CHECKR_DEMO_TEMPLATE_MARKER = '[bb-demo:wholesale-buyer-onboarding]';

const CHECKR_READER_USERNAME = 'alex@brewtiful-beans.example';

const WARDEN_USER_SPECS = {
  Maya: {
    permsets: ['Sales_Console', 'Service_Console', 'Data_Export'],
    absentPermsets: ['Reports_Viewer'],
    groups: ['Sales_Team', 'Support_Cases'],
    absentGroups: [],
  },
  Alex: {
    permsets: ['Sales_Console', 'Reports_Viewer'],
    absentPermsets: ['Service_Console', 'Data_Export'],
    groups: ['Sales_Team'],
    absentGroups: ['Support_Cases'],
  },
};

// A new Developer edition org has one spare Salesforce license and three
// Salesforce Platform licenses. Maya works cases, so she needs the first kind.
// Alex only works accounts and reports, which a Platform license covers.
const WARDEN_PROFILE_LICENSES = {
  'BB Seasonal': 'Salesforce',
  'BB Seasonal Platform': 'Salesforce Platform',
};

export function readWardenHires(repoRoot) {
  return JSON.parse(readFileSync(join(repoRoot, 'layers/warden/data/hires.json'), 'utf8')).users;
}

// Usernames are unique across all of Salesforce, so each org gets its own
// suffix. Write copies of the Warden input files with this org's usernames so
// the tour commands work as printed.
export function writeWardenTourFiles(repoRoot, orgId, { outDir = join(repoRoot, '.demo') } = {}) {
  const users = readWardenHires(repoRoot).map((hire) => ({
    ...hire,
    Username: suffixedUsername(hire.Username, orgId),
  }));
  mkdirSync(outDir, { recursive: true });
  const write = (name, list) =>
    writeFileSync(join(outDir, name), `${JSON.stringify({ users: list }, null, 2)}\n`, 'utf8');
  write('hires.json', users);
  write('maya.json', users.filter((user) => user.FirstName === 'Maya'));
  return users;
}

export function resolveDateOffset(baseDate, offsetDays) {
  const d = new Date(Date.UTC(baseDate.getUTCFullYear(), baseDate.getUTCMonth(), baseDate.getUTCDate()));
  d.setUTCDate(d.getUTCDate() + offsetDays);
  return d.toISOString().slice(0, 10);
}

export function soqlInClause(values) {
  return values.map((v) => `'${String(v).replace(/'/g, "\\'")}'`).join(', ');
}

export function csvEscape(value) {
  if (value === null || value === undefined) {
    return '';
  }
  const str = String(value);
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function toCsv(columns, rows) {
  const header = columns.join(',');
  const lines = rows.map((row) => columns.map((col) => csvEscape(row[col])).join(','));
  return `${[header, ...lines].join('\n')}\n`;
}

export function buildAccountUpserts(accounts, { includeRegion = false } = {}) {
  return [...accounts]
    .sort((a, b) => a.Demo_Key__c.localeCompare(b.Demo_Key__c))
    .map((acct) => {
      const row = {
        Demo_Key__c: acct.Demo_Key__c,
        Name: acct.Name,
        Industry: acct.Industry,
        Type: acct.Type || '',
      };
      if (includeRegion) {
        row.Region__c = acct.Region__c || '';
      }
      return row;
    });
}

export function buildSubscriptionUpserts(subscriptions, accountIdByKey, baseDate = new Date()) {
  return [...subscriptions]
    .sort((a, b) => a.Demo_Key__c.localeCompare(b.Demo_Key__c))
    .map((sub) => {
      const accountId = accountIdByKey.get(sub.AccountKey);
      if (!accountId) {
        throw new Error(`Account Demo_Key__c "${sub.AccountKey}" not found for subscription ${sub.Name}.`);
      }
      return {
        Demo_Key__c: sub.Demo_Key__c,
        Name: sub.Name,
        Account__c: accountId,
        Status__c: sub.Status__c,
        Renewal_Amount__c: sub.Renewal_Amount__c,
        Gift_End_Date__c:
          sub.giftEndDateOffsetDays !== undefined
            ? resolveDateOffset(baseDate, sub.giftEndDateOffsetDays)
            : '',
        Next_Renewal_Date__c:
          sub.nextRenewalDateOffsetDays !== undefined
            ? resolveDateOffset(baseDate, sub.nextRenewalDateOffsetDays)
            : '',
        Last_Renewed_On__c:
          sub.lastRenewedOnOffsetDays !== undefined
            ? resolveDateOffset(baseDate, sub.lastRenewedOnOffsetDays)
            : '',
        Paused_Until__c:
          sub.pausedUntilOffsetDays !== undefined
            ? resolveDateOffset(baseDate, sub.pausedUntilOffsetDays)
            : '',
        Needs_Approval__c: Boolean(sub.Needs_Approval__c),
        Receipt_Sent__c: Boolean(sub.Receipt_Sent__c),
      };
    });
}

export function assertDemoKeyRecord(record, objectName, allowedKeys = null) {
  const key = record?.Demo_Key__c;
  if (typeof key !== 'string' || !key.startsWith(DEMO_KEY_PREFIX)) {
    throw new Error(
      `Safety stop: refusing to delete ${objectName} record ${record?.Id ?? '(unknown)'} without a "${DEMO_KEY_PREFIX}" Demo_Key__c.`
    );
  }
  if (allowedKeys && !allowedKeys.has(key)) {
    throw new Error(
      `Safety stop: refusing to delete ${objectName} record ${record?.Id ?? '(unknown)'} with out-of-scope Demo_Key__c "${key}".`
    );
  }
}

function assertBulkResultOk(res, operation, sobject) {
  const result = res?.json?.result;
  if (!result) {
    return;
  }
  const jobInfo = result.jobInfo || result;
  const failedCount = Number(jobInfo.numberRecordsFailed ?? result.numberRecordsFailed ?? 0);
  const failedResults = Array.isArray(result.failedResults) ? result.failedResults : [];
  const state = jobInfo.state || result.state;
  if (state === 'Failed' || state === 'Aborted' || failedCount > 0 || failedResults.length > 0) {
    const sample = failedResults
      .slice(0, 3)
      .map((r) => r.sf__Error || r.error || JSON.stringify(r))
      .join('; ');
    throw new Error(
      `Bulk ${operation} on ${sobject} reported failures (state=${state || 'unknown'}, failed=${failedCount || failedResults.length})${sample ? `: ${sample}` : ''}`
    );
  }
}

export function bulkUpsert(alias, sobject, columns, rows, { runSfFn = runSf } = {}) {
  if (rows.length === 0) {
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), 'bb-demo-'));
  const filePath = join(dir, `${sobject}.csv`);
  try {
    writeFileSync(filePath, toCsv(columns, rows), 'utf8');
    const res = runSfFn([
      'data',
      'upsert',
      'bulk',
      '--sobject',
      sobject,
      '--external-id',
      'Demo_Key__c',
      '--file',
      filePath,
      '--target-org',
      alias,
      '--wait',
      '5',
      '--json',
    ]);
    assertBulkResultOk(res, 'upsert', sobject);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function queryAccountIdsByDemoKey(alias, keys, { runSfFn = runSf } = {}) {
  const map = new Map();
  if (!keys || keys.length === 0) {
    return map;
  }
  const res = runSfFn([
    'data',
    'query',
    '--target-org',
    alias,
    '--query',
    `SELECT Id, Demo_Key__c FROM Account WHERE Demo_Key__c IN (${soqlInClause(keys)})`,
    '--json',
  ]);
  for (const rec of res.json?.result?.records || []) {
    if (rec.Demo_Key__c) {
      map.set(rec.Demo_Key__c, rec.Id);
    }
  }
  return map;
}

export function querySubscriptionKeys(alias, keys, { runSfFn = runSf } = {}) {
  const existing = new Set();
  if (!keys || keys.length === 0) {
    return existing;
  }
  const res = runSfFn([
    'data',
    'query',
    '--target-org',
    alias,
    '--query',
    `SELECT Demo_Key__c FROM Gift_Subscription__c WHERE Demo_Key__c IN (${soqlInClause(keys)})`,
    '--json',
  ]);
  for (const rec of res.json?.result?.records || []) {
    if (rec.Demo_Key__c) {
      existing.add(rec.Demo_Key__c);
    }
  }
  return existing;
}

export function seedCore(alias, { repoRoot, baseDate = new Date(), includeWardenAccounts = false, runSfFn = runSf } = {}) {
  const coreAccounts = JSON.parse(readFileSync(join(repoRoot, 'data/accounts.json'), 'utf8'));
  const subscriptions = JSON.parse(readFileSync(join(repoRoot, 'data/subscriptions.json'), 'utf8'));

  let accountsToConsider = coreAccounts;
  let accountColumns = ['Demo_Key__c', 'Name', 'Industry', 'Type'];
  if (includeWardenAccounts) {
    const wardenAccounts = JSON.parse(readFileSync(join(repoRoot, 'layers/warden/data/accounts.json'), 'utf8'));
    accountsToConsider = [...coreAccounts, ...wardenAccounts];
    accountColumns = ['Demo_Key__c', 'Name', 'Industry', 'Type', 'Region__c'];
  }

  const allAccountKeys = accountsToConsider.map((a) => a.Demo_Key__c);
  const existingAccountIds = queryAccountIdsByDemoKey(alias, allAccountKeys, { runSfFn });
  const missingAccounts = accountsToConsider.filter((a) => !existingAccountIds.has(a.Demo_Key__c));

  if (missingAccounts.length > 0) {
    bulkUpsert(
      alias,
      'Account',
      accountColumns,
      buildAccountUpserts(missingAccounts, { includeRegion: includeWardenAccounts }),
      { runSfFn }
    );
  }

  const accountIdByKey =
    missingAccounts.length > 0
      ? queryAccountIdsByDemoKey(alias, allAccountKeys, { runSfFn })
      : existingAccountIds;

  // Preserve existing subscriptions so repeat runs on a later day (or after a sweep)
  // do not change Next_Renewal_Date__c and trigger the planted before-save flow.
  const allSubKeys = subscriptions.map((s) => s.Demo_Key__c);
  const existingSubKeys = querySubscriptionKeys(alias, allSubKeys, { runSfFn });
  const missingSubs = subscriptions.filter((s) => !existingSubKeys.has(s.Demo_Key__c));

  const subColumns = [
    'Demo_Key__c',
    'Name',
    'Account__c',
    'Status__c',
    'Renewal_Amount__c',
    'Gift_End_Date__c',
    'Next_Renewal_Date__c',
    'Last_Renewed_On__c',
    'Paused_Until__c',
    'Needs_Approval__c',
    'Receipt_Sent__c',
  ];
  const subRows = buildSubscriptionUpserts(missingSubs, accountIdByKey, baseDate);
  if (subRows.length > 0) {
    bulkUpsert(alias, 'Gift_Subscription__c', subColumns, subRows, { runSfFn });
  }

  return {
    accountsSeeded: missingAccounts.length,
    accountsSkipped: accountsToConsider.length - missingAccounts.length,
    subscriptionsSeeded: subRows.length,
    subscriptionsSkipped: subscriptions.length - missingSubs.length,
  };
}

function formatSfRecordValue(value) {
  const str = String(value);
  if (str === '' || /[\s'"&()<>|;=]/.test(str)) {
    return `'${str.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
  }
  return str;
}

function queryProfileId(alias, profileName, { runSfFn = runSf } = {}) {
  const safeName = String(profileName).replace(/'/g, "\\'");
  const res = runSfFn([
    'data',
    'query',
    '--target-org',
    alias,
    '--query',
    `SELECT Id FROM Profile WHERE Name = '${safeName}' LIMIT 1`,
    '--json',
  ]);
  const profileId = res.json?.result?.records?.[0]?.Id;
  if (!profileId) {
    throw new Error(`Profile "${profileName}" not found.`);
  }
  return profileId;
}

function queryOrgUserDefaults(alias, { runSfFn = runSf } = {}) {
  const res = runSfFn([
    'data',
    'query',
    '--target-org',
    alias,
    '--query',
    'SELECT DefaultLocaleSidKey, LanguageLocaleKey, TimeZoneSidKey FROM Organization LIMIT 1',
    '--json',
  ]);
  const org = res.json?.result?.records?.[0] || {};
  return {
    localeSidKey: org.DefaultLocaleSidKey || 'en_US',
    languageLocaleKey: org.LanguageLocaleKey || 'en_US',
    timeZoneSidKey: org.TimeZoneSidKey || 'America/Los_Angeles',
    emailEncodingKey: 'UTF-8',
  };
}

function ensureUser(alias, userDef, orgId, { runSfFn = runSf, log = console.log } = {}) {
  const username = suffixedUsername(userDef.Username, orgId);
  const existingId = queryUserId(alias, username, { runSfFn });
  if (existingId) {
    log(`User ${username} already exists; reusing.`);
    return { id: existingId, username, created: false };
  }

  const profileName = userDef.profile || userDef.profileName || userDef.ProfileName;
  if (!profileName) {
    throw new Error(`User definition for ${username} is missing ProfileName.`);
  }
  const profileId = queryProfileId(alias, profileName, { runSfFn });
  const defaults = queryOrgUserDefaults(alias, { runSfFn });
  const suffix = deriveOrgSuffix(orgId);
  const communityNickname = `${String(userDef.Alias || userDef.LastName || 'user')
    .replace(/[^a-zA-Z0-9]/g, '')
    .toLowerCase()}.${suffix}`.slice(0, 40);

  const fields = {
    FirstName: userDef.FirstName,
    LastName: userDef.LastName,
    Alias: userDef.Alias,
    Email: userDef.Email,
    Username: username,
    Title: userDef.Title,
    ProfileId: profileId,
    CommunityNickname: communityNickname,
    TimeZoneSidKey: defaults.timeZoneSidKey,
    LocaleSidKey: defaults.localeSidKey,
    EmailEncodingKey: defaults.emailEncodingKey,
    LanguageLocaleKey: defaults.languageLocaleKey,
    IsActive: true,
  };
  const values = Object.entries(fields)
    .filter(([, val]) => val !== undefined && val !== null && val !== '')
    .map(([key, val]) => `${key}=${typeof val === 'boolean' ? String(val) : formatSfRecordValue(val)}`)
    .join(' ');

  // Use direct User record creation so provisioning works in both scratch orgs
  // and Developer Edition orgs (sf org create user is scratch-only).
  const createRes = runSfFn([
    'data',
    'create',
    'record',
    '--sobject',
    'User',
    '--values',
    values,
    '--target-org',
    alias,
    '--json',
  ]);
  const id = createRes.json?.result?.id || queryUserId(alias, username, { runSfFn });
  if (!id) {
    throw new Error(`Created user ${username} could not be queried back.`);
  }
  return { id, username, created: true };
}

function ensurePermissionSetAssignment(alias, userId, permsetName, { runSfFn = runSf } = {}) {
  const existing = runSfFn([
    'data',
    'query',
    '--target-org',
    alias,
    '--query',
    `SELECT Id FROM PermissionSetAssignment WHERE AssigneeId = '${userId}' AND PermissionSet.Name = '${permsetName}' LIMIT 1`,
    '--json',
  ]);
  if ((existing.json?.result?.records || []).length > 0) {
    return false;
  }
  const ps = runSfFn([
    'data',
    'query',
    '--target-org',
    alias,
    '--query',
    `SELECT Id FROM PermissionSet WHERE Name = '${permsetName}' LIMIT 1`,
    '--json',
  ]);
  const psId = ps.json?.result?.records?.[0]?.Id;
  if (!psId) {
    throw new Error(`PermissionSet "${permsetName}" not found.`);
  }
  runSfFn([
    'data',
    'create',
    'record',
    '--sobject',
    'PermissionSetAssignment',
    '--values',
    `AssigneeId=${userId} PermissionSetId=${psId}`,
    '--target-org',
    alias,
    '--json',
  ]);
  return true;
}

function removePermissionSetAssignment(alias, userId, permsetName, { runSfFn = runSf } = {}) {
  const existing = runSfFn([
    'data',
    'query',
    '--target-org',
    alias,
    '--query',
    `SELECT Id FROM PermissionSetAssignment WHERE AssigneeId = '${userId}' AND PermissionSet.Name = '${permsetName}'`,
    '--json',
  ]);
  let removed = 0;
  for (const rec of existing.json?.result?.records || []) {
    runSfFn([
      'data',
      'delete',
      'record',
      '--sobject',
      'PermissionSetAssignment',
      '--record-id',
      rec.Id,
      '--target-org',
      alias,
      '--json',
    ]);
    removed++;
  }
  return removed;
}

function ensureGroupMembership(alias, userId, groupDeveloperName, { runSfFn = runSf } = {}) {
  const groupRes = runSfFn([
    'data',
    'query',
    '--target-org',
    alias,
    '--query',
    `SELECT Id FROM Group WHERE DeveloperName = '${groupDeveloperName}' LIMIT 1`,
    '--json',
  ]);
  const groupId = groupRes.json?.result?.records?.[0]?.Id;
  if (!groupId) {
    throw new Error(`Group "${groupDeveloperName}" not found.`);
  }
  const existing = runSfFn([
    'data',
    'query',
    '--target-org',
    alias,
    '--query',
    `SELECT Id FROM GroupMember WHERE GroupId = '${groupId}' AND UserOrGroupId = '${userId}' LIMIT 1`,
    '--json',
  ]);
  if ((existing.json?.result?.records || []).length > 0) {
    return false;
  }
  runSfFn([
    'data',
    'create',
    'record',
    '--sobject',
    'GroupMember',
    '--values',
    `GroupId=${groupId} UserOrGroupId=${userId}`,
    '--target-org',
    alias,
    '--json',
  ]);
  return true;
}

function removeGroupMembership(alias, userId, groupDeveloperName, { runSfFn = runSf } = {}) {
  const existing = runSfFn([
    'data',
    'query',
    '--target-org',
    alias,
    '--query',
    `SELECT Id FROM GroupMember WHERE UserOrGroupId = '${userId}' AND Group.DeveloperName = '${groupDeveloperName}'`,
    '--json',
  ]);
  let removed = 0;
  for (const rec of existing.json?.result?.records || []) {
    runSfFn([
      'data',
      'delete',
      'record',
      '--sobject',
      'GroupMember',
      '--record-id',
      rec.Id,
      '--target-org',
      alias,
      '--json',
    ]);
    removed++;
  }
  return removed;
}

export function seedWardenLayer(alias, orgId, { repoRoot, tourDir = null, runSfFn = runSf, log = console.log } = {}) {
  const hires = readWardenHires(repoRoot);
  const neededByLicense = new Map();
  for (const hire of hires) {
    if (queryUserId(alias, suffixedUsername(hire.Username, orgId), { runSfFn })) {
      continue;
    }
    const license = WARDEN_PROFILE_LICENSES[hire.profile];
    if (!license) {
      throw new Error(`No known license for profile "${hire.profile}" in hires.json.`);
    }
    neededByLicense.set(license, (neededByLicense.get(license) || 0) + 1);
  }
  const shortages = [...neededByLicense]
    .map(([license, needed]) => ({ license, needed, free: getFreeLicenses(alias, license, { runSfFn }) }))
    .filter(({ needed, free }) => needed > free)
    .map(({ license, needed, free }) => `need ${needed} free ${license} license(s), found ${free}`);

  if (shortages.length > 0) {
    log(
      `Skipping Warden demo users: ${shortages.join('; ')}. ` +
        'Metadata and accounts were still deployed.'
    );
    return { usersSkipped: true, users: [], reconciled: 0 };
  }

  const users = [];
  let reconciled = 0;
  for (const hire of hires) {
    const user = ensureUser(alias, hire, orgId, { runSfFn, log });
    users.push(user);
    const spec = WARDEN_USER_SPECS[hire.FirstName];
    if (!spec) {
      continue;
    }
    for (const ps of spec.permsets) {
      if (ensurePermissionSetAssignment(alias, user.id, ps, { runSfFn })) {
        reconciled++;
      }
    }
    // Reconcile drifted assignments back to the intended demo state
    // (for example, removing Reports_Viewer from Maya after a drift repair).
    for (const ps of spec.absentPermsets) {
      reconciled += removePermissionSetAssignment(alias, user.id, ps, { runSfFn });
    }
    for (const grp of spec.groups) {
      if (ensureGroupMembership(alias, user.id, grp, { runSfFn })) {
        reconciled++;
      }
    }
    for (const grp of spec.absentGroups) {
      reconciled += removeGroupMembership(alias, user.id, grp, { runSfFn });
    }
  }
  const tourUsers = writeWardenTourFiles(repoRoot, orgId, tourDir ? { outDir: tourDir } : {});
  log(`Wrote .demo/hires.json and .demo/maya.json for the tour (${tourUsers.map((u) => u.Username).join(', ')}).`);
  log('Warden note: warden-base is not installed automatically; see docs/tour.md to add the grant ledger.');
  return { usersSkipped: false, users, reconciled };
}

export function getCheckrStatePath(repoRoot, orgId, stateDir) {
  const safeOrgId = String(orgId || '').replace(/[^a-zA-Z0-9]/g, '');
  const baseDir = stateDir || join(repoRoot, '.sf');
  return join(baseDir, `bb-demo-checkr-state-${safeOrgId}.json`);
}

export function readCheckrState(stateFilePath) {
  if (!existsSync(stateFilePath)) {
    return null;
  }
  return JSON.parse(readFileSync(stateFilePath, 'utf8'));
}

function writeCheckrState(stateFilePath, state) {
  mkdirSync(join(stateFilePath, '..'), { recursive: true });
  writeFileSync(stateFilePath, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
}

function grantKey(grant) {
  return `${grant.parentId}:${grant.setupEntityId}`;
}

function getTrackedAdminUsers(state) {
  const users = [];
  if (Array.isArray(state?.addedCkrAdminUsers)) {
    for (const u of state.addedCkrAdminUsers) {
      if (u && !users.includes(u)) {
        users.push(u);
      }
    }
    return users;
  }
  if (state?.assignedCkrAdmin && state?.adminUsername && !users.includes(state.adminUsername)) {
    users.push(state.adminUsername);
  }
  return users;
}

export function recordCheckrInstallIntent(orgId, { repoRoot, adminUsername = null, stateDir } = {}) {
  const stateFilePath = getCheckrStatePath(repoRoot, orgId, stateDir);
  const existing = readCheckrState(stateFilePath);
  if (existing) {
    return existing;
  }
  const state = {
    orgId,
    installOwner: 'bb-demo',
    installStatus: 'installing',
    adminUsername: adminUsername || null,
    assignedCkrAdmin: false,
    addedCkrAdminUsers: [],
    removedGrants: [],
    grantsReconciled: false,
  };
  writeCheckrState(stateFilePath, state);
  return state;
}

export function markCheckrPackageInstalled(
  orgId,
  { repoRoot, stateDir, subscriberPackageId = null, installedVersionId = null } = {}
) {
  const stateFilePath = getCheckrStatePath(repoRoot, orgId, stateDir);
  const state = readCheckrState(stateFilePath);
  if (!state) {
    return null;
  }
  let changed = false;
  if (state.installStatus === 'installing') {
    state.installStatus = 'installed';
    changed = true;
  }
  if (subscriberPackageId && state.subscriberPackageId !== subscriberPackageId) {
    state.subscriberPackageId = subscriberPackageId;
    changed = true;
  }
  if (installedVersionId && state.installedVersionId !== installedVersionId) {
    state.installedVersionId = installedVersionId;
    changed = true;
  }
  if (changed) {
    writeCheckrState(stateFilePath, state);
  }
  return state;
}

/**
 * Profile grants for the two CheckR permissions the demo takes away from System
 * Administrator. SetupEntityAccess cannot return the permission's name, so look
 * up the permissions first and match them by ID.
 */
export function queryCheckrProfileGrants(alias, { runSfFn = runSf } = {}) {
  const permRes = runSfFn([
    'data',
    'query',
    '--target-org',
    alias,
    '--query',
    "SELECT Id, DeveloperName FROM CustomPermission WHERE DeveloperName IN ('CKR_BypassGate', 'CKR_Audit_Maintenance')",
    '--json',
  ]);
  const nameById = new Map((permRes.json?.result?.records || []).map((p) => [p.Id, p.DeveloperName]));
  if (nameById.size === 0) {
    return [];
  }
  const res = runSfFn([
    'data',
    'query',
    '--target-org',
    alias,
    '--query',
    `SELECT Id, ParentId, Parent.Profile.Name, SetupEntityId FROM SetupEntityAccess WHERE Parent.IsOwnedByProfile = true AND SetupEntityId IN (${soqlInClause([...nameById.keys()])})`,
    '--json',
  ]);
  return (res.json?.result?.records || []).map((rec) => ({
    ...rec,
    developerName: nameById.get(rec.SetupEntityId) || null,
  }));
}

function assertCheckrTemplateOwnership(alias, { runSfFn = runSf } = {}) {
  const res = runSfFn([
    'data',
    'query',
    '--target-org',
    alias,
    '--query',
    `SELECT Id, CKR_Active__c, CKR_Description__c FROM CKR_ChecklistTemplate__c WHERE CKR_DeveloperName__c = '${CHECKR_TEMPLATE_DEVELOPER_NAME}' LIMIT 1`,
    '--json',
  ]);
  const existing = res.json?.result?.records?.[0];
  if (!existing) {
    return;
  }
  const desc = String(existing.CKR_Description__c || '');
  if (!desc.includes(CHECKR_DEMO_TEMPLATE_MARKER)) {
    throw new Error(
      `CheckR template collision: "${CHECKR_TEMPLATE_DEVELOPER_NAME}" already exists and is not owned by Brewtiful Beans demo ` +
        `(missing marker ${CHECKR_DEMO_TEMPLATE_MARKER}). Refusing to modify, publish, or activate it.`
    );
  }
}

export function restoreCheckrState(
  alias,
  orgId,
  { repoRoot, stateDir, runSfFn = runSf, log = console.log } = {}
) {
  const stateFilePath = getCheckrStatePath(repoRoot, orgId, stateDir);
  const state = readCheckrState(stateFilePath);
  if (!state) {
    return { restoredGrants: 0, removedCkrAdmin: false, removedCkrAdminCount: 0, removedCkrAdminUsers: [] };
  }

  let restoredGrants = 0;
  for (const grant of state.removedGrants || []) {
    const existing = runSfFn([
      'data',
      'query',
      '--target-org',
      alias,
      '--query',
      `SELECT Id FROM SetupEntityAccess WHERE ParentId = '${grant.parentId}' AND SetupEntityId = '${grant.setupEntityId}' LIMIT 1`,
      '--json',
    ]);
    if ((existing.json?.result?.records || []).length === 0) {
      runSfFn([
        'data',
        'create',
        'record',
        '--sobject',
        'SetupEntityAccess',
        '--values',
        `ParentId=${grant.parentId} SetupEntityId=${grant.setupEntityId}`,
        '--target-org',
        alias,
        '--json',
      ]);
      restoredGrants++;
    }
  }

  const removedCkrAdminUsers = [];
  let removedCkrAdminCount = 0;
  for (const username of getTrackedAdminUsers(state)) {
    const adminId = queryUserId(alias, username, { runSfFn });
    if (adminId) {
      const removed = removePermissionSetAssignment(alias, adminId, 'CKR_Admin', { runSfFn });
      if (removed > 0) {
        removedCkrAdminCount += removed;
        removedCkrAdminUsers.push(username);
      }
    }
  }

  rmSync(stateFilePath, { force: true });
  log(
    `Restored ${restoredGrants} CheckR profile grant(s)` +
      `${removedCkrAdminCount > 0 ? ` and removed demo-added CKR_Admin from ${removedCkrAdminUsers.join(', ')}` : ''}.`
  );
  return {
    restoredGrants,
    removedCkrAdmin: removedCkrAdminCount > 0,
    removedCkrAdminCount,
    removedCkrAdminUsers,
  };
}

export function seedCheckrLayer(
  alias,
  orgId,
  { repoRoot, adminUsername, checkrJustInstalled = false, stateDir, runSfFn = runSf, log = console.log } = {}
) {
  // Refuse colliding same-name templates before mutating grants, assignments, users, or Apex data.
  assertCheckrTemplateOwnership(alias, { runSfFn });

  const stateFilePath = getCheckrStatePath(repoRoot, orgId, stateDir);
  let state = readCheckrState(stateFilePath);
  let checkrManaged = false;

  if (checkrJustInstalled && !state) {
    state = {
      orgId,
      installOwner: 'bb-demo',
      installStatus: 'installed',
      adminUsername: adminUsername || null,
      assignedCkrAdmin: false,
      addedCkrAdminUsers: [],
      removedGrants: [],
      grantsReconciled: false,
    };
    writeCheckrState(stateFilePath, state);
  }

  if (state) {
    checkrManaged = true;
    const trackedUsers = getTrackedAdminUsers(state);
    state.addedCkrAdminUsers = trackedUsers;
    if (!Array.isArray(state.removedGrants)) {
      state.removedGrants = [];
    }

    // 1. Record intended CKR_Admin assignment BEFORE mutating so interrupted runs
    // and additional connecting users remain tracked for restoreCheckrState().
    const targetAdmin = adminUsername || state.adminUsername;
    if (targetAdmin && !hasPermissionSetAssignment(alias, targetAdmin, 'CKR_Admin', { runSfFn })) {
      if (!state.addedCkrAdminUsers.includes(targetAdmin)) {
        state.addedCkrAdminUsers.push(targetAdmin);
      }
      if (!state.adminUsername) {
        state.adminUsername = targetAdmin;
      }
      state.assignedCkrAdmin = Boolean(
        state.adminUsername && state.addedCkrAdminUsers.includes(state.adminUsername)
      );
      writeCheckrState(stateFilePath, state);
      assignPermissionSet(alias, 'CKR_Admin', {
        username: targetAdmin,
        onBehalfOf: state.adminUsername && targetAdmin !== state.adminUsername ? targetAdmin : undefined,
        runSfFn,
      });
    }

    // 2. Reconcile System Administrator bypass/audit grants with pre-mutation bookkeeping.
    const allGrants = queryCheckrProfileGrants(alias, { runSfFn });
    const adminGrants = allGrants.filter((rec) => rec.Parent?.Profile?.Name === 'System Administrator');
    const otherGrants = allGrants.filter((rec) => rec.Parent?.Profile?.Name !== 'System Administrator');

    if (otherGrants.length > 0 && state.grantsReconciled !== true) {
      log(
        `Preserving ${otherGrants.length} non-System Administrator CheckR profile grant(s).`
      );
    }

    const trackedGrantKeys = new Set(state.removedGrants.map(grantKey));
    const targetGrants =
      state.grantsReconciled === true
        ? adminGrants.filter((rec) => trackedGrantKeys.has(grantKey({ parentId: rec.ParentId, setupEntityId: rec.SetupEntityId })))
        : adminGrants;

    if (targetGrants.length > 0) {
      let stateChanged = false;
      for (const rec of targetGrants) {
        const entry = {
          parentId: rec.ParentId,
          profileName: rec.Parent?.Profile?.Name || 'System Administrator',
          setupEntityId: rec.SetupEntityId,
          developerName: rec.developerName,
        };
        const key = grantKey(entry);
        if (!trackedGrantKeys.has(key)) {
          state.removedGrants.push(entry);
          trackedGrantKeys.add(key);
          stateChanged = true;
        }
      }
      if (stateChanged || state.grantsReconciled !== false) {
        state.grantsReconciled = false;
        writeCheckrState(stateFilePath, state);
      }

      for (const rec of targetGrants) {
        runSfFn([
          'data',
          'delete',
          'record',
          '--sobject',
          'SetupEntityAccess',
          '--record-id',
          rec.Id,
          '--target-org',
          alias,
          '--json',
        ]);
      }
      log(
        `Removed ${targetGrants.length} System Administrator CheckR grant(s) and recorded them in ${stateFilePath}.`
      );
    }

    // 3. Verify intended grant state before marking CheckR configuration complete.
    const remainingAdminGrants = queryCheckrProfileGrants(alias, { runSfFn }).filter(
      (rec) => rec.Parent?.Profile?.Name === 'System Administrator'
    );
    const blockingRemaining =
      state.grantsReconciled === true
        ? remainingAdminGrants.filter((rec) =>
            trackedGrantKeys.has(grantKey({ parentId: rec.ParentId, setupEntityId: rec.SetupEntityId }))
          )
        : remainingAdminGrants;
    if (blockingRemaining.length > 0) {
      const names = blockingRemaining.map((rec) => rec.developerName || rec.Id).join(', ');
      throw new Error(
        `CheckR grant reconciliation failed: System Administrator still holds ${names}.`
      );
    }

    if (state.grantsReconciled !== true || state.installStatus !== 'configured') {
      state.grantsReconciled = true;
      state.installStatus = 'configured';
      writeCheckrState(stateFilePath, state);
    }
  } else {
    log(
      'CheckR package was already installed outside this demo; leaving existing profile grants and CKR_Admin assignments untouched.'
    );
  }

  const priyaDef = JSON.parse(readFileSync(join(repoRoot, 'layers/checkr/data/user-priya.json'), 'utf8'));
  const priyaUsername = suffixedUsername(priyaDef.Username, orgId);
  const existingPriya = queryUserId(alias, priyaUsername, { runSfFn });
  let priyaSkipped = false;
  if (!existingPriya) {
    const freePlatform = getFreeLicenses(alias, 'Salesforce Platform', { runSfFn });
    if (freePlatform < 1) {
      log(
        `Skipping CheckR user Priya Shah: need 1 free Salesforce Platform license, found ${freePlatform}.`
      );
      priyaSkipped = true;
    } else {
      const user = ensureUser(alias, priyaDef, orgId, { runSfFn, log });
      for (const ps of priyaDef.permsets || []) {
        ensurePermissionSetAssignment(alias, user.id, ps, { runSfFn });
      }
    }
  } else {
    for (const ps of priyaDef.permsets || []) {
      ensurePermissionSetAssignment(alias, existingPriya, ps, { runSfFn });
    }
  }

  // Alex comes from the Warden layer. In the post they can read the checklist
  // but not complete it, which is what CKR_User alone gives.
  const alexId = queryUserId(alias, suffixedUsername(CHECKR_READER_USERNAME, orgId), { runSfFn });
  if (alexId) {
    ensurePermissionSetAssignment(alias, alexId, 'CKR_User', { runSfFn });
  } else {
    log('Alex Kim is not in this org, so the Alex steps of the CheckR tour need --with warden,checkr.');
  }

  runSfFn([
    'apex',
    'run',
    '--target-org',
    alias,
    '--file',
    join(repoRoot, 'layers/checkr/apex/seed.apex'),
    '--json',
  ]);
  return { priyaSkipped, checkrManaged, stateFilePath };
}

function deleteRecordsByExactKeys(alias, sobject, keys, { runSfFn = runSf } = {}) {
  if (!keys || keys.length === 0) {
    return 0;
  }
  const allowedKeys = new Set(keys);
  const res = runSfFn([
    'data',
    'query',
    '--target-org',
    alias,
    '--query',
    `SELECT Id, Demo_Key__c FROM ${sobject} WHERE Demo_Key__c IN (${soqlInClause(keys)})`,
    '--json',
  ]);
  const records = res.json?.result?.records || [];
  for (const rec of records) {
    assertDemoKeyRecord(rec, sobject, allowedKeys);
  }
  if (records.length === 0) {
    return 0;
  }
  const dir = mkdtempSync(join(tmpdir(), 'bb-demo-del-'));
  const filePath = join(dir, `${sobject}-delete.csv`);
  try {
    writeFileSync(filePath, toCsv(['Id'], records), 'utf8');
    const delRes = runSfFn([
      'data',
      'delete',
      'bulk',
      '--sobject',
      sobject,
      '--file',
      filePath,
      '--target-org',
      alias,
      '--wait',
      '5',
      '--json',
    ]);
    assertBulkResultOk(delRes, 'delete', sobject);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return records.length;
}

function isDemoCheckrInstance(rec, parentDemoKey) {
  return (
    parentDemoKey === 'bb-acct-daily-grind' &&
    rec.CKR_ChecklistTemplate__r?.CKR_DeveloperName__c === CHECKR_TEMPLATE_DEVELOPER_NAME &&
    String(rec.CKR_ChecklistTemplate__r?.CKR_Description__c || '').includes(CHECKR_DEMO_TEMPLATE_MARKER)
  );
}

function preflightCheckrResetDependencies(
  alias,
  accountKeys,
  { includeCheckrLayer = false, expectedPackageId = null, installedCheckr = undefined, runSfFn = runSf } = {}
) {
  const pkg =
    installedCheckr !== undefined
      ? installedCheckr
      : findInstalledCheckrPackage(alias, { expectedPackageId, runSfFn });
  if (!pkg) {
    return [];
  }
  const acctIdsByKey = queryAccountIdsByDemoKey(alias, accountKeys, { runSfFn });
  if (acctIdsByKey.size === 0) {
    return [];
  }
  const keyByAccountId = new Map();
  for (const [demoKey, id] of acctIdsByKey.entries()) {
    keyByAccountId.set(id, demoKey);
  }
  const accountIds = [...keyByAccountId.keys()];
  const res = runSfFn([
    'data',
    'query',
    '--target-org',
    alias,
    '--query',
    `SELECT Id, CKR_ParentRecordId__c, CKR_ChecklistTemplate__r.CKR_DeveloperName__c, CKR_ChecklistTemplate__r.CKR_Description__c FROM CKR_ChecklistInstance__c WHERE CKR_ParentObjectApiName__c = 'Account' AND CKR_ParentRecordId__c IN (${soqlInClause(accountIds)})`,
    '--json',
  ]);
  const instances = res.json?.result?.records || [];
  if (instances.length === 0) {
    return [];
  }

  const demoOwned = [];
  const nonDemo = [];
  for (const rec of instances) {
    if (isDemoCheckrInstance(rec, keyByAccountId.get(rec.CKR_ParentRecordId__c))) {
      demoOwned.push(rec);
    } else {
      nonDemo.push(rec);
    }
  }

  if (nonDemo.length > 0) {
    const affected = [
      ...new Set(nonDemo.map((rec) => keyByAccountId.get(rec.CKR_ParentRecordId__c) || rec.CKR_ParentRecordId__c)),
    ].sort();
    throw new Error(
      `Refusing --reset because ${nonDemo.length} non-demo CheckR checklist instance(s) reference ` +
        `account(s) in reset scope (${affected.join(', ')}). Remove or reparent those instances before resetting.`
    );
  }

  if (!includeCheckrLayer && demoOwned.length > 0) {
    throw new Error(
      `Refusing core-only --reset because ${demoOwned.length} CheckR checklist instance(s) depend on ` +
        'Daily Grind Café Group (bb-acct-daily-grind). Re-run with --with checkr to reset and recreate the checklist instance.'
    );
  }

  return demoOwned;
}

function hasChecklistHistory(alias, instances, { runSfFn = runSf } = {}) {
  if (instances.length === 0) {
    return false;
  }
  const res = runSfFn([
    'data',
    'query',
    '--target-org',
    alias,
    '--query',
    `SELECT Id FROM CKR_ChecklistAuditEvent__c WHERE CKR_ChecklistInstance__c IN (${soqlInClause(instances.map((r) => r.Id))}) LIMIT 1`,
    '--json',
  ]);
  return (res.json?.result?.records || []).length > 0;
}

/**
 * CheckR keeps history append-only, so a checklist somebody has worked on can
 * only be deleted with CKR_AuditMaintenance. As CheckR's docs ask, hold it for
 * the deletion only. An assignment the user already had is left alone.
 */
function deleteCheckrInstancesByIds(alias, instances, { username, runSfFn = runSf } = {}) {
  let deleted = 0;
  let maintainerId = null;
  if (hasChecklistHistory(alias, instances, { runSfFn })) {
    const userId = username ? queryUserId(alias, username, { runSfFn }) : null;
    if (!userId) {
      throw new Error('The demo checklist has history, and the connecting user could not be found to delete it.');
    }
    if (ensurePermissionSetAssignment(alias, userId, 'CKR_AuditMaintenance', { runSfFn })) {
      maintainerId = userId;
    }
  }
  try {
    for (const rec of instances) {
      runSfFn([
        'data',
        'delete',
        'record',
        '--sobject',
        'CKR_ChecklistInstance__c',
        '--record-id',
        rec.Id,
        '--target-org',
        alias,
        '--json',
      ]);
      deleted++;
    }
  } finally {
    if (maintainerId) {
      removePermissionSetAssignment(alias, maintainerId, 'CKR_AuditMaintenance', { runSfFn });
    }
  }
  return deleted;
}

function removeDemoUserAssignments(alias, orgId, { repoRoot, layers = [], runSfFn = runSf } = {}) {
  let removed = 0;
  const targets = [];
  if (layers.includes('warden')) {
    const hires = readWardenHires(repoRoot);
    for (const h of hires) {
      targets.push({
        username: suffixedUsername(h.Username, orgId),
        permsets: ['Sales_Console', 'Service_Console', 'Reports_Viewer', 'Data_Export'],
        groups: ['Sales_Team', 'Support_Cases'],
      });
    }
  }
  if (layers.includes('checkr')) {
    const priya = JSON.parse(readFileSync(join(repoRoot, 'layers/checkr/data/user-priya.json'), 'utf8'));
    targets.push({
      username: suffixedUsername(priya.Username, orgId),
      permsets: priya.permsets || [],
      groups: [],
    });
    targets.push({
      username: suffixedUsername(CHECKR_READER_USERNAME, orgId),
      permsets: ['CKR_User'],
      groups: [],
    });
  }

  for (const target of targets) {
    const userId = queryUserId(alias, target.username, { runSfFn });
    if (!userId) {
      continue;
    }
    if (target.permsets.length > 0) {
      const psaRes = runSfFn([
        'data',
        'query',
        '--target-org',
        alias,
        '--query',
        `SELECT Id FROM PermissionSetAssignment WHERE AssigneeId = '${userId}' AND PermissionSet.Name IN (${soqlInClause(target.permsets)})`,
        '--json',
      ]);
      for (const rec of psaRes.json?.result?.records || []) {
        runSfFn([
          'data',
          'delete',
          'record',
          '--sobject',
          'PermissionSetAssignment',
          '--record-id',
          rec.Id,
          '--target-org',
          alias,
          '--json',
        ]);
        removed++;
      }
    }
    if (target.groups.length > 0) {
      const gmRes = runSfFn([
        'data',
        'query',
        '--target-org',
        alias,
        '--query',
        `SELECT Id FROM GroupMember WHERE UserOrGroupId = '${userId}' AND Group.DeveloperName IN (${soqlInClause(target.groups)})`,
        '--json',
      ]);
      for (const rec of gmRes.json?.result?.records || []) {
        runSfFn([
          'data',
          'delete',
          'record',
          '--sobject',
          'GroupMember',
          '--record-id',
          rec.Id,
          '--target-org',
          alias,
          '--json',
        ]);
        removed++;
      }
    }
  }
  return removed;
}

const LAYER_PREREQUISITES = {
  warden: [
    ['Account.Region__c', 'SELECT Region__c FROM Account LIMIT 1', { mayBeEmpty: true }],
    ['permission set BB_Demo_Setup', "SELECT Id FROM PermissionSet WHERE Name = 'BB_Demo_Setup'"],
    ['permission set Sales_Console', "SELECT Id FROM PermissionSet WHERE Name = 'Sales_Console'"],
    ['permission set Service_Console', "SELECT Id FROM PermissionSet WHERE Name = 'Service_Console'"],
    ['permission set Reports_Viewer', "SELECT Id FROM PermissionSet WHERE Name = 'Reports_Viewer'"],
    ['permission set Data_Export', "SELECT Id FROM PermissionSet WHERE Name = 'Data_Export'"],
    ['profile BB Seasonal', "SELECT Id FROM Profile WHERE Name = 'BB Seasonal'"],
    ['profile BB Seasonal Platform', "SELECT Id FROM Profile WHERE Name = 'BB Seasonal Platform'"],
    ['public group Sales_Team', "SELECT Id FROM Group WHERE DeveloperName = 'Sales_Team'"],
    ['queue Support_Cases', "SELECT Id FROM Group WHERE DeveloperName = 'Support_Cases'"],
  ],
  checkr: [
    ['permission set BB_Credit_Officer', "SELECT Id FROM PermissionSet WHERE Name = 'BB_Credit_Officer'"],
    ['trigger AccountChecklistTrigger', "SELECT Id FROM ApexTrigger WHERE Name = 'AccountChecklistTrigger'"],
  ],
};

/**
 * Reset deletes data and then seeds it again without deploying. Refuse before
 * the first write when a selected layer's metadata is missing, because the
 * re-seed would fail after the delete. Any failed probe counts as missing.
 */
export function assertLayerMetadataDeployed(alias, layers, { runSfFn = runSf } = {}) {
  for (const layer of layers) {
    const missing = (LAYER_PREREQUISITES[layer] || [])
      .filter(([, query, { mayBeEmpty = false } = {}]) => {
        const res = runSfFn(['data', 'query', '--target-org', alias, '--query', query, '--json'], {
          allowFailure: true,
        });
        const records = res.json?.result?.records;
        return !Array.isArray(records) || (!mayBeEmpty && records.length === 0);
      })
      .map(([label]) => label);
    if (missing.length > 0) {
      throw new Error(
        `Refusing --reset: the ${layer} layer is not fully deployed on "${alias}" (could not find ${missing.join(', ')}). ` +
          `Nothing was deleted. Run "npm run demo -- --org ${alias} --with ${layer}" first.`
      );
    }
  }
}

export function resetDemoData(
  alias,
  orgId,
  { repoRoot, layers = [], username, stateDir, installedCheckr = undefined, runSfFn = runSf } = {}
) {
  const coreAccounts = JSON.parse(readFileSync(join(repoRoot, 'data/accounts.json'), 'utf8'));
  const coreSubs = JSON.parse(readFileSync(join(repoRoot, 'data/subscriptions.json'), 'utf8'));

  const accountKeys = coreAccounts.map((a) => a.Demo_Key__c);
  if (layers.includes('warden')) {
    const wardenAccounts = JSON.parse(readFileSync(join(repoRoot, 'layers/warden/data/accounts.json'), 'utf8'));
    accountKeys.push(...wardenAccounts.map((a) => a.Demo_Key__c));
  }
  const subKeys = coreSubs.map((s) => s.Demo_Key__c);

  const checkrState = readCheckrState(getCheckrStatePath(repoRoot, orgId, stateDir));
  const resolvedCheckr =
    installedCheckr !== undefined
      ? installedCheckr
      : findInstalledCheckrPackage(alias, {
          expectedPackageId: checkrState?.subscriberPackageId || null,
          runSfFn,
        });
  if (layers.includes('checkr')) {
    assertCompatibleCheckrPackage(resolvedCheckr, {
      hasDemoState: Boolean(checkrState),
      required: true,
      alias,
    });
    assertCheckrTemplateOwnership(alias, { runSfFn });
  }
  assertLayerMetadataDeployed(alias, layers, { runSfFn });
  const demoInstancesToDelete = preflightCheckrResetDependencies(alias, accountKeys, {
    includeCheckrLayer: layers.includes('checkr'),
    installedCheckr: resolvedCheckr,
    runSfFn,
  });

  const deletedCheckrInstances = layers.includes('checkr')
    ? deleteCheckrInstancesByIds(alias, demoInstancesToDelete, { username, runSfFn })
    : 0;
  const deletedSubs = deleteRecordsByExactKeys(alias, 'Gift_Subscription__c', subKeys, { runSfFn });
  const deletedAccounts = deleteRecordsByExactKeys(alias, 'Account', accountKeys, { runSfFn });
  const removedAssignments = removeDemoUserAssignments(alias, orgId, { repoRoot, layers, runSfFn });

  return { deletedSubs, deletedAccounts, deletedCheckrInstances, removedAssignments };
}
