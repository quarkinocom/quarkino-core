# Milestone M75 — The 1.0.0 Release Gate (task breakdown)

**Status:** ✅ **DONE (2026-10-10): 1.0.0 is released.** Approved by the owner on 2026-09-28. Epic #1236.
**Programme:** P1 Core Foundation — seventh milestone. **It runs when the owner declares the 1.0
feature set complete.** Whether that includes the admin panel is the owner's call (OD11).
**Standing rules:** `docs/milestones/lane-contract.md`.

---

## Recap

**From:** after M69–M74 the machinery exists: modules, reference data, recipes, a baseline,
`db:check`, releases, a CLI, upgrade tests. Before 1.0, nothing is promised. Breaking changes are
free (`docs/api-versioning.md` says so in its own words: _"every break here was free, and that
ends"_), migrations may be squashed, and the public surface may move.

**To:** `v1.0.0` is tagged. From that moment:

- the public surface (M74 D74.1) follows SemVer;
- released migrations are immutable;
- installs and upgrades are supported procedures, tested on every release;
- the support window (M74 D74.5) starts.

**Effort:** M — 5 tasks: 2 S · 3 M. About one week of work plus a release-candidate soak of at
least two weeks, whose length the owner decides.

**Depends on:** M69–M74 merged; the owner's go. #535 (stage box) for T75.3's rehearsal.

---

## Entry criteria

- [ ] **The owner declares the 1.0 scope complete**, including a decision on the admin panel's place
      in 1.0 (OD11).
- [ ] M69–M74 merged; the gate green on `main`; no open issue labelled `priority::critical`.
- [ ] #535 resolved (a stage box deployable by CI).

## Exit criteria (the milestone DoD)

1. `v1.0.0` exists as a GitLab release with notes. The images `1.0.0`, `1.0`, `1` and `latest` share
   one digest.
2. The released-migration lock (`prisma/migrations/RELEASED.lock`) lists the baseline, and
   `db:check` enforces it.
3. `spec:diff` compares against the **released** `openapi.json` from now on. The pre-1.0 "breaks
   were free" section of `docs/api-versioning.md` is closed.
4. The stage box runs `1.0.0`, installed with `quarkino install` and upgraded at least once from an
   rc with `quarkino upgrade`.
5. The security review (T75.3) has no open finding rated high.

---

## What the wider practice says

- **SemVer 2.0.0 §4:** major version zero is for initial development, and _"anything MAY change at
  any time"_. §5: version 1.0.0 _"defines the public API"_, and later versions depend on how that
  API changes ([semver.org](https://semver.org/spec/v2.0.0.html)).
- **Release candidates soak on real infrastructure.** GitLab publishes RCs before each monthly
  release. Kubernetes runs alpha → beta → rc → GA for every minor, and a feature's stability label
  is what users may depend on ([Kubernetes deprecation policy](https://kubernetes.io/docs/reference/using-api/deprecation-policy/)).
  → rc tags on the `next` channel, a stage soak, and experimental surfaces labelled as such.
- **Django:** squashed migrations are safe to delete only once every installation has upgraded
  past them ([Django](https://docs.djangoproject.com/en/5.2/topics/migrations/)). Before 1.0 there are
  none, which is why the final squash happens **here** and never again outside a major.

## What the Quark precedent actually shows

Quark served 100+ projects without a versioned release line; each project was a deployment of
whatever the code was (`memory/quark-reference-study.md`). The owner's request, "like our GitLab
with its versions", is the explicit rejection of that. 1.0.0 is the day the product starts
behaving like a product.

---

## Task dependency order

```
T75.1  API freeze review + SemVer switch
T75.2  final squash + released-migration lock         (after T75.1: the schema is frozen too)
T75.3  release candidates: rc tags, stage rehearsal, security review, budgets   (after T75.2)
T75.4  cut 1.0.0                                        (after T75.3 soak, owner's go)
T75.5  after 1.0: the 1.1 train                         (right after T75.4)
```

**Effort roll-up:** T75.1 M · T75.2 M · T75.3 M · T75.4 S · T75.5 S.

---

### T75.1 — API freeze review, and the SemVer switch `effort:M` · deps: M74

**Goal / why:** Look at the whole public surface once, deliberately, before promising it. Rename,
remove or mark `experimental` whatever should not be promised.

**Personas:** 🌐 API · 📊 Product · 👨‍💻 DX · 🔒 Security

**Current state:** `spec:diff` compares against `main`'s previous `openapi.json`. The `breaking-change`
label flow is documented in `docs/api-versioning.md` (6,109 lines, including a list of breaks
"taken, with the label").

**Target state:**

- A review document `docs/releases/1.0-surface-review.md` covers every endpoint group (from
  `INVENTORY.md`), every env variable, every CLI command, every settings and feature key, and the
  recipe schema. Each is marked `stable` or `experimental`, and the renames and removals decided are
  listed.
- Experimental HTTP endpoints carry `x-stability: experimental` in OpenAPI.
- `spec:diff` gains a `--against-release` mode that compares with the last release's spec, fetched
  from the release assets, and CI uses it from 1.0 on.
- `docs/api-versioning.md` closes its pre-1.0 section and states the post-1.0 rule.

**Acceptance Criteria (AC):**

1. Given the review, then every inventory row and every env variable has a stability mark. A script
   cross-checks the counts against `INVENTORY.md` and `env.schema.ts`.
2. Given an endpoint marked experimental, then its OpenAPI operation carries `x-stability:
experimental`, and a change to it is reported by `spec:diff` as allowed in a minor release.
3. Given `spec:diff --against-release v1.0.0-rc.N`, then it compares with that release's spec asset
   and fails on a stable break without the label.
4. Given the renames decided in the review, then each lands in its own MR, **before** the rc,
   labelled `breaking-change` (the last free breaks).

**Definition of Done (DoD):**

- [ ] The owner signs off the review document.

---

### T75.2 — The final squash, and the released-migration lock `effort:M` · deps: T75.1

**Goal / why:** Re-run M73's squash so 1.0 ships **one** baseline, then lock it forever.

**Personas:** 🗄️ Data · 🧪 QA · ⚙️ DevOps

**Current state:** The M73 baseline plus every migration added since (the admin panel's, if any,
and M74's own).

**Target state:**

- `squash:build` + `squash:verify` (M73 T73.5) produce a new baseline, **proved identical** to the
  chain.
- The databases are recreated as in M73 T73.6 (same owner-approved procedure, OD6).
- `prisma/migrations/RELEASED.lock` lists `<name> <sha256>` for the baseline.
- `db:check` invariants 5 and 6 switch from warn to fail.

**Affected files (likely):** `prisma/migrations/**`, `prisma/migrations/RELEASED.lock` (new),
`scripts/db-check/*`.

**Acceptance Criteria (AC):**

1. Given the squash commit, then `squash:verify`'s identical report on that commit is attached.
2. Given the lock, when a byte of the baseline changes, then `db:check` fails naming it
   (sabotage-verified).
3. Given a `DROP COLUMN` without `-- contract-of:`, then `db:check` now **fails** (it warned before).
4. Given CI's `upgrade_test`, then it runs from the **last rc** to the squashed baseline's rc. Before
   1.0 that path is supported only because no installation exists outside CI and stage, and the rc
   notes say so explicitly.

**Definition of Done (DoD):**

- [ ] ACs; the freeze window announced and closed on the tracking issue.

**Done 2026-10-08.** Four migrations became one baseline; `squash:verify -- --dump` answered
IDENTICAL before the replace (catalogue; `pg_dump`, 1451 statements each side; reference data, 2373
rows after install each side). `RELEASED.lock` names the baseline. Deviations, each decided here:

- `ENCRYPTION_KEY` was **not** rotated. The rotation at T73.6 was M69 T69.5's deferred item, done
  once; this task's text does not ask for it.
- The cases of `test/integration/variant-identity.test.ts` that ran
  `20261006151623_product_unit_identity` over older rows went with that file (D73.6): the baseline
  carries its indexes and no backfill.
- AC4 has no rc to start from yet. `upgrade_test` runs from the previous release when one exists
  and from the pipeline's own image before the first one (M74 T74.10); the first rc is T75.3's.
- Nothing adds a later release's migrations to the lock yet (#1355).

**Risks / edge cases:** The stage box installed from an earlier rc must be **reinstalled** from the
new baseline (its history diverges). That is acceptable before 1.0, and it is the last time it is
ever acceptable.

---

### T75.3 — Release candidates: rc tags, a stage rehearsal, a security review, the budgets `effort:M` · deps: T75.2, #535

**Goal / why:** Run the product the way an operator will, for long enough to find what tests do not.

**Personas:** 🔒 Security · ⚙️ DevOps · 🧪 QA · 📊 Product

**Target state:**

- `v1.0.0-rc.1` is cut on `next`, and the stage box is installed with `quarkino install` using the
  compose bundle.
- Each later rc is **upgraded** onto stage with `quarkino upgrade`.
- A security review checks, against the running stage and the code:
  - default credentials: none, CWE-1392 (M71 T71.6);
  - demo recipes refused in production (M71 T71.8);
  - version disclosure (M74 T74.5);
  - secret provisioning and rotation (M69 T69.5);
  - CORS and cookie settings for production (the stage-era `CORS_ORIGIN=*` and `SameSite=None`
    must **not** carry over; `memory/stage-deployment.md`);
  - rate-limit tiers, and upload policies.
- The performance budgets (`docs/performance-budget.md`, the #1148 guard, the endpoint p95 records)
  are re-measured on the rc.
- `licences:check` is green.
- **Optionally (IDEA-74.1):** SBOM and signing.

**Acceptance Criteria (AC):**

1. Given `rc.1` installed and at least one rc upgraded onto stage, then `/admin/system/info` shows the
   upgrade history, and ops received `system.upgrade_completed`.
2. Given the security review, then each item has a finding, a severity and an outcome. No `high`
   stays open, and each `medium` has an issue.
3. Given the budgets, then no endpoint exceeds its tier (`OVER_BUDGET` empty) and the #1148 pin holds.
4. Given the soak, then it lasts at least the period the owner set, with no data-loss or
   upgrade-blocking defect open at its end.
5. Given `rc.1` and a later rc, then the later one is upgraded onto the earlier with
   `quarkino upgrade` and the compose bundle, and T74.10's upgrade job has run with a real release
   as its "previous" image. (Moved here from M74 T74.11 AC2 at the M74 pre-check, 2026-09-29: M74
   cuts no real release tag, so no two rcs exist before this task.)

**Definition of Done (DoD):**

- [ ] The review document is in `docs/releases/1.0-security-review.md`; the owner reads it.
- [ ] `rc.1` was cut by the release pipeline T74.2 configured, not by hand; its first run is recorded.

**Done 2026-10-10.** `v1.0.0-rc.1` (`7dbdb89e`) and `v1.0.0-rc.2` (`4f91ba4f`) were cut on `next` by
the release job. The stage box is the Dokploy stack of `deploy/dokploy`
(`https://api.stage.example.com`): installed from `edge`, moved to `rc.1`, then upgraded to `rc.2`
by `quarkino upgrade` ("Upgraded from 1.0.0-rc.1 to 1.0.0-rc.2 in 4.5 s"). The review is
`docs/releases/1.0-security-review.md`. What each step found, and the deviations decided here:

- **The first run of the release job** published rc.1 and then failed: the GitLab plugin comments
  on every issue a release names, 300 of them for a first release, and GitLab answered 429. The
  comments are accurate (all 300 issues are closed) and stay. Comments are off since rc.2.
- **The tag pipeline of rc.1** named rc.1 as its own previous release and skipped install, upgrade
  and rollback. Fixed (`scripts/ci/previous-release.ts`); rc.2's ran all three, the upgrade from
  the image `1.0.0-rc.1`.
- **The stack, not the compose bundle.** The task names the compose bundle; the owner deploys the
  stage box with Dokploy (2026-10-08), and the stack runs the same `install` and `upgrade`.
- **AC1's `/admin/system/info` and "ops received" were not read on the box.** The upgrade is shown
  by the service's log instead; the notification was skipped because the box has no ops recipient
  and no SMTP server.
- **AC3, the budgets, were not re-measured** (#1356). Three attempts on 2026-10-10 gave no valid
  number: a freshly seeded perf database without statistics, then a machine shared with another
  test run and a full `/tmp`. Nothing was recorded; the records of 2026-09-22 stand, all inside
  their tier, and `OVER_BUDGET` is empty.
- **AC4, the soak.** The owner set seven days on 2026-10-08, and on 2026-10-10 decided not to wait:
  no project runs on the product yet. T75.4 follows on that go.
- `licences:check` is green in the gate. SBOM and signing (IDEA-74.1) were not taken.

---

### T75.4 — Cutting 1.0.0 `effort:S` · deps: T75.3

**Goal / why:** Press the button, and check that everything the release promises is real.

**Personas:** ⚙️ DevOps · 📊 Product

**Target state:** The manual release job on `main` produces `v1.0.0`. Tag pipelines push `1.0.0`,
`1.0`, `1` and `latest`. The GitLab release carries notes, the upgrade notes (all rc upgrade notes
collapsed into "fresh install only"), and the `openapi.json` and `recipe.schema.json` as release
assets (for T75.1's `--against-release`). Stage is upgraded from the last rc to `1.0.0`.

**Acceptance Criteria (AC):**

1. Given the release, then the four image tags share one digest; pushing `1.0.0` again from another
   commit fails, and a re-run from the same commit skips the push and still moves the rolling tags
   (M74 T74.4 AC2, as revised at the M74 pre-check).
2. Given the release assets, then `spec:diff --against-release v1.0.0` on `main` reports no change.
3. Given stage, then it runs `1.0.0`, reported by `/admin/system/info`.
4. Given `docs/install.md`, then it names `1.0.0` as the version to install.

**Definition of Done (DoD):**

- [ ] ACs; `memory/current-position.md` and the programme doc record the release.

**Done 2026-10-10.** `v1.0.0` was cut on `main` at `a437f810` by the release job, with
`RELEASE_STABLE_ENABLED=true` on that one run. Its pipeline (8226) installed, upgraded from the
image `1.0.0-rc.2` and rolled back, then pushed the image
(`sha256:a7b13bdd0c59168c7f1baffc672fce3f0ba4e700ec04c1f8ced343632097d0d3`). The release carries
`openapi.json` and `recipe.schema.json`, and `spec:diff --against-release v1.0.0` on `main`
answers "No contract changes". It commented on no issue.

- **AC1 was not met as written, and is fixed for the next release.** `1.0`, `1` and `latest` named
  an image index around the release's manifest, with a digest of their own
  (`sha256:62ad35f0…`): the same image, another digest. `imagetools create` wraps a single
  manifest unless told not to, the job logged the digest it had asked for, and the test's registry
  could not answer differently. The move now asks for a plain manifest and reads the tag back
  (`scripts/release/image.ts`); 1.0.1 moves the three tags onto its own manifest.
- **AC3, stage on 1.0.0,** is the owner's deploy on the Dokploy box.
- The rc upgrade notes are not collapsed but introduced: `one-point-zero-is-installed-fresh.md`
  says what the list is, and the release's notes carry the list.

---

### T75.5 — After 1.0: the 1.1 train `effort:S` · deps: T75.4

**Goal / why:** Start the habits a release line needs on day one, not when the first bug arrives.

**Personas:** 📊 Product · ⚙️ DevOps

**Target state:**

- A GitLab milestone `1.1` exists.
- `release-policy.json` sets `minUpgradeFrom: "1.0.0"`.
- `docs/upgrade-notes/released/1.0.0/` holds the archived notes.
- The support-policy page states the dates the window starts.
- The programme doc records M76–M78 as the 1.x track.

**Acceptance Criteria (AC):**

1. Given a `fix:` MR merged after 1.0, then the next release job proposes `1.0.1`.
2. Given `release-policy.json`, then preflight refuses an upgrade from any `-rc` to `1.x`
   (installations must be on a release).

**Definition of Done (DoD):**

- [ ] ACs.

**Done 2026-10-10.** The GitLab milestone `1.1` exists. `release-policy.json` says
`minUpgradeFrom: "1.0.0"`, and a test holds that a candidate is refused and 1.0.0 is not (AC2).
The notes 1.0.0 carried are in `docs/upgrade-notes/released/1.0.0/`. `docs/support-policy.md`
names the day the window started. The programme records the 1.x track, with M80 ahead of M76.
AC1 is shown by the release that follows: two `fix` commits are on `main` since `v1.0.0`, and the
release job proposes `1.0.1`.

---

## 🔔 Notifications sweep

Nothing new. T75.3 AC1 verifies the M74 ops notifications on real infrastructure.

## Candidate ideas (pending owner approval — NOT in scope yet)

- **IDEA-75.1: A public changelog page** generated from the releases, for customers. · 1.x · S
- **IDEA-75.2: A 1.0 security audit by a third party.** · owner's call · —

## Risks & open questions

1. **Scope creep at the gate.** Anything found in the soak that is not a defect goes to 1.1.
2. **#535** blocks the rehearsal. Without a stage box, T75.3 cannot pass.
3. **The admin panel's place in 1.0** (OD11) changes this milestone's timing, but not its tasks.
