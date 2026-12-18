# Where the work stands

The state of the project when it moved to GitHub (December 2026), and the order of what comes next.
Keep this file current: it is the first thing a new contributor or agent reads after
[`AGENTS.md`](../AGENTS.md).

## Released

- **No public release yet.** The public version line starts at **1.0.0**: the first GitHub release
  is `1.0.0-rc.1`, published to `ghcr.io/quarkinocom/quarkino-core` (Docker Hub as a mirror), and
  `main` releases candidates until the maintainer cuts the stable `1.0.0`
  ([`releasing.md`](releasing.md)).
- Before the move, a private pre-release line reached `2.0.0-rc.6` (2026-12-01) on the previous
  tracker. No instance outside it runs that line; its numbers are history, and nothing upgrades
  from it.
- This repository starts from a single commit. The earlier history (about 3 500 commits, 1 500
  issues) stays in the private tracker; `docs/milestones/`, `docs/mr/` and `docs/ISSUES.md` keep its
  readable record.

## What exists

- 895 operations, all in OpenAPI, all told in [`docs/journeys/`](journeys/README.md).
- A kernel and modules (content, commerce, payments, wallet, engagement, chat bots), English and
  Persian, multi-tenant by organisation, white-label settings per instance.
- The gate: 20 commands (`npm run gate -- --list`), about 15 000 tests against PostgreSQL and Redis.
- The admin panel's contract: [`docs/admin-panel/`](admin-panel/README.md). The panel itself is a
  separate application and will join this organisation on GitHub.

## Next, in order

### 1. Move the tooling to GitHub

- **CI**: `.github/workflows/ci.yml` runs the static checks (`checks`) on every pull request that is
  not a draft, and the whole gate (`gate`, six shards) in the merge queue. `main` is
  protected by a ruleset: changes land through a pull request and the merge queue, with every check
  green.
- **Release**: ported, not yet run. `.github/workflows/release.yml` (run by hand) uses
  `@semantic-release/github`, builds the image once, tests install / upgrade / rollback on it,
  publishes it to GHCR and, when its secrets exist, Docker Hub, and signs it keyless with GitHub's
  OIDC ([`releasing.md`](releasing.md), [`supply-chain.md`](supply-chain.md)). Left: create the
  `stable` branch and the optional Docker Hub secrets, run the first release (`1.0.0-rc.1`; upgrade
  and rollback are skipped, there is nothing older), make the GHCR package public, and watch the
  second release's upgrade test (`release-policy.json` lets a candidate upgrade to the next until
  the stable `1.0.0` raises `minUpgradeFrom` to `1.0.0`). `edge` (`main`'s head) is not published on GitHub yet.
- **Issues**: done (December 2026). The files of [`docs/backlog/issues/`](backlog/issues/) were checked
  against the code and folded into three GitHub issues: release work (#19), the admin panel (#20)
  and the parked rest (#21). Keep the folder: those issues link into it.
- **Skills**: adapt `issue-tracking`, `merge-request`, `parallel-sessions`, `parallel-milestones`
  and `.claude/commands/` from `scripts/gitlab/*` and GitLab merge requests to `gh` and pull
  requests. Replace or retire `scripts/gitlab/` and the tests that pin it, and the
  `.gitlab-ci.yml`-reading parts of the gate definition test, once GitHub Actions is the only CI.
- Add the repository settings a public project needs: branch protection on `main` (CI required),
  Dependabot or Renovate, private vulnerability reporting (see [`SECURITY.md`](../SECURITY.md)).

### 2. Fix what was found

The pinned issue **#22** is the order of work; follow it, and keep it and the category issues
current. In December 2026 every one of the 652 findings of
[`docs/journeys/FINDINGS.md`](journeys/FINDINGS.md) was checked again against the code, S4 and S5
for the first time: 608 valid, 24 partly valid, 15 deliberate, 2 unsure, 3 wrong, none already
fixed. They are grouped into 16 category issues (#3 to #18), each a checklist with the finding's
severity, size, the file to start from and what done looks like. Deliberate and unsure ones wait
for the maintainer's decision in #22; the wrong ones are listed there and dropped.

- **Round 1**, before `1.0.0-rc.2`: the S1 to S3 items of every category, in #22's order. Queue job
  ids first (F-196 to F-198 in #3: three background jobs can never be queued), then sign-in, roles,
  privacy, data tools, holds before the order desk, payments before wallets, the audit trail last.
  The rc.2 part of #19 (slimmer image, error reporting, contract migrations, tooling on GitHub)
  runs alongside.
- **Round 2**, before `1.0.0`: S4 and S5, the stale scenario documents (#18), the admin panel (#20),
  and the rest of #19 (performance budgets, real-world verification).
- One branch and one pull request per category, or per part of a large one; tick the items on the
  issue as they merge, close the issue when its list is done.

**Progress (2026-12-18).**

- Merged: queue job ids (#24, F-196 to F-198); abuse blocks (#25, F-001, F-002); the sign-in lock
  and ledger (#26); session chains (#27); second factors and Google (#28); the admin's own email in
  two phases (#30, F-004); abuse thresholds that can trip (#31, F-260); ranks on grants, members
  and organisations (#29, F-025 to F-033); change history restore and reach (#33, F-035 to F-038);
  a pull request runs its impacted tests (#34); personal data (#35, #36: 25 items of #6);
  withheld fields in entry reads (#39, F-047 to F-051); reach checks (#41, F-233, F-073, F-084,
  F-034); granting what no role holds by default (#40, F-232); reports (#42, F-080 to F-082,
  F-255, F-256).
- #4 and #5: every S1 to S3 item is merged; their S4 and S5 items wait for round 2.
- #6: every S1 to S3 item is merged except F-061 and F-065 (#38, held for the maintainer's label
  decision) and F-066 (a decision: keep #1126 or hide operator-only fields from `/me/profile`).
- #7, open: imports (#43, nine items), bulk results and sale-rules audit (#44, F-083, F-043),
  export schedules and collecting a panel export (#45, F-247 to F-249). Its audit-trail items
  (F-024, F-039, F-040) come last of all code work.
- #8: holds first (F-090, F-091, F-124 in one pull request, then F-093, F-092, F-214, which touch
  the same functions in that order; F-094, F-095, F-215 are independent). The second lane has
  F-149, F-150, F-216, F-218, F-219.
- Two lanes work at once, each in its own checkout with its own database and Redis ports. Two pull
  requests that each add a route both raise the same pins (`test/contract/boot-cost.test.ts`, the
  inventory counts): git merges the identical edits cleanly and the sum is wrong, so the second
  one merges `main` after the first lands, regenerates and sets the pins before it is enqueued.
- How a pull request lands: `checks` green, then enqueue (`gh api graphql` with
  `enqueuePullRequest`, the id from `gh pr view N --json id`). The queue runs the whole gate in six
  shards (about 18 minutes) and batches up to five pull requests. Before enqueueing, merge `main`
  into the branch (never rebase a pushed branch), regenerate the generated documents
  (`gen:inventory`, `gen:bundles`, `gen:collection`, `gen:extension-points`, `gen:modules`,
  `gen:error-keys`) and run `npx tsx scripts/gate/run.ts --group generators`: a stale generated
  file fails the queue after 18 minutes, not the pull request's own check.
- Each pull request's `tests` job (not required) runs the tests its change reaches, in three
  shards, so locally only the new tests and the `static` and `generators` groups need to run.
- Two sections added at the same place in `docs/api-versioning.md` by two pull requests make the
  second one conflict in the queue: add a new section where no other open pull request adds one.
- Behaviour changes are recorded in `docs/api-versioning.md`. By the maintainer's decision the
  `breaking-change` label and marker are not used before 1.0.0: the next release stays on the
  1.0.0 line.

The four the admin panel will meet first: an operator cannot cancel an order (F-199); a panel
export can never be collected; file scans and link checks are never queued (F-196 to F-198); a
counted unit is sold as one (F-092).

### 3. Then

- **1.0.0 final** (the backlog issues still say 2.0.0 final, from the private line): round 2 of #22,
  with the release work of #19 and the panel endpoints of #20.
- **Node.js 26** for the minor after 1.0 (backlog issue 1459, which says 2.1: the private line's number).
- **Later, by product decision**: 64-bit money columns, a workflow engine, core packaging, a second
  Iranian gateway, an MCP server, an external security audit.
- The `IDEA-*` files in the backlog are ideas that were triaged and parked; do not reopen without a
  reason.

## Housekeeping notes

- The neutrality guard's names are stored as digests, so the guard can run in public without
  naming anybody. Add a name with the helper the policy file describes.
- Persian is the maintainer's working language; the repository, its issues and its pull requests
  are in English.
