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
