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

The output below came from a scratch org built with this repo in December 2026.
Record IDs and usernames are replaced with placeholders such as `<id>` and
`<maya-username>`. Setup generates dates relative to the day you run it, and
Salesforce cannot backdate field history, so your dates will differ.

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

```text
Name,Industry
Brewtiful Beans HQ,Food & Beverage
Copper Kettle Coffee,Food & Beverage
Daily Grind Café Group,Food & Beverage
Harbor Roasters,Food & Beverage
Morning Ritual Cafés,Hospitality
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
sfd apex -f scripts/apex/nightly-sweep.apex -o <org>
```

Find the record ID for `GS-01482` and inspect it with `sfd record`:

```sh
sfd query "SELECT Id, Name, Status__c, Next_Renewal_Date__c FROM Gift_Subscription__c WHERE Demo_Key__c = 'bb-sub-gs-01482'" --csv -o <org>
sfd record <gs-01482-id> -o <org>
```

```text
OK
[20] Swept GS-01482: 2026-12-08 00:00:00 -> 2027-01-08 00:00:00, Status=Active

Gift_Subscription__c <id> "GS-01482"  modified 2026-12-23 21:24:04 by User User [person: Standard, System Administrator]
  Record ID (Id):                           <id>
  Owner ID (OwnerId):                       <id> → User User (User)
  Deleted (IsDeleted):                      false
  Subscription Name (Name):                 GS-01482
  Created Date (CreatedDate):               2026-12-23T20:53:47.000+0000
  Created By ID (CreatedById):              <id> → User User (User)
  Last Modified Date (LastModifiedDate):    2026-12-23T21:24:04.000+0000
  Last Modified By ID (LastModifiedById):   <id> → User User (User)
  System Modstamp (SystemModstamp):         2026-12-23T21:24:04.000+0000
  Account (Account__c):                     <id> → Harbor Roasters (Account)
  Demo Key (Demo_Key__c):                   bb-sub-gs-01482
  Gift End Date (Gift_End_Date__c):         2026-12-01
  Last Renewed On (Last_Renewed_On__c):     2026-11-08
  Needs Approval (Needs_Approval__c):       false
  Next Renewal Date (Next_Renewal_Date__c): 2027-01-08
  Receipt Sent (Receipt_Sent__c):           false
  Renewal Amount (Renewal_Amount__c):       54
  Status (Status__c):                       Active
  (1 null fields hidden; --all-fields to show)
History (Gift_Subscription__History, tracked: Next_Renewal_Date__c, Status__c; 3 of 10):
  2026-12-23 21:24:04  Status (Status__c)  Expired → Active  by User User
  2026-12-23 21:24:04  Next Renewal Date (Next_Renewal_Date__c)  2026-12-08 → 2027-01-08  by User User
  2026-12-23 20:53:47  Record created  by User User
  2 changes share the latest second. Automation may have set some fields. Run: sfd impact Gift_Subscription__c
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

```text
Gift_Subscription__c.Status__c (update)
 1 Before-save flows
     W  Gift_Subscription_Defaults   order 10   assignment $Record.Status__c
 2 Before triggers   none
 3 Validation
     R  Expired_Subscription_Locked   "Expired gift subscriptions can't be renewed or repriced."
 5 After triggers   none
 8 Processes (Process Builder)   none
 9 After-save flows
     R  Gift_Subscription_Renewal   order 20   entry condition
     W  Gift_Subscription_Renewal   order 20   write (triggering record)
11 Parent roll-ups   none
12 Post-commit
     R  Gift_Renewal_Reminder_Email   order 30   async or scheduled path; decision Is Active?
13 Formula fields (on read)   none
Apex referencing field: GiftSubscriptionRenewalService, GiftSubscriptionRenewalServiceTest
Agentforce coverage: unavailable
Cross-object coverage: partial (dependency candidates and related child before-delete flows)
Not inspected: duplicate rules, assignment/auto-response/workflow rules, escalation rules, entitlement rules, approvals, reports, Agentforce actions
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

```text
Gift Subscription Renewal: nodes 0 added, 0 deleted, 2 modified; edges 1 added, 2 deleted
Artifacts written to flow-delta-out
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
- Definition files in `layers/warden/data/` (`personas.json`, `hires.json`)
- Copies for your org in `.demo/` (`hires.json`, `maya.json`), with the usernames
  setup created. Git ignores this folder.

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

This step has no sample output, because the org behind this page did not have
`warden-base` installed. The rest of the tour reads personas from the file.

### Part 2 — Provisioning (`Maya Chen` and `Alex Kim`)

`Maya Chen` belongs to `SalesRep` and `Support`; `Alex Kim` belongs to
`SalesRep`. Usernames are unique across all of Salesforce, so setup adds your org
ID to each one and writes the result to `.demo/hires.json`
([the rule](builder.md#usernames)). Preview provisioning with that file:

```sh
sf warden provision --users-def .demo/hires.json \
  --personas-def layers/warden/data/personas.json \
  --dry-run --target-org <org>
```

```text
Persona source: file (layers/warden/data/personas.json) [default]

<maya-username> · <id> · planned
  matched Username = <maya-username> · personas: SalesRep, Support
  action: wouldUpdate
  action: wouldAssignPermissionSet
<alex-username> · <id> · planned
  matched Username = <alex-username> · personas: SalesRep
  action: wouldUpdate

Processed 2 users: 0 created, 0 updated, 0 failed.

User license headroom for net-new users:
Permission set license headroom: not evaluated.
```

### Part 3 — Who Can Edit `Account.Region__c`?

```sh
sf warden access --type field --target Account.Region__c --target-org <org>
sf warden access --user Username:<maya-username> --type object --target Case --target-org <org>
```

```text
Field: Account.Region__c
Active users with access: 3
Profiles: 0 | Permission Sets: 2 | Permission Set Groups: 0

User Name  Username                               Read  Edit  Via
Alex Kim   <alex-username>                        yes   yes   Permission Set: Sales_Console
Maya Chen  <maya-username>                        yes   yes   Permission Set: Sales_Console
User User  <your-username>                        yes   yes   Permission Set: BB_Demo_Setup

Access for Maya Chen: Case
Accessible grants: 2
Profiles: 1 | Permission Sets: 1 | Permission Set Groups: 0

User Name  Username                               R  C  E  D  VA  MA  Via
Maya Chen  <maya-username>                        Y  Y  Y  N  N   N   Permission Set: Service_Console
Maya Chen  <maya-username>                        Y  N  N  N  N   N   Profile: BB Seasonal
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
sf warden diff --users-def .demo/maya.json \
  --personas-def layers/warden/data/personas.json \
  --target-org <org>
```

```text
Compared 1 users: 1 with drift, 0 failed.

<maya-username> (<id>): compared
  permissionSets (additive):
    + Reports_Viewer (Reports Viewer)
    extra Data_Export (Data Export)
  publicGroups (additive):
  queues (additive):
```

What to look for: `+ Reports_Viewer` (missing) and `extra Data_Export`.

### Part 5 — Pause the Pour (Snapshot, Freeze, Unfreeze)

```sh
sf warden snapshot --user Username:<maya-username> --out .demo/maya-snapshot.json --target-org <org>
sf warden freeze --user Username:<maya-username> --no-prompt --target-org <org>
sf warden unfreeze --user Username:<maya-username> --no-prompt --target-org <org>
```

```text
Processed 1 user: 0 changed, 1 unchanged, 0 failed.

Maya Chen <maya-username> · <id>
  matched Username = <maya-username> · was active
  action: Wrote snapshot.

Processed 1 user: 1 changed, 0 unchanged, 0 failed.

Maya Chen <maya-username> · <id>
  matched Username = <maya-username> · was active
  action: Froze.

Processed 1 user: 1 changed, 0 unchanged, 0 failed.

Maya Chen <maya-username> · <id>
  matched Username = <maya-username> · was frozen
  action: Unfroze.
```

### Part 6 — Strip One Persona, Offboard, and Restore

```sh
sf warden strip --users-def .demo/maya.json --persona Support --personas-def layers/warden/data/personas.json --dry-run --target-org <org>
sf warden strip --user Username:<maya-username> --snapshot .demo/maya-exit.json --no-prompt --target-org <org>
sf warden restore --snapshot .demo/maya-exit.json --dry-run --target-org <org>
```

```text
Remove persona(s) Support from 1 user(s). Freeze: no. Deactivate: no.
Processed 1 user: 1 changed, 0 unchanged, 0 failed.

Maya Chen <maya-username> · <id>
  matched Username = <maya-username> · was active
  skipped: Kept Reports Viewer (kept by SalesRep).
  skipped: Skipped freeze step.
  skipped: Skipped deactivation step.
  action: Would remove 1 permission set assignments.
    · Service_Console (Service Console)
  action: Would remove 1 queue memberships.
    · Support_Cases (Support Cases)

Processed 1 user: 1 changed, 0 unchanged, 0 failed.

Maya Chen <maya-username> · <id>
  matched Username = <maya-username> · was active
  skipped: Skipped 1 profile-owned permission set assignments.
  action: Wrote snapshot.
  action: Froze.
  action: Removed 3 permission set assignments.
    · Data_Export (Data Export)
    · Sales_Console (Sales Console)
    · Service_Console (Service Console)
  action: Removed 1 public group memberships.
    · Sales_Team (Sales Team)
  action: Removed 1 queue memberships.
    · Support_Cases (Support Cases)
  action: Deactivated.

Processed 1 user: 1 changed, 0 unchanged, 0 failed.

Maya Chen <maya-username> · <id>
  matched Username = <maya-username> · was frozen
  snapshot: Maya Chen <maya-username>  (Username = <maya-username>)
  org:      Maya Chen <maya-username>  <id>
  profile: BB Seasonal → BB Seasonal  (reported, not applied)
  action: Would activate.
  action: Would unfreeze.
  action: Would assign 3 permission sets.
    · Data_Export
    · Sales_Console
    · Service_Console
  action: Would add 1 public group memberships.
    · Sales_Team
  action: Would add 1 queue memberships.
    · Support_Cases
```

What to look for: removing `Support` leaves `Reports_Viewer` alone when
`SalesRep` also grants it, offboarding saves a snapshot before removing access,
and restore previews adding those assignments back. The first and last commands
only preview. Run the restore again with `--no-prompt` in place of `--dry-run` to
bring Maya back before you go on.

---

## 6. CheckR — No Beans on Credit

Install the optional CheckR layer. Alex Kim comes from the Warden layer, so add
both to follow the whole story:

```sh
npm run demo -- --org <org> --with warden,checkr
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
sfd query "SELECT Name, Type, Owner.Name FROM Account WHERE Demo_Key__c IN ('bb-acct-daily-grind', 'bb-acct-copper-kettle', 'bb-acct-harbor-roasters', 'bb-acct-morning-ritual') ORDER BY Name" --csv -o <org>
sfd query "SELECT CKR_ChecklistTemplate__r.Name, CKR_VersionNumber__c, CKR_Status__c, CKR_CompletionAccessMode__c FROM CKR_ChecklistTemplateVersion__c" --csv -o <org>
```

```text
Name,Type,Owner.Name
Copper Kettle Coffee,Customer - Direct,Alex Kim
Daily Grind Café Group,Prospect,Alex Kim
Harbor Roasters,Customer - Direct,Alex Kim
Morning Ritual Cafés,Prospect,Alex Kim

CKR_ChecklistTemplate__r.Name,CKR_VersionNumber__c,CKR_Status__c,CKR_CompletionAccessMode__c
Wholesale Buyer Onboarding,1,Published,CustomPermission
```

Copper Kettle and Harbor Roasters are already customers. CheckR does not gate new
records, so setup could create them that way.

Now sign in as each person. Go to **Setup > Users** and choose **Login** beside
their name. If the link is missing, see
[Signing in as a demo user](builder.md#signing-in-as-a-demo-user).

1. As `Alex Kim`, open the **CheckR** app, then `Daily Grind Café Group`. The
   checklist shows 0 of 3 done and says "You do not have permission to update
   checklist items for this checklist."
2. Still as Alex, edit the account and change **Type** from `Prospect` to
   `Customer - Direct`. The save is blocked: "Credit vetting must be complete
   before Daily Grind becomes a customer."
3. As `Priya Shah`, open the same account and tick the three items. Priya can do
   this because of `BB_Credit_Officer`.
4. As Alex again, make the same edit. This time it saves.

What to look for: the gate looks at the checklist, not at who is saving. Alex
never gets permission to vet credit, and Priya never touches **Type**.

To run it again, use `--reset --with warden,checkr`. CheckR keeps checklist history
append-only, so reset gives you its maintenance permission set for that one
deletion and then takes it away.

---

## 7. aloop — The Overnight Roast

The repo includes a completed work item in
`work-items/skip-paused-subscriptions.md` and `loop.config.mjs`. You can run
the Apex test suite directly against your demo org:

```sh
sfd test -n GiftSubscriptionRenewalServiceTest -o <org>
```

```text
Tests Passed on bb-roastery: 2 ran, 2 passed, 0 failed in 795 ms
```

What to look for: `GiftSubscriptionRenewalService` skips subscriptions whose
`Paused_Until__c` is after `onDate` and renews those ending on or before
`onDate`, as well as blank pauses.
