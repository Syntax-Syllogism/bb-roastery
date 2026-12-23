# Builder reference

How `scripts/demo.mjs` builds, resets, and verifies the Brewtiful Beans org.
For a quick start, see the [README](../README.md).

## Flags

| Flag | Meaning |
| --- | --- |
| `--org <alias>` | Required. The script refuses to run without it and never uses the default org. |
| `--create` | Create a new scratch org with that alias from `config/project-scratch-def.json` (Developer edition, 30 days). Fails if the alias already exists. |
| `--reset` | Delete demo records and demo user assignments, then seed again. Skips metadata deploys. |
| `--yes`, `-y` | Skip the confirmation prompt. Without it, the script needs an interactive terminal. |
| `--with warden,checkr` | Add optional layers. Supported layers: `warden`, `checkr`. |

## Run sequence

Normal run (no `--reset`), in order:

1. **Create** (only with `--create`). Runs before any safety check.
2. **Organization check.** Queries `Organization` and allows only:
   - a sandbox with a trial expiration date (a scratch org), or
   - a non-sandbox Developer Edition org.

   Any other org type fails with an error. There is no override flag.
3. **Confirm.** Prints the alias, org type, and username, then asks `Proceed? [y/N]`
   unless `--yes` is set. In a non-interactive shell without `--yes`, the script
   throws.
4. **Deploy core** `force-app/`, then assign the `Gift_Subscriptions` permission
   set to the connecting user. The assignment is allowed to fail.
5. **Deploy layers.** `warden` deploys `layers/warden/force-app/`. `checkr`
   installs the CheckR package, then deploys `layers/checkr/force-app/`.
6. **Seed core.** Upserts 5 accounts and 60 gift subscriptions on `Demo_Key__c`.
7. **Seed layers.** Runs `seedWardenLayer` and/or `seedCheckrLayer`.
8. **Verify.** Runs the checks listed below. Any failure exits with status 1.

With `--reset`, steps 4 and 5 are skipped. The script deletes demo records and
assignments, then runs steps 6 to 8 again.

## Core layer

- Metadata: `Gift_Subscription__c`, `Demo_Key__c` (external ID, unique),
  `GiftSubscriptionRenewalService`, `GiftRenewalPayments`, and the flows and
  validation rule listed in the README.
- Data: `data/accounts.json` (5 accounts) and `data/subscriptions.json` (60
  subscriptions, including `GS-01482` on Harbor Roasters at 54, status Expired).
- Every seeded record carries a `bb-` prefixed `Demo_Key__c`. Reset uses that
  prefix to decide what to delete.

## Warden layer (`--with warden`)

- Metadata: `Account.Region__c`, the `BB Seasonal` profile, the `Sales_Console`,
  `Service_Console`, `Reports_Viewer`, and `Data_Export` permission sets, the
  `Sales_Team` group, and the `Support_Cases` queue. The layer does not install
  `warden-base`.
- Data: 40 wholesale region accounts with `bb-wdn-` keys.
- Users: `Maya Chen` and `Alex Kim` are created when free Salesforce licenses
  are available. A user is skipped with a message if licenses are short.
  If a user with the suffixed username already exists, the seed reuses it.

## CheckR layer (`--with checkr`)

- Package: unlocked package `04tfj000000qEV7AAM` (admins only). The script
  reuses it when it is already installed.
- Metadata: `AccountChecklistTrigger` (before insert and update), `BB_Credit_Vetting`,
  and `BB_Credit_Officer`.
- Seed side effects. These are not undone by `--reset`:
  - Deletes the profile-owned `SetupEntityAccess` grants for the
    `CKR_BypassGate` and `CKR_Audit_Maintenance` custom permissions.
  - Assigns the `CKR_Admin` permission set to the connecting user.
  - Creates `Priya Shah` (Salesforce Platform license, when one is free), with
    `CKR_User` and `BB_Credit_Officer`.
  - Runs `layers/checkr/apex/seed.apex`. This sets `Type` and `OwnerId` on four
    accounts: Copper Kettle Coffee and Harbor Roasters become `Customer - Direct`,
    and Daily Grind Café Group and Morning Ritual Cafés become `Prospect`. The
    owner is Alex Kim when that user exists, otherwise the connecting user. It
    also creates the `Wholesale Buyer Onboarding` checklist template with three
    required items and a gate rule on `Type = Customer - Direct`. Brewtiful Beans
    HQ is not changed.

## Usernames

Demo user usernames are suffixed with the org's Organization Id. The suffix is
the last 8 characters of the Id, lowercased, inserted before the `@`:

```
maya@brewtiful-beans.example  ->  maya.<suffix>@brewtiful-beans.example
```

Files in `layers/warden/data/` hold the unsuffixed templates. Use the suffixed
username when you pass a user definition to `sf warden`.

## Reset

`--reset` deletes:

- gift subscriptions and accounts whose `Demo_Key__c` starts with `bb-`, and
- permission set and group assignments for the demo users of the layers passed
  with `--with` (`Maya Chen`, `Alex Kim`, and `Priya Shah`). The users themselves
  are kept.

Deleted accounts are recreated by the reseed, so their owners and types start
over. It does not undo the other side effects: the CheckR profile grant
deletions, the `CKR_Admin` assignment, the `Gift_Subscriptions` assignment, the
installed package, or the `Wholesale Buyer Onboarding` checklist template. Remove
those manually if you need a clean slate.

## Verify

`scripts/lib/verify.mjs` checks the live org:

- 5 named accounts, or 45 with `--with warden`.
- 60 gift subscriptions.
- `GS-01482` exists on Harbor Roasters with amount 54.
- With `--with checkr`, the `Wholesale Buyer Onboarding` template exists.

## Known issues

- With `--create`, the scratch org is created before the Organization check. If
  the check then fails, the new org exists but was not used. A non-interactive
  run without `--yes` also throws after the org has been created, so pass `--yes`
  in scripts that use `--create`.
