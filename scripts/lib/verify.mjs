import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hasPermissionSetAssignment, runSf, suffixedUsername } from './org.mjs';
import { soqlInClause } from './seed.mjs';

const DEFAULT_REPO_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));

function todayUtcIso() {
  return new Date().toISOString().slice(0, 10);
}

export function verifyOrg(
  alias,
  {
    repoRoot = DEFAULT_REPO_ROOT,
    orgId = null,
    adminUsername = null,
    layers = [],
    expectInitialSubscriptions = true,
    verifyWardenUsers = false,
    verifyCkrAdmin = false,
    todayIso = todayUtcIso(),
    runSfFn = runSf,
  } = {}
) {
  const coreAccounts = JSON.parse(readFileSync(join(repoRoot, 'data/accounts.json'), 'utf8'));
  const subscriptions = JSON.parse(readFileSync(join(repoRoot, 'data/subscriptions.json'), 'utf8'));

  const expectedAccountKeys = coreAccounts.map((a) => a.Demo_Key__c);
  if (layers.includes('warden')) {
    const wardenAccounts = JSON.parse(readFileSync(join(repoRoot, 'layers/warden/data/accounts.json'), 'utf8'));
    expectedAccountKeys.push(...wardenAccounts.map((a) => a.Demo_Key__c));
  }

  const acctRes = runSfFn([
    'data',
    'query',
    '--target-org',
    alias,
    '--query',
    `SELECT Demo_Key__c FROM Account WHERE Demo_Key__c IN (${soqlInClause(expectedAccountKeys)})`,
    '--json',
  ]);
  const foundAccountKeys = new Set(
    (acctRes.json?.result?.records || []).map((r) => r.Demo_Key__c).filter(Boolean)
  );

  const expectedSubByKey = new Map(subscriptions.map((s) => [s.Demo_Key__c, s]));
  const expectedSubKeys = [...expectedSubByKey.keys()];
  const subRes = runSfFn([
    'data',
    'query',
    '--target-org',
    alias,
    '--query',
    `SELECT Demo_Key__c, Name, Status__c, Renewal_Amount__c, Gift_End_Date__c, Account__r.Name FROM Gift_Subscription__c WHERE Demo_Key__c IN (${soqlInClause(expectedSubKeys)})`,
    '--json',
  ]);
  const subRecords = subRes.json?.result?.records || [];
  const subByKey = new Map(subRecords.map((r) => [r.Demo_Key__c, r]));

  const issues = [];
  const warnings = [];

  const missingAccounts = expectedAccountKeys.filter((k) => !foundAccountKeys.has(k));
  if (missingAccounts.length > 0) {
    issues.push(
      `Missing ${missingAccounts.length} expected demo Account(s): ${missingAccounts.slice(0, 5).join(', ')}.`
    );
  }

  const missingSubs = expectedSubKeys.filter((k) => !subByKey.has(k));
  if (missingSubs.length > 0) {
    issues.push(
      `Missing ${missingSubs.length} expected demo Gift_Subscription__c record(s): ${missingSubs.slice(0, 5).join(', ')}.`
    );
  }

  const statusMismatches = [];
  for (const [key, expected] of expectedSubByKey.entries()) {
    const actual = subByKey.get(key);
    if (!actual) {
      continue;
    }
    if (actual.Status__c !== expected.Status__c) {
      statusMismatches.push(`${expected.Name} (expected "${expected.Status__c}", found "${actual.Status__c}")`);
    }
  }
  if (statusMismatches.length > 0) {
    const detail = `${statusMismatches.length} subscription status mismatch(es): ${statusMismatches.slice(0, 5).join('; ')}.`;
    if (expectInitialSubscriptions) {
      issues.push(detail);
    } else {
      warnings.push(`${detail} Run with --reset to restore initial subscription states.`);
    }
  }

  const gs = subByKey.get('bb-sub-gs-01482');
  if (!gs) {
    issues.push('GS-01482 (bb-sub-gs-01482) not found.');
  } else {
    if (gs.Account__r?.Name !== 'Harbor Roasters') {
      issues.push(`GS-01482 Account expected "Harbor Roasters", found "${gs.Account__r?.Name}".`);
    }
    if (Number(gs.Renewal_Amount__c) !== 54) {
      issues.push(`GS-01482 Renewal_Amount__c expected 54, found ${gs.Renewal_Amount__c}.`);
    }
    if (!gs.Gift_End_Date__c || String(gs.Gift_End_Date__c) >= todayIso) {
      issues.push(
        `GS-01482 Gift_End_Date__c expected to be in the past (< ${todayIso}), found "${gs.Gift_End_Date__c ?? ''}".`
      );
    }
    if (gs.Status__c !== 'Expired') {
      const msg = `GS-01482 Status__c expected "Expired", found "${gs.Status__c}".`;
      if (expectInitialSubscriptions) {
        issues.push(msg);
      } else {
        warnings.push(`${msg} Run with --reset to restore GS-01482.`);
      }
    }
  }

  if (adminUsername) {
    if (!hasPermissionSetAssignment(alias, adminUsername, 'Gift_Subscriptions', { runSfFn })) {
      issues.push(`Connecting user ${adminUsername} is missing permission set Gift_Subscriptions.`);
    }
  }

  if (layers.includes('warden') && verifyWardenUsers && orgId) {
    const mayaUsername = suffixedUsername('maya@brewtiful-beans.example', orgId);
    const alexUsername = suffixedUsername('alex@brewtiful-beans.example', orgId);
    for (const ps of ['Sales_Console', 'Service_Console', 'Data_Export']) {
      if (!hasPermissionSetAssignment(alias, mayaUsername, ps, { runSfFn })) {
        issues.push(`Maya Chen (${mayaUsername}) is missing expected permission set ${ps}.`);
      }
    }
    if (hasPermissionSetAssignment(alias, mayaUsername, 'Reports_Viewer', { runSfFn })) {
      issues.push(`Maya Chen (${mayaUsername}) still holds Reports_Viewer; expected drift state is missing Reports_Viewer.`);
    }
    for (const ps of ['Sales_Console', 'Reports_Viewer']) {
      if (!hasPermissionSetAssignment(alias, alexUsername, ps, { runSfFn })) {
        issues.push(`Alex Kim (${alexUsername}) is missing expected permission set ${ps}.`);
      }
    }
  }

  if (layers.includes('checkr')) {
    const tplRes = runSfFn([
      'data',
      'query',
      '--target-org',
      alias,
      '--query',
      "SELECT Id FROM CKR_ChecklistTemplate__c WHERE CKR_DeveloperName__c = 'Wholesale_Buyer_Onboarding' LIMIT 1",
      '--json',
    ]);
    const tplId = tplRes.json?.result?.records?.[0]?.Id;
    if (!tplId) {
      issues.push('CheckR template Wholesale_Buyer_Onboarding not found.');
    }

    const dailyGrindRes = runSfFn([
      'data',
      'query',
      '--target-org',
      alias,
      '--query',
      "SELECT Id FROM Account WHERE Demo_Key__c = 'bb-acct-daily-grind' LIMIT 1",
      '--json',
    ]);
    const dailyGrindId = dailyGrindRes.json?.result?.records?.[0]?.Id;
    if (tplId && dailyGrindId) {
      const instRes = runSfFn([
        'data',
        'query',
        '--target-org',
        alias,
        '--query',
        `SELECT Id FROM CKR_ChecklistInstance__c WHERE CKR_ChecklistTemplate__c = '${tplId}' AND CKR_ParentObjectApiName__c = 'Account' AND CKR_ParentRecordId__c = '${dailyGrindId}' LIMIT 1`,
        '--json',
      ]);
      if ((instRes.json?.result?.records || []).length === 0) {
        issues.push('CheckR checklist instance for Daily Grind Café Group (bb-acct-daily-grind) not found.');
      }
    }

    if (verifyCkrAdmin && adminUsername) {
      if (!hasPermissionSetAssignment(alias, adminUsername, 'CKR_Admin', { runSfFn })) {
        issues.push(`Connecting user ${adminUsername} is missing permission set CKR_Admin.`);
      }
      const grantsRes = runSfFn([
        'data',
        'query',
        '--target-org',
        alias,
        '--query',
        "SELECT Id, Parent.Profile.Name, SetupEntity.DeveloperName FROM SetupEntityAccess WHERE Parent.IsOwnedByProfile = true AND SetupEntityId IN (SELECT Id FROM CustomPermission WHERE DeveloperName IN ('CKR_BypassGate', 'CKR_Audit_Maintenance'))",
        '--json',
      ]);
      const adminGrants = (grantsRes.json?.result?.records || []).filter(
        (rec) => rec.Parent?.Profile?.Name === 'System Administrator'
      );
      if (adminGrants.length > 0) {
        const names = adminGrants
          .map((rec) => rec.SetupEntity?.DeveloperName || rec.Id)
          .join(', ');
        issues.push(
          `System Administrator still holds CheckR bypass/audit profile grant(s): ${names}.`
        );
      }
    }
  }

  return {
    ok: issues.length === 0,
    accountCount: foundAccountKeys.size,
    subscriptionCount: subByKey.size,
    gs01482: gs || null,
    issues,
    warnings,
  };
}
