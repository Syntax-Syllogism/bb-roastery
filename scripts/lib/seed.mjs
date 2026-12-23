import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getFreeLicenses, runSf, suffixedUsername } from './org.mjs';

export const DEMO_KEY_PREFIX = 'bb-';

export function resolveDateOffset(baseDate, offsetDays) {
  const d = new Date(Date.UTC(baseDate.getUTCFullYear(), baseDate.getUTCMonth(), baseDate.getUTCDate()));
  d.setUTCDate(d.getUTCDate() + offsetDays);
  return d.toISOString().slice(0, 10);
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

export function assertDemoKeyRecord(record, objectName) {
  const key = record?.Demo_Key__c;
  if (typeof key !== 'string' || !key.startsWith(DEMO_KEY_PREFIX)) {
    throw new Error(
      `Safety stop: refusing to delete ${objectName} record ${record?.Id ?? '(unknown)'} without a "${DEMO_KEY_PREFIX}" Demo_Key__c.`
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
    runSfFn([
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
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function queryAccountIdsByDemoKey(alias, { runSfFn = runSf } = {}) {
  const res = runSfFn([
    'data',
    'query',
    '--target-org',
    alias,
    '--query',
    `SELECT Id, Demo_Key__c FROM Account WHERE Demo_Key__c LIKE '${DEMO_KEY_PREFIX}%'`,
    '--json',
  ]);
  const map = new Map();
  for (const rec of res.json?.result?.records || []) {
    if (rec.Demo_Key__c) {
      map.set(rec.Demo_Key__c, rec.Id);
    }
  }
  return map;
}

export function seedCore(alias, { repoRoot, baseDate = new Date(), includeWardenAccounts = false, runSfFn = runSf } = {}) {
  const coreAccounts = JSON.parse(readFileSync(join(repoRoot, 'data/accounts.json'), 'utf8'));
  const subscriptions = JSON.parse(readFileSync(join(repoRoot, 'data/subscriptions.json'), 'utf8'));

  let accountsToSeed = coreAccounts;
  let accountColumns = ['Demo_Key__c', 'Name', 'Industry'];
  if (includeWardenAccounts) {
    const wardenAccounts = JSON.parse(readFileSync(join(repoRoot, 'layers/warden/data/accounts.json'), 'utf8'));
    accountsToSeed = [...coreAccounts, ...wardenAccounts];
    accountColumns = ['Demo_Key__c', 'Name', 'Industry', 'Region__c'];
  }

  bulkUpsert(alias, 'Account', accountColumns, buildAccountUpserts(accountsToSeed, { includeRegion: includeWardenAccounts }), {
    runSfFn,
  });

  const accountIdByKey = queryAccountIdsByDemoKey(alias, { runSfFn });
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
  const subRows = buildSubscriptionUpserts(subscriptions, accountIdByKey, baseDate);
  bulkUpsert(alias, 'Gift_Subscription__c', subColumns, subRows, { runSfFn });

  return { accountsSeeded: accountsToSeed.length, subscriptionsSeeded: subRows.length };
}

function queryUserIdByUsername(alias, username, { runSfFn = runSf } = {}) {
  const safe = username.replace(/'/g, "\\'");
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

function ensureUser(alias, userDef, orgId, { runSfFn = runSf, log = console.log } = {}) {
  const username = suffixedUsername(userDef.Username, orgId);
  const existingId = queryUserIdByUsername(alias, username, { runSfFn });
  if (existingId) {
    log(`User ${username} already exists; reusing.`);
    return { id: existingId, username, created: false };
  }

  const dir = mkdtempSync(join(tmpdir(), 'bb-demo-user-'));
  const filePath = join(dir, 'user.json');
  try {
    const payload = {
      FirstName: userDef.FirstName,
      LastName: userDef.LastName,
      Alias: userDef.Alias,
      Email: userDef.Email,
      Username: username,
      Title: userDef.Title,
      profileName: userDef.profileName || userDef.ProfileName,
      generatePassword: false,
    };
    writeFileSync(filePath, JSON.stringify(payload, null, 2), 'utf8');
    runSfFn(['org', 'create', 'user', '--target-org', alias, '--definition-file', filePath, '--json']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const id = queryUserIdByUsername(alias, username, { runSfFn });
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
    return;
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
    return;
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
}

export function seedWardenLayer(alias, orgId, { repoRoot, runSfFn = runSf, log = console.log } = {}) {
  const hires = JSON.parse(readFileSync(join(repoRoot, 'layers/warden/data/hires.json'), 'utf8'));
  const free = getFreeLicenses(alias, 'Salesforce', { runSfFn });
  const neededUsers = hires.filter((h) => !queryUserIdByUsername(alias, suffixedUsername(h.Username, orgId), { runSfFn }));

  if (neededUsers.length > free) {
    log(
      `Skipping Warden demo users: need ${neededUsers.length} free Salesforce license(s), found ${free}. ` +
        'Metadata and accounts were still deployed.'
    );
    return { usersSkipped: true, users: [] };
  }

  const users = [];
  for (const hire of hires) {
    const user = ensureUser(alias, hire, orgId, { runSfFn, log });
    users.push(user);
    if (hire.FirstName === 'Maya') {
      // Planted drift: Maya gets Data_Export and is missing Reports_Viewer.
      ensurePermissionSetAssignment(alias, user.id, 'Sales_Console', { runSfFn });
      ensurePermissionSetAssignment(alias, user.id, 'Service_Console', { runSfFn });
      ensurePermissionSetAssignment(alias, user.id, 'Data_Export', { runSfFn });
      ensureGroupMembership(alias, user.id, 'Sales_Team', { runSfFn });
      ensureGroupMembership(alias, user.id, 'Support_Cases', { runSfFn });
    } else if (hire.FirstName === 'Alex') {
      ensurePermissionSetAssignment(alias, user.id, 'Sales_Console', { runSfFn });
      ensurePermissionSetAssignment(alias, user.id, 'Reports_Viewer', { runSfFn });
      ensureGroupMembership(alias, user.id, 'Sales_Team', { runSfFn });
    }
  }
  log('Warden note: warden-base is not installed automatically; see docs/tour.md to add the grant ledger.');
  return { usersSkipped: false, users };
}

export function seedCheckrLayer(alias, orgId, { repoRoot, runSfFn = runSf, log = console.log } = {}) {
  // Remove admin profile grants for bypass/audit maintenance as required by CheckR setup.
  const grantsRes = runSfFn([
    'data',
    'query',
    '--target-org',
    alias,
    '--query',
    "SELECT Id FROM SetupEntityAccess WHERE Parent.IsOwnedByProfile = true AND SetupEntityId IN (SELECT Id FROM CustomPermission WHERE DeveloperName IN ('CKR_BypassGate', 'CKR_Audit_Maintenance'))",
    '--json',
  ]);
  for (const rec of grantsRes.json?.result?.records || []) {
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

  runSfFn(['org', 'assign', 'permset', '--name', 'CKR_Admin', '--target-org', alias, '--json'], {
    allowFailure: true,
  });

  const priyaDef = JSON.parse(readFileSync(join(repoRoot, 'layers/checkr/data/user-priya.json'), 'utf8'));
  const priyaUsername = suffixedUsername(priyaDef.Username, orgId);
  const existingPriya = queryUserIdByUsername(alias, priyaUsername, { runSfFn });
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

  runSfFn([
    'apex',
    'run',
    '--target-org',
    alias,
    '--file',
    join(repoRoot, 'layers/checkr/apex/seed.apex'),
    '--json',
  ]);
  return { priyaSkipped };
}

function deleteRecordsByDemoKey(alias, sobject, { runSfFn = runSf } = {}) {
  const res = runSfFn([
    'data',
    'query',
    '--target-org',
    alias,
    '--query',
    `SELECT Id, Demo_Key__c FROM ${sobject} WHERE Demo_Key__c LIKE '${DEMO_KEY_PREFIX}%'`,
    '--json',
  ]);
  const records = res.json?.result?.records || [];
  for (const rec of records) {
    assertDemoKeyRecord(rec, sobject);
  }
  if (records.length === 0) {
    return 0;
  }
  const dir = mkdtempSync(join(tmpdir(), 'bb-demo-del-'));
  const filePath = join(dir, `${sobject}-delete.csv`);
  try {
    writeFileSync(filePath, toCsv(['Id'], records), 'utf8');
    runSfFn([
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
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return records.length;
}

function removeDemoUserAssignments(alias, orgId, { repoRoot, layers = [], runSfFn = runSf } = {}) {
  let removed = 0;
  const targets = [];
  if (layers.includes('warden')) {
    const hires = JSON.parse(readFileSync(join(repoRoot, 'layers/warden/data/hires.json'), 'utf8'));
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
  }

  for (const target of targets) {
    const userId = queryUserIdByUsername(alias, target.username, { runSfFn });
    if (!userId) {
      continue;
    }
    if (target.permsets.length > 0) {
      const inList = target.permsets.map((p) => `'${p}'`).join(', ');
      const psaRes = runSfFn([
        'data',
        'query',
        '--target-org',
        alias,
        '--query',
        `SELECT Id FROM PermissionSetAssignment WHERE AssigneeId = '${userId}' AND PermissionSet.Name IN (${inList})`,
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
      const inList = target.groups.map((g) => `'${g}'`).join(', ');
      const gmRes = runSfFn([
        'data',
        'query',
        '--target-org',
        alias,
        '--query',
        `SELECT Id FROM GroupMember WHERE UserOrGroupId = '${userId}' AND Group.DeveloperName IN (${inList})`,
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

export function resetDemoData(alias, orgId, { repoRoot, layers = [], runSfFn = runSf } = {}) {
  const deletedSubs = deleteRecordsByDemoKey(alias, 'Gift_Subscription__c', { runSfFn });
  const deletedAccounts = deleteRecordsByDemoKey(alias, 'Account', { runSfFn });
  const removedAssignments = removeDemoUserAssignments(alias, orgId, { repoRoot, layers, runSfFn });
  return { deletedSubs, deletedAccounts, removedAssignments };
}
