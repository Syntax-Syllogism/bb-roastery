# AGENTS.md

Orientation for coding agents working in this repo. Keep this file short; the
details live in the docs below.

## What this repo is

A public Salesforce DX project for the fictional "Brewtiful Beans" demo org.
`npm run demo` deploys metadata, seeds data, and verifies an org. Node 22+,
ES modules, no runtime npm dependencies.

## Where to look

| Need | Read |
| --- | --- |
| Setup, quick start, layers, safety summary | [README.md](README.md) |
| How the builder works: commands, safety gate, layers, reset, verify | [docs/builder.md](docs/builder.md) |
| Offline checks, tests, CI, repo hygiene, work items | [docs/development.md](docs/development.md) |
| Step-by-step walkthrough of the published posts | [docs/tour.md](docs/tour.md) |
| Work items for aloop runs | [work-items/](work-items/) |

## Commands

- `npm run demo:check`: offline data and content checks (no org needed).
- `npm test`: unit tests for the builder scripts (no org needed).
- `npm run demo -- --org <alias> [--create] [--reset] [--with warden,checkr] [--yes]`:
  builds an org. Never run this against an org you have not been asked to use.

## Hard rules

- **Never use the default org.** `--org <alias>` is required. Only scratch orgs
  and Developer Edition orgs are allowed, with no override flag.
- **Unattended runs stay out of orgs, with one exception.** In an aloop run that
  a person started, the agent may run the gate commands from `loop.config.mjs`
  against the scratch org named there, and may run a single test class in that
  org. It never creates, resets or deletes an org, and never uses another one.
  Every other live org step needs the owner's approval.
- **Public repo.** Every commit is public. Do not commit private paths, private
  repository names, internal tool references, `.loop/` content, or real email
  addresses. Demo emails use `.example` domains only.
- **Keep the planted bug.** The `Gift_Subscription_Defaults` flow has an
  intentional bug that the tour depends on. Do not fix it on `main`.
- **Leave `GiftSubscriptionRenewalService` alone** unless the work item asks for
  a change to it.
- **Docs.** When behaviour changes, update the matching file in `docs/` and
  the README summary in the same change.
