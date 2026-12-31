# Where the work stands

The state of the project when it moved to GitHub (December 2026), and the order of what comes next.
Keep this file current: it is the first thing a new contributor or agent reads after
[`AGENTS.md`](../AGENTS.md).

## Released

- **`v1.0.0-rc.1` to `-rc.7`**, published to `ghcr.io/quarkinocom/quarkino-core`. `main` releases
  candidates until the maintainer cuts the stable `1.0.0` ([`releasing.md`](releasing.md)). Each one passed
  install, upgrade and rollback from the one before it on the release's own runners.
- Before the move to GitHub, a private pre-release line reached `2.0.0-rc.6`. No instance outside it
  runs that line, and nothing upgrades from it. This repository starts from a single commit;
  `docs/milestones/`, `docs/mr/` and `docs/backlog/` keep the readable record of what came before.

## What exists

- About 1,090 operations, all in OpenAPI, all told in [`docs/journeys/`](journeys/README.md).
- A kernel and modules (content, commerce, payments, wallet, engagement, chat bots, helpdesk), English
  and Persian, multi-tenant by organisation, white-label settings per instance.
- The gate (`npm run gate -- --list`), run in full on every change that reaches `main`.
- The admin panel's contract: [`docs/admin-panel/`](admin-panel/README.md). The panel is a separate
  application, `quarkinocom/quarkino-panel`; what it finds missing is opened as issues here.

## What `1.0.0-rc.3` brought (written 2026-12-25)

- **Helpdesk** (D-011, epics #181 to #183, design in [`proposals/helpdesk/`](proposals/helpdesk/README.md)):
  departments, tickets, routing, canned replies, guests' tickets by link (#185 to #313), and live chat with
  its public widget, chat routing, transfer, bans and signed site identity (#325, #330). The demo runs it
  (#328). The later phases are in #342.
- **Each organisation on its own.** An operator of one organisation sees only the people who dealt with
  it (`/admin/people`, #306), its own payments, and its own answer to a shared setting; what the instance
  shares is read only there (#318), and the menu says so (`readOnly`, #323). Work done in the background
  uses a person's rights in the job's organisation, never those at the root (#321).
- **What a shop front needs** (#246 to #324): gift packaging, saved lines, basket suggestions, orders
  found by phone, refunds on the customer's order, collections, sitemap, required fields in the spec.
- **Languages** (ADR D-012): an operator changes any of the core's sentences; labels, refusals and an
  order's history come in the reader's language (#320). The Persian words are decided in
  [`persian-glossary.md`](persian-glossary.md).
- **The five S1 issues** (#249 to #253) are closed.

## What `1.0.0-rc.4` brought (written 2026-12-26)

- **Round 1 of the roadmap**: money (#254 to #257, #268, #337, #338), access (#205, #266, #267, #269 to #271,
  #301, #302, #310) and privacy (#258, #262 to #265, #331, #336, #339).
- **Buying with a phone alone** (#68, #69): an account made by a one-time code needs only a delivery address,
  and `Order.email` may be null. Texts about an order are off until an operator turns them on.
- **What the panel's design found** (#348, #349), **the small findings** (#341, #190), stopping an import (#274).

## What `1.0.0-rc.5` brought (written 2026-12-30)

- **Round 2 of the roadmap**, what the panel and the desk meet: #210, #212, #260, #296 (export and views), #304,
  #329, #333, #340, #352, and what the panel's design found on rc.4 (#358).
- **Round 3, speed**: the product list (#334), a stored search text (#297), and a limit on how long a statement,
  a lock and an open transaction may last (#292).
- **For the first shop**: the category filter (#64), best-selling and popular sorts (#65), a map pin and a second
  phone on an address (#66), and what is paid and owed after an order is edited (#79).
- **Most of the findings of #356**, and #346.

## What `1.0.0-rc.6` brought (written 2026-12-30)

- **An order's money, to the end** (#79): the balance of an order edited after it was paid is paid online; a refund
  goes back charge by charge; what was paid above the total is given back, by the gateway or by a person; an invoiced
  order refuses a change of its amount, and an invoice has a number only once it is issued.
- **The Iranian gateways**: an attempt ends only where the gateway spoke of the money. A rate limit, a fault or an
  unknown answer leaves it to the re-check.
- **What the panel's design found on rc.5** (#362), all 52: sentences without the names of parameters, one Persian
  word for each thing (a test holds both), and the names a screen needs in its answers.
- **For a shop front**: pictures, addresses and options on a cart's lines, city names in the reader's language, saved
  entries by type, and the events of #295. A customer's ninth purchase from a wallet is no longer refused.
- **The rest of #356**: an SVG is written again from an allowlist (`quarkino media clean-svg` for the stored ones),
  a sitemap and robots per organisation, overdue invoices are told, and a person's file is not sent off the record.
- **The document** has 169 named schemas (#20), and the previous tracker's pipeline and scripts are gone (#19).

## What `1.0.0-rc.7` brought (written 2026-12-30)

- **An order's number is eight random digits** for every install (`order_number_format`; the old form stays a choice).
- **What two installs and a shop front found on rc.6** (#364): two first requests for a cart at once, why a top-up
  failed, the product in the back-in-stock notice, the page in a review's event, saved entries counted by type.
- **No English word of a registry reaches the panel** (#20): the filters of reports, exports and widgets are labelled.
- The empty table `google_identities` is dropped (#19).

## What `1.0.0-rc.8` brought (written 2026-12-31)

What the panel's build found on rc.7 (#366, #367, #368 and its last list):

- **An ordinary OpenAI-style key works** for translation, suggestions and image descriptions (`openai_compatible`: an
  address, a model, a key), and `POST /admin/automation/providers/{id}/verify` tries an account. **Never tried against a
  real vendor**: that is the first thing to do on a stage.
- **Every operation that is the instance's says so** (`x-instance-only`), held to the real answers by a test.
- The entry search looks in every language, the stocktakes have a menu item, and order amounts go up to what their
  columns hold.
- Labels in the reader's language where the panel still met a key or an English word.
- **Pictures**: every public answer gives each size with its address, and that address is versioned, so browsers and a
  CDN keep it for a year. Pictures have a request limit of their own (1500 a minute for each address).
- An order's page reads back the consent an operator recorded when finalising it.

Left, on purpose: an export job's `targetId` (nothing in the code is one), and some 38 operations that may answer a 404
they do not declare.

## What `1.0.0-rc.9` brought (written 2026-12-31)

- **Seven sizes of a public picture as shipped** (200, 400, 600, 800, 1200, 1600 and the full width), WebP at 75, and
  a `quality` of its own for each size of an upload policy. Pictures already there need a rebuild, which now works on
  four at once.
- What the panel found on rc.8: a broadcast's audience and the roles one may give in the reader's language, one
  record's history as a file, Persian digits in a tile's comparison, and a picture's 404 that another origin can read.

## On `main` after `1.0.0-rc.9`, for the next candidate

- **The panel is built and runs on rc.9.** Its menu gets the AI providers (`system.assistant`).
- A rebuild of pictures works on no more at once than the worker has processors.
- **The panel's search box finds the shop itself**: settings, the fields of its single pages, and the menu by what people
  call things. An assistant in the panel (#375) comes after 1.0.0.
- A storefront is told when a picture changes (`kernel.asset.changed`) and when a rebuild is over
  (`kernel.assets.rebuilt`). A subscription has to name them.

The panel's designer and then its builder work from what changed: `npm run changes -- --since <tag> --to
<tag>` lists it by screen.

## Next: `1.0.0`

The pinned roadmap, **#22**, holds the order of work and every open issue. What is left is what the panel's
build finds and the verification with real accounts, which the first real shop will do. An organisation's import of its
customers (#296) comes after 1.0.0. What the maintainer has to decide is listed there too.

- **Findings:** the rows of [`FINDINGS.md`](journeys/FINDINGS.md) are the first reading and are not updated.
  What is fixed or open today is marked in the journeys (`**Fixed (F-n):**`, `**Found (F-n):**`).
- **Speed:** compared with the release before on GitHub, never on a workstation: `gh workflow run perf.yml`. A run that
  is green in four minutes compared nothing: read its `summary.md`.
- **Payment gateways:** fourteen Iranian gateways, none tried against a live terminal yet (#19).

**Do not start** the product issues #64 to #80 until the maintainer says so (roadmap #80); #64, #65, #66,
#68, #69 and #79 were approved and are done.

## Decisions that are easy to undo by mistake

- **No `breaking-change` label or marker before 1.0.0**: a change of shape or meaning is a section of
  [`api-versioning.md`](api-versioning.md).
- Migrated users sign in by mobile and one-time code, keeping no old password (#67).
- A late payment for a piece that is gone leaves the order paid, with a `stock_unavailable_at_sale` event.
- Switching marketing on for somebody who never consented starts the double opt-in (F-240).
- One setting, `term_path_pattern`, is the path of a term's page for the sitemap and for search (F-625).
- A guest's order is claimed by the basket that placed it or by a proven address, and a claim by address
  alone never opens the buyer to an operator (#306).

## How a pull request lands

- `checks` green, then enqueue (`gh api graphql`, `enqueuePullRequest`, the id from
  `gh pr view N --json id`). The queue runs the whole gate in six shards, about 15 to 20 minutes.
- **Before a push**, locally: typecheck, the touched test files, `deps:check`, `db:check`, and every
  generator check, with `gen:bundles` and `gen:surface` written last. A branch that adds a route or an admin
  list also runs `test/endpoint/_meta`, `test/endpoint/_conformance` and
  `test/integration/demo-instance.test.ts`. `npm run format:check` is a local step: CI does not run it.
- The whole suite is CI's. For a wide change, run it once by hand:
  `gh workflow run ci.yml --ref <branch>`.
- **Several branches at once:** the next one merges the head of the one ahead of it, and is enqueued only
  after that one is in `main`. Merge `main` once more if GitHub calls it conflicting while a local merge is
  clean (two merge bases). Issues named by a pull request that arrives inside another are closed by hand.
- **Migration stamps** are agreed in landing order. A migration that is in `main` keeps its name for ever,
  released or not. A new one owes `npm run db:lock`.
- Every change of an endpoint updates its journey, and its screen in `docs/admin-panel/`, in the same pull
  request.
- A mock of `notifications/providers/registry.js` spreads `importOriginal()`: a missing export is swallowed
  by `notify()` and shows as a notice that was never recorded.

## Housekeeping notes

- The neutrality guard's names are stored as digests, so the guard can run in public without
  naming anybody. Add a name with the helper the policy file describes.
- Persian is the maintainer's working language; the repository, its issues and its pull requests
  are in English.
