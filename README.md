# Brewtiful Beans Roastery

A small Salesforce DX project for Brewtiful Beans, a fictional coffee roaster.
It holds the gift-subscription renewal code: the `Gift_Subscription__c` object,
`GiftSubscriptionRenewalService` and its test, and the `Gift_Subscriptions`
permission set.

## Working on it

```sh
sfd deploy -d force-app -o bb-roastery
sfd test -n GiftSubscriptionRenewalServiceTest -o bb-roastery
```

Changes go through [aloop](https://github.com/Syntax-Syllogism/aloop): write a
work item in `work-items/`, then

```sh
aloop --task-file work-items/<item>.md --name <item> --preset work-item
```

The gate in `loop.config.mjs` deploys to the `bb-roastery` scratch org and
runs the Apex tests there.
