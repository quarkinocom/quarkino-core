# Where the work stands

The state of the project when it moved to GitHub (December 2026), and the order of what comes next.
Keep this file current: it is the first thing a new contributor or agent reads after
[`AGENTS.md`](../AGENTS.md).

## Released

- **`v1.0.0-rc.1` and `v1.0.0-rc.2`**, published to `ghcr.io/quarkinocom/quarkino-core`. `main`
  releases candidates until the maintainer cuts the stable `1.0.0` ([`releasing.md`](releasing.md)).
  rc.2 (tag e1c4b1a9, 2026-12-23) passed install, upgrade and rollback from rc.1.
- Before the move to GitHub, a private pre-release line reached `2.0.0-rc.6`. No instance outside it
  runs that line, and nothing upgrades from it. This repository starts from a single commit;
  `docs/milestones/`, `docs/mr/` and `docs/ISSUES.md` keep the readable record of what came before.

## What exists

- About 1,080 operations, all in OpenAPI, all told in [`docs/journeys/`](journeys/README.md).
- A kernel and modules (content, commerce, payments, wallet, engagement, chat bots, helpdesk), English
  and Persian, multi-tenant by organisation, white-label settings per instance.
- The gate (`npm run gate -- --list`), run in full on every change that reaches `main`.
- The admin panel's contract: [`docs/admin-panel/`](admin-panel/README.md). The panel is a separate
  application, `quarkinocom/quarkino-panel`; what it finds missing is opened as issues here.

## Now: `1.0.0-rc.3` (written 2026-12-25)

Everything below is merged unless it says otherwise.

- **Helpdesk** (D-011, epics #181 to #183, design in [`proposals/helpdesk/`](proposals/helpdesk/README.md)):
  departments, tickets, routing, canned replies, guests' tickets by link (#185 to #313), and live chat with
  its public widget, chat routing, transfer, bans and signed site identity (#325, the last large piece).
  P4 to P8 stay unchecked on the epics.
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

**Left before the release, in order:**

1. #325 lands.
2. The performance records that are missing (`npm run perf:bench:all -- --only-missing`), with the basket,
   the product page and the basket's suggestions, on a quiet machine.
3. The maintainer starts the release workflow, or says to.

**After it:** the hand-over to the panel (what changed since rc.2, by screen), first to its designer and
then to its builder. It is made from `npm run changes -- --since v1.0.0-rc.2 --to <tag>`.

## Next: `1.0.0`

- **Marked "before 1.0.0":** an organisation's own export, saved views and import of its customers (#296),
  removing an organisation's last administrator by other writes (#301), handing out a role in an
  organisation (#302).
- **The findings left** ([`docs/journeys/FINDINGS.md`](journeys/FINDINGS.md), order of work on the pinned
  **#22**): #254 to #271, and what the maintainer has to decide there.
- **Release work** (#19): the performance budgets, real-world verification, the optional error-reporting
  hook (B7), retiring `scripts/gitlab/` and the tests that pin it.
- **Dependency updates:** the open Dependabot pull requests, together in one.
- **Payment gateways** (#157): 14 Iranian gateways, none tried against a live terminal yet.
- `docs/releases/1.0-surface-review.md` reviewed, and the panel's test pass.

**Do not start** the product issues #63 to #80 until the maintainer says so (roadmap #80).

**After 1.0.0:** #162 (deferred findings), #295 (webhooks for a campaign and a unit), #316 (per-seller
shipping rates, campaigns, groups and roles), #310 (rate limits by IPv6 /64), #297 (a stored search
text), 64-bit money columns, an external security audit. The `IDEA-*` files of the backlog are parked.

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
