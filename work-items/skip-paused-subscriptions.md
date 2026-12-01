---
status: DONE
project: bb-roastery
epic: Gift subscriptions
tags:
    - apex
    - renewals
---
# Skip paused subscriptions at renewal

## Summary

Renewals must skip subscriptions that are paused for the holidays.

## Problem

Customers can pause a gift subscription over the holidays. The pause is stored
in `Gift_Subscription__c.Paused_Until__c`. `GiftSubscriptionRenewalService`
ignores that field, so the nightly renewal still renews paused subscriptions
and charges for beans nobody asked for.

## Goals

- `GiftSubscriptionRenewalService.renew(onDate)` skips any subscription whose
  `Paused_Until__c` is after `onDate`.
- A subscription whose pause has ended (`Paused_Until__c` on or before
  `onDate`), or that was never paused (`Paused_Until__c` blank), renews as it
  does today.

## Non-Goals

- No new fields, UI or scheduling changes.
- Paused subscriptions keep their `Next_Renewal_Date__c`; do not move it.

## Initial Scope

- `force-app/main/default/classes/GiftSubscriptionRenewalService.cls`
- `force-app/main/default/classes/GiftSubscriptionRenewalServiceTest.cls`

## Clarifications Required

None.

## Implementation Notes

- Filter in the `dueForRenewal` query, so paused subscriptions are never
  loaded: `AND (Paused_Until__c = null OR Paused_Until__c <= :onDate)`.
- `renew` returns the number renewed, so skipped subscriptions are not counted.
- Keep `with sharing` and the user-mode query and DML.

## Testing Plan

Add test methods to `GiftSubscriptionRenewalServiceTest`:

- paused until after the renewal date: not renewed, dates unchanged;
- pause ending on the renewal date: renewed;
- pause ended before the renewal date: renewed;
- no pause: renewed (the existing test covers this);
- the count returned excludes paused subscriptions.

## Acceptance Criteria

- The gate passes: deploy to `bb-roastery` and `GiftSubscriptionRenewalServiceTest`.
- The cases in the Testing Plan are covered by tests.
- No change to existing behaviour for unpaused subscriptions.

## Code Review

- 2026-12-01 20:17 UTC — Review round 1 approved. The full cumulative `main...HEAD` diff was reviewed with a clean worktree and passing deterministic gate. Pause filtering matches the specified date boundary; tests cover ongoing, ending-today, ended, blank-pause, unchanged paused renewal dates, and returned count. No findings or task completion gaps.

## Changelog
- 2026-12-01 — Committed the renewal query filter and regression test in `66b9ece`. The test covers the returned count, both pause-end boundaries, and unchanged renewal dates for the skipped subscription. The existing test covers blank pauses. Deployment to `bb-roastery` succeeded (10/10 components), and the targeted class and local Apex suite each passed 2/2 tests. Ready for the loop review.
- 2026-12-01 — Merged as PR #1 (squash `7c86993`) after one review round.
