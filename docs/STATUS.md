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
  not a draft, and the whole gate (`gate (1/6)` … `gate (6/6)`) in the merge queue. `main` is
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
- **Issues**: open the files of [`docs/backlog/issues/`](backlog/issues/) as GitHub issues (title =
  first line), with labels for kind and priority; then delete the folder.
- **Skills**: adapt `issue-tracking`, `merge-request`, `parallel-sessions`, `parallel-milestones`
  and `.claude/commands/` from `scripts/gitlab/*` and GitLab merge requests to `gh` and pull
  requests. Replace or retire `scripts/gitlab/` and the tests that pin it, and the
  `.gitlab-ci.yml`-reading parts of the gate definition test, once GitHub Actions is the only CI.
- Add the repository settings a public project needs: branch protection on `main` (CI required),
  Dependabot or Renovate, private vulnerability reporting (see [`SECURITY.md`](../SECURITY.md)).

### 2. Fix what was found

[`docs/journeys/FINDINGS.md`](journeys/FINDINGS.md) has 652 findings; its last section,
**Order of work**, groups them into 48 steps, each meant as one branch. Start with step 1 (queue
job ids: three background jobs can never be queued, and later repairs depend on them), then sign-in
proofs and lockouts, sessions, holds, refunds and payments. Open one GitHub issue per step, with
its findings as a checklist, before the first branch.

The four the admin panel will meet first: an operator cannot cancel an order; a panel export can
never be collected; file scans and link checks are never queued; a counted unit is sold as one.

### 3. Then

- **1.0.0 final** (the backlog issues still say 2.0.0 final, from the private line): production readiness,
  real-world verification (real payment gateway, SMS, push, SMTP, bots, load) and panel endpoints
  (D6 claim reasons and flow, D7 small holes, D14 locale overrides are not built).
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
