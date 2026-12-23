# Builder reference

How `scripts/demo.mjs` builds, resets, and verifies the Brewtiful Beans org.
For a quick start, see the [README](../README.md).

## Flags

| Flag | Meaning |
| --- | --- |
| `--org <alias>` | Required. The script refuses to run without it and never uses the default org. |
| `--create` | Create a new scratch org with that alias from `config/project-scratch-def.json` (Developer edition, 30 days). Fails if the alias already exists or the definition file is invalid. Cannot be combined with `--reset`. |
| `--reset` | Delete demo records and demo user assignments for the selected scope, then seed again. Skips metadata deploys. |
| `--yes`, `-y` | Skip the confirmation prompt. Without it, the script needs an interactive terminal. |
| `--with warden,checkr` | Add optional layers. Supported layers: `warden`, `checkr`. |

## Run sequence

Normal run (no `--reset`), in order:

1. **Preflight and create** (only with `--create`).
   - Validates `config/project-scratch-def.json` and checks that the alias does
     not already exist.
   - Prints the alias, definition file, duration, and scratch-org slot warning,
     then asks `Proceed? [y/N]` unless `--yes` is set. In a non-interactive
     shell without `--yes`, the script throws before creating any org.
   - Creates the scratch org only after confirmation.
2. **Organization check.** Queries `Organization` and allows only:
   - a sandbox with a trial expiration date (a scratch org), or
   - a non-sandbox Developer Edition org.

   Any other org type fails with an error. There is no override flag.
3. **Confirm.** For an existing org, prints the alias, org type, and username,
   then asks `Proceed? [y/N]` unless `--yes` is set. In a non-interactive shell
   without `--yes`, the script throws.
4. **Deploy core** `force-app/`, then assign the `Gift_Subscriptions` permission
   set to the connecting user if it is not already assigned. Assignment failures
   stop the run.
5. **Deploy layers.** `warden` deploys `layers/warden/force-app/`. `checkr`
   installs the CheckR package (if not already installed), then deploys
   `layers/checkr/force-app/`.
6. **Seed core.** Inserts only missing accounts and gift subscriptions matched
   by exact `Demo_Key__c` values so repeat runs preserve existing dates and
   statuses (and do not trigger `Gift_Subscription_Defaults`).
7. **Seed layers.** Runs `seedWardenLayer` and/or `seedCheckrLayer`.
8. **Verify.** Runs the checks listed below. Any failure exits with status 1.

With `--reset`, steps 4 and 5 are skipped. The script deletes demo records and
assignments for the selected scope, then runs steps 6 to 8 again.

## Core layer

- Metadata: `Gift_Subscription__c`, `Demo_Key__c` (external ID, unique),
  `GiftSubscriptionRenewalService`, `GiftRenewalPayments`, and the flows and
  validation rule listed in the README.
- `Expired_Subscription_Locked` stops a change to `Next_Renewal_Date__c` or
  `Renewal_Amount__c` while `Status__c` is `Expired`. Other fields can still
  change. New records are exempt, so the seeded `Expired` rows load.
  `Gift_Subscription_Defaults` can set `Status__c` to `Active` before the rule
  runs, and then the change goes through. That is the tour's intentional bug.
- Data: `data/accounts.json` (5 accounts) and `data/subscriptions.json` (60
  subscriptions, including `GS-01482` on Harbor Roasters at 54, status Expired).
- Repeat runs skip existing subscriptions so relative dates are never rewritten
  onto already-seeded records and non-`Active` statuses are preserved. Reset
  deletes and re-inserts records fresh so `GS-01482` returns to `Expired`.

## Warden layer (`--with warden`)

- Metadata: `Account.Region__c`, the `BB Seasonal` and `BB Seasonal Platform`
  profiles, the `Sales_Console`,
  `Service_Console`, `Reports_Viewer`, and `Data_Export` permission sets, the
  `Sales_Team` group, and the `Support_Cases` queue. The layer does not install
  `warden-base`.
- Setup access: `BB_Demo_Setup` gives edit access to `Account.Region__c` and is
  assigned only to the connecting user. Deploying a field does not grant access
  to it, and the seed has to write it.
- Data: 40 wholesale region accounts with `bb-wdn-` keys.
- Users: `Maya Chen` and `Alex Kim` are created via `User` record creation
  (using the resolved `ProfileId` and org locale/timezone defaults, so it works
  on both scratch orgs and Developer Edition orgs). Maya works cases and needs
  one free Salesforce license. Alex works only accounts and reports and needs
  one free Salesforce Platform license. A new Developer edition org has both.
  If either license is short, both users are skipped with a message. If a user with the suffixed username already exists, the seed reuses
  it.
- Assignment reconciliation: on every `--with warden` run, the seed ensures the
  intended permission sets and groups on `Maya Chen` and `Alex Kim`, and
  removes drifted Warden assignments (such as `Reports_Viewer` on Maya) so the
  drift story is restored.

## CheckR layer (`--with checkr`)

- Package: unlocked package `04tfj000000qEV7AAM` (admins only). Package
  identity is detected independently of version (by recorded
  `SubscriberPackageId`, pinned version ID, or package name `CheckR`). If the
  pinned version is already installed outside this demo, it is reused without
  claiming ownership. If a different version of CheckR is already installed,
  the builder refuses to upgrade, overwrite, or claim ownership of it.
- Metadata: `AccountChecklistTrigger` (before insert and update), `BB_Credit_Vetting`,
  and `BB_Credit_Officer`.
- Profile grant isolation and crash recovery:
  - Before installing the CheckR package, the builder writes ownership state to
    `.sf/bb-demo-checkr-state-<orgId>.json` (`installOwner: "bb-demo"`,
    `installStatus: "installing"` -> `"installed"` -> `"configured"`).
  - Before assigning `CKR_Admin` to any connecting user or deleting any
    `System Administrator` `SetupEntityAccess` grants for `CKR_BypassGate` and
    `CKR_Audit_Maintenance`, the builder persists the intended changes
    (`addedCkrAdminUsers`, `removedGrants`) to the state file.
  - On retry after an interrupted install, deploy, assignment, or grant
    deletion, the builder resumes demo-owned reconciliation, deletes any
    remaining `System Administrator` grants, and verifies none remain before
    marking `installStatus: "configured"`. Other profiles' grants are
    preserved untouched.
  - When CheckR was already installed outside this demo (no state file exists),
    no profile grants are removed and `CKR_Admin` is not modified.
  - Use `restoreCheckrState()` from `scripts/lib/seed.mjs` to restore the
    recorded grants and remove `CKR_Admin` only from the users recorded in
    `addedCkrAdminUsers` (falling back to the legacy `assignedCkrAdmin` flag
    only when `addedCkrAdminUsers` is absent). Pre-existing `CKR_Admin`
    assignments on admins who already held it are preserved. The state file is
    removed only after restoration succeeds.
- Users: creates `Priya Shah` via `User` record creation (Salesforce Platform
  license, when one is free; compatible with both scratch orgs and Developer
  Edition orgs), with `CKR_User` and `BB_Credit_Officer`. When the Warden layer
  created Alex Kim, they get `CKR_User` only: they can read the checklist but not
  complete it. Without Alex, setup prints that the tour's Alex steps need
  `--with warden,checkr`.
- Seed Apex (`layers/checkr/apex/seed.apex`):
  - Resolves `Alex Kim` strictly by the org-suffixed demo username
    (`alex.<suffix>@brewtiful-beans.example`). If absent, logs it and assigns
    the seeded demo accounts to the running user.
  - Stamps created `Wholesale Buyer Onboarding` templates with the ownership
    marker `[bb-demo:wholesale-buyer-onboarding]` in `CKR_Description__c`. Both
    `seedCheckrLayer` and `seed.apex` refuse same-name template collisions
    lacking this marker before modifying, publishing, or activating anything.
  - Sets `OwnerId` on four core accounts, and sets Daily Grind Café Group and
    Morning Ritual Cafés back to `Prospect`. The core seed creates Copper Kettle
    Coffee and Harbor Roasters as `Customer - Direct`, because CheckR does not
    gate new records. The layer never changes an account to `Customer - Direct`,
    since its own gate would block that. If you change one of those two, use
    `--reset` to restore it.
  - Reconciles the demo-owned `Wholesale Buyer Onboarding` template and
    published v1 independently from the checklist instance.
  - Creates the `Wholesale Buyer Onboarding` checklist instance on the current
    `Daily Grind Café Group` (`bb-acct-daily-grind`) account if one is missing.

## Usernames

Demo user usernames are suffixed with the org's Organization Id. The suffix is
the last 8 characters of the Id, lowercased, inserted before the `@`:

```
maya@brewtiful-beans.example  ->  maya.<suffix>@brewtiful-beans.example
```

Files in `layers/warden/data/` hold the unsuffixed templates. Setup writes copies
with your org's usernames to `.demo/hires.json` and `.demo/maya.json` for the
`sf warden` commands in the tour.

## Signing in as a demo user

The demo users have no passwords. New scratch orgs from this repo let an admin
log in as any user (`securitySettings.enableAdminLoginAsAnyUser` in
`config/project-scratch-def.json`). In a Developer Edition org, or a scratch org
you created another way, turn on **Administrators Can Log in as Any User** in
**Setup > Login Access Policies**. Then use the **Login** link beside the user in
**Setup > Users**.

## Reset

`--reset` deletes only records and assignments in the requested scope using
exact `Demo_Key__c` lists (never a broad prefix query):

- Before any reset writes (in both core-only and `--with checkr` modes), when
  CheckR is installed (any version), the builder checks every `Account` in the
  selected reset scope for dependent `CKR_ChecklistInstance__c` records. Any
  non-demo instance (including unmarked templates, other template names, or
  instances on any other Account in scope) stops the reset before anything is
  deleted.
- With `--with checkr`, before any reset writes, the builder also requires the
  pinned CheckR package version (`04tfj000000qEV7AAM`) to be installed and
  refuses colliding non-demo templates. Absent or incompatible CheckR packages
  stop the reset before deleting any records or assignments.
- With `--with warden` or `--with checkr`, the builder first checks that the
  layer's metadata is in the org, because reset doesn't deploy. If any is
  missing, it stops before deleting anything and tells you to build the layer
  with `--with` and without `--reset`.
- Always (core scope): the 60 core `Gift_Subscription__c` records and 5 core
  `Account` records. If demo CheckR checklist instance(s) depend on
  `Daily Grind Café Group` (`bb-acct-daily-grind`), a core-only `--reset` stops
  before deleting anything and asks you to re-run with `--with checkr`.
- With `--with warden`: also the 40 Warden `Account` records and the Warden
  permission set / group assignments on `Maya Chen` and `Alex Kim`. A core-only
  `--reset` leaves Warden accounts and user assignments untouched.
- With `--with checkr`: also the demo-owned `Wholesale_Buyer_Onboarding`
  `CKR_ChecklistInstance__c` record(s) linked to `Daily Grind Café Group` and
  the CheckR permission set assignments of `Priya Shah` and `Alex Kim`. Reseeding then recreates
  the checklist instance on the new `Daily Grind Café Group` record.
  Once somebody has ticked an item, CheckR refuses to delete the checklist
  because its history is append-only. Reset then assigns `CKR_AuditMaintenance`
  to the connecting user, deletes the demo checklist and its history, and removes
  the assignment. It leaves the assignment in place if you already had it. This
  history is demo data; in a real org, export it first.

The demo users themselves, the `Gift_Subscriptions` and `CKR_Admin` assignments,
the installed package, and the `Wholesale Buyer Onboarding` template are kept.
Use `restoreCheckrState()` to undo the demo-recorded CheckR profile grant
removals and `CKR_Admin` assignment if needed.

## Verify

`scripts/lib/verify.mjs` checks the live org by exact requested keys:

- The 5 core accounts, plus the 40 Warden accounts when `--with warden` is passed
  (previously installed layers do not cause false failures).
- All 60 core gift subscriptions are present.
- `GS-01482` exists on Harbor Roasters with amount 54 and a past
  `Gift_End_Date__c`.
- On initial seed and `--reset`, all 60 subscriptions must match their expected
  `Status__c` values (including `GS-01482` as `Expired`). On repeat/additive
  runs where subscriptions already existed, mismatches are reported as notes
  suggesting `--reset`.
- The connecting user holds `Gift_Subscriptions`.
- With `--with warden` (when users were not skipped), Maya holds
  `Sales_Console`, `Service_Console`, and `Data_Export` and lacks
  `Reports_Viewer`; Alex holds `Sales_Console` and `Reports_Viewer`.
- With `--with checkr`, the `Wholesale Buyer Onboarding` template exists, a
  checklist instance exists on `Daily Grind Café Group`, and (when CheckR is
  demo-managed) the connecting user holds `CKR_Admin` and no
  `System Administrator` grant for `CKR_BypassGate` or `CKR_Audit_Maintenance`
  remains enabled.
