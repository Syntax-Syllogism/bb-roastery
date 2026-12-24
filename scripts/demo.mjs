import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CHECKR_PACKAGE_VERSION_ID,
  SUPPORTED_LAYERS,
  assertCompatibleCheckrPackage,
  assignPermissionSet,
  confirmCreate,
  confirmOrg,
  createScratchOrg,
  deployMetadata,
  findInstalledCheckrPackage,
  getOrgInfo,
  installCheckrPackage,
  preflightCreateScratchOrg,
  runSf,
} from './lib/org.mjs';
import {
  getCheckrStatePath,
  markCheckrPackageInstalled,
  readCheckrState,
  recordCheckrInstallIntent,
  resetDemoData,
  seedCheckrLayer,
  seedCore,
  seedWardenLayer,
} from './lib/seed.mjs';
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
  if (opts.create && opts.reset) {
    throw new Error('Incompatible flags: --create and --reset cannot be used together.');
  }

  return opts;
}

export async function main(argv = process.argv.slice(2), deps = {}) {
  const runSfFn = deps.runSfFn || runSf;
  const log = deps.log || console.log;
  const input = deps.input || process.stdin;
  const output = deps.output || process.stdout;
  const stateDir = deps.stateDir;
  const opts = parseArgs(argv);

  const scratchDefPath = join(REPO_ROOT, 'config/project-scratch-def.json');
  let orgInfo;
  if (opts.create) {
    preflightCreateScratchOrg(opts.org, scratchDefPath, { runSfFn });
    const confirmed = await confirmCreate(opts.org, scratchDefPath, {
      yes: opts.yes,
      input,
      output,
    });
    if (!confirmed) {
      log('Cancelled.');
      return 0;
    }
    log(`Creating scratch org "${opts.org}" from config/project-scratch-def.json...`);
    createScratchOrg(opts.org, scratchDefPath, { runSfFn });
    orgInfo = getOrgInfo(opts.org, { runSfFn });
    await confirmOrg(orgInfo, { yes: true, input, output });
  } else {
    orgInfo = getOrgInfo(opts.org, { runSfFn });
    const confirmed = await confirmOrg(orgInfo, {
      yes: opts.yes,
      input,
      output,
    });
    if (!confirmed) {
      log('Cancelled.');
      return 0;
    }
  }

  let checkrJustInstalled = false;
  if (opts.reset) {
    let installedCheckr;
    if (opts.with.includes('checkr')) {
      const checkrStatePath = getCheckrStatePath(REPO_ROOT, orgInfo.orgId, stateDir);
      const existingCheckrState = readCheckrState(checkrStatePath);
      installedCheckr = findInstalledCheckrPackage(opts.org, {
        expectedPackageId: existingCheckrState?.subscriberPackageId || null,
        runSfFn,
      });
      assertCompatibleCheckrPackage(installedCheckr, {
        hasDemoState: Boolean(existingCheckrState),
        required: true,
        alias: opts.org,
      });
    }
    log(`Resetting demo records on ${opts.org}...`);
    const result = resetDemoData(opts.org, orgInfo.orgId, {
      repoRoot: REPO_ROOT,
      layers: opts.with,
      username: orgInfo.username,
      stateDir,
      installedCheckr,
      runSfFn,
    });
    log(
      `Deleted ${result.deletedSubs} gift subscriptions, ${result.deletedAccounts} accounts, ` +
        `${result.deletedCheckrInstances} checklist instances, and ${result.removedAssignments} user assignments.`
    );
  } else {
    log(`Deploying core metadata to ${opts.org}...`);
    deployMetadata(opts.org, join(REPO_ROOT, 'force-app'), { runSfFn });
    assignPermissionSet(opts.org, 'Gift_Subscriptions', {
      username: orgInfo.username,
      runSfFn,
    });

    if (opts.with.includes('warden')) {
      log('Warden layer: deploying Account.Region__c, permission sets, profile, group, queue.');
      deployMetadata(opts.org, join(REPO_ROOT, 'layers/warden/force-app'), { runSfFn });
      // Deploying a field does not give the deploying user access to it, and
      // the seed writes Region__c.
      assignPermissionSet(opts.org, 'BB_Demo_Setup', {
        username: orgInfo.username,
        runSfFn,
      });
    }
    if (opts.with.includes('checkr')) {
      const checkrStatePath = getCheckrStatePath(REPO_ROOT, orgInfo.orgId, stateDir);
      const existingCheckrState = readCheckrState(checkrStatePath);
      const installedCheckr = findInstalledCheckrPackage(opts.org, {
        expectedPackageId: existingCheckrState?.subscriberPackageId || null,
        runSfFn,
      });
      if (!installedCheckr) {
        recordCheckrInstallIntent(orgInfo.orgId, {
          repoRoot: REPO_ROOT,
          adminUsername: orgInfo.username,
          stateDir,
        });
        checkrJustInstalled = installCheckrPackage(opts.org, { runSfFn, log });
        const afterInstall = findInstalledCheckrPackage(opts.org, { runSfFn });
        markCheckrPackageInstalled(orgInfo.orgId, {
          repoRoot: REPO_ROOT,
          stateDir,
          subscriberPackageId: afterInstall?.SubscriberPackageId || null,
          installedVersionId: afterInstall?.SubscriberPackageVersionId || CHECKR_PACKAGE_VERSION_ID,
        });
      } else if (installedCheckr.SubscriberPackageVersionId !== CHECKR_PACKAGE_VERSION_ID) {
        assertCompatibleCheckrPackage(installedCheckr, {
          hasDemoState: Boolean(existingCheckrState),
        });
      } else if (existingCheckrState) {
        log(`CheckR layer package: unlocked package version ${CHECKR_PACKAGE_VERSION_ID} (admins-only access).`);
        log('CheckR package already installed; resuming demo-managed setup.');
        markCheckrPackageInstalled(orgInfo.orgId, {
          repoRoot: REPO_ROOT,
          stateDir,
          subscriberPackageId: installedCheckr.SubscriberPackageId || null,
          installedVersionId: installedCheckr.SubscriberPackageVersionId,
        });
      } else {
        log(`CheckR layer package: unlocked package version ${CHECKR_PACKAGE_VERSION_ID} (admins-only access).`);
        log('CheckR package already installed; skipping.');
      }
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
  log(
    `Seeded ${coreSummary.accountsSeeded} new accounts (${coreSummary.accountsSkipped} existing kept) and ` +
      `${coreSummary.subscriptionsSeeded} new gift subscriptions (${coreSummary.subscriptionsSkipped} existing kept).`
  );

  let wardenSummary = null;
  if (opts.with.includes('warden')) {
    wardenSummary = seedWardenLayer(opts.org, orgInfo.orgId, { repoRoot: REPO_ROOT, runSfFn, log });
  }
  let checkrSummary = null;
  if (opts.with.includes('checkr')) {
    checkrSummary = seedCheckrLayer(opts.org, orgInfo.orgId, {
      repoRoot: REPO_ROOT,
      adminUsername: orgInfo.username,
      checkrJustInstalled,
      stateDir,
      runSfFn,
      log,
    });
  }

  const expectInitialSubscriptions = opts.reset || coreSummary.subscriptionsSkipped === 0;
  const verification = verifyOrg(opts.org, {
    repoRoot: REPO_ROOT,
    orgId: orgInfo.orgId,
    adminUsername: orgInfo.username,
    layers: opts.with,
    expectInitialSubscriptions,
    verifyWardenUsers: Boolean(wardenSummary && !wardenSummary.usersSkipped),
    verifyCkrAdmin: Boolean(checkrSummary?.checkrManaged),
    runSfFn,
  });
  for (const warning of verification.warnings || []) {
    log(`Note: ${warning}`);
  }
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
