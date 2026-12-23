import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Readable, Writable } from 'node:stream';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runOfflineChecks } from '../scripts/check.mjs';
import { main as demoMain, parseArgs } from '../scripts/demo.mjs';
import {
  CHECKR_PACKAGE_VERSION_ID,
  assertAllowedOrg,
  assignPermissionSet,
  deriveOrgSuffix,
  isAllowedOrg,
  suffixedUsername,
} from '../scripts/lib/org.mjs';
import {
  assertDemoKeyRecord,
  resolveDateOffset,
  restoreCheckrState,
  seedCheckrLayer,
  seedCore,
} from '../scripts/lib/seed.mjs';
import { verifyOrg } from '../scripts/lib/verify.mjs';

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const DEMO_SCRIPT = join(REPO_ROOT, 'scripts/demo.mjs');

function cleanupCheckrStateFile(orgId) {
  const safeOrgId = String(orgId || '').replace(/[^a-zA-Z0-9]/g, '');
  const statePath = join(REPO_ROOT, '.sf', `bb-demo-checkr-state-${safeOrgId}.json`);
  if (existsSync(statePath)) {
    rmSync(statePath, { force: true });
  }
}

function makeFakeSf({
  orgRecord,
  adminUsername = 'admin@bb-demo.example',
  aliases = [],
  installedPackages = [],
  freeSalesforceLicenses = 2,
  freePlatformLicenses = 1,
  initialUsers = [],
  initialAccounts = [],
  initialSubscriptions = [],
  initialPermsetAssignments = [],
  initialSetupEntityAccess = [],
  initialTemplates = [],
  initialInstances = [],
  failCommands = [],
  partialBulkFailure = null,
  permsetFailures = null,
}) {
  const dir = mkdtempSync(join(tmpdir(), 'bb-fake-sf-'));
  const stateFile = join(dir, 'state.json');
  const logFile = join(dir, 'calls.jsonl');
  const sfPath = join(dir, 'sf');

  const adminUser = {
    Id: '005000000000001AAA',
    Username: adminUsername,
    FirstName: 'Admin',
    LastName: 'User',
    ProfileName: 'System Administrator',
    IsActive: true,
  };

  const state = {
    orgRecord,
    adminUsername,
    aliases: [...aliases],
    installedPackages: [...installedPackages],
    freeSalesforceLicenses,
    freePlatformLicenses,
    users: [adminUser, ...initialUsers],
    permissionSets: [
      { Id: '0PS000000000001AAA', Name: 'Gift_Subscriptions' },
      { Id: '0PS000000000002AAA', Name: 'Sales_Console' },
      { Id: '0PS000000000003AAA', Name: 'Service_Console' },
      { Id: '0PS000000000004AAA', Name: 'Reports_Viewer' },
      { Id: '0PS000000000005AAA', Name: 'Data_Export' },
      { Id: '0PS000000000006AAA', Name: 'CKR_Admin' },
      { Id: '0PS000000000007AAA', Name: 'CKR_User' },
      { Id: '0PS000000000008AAA', Name: 'BB_Credit_Officer' },
    ],
    groups: [
      { Id: '00G000000000001AAA', DeveloperName: 'Sales_Team' },
      { Id: '00G000000000002AAA', DeveloperName: 'Support_Cases' },
    ],
    accounts: [...initialAccounts],
    subscriptions: [...initialSubscriptions],
    permissionSetAssignments: [...initialPermsetAssignments],
    groupMembers: [],
    setupEntityAccess: [...initialSetupEntityAccess],
    templates: [...initialTemplates],
    instances: [...initialInstances],
    deployedSources: [],
    nextId: 100,
    failCommands,
    partialBulkFailure,
    permsetFailures,
  };
  writeFileSync(stateFile, JSON.stringify(state, null, 2), 'utf8');

  const script = `#!/usr/bin/env node
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';

const args = process.argv.slice(2);
const stateFile = ${JSON.stringify(stateFile)};
const logFile = ${JSON.stringify(logFile)};
const state = JSON.parse(readFileSync(stateFile, 'utf8'));

const entry = { args };
const fileIdx = args.indexOf('--file');
if (fileIdx !== -1 && args[fileIdx + 1] && existsSync(args[fileIdx + 1])) {
  entry.fileContent = readFileSync(args[fileIdx + 1], 'utf8');
}
const defIdx = args.indexOf('--definition-file');
if (defIdx !== -1 && args[defIdx + 1] && existsSync(args[defIdx + 1])) {
  entry.definitionContent = readFileSync(args[defIdx + 1], 'utf8');
}
appendFileSync(logFile, JSON.stringify(entry) + '\\n');

function save() {
  writeFileSync(stateFile, JSON.stringify(state, null, 2), 'utf8');
}

function nextId(prefix) {
  state.nextId += 1;
  return prefix + String(state.nextId).padStart(12, '0') + 'AAA';
}

function out(obj, code = 0) {
  process.stdout.write(JSON.stringify(obj) + '\\n');
  process.exit(code);
}

function fail(message, code = 1) {
  out({ status: code, message }, code);
}

function flag(name) {
  const idx = args.indexOf(name);
  return idx !== -1 ? args[idx + 1] : undefined;
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\\n') {
      row.push(field);
      field = '';
      if (row.length > 1 || row[0] !== '') {
        rows.push(row);
      }
      row = [];
    } else if (ch !== '\\r') {
      field += ch;
    }
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  if (rows.length === 0) return [];
  const header = rows[0];
  return rows.slice(1).map((r) => {
    const obj = {};
    header.forEach((col, i) => {
      obj[col] = r[i] ?? '';
    });
    return obj;
  });
}

function parseInList(query, fieldPattern) {
  const re = new RegExp(fieldPattern + '\\\\s+IN\\\\s*\\\\(([^)]+)\\\\)', 'i');
  const m = query.match(re);
  if (!m) return null;
  return m[1]
    .split(',')
    .map((s) => s.trim().replace(/^'/, '').replace(/'$/, '').replace(/\\\\'/g, "'"));
}

function parseEq(query, fieldPattern) {
  const re = new RegExp(fieldPattern + "\\\\s*=\\\\s*'([^']*)'", 'i');
  const m = query.match(re);
  return m ? m[1] : null;
}

function parseKv(text) {
  const map = {};
  for (const part of String(text || '').trim().split(/\\s+/)) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      map[part.slice(0, idx)] = part.slice(idx + 1);
    }
  }
  return map;
}

function findUserById(id) {
  return state.users.find((u) => u.Id === id) || null;
}

function findUserByUsername(username) {
  return state.users.find((u) => u.Username === username) || null;
}

function findPermsetById(id) {
  return state.permissionSets.find((p) => p.Id === id) || null;
}

function findPermsetByName(name) {
  return state.permissionSets.find((p) => p.Name === name) || null;
}

function findGroupById(id) {
  return state.groups.find((g) => g.Id === id) || null;
}

function findGroupByName(name) {
  return state.groups.find((g) => g.DeveloperName === name) || null;
}

function adminHasBypassGate() {
  return state.setupEntityAccess.some(
    (g) => g.IsOwnedByProfile && g.ProfileName === 'System Administrator' && g.DeveloperName === 'CKR_BypassGate'
  );
}

const joined = args.join(' ');
for (const fc of state.failCommands || []) {
  if (joined.includes(fc.match)) {
    fail(fc.message || 'Injected failure', fc.code || 1);
  }
}

const cmd = args.slice(0, 3).join(' ');

if (args[0] === 'alias' && args[1] === 'list') {
  out({ status: 0, result: state.aliases.map((alias) => ({ alias, value: alias + '@example.invalid' })) });
}

if (args[0] === 'org' && args[1] === 'create' && args[2] === 'scratch') {
  const alias = flag('--alias');
  if (!alias) fail('Missing --alias');
  if (state.aliases.includes(alias)) fail('Alias already exists');
  state.aliases.push(alias);
  save();
  out({ status: 0, result: { username: state.adminUsername, orgId: state.orgRecord.Id } });
}

if (args[0] === 'org' && args[1] === 'display') {
  out({ status: 0, result: { username: state.adminUsername, id: state.orgRecord.Id } });
}

if (args[0] === 'project' && args[1] === 'deploy' && args[2] === 'start') {
  const sourceDir = flag('--source-dir');
  if (!sourceDir) fail('Missing --source-dir');
  state.deployedSources.push(sourceDir);
  save();
  out({ status: 0, result: { status: 'Succeeded', sourceDir } });
}

if (args[0] === 'package' && args[1] === 'installed' && args[2] === 'list') {
  out({
    status: 0,
    result: state.installedPackages.map((id) => ({ SubscriberPackageVersionId: id })),
  });
}

if (args[0] === 'package' && args[1] === 'install') {
  const pkg = flag('--package');
  if (!pkg) fail('Missing --package');
  if (!state.installedPackages.includes(pkg)) {
    state.installedPackages.push(pkg);
    // Fresh CheckR install grants CKR_BypassGate & CKR_Audit_Maintenance to System Administrator.
    state.setupEntityAccess.push(
      {
        Id: nextId('0J0'),
        ParentId: '0PS-PROFILE-ADMIN',
        ProfileName: 'System Administrator',
        IsOwnedByProfile: true,
        SetupEntityId: '0CP000000000001AAA',
        DeveloperName: 'CKR_BypassGate',
      },
      {
        Id: nextId('0J0'),
        ParentId: '0PS-PROFILE-ADMIN',
        ProfileName: 'System Administrator',
        IsOwnedByProfile: true,
        SetupEntityId: '0CP000000000002AAA',
        DeveloperName: 'CKR_Audit_Maintenance',
      }
    );
    save();
  }
  out({ status: 0, result: { Status: 'SUCCESS', SubscriberPackageVersionId: pkg } });
}

if (args[0] === 'org' && args[1] === 'create' && args[2] === 'user') {
  const def = JSON.parse(entry.definitionContent || '{}');
  if (!def.Username) fail('Missing Username in user definition');
  if (findUserByUsername(def.Username)) fail('Duplicate username: ' + def.Username);
  const license = def.profileName === 'Standard Platform User' ? 'Salesforce Platform' : 'Salesforce';
  if (license === 'Salesforce Platform') {
    if (state.freePlatformLicenses < 1) fail('No Salesforce Platform licenses available');
    state.freePlatformLicenses -= 1;
  } else {
    if (state.freeSalesforceLicenses < 1) fail('No Salesforce licenses available');
    state.freeSalesforceLicenses -= 1;
  }
  const user = {
    Id: nextId('005'),
    Username: def.Username,
    FirstName: def.FirstName,
    LastName: def.LastName,
    ProfileName: def.profileName,
    IsActive: true,
  };
  state.users.push(user);
  save();
  out({ status: 0, result: { id: user.Id, username: user.Username } });
}

if (args[0] === 'org' && args[1] === 'assign' && args[2] === 'permset') {
  const name = flag('--name');
  const onBehalfOf = flag('--on-behalf-of') || state.adminUsername;
  const user = findUserByUsername(onBehalfOf);
  const ps = findPermsetByName(name);
  if (!user || !ps) fail('User or permission set not found: ' + onBehalfOf + ' / ' + name);
  if (state.permsetFailures && state.permsetFailures[name]) {
    out({
      status: 0,
      result: {
        successes: [],
        failures: [{ name: onBehalfOf, message: state.permsetFailures[name] }],
      },
    });
  }
  const already = state.permissionSetAssignments.some(
    (a) => a.AssigneeId === user.Id && a.PermissionSetName === name
  );
  if (!already) {
    state.permissionSetAssignments.push({
      Id: nextId('0Pa'),
      AssigneeId: user.Id,
      PermissionSetName: name,
    });
    save();
  }
  out({ status: 0, result: { successes: [{ name: onBehalfOf, value: name }], failures: [] } });
}

if (args[0] === 'data' && args[1] === 'query') {
  const q = flag('--query') || '';

  if (/FROM Organization\\b/i.test(q)) {
    out({ status: 0, result: { records: [state.orgRecord] } });
  }

  if (/FROM UserLicense\\b/i.test(q)) {
    const licName = parseEq(q, 'Name');
    if (licName === 'Salesforce Platform') {
      out({
        status: 0,
        result: {
          records: [
            { Name: 'Salesforce Platform', TotalLicenses: 1, UsedLicenses: 1 - state.freePlatformLicenses },
          ],
        },
      });
    }
    if (licName === 'Salesforce') {
      out({
        status: 0,
        result: {
          records: [{ Name: 'Salesforce', TotalLicenses: 3, UsedLicenses: 3 - state.freeSalesforceLicenses }],
        },
      });
    }
    fail('Unexpected UserLicense query: ' + q);
  }

  if (/FROM Account\\b/i.test(q)) {
    const inKeys = parseInList(q, 'Demo_Key__c');
    const eqKey = parseEq(q, 'Demo_Key__c');
    let recs = state.accounts;
    if (inKeys) recs = recs.filter((a) => inKeys.includes(a.Demo_Key__c));
    else if (eqKey) recs = recs.filter((a) => a.Demo_Key__c === eqKey);
    else fail('Unexpected Account query: ' + q);
    out({ status: 0, result: { records: recs } });
  }

  if (/FROM Gift_Subscription__c\\b/i.test(q)) {
    const inKeys = parseInList(q, 'Demo_Key__c');
    const eqKey = parseEq(q, 'Demo_Key__c');
    let recs = state.subscriptions;
    if (inKeys) recs = recs.filter((s) => inKeys.includes(s.Demo_Key__c));
    else if (eqKey) recs = recs.filter((s) => s.Demo_Key__c === eqKey);
    else fail('Unexpected Gift_Subscription__c query: ' + q);
    const enriched = recs.map((s) => {
      const acct = state.accounts.find((a) => a.Id === s.Account__c);
      return { ...s, Account__r: acct ? { Name: acct.Name } : null };
    });
    out({ status: 0, result: { records: enriched } });
  }

  if (/FROM User\\b/i.test(q)) {
    const username = parseEq(q, 'Username');
    if (!username) fail('Unexpected User query: ' + q);
    const u = findUserByUsername(username);
    out({ status: 0, result: { records: u ? [{ Id: u.Id, Username: u.Username }] : [] } });
  }

  if (/FROM PermissionSetAssignment\\b/i.test(q)) {
    const assigneeId = parseEq(q, 'AssigneeId');
    const assigneeUsername = parseEq(q, 'Assignee\\\\.Username');
    const psName = parseEq(q, 'PermissionSet\\\\.Name');
    const psIn = parseInList(q, 'PermissionSet\\\\.Name');
    let recs = state.permissionSetAssignments;
    if (assigneeId) recs = recs.filter((a) => a.AssigneeId === assigneeId);
    else if (assigneeUsername) {
      const u = findUserByUsername(assigneeUsername);
      recs = u ? recs.filter((a) => a.AssigneeId === u.Id) : [];
    } else fail('Unexpected PermissionSetAssignment query: ' + q);
    if (psName) recs = recs.filter((a) => a.PermissionSetName === psName);
    else if (psIn) recs = recs.filter((a) => psIn.includes(a.PermissionSetName));
    out({ status: 0, result: { records: recs.map((r) => ({ Id: r.Id })) } });
  }

  if (/FROM PermissionSet\\b/i.test(q)) {
    const psName = parseEq(q, 'Name');
    if (!psName) fail('Unexpected PermissionSet query: ' + q);
    const ps = findPermsetByName(psName);
    out({ status: 0, result: { records: ps ? [{ Id: ps.Id, Name: ps.Name }] : [] } });
  }

  if (/FROM Group\\b/i.test(q)) {
    const devName = parseEq(q, 'DeveloperName');
    if (!devName) fail('Unexpected Group query: ' + q);
    const g = findGroupByName(devName);
    out({ status: 0, result: { records: g ? [{ Id: g.Id, DeveloperName: g.DeveloperName }] : [] } });
  }

  if (/FROM GroupMember\\b/i.test(q)) {
    const userId = parseEq(q, 'UserOrGroupId');
    const groupId = parseEq(q, 'GroupId');
    const groupDevName = parseEq(q, 'Group\\\\.DeveloperName');
    const groupIn = parseInList(q, 'Group\\\\.DeveloperName');
    let recs = state.groupMembers;
    if (userId) recs = recs.filter((m) => m.UserOrGroupId === userId);
    if (groupId) {
      const g = findGroupById(groupId);
      recs = g ? recs.filter((m) => m.GroupDeveloperName === g.DeveloperName) : [];
    }
    if (groupDevName) recs = recs.filter((m) => m.GroupDeveloperName === groupDevName);
    if (groupIn) recs = recs.filter((m) => groupIn.includes(m.GroupDeveloperName));
    out({ status: 0, result: { records: recs.map((r) => ({ Id: r.Id })) } });
  }

  if (/FROM SetupEntityAccess\\b/i.test(q)) {
    const parentId = parseEq(q, 'ParentId');
    const entityId = parseEq(q, 'SetupEntityId');
    let recs = state.setupEntityAccess;
    if (parentId && entityId) {
      recs = recs.filter((g) => g.ParentId === parentId && g.SetupEntityId === entityId);
    } else if (/Parent\\.IsOwnedByProfile\\s*=\\s*true/i.test(q)) {
      recs = recs.filter(
        (g) => g.IsOwnedByProfile && (g.DeveloperName === 'CKR_BypassGate' || g.DeveloperName === 'CKR_Audit_Maintenance')
      );
    } else {
      fail('Unexpected SetupEntityAccess query: ' + q);
    }
    out({
      status: 0,
      result: {
        records: recs.map((g) => ({
          Id: g.Id,
          ParentId: g.ParentId,
          Parent: { Profile: { Name: g.ProfileName } },
          SetupEntityId: g.SetupEntityId,
          SetupEntity: { DeveloperName: g.DeveloperName },
        })),
      },
    });
  }

  if (/FROM CKR_ChecklistTemplate__c\\b/i.test(q)) {
    const devName = parseEq(q, 'CKR_DeveloperName__c');
    if (!devName) fail('Unexpected CKR_ChecklistTemplate__c query: ' + q);
    const recs = state.templates.filter((t) => t.CKR_DeveloperName__c === devName);
    out({ status: 0, result: { records: recs } });
  }

  if (/FROM CKR_ChecklistInstance__c\\b/i.test(q)) {
    const tplId = parseEq(q, 'CKR_ChecklistTemplate__c');
    const tplDevName = parseEq(q, 'CKR_ChecklistTemplate__r\\\\.CKR_DeveloperName__c');
    const parentId = parseEq(q, 'CKR_ParentRecordId__c');
    let recs = state.instances;
    if (parentId) recs = recs.filter((i) => i.CKR_ParentRecordId__c === parentId);
    if (tplId) recs = recs.filter((i) => i.CKR_ChecklistTemplate__c === tplId);
    if (tplDevName) {
      const tpl = state.templates.find((t) => t.CKR_DeveloperName__c === tplDevName);
      recs = tpl ? recs.filter((i) => i.CKR_ChecklistTemplate__c === tpl.Id) : [];
    }
    out({ status: 0, result: { records: recs } });
  }

  fail('Unexpected SOQL query: ' + q);
}

if (args[0] === 'data' && args[1] === 'upsert' && args[2] === 'bulk') {
  const sobject = flag('--sobject');
  if (state.partialBulkFailure && state.partialBulkFailure.sobject === sobject) {
    out({
      status: 0,
      result: {
        jobInfo: { state: 'JobComplete', numberRecordsFailed: 1 },
        failedResults: [{ sf__Error: state.partialBulkFailure.message || 'Injected partial failure' }],
      },
    });
  }
  const rows = parseCsv(entry.fileContent || '');
  if (sobject === 'Account') {
    for (const row of rows) {
      const existing = state.accounts.find((a) => a.Demo_Key__c === row.Demo_Key__c);
      if (existing) {
        existing.Name = row.Name;
        existing.Industry = row.Industry;
        if ('Region__c' in row) existing.Region__c = row.Region__c;
      } else {
        state.accounts.push({
          Id: nextId('001'),
          Demo_Key__c: row.Demo_Key__c,
          Name: row.Name,
          Industry: row.Industry,
          Region__c: row.Region__c || '',
          Type: '',
          OwnerId: state.users[0].Id,
        });
      }
    }
    save();
    out({ status: 0, result: { jobInfo: { state: 'JobComplete', numberRecordsFailed: 0 } } });
  }
  if (sobject === 'Gift_Subscription__c') {
    const failed = [];
    for (const row of rows) {
      const existing = state.subscriptions.find((s) => s.Demo_Key__c === row.Demo_Key__c);
      if (!existing) {
        // Insert (ISNEW() == true): Expired_Subscription_Locked allows inserts when NOT(ISNEW()) guards it.
        state.subscriptions.push({
          Id: nextId('a00'),
          Demo_Key__c: row.Demo_Key__c,
          Name: row.Name,
          Account__c: row.Account__c,
          Status__c: row.Status__c,
          Renewal_Amount__c: Number(row.Renewal_Amount__c),
          Gift_End_Date__c: row.Gift_End_Date__c,
          Next_Renewal_Date__c: row.Next_Renewal_Date__c,
          Last_Renewed_On__c: row.Last_Renewed_On__c,
          Paused_Until__c: row.Paused_Until__c,
          Needs_Approval__c: row.Needs_Approval__c === 'true',
          Receipt_Sent__c: row.Receipt_Sent__c === 'true',
        });
      } else {
        // Update: run Gift_Subscription_Defaults before-save flow first!
        const nextDateChanged = row.Next_Renewal_Date__c !== existing.Next_Renewal_Date__c;
        const amountChanged = Number(row.Renewal_Amount__c) !== Number(existing.Renewal_Amount__c);
        let newStatus = row.Status__c;
        if (nextDateChanged) {
          newStatus = 'Active';
        }
        // Then run Expired_Subscription_Locked validation rule.
        if (newStatus === 'Expired' && (nextDateChanged || amountChanged)) {
          failed.push({ sf__Error: "Expired gift subscriptions can't be renewed or repriced." });
          continue;
        }
        existing.Name = row.Name;
        existing.Account__c = row.Account__c;
        existing.Status__c = newStatus;
        existing.Renewal_Amount__c = Number(row.Renewal_Amount__c);
        existing.Gift_End_Date__c = row.Gift_End_Date__c;
        existing.Next_Renewal_Date__c = row.Next_Renewal_Date__c;
        existing.Last_Renewed_On__c = row.Last_Renewed_On__c;
        existing.Paused_Until__c = row.Paused_Until__c;
        existing.Needs_Approval__c = row.Needs_Approval__c === 'true';
        existing.Receipt_Sent__c = row.Receipt_Sent__c === 'true';
      }
    }
    save();
    out({
      status: 0,
      result: {
        jobInfo: { state: 'JobComplete', numberRecordsFailed: failed.length },
        failedResults: failed,
      },
    });
  }
  fail('Unexpected bulk upsert sobject: ' + sobject);
}

if (args[0] === 'data' && args[1] === 'delete' && args[2] === 'bulk') {
  const sobject = flag('--sobject');
  const rows = parseCsv(entry.fileContent || '');
  const ids = new Set(rows.map((r) => r.Id));
  if (sobject === 'Account') {
    state.accounts = state.accounts.filter((a) => !ids.has(a.Id));
    save();
    out({ status: 0, result: { jobInfo: { state: 'JobComplete', numberRecordsFailed: 0 } } });
  }
  if (sobject === 'Gift_Subscription__c') {
    state.subscriptions = state.subscriptions.filter((s) => !ids.has(s.Id));
    save();
    out({ status: 0, result: { jobInfo: { state: 'JobComplete', numberRecordsFailed: 0 } } });
  }
  fail('Unexpected bulk delete sobject: ' + sobject);
}

if (args[0] === 'data' && args[1] === 'create' && args[2] === 'record') {
  const sobject = flag('--sobject');
  const kv = parseKv(flag('--values'));
  if (sobject === 'PermissionSetAssignment') {
    const ps = findPermsetById(kv.PermissionSetId);
    if (!ps) fail('PermissionSet not found: ' + kv.PermissionSetId);
    const rec = { Id: nextId('0Pa'), AssigneeId: kv.AssigneeId, PermissionSetName: ps.Name };
    state.permissionSetAssignments.push(rec);
    save();
    out({ status: 0, result: { id: rec.Id } });
  }
  if (sobject === 'GroupMember') {
    const g = findGroupById(kv.GroupId);
    if (!g) fail('Group not found: ' + kv.GroupId);
    const rec = { Id: nextId('011'), GroupDeveloperName: g.DeveloperName, UserOrGroupId: kv.UserOrGroupId };
    state.groupMembers.push(rec);
    save();
    out({ status: 0, result: { id: rec.Id } });
  }
  if (sobject === 'SetupEntityAccess') {
    const devName = kv.SetupEntityId === '0CP000000000001AAA' ? 'CKR_BypassGate' : 'CKR_Audit_Maintenance';
    const rec = {
      Id: nextId('0J0'),
      ParentId: kv.ParentId,
      ProfileName: 'System Administrator',
      IsOwnedByProfile: true,
      SetupEntityId: kv.SetupEntityId,
      DeveloperName: devName,
    };
    state.setupEntityAccess.push(rec);
    save();
    out({ status: 0, result: { id: rec.Id } });
  }
  fail('Unexpected create record sobject: ' + sobject);
}

if (args[0] === 'data' && args[1] === 'delete' && args[2] === 'record') {
  const sobject = flag('--sobject');
  const recordId = flag('--record-id');
  if (sobject === 'PermissionSetAssignment') {
    state.permissionSetAssignments = state.permissionSetAssignments.filter((r) => r.Id !== recordId);
    save();
    out({ status: 0, result: { id: recordId } });
  }
  if (sobject === 'GroupMember') {
    state.groupMembers = state.groupMembers.filter((r) => r.Id !== recordId);
    save();
    out({ status: 0, result: { id: recordId } });
  }
  if (sobject === 'SetupEntityAccess') {
    state.setupEntityAccess = state.setupEntityAccess.filter((r) => r.Id !== recordId);
    save();
    out({ status: 0, result: { id: recordId } });
  }
  if (sobject === 'CKR_ChecklistInstance__c') {
    state.instances = state.instances.filter((r) => r.Id !== recordId);
    save();
    out({ status: 0, result: { id: recordId } });
  }
  fail('Unexpected delete record sobject: ' + sobject);
}

if (args[0] === 'apex' && args[1] === 'run') {
  const filePath = flag('--file') || '';
  const code = entry.fileContent || '';
  if (filePath.endsWith('nightly-sweep.apex')) {
    if (!code.includes("Demo_Key__c = 'bb-sub-gs-01482'")) {
      fail('nightly-sweep.apex must query by Demo_Key__c = bb-sub-gs-01482');
    }
    const sub = state.subscriptions.find((s) => s.Demo_Key__c === 'bb-sub-gs-01482');
    if (!sub) fail('GS-01482 not found for sweep');
    const d = new Date(sub.Next_Renewal_Date__c + 'T00:00:00Z');
    d.setUTCMonth(d.getUTCMonth() + 1);
    sub.Next_Renewal_Date__c = d.toISOString().slice(0, 10);
    // Before-save flow Gift_Subscription_Defaults flips Status__c to Active before Expired_Subscription_Locked runs.
    sub.Status__c = 'Active';
    save();
    out({ status: 0, result: { success: true } });
  }
  if (filePath.endsWith('layers/checkr/apex/seed.apex')) {
    if (code.includes("FirstName = 'Alex'")) {
      fail('checkr seed.apex must not select Alex by FirstName/LastName');
    }
    const orgIdClean = String(state.orgRecord.Id).replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
    const suffix = orgIdClean.slice(-8);
    const expectedAlexUsername = 'alex.' + suffix + '@brewtiful-beans.example';
    const demoAlex = findUserByUsername(expectedAlexUsername);
    const ownerId = demoAlex ? demoAlex.Id : state.users[0].Id;

    let tpl = state.templates.find((t) => t.CKR_DeveloperName__c === 'Wholesale_Buyer_Onboarding');
    if (!tpl) {
      tpl = {
        Id: nextId('a10'),
        CKR_DeveloperName__c: 'Wholesale_Buyer_Onboarding',
        CKR_Active__c: true,
        CKR_Status__c: 'Published',
      };
      state.templates.push(tpl);
    }

    const desiredTypes = {
      'bb-acct-daily-grind': 'Prospect',
      'bb-acct-copper-kettle': 'Customer - Direct',
      'bb-acct-harbor-roasters': 'Customer - Direct',
      'bb-acct-morning-ritual': 'Prospect',
    };
    const toUpdate = state.accounts.filter(
      (a) => Object.hasOwn(desiredTypes, a.Demo_Key__c) && (a.Type !== desiredTypes[a.Demo_Key__c] || a.OwnerId !== ownerId)
    );
    const pausesTemplate = code.includes('CKR_Active__c = false');
    const gateActive = tpl.CKR_Active__c && tpl.CKR_Status__c === 'Published' && !adminHasBypassGate();
    if (toUpdate.length > 0) {
      if (gateActive && !pausesTemplate) {
        fail('CheckR gate blocked Account Type change to Customer - Direct');
      }
      for (const acct of toUpdate) {
        acct.Type = desiredTypes[acct.Demo_Key__c];
        acct.OwnerId = ownerId;
      }
    }
    // Restored to active in finally block.
    tpl.CKR_Active__c = true;

    const dailyGrind = state.accounts.find((a) => a.Demo_Key__c === 'bb-acct-daily-grind');
    if (dailyGrind) {
      const hasInst = state.instances.some(
        (i) =>
          i.CKR_ChecklistTemplate__c === tpl.Id &&
          i.CKR_ParentObjectApiName__c === 'Account' &&
          i.CKR_ParentRecordId__c === dailyGrind.Id
      );
      if (!hasInst) {
        state.instances.push({
          Id: nextId('a11'),
          CKR_ChecklistTemplate__c: tpl.Id,
          CKR_ChecklistTemplateVersion__c: 'a12000000000001AAA',
          CKR_ParentObjectApiName__c: 'Account',
          CKR_ParentRecordId__c: dailyGrind.Id,
        });
      }
    }
    save();
    out({ status: 0, result: { success: true } });
  }
  fail('Unexpected apex run file: ' + filePath);
}

fail('Unexpected fake sf command: ' + cmd + ' (' + joined + ')');
`;
  writeFileSync(sfPath, script, 'utf8');
  chmodSync(sfPath, 0o755);

  return {
    dir,
    readState() {
      return JSON.parse(readFileSync(stateFile, 'utf8'));
    },
    writeState(mutator) {
      const s = JSON.parse(readFileSync(stateFile, 'utf8'));
      mutator(s);
      writeFileSync(stateFile, JSON.stringify(s, null, 2), 'utf8');
    },
    readCalls() {
      try {
        return readFileSync(logFile, 'utf8')
          .trim()
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line));
      } catch {
        return [];
      }
    },
    clearCalls() {
      writeFileSync(logFile, '', 'utf8');
    },
    runSfFn(args, { allowFailure = false } = {}) {
      const result = spawnSync(sfPath, args, { encoding: 'utf8' });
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
    },
    cleanup() {
      rmSync(dir, { recursive: true, force: true });
      cleanupCheckrStateFile(orgRecord?.Id);
    },
  };
}

function runDemo(args, fakeDir, extraEnv = {}) {
  return spawnSync(process.execPath, [DEMO_SCRIPT, ...args], {
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${fakeDir}:${process.env.PATH}`,
      ...extraEnv,
    },
  });
}

function scratchOrgRecord(id = '00Dxx0000001gAbEAA') {
  return {
    Id: id,
    IsSandbox: true,
    OrganizationType: 'Developer Edition',
    TrialExpirationDate: '2027-01-22T00:00:00.000+0000',
  };
}

function devEditionOrgRecord(id = '00Dxx0000002dEvEAA') {
  return {
    Id: id,
    IsSandbox: false,
    OrganizationType: 'Developer Edition',
    TrialExpirationDate: null,
  };
}

test('parseArgs enforces --org, rejects --create --reset, and validates layers/flags', () => {
  assert.throws(() => parseArgs([]), /Missing required flag --org/);
  assert.throws(() => parseArgs(['--org', 'x', '--create', '--reset']), /Incompatible flags/);
  assert.throws(() => parseArgs(['--org', 'x', '--with', 'unknown']), /Unknown layer/);
  assert.throws(() => parseArgs(['--org', 'x', '--bogus']), /Unknown flag/);
  assert.deepEqual(parseArgs(['--org', 'bb-test', '--create', '--with', 'warden,checkr', '--yes']), {
    org: 'bb-test',
    create: true,
    reset: false,
    yes: true,
    with: ['warden', 'checkr'],
  });
});

test('org safety check allows only scratch orgs and Developer Edition', () => {
  assert.equal(assertAllowedOrg(scratchOrgRecord()), 'scratch org');
  assert.equal(assertAllowedOrg(devEditionOrgRecord()), 'Developer Edition');
  for (const denied of [
    { IsSandbox: false, OrganizationType: 'Enterprise Edition', TrialExpirationDate: null },
    { IsSandbox: false, OrganizationType: 'Unlimited Edition', TrialExpirationDate: null },
    { IsSandbox: true, OrganizationType: 'Enterprise Edition', TrialExpirationDate: null },
    { IsSandbox: true, OrganizationType: 'Developer Edition', TrialExpirationDate: null },
  ]) {
    assert.equal(isAllowedOrg(denied).allowed, false);
    assert.throws(() => assertAllowedOrg(denied), /Refusing to modify org/);
  }
  assert.equal(isAllowedOrg(null).allowed, false);
});

test('username suffixing and date offsets are deterministic', () => {
  assert.equal(deriveOrgSuffix('00Dxx0000001gAbEAA'), '01gabeaa');
  assert.equal(
    suffixedUsername('maya@brewtiful-beans.example', '00Dxx0000001gAbEAA'),
    'maya.01gabeaa@brewtiful-beans.example'
  );
  assert.equal(resolveDateOffset(new Date('2026-12-23T12:00:00Z'), -22), '2026-12-01');
  assert.equal(resolveDateOffset(new Date('2026-12-23T12:00:00Z'), 1), '2026-12-24');
});

test('Expired_Subscription_Locked guards inserts with NOT(ISNEW()) and preserves sweep bypass', () => {
  const xml = readFileSync(
    join(
      REPO_ROOT,
      'force-app/main/default/objects/Gift_Subscription__c/validationRules/Expired_Subscription_Locked.validationRule-meta.xml'
    ),
    'utf8'
  );
  assert.match(xml, /NOT\(ISNEW\(\)\)/);
  assert.match(xml, /Status__c\s*=\s*"Expired"/);
  assert.match(xml, /ISCHANGED\(Next_Renewal_Date__c\)/);
  assert.match(xml, /ISCHANGED\(Renewal_Amount__c\)/);

  const fake = makeFakeSf({ orgRecord: scratchOrgRecord('00Dxx0000001rulEAA') });
  try {
    // Initial insert of all 60 records (including 11 Expired rows) succeeds.
    const summary = seedCore('bb-fake', { repoRoot: REPO_ROOT, runSfFn: fake.runSfFn });
    assert.equal(summary.subscriptionsSeeded, 60);

    // Nightly sweep runs before-save flow and flips GS-01482 to Active.
    fake.runSfFn(['apex', 'run', '--target-org', 'bb-fake', '--file', join(REPO_ROOT, 'scripts/apex/nightly-sweep.apex'), '--json']);
    const gsAfterSweep = fake.readState().subscriptions.find((s) => s.Demo_Key__c === 'bb-sub-gs-01482');
    assert.equal(gsAfterSweep.Status__c, 'Active');

    // Direct repricing of an Expired subscription (without flow changing Status__c) is blocked.
    const expired = fake.readState().subscriptions.find((s) => s.Status__c === 'Expired');
    assert.ok(expired);
    const csv = `Demo_Key__c,Name,Account__c,Status__c,Renewal_Amount__c,Gift_End_Date__c,Next_Renewal_Date__c,Last_Renewed_On__c,Paused_Until__c,Needs_Approval__c,Receipt_Sent__c\n${expired.Demo_Key__c},${expired.Name},${expired.Account__c},Expired,${Number(expired.Renewal_Amount__c) + 10},${expired.Gift_End_Date__c},${expired.Next_Renewal_Date__c},${expired.Last_Renewed_On__c},${expired.Paused_Until__c},false,false\n`;
    const tmpDir = mkdtempSync(join(tmpdir(), 'bb-vr-'));
    try {
      const f = join(tmpDir, 'reprice.csv');
      writeFileSync(f, csv, 'utf8');
      const res = fake.runSfFn(
        ['data', 'upsert', 'bulk', '--sobject', 'Gift_Subscription__c', '--external-id', 'Demo_Key__c', '--file', f, '--target-org', 'bb-fake', '--wait', '5', '--json'],
        { allowFailure: true }
      );
      assert.equal(res.json.result.jobInfo.numberRecordsFailed, 1);
      assert.match(res.json.result.failedResults[0].sf__Error, /Expired gift subscriptions can't be renewed or repriced/);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  } finally {
    fake.cleanup();
  }
});

test('assertDemoKeyRecord refuses missing, non-bb-, and out-of-scope keys', () => {
  const allowed = new Set(['bb-acct-hq']);
  assert.doesNotThrow(() => assertDemoKeyRecord({ Id: '0011', Demo_Key__c: 'bb-acct-hq' }, 'Account', allowed));
  assert.throws(() => assertDemoKeyRecord({ Id: '0012', Demo_Key__c: null }, 'Account', allowed), /Safety stop/);
  assert.throws(() => assertDemoKeyRecord({ Id: '0013', Demo_Key__c: 'customer-1' }, 'Account', allowed), /Safety stop/);
  assert.throws(() => assertDemoKeyRecord({ Id: '0014', Demo_Key__c: 'bb-wdn-acct-01' }, 'Account', allowed), /out-of-scope/);
});

test('CLI refuses production org without deploying or writing', () => {
  const fake = makeFakeSf({
    orgRecord: {
      Id: '00Dxx0000001prdEAA',
      IsSandbox: false,
      OrganizationType: 'Enterprise Edition',
      TrialExpirationDate: null,
    },
  });
  try {
    const res = runDemo(['--org', 'prod-alias', '--yes'], fake.dir);
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /Refusing to modify org/);
    const calls = fake.readCalls();
    assert.equal(
      calls.some((c) => c.args[0] === 'project' || c.args.includes('upsert') || c.args.includes('delete')),
      false
    );
  } finally {
    fake.cleanup();
  }
});

test('--create preflight and confirmation prevent unintended scratch org creation', async () => {
  // 1. Existing alias fails before creating.
  const fake1 = makeFakeSf({ aliases: ['existing-org'], orgRecord: scratchOrgRecord('00Dxx0000001cr1EAA') });
  try {
    const res = runDemo(['--org', 'existing-org', '--create', '--yes'], fake1.dir);
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /already exists/);
    assert.equal(fake1.readCalls().some((c) => c.args[0] === 'org' && c.args[1] === 'create'), false);
  } finally {
    fake1.cleanup();
  }

  // 2. Non-interactive without --yes fails without creating.
  const fake2 = makeFakeSf({ orgRecord: scratchOrgRecord('00Dxx0000001cr2EAA') });
  try {
    const nonTtyInput = Readable.from([]);
    nonTtyInput.isTTY = false;
    let outText = '';
    const output = new Writable({ write(chunk, _enc, cb) { outText += chunk.toString(); cb(); } });
    await assert.rejects(
      () => demoMain(['--org', 'new-org', '--create'], { runSfFn: fake2.runSfFn, input: nonTtyInput, output, log: () => {} }),
      /interactive confirmation/
    );
    assert.match(outText, /consumes a Dev Hub scratch org slot/);
    assert.equal(fake2.readCalls().some((c) => c.args[0] === 'org' && c.args[1] === 'create'), false);
  } finally {
    fake2.cleanup();
  }

  // 3. Interactive 'n' cancels cleanly without creating.
  const fake3 = makeFakeSf({ orgRecord: scratchOrgRecord('00Dxx0000001cr3EAA') });
  try {
    const ttyInput = Readable.from(['n\n']);
    ttyInput.isTTY = true;
    const output = new Writable({ write(_chunk, _enc, cb) { cb(); } });
    const logs = [];
    const code = await demoMain(['--org', 'new-org', '--create'], {
      runSfFn: fake3.runSfFn,
      input: ttyInput,
      output,
      log: (m) => logs.push(m),
    });
    assert.equal(code, 0);
    assert.ok(logs.some((m) => m.includes('Cancelled')));
    assert.equal(fake3.readCalls().some((c) => c.args[0] === 'org' && c.args[1] === 'create'), false);
  } finally {
    fake3.cleanup();
  }

  // 4. --create --yes creates org, deploys, seeds, and verifies.
  const fake4 = makeFakeSf({ orgRecord: scratchOrgRecord('00Dxx0000001cr4EAA') });
  try {
    const res = runDemo(['--org', 'new-org', '--create', '--yes'], fake4.dir);
    assert.equal(res.status, 0, res.stderr);
    assert.equal(fake4.readState().aliases.includes('new-org'), true);
    assert.equal(fake4.readState().accounts.length, 5);
    assert.equal(fake4.readState().subscriptions.length, 60);
  } finally {
    fake4.cleanup();
  }
});

test('repeat seed on a later day preserves initial dates and statuses; reset restores GS-01482', () => {
  const fake = makeFakeSf({ orgRecord: scratchOrgRecord('00Dxx0000001repEAA') });
  try {
    // Day 1 initial seed.
    const day1 = new Date('2026-12-23T12:00:00Z');
    const s1 = seedCore('bb-fake', { repoRoot: REPO_ROOT, baseDate: day1, runSfFn: fake.runSfFn });
    assert.equal(s1.accountsSeeded, 5);
    assert.equal(s1.subscriptionsSeeded, 60);
    const snapshot1 = JSON.parse(JSON.stringify(fake.readState().subscriptions));

    // Day 2 repeat run does not overwrite existing subscriptions or trigger before-save flow.
    const day2 = new Date('2026-12-24T12:00:00Z');
    fake.clearCalls();
    const s2 = seedCore('bb-fake', { repoRoot: REPO_ROOT, baseDate: day2, runSfFn: fake.runSfFn });
    assert.equal(s2.accountsSeeded, 0);
    assert.equal(s2.accountsSkipped, 5);
    assert.equal(s2.subscriptionsSeeded, 0);
    assert.equal(s2.subscriptionsSkipped, 60);
    assert.deepEqual(fake.readState().subscriptions, snapshot1);
    assert.equal(
      fake.readCalls().some((c) => c.args[0] === 'data' && c.args[1] === 'upsert' && c.args[2] === 'bulk'),
      false
    );

    // Ensure Gift_Subscriptions assigned for verify.
    assignPermissionSet('bb-fake', 'Gift_Subscriptions', { username: 'admin@bb-demo.example', runSfFn: fake.runSfFn });
    const v1 = verifyOrg('bb-fake', {
      repoRoot: REPO_ROOT,
      adminUsername: 'admin@bb-demo.example',
      todayIso: '2026-12-23',
      runSfFn: fake.runSfFn,
    });
    assert.equal(v1.ok, true, v1.issues.join('; '));

    // Simulate nightly sweep turning GS-01482 Active.
    fake.runSfFn(['apex', 'run', '--target-org', 'bb-fake', '--file', join(REPO_ROOT, 'scripts/apex/nightly-sweep.apex'), '--json']);
    assert.equal(fake.readState().subscriptions.find((s) => s.Demo_Key__c === 'bb-sub-gs-01482').Status__c, 'Active');

    // Initial-state verification catches swept GS-01482.
    const vSwept = verifyOrg('bb-fake', {
      repoRoot: REPO_ROOT,
      adminUsername: 'admin@bb-demo.example',
      expectInitialSubscriptions: true,
      todayIso: '2026-12-23',
      runSfFn: fake.runSfFn,
    });
    assert.equal(vSwept.ok, false);
    assert.ok(vSwept.issues.some((i) => i.includes('GS-01482')));

    // --reset deletes & re-inserts fresh so GS-01482 returns to Expired.
    const resetRes = runDemo(['--org', 'bb-fake', '--reset', '--yes'], fake.dir);
    assert.equal(resetRes.status, 0, resetRes.stderr);
    const gsAfterReset = fake.readState().subscriptions.find((s) => s.Demo_Key__c === 'bb-sub-gs-01482');
    assert.equal(gsAfterReset.Status__c, 'Expired');
    assert.equal(gsAfterReset.Renewal_Amount__c, 54);
  } finally {
    fake.cleanup();
  }
});

test('assignPermissionSet skips existing, propagates failures, and catches partial failures', () => {
  const fake = makeFakeSf({
    orgRecord: scratchOrgRecord('00Dxx0000001psaEAA'),
    permsetFailures: { Reports_Viewer: 'License mismatch' },
  });
  try {
    // First assignment succeeds.
    assert.equal(
      assignPermissionSet('bb-fake', 'Gift_Subscriptions', { username: 'admin@bb-demo.example', runSfFn: fake.runSfFn }),
      true
    );
    // Second assignment is skipped without writing.
    fake.clearCalls();
    assert.equal(
      assignPermissionSet('bb-fake', 'Gift_Subscriptions', { username: 'admin@bb-demo.example', runSfFn: fake.runSfFn }),
      false
    );
    assert.equal(fake.readCalls().some((c) => c.args[0] === 'org' && c.args[1] === 'assign'), false);

    // Partial failure in JSON result throws.
    assert.throws(
      () => assignPermissionSet('bb-fake', 'Reports_Viewer', { username: 'admin@bb-demo.example', runSfFn: fake.runSfFn }),
      /License mismatch/
    );
  } finally {
    fake.cleanup();
  }

  // CLI exit failure is propagated.
  const failing = makeFakeSf({
    orgRecord: scratchOrgRecord('00Dxx0000001psbEAA'),
    failCommands: [{ match: 'org assign permset', message: 'Metadata API error' }],
  });
  try {
    const res = runDemo(['--org', 'bb-fake', '--yes'], failing.dir);
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /Metadata API error/);
  } finally {
    failing.cleanup();
  }

  // Bulk partial failure is propagated.
  const partialBulk = makeFakeSf({
    orgRecord: scratchOrgRecord('00Dxx0000001pscEAA'),
    partialBulkFailure: { sobject: 'Gift_Subscription__c', message: 'FIELD_CUSTOM_VALIDATION_EXCEPTION' },
  });
  try {
    const res = runDemo(['--org', 'bb-fake', '--yes'], partialBulk.dir);
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /FIELD_CUSTOM_VALIDATION_EXCEPTION/);
  } finally {
    partialBulk.cleanup();
  }
});

test('warden provisions Maya and Alex with org-suffixed usernames and reconciles corrected drift', () => {
  const orgId = '00Dxx0000001wdnEAA';
  const suffix = deriveOrgSuffix(orgId);
  const mayaUsername = `maya.${suffix}@brewtiful-beans.example`;
  const alexUsername = `alex.${suffix}@brewtiful-beans.example`;

  const fake = makeFakeSf({
    orgRecord: scratchOrgRecord(orgId),
    freeSalesforceLicenses: 2,
  });
  try {
    const res1 = runDemo(['--org', 'bb-fake', '--with', 'warden', '--yes'], fake.dir);
    assert.equal(res1.status, 0, res1.stderr);

    const state1 = fake.readState();
    assert.equal(state1.accounts.length, 45);
    const maya = state1.users.find((u) => u.Username === mayaUsername);
    const alex = state1.users.find((u) => u.Username === alexUsername);
    assert.ok(maya, 'Maya should be created');
    assert.ok(alex, 'Alex should be created');

    const mayaPs = state1.permissionSetAssignments.filter((a) => a.AssigneeId === maya.Id).map((a) => a.PermissionSetName).sort();
    assert.deepEqual(mayaPs, ['Data_Export', 'Sales_Console', 'Service_Console']);
    const alexPs = state1.permissionSetAssignments.filter((a) => a.AssigneeId === alex.Id).map((a) => a.PermissionSetName).sort();
    assert.deepEqual(alexPs, ['Reports_Viewer', 'Sales_Console']);

    // Simulate drift repair: grant Reports_Viewer to Maya.
    fake.writeState((s) => {
      s.permissionSetAssignments.push({
        Id: '0PaDRIFT0000001AAA',
        AssigneeId: maya.Id,
        PermissionSetName: 'Reports_Viewer',
      });
    });

    // Rerun --with warden: reconciles Maya back to missing Reports_Viewer.
    const res2 = runDemo(['--org', 'bb-fake', '--with', 'warden', '--yes'], fake.dir);
    assert.equal(res2.status, 0, res2.stderr);
    const mayaPsAfter = fake.readState().permissionSetAssignments
      .filter((a) => a.AssigneeId === maya.Id)
      .map((a) => a.PermissionSetName)
      .sort();
    assert.deepEqual(mayaPsAfter, ['Data_Export', 'Sales_Console', 'Service_Console']);
  } finally {
    fake.cleanup();
  }
});

test('warden skips users when free Salesforce licenses are insufficient and still succeeds', () => {
  const fake = makeFakeSf({
    orgRecord: scratchOrgRecord('00Dxx0000001wlsEAA'),
    freeSalesforceLicenses: 1,
  });
  try {
    const res = runDemo(['--org', 'bb-fake', '--with', 'warden', '--yes'], fake.dir);
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /Skipping Warden demo users/);
    assert.equal(fake.readState().accounts.length, 45);
    assert.equal(
      fake.readCalls().some((c) => c.args[0] === 'org' && c.args[1] === 'create' && c.args[2] === 'user'),
      false
    );
  } finally {
    fake.cleanup();
  }
});

test('checkr isolates fresh install grants, supports restoreCheckrState, and protects pre-existing DE CheckR config', () => {
  // 1. Fresh install on scratch org with an extra custom profile grant.
  const orgId1 = '00Dxx0000001ck1EAA';
  const fake1 = makeFakeSf({
    orgRecord: scratchOrgRecord(orgId1),
    freePlatformLicenses: 1,
    initialSetupEntityAccess: [
      {
        Id: '0J0CUSTOM000001AAA',
        ParentId: '0PS-PROFILE-CUSTOM',
        ProfileName: 'Custom Ops',
        IsOwnedByProfile: true,
        SetupEntityId: '0CP000000000001AAA',
        DeveloperName: 'CKR_BypassGate',
      },
    ],
  });
  try {
    const res = runDemo(['--org', 'bb-fake', '--with', 'checkr', '--yes'], fake1.dir);
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, new RegExp(CHECKR_PACKAGE_VERSION_ID));

    const st = fake1.readState();
    // Only System Administrator grants removed; Custom Ops preserved.
    assert.equal(st.setupEntityAccess.length, 1);
    assert.equal(st.setupEntityAccess[0].ProfileName, 'Custom Ops');
    // CKR_Admin assigned to admin user.
    assert.ok(
      st.permissionSetAssignments.some(
        (a) => a.AssigneeId === st.users[0].Id && a.PermissionSetName === 'CKR_Admin'
      )
    );
    // Priya created with CKR_User and BB_Credit_Officer.
    const priya = st.users.find((u) => u.Username.startsWith('priya.'));
    assert.ok(priya);
    const priyaPs = st.permissionSetAssignments.filter((a) => a.AssigneeId === priya.Id).map((a) => a.PermissionSetName).sort();
    assert.deepEqual(priyaPs, ['BB_Credit_Officer', 'CKR_User']);
    // Checklist instance created on Daily Grind.
    const dailyGrind = st.accounts.find((a) => a.Demo_Key__c === 'bb-acct-daily-grind');
    assert.ok(st.instances.some((i) => i.CKR_ParentRecordId__c === dailyGrind.Id));

    // Restore CheckR state undoes System Administrator grant removal and demo-added CKR_Admin.
    const restored = restoreCheckrState('bb-fake', orgId1, {
      repoRoot: REPO_ROOT,
      runSfFn: fake1.runSfFn,
      log: () => {},
    });
    assert.equal(restored.restoredGrants, 2);
    assert.equal(restored.removedCkrAdmin, true);
    assert.equal(fake1.readState().setupEntityAccess.length, 3);
    assert.equal(
      fake1.readState().permissionSetAssignments.some(
        (a) => a.AssigneeId === st.users[0].Id && a.PermissionSetName === 'CKR_Admin'
      ),
      false
    );
  } finally {
    fake1.cleanup();
  }

  // 2. Pre-existing CheckR on Developer Edition org: grants and CKR_Admin untouched.
  const orgId2 = '00Dxx0000001ck2EAA';
  const fake2 = makeFakeSf({
    orgRecord: devEditionOrgRecord(orgId2),
    installedPackages: [CHECKR_PACKAGE_VERSION_ID],
    freePlatformLicenses: 0,
    initialSetupEntityAccess: [
      {
        Id: '0J0EXISTING0001AAA',
        ParentId: '0PS-PROFILE-ADMIN',
        ProfileName: 'System Administrator',
        IsOwnedByProfile: true,
        SetupEntityId: '0CP000000000001AAA',
        DeveloperName: 'CKR_BypassGate',
      },
    ],
  });
  try {
    const res = runDemo(['--org', 'bb-de', '--with', 'checkr', '--yes'], fake2.dir);
    assert.equal(res.status, 0, res.stderr);
    const st2 = fake2.readState();
    assert.equal(st2.setupEntityAccess.length, 1);
    assert.equal(st2.setupEntityAccess[0].Id, '0J0EXISTING0001AAA');
    assert.equal(
      st2.permissionSetAssignments.some(
        (a) => a.AssigneeId === st2.users[0].Id && a.PermissionSetName === 'CKR_Admin'
      ),
      false
    );
    assert.match(res.stdout, /outside this demo/);
  } finally {
    fake2.cleanup();
  }
});

test('checkr ignores non-demo Alex Kim and recreates checklist instance after --reset --with checkr', () => {
  const orgId = '00Dxx0000001alxEAA';
  const fake = makeFakeSf({
    orgRecord: devEditionOrgRecord(orgId),
    freePlatformLicenses: 1,
    initialUsers: [
      {
        Id: '005EXISTINGALEXAAA',
        Username: 'alex.kim@customer.example',
        FirstName: 'Alex',
        LastName: 'Kim',
        ProfileName: 'Standard User',
        IsActive: true,
      },
    ],
  });
  try {
    const res1 = runDemo(['--org', 'bb-de', '--with', 'checkr', '--yes'], fake.dir);
    assert.equal(res1.status, 0, res1.stderr);

    const st1 = fake.readState();
    const dailyGrind1 = st1.accounts.find((a) => a.Demo_Key__c === 'bb-acct-daily-grind');
    assert.notEqual(dailyGrind1.OwnerId, '005EXISTINGALEXAAA');
    assert.equal(dailyGrind1.OwnerId, st1.users[0].Id);
    assert.equal(st1.instances.length, 1);
    assert.equal(st1.instances[0].CKR_ParentRecordId__c, dailyGrind1.Id);

    // Reset with checkr deletes old instance, recreates Daily Grind with new Id, updates Customer - Direct
    // cleanly past the existing active template gate, and creates a new checklist instance.
    const res2 = runDemo(['--org', 'bb-de', '--with', 'checkr', '--reset', '--yes'], fake.dir);
    assert.equal(res2.status, 0, res2.stderr);

    const st2 = fake.readState();
    const dailyGrind2 = st2.accounts.find((a) => a.Demo_Key__c === 'bb-acct-daily-grind');
    assert.notEqual(dailyGrind2.Id, dailyGrind1.Id);
    assert.equal(st2.instances.length, 1);
    assert.equal(st2.instances[0].CKR_ParentRecordId__c, dailyGrind2.Id);
    assert.equal(st2.accounts.find((a) => a.Demo_Key__c === 'bb-acct-copper-kettle').Type, 'Customer - Direct');
    assert.equal(st2.templates[0].CKR_Active__c, true);
  } finally {
    fake.cleanup();
  }
});

test('sequential layer installs and scoped reset keep Warden records untouched on core-only reset', () => {
  const orgId = '00Dxx0000001seqEAA';
  const fake = makeFakeSf({
    orgRecord: scratchOrgRecord(orgId),
    freeSalesforceLicenses: 2,
    freePlatformLicenses: 1,
  });
  try {
    // 1. Core install.
    const rCore = runDemo(['--org', 'bb-seq', '--yes'], fake.dir);
    assert.equal(rCore.status, 0, rCore.stderr);
    assert.equal(fake.readState().accounts.length, 5);

    // 2. Add Warden separately.
    const rWarden = runDemo(['--org', 'bb-seq', '--with', 'warden', '--yes'], fake.dir);
    assert.equal(rWarden.status, 0, rWarden.stderr);
    assert.equal(fake.readState().accounts.length, 45);

    // 3. Add CheckR separately (tour flow): 45 accounts remain, verification passes!
    const rCheckr = runDemo(['--org', 'bb-seq', '--with', 'checkr', '--yes'], fake.dir);
    assert.equal(rCheckr.status, 0, rCheckr.stderr);
    assert.equal(fake.readState().accounts.length, 45);

    // Demo Alex (from Warden) now owns the CheckR demo accounts.
    const suffix = deriveOrgSuffix(orgId);
    const demoAlex = fake.readState().users.find((u) => u.Username === `alex.${suffix}@brewtiful-beans.example`);
    const dailyGrind = fake.readState().accounts.find((a) => a.Demo_Key__c === 'bb-acct-daily-grind');
    assert.equal(dailyGrind.OwnerId, demoAlex.Id);

    // 4. Core-only --reset deletes ONLY the 5 core accounts & 60 core subs;
    // Warden's 40 accounts and user assignments remain intact.
    const maya = fake.readState().users.find((u) => u.Username === `maya.${suffix}@brewtiful-beans.example`);
    const mayaPsBefore = fake.readState().permissionSetAssignments.filter((a) => a.AssigneeId === maya.Id).length;
    assert.equal(mayaPsBefore, 3);

    const rResetCore = runDemo(['--org', 'bb-seq', '--reset', '--yes'], fake.dir);
    assert.equal(rResetCore.status, 0, rResetCore.stderr);
    assert.equal(fake.readState().accounts.length, 45);
    assert.equal(fake.readState().accounts.filter((a) => a.Demo_Key__c.startsWith('bb-wdn-')).length, 40);
    assert.equal(fake.readState().permissionSetAssignments.filter((a) => a.AssigneeId === maya.Id).length, 3);
  } finally {
    fake.cleanup();
  }
});

test('combined --with warden,checkr installs all layers cleanly from scratch', () => {
  const orgId = '00Dxx0000001cmbEAA';
  const fake = makeFakeSf({
    orgRecord: scratchOrgRecord(orgId),
    freeSalesforceLicenses: 2,
    freePlatformLicenses: 1,
  });
  try {
    const res = runDemo(['--org', 'bb-cmb', '--with', 'warden,checkr', '--yes'], fake.dir);
    assert.equal(res.status, 0, res.stderr);
    const st = fake.readState();
    assert.equal(st.accounts.length, 45);
    assert.equal(st.subscriptions.length, 60);
    assert.equal(st.templates.length, 1);
    assert.equal(st.instances.length, 1);
    assert.equal(st.users.length, 4); // admin + Maya + Alex + Priya
  } finally {
    fake.cleanup();
  }
});

test('seedCheckrLayer handles explicit stateDir and CheckR restore without touching repo .sf/', () => {
  const orgId = '00Dxx0000001stdEAA';
  const stateDir = mkdtempSync(join(tmpdir(), 'bb-ckr-state-'));
  const fake = makeFakeSf({
    orgRecord: scratchOrgRecord(orgId),
    freePlatformLicenses: 0,
  });
  try {
    seedCore('bb-std', { repoRoot: REPO_ROOT, runSfFn: fake.runSfFn });
    fake.runSfFn(['package', 'install', '--package', CHECKR_PACKAGE_VERSION_ID, '--target-org', 'bb-std', '--security-type', 'AdminsOnly', '--json']);
    const result = seedCheckrLayer('bb-std', orgId, {
      repoRoot: REPO_ROOT,
      adminUsername: 'admin@bb-demo.example',
      checkrJustInstalled: true,
      stateDir,
      runSfFn: fake.runSfFn,
      log: () => {},
    });
    assert.equal(result.checkrManaged, true);
    assert.equal(result.priyaSkipped, true);
    assert.ok(existsSync(result.stateFilePath));
    const restored = restoreCheckrState('bb-std', orgId, {
      repoRoot: REPO_ROOT,
      stateDir,
      runSfFn: fake.runSfFn,
      log: () => {},
    });
    assert.equal(restored.restoredGrants, 2);
    assert.equal(restored.removedCkrAdmin, true);
    assert.equal(existsSync(result.stateFilePath), false);
  } finally {
    fake.cleanup();
    rmSync(stateDir, { recursive: true, force: true });
  }
});

test('offline checks pass cleanly', () => {
  const result = runOfflineChecks();
  assert.equal(result.ok, true, result.errors.join('\n'));
});
