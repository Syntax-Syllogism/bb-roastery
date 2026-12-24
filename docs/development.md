# Development

How to check, test, and change this repo without an org.

## Offline checks

`npm run demo:check` runs `scripts/check.mjs`. It reads only files in the repo:

- Core data: exactly 5 accounts with the expected industries, about 60
  subscriptions (55 to 65) covering every status, and `GS-01482` on Harbor
  Roasters at 54 with status Expired.
- `--with warden` data: 40 accounts with `bb-wdn-` keys, and personas for
  Support and SalesRep.
- Every email address ends in `.example`.
- No private paths or internal references: no home-directory paths, no
  references to local run inputs, and no references to private tooling.
- `docs/tour.md` still contains the story references the checks expect.

`npm test` runs `node --test test/*.test.mjs`. `test/demo.test.mjs` covers
argument parsing, the org safety gate (including a refused production org with
no deploy or write), `--create` with an existing alias, username suffixing,
deterministic seed payloads, `--reset` limited to `bb-` keys, warden license
shortfalls, and the CheckR package install. It uses a fake `sf` on `PATH`, so no
org is needed.

Run both before you commit:

```sh
npm run demo:check
npm test
```

## CI

`.github/workflows/demo-check.yml` runs on pushes to `main` and on pull requests.
It uses Node 22 and runs `npm run demo:check` and `npm test`. CI never creates or
touches an org.

## Changing metadata or data

- Edit the source under `force-app/`, `layers/`, or `data/`. Do not edit deployed
  copies elsewhere.
- Keep `Demo_Key__c` values in the `bb-` (core) or `bb-wdn-` (warden) namespace so
  that `--reset` can find them.
- If you change a count, status, or GS-01482 detail, update `scripts/check.mjs`,
  `scripts/lib/verify.mjs`, and the matching text in the README and
  `docs/tour.md` together.
- Leave `GiftSubscriptionRenewalService` alone unless the work item asks for a
  change to it. The planted bug in
  `Gift_Subscription_Defaults` stays on `main` because the tour depends on it.

## Public repo hygiene

The repo is public and has no private mirror, so every commit is public. Before
you commit:

- Use `.example` domains for every email address.
- Do not add absolute home-directory paths, private repository names, or
  references to private tooling. Use repo-relative paths.
- Do not commit `.loop/` content. It is gitignored.

`npm run demo:check` catches some of these, but it is not a full scan. Check the
diff yourself.

## Work items and aloop

Larger changes start as a work item in `work-items/`. The README's
"Working with aloop" section describes how an aloop run uses the item and the
gate in `loop.config.mjs`. Documentation changes made during a run go in a
`docs:` commit.
