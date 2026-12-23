import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SUPPORTED_LAYERS,
  assignPermissionSet,
  confirmOrg,
  createScratchOrg,
  deployMetadata,
  getOrgInfo,
  installCheckrPackage,
  runSf,
} from './lib/org.mjs';
import { resetDemoData, seedCheckrLayer, seedCore, seedWardenLayer } from './lib/seed.mjs';
import { verifyOrg } from './lib/verify.mjs';

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

export function parseArgs(argv) {
  const opts = {
    org: null,
    create: false,
    reset: false,
    yes: false,
    with: [],
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--org') {
      const value = argv[++i];
      if (!value || value.startsWith('--')) {
        throw new Error('--org requires an org alias.');
      }
      opts.org = value;
    } else if (arg === '--create') {
      opts.create = true;
    } else if (arg === '--reset') {
      opts.reset = true;
    } else if (arg === '--yes' || arg === '-y') {
      opts.yes = true;
    } else if (arg === '--with') {
      const value = argv[++i];
      if (!value || value.startsWith('--')) {
        throw new Error('--with requires a comma-separated list (warden,checkr).');
      }
      for (const item of value.split(',').map((s) => s.trim()).filter(Boolean)) {
        if (!SUPPORTED_LAYERS.includes(item)) {
          throw new Error(`Unknown layer "${item}". Supported layers: ${SUPPORTED_LAYERS.join(', ')}.`);
        }
        if (!opts.with.includes(item)) {
          opts.with.push(item);
        }
      }
    } else {
      throw new Error(`Unknown flag: ${arg}`);
    }
  }

  if (!opts.org) {
    throw new Error('Missing required flag --org <alias>. Refusing to use the default org.');
  }

  return opts;
}

export async function main(argv = process.argv.slice(2), deps = {}) {
  const runSfFn = deps.runSfFn || runSf;
  const log = deps.log || console.log;
  const opts = parseArgs(argv);

  if (opts.create) {
    log(`Creating scratch org "${opts.org}" from config/project-scratch-def.json...`);
    createScratchOrg(opts.org, join(REPO_ROOT, 'config/project-scratch-def.json'), { runSfFn });
  }

  const orgInfo = getOrgInfo(opts.org, { runSfFn });
  const confirmed = await confirmOrg(orgInfo, {
    yes: opts.yes,
    input: deps.input || process.stdin,
    output: deps.output || process.stdout,
  });
  if (!confirmed) {
    log('Cancelled.');
    return 0;
  }

  if (opts.reset) {
    log(`Resetting demo records on ${opts.org}...`);
    const result = resetDemoData(opts.org, orgInfo.orgId, {
      repoRoot: REPO_ROOT,
      layers: opts.with,
      runSfFn,
    });
    log(
      `Deleted ${result.deletedSubs} gift subscriptions, ${result.deletedAccounts} accounts, ` +
        `and ${result.removedAssignments} user assignments.`
    );
  } else {
    log(`Deploying core metadata to ${opts.org}...`);
    deployMetadata(opts.org, join(REPO_ROOT, 'force-app'), { runSfFn });
    assignPermissionSet(opts.org, 'Gift_Subscriptions', { runSfFn });

    if (opts.with.includes('warden')) {
      log('Warden layer: deploying Account.Region__c, permission sets, profile, group, queue.');
      deployMetadata(opts.org, join(REPO_ROOT, 'layers/warden/force-app'), { runSfFn });
    }
    if (opts.with.includes('checkr')) {
      installCheckrPackage(opts.org, { runSfFn, log });
      log('CheckR layer: deploying AccountChecklistTrigger shim and BB_Credit_Officer.');
      deployMetadata(opts.org, join(REPO_ROOT, 'layers/checkr/force-app'), { runSfFn });
    }
  }

  log(`Seeding core data on ${opts.org}...`);
  const coreSummary = seedCore(opts.org, {
    repoRoot: REPO_ROOT,
    includeWardenAccounts: opts.with.includes('warden'),
    runSfFn,
  });
  log(`Seeded ${coreSummary.accountsSeeded} accounts and ${coreSummary.subscriptionsSeeded} gift subscriptions.`);

  if (opts.with.includes('warden')) {
    seedWardenLayer(opts.org, orgInfo.orgId, { repoRoot: REPO_ROOT, runSfFn, log });
  }
  if (opts.with.includes('checkr')) {
    seedCheckrLayer(opts.org, orgInfo.orgId, { repoRoot: REPO_ROOT, runSfFn, log });
  }

  const verification = verifyOrg(opts.org, { layers: opts.with, runSfFn });
  if (!verification.ok) {
    for (const issue of verification.issues) {
      console.error(`Verify failed: ${issue}`);
    }
    return 1;
  }

  log(`Verified ${opts.org}: ${verification.accountCount} demo accounts, ${verification.subscriptionCount} gift subscriptions.`);
  return 0;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (err) => {
      console.error(err.message);
      process.exitCode = 1;
    }
  );
}
