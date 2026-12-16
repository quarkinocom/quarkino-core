## What this is

The engineering breakdowns for the last ten milestones in the tracker — **M39 through M48**. Every
milestone in `taxonomy.json` now has one except M31/M32 (the admin panel, deliberately deferred) and
the Backlog bucket.

**172 tasks and 102 candidate ideas**, registered as issues **#253–#526**. The five product-scope
issues per milestone are untouched; this is the engineering cut beneath them, numbered
`T<x>.<n><letter>` so each task maps to the product task it expands.

| Milestone                             | Tasks | Ideas | Issues    |
| ------------------------------------- | ----- | ----- | --------- |
| M39 Order Desk & Manual Orders        | 24    | 12    | #253–#288 |
| M40 Returns, Claims & Legal Invoicing | 21    | 10    | #289–#319 |
| M41 Notification Channels & Reminders | 21    | 10    | #320–#350 |
| M42 Import / Export Engine            | 19    | 10    | #351–#379 |
| M43 Reporting & Analytics Engine      | 18    | 10    | #380–#407 |
| M44 Content Engagement & Statistics   | 18    | 10    | #408–#435 |
| M45 Content Automation & AI           | 15    | 10    | #436–#460 |
| M46 Page Composition & Layout         | 12    | 10    | #461–#482 |
| M47 Links, Redirects & Abuse Control  | 13    | 10    | #483–#505 |
| M48 Memberships & Gated Content       | 11    | 10    | #506–#526 |

## Method

Identical for all ten, and deliberately so. Read the product-scope issues; **inspect the real code**
the milestone touches — services, repositories, schema, routes — so that every "current state" names
a file and a function rather than a guess; study the matching Quark modules; then cut tasks that are
independently testable and ordered strictly by dependency.

Every task parses through `parse-breakdown.mjs` with zero lint warnings, carries personas, an effort
and its dependencies, and has acceptance criteria written to be binary.

## Five Quark findings that changed a design

The precedent study was not a formality. These five altered the plan rather than confirming it.

1. **M41 — `<Company>SMSPatternedDriver`.** Pattern-approved SMS sends a provider-side `pattern_code`
   read **per locale** plus ordered variables, and **no body at all**. Issue #79 designed SMS as
   "plain text with a length budget", which cannot express that. `T41.1c` now declares the render
   contract per channel kind and permits a non-text one, and `T41.0a` gates the milestone on which
   SMS provider is actually wanted — because the answer decides the pipeline, not the schedule.

2. **M43 — two reporters in six years.** `Modules/Reporter` is a complete framework: a reporter
   contract with slug, permission, validator, calendar, params, run and cache, backed by a caching
   table and a relations table. Across all 57 modules, **two** reporters were ever written. The same
   codebase has exporters in **seven** modules. The abstraction was never the hard part — so
   `T43.2`'s six reports are the deliverable and `T43.1`'s engine is only the means.

3. **M42 — an import with no preview.** `ImporterAbstract::array()` loops the rows and writes each
   one immediately; there is no dry run, no transaction and no failure policy, so an operator learns
   what a file does by running it against production. Worse, a row the operator may not touch is
   skipped inside the loop with **no else branch** — incrementing neither the saved nor the failed
   counter, and reporting a successful import that did less than it said. That is issue #86 AC9's
   exact scenario, and it now has a named counter-test.

4. **M39 — two gaps in our own scope.** Recording a payment that arrived by transfer or in cash
   (`T39.5c`) and **partial payment** against a deposit (`T39.5d`) are both absent from issue #70 and
   both required to close a relationship sale. `Order` carries `totalCents` and a four-value
   `PaymentStatus` and **no paid amount at all**.

5. **M45 — ten hardcoded copy methods.** `PostReplicationService::fillFeaturesData` delegates to a
   private method per feature. Adding a feature without adding a method silently drops it from every
   duplicate, with no error and no failing test. `T45.1b` puts copy behaviour on the M35 field
   registry with a boot-time guard, which is why M35 T35.1 became an entry criterion rather than a
   preference.

## A pattern rather than a slip

`Modules/Rate`'s `rates` table and `Modules/Forwarder`'s `forwarder_logs` **both** store `ip`, `os`,
`browser` and `user_agent` on every row. Two tables with the identical payload is a habit, not an
oversight. Refused explicitly in both M44 and M47, with the absence asserted rather than assumed.

## Eight owner gates

Each is shaped so the answer changes the **design**, not the schedule. Nothing beneath them should
be started first.

| Gate     | Question                                                                  | Why it cannot wait                                    |
| -------- | ------------------------------------------------------------------------- | ----------------------------------------------------- |
| `T39.0a` | Pricing authority — may an operator set any price, or only within bounds? | All of T39.3 is unspecifiable without it              |
| `T39.5d` | Partial payment / deposits                                                | Redefines `PaymentStatus` for every consumer          |
| `T40.0a` | Mandatory fiscal fields per jurisdiction                                  | Every field here is stored **immutably**              |
| `T41.0a` | Which channels, and patterned or free-text SMS                            | Decides the render pipeline                           |
| `T43.0a` | Calendar and period boundary                                              | The calendar sits **in the cache key**                |
| `T44.0a` | Which engagement surfaces suit this storefront                            | A public dislike button is a brand decision           |
| `T45.0a` | Provider, cost ceiling, may machine output publish                        | Sending content out is a data-processing decision     |
| `T48.0a` | Is membership a real direction, and how is it billed                      | The one milestone that could be built on a hypothesis |

`T43.0a` is the most time-sensitive: the calendar belongs in the cache key, and adding it later
invalidates every cached result and moves every stored period boundary.

## Also in this branch

Three items that lived **only** in `tools/project-mcp/knowledge/99-notes.md` are now issues:

- **#527** — `QUARKINO-CORE-PRODUCT-OVERVIEW.md` describes M33–M48 capabilities in the present
  tense. It is merged, and it is the natural document to hand someone who asks what the product is.
- **#528** — `prisma/seed/*` carries roughly 30 type errors that the src-only `typecheck` gate never
  compiles. It is the code every new white-label instance runs first.
- **#529** — SPIKE: whether quarkino-core needs its own stage environment. The existing stage box
  belongs to the client's repository and is permanently separate.

## Verification

- `npm run typecheck` · `npm run lint` · `npm run format:check` — all green.
- All 172 tasks parse through `scripts/gitlab/parse-breakdown.mjs` with **zero** lint warnings.
- `node scripts/gitlab/build-index.mjs` regenerated `docs/ISSUES.md` — 526 issues, 20 milestones.
- Documentation only: **no source file, schema or migration is touched by this branch.**

## What to watch

Nothing here is approved to build. Every breakdown carries `Status: awaiting owner approval` and
every task issue sits at `status::backlog`, which the issue-tracking rules say may not be coded from.
The eight gates above are the first thing that needs answers.
