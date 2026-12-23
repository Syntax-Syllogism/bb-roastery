import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

const REQUIRED_CORE_ACCOUNTS = new Map([
  ['Brewtiful Beans HQ', 'Food & Beverage'],
  ['Copper Kettle Coffee', 'Food & Beverage'],
  ['Daily Grind Café Group', 'Food & Beverage'],
  ['Harbor Roasters', 'Food & Beverage'],
  ['Morning Ritual Cafés', 'Hospitality'],
]);

const REQUIRED_STATUSES = [
  'Active',
  'Expired',
  'Paused',
  'Renewing',
  'Renewed',
  'Pending Approval',
  'Retry Scheduled',
];

function walkFiles(dir, ignoreDirs = new Set(['.git', '.loop', 'node_modules', '.sf', '.demo', '.sfdx'])) {
  const files = [];
  for (const entry of readdirSync(dir)) {
    if (ignoreDirs.has(entry)) {
      continue;
    }
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      files.push(...walkFiles(full, ignoreDirs));
    } else if (st.isFile()) {
      files.push(full);
    }
  }
  return files;
}

function readJson(relPath, errors) {
  const full = join(REPO_ROOT, relPath);
  if (!existsSync(full)) {
    errors.push(`Missing JSON file: ${relPath}`);
    return null;
  }
  try {
    return JSON.parse(readFileSync(full, 'utf8'));
  } catch (err) {
    errors.push(`Invalid JSON in ${relPath}: ${err.message}`);
    return null;
  }
}

export function runOfflineChecks() {
  const errors = [];

  // 1. Required repo hygiene files.
  for (const req of [
    'LICENSE',
    'README.md',
    'docs/tour.md',
    'package.json',
    'flows/contractor/Gift_Subscription_Renewal.flow-meta.xml',
    'scripts/apex/nightly-sweep.apex',
    '.github/workflows/demo-check.yml',
  ]) {
    if (!existsSync(join(REPO_ROOT, req))) {
      errors.push(`Missing required file: ${req}`);
    }
  }

  // Contractor flow must stay outside force-app.
  if (existsSync(join(REPO_ROOT, 'force-app/main/default/flows/contractor'))) {
    errors.push('Contractor flow must not live inside force-app/.');
  }

  // 2. Parse all JSON files (skipping .vscode JSONC configs) and confirm zero runtime dependencies.
  const allFiles = walkFiles(REPO_ROOT);
  for (const full of allFiles) {
    const rel = relative(REPO_ROOT, full);
    if (full.endsWith('.json') && !rel.startsWith('.vscode/')) {
      readJson(rel, errors);
    }
  }
  const pkg = readJson('package.json', errors);
  if (pkg) {
    if (pkg.dependencies && Object.keys(pkg.dependencies).length > 0) {
      errors.push('package.json must have no runtime dependencies.');
    }
  }

  // 3. Validate core accounts and subscriptions.
  const coreAccounts = readJson('data/accounts.json', errors);
  const accountKeys = new Set();
  const knownNames = new Set();
  if (Array.isArray(coreAccounts)) {
    if (coreAccounts.length !== 5) {
      errors.push(`data/accounts.json must contain exactly 5 accounts, found ${coreAccounts.length}.`);
    }
    for (const acct of coreAccounts) {
      if (!acct.Demo_Key__c?.startsWith('bb-')) {
        errors.push(`Account ${acct.Name} Demo_Key__c must start with "bb-".`);
      }
      if (accountKeys.has(acct.Demo_Key__c)) {
        errors.push(`Duplicate Account Demo_Key__c: ${acct.Demo_Key__c}`);
      }
      accountKeys.add(acct.Demo_Key__c);
      knownNames.add(acct.Name);
      const expectedIndustry = REQUIRED_CORE_ACCOUNTS.get(acct.Name);
      if (!expectedIndustry) {
        errors.push(`Unexpected core account: ${acct.Name}`);
      } else if (acct.Industry !== expectedIndustry) {
        errors.push(`Account ${acct.Name} Industry expected "${expectedIndustry}", found "${acct.Industry}".`);
      }
    }
    for (const reqName of REQUIRED_CORE_ACCOUNTS.keys()) {
      if (!knownNames.has(reqName)) {
        errors.push(`Missing core account: ${reqName}`);
      }
    }
  }

  const subs = readJson('data/subscriptions.json', errors);
  const subKeys = new Set();
  const statusesSeen = new Set();
  if (Array.isArray(subs)) {
    if (subs.length < 55 || subs.length > 65) {
      errors.push(`data/subscriptions.json expected ~60 records, found ${subs.length}.`);
    }
    let gs01482 = null;
    for (const sub of subs) {
      if (!sub.Demo_Key__c?.startsWith('bb-')) {
        errors.push(`Subscription ${sub.Name} Demo_Key__c must start with "bb-".`);
      }
      if (subKeys.has(sub.Demo_Key__c)) {
        errors.push(`Duplicate subscription Demo_Key__c: ${sub.Demo_Key__c}`);
      }
      subKeys.add(sub.Demo_Key__c);
      if (!accountKeys.has(sub.AccountKey)) {
        errors.push(`Subscription ${sub.Name} references unknown AccountKey: ${sub.AccountKey}`);
      }
      statusesSeen.add(sub.Status__c);
      knownNames.add(sub.Name);
      if (sub.Name === 'GS-01482') {
        gs01482 = sub;
      }
    }
    for (const status of REQUIRED_STATUSES) {
      if (!statusesSeen.has(status)) {
        errors.push(`data/subscriptions.json is missing status "${status}".`);
      }
    }
    if (!gs01482) {
      errors.push('data/subscriptions.json is missing GS-01482.');
    } else {
      if (gs01482.AccountKey !== 'bb-acct-harbor-roasters') {
        errors.push('GS-01482 must belong to Harbor Roasters (bb-acct-harbor-roasters).');
      }
      if (gs01482.Renewal_Amount__c !== 54) {
        errors.push(`GS-01482 Renewal_Amount__c must be 54, found ${gs01482.Renewal_Amount__c}.`);
      }
      if (gs01482.Status__c !== 'Expired') {
        errors.push(`GS-01482 must be seeded as Expired, found ${gs01482.Status__c}.`);
      }
    }
  }

  // 4. Validate Warden layer data.
  const wardenAccounts = readJson('layers/warden/data/accounts.json', errors);
  if (Array.isArray(wardenAccounts)) {
    if (wardenAccounts.length !== 40) {
      errors.push(`layers/warden/data/accounts.json expected 40 accounts, found ${wardenAccounts.length}.`);
    }
    for (const acct of wardenAccounts) {
      if (!acct.Demo_Key__c?.startsWith('bb-wdn-')) {
        errors.push(`Warden account ${acct.Name} Demo_Key__c must start with "bb-wdn-".`);
      }
      if (accountKeys.has(acct.Demo_Key__c)) {
        errors.push(`Duplicate Warden account Demo_Key__c: ${acct.Demo_Key__c}`);
      }
      accountKeys.add(acct.Demo_Key__c);
      knownNames.add(acct.Name);
    }
  }

  const personas = readJson('layers/warden/data/personas.json', errors)?.personas;
  if (!personas || typeof personas !== 'object') {
    errors.push('layers/warden/data/personas.json must be an object with a "personas" key.');
  } else {
    for (const name of Object.keys(personas)) {
      knownNames.add(name);
    }
    for (const req of ['Support', 'SalesRep']) {
      if (!personas[req]) {
        errors.push(`layers/warden/data/personas.json is missing persona "${req}".`);
      }
    }
  }

  const hires = readJson('layers/warden/data/hires.json', errors)?.users;
  if (!Array.isArray(hires)) {
    errors.push('layers/warden/data/hires.json must be an object with a "users" array.');
  } else {
    for (const h of hires) {
      knownNames.add(`${h.FirstName} ${h.LastName}`);
      knownNames.add(h.Email);
      knownNames.add(h.Username);
    }
  }

  const priya = readJson('layers/checkr/data/user-priya.json', errors);
  if (priya) {
    knownNames.add(`${priya.FirstName} ${priya.LastName}`);
    knownNames.add(priya.Email);
    knownNames.add(priya.Username);
  }

  // 5. Collect metadata API names and labels so docs/tour.md can be cross-checked.
  for (const full of allFiles) {
    const rel = relative(REPO_ROOT, full);
    const base = full.split('/').pop();
    if (
      rel.includes('force-app/main/default/') &&
      (base.endsWith('.field-meta.xml') ||
        base.endsWith('.flow-meta.xml') ||
        base.endsWith('.permissionset-meta.xml') ||
        base.endsWith('.group-meta.xml') ||
        base.endsWith('.queue-meta.xml') ||
        base.endsWith('.profile-meta.xml') ||
        base.endsWith('.validationRule-meta.xml') ||
        base.endsWith('.customPermission-meta.xml') ||
        base.endsWith('.cls') ||
        base.endsWith('.trigger'))
    ) {
      const apiName = base.replace(/\.(field|flow|permissionset|group|queue|profile|validationRule|customPermission)-meta\.xml$|\.(cls|trigger)$/, '');
      knownNames.add(apiName);
    }
  }
  knownNames.add('Gift_Subscription__c');
  knownNames.add('Account');
  knownNames.add('Case');
  knownNames.add('Wholesale Buyer Onboarding');
  knownNames.add('Wholesale_Buyer_Onboarding');

  // 6. Email hygiene: every email address in tracked text files must use .example.
  const emailRegex = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
  const privatePathRegex = /(?:~\/projects\/|\/home\/[a-zA-Z0-9_-]+\/|\.loop\/inputs)/;
  const forbiddenRefRegex = /warden-ext(?:ension)?\b/i;

  for (const full of allFiles) {
    const rel = relative(REPO_ROOT, full);
    if (rel === 'scripts/check.mjs') {
      continue;
    }
    const content = readFileSync(full, 'utf8');
    const emails = content.match(emailRegex) || [];
    for (const email of emails) {
      const domain = email.split('@')[1].toLowerCase();
      if (!domain.endsWith('.example')) {
        errors.push(`Non-.example email address "${email}" found in ${rel}.`);
      }
    }
    if (privatePathRegex.test(content)) {
      errors.push(`Private path reference found in ${rel}.`);
    }
    if (forbiddenRefRegex.test(content)) {
      errors.push(`Forbidden warden extension reference found in ${rel}.`);
    }
  }

  // 7. Cross-check story names declared in docs/tour.md via HTML comment markers or key tokens.
  const tourPath = join(REPO_ROOT, 'docs/tour.md');
  if (existsSync(tourPath)) {
    const tour = readFileSync(tourPath, 'utf8');
    const requiredTourTokens = [
      'Brewtiful Beans HQ',
      'Copper Kettle Coffee',
      'Daily Grind Café Group',
      'Harbor Roasters',
      'Morning Ritual Cafés',
      'GS-01482',
      'Gift_Subscription_Defaults',
      'Expired_Subscription_Locked',
      'Gift_Subscription_Renewal',
      'Gift_Renewal_Reminder_Email',
      'GiftSubscriptionRenewalService',
      'GiftRenewalPayments',
      'SalesRep',
      'Support',
      'BB_Demo_Setup',
      'BB Seasonal Platform',
      'Sales_Console',
      'Service_Console',
      'Reports_Viewer',
      'Data_Export',
      'Sales_Team',
      'Support_Cases',
      'BB Seasonal',
      'Maya Chen',
      'Alex Kim',
      'Priya Shah',
      'Wholesale Buyer Onboarding',
      'BB_Credit_Officer',
      'BB_Credit_Vetting',
      'AccountChecklistTrigger',
    ];
    for (const token of requiredTourTokens) {
      if (!tour.includes(token)) {
        errors.push(`docs/tour.md is missing expected story reference: ${token}`);
      }
      if (!knownNames.has(token)) {
        errors.push(`Tour reference "${token}" does not exist in repo data or metadata.`);
      }
    }
  }

  return { ok: errors.length === 0, errors };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const result = runOfflineChecks();
  if (!result.ok) {
    for (const err of result.errors) {
      console.error(`ERROR: ${err}`);
    }
    process.exitCode = 1;
  } else {
    console.log('demo:check passed.');
  }
}
