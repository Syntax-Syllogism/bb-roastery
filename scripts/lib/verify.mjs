import { runSf } from './org.mjs';
import { DEMO_KEY_PREFIX } from './seed.mjs';

export function verifyOrg(alias, { layers = [], runSfFn = runSf } = {}) {
  const expectedAccounts = layers.includes('warden') ? 45 : 5;
  const expectedSubs = 60;

  const acctRes = runSfFn([
    'data',
    'query',
    '--target-org',
    alias,
    '--query',
    `SELECT COUNT(Id) cnt FROM Account WHERE Demo_Key__c LIKE '${DEMO_KEY_PREFIX}%'`,
    '--json',
  ]);
  const accountCount = Number(acctRes.json?.result?.records?.[0]?.cnt ?? 0);

  const subRes = runSfFn([
    'data',
    'query',
    '--target-org',
    alias,
    '--query',
    `SELECT COUNT(Id) cnt FROM Gift_Subscription__c WHERE Demo_Key__c LIKE '${DEMO_KEY_PREFIX}%'`,
    '--json',
  ]);
  const subscriptionCount = Number(subRes.json?.result?.records?.[0]?.cnt ?? 0);

  const gsRes = runSfFn([
    'data',
    'query',
    '--target-org',
    alias,
    '--query',
    "SELECT Name, Status__c, Renewal_Amount__c, Account__r.Name FROM Gift_Subscription__c WHERE Demo_Key__c = 'bb-sub-gs-01482' LIMIT 1",
    '--json',
  ]);
  const gs = gsRes.json?.result?.records?.[0];

  const issues = [];
  if (accountCount !== expectedAccounts) {
    issues.push(`Expected ${expectedAccounts} demo Accounts, found ${accountCount}.`);
  }
  if (subscriptionCount !== expectedSubs) {
    issues.push(`Expected ${expectedSubs} demo Gift_Subscription__c records, found ${subscriptionCount}.`);
  }
  if (!gs) {
    issues.push('GS-01482 (bb-sub-gs-01482) not found.');
  } else if (gs.Account__r?.Name !== 'Harbor Roasters') {
    issues.push(`GS-01482 Account expected "Harbor Roasters", found "${gs.Account__r?.Name}".`);
  } else if (Number(gs.Renewal_Amount__c) !== 54) {
    issues.push(`GS-01482 Renewal_Amount__c expected 54, found ${gs.Renewal_Amount__c}.`);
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
    if ((tplRes.json?.result?.records || []).length === 0) {
      issues.push('CheckR template Wholesale_Buyer_Onboarding not found.');
    }
  }

  return {
    ok: issues.length === 0,
    accountCount,
    subscriptionCount,
    gs01482: gs || null,
    issues,
  };
}
