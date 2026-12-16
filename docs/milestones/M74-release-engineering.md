# Milestone M74 — Release Engineering: versions, install, upgrade (#1149) (task breakdown)

**Status:** ✅ **APPROVED by the owner (2026-09-28).** Epic #1228. No feature code written.
Re-checked against the code and GitLab on 2026-09-29 (see _Pre-check_ below).
**Programme:** P1 Core Foundation — sixth milestone. It **executes #1149** (D1–D7) and extends it.
**Standing rules:** `docs/milestones/lane-contract.md`.

---

## Recap

**From:** there is no release. `package.json` already says `"version": "1.0.0"`. Since !290, the
registry holds `latest` (main's head) and `cache`, and the cleanup policy has never fired.
Installing an instance means reading `DEPLOY-STAGE.md` and `docs/production-checklist.md` and
running `prisma migrate deploy` and M71's `data:install` by hand. An upgrade is
`prisma migrate deploy` then `data:upgrade`, by hand: no preflight, no lock, no record and no
notification. Nothing answers "what version is this instance on?" without SSH. Nothing tests that
an upgrade works, or that yesterday's image still runs on today's schema.

**To:** a product with releases, operated like GitLab:

- `X.Y.Z` tags cut by a **manual** job from `main`, with the number derived from Conventional
  Commits;
- immutable images, a cleanup policy that keeps releases, and a version surface;
- one `quarkino` CLI with a handful of verbs (`install`, `upgrade`, `preflight`, `data:sync`,
  `recipe`, `version`, `secrets:bootstrap`);
- a preflight that refuses before writing;
- an upgrade that locks, migrates, syncs, **records itself** and **tells ops**;
- a compose bundle an operator can run;
- CI that installs from nothing and upgrades from the previous release **on every release**.

**Owner's words (2026-09-28):** _«ما حتما باید برای ورژن زدن تدابیری داشته باشیم ... ورژن ۱.۰.۰ ...
برای نصب ... بعدش ... ویژگی هایی اضافه میشه یا باگ هایی فیکس میشه ... اونجا هم آپگرید رو داریم هم
نصب آخرین نسخه / مثل همین گیت لب خودمون که ورژن های مختلف داره و حتی ممکنه موقع آپدیت مایگریت اینا
داشته باشه ... من یک محصول اینترپرایز لول میخوام»_.

**Effort:** L — 11 tasks: 2 S · 7 M · 2 L. About 3–4 weeks.

**Depends on:** M71 (the CLI wraps `installInstance`/`upgradeInstance` and the recipe engine), M73
(`db:check`, the baseline): **T74.8 onwards**. **T74.1–T74.7 do not need M73** and may run beside
it. **Blocks:** M75.

**Tracking:** #1149 is this milestone's **source issue**, not its epic: the epic's body is generated
from this document, and #1149's own text (D1–D7 and its ACs) must survive. Its D1–D7 map to tasks
below, its ACs are reused verbatim where they apply, and it closes with T74.11. Two of its
demonstrations need a real release, which M74 does not cut (D74.6); they move to M75 T75.3, and
#1149's closing comment says so.

---

## Pre-check (2026-09-29)

The breakdown was re-checked against the code at commit `7daf8ed9` (after M69–M72) and against the
GitLab project on GitLab 18.9 CE: `main` is protected with Maintainers allowed to push and merge;
there are no protected tags, no repository tags and no `next` branch; the registry cleanup policy is
unchanged (90 days, `.*`, next run 2026-10-03). Every task was ready with corrections, applied in
place below. The decisions the corrections needed are D74.6–D74.9. Issues #1213–#1223 and epic
#1228 are re-synced from this document before work starts (#1217's Target state lacks the feature
keys and the extension-points bullet; epic #1228 lacks #1283).

- **T74.1:** the deviations from #1149 are now three (D74.2, D74.7, D74.9). New ACs: the ADR
  states that tag deletion frees no disk without registry garbage collection, and defines how an
  installed `0.0.0-development` is treated.
- **T74.2:** the CI workflow rules admit no tag, `next` or `N.N.x` pipeline, so they change here.
  GitLab has no token scoped to tags and releases: the token needs `write_repository` and `api`, and
  protected branches, not scopes, stop it pushing. New: `preset: conventionalcommits`, maintenance
  branches, `GIT_DEPTH: 0`, a guard against an accidental `1.0.0`. The MR dry run (which cannot
  work) is replaced by a fixture-repository test. No tag is cut in M74 (D74.6). AC5 waits on the
  owner (Risks & open questions 5, 6).
- **T74.3:** labels and range come from CI variables, as `spec:diff` reads them. Ranges longer than
  the 20-commit clone are covered. Notes are selected by `git diff --diff-filter=A`, not moved by
  hand. Deps + T74.2.
- **T74.4:** Free/CE (#1216, 2026-09-29): the existence check is the only immutability mechanism.
  `needs: test_job` fails on a tag pipeline, so it becomes optional. Releases are kept for good
  (D74.9). New: the backport rule for rolling tags, the old `latest` removed, a re-run after a half
  push, the digest recorded in the release, `QUARKINO_BUILD_DATE`, the layer order. The cleanup AC
  is shown through the bulk-delete API. Stage deploys the `edge` digest (D74.8).
- **T74.5:** gated on `instance:manage` only (D74.7). `QUARKINO_VERSION` is already read in three
  places, `swagger.plugin.ts` hardcodes `1.0.0`, and the `modules=[…]` boot line exists: all reused.
  Reference data and recipes come from their registries. New: `/docs/json` never carries the release
  version; the `unknown` migration count.
- **T74.6:** M71 added the `data:*` scripts; their printers sit outside `rootDir` and must move.
  Install prints every generated password (owner, developer, recipe credentials). New AC8 for an
  operator's locale (#1218). Deps + T74.5; preflight is a stub until T74.7.
- **T74.7:** the install record is `instance_bootstrap.version`, today `0.0.0-development`. The
  image has no `pg_dump`, so `--backup-to` becomes `--backup-file`. New refusals: a failed
  migration, an unknown one, a non-instance database, an unloadable locales directory. The cases
  are enumerated. Backup is asked only when migrations are pending.
- **T74.8:** the recipients key is `ops_notification_emails` (`seedOpsRecipientsSetting` is gone).
  `schemaState()` is reused, and its advice text changes. `notify()` only enqueues, so a failed
  upgrade's notice must reach ops with no worker. The lock goes on its own connection, with a key
  other than Prisma Migrate's; `running` and `interrupted` rows are added. The boot check runs before
  `verifyStoredData`. #1283's record is reserved.
- **T74.9:** Compose refuses a dependency on a service behind an inactive profile, so `upgrade`
  always runs. The host `.env` is mounted at mode 0600, `POSTGRES_PASSWORD` is generated, and
  install runs with `run --rm`. Deps + T74.8.
- **T74.10:** the triggers reach recipes and reference data. Jobs are isolated on the shared daemon.
  The owner password stays out of the log. The order is a guest checkout. Before any release, the
  previous image is built from a stand-in commit (D74.6, amended at T74.10).
- **T74.11:** AC2 is demonstrable in M74; rc to rc moves to M75 T75.3 AC5 (D74.6). AC3 is scoped
  to `install.md` and `upgrade.md`. #1283's page is `docs/upgrade.md`.
- **#1283:** the worker installs schedulers, so the worker writes the record. It runs after T74.8.

---

## Entry criteria

- [x] Owner approval, including D74.1–D74.5 (2026-09-28).
- [x] The owner has said which **GitLab tier** the instance runs: **Free/CE**, GitLab 18.9 (#1216,
      comment of 2026-09-29). There are no protected container tags to rely on; T74.4's existence
      check is the only immutability mechanism.
- [ ] For T74.6 onwards: M71 merged (with !291). For T74.8 onwards: M73 merged, or complete on the
      shared M73–M74 branch (T74.10 needs it regardless).

## Exit criteria (the milestone DoD)

1. A manual release job on `main` is configured to produce `vX.Y.Z` (or `vX.Y.Z-rc.N` on `next`), a
   GitLab release with generated notes, and images `X.Y.Z`, `X.Y`, `X`, `latest`. A
   fixture-repository test shows the numbering and the notes, and a second build **cannot**
   overwrite `X.Y.Z`. No real release tag is cut in M74 (D74.6): the first is M75 T75.3's
   `v1.0.0-rc.1`, which completes #1149's "shown on the real registry".
2. `quarkino install` on an empty database and `quarkino upgrade` on the previous image's database
   (the newest `v*` tag's, or before any release a stand-in commit; D74.6 as amended) both pass
   in CI, with smoke checks over HTTP.
3. An upgrade writes an `instance_upgrades` row and notifies ops, success or failure.
4. The API and worker **refuse to start** when the schema is behind the code or a migration failed
   halfway, with the message "run `quarkino upgrade`". They **start**, with a warning, when the
   schema is ahead of the code (the rollback case, #1149 AC8).
5. `docs/install.md` and `docs/upgrade.md` have each been followed once, start to finish, by someone
   who did not write them (#1149 DoD). The upgrade walkthrough starts from T74.10's previous image;
   rc to rc is M75 T75.3's.
6. Full gate green.

---

## Decisions (for approval)

**D74.1 — the public surface SemVer protects** (P1, "What 1.0.0 means"):

- the HTTP API (`openapi.json`, `spec:diff`, `docs/api-versioning.md`);
- environment variables;
- CLI commands, flags and exit codes;
- settings and feature keys;
- the recipe schema;
- the data contract (`docs/data-contract.md`).

**The module API is `experimental` until M77.** MAJOR follows #1149 D1: a release containing an MR
labelled `breaking-change` is MAJOR.

**D74.2 — one lockstep version, cut by a human, numbered by the commits** (#1149 D2):
`semantic-release` + `@semantic-release/gitlab`, run from a manual job on `main`, with a
prerelease channel `next` for `-rc.N`.

**Deviation from #1149 AC1:** the version is **not** committed back into `package.json`.
`package.json` becomes `"0.0.0-development"` (semantic-release's convention), and the **tag** is the
source of truth. The build bakes it into the image (label and environment). A write-back commit
needs a CI token that can push to protected `main`, which is a supply-chain risk for no functional
gain. The release notes live in the GitLab release. Upgrade notes are written by humans in MRs
(T74.3).

**D74.3 — tags** (#1149 D3, refined):

| Tag                   | Meaning                                                                                                      |
| --------------------- | ------------------------------------------------------------------------------------------------------------ |
| `X.Y.Z`, `X.Y.Z-rc.N` | immutable                                                                                                    |
| `X.Y`, `X`            | roll to the newest stable release of that line                                                               |
| `latest`              | the newest **stable** release                                                                                |
| `edge`                | `main`'s head. Today's `latest` means this; the rename makes `latest` mean what operators expect it to mean. |
| `cache`               | the build cache, as today                                                                                    |

Deploy jobs pin a **digest** or `X.Y.Z`, never `latest` or `edge`.

**D74.4 — upgrade paths.** Within a major, any release may upgrade directly to the newest. Crossing a
major requires stopping at the **last minor of the previous major** (the required stop). A squash
may only ever happen behind such a stop (M73 D73.3). The policy is data in `release-policy.json`
(`requiredStops`, `minUpgradeFrom`), which preflight reads. Downgrade is refused; rollback means
deploying the previous image on the expanded schema (#1149 AC8), or restoring the backup.

**D74.5 — the support window.** The newest minor gets everything. Security fixes are backported to
the **two previous minors**. That is GitLab's window, which the owner named as the model
([GitLab maintenance](https://docs.gitlab.com/policy/maintenance/)). There is no LTS until a paying
customer needs one. The cadence target is monthly minors, and patches as needed.

D74.6–D74.9 answer the pre-check's questions (PC74.1–PC74.4). What needs the owner's own hands is
not decided here; it is Risks & open questions 5–7.

**D74.6 — no real release tag is cut in M74** (taken at the pre-check, 2026-09-29, on the owner's
standing mandate; PC74.1). M75 T75.3 cuts `v1.0.0-rc.1` as planned, and records the release job's
first real run as a dated DoD item. T74.2's ACs are shown by a fixture-repository test of the
configured analyzer. T74.10's "previous release" is the newest `v*` tag's image when one exists;
before the first release it is an image built in the job from the first commit that carries the
CLI, recorded in the job log. The rc→rc upgrade (T74.11 AC2 as approved) moves to M75 T75.3 (AC5),
which already requires "at least one rc upgraded onto stage". Why: the first prerelease
semantic-release can cut is `1.0.0-rc.1`, which is M75's; and a throwaway tag deleted afterwards
leaves a GitLab release, the semantic-release notes ref and an image tag to clean, for nothing a
fixture cannot show.

_Amended 2026-09-29, at T74.10._ The stand-in is not "the first commit that carries the CLI". It is
the oldest commit an instance could upgrade from, found from the history on every run and never
pinned, because a rebase or a squash moves commits and the rule still names the right one
(`scripts/ci/previous-release.ts`). It must meet two conditions:

- **It carries the compose bundle** (`deploy/compose/docker-compose.yml`, T74.9). The jobs run the
  bundle as it is. The bundle needs `quarkino upgrade` (T74.8), the backup service, and the
  database password that `secrets:bootstrap --postgres-password` generates. An image from before
  T74.9 has none of these.
- **It comes after the last commit that removed a migration file.** Before 1.0 a squash recreates
  the databases that hold the old history (D-004 rules 9 and 10), so no upgrade crosses a squash. A
  `v*` tag from before the last squash is not a previous release either.

On this branch the stand-in is `1130897b` (T74.9). After T73.6's squash, the stand-in becomes the
squash commit.

**D74.7 — `/admin/system/*` is gated on `instance:manage`** (the developer tier) **only** (taken at
the pre-check, 2026-09-29, on the owner's standing mandate; PC74.2). No new capability, so the
change is additive: a new capability would widen the `admin.capabilities[]` response enum, which
`spec:diff` reports as breaking (`docs/api-versioning.md`). **Deviation from #1149's table**, which
also named super_admin: version, modules and extension points are the instance operator's concern,
and a super_admin (the business owner) does not run upgrades. Revisit if an admin-panel screen needs
them.

**D74.8 — stage keeps deploying `main`'s head** (taken at the pre-check, 2026-09-29, on the owner's
standing mandate; PC74.3). `deploy_stage` deploys the **digest** of the `edge` image its own
pipeline pushed, so #535 AC1 ("merging to main deploys the built image") stands. The manual
`deploy_stage_tag` job deploys a release tag resolved to its digest. D74.3's rule holds: a deploy
pins a digest, never the name `edge` or `latest`.

**D74.9 — release images are kept for good** (taken at the pre-check, 2026-09-29, on the owner's
standing mandate; PC74.4). Rolling tags and `edge` move; any other tag (MR or branch images) is
cleaned. **Deviation from #1149 AC4** ("the most recent N survive"): installs pin exact versions,
and a deleted release image breaks a rollback or a re-pull. Deleting a tag frees no disk without
registry garbage collection, which is the GitLab instance administrator's job; the ADR says so
(T74.1).

**D74.10 — the deprecation window, and how a security fix is announced** (taken at T74.11,
2026-09-29, on the owner's standing mandate; neither D-005 nor this breakdown had settled them).
A surface SemVer protects is removed only in a major, after at least three minor releases or three
months deprecated, whichever is longer. It is announced in an upgrade note, and in the surface
itself where it can say so. Three minors is the support window (D74.5), so every instance on a
supported release has run a release that announced it. SemVer's FAQ asks for at least one minor;
Kubernetes keeps a deprecated beta API for nine months or three minors. A vulnerability is
reported in a confidential issue. It is fixed on every supported line on the same day, and
announced in the security section of each patch's GitLab release, with no separate channel.
GitLab announces its patch releases the same way, on a published schedule. The page is
`docs/support-policy.md`.

---

## What the wider practice says

- **GitLab** runs regular migrations with the deploy and post-deployment migrations after it, and
  enforces required upgrade stops at `x.2`, `x.5`, `x.8` and `x.11` so that background migrations
  finish ([upgrade paths](https://docs.gitlab.com/update/upgrade_paths/),
  [post-deployment migrations](https://docs.gitlab.com/development/database/post_deployment_migrations/)).
  It generates the initial root password and removes the file _"in the first container restart
  after 24 hours"_ ([Docker install](https://docs.gitlab.com/install/docker/installation/)).
  → D74.4, T74.7, T74.8. Our stops are rarer, because we have no background migrations yet.
- **GitLab's cleanup policy:** keep rules win (_"Tags must be kept when they match any rule"_),
  `latest` is always kept, and both regexes are anchored automatically
  ([GitLab registry cleanup](https://docs.gitlab.com/user/packages/container_registry/reduce_container_registry_storage/)).
  Deleting a tag frees no storage until registry garbage collection runs, online with the registry
  metadata database or offline otherwise
  ([registry administration](https://docs.gitlab.com/administration/packages/container_registry/)).
  → T74.4's keep regex for release tags; D74.9 and the ADR's garbage-collection statement.
- **Conventional Commits and semantic-release.** A commit type decides the bump, and `!` or a
  `BREAKING CHANGE:` footer decides MAJOR ([Conventional Commits 1.0.0](https://www.conventionalcommits.org/en/v1.0.0/)).
  `@semantic-release/gitlab` publishes GitLab releases ([semantic-release/gitlab](https://github.com/semantic-release/gitlab)).
  **The argument against:** fully automatic releases on every merge take away the human "when".
  #1149 D2 already chose a manual trigger, and D74.2 keeps it.
- **OCI annotations** standardise `org.opencontainers.image.version`, `.revision`, `.source` and
  `.created` ([OCI image-spec annotations](https://github.com/opencontainers/image-spec/blob/main/annotations.md)).
  → T74.4.
- **Medusa** runs data scripts under a table lock during `db:migrate`, and once exited 0 when a
  script failed ([medusa#17033](https://github.com/medusajs/medusa/issues/17033)). → T74.8's
  advisory lock and the exit-code contract.
- **Fingerprinting.** A public build commit or exact version helps an attacker pick an exploit.
  GitLab shows its version to signed-in users, not on its public sign-in page. → T74.5 keeps the
  public `/health` free of version detail by default.

## What the Quark precedent actually shows

Quark ran one database per project behind a **Deployer** control plane operated by hand, and the
owner calls it a pain (`memory/quark-reference-study.md`, report C5). It had many artisan commands
for operations (grievance 3). **Taken:** a CLI is right for operations, but a **small** one. Seven
verbs, each idempotent, each with an exit-code contract, replace an open-ended command list.
Versioned images, a preflight and an upgrade history replace the hand-run control plane.

---

## Task dependency order

```
T74.1  ADR D-005 (D74.1–D74.9, #1149 mapping)             ── independent of M70–M73
T74.2  release job (semantic-release, manual, rc channel, CI workflow rules)  ── after T74.1
T74.3  release hygiene checks (breaking marker, upgrade notes)  ── after T74.1, T74.2
T74.4  image tags, OCI labels, cleanup policy              ── after T74.2
T74.5  version surface                                      ── after T74.4 (reads the baked version)
T74.6  the quarkino CLI                                     ── after M71, T74.5 (`version` uses src/version.ts)
T74.7  preflight                                            ── after T74.6
T74.8  upgrade orchestration: lock, history, notify, schema-behind refusal   ── after T74.7, M73
#1283  schedulers of a module the build no longer contains  ── after T74.8
T74.9  compose bundle                                       ── after T74.6, T74.8
T74.10 install + upgrade + rollback tested in CI            ── after T74.8, T74.9
T74.11 install, upgrade and support documents               ── last
```

**#1283** runs after T74.8, whose model reserves its scheduler record (module, queue, key). The
**worker** writes that record, because the worker is what installs schedulers at boot
(`src/worker/start.ts`); neither `install` nor `upgrade` does. #1283's page is `docs/upgrade.md`
(T74.11), not a `docs/runbooks/` page.

**Effort roll-up:** T74.1 M · T74.2 M · T74.3 S · T74.4 M · T74.5 M · T74.6 L · T74.7 M · T74.8 M ·
T74.9 M · T74.10 L · T74.11 S.

---

### T74.1 — ADR D-005: versions, support window and upgrade paths `effort:M` · deps: none

**Goal / why:** Record D74.1–D74.9 against #1149's D1–D7, including the three deliberate
deviations (D74.2, D74.7, D74.9), so the release machinery implements a decision rather than making
one.

**Personas:** 📊 Product · ⚙️ DevOps · 🔒 Security

**Target state:** `docs/decisions/D-005-versions-and-upgrades.md` records:

- the public surface;
- the lockstep version;
- the tag table, and the stage deploy rule (D74.8);
- `release-policy.json`'s shape;
- the support window;
- the no-downgrade rule, and what rollback means;
- how an installed version of `0.0.0-development` is treated by the upgrade policy: every instance
  installed before the first release stores it in `instance_bootstrap.version` (T74.7 applies the
  rule);
- the retention rule (D74.9): release images are kept for good, deleting a tag frees no disk
  without registry garbage collection, and what is known of garbage collection on the GitLab
  instance (Risks & open questions 7);
- a table mapping each #1149 decision and AC to the task here that satisfies it, or to one of the
  three deviations.

**Acceptance Criteria (AC):**

1. Given #1149 D1–D7 and AC1–AC8, then each maps to a task or to an explicit, justified deviation:
   D74.2's `package.json` write-back, D74.7's gate without super_admin, and D74.9's releases kept
   for good (against AC4's "most recent N"). There is no other.
2. Given the ADR, then "experimental" is defined for the module API: no SemVer promise, and a
   breaking change there is a minor bump with a note.
3. Given the ADR, then it cites the GitLab and Conventional Commits sources above and marks
   inferences.
4. Given the ADR, then it states that deleting a tag frees no disk without registry garbage
   collection, and records whether the registry metadata database (online garbage collection) is
   enabled on the instance, or that the owner has not yet said (Risks & open questions 7).
5. Given the ADR, then it defines how an installed version of `0.0.0-development` is treated by the
   upgrade policy (allowed paths, required stops, downgrade), and T74.7 AC6 tests that rule.

**Definition of Done (DoD):**

- [ ] Owner approval recorded; #1149's description links the ADR.

---

### T74.2 — The release job: semantic-release on GitLab, manual, with an rc channel `effort:M` · deps: T74.1

**Goal / why:** Cut releases by pressing a button, with the number and the notes derived from
history.

**Personas:** ⚙️ DevOps · 🔒 Security · 👨‍💻 DX

**Current state:** No release job. Commits already follow `type(scope): summary`
(`memory/commit-conventions.md`), and MRs carry the `breaking-change` label when `spec:diff` flags a
break. `.gitlab-ci.yml`'s workflow rules (lines 40–44) admit only merge-request pipelines and the
default branch, so a tag pipeline, `next` or an `N.N.x` branch never runs. On GitLab (18.9 CE)
there is no `next` branch, no repository tag and no protected tag, and `main` is protected with
Maintainers allowed to push and merge. MR pipelines clone at depth 20.

**Target state:**

- `.releaserc.json` configures `@semantic-release/commit-analyzer` and
  `@semantic-release/release-notes-generator`, both with `preset: "conventionalcommits"` (the
  default `angular` preset does not parse `feat!:`), and `@semantic-release/gitlab`, with no `npm`
  publish and no `git` write-back.
- Branches: `main` for stable, `{ "name": "next", "prerelease": "rc" }` for `-rc.N`, and
  maintenance branches `N.N.x` for D74.5's backports.
- A `release` job on `main`, `next` and `N.N.x` with `when: manual` and `GIT_DEPTH: 0` (the
  analyzer needs every tag and commit since the last release).
- **The token.** GitLab has no token scoped to creating tags and releases only. semantic-release
  creates the tag with `git push`, and checks push rights even under `--dry-run`, so the token needs
  `write_repository`; `@semantic-release/gitlab` needs `api`. It is a project access token (role
  Maintainer) that the owner creates and stores as a masked, protected CI/CD variable (Risks & open
  questions 6). What stops it pushing a branch is branch protection, not its scopes: `main`, `next`
  and `N.N.x` with push set to "No one", and `v*` tags protected to Maintainers (Risks & open
  questions 5).
- On `main`, the job refuses unless `v1.0.0` exists or `RELEASE_STABLE_ENABLED=true` is set: one
  stray click would otherwise cut an immutable `1.0.0` before M75 means to.
- **CI workflow rules** admit, beside today's two: tag pipelines
  (`$CI_COMMIT_TAG =~ /^v\d+\.\d+\.\d+(-rc\.\d+)?$/`), `next`, and `N.N.x` branches. Nothing else.
- `package.json` becomes `"0.0.0-development"`.
- Tag pipelines build and push release images (T74.4).
- **No real release tag is cut in M74** (D74.6). The ACs are shown over fixture histories; the
  first real run is M75 T75.3's `v1.0.0-rc.1`.

**Affected files (likely):** `.releaserc.json` (new), `.gitlab-ci.yml` (the `release` job and the
workflow rules for tags, `next` and `N.N.x`), `package.json`, `package-lock.json` (dev dependencies:
`semantic-release`, `@semantic-release/gitlab`, `conventional-changelog-conventionalcommits`),
`test/unit/release/**` (new: the fixture-repository and workflow-rule tests).

**Acceptance Criteria (AC):**

1. Given commits since the last tag with only `fix:`, when the configured analyzer and notes
   generator run, then the next version is `vX.Y.(Z+1)` and the notes list those commits (#1149
   AC1, minus the write-back). Shown by AC6's test; the job creates the tag and the GitLab release
   from the same configuration, for real first in M75 T75.3 (D74.6).
2. Given a `feat:` commit, then the bump is minor. Given a commit with `!` or `BREAKING CHANGE:`, then
   it is major (#1149 AC2, with T74.3 making the label and the marker agree). Shown by AC6's test.
3. Given a run on `next`, then the next version is `vX.Y.Z-rc.N`. Shown by AC6's test.
4. Given no releasable commits, then the run succeeds and creates nothing, saying so. Shown by AC6's
   test.
5. 🔒 Given the project settings, then `v*` tags are protected (Maintainers); `main`, `next` and
   `N.N.x` are protected with push set to "No one"; the token is a masked, protected variable; and a
   `git push` to `main` with the token is refused. The refusal, the token's role and its scopes are
   recorded in the MR. **This AC depends on Risks & open questions 5** (the owner's GitLab
   settings) **and 6** (the token), and cannot be shown before both are done.
6. Given `.releaserc.json`, then a unit test loads it and runs its commit analyzer and notes
   generator over fixture histories in a temporary repository (the cases of AC1–AC4, AC7 and AC9),
   and fails if the configuration is invalid. It replaces an MR dry run, which cannot work: on a
   merge request semantic-release returns early, and the protected token is absent there.
7. Given `.releaserc.json`, then both plugins use `preset: "conventionalcommits"`, and a fixture
   `feat!:` commit with no footer computes a major.
8. Given no `v1.0.0` tag and `RELEASE_STABLE_ENABLED` unset, when the job runs on `main`, then it
   refuses before semantic-release runs, naming the variable, and creates nothing.
9. Given the configuration, then maintenance branches `N.N.x` are declared (D74.5), and a fixture
   `fix:` on `1.1.x` after `1.3.0` exists computes the next `1.1.Z`.
10. Given the workflow rules, then a pipeline is created for a `v*` tag, for `next` and for an
    `N.N.x` branch, and for no other branch push (a unit test evaluates the rules for each ref).

**Definition of Done (DoD):**

- [ ] AC1–AC4 and AC6–AC10 by unit tests over fixture histories; the evidence is in the MR.
- [ ] AC5 recorded in the MR once the owner has applied the settings and created the token (Risks &
      open questions 5, 6).
- [ ] No tag is cut in M74 (D74.6). The first real run is M75 T75.3's `v1.0.0-rc.1`, a dated DoD
      item there.

**Test notes:** the fixture repository is a temporary `git init` with a local bare remote, so the
analyzer sees real tags and commits and nothing reaches GitLab. The GitLab plugin is left out of
the fixture run; its configuration is checked by loading it.

**Risks / edge cases:** semantic-release's first stable release defaults to `1.0.0`. That is exactly
M75's intent, so no `0.x` configuration is needed. RCs before then are `1.0.0-rc.N`, which is why
AC8's guard exists. `.gitlab-ci.yml` sets `default: interruptible: true`: a release job cancelled
by a newer pipeline could leave a tag without its GitLab release, so the `release` job sets
`interruptible: false`.

---

### T74.3 — Release hygiene checks: the breaking marker and upgrade notes `effort:S` · deps: T74.1, T74.2

**Goal / why:** Make two things impossible to forget:

- **An MR labelled `breaking-change` must carry a breaking commit marker, and vice versa.** The
  label is what reviewers see; the marker is what semantic-release reads.
- **An MR that changes what an operator must do must carry an upgrade note.** That covers a
  migration, an env schema change or a module change.

**Personas:** ⚙️ DevOps · 📊 Product · 👨‍💻 DX

**Current state:** The label exists and `spec:diff` drives it (`docs/api-versioning.md`). No check
links it to commits, and no upgrade-note convention exists. The `spec:diff` CI step already reads
the labels from `$CI_MERGE_REQUEST_LABELS` and the merge base from `$CI_MERGE_REQUEST_DIFF_BASE_SHA`
(`.gitlab-ci.yml:282-298`); an MR pipeline holds no API token. MR pipelines clone at depth 20, and an
MR can be far longer (!291 carries 100 commits). Module manifests are `src/modules/*/module.ts`,
with `dependsOn`.

**Target state:**

- An MR pipeline job `release:hygiene` reads the MR's labels from `$CI_MERGE_REQUEST_LABELS` and
  its commit range from `$CI_MERGE_REQUEST_DIFF_BASE_SHA` to `HEAD`, as the `spec:diff` step does,
  fetching as much history as the range needs.
- Label and `!`/footer must agree.
- If the range adds a folder under `prisma/migrations`, changes `src/config/env.schema.ts`, or
  changes a module manifest's `id` or `dependsOn`, then a file `docs/upgrade-notes/<slug>.md` must
  be added in the range, with front-matter (`kind: migration|env|module`, `action: none|required`)
  and a body.
- The release job puts into the GitLab release the upgrade notes **added** since the previous tag,
  selected with `git diff --diff-filter=A v<prev>..HEAD -- docs/upgrade-notes/` by a local
  semantic-release notes plugin (T74.2's configuration). Nothing is moved by hand, so a forgotten
  move cannot repeat a note in a later release.

**Affected files (likely):** `scripts/release/hygiene.ts` (new), `scripts/release/upgrade-notes.*`
(new: the local semantic-release notes plugin), `.releaserc.json` (T74.2's, gains the plugin),
`.gitlab-ci.yml`, `docs/upgrade-notes/README.md` (new).

**Acceptance Criteria (AC):**

1. Given an MR with the label and no marker, then the job fails naming both. Given a marker and no
   label, then it fails.
2. Given an MR adding a migration and no upgrade note, then it fails naming the migration.
3. Given an upgrade note with `action: required` and an empty body, then it fails.
4. Given an MR touching none of the triggers, then the job passes without requiring anything.
5. Given the release job, then the GitLab release's notes include every upgrade note added since the
   previous tag, grouped by `action`. Shown over a fixture history with T74.2's test (D74.6).
6. Given an MR of more than 20 commits, then every commit in the range is checked (a fixture range
   of 25 commits with the only breaking marker in the first).
7. Given an upgrade note added before the previous tag, then it is not in the next release's notes.

**Definition of Done (DoD):**

- [ ] ACs by unit tests over fixture ranges; one real MR shows the job.

---

### T74.4 — Image tags, OCI labels, and a cleanup policy that keeps releases `effort:M` · deps: T74.2

**Goal / why:** An image per release that nobody can overwrite, labelled with what it is, and kept
for good, with everything that is not a release cleaned (#1149 D3, D4; D74.9).

**Personas:** ⚙️ DevOps · 🔒 Security

**Current state:** `build_and_push_job` pushes `latest` and `cache` on `main`, with OCI labels
`revision`, `source` and `created` (!290). It `needs: test_job`, whose rules
(`.gitlab-ci.yml:301-303`) match branches and MRs, not tags, so the same `needs` in a tag pipeline
fails to create the job; and the workflow rules admit no tag pipeline at all (T74.2). `deploy_stage`
deploys `latest` by name; the manual `deploy_stage_tag` takes a `TAG` and has nothing to point at.
The cleanup policy is `older_than: 90d` with `name_regex: ".*"`, has never fired, and next runs on
2026-10-03. The instance is GitLab 18.9 **Free/CE** (#1216, 2026-09-29): there are no protected
container tags to rely on. The `Dockerfile`'s last expensive layer is
`RUN node scripts/vendor/renderer.mjs`.

**Target state:**

- **`main` builds push `edge`** (renamed from today's `latest`). The pre-existing `latest`, a `main`
  build, is deleted or repointed in this MR, so `latest` never names a non-release image.
- **Tag pipelines push `X.Y.Z`, `X.Y`, `X`, `latest`.** `latest` is stable releases only; rc tags
  push only `X.Y.Z-rc.N`. A rolling tag only moves forward: a backport `1.1.5` released after
  `1.3.0` moves `1.1` only, never `1` or `latest`.
- **Before pushing `X.Y.Z` the job checks the registry.** If `X.Y.Z` exists with
  `org.opencontainers.image.revision` equal to `$CI_COMMIT_SHA`, it skips that push and still moves
  the rolling tags (a re-run after a half push); otherwise it fails. On Free/CE this existence check
  is **the only immutability mechanism**.
- 🔒 **The GitLab release records the image digest.** Without protected container tags, any job
  holding `CI_REGISTRY_PASSWORD`, an MR job included, can push `X.Y.Z`. The deploy jobs compare the
  digest they resolve with the one the release records, and refuse a mismatch.
- **The Dockerfile takes `QUARKINO_VERSION`, `QUARKINO_COMMIT` and `QUARKINO_BUILD_DATE` as build
  args** and bakes them in as `ENV` and OCI labels (`org.opencontainers.image.version`, `.revision`,
  `.created`). The `ARG`/`ENV` lines come after the last expensive layer, so a rebuild that changes
  only them reuses every earlier layer.
- **The build job's `needs: test_job` becomes optional** (`optional: true`), so a tag pipeline,
  where `test_job` does not run, can create it. The tag workflow rule is T74.2's.
- **Cleanup policy:** keep `^(latest|edge|cache|v?\d+\.\d+\.\d+(-rc\.\d+)?|\d+\.\d+|\d+)$`, and
  remove everything else older than 14 days. Release images are kept for good (D74.9); `edge`'s
  superseded images become untagged, and only registry garbage collection reclaims them (T74.1).
- **Stage follows D74.8.** `deploy_stage` deploys the digest of the `edge` image its own pipeline
  pushed; `deploy_stage_tag` resolves a release tag to its digest.

**Affected files (likely):** `.gitlab-ci.yml` (`build_and_push_job` and its optional `needs`, the
tag-pipeline image job, `deploy_stage`, `deploy_stage_tag`; the workflow rules are T74.2's),
`Dockerfile`, `docs/mr/…`, and the GitLab project setting (via `glab api`, recorded).

**Acceptance Criteria (AC):**

1. Given a release `X.Y.Z`, then the registry holds `X.Y.Z`, `X.Y`, `X` and `latest` with the same
   digest, and the image's labels and `ENV` carry `X.Y.Z`, the commit and the build date (#1149
   AC3).
2. Given the same tag pipeline re-run, then if `X.Y.Z` exists with the same
   `org.opencontainers.image.revision` as `$CI_COMMIT_SHA`, the push is skipped and the rolling tags
   still move; otherwise the push of `X.Y.Z` **fails** before overwriting, and the job says why.
3. Given a push to `main`, then only `edge` and `cache` change; `latest` still points at the last
   stable release.
4. Given the cleanup policy's regexes, when they are applied now through the bulk tag-delete API
   (`older_than=1h`) to a registry seeded with a throwaway tag, then the throwaway is removed and
   `latest`, `edge`, `cache` and every release-shaped tag survive (#1149 AC4 as D74.9 amends it,
   demonstrated, not argued). The scheduled policy's `older_than` cannot go below 7 days, so its
   first real run is a dated DoD item.
5. Given `deploy_stage`, then it deploys the digest of the `edge` image this pipeline pushed, and
   `deploy_stage_tag` resolves a release tag to its digest; neither deploys the name `edge` or
   `latest` (D74.8; #535 AC1 stands).
6. Given a backport `1.1.5` released after `1.3.0`, then `1.1` moves to it, and `1` and `latest` do
   not.
7. Given this MR merged, then the pre-existing `latest` (a `main` build) is deleted or repointed.
8. 🔒 Given a release, then the GitLab release records the image digest, and a deploy job given a tag
   whose digest differs from the recorded one refuses.
9. Given the Dockerfile, then the build-arg and `ENV` lines come after the last expensive layer, and
   a rebuild that changes only the commit shows the earlier layers `CACHED`.
10. Given a tag pipeline, then the image job is created although `test_job` does not run there.

**Definition of Done (DoD):**

- [ ] #1149 DoD items 1 and 4 (the interim 🔴 comments in `.gitlab-ci.yml` replaced by what happens).
- [ ] The scheduled cleanup policy's first run after the change is recorded with its date and what
      it removed.

**Test notes:** no release tag exists in M74 (D74.6). Which tags a version moves (AC1, AC2, AC6) is
a pure decision over the registry's existing tags, unit-tested. The push step itself is exercised
against a scratch repository of the project registry with rehearsal versions, which is deleted
afterwards; on the real image path the first release is M75 T75.3's. The deploy jobs run only once
`$STAGE_HOST` is set (#535), so AC5 and AC8 are shown on the job definitions and the digest
resolution until the stage box exists.

**Risks / edge cases:** Renaming today's `latest` to `edge` changes what anything pulling `latest`
receives. The only consumer is `deploy_stage`, which AC5 moves to the `edge` digest in the same MR.
Release images accumulate for good (D74.9); the registry's disk is reclaimed only by garbage
collection on the GitLab instance (Risks & open questions 7).

---

### T74.5 — The version surface `effort:M` · deps: T74.4

**Goal / why:** Answer "what is this instance running?" without SSH, without handing fingerprinting
detail to anonymous callers (#1149 D7).

**Personas:** 🔒 Security · ⚙️ DevOps · 🌐 API

**Current state:** `/health` returns `status` and `timestamp`; `/health/ready` returns dependency
booleans (`src/routes/health/health.routes.ts`). No version is served. Three places already read
`process.env.QUARKINO_VERSION ?? "0.0.0-development"` to stamp what they write
(`src/data/install.ts:295`, `src/data/reference/apply.ts:242`, `src/data/bootstrap/bootstrap.ts:323`),
and `src/plugins/swagger.plugin.ts:54` hardcodes `info.version: "1.0.0"`. Both processes already
log one boot line, `modules=[…]` (`logModuleSelection`, `src/modules/selection.ts:193-198`). The
developer tier is `instance:manage` (`DEVELOPER_CAPABILITIES`,
`src/services/authz/capabilities.ts:372-375`), which `super_admin` never holds
(`src/services/authz/system-roles.ts`). Reference data and recipes are not `Composition.slot()`
(`src/modules/contributions.ts:149`); they keep their own registries. Kernel routes are composed
from the kernel manifest (`src/modules/kernel/module.ts`), and `test/contract/boot-cost.test.ts`
pins the routes per prefix.

**Target state:**

- `src/version.ts` reads the baked `QUARKINO_VERSION`/`QUARKINO_COMMIT`/`QUARKINO_BUILD_DATE`,
  falling back to `0.0.0-development` and `git rev-parse` in development. The three existing
  `QUARKINO_VERSION` reads use it instead.
- `GET /admin/system/info`, gated on `instance:manage` only (D74.7: the existing developer-tier
  gate, no new capability, so additive), returns: version, commit, build date, Node version, the
  last applied migration, the pending and unknown migration counts (`schemaState()`; unknown is the
  rollback mode), the enabled modules each with the feature keys it brings (IDEA-70.1, #1169,
  folded in here), and the upgrade history summary (from T74.8 once it exists).
- `GET /admin/system/extension-points`, behind the same gate, serves the extension-point catalogue
  of the running app: `SLOT_CATALOGUE` (`src/modules/contributions.ts`), and for each open slot the
  entries its composition holds, each with its owner. Reference data and recipes are read from
  `buildReferenceRegistry` and `buildRecipeRegistry`, not from `Composition.slot()`.
  `docs/extension-points.md` is every first-party module's; this is what the instance composed, a
  project's modules included (IDEA-72.1, #1199, folded in here).
- The existing `modules=[…]` boot line of the API and worker is extended with version and commit;
  there is still one line.
- `/health` adds `version` **only** when `EXPOSE_VERSION=true` (default false), and never the
  commit.
- 🔒 `/docs/json` never carries the release version: `info.version` stays the API contract's, not
  the build's.

**Affected files (likely):** `src/version.ts` (new), `src/routes/admin/system/*` (new),
`src/modules/kernel/module.ts` (the kernel manifest's `routes`), `src/modules/selection.ts` (the
boot line), `src/data/install.ts`, `src/data/reference/apply.ts`, `src/data/bootstrap/bootstrap.ts`
(read `src/version.ts`), `src/routes/health/health.routes.ts`, `src/config/env.schema.ts`,
`test/contract/boot-cost.test.ts` (the pinned route counts), `docs/modules-inventory.md` and
`docs/endpoints/**` (regenerated).

**Acceptance Criteria (AC):**

1. Given an image built for `1.2.3`, then `GET /admin/system/info` (as developer) reports `1.2.3`,
   the commit, the build date, the last applied migration name, `pendingMigrations: 0`,
   `unknownMigrations: 0`, and the enabled modules, each with the feature keys it brings (#1149
   AC7; IDEA-70.1, #1169).
2. Given an anonymous caller, an ordinary admin or a `super_admin`, then `/admin/system/info` is
   refused like any other `instance:manage` route (test with each role; D74.7).
3. Given `EXPOSE_VERSION` unset, then `/health` has no `version` field. Given it `true`, then
   `version` appears and `commit` never does.
4. Given a development checkout with no baked version, then the surface reports
   `0.0.0-development` and the local commit, and never fails.
5. Given the endpoint, then it has a rate-limit tier (derived by the policy walk) and an OpenAPI
   schema. `spec:diff` reports it as additive, and `admin.capabilities[]` is unchanged.
6. Given an app built with a module disabled, then `GET /admin/system/extension-points` lists every
   slot of `SLOT_CATALOGUE` and, for each open slot, the composed entries with their owners (reference
   data and recipes from their registries), none of them the disabled module's. It is refused to the
   callers AC2 names, and AC5 holds for it too (IDEA-72.1, #1199).
7. 🔒 Given `/docs/json` from an image built for `1.2.3`, then neither `1.2.3` nor the commit
   appears in it.
8. Given the API and the worker at boot, then each writes one boot line carrying version, commit and
   `modules=[…]`.
9. Given `src/`, then `src/version.ts` is the only reader of `process.env.QUARKINO_VERSION` (a test
   greps for others).

**Definition of Done (DoD):**

- [ ] ACs by endpoint tests; 🔒 review of AC2, AC3 and AC7.
- [ ] #1217's body re-synced from this task (its Target state lacked the feature keys and the
      extension-points bullet).

---

### T74.6 — The `quarkino` CLI `effort:L` · deps: M71, T74.5

**Goal / why:** One small, stable operator tool. Its commands, flags and exit codes are a public
surface (D74.1), so it is designed once and kept small.

**Personas:** ⚙️ DevOps · 👨‍💻 DX · 🔒 Security

**Current state:** M71 T71.10 added `data:install`, `data:upgrade`, `data:sync`, `data:bootstrap`
and `data:recipe` (`package.json`, `scripts/data-lifecycle/*`, `docs/data-lifecycle.md`);
`prisma:seed` is now `data:install --profile dev`, and `prisma.config.ts`'s seed hook runs the same.
The other operations are `bootstrap:secrets`, `dummy`, `demo` and raw `npx prisma migrate deploy`.
The report printers `describeBootstrap`, `describeSync` and `describeApply` live in
`scripts/data-lifecycle/`, outside `tsconfig.build.json`'s `rootDir` (`./src`), so the compiled
CLI cannot import them from there. Install generates a password for the owner and for the
developer when none is given, and a recipe can mint credentials of its own. The app validates
against an operator's languages only inside
`runInComposition(composeUnits(unitsWithLocalesDirectory(…)))`.

**Target state:** `src/cli/` compiled to `dist/cli.js`, and run in the image as
`node dist/cli.js <command>`. Arguments are parsed with Node's `util.parseArgs` (no new
dependency). The report printers move into `src/cli/`, and the `data:*` scripts call the CLI.

| Command                                       | Does                                                                                                                                                                                                |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `install`                                     | preflight (a stub until T74.7) → migrate → `installInstance` (bootstrap + optional `--recipe` list with `--input k=v`) → prints each generated password once (owner, developer, recipe credentials) |
| `upgrade`                                     | T74.8                                                                                                                                                                                               |
| `preflight [install\|upgrade]`                | T74.7, read-only                                                                                                                                                                                    |
| `data:sync`                                   | `syncReferenceData`, printing the report                                                                                                                                                            |
| `recipe list\|plan\|apply\|remove <id\|path>` | M71's engine; a path reads an operator's recipe file                                                                                                                                                |
| `version`                                     | what T74.5 reports, locally (`src/version.ts`)                                                                                                                                                      |
| `secrets:bootstrap [--rotate KEY]`            | M69 T69.5's provisioning                                                                                                                                                                            |

**Exit codes:** 0 success, 1 failure, 2 refused by preflight, 3 usage error. Every command supports
`--json`, which emits one machine-readable document on stdout, with human text on stderr.

**Affected files (likely):** `src/cli/**` (new, including the moved report printers), `package.json`
(`bin`, and the `data:*`, `prisma:seed` and `bootstrap:secrets` scripts), `scripts/data-lifecycle/*`,
`prisma.config.ts` (the seed hook), `tsconfig.build.json`, `Dockerfile`, `.env.example`,
`docs/data-lifecycle.md`, `test/contract/data-lifecycle-page.test.ts`, `DEPLOY-STAGE.md`.

**Sub-tasks:**

- [ ] ST1 Skeleton, parser, exit-code contract, and `--json`.
- [ ] ST2 `install`, `data:sync`, `recipe`, `version`, `secrets:bootstrap` (wrappers over existing
      functions), with `describeBootstrap`, `describeSync` and `describeApply` moved into `src/cli/`.
- [ ] ST3 Migration runner: invoke the **local** Prisma CLI (M73 T73.8), never a registry fetch.
- [ ] ST4 The old npm scripts (`data:*`, `prisma:seed`, `bootstrap:secrets`) become aliases to the
      CLI, or are removed with a note; `docs/data-lifecycle.md` and its page test follow.

**Acceptance Criteria (AC):**

1. Given an empty database, when
   `quarkino install --owner-email o@example.test --recipe corporate-site` runs, then migrations
   apply, reference data syncs, the owner exists, the recipe is applied, and each generated password
   (the owner's, the developer's, any recipe credential) is printed **once** to stderr; with
   `--json`, once each under `credentials[]` on stdout instead. Exit 0.
2. Given the same command again, then it reports `alreadyInstalled` and exits 0, and nothing changes.
3. Given an unknown command or a bad flag, then it exits 3 with usage text.
4. Given `recipe apply ./custom.recipe.json` with an invalid recipe, then it exits 1 naming the path
   inside the recipe.
5. Given any command with `--json`, then stdout is exactly one JSON document that validates against
   `src/cli/output.schema.json`.
6. 🔒 Given any command, then no secret value (env secrets, DB URL password) is printed, except each
   generated password once; with `--json` a password appears only on stdout. A test captures stdout
   and stderr across all commands with fake secrets and greps for them.
7. Given the image, then `node dist/cli.js version` runs without the dev dependencies of the test
   toolchain (the CLI's import graph contains no test code; a test walks the graph).
8. Given `QUARKINO_LOCALES_DIR` holding `de`, when `install --default-locale de` runs, then it
   succeeds: the inputs are validated inside
   `runInComposition(composeUnits(unitsWithLocalesDirectory(…)))`. Without the directory it is
   refused, naming the input (#1218).

**Definition of Done (DoD):**

- [ ] ACs by tests (unit for parsing, integration for commands); `docs/install.md` uses only CLI
      commands; `docs/data-lifecycle.md` names the CLI, and its page test passes.

**Risks / edge cases:** The image keeps full dependencies today (`Dockerfile` comment), so the
Prisma CLI is present. M77's slimmer runtime image must keep the migration runner; that is
recorded there.

---

### T74.7 — Preflight: what an install or upgrade must find before it writes `effort:M` · deps: T74.6

**Goal / why:** Refuse early, with a clear reason, instead of failing half-way.

**Personas:** ⚙️ DevOps · 🔒 Security · 🗄️ Data

**Current state:** The install record is `instance_bootstrap.version` (model `InstanceBootstrap`,
`prisma/schema.prisma`). Every current or adopted instance stores `0.0.0-development` there, since
no image has baked a version yet. `schemaState()` (`src/data/install.ts`) already compares the
migration folder with `_prisma_migrations` both ways and reports `pending`, `unknown` (the database
is newer than the code) and `failed` (a migration started and never finished). The app image has
no Postgres client (the `Dockerfile`'s apt line), so it cannot run `pg_dump`. The boot refuses a
`QUARKINO_LOCALES_DIR` it cannot load.

**Target state:** `quarkino preflight <install|upgrade>` (also the first step of both commands)
checks, read-only:

1. env validates against `env.schema.ts`, with the same validation the API uses;
2. the four generated secrets are present (`JWT_SECRET`, `COOKIE_SECRET`, `OTP_PEPPER`,
   `ENCRYPTION_KEY`);
3. `QUARKINO_MODULES` resolves (M70 T70.3);
4. Postgres is reachable and `server_version_num ≥ 170000`; Redis is reachable and version ≥ 7;
5. **install:** the database is empty, or already installed (reported, not an error); a non-empty
   database that is not an instance is refused.
   **upgrade:** the installed version (the last `instance_upgrades` row where that table exists,
   T74.8; otherwise `instance_bootstrap.version`) allows this target under `release-policy.json`
   (required stops, `minUpgradeFrom`), and **downgrade is refused**. An installed
   `0.0.0-development` follows the rule D-005 defines (T74.1 AC5);
6. migrations, from `schemaState()`: pending ones are listed by name; a `failed` one is refused
   (resolve it first); an `unknown` one is refused, because the database is newer than this image
   (a downgrade);
7. `QUARKINO_LOCALES_DIR`, when set, loads;
8. **upgrade, only when migrations are pending:** a backup is acknowledged. Either
   `--backup-confirmed`, or `--backup-file <path>`, which must exist, be non-empty, start with the
   `PGDMP` header (a custom-format `pg_dump -Fc` file), and be newer than the last recorded upgrade
   or, with none, the install. The CLI never runs `pg_dump`; the compose bundle's `backup` service
   does (T74.9).

**Affected files (likely):** `src/cli/preflight/**` (new), `release-policy.json` (new),
`src/data/install.ts` (`schemaState()`, reused).

**Acceptance Criteria (AC):**

1. Given each failing condition in turn, then preflight exits 2 and names the condition and the fix.
   Nothing is written (query spy: no writes). The cases: env invalid; a generated secret missing;
   `QUARKINO_MODULES` unresolvable; Postgres unreachable; Postgres below 17; Redis unreachable;
   Redis below 7; install on a non-empty database that is not an instance; an upgrade path the
   policy refuses; a downgrade; a `failed` migration; an `unknown` migration; an unloadable
   `QUARKINO_LOCALES_DIR`; pending migrations with no backup acknowledgement.
2. Given an upgrade from `1.2.0` to `2.1.0` with `requiredStops: ["1.9"]`, then it refuses and names
   `1.9` as the next stop.
3. Given a target older than the installed version, then it refuses as a downgrade.
4. Given all conditions met, then it exits 0 and prints the plan: pending migrations and the
   reference-data definitions that will run.
5. Given Postgres 16, then it refuses naming the minimum version.
6. Given an installed version of `0.0.0-development`, then preflight applies the rule D-005 defines
   for it (T74.1 AC5) and says which rule it applied.
7. Given `--backup-file` naming a file that is missing, empty, not a `PGDMP` dump, or older than the
   last recorded upgrade, then it refuses naming which; given a valid dump, it is accepted.
8. Given an upgrade with no pending migrations, then no backup acknowledgement is asked for (T74.9's
   `upgrade` service runs on every start, and must pass on an up-to-date instance).

**Definition of Done (DoD):**

- [ ] ACs by integration tests (Postgres and Redis versions by stubbing the version queries).

---

### T74.8 — Upgrade orchestration: lock, history, notification, and the schema-behind refusal `effort:M` · deps: T74.7, M73

**Goal / why:** An upgrade that cannot run twice at once, leaves a record, tells ops how it went,
and keeps a stale API from running on a schema it does not understand.

**Personas:** ⚙️ DevOps · 🔔 Notifications · 🗄️ Data · 🔒 Security

**Current state:** The stage compose runs a one-shot `migrate` service
(`docker-compose.stage.yml:50-59`). Nothing prevents two upgrades at once, nothing records one, and
an API image newer than its schema starts and fails on its first query. The two-way comparison
exists: `schemaState()` and `assertSchemaCurrent()` (`src/data/install.ts:79-121`) report
`pending`, `unknown` and `failed` migrations by name, and `assertSchemaCurrent`'s advice reads "Run
migrations first (`prisma migrate deploy`)", which `test/integration/install-instance.test.ts`
asserts. `notify()` only enqueues (`src/services/notifications/notify.ts`); the worker delivers.
The ops recipients setting is `ops_notification_emails`
(`src/services/notifications/reference-data.ts`), and ops events live in
`src/services/notifications/events/ops.events.ts`; `seedOpsRecipientsSetting` was deleted with
`prisma/seed`. The API boots through `buildApp({ verifyStoredData: true })` (`src/server.ts`), which
reads stored data before serving.

**Target state:**

- `quarkino upgrade` takes `pg_try_advisory_lock(<constant>)` or exits 1 with "another upgrade is
  running". The lock is held on a **dedicated connection**, not the Prisma pool, and its key
  differs from Prisma Migrate's own advisory lock (`72707369`). The lock dies with its connection,
  so a holder killed with SIGKILL frees it.
- Where `instance_upgrades` exists, it inserts a `running` row before migrating; a `running` row
  left by a run that died is marked `interrupted` by the next run.
- It then runs preflight, `migrate deploy`, `upgradeInstance` (reference sync), completes the
  `instance_upgrades` row (from, to, started, finished, status, migrations applied, the sync
  report's counts), and notifies ops.
- New kernel notification events `system.upgrade_completed` and `system.upgrade_failed`, in
  `ops.events.ts`, go to `ops_notification_emails`, in the ops locale. Because `notify()` only
  enqueues, and the bundle's worker waits for a successful upgrade (T74.9), a queued failure notice
  would never be delivered: the CLI makes sure a failed upgrade's notice reaches ops with no worker
  running, and reports `notification: delivered|queued|skipped|failed`.
- **At API and worker boot**, before `verifyStoredData` reads anything, the check reuses
  `schemaState()`. `pending` or `failed` migrations: the process refuses to start with the message
  "the database is behind this image: run `quarkino upgrade`" (a failed migration is named).
  `unknown` migrations: it starts and logs `schema ahead of code by N (rollback mode)`, which is
  #1149 AC8. `assertSchemaCurrent`'s advice changes to "run `quarkino upgrade`", and T71.10's test
  with it.
- The model reserves #1283's scheduler record (module, queue, key). The worker writes it, since the
  worker is what installs schedulers (`src/worker/start.ts`); #1283 uses it.

**Affected files (likely):** `src/cli/upgrade.ts`, `src/data/upgrade-history.ts` (new model + a
migration + the new-model registry walk, with #1283's record reserved), `src/data/install.ts`
(`schemaState()` reused, `assertSchemaCurrent`'s advice), `test/integration/install-instance.test.ts`
(the advice text), `src/services/notifications/events/ops.events.ts` (two events), `src/server.ts`,
`src/app.ts` (the check before `verifyStoredData`), `src/worker.ts`, `src/worker/start.ts` (boot
check).

**Acceptance Criteria (AC):**

1. Given two `quarkino upgrade` processes started together, then exactly one runs, and the other
   exits 1 without writing.
2. Given a successful upgrade, then one `instance_upgrades` row has status `completed`, and ops
   recipients receive `system.upgrade_completed` naming from, to and the duration.
3. Given a failing migration, then the row says `failed` with the migration name, ops receive
   `system.upgrade_failed`, the exit code is 1, and reference sync did **not** run.
4. Given an API image newer than the database, then it refuses to start with the message above and
   exits 1 (tested by building the app against a database missing the newest migration).
5. Given an API image older than the database (rollback), then it starts, logs rollback mode, and
   serves reads (tested against a database with one extra, additive migration).
6. 🔔 Given no ops recipients configured, then the upgrade still succeeds, the notification is
   skipped with a log line, and `/admin/system/info` shows the latest upgrade.
7. Given the boot check, then it costs one query and adds under 50 ms to boot (the #1148 guard
   counts pairs; this is a separate, measured line in the MR).
8. Given a failed upgrade and no worker running, then the `system.upgrade_failed` notice still
   reaches ops, and the CLI reports `notification: delivered|queued|skipped|failed` (also under
   `--json`).
9. Given the lock, then it is held on its own connection with a key other than Prisma Migrate's
   (`72707369`), and after its holder is killed with SIGKILL the next `quarkino upgrade` takes it at
   once and marks the dead run's `running` row `interrupted`.
10. Given a database with a `failed` migration, then the API and the worker refuse to start naming
    it, and the check runs before `verifyStoredData`.
11. Given `assertSchemaCurrent` on a database behind the build, then its advice reads "run
    `quarkino upgrade`".

**Definition of Done (DoD):**

- [ ] ACs by integration tests; the new model walks the registry checklist.
- [ ] #1283's scheduler record (module, queue, key) is reserved in the model, and the MR names it.

**Test notes:** AC8 runs with no worker started and reads the test mail transport. AC9 kills the
holder's process, not its promise: a timeout in the same process does not drop the connection.

**Risks / edge cases:** The boot check must compare **names**, both directions, never trust
`migrate status` (`memory/`'s lesson; M73 T73.3 invariant 3). `assertSchemaCurrent` refuses
`unknown` migrations too, which install and upgrade need; the boot check therefore reads
`schemaState()` itself, so rollback mode is not refused.

---

### T74.9 — The compose bundle for installs `effort:M` · deps: T74.6, T74.8

**Goal / why:** Give an operator one directory that runs an instance and its install, upgrade and
backup, with nothing else to write.

**Personas:** ⚙️ DevOps · 🔒 Security

**Current state:** `docker-compose.yml` is for local development (Postgres and Redis only).
`docker-compose.stage.yml` runs postgres, redis, a one-shot `migrate` that always runs (lines
50–59), `api` and `worker` for the future stage box (#535). `DEPLOY-STAGE.md` is its runbook.
`secrets:bootstrap` writes `.env` in its working directory (`scripts/bootstrap-secrets.ts`, or
`BOOTSTRAP_ENV_FILE`), which inside a container is the container's own filesystem.
`POSTGRES_PASSWORD` is generated by nothing: the stage compose reads it from a hand-written `.env`.

**Target state:** `deploy/compose/` with:

- `docker-compose.yml`, containing `postgres:17`, `redis:7`, `api`, `worker`, and one-shot
  services. **`upgrade` always runs** (as `docker-compose.stage.yml`'s `migrate` does), because
  Compose refuses a dependency on a service behind an inactive profile. Only `install` and `backup`
  sit behind profiles; `backup` is the `postgres:17` image running `pg_dump -Fc` into a volume, so
  the app image stays slim;
- `.env.example`;
- healthchecks, with `api` and `worker` depending on `upgrade` completing successfully;
- 🔒 secrets: `secrets:bootstrap` runs with the host's `.env` mounted, keeps it at mode 0600, and
  also generates `POSTGRES_PASSWORD`;
- 🔒 install runs as `docker compose run --rm`, so the one-time passwords are not kept in a
  container's log;
- a `README.md` with the five commands an operator needs.

The stage deployment uses the same bundle with an override file, and `docker-compose.stage.yml` is
removed.

**Affected files (likely):** `deploy/compose/**` (new), `docker-compose.stage.yml` (removed),
`DEPLOY-STAGE.md` (folded into `docs/install.md`), `.gitlab-ci.yml` (`deploy_stage` uses the bundle),
`scripts/bootstrap-secrets.ts` (`POSTGRES_PASSWORD`, the `.env` path and mode).

**Acceptance Criteria (AC):**

1. Given a clean host with Docker, when the README's install commands run, then the instance serves
   `/health/ready` with `db` and `redis` true (#1149 AC5), with no step the README does not name.
2. Given `docker compose --profile backup run backup`, then a dump file appears in the backup volume,
   and `quarkino upgrade --backup-file <that file>` accepts it (T74.7).
3. Given `api` started before an `upgrade` completed, then it waits (compose dependency), and with
   the dependency removed it refuses per T74.8 AC4.
4. 🔒 Given the bundle, then Postgres and Redis are not published to the host, the API binds to
   `127.0.0.1` unless overridden, and `.env.example` holds no secret values.
5. Given `docker compose up` with no profile on an up-to-date instance, then `upgrade` runs, exits 0
   with no backup asked for (T74.7 AC8), and `api` and `worker` start after it.
6. 🔒 Given `secrets:bootstrap` run through the bundle, then the host's `.env` holds every generated
   secret, `POSTGRES_PASSWORD` included, at mode 0600, and no secret is left inside a container.
7. 🔒 Given the README's install step, then it runs as `docker compose run --rm`, and afterwards no
   container's log holds a one-time password.

**Definition of Done (DoD):**

- [ ] ACs exercised in CI by T74.10 (the same bundle).

---

### T74.10 — Install, upgrade and rollback tested in CI `effort:L` · deps: T74.8, T74.9

**Goal / why:** Prove on every release, and on every MR that touches the install path, that the
product installs from nothing, upgrades from its previous release, and that the previous release
still runs on the new schema.

**Personas:** 🧪 QA · ⚙️ DevOps · 🗄️ Data

**Target state:** Three CI jobs using the compose bundle with the image under test.

- **`install_test`:** three recipe sets (none; `corporate-site`; `corporate-site` + `shop`) with
  HTTP smoke checks: readiness; owner login; a published page; for the shop, six products listed and
  a checkout quote.
- **`upgrade_test`:** install with the **previous image** and the shop recipe, write data through
  the API (an order, placed as a guest checkout with `checkout_guest_enabled` on, since a customer
  signs in by an e-mail code the job cannot receive; a submission; an edited setting), then
  `upgrade` with the image under test. The smoke checks run, the written data reads back unchanged,
  and the edited setting is not reverted (#1149 AC6).
- **`rollback_test`:** after `upgrade_test`, start the previous image's API against the upgraded
  database, and it serves the smoke reads (#1149 AC8).
- **The previous image** (D74.6) is the newest `v*` tag's image when one exists. Before the first
  release, it is an image built in the job from the stand-in commit D74.6 names (as amended at this
  task), and the job log and the pipeline summary name that commit as the stand-in for a release. The jobs are never
  reported as skipped (`memory/measurement-cross-check.md`: a SKIP must not read as a pass).
- 🔒 **Isolation on the shared host daemon.** Each job sets `COMPOSE_PROJECT_NAME=qc-$CI_JOB_ID`,
  publishes no host port (the smoke checks reach the API over the compose network), and runs
  `docker compose down -v` in `after_script`. The owner password is read from `install --json` and
  never echoed into the job log.

**Affected files (likely):** `.gitlab-ci.yml`, `scripts/ci/smoke.ts` (new),
`scripts/ci/previous-release.ts` (new: the newest `v*` tag, else D74.6's stand-in commit),
`deploy/compose/**` (T74.9's bundle, used as is).

**Acceptance Criteria (AC):**

1. Given an MR touching `prisma/migrations`, `src/data/**`, `src/cli/**`, `src/recipes/**`,
   `src/modules/**` (the first-party recipes live under `src/modules/*/recipes/`),
   `src/services/**/reference-data.ts`, `deploy/**`, `Dockerfile` or `package-lock.json`, then the
   three jobs run; otherwise they run on `main` and on tag pipelines only.
2. Given a migration that drops a column the previous release reads (a contract step shipped too
   early), then `rollback_test` fails. This is the sabotage for D73.3's rule.
3. Given `upgrade_test`, then the edited setting survives the reference sync (M71 D71.2 end to end).
4. Given no `v*` tag, then `upgrade_test` and `rollback_test` build the previous image from D74.6's
   stand-in commit, the job log and the pipeline summary name that commit as the stand-in for a
   release, and the jobs pass or fail on their checks as usual. _Amended 2026-09-29:_ the stand-in is
   the oldest commit that carries the compose bundle and follows the last squash, not the first
   commit carrying the CLI (D74.6).
5. Given the three jobs, then together they finish in under 12 minutes on the current runner
   (measured and recorded; the budget goes into `docs/performance-budget.md`). _Amended
   2026-09-30:_ 25 minutes. The first runner pipeline (7781) spent 7.5 minutes building the image,
   three builds of one context at once; #1299 builds it once and brings the budget back down.
6. 🔒 Given two of these jobs running at once on the shared daemon, then neither sees the other's
   containers or volumes (`COMPOSE_PROJECT_NAME=qc-$CI_JOB_ID`), no host port is published, and
   `after_script` removes the job's containers and volumes, on failure too.
7. 🔒 Given the job logs, then the owner password printed by `install --json` appears in none of them
   (the log is searched for it).

**Definition of Done (DoD):**

- [ ] ACs demonstrated on real pipelines (links in the MR); sabotage AC2 recorded.
- [ ] The commit used as the previous image before the first release is recorded in the MR (D74.6).

**Risks / edge cases:** Runner capacity. The runner's disk and concurrency have bitten this
project before (`memory/wave9-close-out-outcome.md`), so the jobs share one Postgres and Redis per
job and clean their volumes. Building the previous image in the job adds a build to
`upgrade_test`'s time until the first release exists; AC5's budget is measured with it.

---

### T74.11 — Install, upgrade and support documents `effort:S` · deps: T74.1–T74.10

**Goal / why:** The operator's pages, followed once by someone who did not write them (#1149 DoD).

**Personas:** ⚙️ DevOps · 📊 Product

**Target state:**

- **`docs/install.md`:** requirements, the bundle, secrets, `quarkino install` with recipes, first
  login, and what to back up.
- **`docs/upgrade.md`:** the policy (D74.4), preflight, backup, `quarkino upgrade`, reading the
  history, rollback mode and restore, and the removal of a dropped module's job schedulers (#1283's
  page is this one, not a `docs/runbooks/` page).
- **`docs/support-policy.md`:** D74.5, deprecation windows, and how security fixes are announced.
- **`docs/production-checklist.md`:** updated to point at these pages. It keeps
  `npm run fiscal:audit`, `privacy:discharge-erasures` and `locales:check`, which are routine
  operations, not install or upgrade steps, and stay outside the CLI's seven verbs.
- **`DEPLOY-STAGE.md`:** retired.

**Acceptance Criteria (AC):**

1. Given the owner (or another person) following `docs/install.md` on a clean machine, then the
   instance runs, and the notes of anything unclear are fixed in the same MR.
2. Given `docs/upgrade.md`, then the same person upgrades an instance installed from T74.10's
   previous image (the newest `v*` tag's, or before any release D74.6's stand-in commit)
   to the image under test, following only the page. The rc→rc upgrade moves to M75 T75.3 AC5
   (D74.6).
3. Given `docs/install.md` and `docs/upgrade.md`, then every command in them is a CLI command or a
   compose command. There are no raw `prisma` or `npm run` steps.

**Definition of Done (DoD):**

- [ ] Both walkthroughs recorded; #1149 closed with its closing comment linking this milestone's
      MRs and naming the two demonstrations D74.6 moved to M75 T75.3 (the first release on the real
      registry; the rc→rc upgrade, T75.3 AC5).

---

## 🔔 Notifications sweep

- **Ops:** `system.upgrade_completed` and `system.upgrade_failed` (T74.8), kernel events in the ops
  audience (`ops.events.ts`) with en and fa templates, sent to `ops_notification_emails` in the ops
  locale. A failed upgrade's notice reaches ops with no worker running (T74.8 AC8).
- **Users:** none. An upgrade is invisible to end users by design.
- **A new release available:** **not** built. Phoning home is a privacy decision. See IDEA-74.2.

## Found during implementation

- **#1283: remove the job schedulers of a module the build no longer contains** (found in M70
  T70.8). The worker removes a disabled module's schedulers by its manifest, but a module removed
  from the build, or a renamed scheduler key, has no manifest left to say so. It needs a record of
  what was installed. The **worker** installs schedulers at boot (`src/worker/start.ts:81-88`), so
  the worker writes that record (module, queue, key); neither `install` nor `upgrade` does. T74.8's
  model reserves it, #1283 runs after T74.8, and its page is `docs/upgrade.md` (T74.11). Not a
  reconcile of "every undeclared scheduler": that would delete schedules an operator creates at
  runtime. It is labelled `status::backlog` and is not yet in epic #1228's task list; it is added
  there when M74 starts.

## Candidate ideas (pending owner approval — NOT in scope yet)

- **IDEA-74.1: SBOM (CycloneDX) and image signing (cosign)** attached to every release. Enterprise
  buyers ask for both. · M75 or 1.1 · S
- **IDEA-74.2: Opt-in update check** against the GitLab releases API, off by default, shown in
  `/admin/system/info`. · 1.x · S
- **IDEA-74.3: Maintenance mode** during upgrade (API answers 503 with `Retry-After` while the lock is
  held). · 1.x · S
- **IDEA-74.4: Background migrations** (batched data migrations that run after the deploy, with a
  "must finish before the next stop" rule, as GitLab does). Only needed when a table is too large
  for an in-transaction backfill. · when needed · L

## Risks & open questions

1. **The GitLab tier** is answered: Free/CE (#1216, comment of 2026-09-29). There are no protected
   container tags to rely on; T74.4's existence check is the only immutability mechanism, and the
   release's recorded digest guards the deploys (T74.4 AC8).
2. **GitLab 18.9 is outside its security window** (P1, owner action 1). The release machinery
   depends on this GitLab and should run on a maintained version.
3. **The `latest` → `edge` rename** is visible to anything pulling `latest`. Only `deploy_stage`
   does, and it moves to the `edge` digest in the same MR (D74.8).
4. **#535** (the stage box) is still blocked on the owner. M75's rehearsal needs it; M74 does not.
5. **Answered (owner, 2026-09-29): the GitLab settings T74.2 AC5 needs are applied at T74.2's
   start, through the API, with the owner's permission.** `main` push access set to "No one"
   (merges through an MR still work), the same rule for `next` and `N.N.x`, and `v*` tags protected
   to Maintainers. The settings before and after are recorded in the MR. **T74.2 AC5 cannot be shown
   until this is done.**
6. **Answered (owner, 2026-09-29): the semantic-release token is created by the owner when T74.2
   needs it.** A project access token (role Maintainer, scopes `api` and `write_repository`), stored
   as a masked, protected CI/CD variable. Only the owner creates it; its value is never handled by
   anyone working on the milestone. T74.2 is built and tested without it (the fixture-repository
   test, AC6); the owner is asked for it, with the variable's name, at the task's end. T74.2 AC5 needs
   it too. Its first real run is M75 T75.3's `rc.1`.
7. **Asked (owner, 2026-09-29): registry garbage collection on the company's GitLab is unknown.** Whether
   the registry metadata database (online garbage collection) is enabled, or who runs offline
   garbage collection, is not known. The T74.1 ADR records it as unconfirmed and states that garbage
   collection is the GitLab instance administrator's job (T74.1 AC4). With releases kept for good
   (D74.9), deleted tags free disk only through it.
