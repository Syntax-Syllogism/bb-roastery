# Brewtiful Beans Demo Org Tour

This tour maps each published Brewtiful Beans blog post to the records,
metadata, and commands in this org. Build the org first from [README.md](../README.md):

```sh
# Core org (no package dependencies)
npm run demo -- --org <org> --create

# Optional layers
npm run demo -- --org <org> --with warden,checkr
```

> **Planted bug on `main`:** `Gift_Subscription_Defaults` intentionally sets
> `Status__c` to `Active` whenever `Next_Renewal_Date__c` changes. That lets
> the nightly sweep reproduce the bug featured in the `sfd` posts.

Every live output block below is marked pending until captured against a live
scratch org. Dates are generated relative to the day you run setup, and field
history timestamps will always be your own because Salesforce cannot backdate
history.

---

## 1. sfd — Espresso, Not Drip

The core seed creates exactly five named accounts so the query from the post
returns the same five rows:

- `Brewtiful Beans HQ` (Food & Beverage)
- `Copper Kettle Coffee` (Food & Beverage)
- `Daily Grind Café Group` (Food & Beverage)
- `Harbor Roasters` (Food & Beverage)
- `Morning Ritual Cafés` (Hospitality)

Install `sfd` if you want to replay the warm-daemon commands:

```sh
npm install --global @syntax-syllogism/sfd
```

Run the Account query through `sf` and then through `sfd`:

```sh
sf data query -q "SELECT Name, Industry FROM Account WHERE Demo_Key__c IN ('bb-acct-hq', 'bb-acct-copper-kettle', 'bb-acct-daily-grind', 'bb-acct-harbor-roasters', 'bb-acct-morning-ritual') ORDER BY Name" -o <org>
sfd query "SELECT Name, Industry FROM Account WHERE Demo_Key__c IN ('bb-acct-hq', 'bb-acct-copper-kettle', 'bb-acct-daily-grind', 'bb-acct-harbor-roasters', 'bb-acct-morning-ritual') ORDER BY Name" --csv -o <org>
```

<!-- live output pending -->
```text
(pending live capture)
```

What to look for: the same five accounts in both outputs, with `sfd` skipping
the CLI cold-start cost. The 40 extra territory accounts only load when you add
`--with warden`.

---

## 2. sfd — Who Touched My Subscription?

Setup seeds `GS-01482` on `Harbor Roasters` with `Renewal_Amount__c = 54`, a
past `Gift_End_Date__c`, and `Status__c = Expired`.

Run the stand-in nightly sweep to advance `Next_Renewal_Date__c` by one month:

```sh
sf apex run --file scripts/apex/nightly-sweep.apex -o <org>
```

Find the record ID for `GS-01482` and inspect it with `sfd record`:

```sh
sf data query -q "SELECT Id, Name, Status__c, Next_Renewal_Date__c FROM Gift_Subscription__c WHERE Demo_Key__c = 'bb-sub-gs-01482'" -o <org>
sfd record <gs-01482-id> -o <org>
```

<!-- live output pending -->
```text
(pending live capture)
```

What to look for: `Status__c` flipped from `Expired` to `Active` in the same
second that `Next_Renewal_Date__c` moved forward by a month. History timestamps
will reflect when you ran the sweep.

---

## 3. sfd — What Happens When You Hit Save

Follow the hint from `sfd record` and inspect save impact on
`Gift_Subscription__c.Status__c`:

```sh
sfd impact Gift_Subscription__c.Status__c --op update -o <org>
```

<!-- live output pending -->
```text
(pending live capture)
```

What to look for, in Salesforce order of execution:

1. **Before-save flow:** `Gift_Subscription_Defaults` (order 10) writes
   `Status__c = Active` when `Next_Renewal_Date__c` changes.
2. **Validation rule:** `Expired_Subscription_Locked` checks for `Expired` and
   would block the save, except the before-save flow already changed the status.
3. **After-save flow:** `Gift_Subscription_Renewal` (order 20) runs when
   `Status__c` changes to `Renewing`.
4. **Async path:** `Gift_Renewal_Reminder_Email` (order 30) runs after commit
   and sends a reminder to a `.example` sink address.
5. **Apex references:** `GiftSubscriptionRenewalService` and its test class.

Note: this org's `sfd impact` output lists more writes to `Status__c` than the
published post because it ships the active FlowDelta `Gift_Subscription_Renewal`
flow, which also updates `Status__c`.

---

## 4. FlowDelta — Reading the Recipe Card

The deployed renewal flow lives in
`force-app/main/default/flows/Gift_Subscription_Renewal.flow-meta.xml`. The
contractor's modified copy lives outside `force-app/` in
`flows/contractor/Gift_Subscription_Renewal.flow-meta.xml` so it is never
deployed.

Compare them with FlowDelta:

```sh
npx @syntax-syllogism/flow-delta \
  --old force-app/main/default/flows/Gift_Subscription_Renewal.flow-meta.xml \
  --new flows/contractor/Gift_Subscription_Renewal.flow-meta.xml \
  --out flow-delta-out
```

<!-- live output pending -->
```text
(pending live capture)
```

What to look for:

- `Renewal Amount Over Threshold` changes from `> 100` to `> 250`.
- The fault connector on `Charge Renewal Payment` (`GiftRenewalPayments`) stops
  routing to `Schedule Payment Retry` and instead routes to
  `Send Renewal Receipt`.

---

## 5. Warden — Personas, Drift, and Lifecycle

Install the optional Warden layer first:

```sh
npm run demo -- --org <org> --with warden
```

This adds:

- Profiles `BB Seasonal` (Maya) and `BB Seasonal Platform` (Alex)
- Permission sets `Sales_Console`, `Service_Console`, `Reports_Viewer`, and
  `Data_Export`
- Public group `Sales_Team` and queue `Support_Cases`
- Field `Account.Region__c` plus 40 wholesale accounts in `Pacific Northwest`
- Users `Maya Chen` and `Alex Kim` (with org-ID-suffixed `.example` usernames)
  if one Salesforce and one Salesforce Platform license are free
- Definition files in `layers/warden/data/` (`personas.json`, `hires.json`,
  `maya.json`)

> **Optional extra step (grant ledger):** `warden-base` is not installed
> automatically. If you want org-backed persona export/import and the grant
> ledger (`--log-to-org`), install `warden-base` separately first, then run
> `sf warden persona export`, `diff`, and `import` against `layers/warden/data/personas.json`.

### Part 1 — Personas (`Support` and `SalesRep`)

If `warden-base` is installed:

```sh
sf warden persona diff --input layers/warden/data/personas.json --target-org <org>
sf warden persona import --input layers/warden/data/personas.json --target-org <org>
```

<!-- live output pending -->
```text
(pending live capture)
```

### Part 2 — Provisioning (`Maya Chen` and `Alex Kim`)

`Maya Chen` belongs to `SalesRep` and `Support`; `Alex Kim` belongs to
`SalesRep`. The `Username` values in `layers/warden/data/hires.json` and
`maya.json` are unsuffixed. Write a copy of each with the org suffix added before
the `@` (the rule is in [builder.md](builder.md#usernames)), and use those copies
for `<rendered-hires.json>` and `<rendered-maya.json>` below. Preview provisioning
with your org-suffixed user definition:

```sh
sf warden provision --users-def <rendered-hires.json> \
  --personas-def layers/warden/data/personas.json \
  --dry-run --target-org <org>
```

<!-- live output pending -->
```text
(pending live capture)
```

### Part 3 — Who Can Edit `Account.Region__c`?

```sh
sf warden access --type field --target Account.Region__c --target-org <org>
sf warden access --user Username:<maya-username> --type object --target Case --target-org <org>
```

<!-- live output pending -->
```text
(pending live capture)
```

What to look for: both `Maya Chen` and `Alex Kim` can edit `Account.Region__c`
through `Sales_Console` (the planted too-broad permission). The post shows only
those two. Here you are in the list as well, through `BB_Demo_Setup`, because
setup had to fill in the regions as you. On `Case`, Maya has
read access from `BB Seasonal` and read/create/edit (not delete) from
`Service_Console`.

### Part 4 — Spotting Drift

Setup intentionally assigns `Data_Export` to `Maya Chen` and omits
`Reports_Viewer`:

```sh
sf warden diff --users-def <rendered-maya.json> \
  --personas-def layers/warden/data/personas.json \
  --target-org <org>
```

<!-- live output pending -->
```text
(pending live capture)
```

What to look for: `+ Reports_Viewer` (missing) and `extra Data_Export`.

### Part 5 — Pause the Pour (Snapshot, Freeze, Unfreeze)

```sh
sf warden snapshot --user Username:<maya-username> --out maya-snapshot.json --target-org <org>
sf warden freeze --user Username:<maya-username> --no-prompt --target-org <org>
sf warden unfreeze --user Username:<maya-username> --no-prompt --target-org <org>
```

<!-- live output pending -->
```text
(pending live capture)
```

### Part 6 — Strip One Persona, Offboard, and Restore

```sh
sf warden strip --user Username:<maya-username> --persona Support --personas-def layers/warden/data/personas.json --no-prompt --target-org <org>
sf warden strip --user Username:<maya-username> --snapshot maya-exit.json --no-prompt --target-org <org>
sf warden restore --snapshot maya-exit.json --dry-run --target-org <org>
```

<!-- live output pending -->
```text
(pending live capture)
```

What to look for: removing `Support` leaves `Reports_Viewer` alone when
`SalesRep` also grants it, offboarding saves a snapshot before removing access,
and restore previews adding those assignments back.

---

## 6. CheckR — No Beans on Credit

Install the optional CheckR layer:

```sh
npm run demo -- --org <org> --with checkr
```

This installs CheckR unlocked package version `04tfj000000qEV7AAM` with
admins-only access, deploys `AccountChecklistTrigger`, custom permission
`BB_Credit_Vetting`, and permission set `BB_Credit_Officer`, creates credit
officer `Priya Shah` (when a free Salesforce Platform license is available),
and seeds the `Wholesale Buyer Onboarding` checklist template on `Account`.

> **Note on Alex:** This org has a single Alex, `Alex Kim`. The published
> CheckR post calls them Alex Rivera until that post is aligned.

Inspect the seeded template and the `Daily Grind Café Group` account:

```sh
sf data query -q "SELECT Name, Type, Owner.Name FROM Account WHERE Demo_Key__c IN ('bb-acct-daily-grind', 'bb-acct-copper-kettle', 'bb-acct-harbor-roasters', 'bb-acct-morning-ritual') ORDER BY Name" -o <org>
sf data query -q "SELECT CKR_ChecklistTemplate__r.Name, CKR_VersionNumber__c, CKR_Status__c, CKR_CompletionAccessMode__c FROM CKR_ChecklistTemplateVersion__c" -o <org>
```

<!-- live output pending -->
```text
(pending live capture)
```

In Lightning, open `Daily Grind Café Group`:

1. Try changing **Type** from `Prospect` to `Customer - Direct` as a user
   without `BB_Credit_Vetting`: the save is blocked with the checklist gate
   error.
2. Complete the three required checklist items as `Priya Shah` (she holds
   `BB_Credit_Officer`).
3. Save **Type** as `Customer - Direct`: the save now succeeds.

---

## 7. aloop — The Overnight Roast

The repo includes a completed work item in
`work-items/skip-paused-subscriptions.md` and `loop.config.mjs`. You can run
the Apex test suite directly against your demo org:

```sh
sf apex run test --tests GiftSubscriptionRenewalServiceTest --result-format human --wait 10 -o <org>
```

<!-- live output pending -->
```text
(pending live capture)
```

What to look for: `GiftSubscriptionRenewalService` skips subscriptions whose
`Paused_Until__c` is after `onDate` and renews those ending on or before
`onDate`, as well as blank pauses.
