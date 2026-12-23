import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runOfflineChecks } from '../scripts/check.mjs';
import { parseArgs } from '../scripts/demo.mjs';
import {
  CHECKR_PACKAGE_VERSION_ID,
  assertAllowedOrg,
  deriveOrgSuffix,
  isAllowedOrg,
  suffixedUsername,
} from '../scripts/lib/org.mjs';
import { assertDemoKeyRecord, resolveDateOffset } from '../scripts/lib/seed.mjs';

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const DEMO_SCRIPT = join(REPO_ROOT, 'scripts/demo.mjs');

function makeFakeSf({
  orgRecord,
  aliases = [],
  installedPackages = [],
  freeSalesforceLicenses = 2,
  freePlatformLicenses = 1,
}) {
  const dir = mkdtempSync(join(tmpdir(), 'bb-fake-sf-'));
  const logFile = join(dir, 'calls.jsonl');
  const sfPath = join(dir, 'sf');
  const config = {
    orgRecord,
    aliases,
    installedPackages,
    freeSalesforceLicenses,
    freePlatformLicenses,
  };
  writeFileSync(join(dir, 'config.json'), JSON.stringify(config), 'utf8');

  const script = `#!/usr/bin/env node
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
const args = process.argv.slice(2);
const dir = ${JSON.stringify(dir)};
const cfg = JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8'));
const entry = { args };
const fileIdx = args.indexOf('--file');
if (fileIdx !== -1 && args[fileIdx + 1] && existsSync(args[fileIdx + 1])) {
  entry.fileContent = readFileSync(args[fileIdx + 1], 'utf8');
}
appendFileSync(${JSON.stringify(logFile)}, JSON.stringify(entry) + '\\n');

function out(obj, code = 0) {
  process.stdout.write(JSON.stringify(obj) + '\\n');
  process.exit(code);
}

const joined = args.join(' ');
if (args[0] === 'alias' && args[1] === 'list') {
  out({ status: 0, result: cfg.aliases.map((alias) => ({ alias, value: alias + '@example.invalid' })) });
}
if (args[0] === 'org' && args[1] === 'display') {
  out({ status: 0, result: { username: 'admin@bb-demo.example' } });
}
if (args[0] === 'data' && args[1] === 'query') {
  const qIdx = args.indexOf('--query');
  const q = qIdx !== -1 ? args[qIdx + 1] : '';
  if (q.includes('FROM Organization')) {
    out({ status: 0, result: { records: [cfg.orgRecord] } });
  }
  if (q.includes('FROM UserLicense')) {
    if (q.includes("'Salesforce Platform'")) {
      out({ status: 0, result: { records: [{ Name: 'Salesforce Platform', TotalLicenses: 1, UsedLicenses: 1 - cfg.freePlatformLicenses }] } });
    }
    out({ status: 0, result: { records: [{ Name: 'Salesforce', TotalLicenses: 3, UsedLicenses: 3 - cfg.freeSalesforceLicenses }] } });
  }
  if (q.includes('COUNT(Id) cnt FROM Account')) {
    const isWarden = process.env.FAKE_EXPECT_ACCOUNTS === '45';
    out({ status: 0, result: { records: [{ cnt: isWarden ? 45 : 5 }] } });
  }
  if (q.includes('COUNT(Id) cnt FROM Gift_Subscription__c')) {
    out({ status: 0, result: { records: [{ cnt: 60 }] } });
  }
  if (q.includes("bb-sub-gs-01482")) {
    out({ status: 0, result: { records: [{ Name: 'GS-01482', Status__c: 'Expired', Renewal_Amount__c: 54, Account__r: { Name: 'Harbor Roasters' } }] } });
  }
  if (q.includes('SELECT Id, Demo_Key__c FROM Account')) {
    out({
      status: 0,
      result: {
        records: [
          { Id: '001000000000001AAA', Demo_Key__c: 'bb-acct-hq' },
          { Id: '001000000000002AAA', Demo_Key__c: 'bb-acct-copper-kettle' },
          { Id: '001000000000003AAA', Demo_Key__c: 'bb-acct-daily-grind' },
          { Id: '001000000000004AAA', Demo_Key__c: 'bb-acct-harbor-roasters' },
          { Id: '001000000000005AAA', Demo_Key__c: 'bb-acct-morning-ritual' },
        ],
      },
    });
  }
  if (q.includes('SELECT Id, Demo_Key__c FROM Gift_Subscription__c')) {
    out({
      status: 0,
      result: {
        records: [
          { Id: 'a00000000000001AAA', Demo_Key__c: 'bb-sub-gs-01482' },
        ],
      },
    });
  }
  if (q.includes('FROM CKR_ChecklistTemplate__c')) {
    out({ status: 0, result: { records: [{ Id: 'a01000000000001AAA' }] } });
  }
  if (q.includes('FROM User WHERE Username')) {
    out({ status: 0, result: { records: [] } });
  }
  out({ status: 0, result: { records: [] } });
}
if (args[0] === 'package' && args[1] === 'installed' && args[2] === 'list') {
  out({ status: 0, result: cfg.installedPackages.map((id) => ({ SubscriberPackageVersionId: id })) });
}
out({ status: 0, result: { ok: true, joined } });
`;
  writeFileSync(sfPath, script, 'utf8');
  chmodSync(sfPath, 0o755);

  return {
    dir,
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
    cleanup() {
      rmSync(dir, { recursive: true, force: true });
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

test('parseArgs enforces --org and validates layers/flags', () => {
  assert.throws(() => parseArgs([]), /Missing required flag --org/);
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
  assert.equal(
    assertAllowedOrg({
      IsSandbox: true,
      OrganizationType: 'Developer Edition',
      TrialExpirationDate: '2027-01-22T00:00:00.000+0000',
    }),
    'scratch org'
  );
  assert.equal(
    assertAllowedOrg({
      IsSandbox: false,
      OrganizationType: 'Developer Edition',
      TrialExpirationDate: null,
    }),
    'Developer Edition'
  );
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

test('assertDemoKeyRecord refuses records without bb- Demo_Key__c', () => {
  assert.doesNotThrow(() => assertDemoKeyRecord({ Id: '0011', Demo_Key__c: 'bb-acct-hq' }, 'Account'));
  assert.throws(() => assertDemoKeyRecord({ Id: '0012', Demo_Key__c: null }, 'Account'), /Safety stop/);
  assert.throws(() => assertDemoKeyRecord({ Id: '0013', Demo_Key__c: 'customer-1' }, 'Account'), /Safety stop/);
});

test('CLI refuses production org without deploying or writing', () => {
  const fake = makeFakeSf({
    orgRecord: {
      Id: '00Dxx0000001gAbEAA',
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

test('CLI refuses --create when alias already exists', () => {
  const fake = makeFakeSf({
    aliases: ['existing-org'],
    orgRecord: {
      Id: '00Dxx0000001gAbEAA',
      IsSandbox: true,
      OrganizationType: 'Developer Edition',
      TrialExpirationDate: '2027-01-22T00:00:00.000+0000',
    },
  });
  try {
    const res = runDemo(['--org', 'existing-org', '--create', '--yes'], fake.dir);
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /already exists/);
  } finally {
    fake.cleanup();
  }
});

test('second seed produces identical upsert bulk payloads', () => {
  const fake = makeFakeSf({
    orgRecord: {
      Id: '00Dxx0000001gAbEAA',
      IsSandbox: true,
      OrganizationType: 'Developer Edition',
      TrialExpirationDate: '2027-01-22T00:00:00.000+0000',
    },
  });
  try {
    const first = runDemo(['--org', 'bb-fake', '--yes'], fake.dir);
    assert.equal(first.status, 0, first.stderr);
    const upserts1 = fake
      .readCalls()
      .filter((c) => c.args[0] === 'data' && c.args[1] === 'upsert' && c.args[2] === 'bulk')
      .map((c) => c.fileContent);
    assert.equal(upserts1.length, 2);

    fake.clearCalls();
    const second = runDemo(['--org', 'bb-fake', '--yes'], fake.dir);
    assert.equal(second.status, 0, second.stderr);
    const upserts2 = fake
      .readCalls()
      .filter((c) => c.args[0] === 'data' && c.args[1] === 'upsert' && c.args[2] === 'bulk')
      .map((c) => c.fileContent);
    assert.deepEqual(upserts2, upserts1);
  } finally {
    fake.cleanup();
  }
});

test('--reset deletes only records queried by Demo_Key__c prefix', () => {
  const fake = makeFakeSf({
    orgRecord: {
      Id: '00Dxx0000001gAbEAA',
      IsSandbox: true,
      OrganizationType: 'Developer Edition',
      TrialExpirationDate: '2027-01-22T00:00:00.000+0000',
    },
  });
  try {
    const res = runDemo(['--org', 'bb-fake', '--reset', '--yes'], fake.dir);
    assert.equal(res.status, 0, res.stderr);
    const calls = fake.readCalls();
    const deleteCalls = calls.filter((c) => c.args[0] === 'data' && c.args[1] === 'delete');
    assert.equal(deleteCalls.length, 2);
    const queryTexts = calls
      .filter((c) => c.args[0] === 'data' && c.args[1] === 'query')
      .map((c) => c.args[c.args.indexOf('--query') + 1]);
    assert.ok(queryTexts.some((q) => q.includes("FROM Gift_Subscription__c WHERE Demo_Key__c LIKE 'bb-%'")));
    assert.ok(queryTexts.some((q) => q.includes("FROM Account WHERE Demo_Key__c LIKE 'bb-%'")));
  } finally {
    fake.cleanup();
  }
});

test('warden skips users when free Salesforce licenses are insufficient and still succeeds', () => {
  const fake = makeFakeSf({
    orgRecord: {
      Id: '00Dxx0000001gAbEAA',
      IsSandbox: true,
      OrganizationType: 'Developer Edition',
      TrialExpirationDate: '2027-01-22T00:00:00.000+0000',
    },
    freeSalesforceLicenses: 1,
  });
  try {
    const res = runDemo(['--org', 'bb-fake', '--with', 'warden', '--yes'], fake.dir, {
      FAKE_EXPECT_ACCOUNTS: '45',
    });
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /Skipping Warden demo users/);
    const calls = fake.readCalls();
    assert.equal(calls.some((c) => c.args[0] === 'org' && c.args[1] === 'create' && c.args[2] === 'user'), false);
  } finally {
    fake.cleanup();
  }
});

test('checkr announces and installs the configured package version with AdminsOnly', () => {
  const fake = makeFakeSf({
    orgRecord: {
      Id: '00Dxx0000001gAbEAA',
      IsSandbox: true,
      OrganizationType: 'Developer Edition',
      TrialExpirationDate: '2027-01-22T00:00:00.000+0000',
    },
    freePlatformLicenses: 0,
  });
  try {
    const res = runDemo(['--org', 'bb-fake', '--with', 'checkr', '--yes'], fake.dir);
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, new RegExp(CHECKR_PACKAGE_VERSION_ID));
    const installCall = fake
      .readCalls()
      .find((c) => c.args[0] === 'package' && c.args[1] === 'install');
    assert.ok(installCall);
    assert.equal(installCall.args[installCall.args.indexOf('--package') + 1], CHECKR_PACKAGE_VERSION_ID);
    assert.equal(installCall.args[installCall.args.indexOf('--security-type') + 1], 'AdminsOnly');
  } finally {
    fake.cleanup();
  }
});

test('offline checks pass cleanly', () => {
  const result = runOfflineChecks();
  assert.equal(result.ok, true, result.errors.join('\n'));
});
