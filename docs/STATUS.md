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

- About 910 operations, all in OpenAPI, all told in [`docs/journeys/`](journeys/README.md).
- A kernel and modules (content, commerce, payments, wallet, engagement, chat bots), English and
  Persian, multi-tenant by organisation, white-label settings per instance.
- The gate: 22 commands (`npm run gate -- --list`), about 15 000 tests against PostgreSQL and Redis.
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
- **Skills**: done (#168): the skills and commands describe `gh`, pull requests and the merge
  queue. Still to do (#19, 1469 C7): retire `scripts/gitlab/`, `.gitlab*`, `docs/ISSUES.md` and the
  tests that pin them, and decide about a CHANGELOG.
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

**Progress (2026-12-18, evening: paused by the maintainer here; resume from this list).**

- Merged, #24 to #56: queue job ids (#24); sign-in, sessions and second factors (#25 to #28, #30,
  #31); ranks and history (#29, #33); personal data (#35, #36, #38); entry reads and reach checks
  (#39 to #41); reports, imports, bulk results, exports (#42 to #45, #47); holds and stock (#48,
  #50, #52, #56); catalogue (#49); order payments, settlement, claims and refunds (#51, #53, #54).
- **Done for round 1 (every S1 to S3 item merged):** #4, #5, #6 (closed), #8.
- **#7:** only the audit-trail items remain (F-024, F-039, F-040, S1). They come last of all code
  work, as #22 says.
- **#9:** #55 (the second lane, F-096 and what a return gives back) was in the queue at the pause.
  Left after it: whichever of F-096, F-097, F-098, F-101, F-195, F-207 #55 does not close. F-101
  touches `workflow/effects.ts`, and F-097 and F-098 touch `claim/effects.ts`.
- **Not started:** #3 (background jobs), #10 (order desk, after #9), #11 to #17. Then round 2.
- **Owner decisions (2026-12-18, recorded on #22):**
  - no `breaking-change` label or marker before 1.0.0 is released, because nothing is built on the
    core until then; CI's contract check accepts a breaking change on its own while no final
    release tag exists (#38);
  - F-066 keeps #1126;
  - a late payment for a piece that is gone leaves the order paid, with a
    `stock_unavailable_at_sale` event for an operator.
- **Pace:** about 20 findings an hour with two lanes. Round 1 is about one to one and a half
  working days from here, and 1.0.0 about three to four.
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
  `breaking-change` label and marker are not used before 1.0.0 is released (see "Before 1.0.0" in
  that file); from then on they are.
- An issue's checklist is edited by reading its body to a file and writing it back: write it back
  only if the read succeeded and the file is not empty, or a dropped connection empties the issue.

**2026-12-19.**

- **Node.js 26 and the latest dependencies, before 1.0.0** (#81, the maintainer's decision; it
  supersedes backlog issue 1459, which planned it for after 1.0). Every dependency is on its latest
  stable release except TypeScript 7 (typescript-eslint supports below 6.1) and Prisma 8 (release
  candidate only). Two breakages the upgrade brought, both fixed with it: web-push 4 has no default
  export (the API did not start under Node, while Vitest hid it;
  `test/unit/release/entry-graphs-load.test.ts` now loads the app and the worker in plain Node),
  and Prisma 7.10 names a partial unique index without its columns (a duplicate variant answered
  500; `isUniqueViolationOn` callers match the index name first). `vendor/` (the invoice
  renderer) comes from `node scripts/vendor/renderer.mjs`; without it the renderer's tests fail.
- **Post-quantum TLS** (#82): the install guide's reverse-proxy section. Nothing in the code needed
  changing; Node 26's outbound calls already use X25519MLKEM768.
- **Product work recorded, not started** (the maintainer will say when): roadmap #80 with #63 to
  #79 (Saman gateway, catalogue filter and sorts, address pin, phone-only checkout bug, order SMS,
  partners, quotes, deposits, operator-priced shipping, product finder, edit-order payment status
  bug). Decided on the issues: migrated users sign in by mobile and one-time code, keeping no old
  password (#67); a partner is a user with a partner role and a client-side portal, no admin access
  (#70, #71); a quote is an order in quote states (#75); the product finder uses content fields
  only for now (#78).

**2026-12-21: the findings work is resumed.** Resume from this list.

- The admin panel is being built in a repository of its own, against this API. What it finds missing
  or wrong here is opened as issues on this repository: #86 to #97.
- Merged since: #98 to #101, #103 to #112 and #114. Round 1 is done in every category except F-205 of #12,
  which waits for #68 (a product issue the maintainer has not started). #7's audit trail (#110), the
  refusals and the first part of #95 (#111), #3's S3 items with F-240 and F-246 (#112), and the
  memberships of #11 with #60 (#114) are in.
- **Open on 2026-12-21, landing in this order:**
  - #113 (#93, the shipping and stock reads the panel needs);
  - #115 (#94, the shipping form descriptors, built on #113);
  - #117 (the second part of #95, a `version` on the forms two people may have open at once, built on #113);
  - #116 (journeys: about 165 items whose defect is fixed say so; every operation is told);
  - #118 (round 2 of #4).
- **In work:** round 2 of #5, branch `fix/governance-r2`.
- **Round 2 after that,** in #22's order: #6, #7, #8, then #3 and #9 to #17, #18 and #20. #22's steps 1 to 13
  are ticked except step 10 (F-205).
- **Waiting for the maintainer:** #97 (three permissions to confirm) and #86 (whether amounts stay JSON
  numbers once their ceiling is raised). Neither is started until answered.
- F-240, decided while working: switching marketing on for somebody who never consented starts the double
  opt-in.
- **Fixed since the pause:** the double block of `abuse-failure-counting` (#57, #84).
- **Do not start** #63 to #80 until the maintainer says so.
- **Before a push**, beside the static and generators groups: the whole of `test/unit`, and
  `test/endpoint/_meta`, `test/endpoint/_conformance` and `test/contract`. A new migration owes
  `npm run db:lock`. Run `gen:inventory` a second time after `gen:error-keys`. Use at most six
  vitest workers, and one vitest run at a time in a checkout.
- **And the whole suite once** (`npx vitest run --maxWorkers=6`, about eight minutes): the groups above do not
  run `test/integration`, and #104, #105 and #107 failed in CI for tests that nobody had run.
- Enqueue only when `checks` and all three `tests` shards are green.

**2026-12-23: `1.0.0-rc.2` is released; rc.3 is the helpdesk.** Resume from this list.

- **`v1.0.0-rc.2`** is tag e1c4b1a9, image `ghcr.io/quarkinocom/quarkino-core:1.0.0-rc.2`, signed.
  Its run (51279414502) passed install, upgrade and rollback from rc.1: their first run.
  - GitHub then refused the release, because 1,109 commits gave notes of 136,311 characters,
    over its 125,000.
  - Recovered by hand: the release was created at the tag, with notes made by the fix of #186
    and the three files (the SBOM built at the tag), and then _Re-run failed jobs_ pushed and
    signed the image. `docs/releasing.md` now says so.
- **In flight, in their own sessions.** Each opens a pull request, and the session that started it
  lands it after every check is green.
  - #174, the scheduled re-check of pending gateway payments: one job for every gateway, every 3
    minutes, a 30-minute window by default, 24 hours for Asan Pardakht.
  - #178, storage after #158:
    - a person opens their own private files;
    - a private asset's `url` is `null`;
    - a migration racing an upload loses no file;
    - the storage capabilities can be granted to other roles;
    - the tests it owes.
  - Helpdesk P0 to P3 (D-011, design in `docs/proposals/helpdesk/`): tickets, then live chat. All
    the maintainer's decisions are taken; this becomes rc.3. P0 is #185. P1a is two pull requests
    on #181: departments in the kernel (#188), then back-office reach by invitation, with the O2
    check that no `/admin` route answers a roleless ADMIN with more than their own data (a guard,
    `roleless-admin-reach.test.ts`, #195). P2 has begun: C1, the conversation core (four tables,
    the module, its capabilities, roles and retention), is stacked on #195. Next: C2 onwards, with
    K3/K4 beside it, then live chat.
    **Open privacy gap, to close before rc.3:** a guest's conversation (an address, no account) is
    reached by neither the data export nor the erasure (#182, C12).
- **The panel** has its issue for the gateways, storage and private links: quarkinocom/quarkino-panel#41.
- **Next:**
  - deploy rc.2 to the staging server for the panel;
  - rc.3 when the helpdesk is in;
  - `1.0.0` after the panel's test pass, with the rest of A5 and 1474 of #20.
  - The error-reporting hook (#19 B7) is optional, off by default, and comes after rc.2.
- **Waiting for the maintainer:** the locales ADR (#20 D14), the repository settings, the money
  items left on #172, and a live test of the gateways on the first project.

**2026-12-22 and 23: round 2 is coded and merged, gateways and storage too; `1.0.0-rc.2` next.** Resume from this list.

- Merged since 2026-12-21: #113 to #143, the stack #148 to #152, and #153, #154, #156, #164, #167,
  #168. Every round-2 category is in. Closed: #3 to #18 (#12 with F-205 carried by #68; the
  deferred items of #8 and #16, F-454, F-457 and F-319, moved to #162 for after 1.0), #126, and
  the panel's #127 to #135, #144 to #147 and #155.
- From #19, done: 1420 (the channel type's enum is dropped, migration
  `20270109100000_channel_type_enum_contract`), 1421 stop writing `google_identities` (the drop is
  a release later), 1447 (a two-stage image, about 276 MB compressed, with an image SBOM). From
  #20: D7, the form audit rows, and 8 more named OpenAPI components (33).
- **Decided on 2026-12-22:** one setting, `term_path_pattern` (default `/{key}/{slug}`), is the
  path of a term's page for both the sitemap and search (F-625). A checkout agrees to the document
  named by `checkout_terms_document`, and the order records its version (F-522).
- **Merged on 2026-12-23 (overnight):**
  - Iranian gateways (#157), #159 to #165: 14 gateways, IDPay not built because it is defunct; #63
    (Saman) closed. #157 stays open for the maintainer's questions listed there. No gateway has been
    tried against a live terminal, and a scheduled re-check of pending payments is #174 (it blocks
    live use of the bank gateways, not rc.2).
  - Media storage (#158), #161, #166, #169, #170: per-object locations, panel-configured S3
    locations, signed short-lived links to private files, migration between locations with a
    fallback and a mirror. #158 is closed; its seven questions for the maintainer are on it.
  - #171 (this file), #173 (a flaky test: a concurrent refusal was held too late), #175 (a
    `?token=` is censored in the request log, storage question 5).
  - #176, the safe part of #172 (idempotent desk writes, `twoFactor.hasPasskey`, `scopesSecret`,
    the carrier lockout, `GET /admin/inventory/locations`); the rest is sorted on #172.
- **In flight: the helpdesk** (ticketing and live chat, `1.0.0-rc.3`). Decided in
  [D-011](decisions/D-011-helpdesk.md), designed in [`proposals/helpdesk/`](proposals/helpdesk/README.md).
  ADR issue #180; epics #181 (kernel: departments, back-office reach, realtime), #182 (conversation
  core and ticketing), #183 (live chat), #184 (the admin panel's screens). This round builds P0 to P3;
  P4 to P8 are unchecked items on the epics. One pull request per step, stacked where one needs
  another; the open ones are listed on the epics.
- **Lesson (#170):** a CI run started by hand (`workflow_dispatch`) runs the six `gate` shards and
  skips the `tests` matrix, whose file grouping differs. Read the pull request's own check rollup,
  all three `tests` shards, before enqueueing. A test-database reset that leaves module state behind
  shows up only in one grouping.
- **Lesson (#176):** before a push that changes routes, run `test/integration` too (about 15
  minutes with three workers); a pinned list of idempotent routes lives there.
- **Not yet proved for rc.2:** the bundle's upgrade and rollback tests from rc.1 have never run (they
  need rc.1's image from GHCR); the release workflow is their first run. Main now adds the
  channel-type contract migration and storage's backfill.
- **Waiting for the maintainer:** #97 (three permissions to confirm) and #86 (whether amounts stay JSON
  numbers once their ceiling is raised). Neither is started until answered.
- F-240, decided while working: switching marketing on for somebody who never consented starts the double
  opt-in.
- **Fixed since the pause:** the double block of `abuse-failure-counting` (#57, #84).
- **Do not start** #63 to #80 until the maintainer says so.
- **Before a push**, beside the static and generators groups: the whole of `test/unit`, and
  `test/endpoint/_meta`, `test/endpoint/_conformance` and `test/contract`. A new migration owes
  `npm run db:lock`. Run `gen:inventory` a second time after `gen:error-keys`. Use at most six
  vitest workers, and one vitest run at a time in a checkout.
- **And the whole suite once** (`npx vitest run --maxWorkers=6`, about eight minutes): the groups above do not
  run `test/integration`, and #104, #105 and #107 failed in CI for tests that nobody had run.
- Enqueue only when `checks` and all three `tests` shards are green.

**2026-12-22: round 2 is coded and merged; `1.0.0-rc.2` next.** Resume from this list.

- Merged since 2026-12-21: #113 to #143, the stack #148 to #152, and #153, #154, #156, #164, #167,
  #168. Every round-2 category is in. Closed: #3 to #18 (#12 with F-205 carried by #68; the
  deferred items of #8 and #16, F-454, F-457 and F-319, moved to #162 for after 1.0), #126, and
  the panel's #127 to #135, #144 to #147 and #155.
- From #19, done: 1420 (the channel type's enum is dropped, migration
  `20270109100000_channel_type_enum_contract`), 1421 stop writing `google_identities` (the drop is
  a release later), 1447 (a two-stage image, about 276 MB compressed, with an image SBOM). From
  #20: D7, the form audit rows, and 8 more named OpenAPI components (33).
- **Decided on 2026-12-22:** one setting, `term_path_pattern` (default `/{key}/{slug}`), is the
  path of a term's page for both the sitemap and search (F-625). A checkout agrees to the document
  named by `checkout_terms_document`, and the order records its version (F-522).
- **In other sessions, as pull requests:**
  - Iranian gateways (#157): #159 → #160 → #163 → #165, a stack of 14 gateways (IDPay is defunct).
    Enqueue only #165 once it is up to date with `main`. Open questions for the maintainer are on
    #157 (a scheduled re-check of pending payments, Sadad's unknown codes, PayPing's unit, and
    others). Nothing has been tried against a live terminal.
  - Media storage (#158): #161 → #166 → #169 → #170 (storage locations, panel settings,
    signed short-lived links for private files, moving files between locations).
  - Helpdesk (ticketing and live chat): being built, P0 to P3 (D-011, #181).
- **Waiting for the maintainer:** the error-reporting hook of #19 (B7); the locales ADR (#20 D14);
  rulesets beyond `main` (the other repository settings are on since 2026-12-23: private
  vulnerability reporting, Dependabot alerts and security updates, secret scanning with push
  protection, and `.github/dependabot.yml`); the gateway questions
  on #157 and the storage questions on #158; the money items left on #172; the go-ahead for the
  rc.2 release workflow.
- **Next:** `1.0.0-rc.2`, so the panel can run against a staging server
  (`deploy/compose/` with `docker-compose.stage.yml`, `QUARKINO_IMAGE` pinned, `TRUST_PROXY` and
  `ADMIN_APP_URL` set). The maintainer starts the release workflow, or says to. `1.0.0` follows
  what staging finds, with the rest of A5 and 1474 of #20.
- **A stack of pull requests:** enqueue only the top one; the queue tests it as one unit and the
  ones under it are marked merged, but their `Closes #n` do not fire: close those issues by hand.
  Fix a failure where it shows, at the top, rather than in each layer.
- **Two migrations may not share a timestamp** (`db:check`, invariant 4): two branches that each add
  a migration on the same day must check before they meet in a stack.
- **Running tests locally, changed:** the machine is shared, so a change runs its own test files
  and the static and generators groups, with at most three vitest workers under `nice`; the whole
  suite is CI's. Lint needs `NODE_OPTIONS=--max-old-space-size=8192` (it runs out of memory at the
  default 4 GB).
- Two pull requests that each add an audit action both rewrite the count and the digests in
  `test/contract/audit-action-slots.test.ts`; after merging one into the other, recompute them from
  the real list rather than resolving the conflict by hand.
- A test that mocks `notifications/providers/registry.js` with a hand-written factory must list
  every export the code under test calls; a missing one is swallowed by `notify()` and shows up
  as a notice that was never recorded. Spread `importOriginal()` where you can.

### 3. Then

- **1.0.0 final** (the backlog issues still say 2.0.0 final, from the private line): round 2 of #22,
  with the release work of #19 and the panel endpoints of #20.
- **Later, by product decision**: 64-bit money columns, a workflow engine, core packaging, a second
  Iranian gateway, an MCP server, an external security audit.
- The `IDEA-*` files in the backlog are ideas that were triaged and parked; do not reopen without a
  reason.

## Housekeeping notes

- The neutrality guard's names are stored as digests, so the guard can run in public without
  naming anybody. Add a name with the helper the policy file describes.
- Persian is the maintainer's working language; the repository, its issues and its pull requests
  are in English.
