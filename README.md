# Brewtiful Beans Roastery

A public Salesforce DX demo org for **Brewtiful Beans**, a fictional coffee
roaster featured across the Syntax & Syllogism blog posts. One command deploys
the metadata, seeds the customers and gift subscriptions from the posts, and
verifies the org.

## Prerequisites

- **Node.js 22+** (no runtime npm dependencies)
- **Salesforce CLI (`sf`)**
- Either a **Dev Hub** (to create a new scratch org with `--create`) or an
  existing **scratch org** or **Developer Edition** org

Setup calls `sf` directly, so you do not need any extra CLI tools to build the
org.

## Quick start

Create a new scratch org, deploy core metadata, seed data, and verify:

```sh
npm run demo -- --org bb-roastery --create
```

Use an existing scratch org or Developer Edition org:

```sh
npm run demo -- --org <alias>
```

Add optional layers:

```sh
npm run demo -- --org <alias> --with warden,checkr
```

Reset only the records and demo user assignments this script created, then seed
again:

```sh
npm run demo -- --org <alias> --reset
```

Add `--yes` to skip the interactive confirmation prompt after the script prints
the target org's username.

## Layers

- **Core (default):** no package dependencies. Deploys `Gift_Subscription__c`,
  `Demo_Key__c`, `GiftSubscriptionRenewalService`, `GiftRenewalPayments`,
  `Gift_Subscription_Defaults` (with the intentional tour bug),
  `Expired_Subscription_Locked`, `Gift_Subscription_Renewal`,
  `Gift_Renewal_Reminder_Email` (`.example` recipient only), and seeds 5 named
  accounts plus 60 gift subscriptions (including `GS-01482`). It also assigns the
  `Gift_Subscriptions` permission set to the connecting user.
- **`--with warden`:** adds `Account.Region__c`, 40 wholesale region accounts,
  `BB Seasonal`, `Sales_Console`, `Service_Console`, `Reports_Viewer`,
  `Data_Export`, `Sales_Team`, `Support_Cases`, and demo users `Maya Chen` and
  `Alex Kim` when one Salesforce and one Salesforce Platform license are free. Does not install
  `warden-base` automatically.
- **`--with checkr`:** announces and installs the CheckR unlocked package
  (`04tfj000000qEV7AAM`, admins-only), deploys `AccountChecklistTrigger`,
  `BB_Credit_Vetting`, and `BB_Credit_Officer`, creates `Priya Shah` when a free
  Salesforce Platform license is available, and seeds the `Wholesale Buyer Onboarding`
  template and checklist instance on `Daily Grind Café Group`.
  Before installing CheckR, the builder detects CheckR independently of version
  (refusing incompatible pre-existing versions instead of upgrading or claiming
  ownership), records ownership under `.sf/`, retries pending grant cleanup on
  interrupted reruns, refuses same-name templates not owned by this demo,
  removes only the `System Administrator` grants for `CKR_BypassGate` and
  `CKR_Audit_Maintenance`, and assigns `CKR_Admin` if missing (all recorded for
  optional restoration). If CheckR was already installed outside this demo,
  existing profile grants and `CKR_Admin` are left untouched. Demo users are
  created via `User` record creation so both scratch orgs and Developer Edition
  orgs work. The full details are in [docs/builder.md](docs/builder.md).

## Safety

- Refuses to run without `--org <alias>`. Never uses the default org.
- Rejects incompatible `--create --reset`. With `--create`, validates the
  definition file and alias and asks for confirmation (unless `--yes` is passed)
  before creating a scratch org.
- Queries `Organization` before any deploy, seed, or reset, and allows only
  **scratch orgs** and **Developer Edition** orgs. There is no override flag.
- Prints the target org's username and asks for confirmation unless `--yes` is
  passed.
- Tags seeded Accounts and `Gift_Subscription__c` records with `Demo_Key__c`
  (`bb-...`). `--reset` deletes only exact keys in the requested layer scope,
  preflights every Account in scope for dependent CheckR checklist instances
  before writing (in both core-only and `--with checkr` modes), requires the
  pinned CheckR package version when `--with checkr` is selected, and refuses
  non-demo dependencies or a core-only reset with demo CheckR instances.
- Uses `.example` domains for all demo emails and reminder recipients.

## Tour and offline checks

Walk through the published posts step by step in [docs/tour.md](docs/tour.md).

Run offline checks and tests (no org required):

```sh
npm run demo:check
npm test
```

## Documentation

- [docs/builder.md](docs/builder.md): builder flags, run sequence, layers,
  side effects, reset, and verify checks.
- [docs/development.md](docs/development.md): offline checks, CI, public repo
  hygiene, and work items.
- [docs/tour.md](docs/tour.md): the published-post walkthrough.
- [AGENTS.md](AGENTS.md): orientation and hard rules for coding agents.

## Working with aloop

Changes go through [aloop](https://github.com/Syntax-Syllogism/aloop) using
work items in `work-items/` and the gate configured in `loop.config.mjs`:

```sh
aloop --task-file work-items/<item>.md --name <item> --preset work-item
```

## License

[MIT](LICENSE)
