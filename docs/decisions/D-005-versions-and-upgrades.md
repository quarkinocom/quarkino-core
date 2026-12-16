# D-005 — Versions, releases and upgrades: what a version promises, and how an instance moves

- **Status:** accepted. D74.1–D74.5 were approved by the owner with the M74 breakdown on 2026-09-28.
  D74.6–D74.9 were taken at the M74 pre-check on 2026-09-29, on the owner's standing mandate to
  decide what the product and technical lenses can settle, and are read in the M73–M74 merge
  request.
- **Author:** Quarkino Core maintainers
- **Date:** 2026-09-29
- **Issue:** #1213 · **Milestone:** M74, T74.1 · **Source issue:** #1149 (D1–D7, AC1–AC8)
- **Breakdown:** `docs/milestones/M74-release-engineering.md` keeps the options and the evidence.
  This document keeps the decisions, the reasons, and the task that implements each.

## The question

Until now there has been no release: `package.json` says `0.0.0-development` and means nothing (versions come from tags), the registry
holds `latest` (whatever `main` last built) and `cache`, and installing or upgrading an instance is
a sequence of commands run by hand. #1149 asked what a version is, who cuts one, which image tags
exist, how an instance is installed and upgraded, and how anyone learns what an instance runs. The
owner's direction (2026-09-28) was a product operated like GitLab: releases, installs and upgrades
that an operator can follow.

Evidence is marked **[measured]** (this repository), **[cited]** (a linked source), or
**[inference]** (reasoning from those, nothing more).

## Decisions

### 1. What SemVer protects (D74.1)

A release's version promises compatibility for:

- the HTTP API: `openapi.json`, classified by `spec:diff`, and `docs/api-versioning.md`;
- environment variables;
- CLI commands, flags and exit codes (the `quarkino` CLI, T74.6);
- settings keys and feature keys;
- the recipe schema;
- the data contract, `docs/data-contract.md` (M73 T73.4);
- the extension points the catalogue marks `stable`, `docs/extension-points.json` (M76 T76.7).
  None is yet: see the next paragraph but one.

**MAJOR** follows #1149 D1: a release containing a merge request labelled `breaking-change`, or a
commit marked `!` or `BREAKING CHANGE:`, is a major. T74.3 keeps the label and the marker in step.

**The module API is experimental until M77.** "Experimental" means: no SemVer promise. A change
that breaks a module (the manifest, `contributes`, the extension points, the module migration
conventions) is released as a **minor**, and its release notes carry an upgrade note saying what a
module author must change (T74.3). M77 decides when the module API joins the list above.

M76 T76.7 gave that decision its unit. The module API is no longer one thing that is experimental
or not: each extension point carries its own stability, and `release:hygiene` refuses a merge
request that removes a `stable` or `deprecated` one without a breaking marker, and asks one that
removes an `experimental` one for a `module` note. D-002 names the eleven slots proposed to become
stable first.

### 2. One version, cut by a human, numbered by the commits (D74.2)

Every part of the product (API, worker, CLI, migrations, reference data) carries one lockstep
version. `semantic-release` with `@semantic-release/gitlab` derives the number and the notes from
Conventional Commits, and runs from a **manual** job on `main`, so a person decides when; `next`
cuts `X.Y.Z-rc.N` prereleases (T74.2). Maintenance branches `N.N.x` carry backports (§5).

**Since the move to GitHub (December 2026)** the same rules run in `.github/workflows/release.yml`
with `@semantic-release/github` ([`releasing.md`](../releasing.md)): a person runs the workflow;
`main` cuts the candidates `X.Y.Z-rc.N`, a `stable` branch cuts the stable releases, and `N.N.x`
the backports. The public line starts at `1.0.0` (its first release is `1.0.0-rc.1`); the private
line that reached `2.0.0-rc.6` before the move is history, and nothing upgrades from it.

**Deviation from #1149 AC1:** the version is **not** written back into `package.json`, which
becomes `"0.0.0-development"`, semantic-release's convention for a package whose version lives in
its tags. The **tag** is the source of truth, and the build bakes it into the image (T74.4) and the
version surface (T74.5). A write-back commit needs a CI token that can push to protected `main`: a
supply-chain risk, for a number nothing reads from `package.json`. **[cited]**
([semantic-release FAQ](https://semantic-release.gitbook.io/semantic-release/support/faq))

### 3. Image tags, and what a deploy pins (D74.3, D74.8)

| Tag                   | Meaning                                                                                     |
| --------------------- | ------------------------------------------------------------------------------------------- |
| `X.Y.Z`, `X.Y.Z-rc.N` | Immutable. A second build of the same version fails before overwriting it.                  |
| `X.Y`, `X`            | Roll forward to the newest stable release of that line; a backport moves only its own line. |
| `latest`              | The newest **stable** release.                                                              |
| `edge`                | `main`'s head: what `latest` meant until M74.                                               |
| `cache`               | The build cache.                                                                            |

**A deploy pins a digest, or `X.Y.Z`, never `latest` or `edge`.** Stage keeps deploying `main`'s
head: `deploy_stage` deploys the **digest** of the `edge` image its own pipeline pushed, and
`deploy_stage_tag` deploys a release tag resolved to its digest (D74.8). On GitLab Free/CE there are
no protected container tags, so the release job's existence check is the only thing that keeps
`X.Y.Z` immutable, and the GitLab release records the image digest so a deploy can refuse a tag
that no longer matches it (T74.4). On GitHub the release workflow keeps the same rule: it tags the
tested digest, refuses an existing `X.Y.Z` that names another digest, and publishes `edge` nowhere
yet (GHCR, and Docker Hub as a mirror; [`releasing.md`](../releasing.md)).

### 4. Upgrade paths, and `release-policy.json` (D74.4)

Within a major, any release upgrades directly to the newest. Crossing a major requires a stop at
the **last minor of the previous major**. A squash of the migration history happens only behind
such a stop (D-004 rule 9), so every instance has applied the squashed range before its files
disappear.

The policy is data, `release-policy.json` at the repository root, baked into the image. The
**target** image's policy decides, because it is the one that knows what it requires:

```json
{
  "minUpgradeFrom": "1.0.0",
  "requiredStops": ["1.9"]
}
```

- `requiredStops`: minor lines, `"X.Y"`. An upgrade from installed `a` to target `b` is refused
  when a stop `S` has `a < S.0` and `b` beyond the `S` line; preflight names `S` as the next stop.
  From `1.2.0` to `2.1.0` with `["1.9"]`: refused, "upgrade to the newest 1.9 first" (T74.7 AC2).
- `minUpgradeFrom`: the oldest installed version the target upgrades from at all.
- Versions compare by SemVer precedence, so `1.0.0-rc.2` is before `1.0.0` **[cited]**
  ([SemVer 2.0.0 §11](https://semver.org/#spec-item-11)).

### 5. The support window (D74.5)

The newest minor receives everything. Security fixes are backported to the **two previous minors**,
on their `N.N.x` maintenance branches. That is GitLab's window, the model the owner named **[cited]**
([GitLab maintenance policy](https://docs.gitlab.com/policy/maintenance/)). There is no LTS line
until a paying customer needs one. The target cadence is a monthly minor, with patches as needed.

### 6. No downgrade; what rollback means

**A downgrade is refused:** preflight refuses a target older than the installed version, and a
database holding a migration the image does not know (T74.7). There are no down migrations to run:
#1149 measured 9 of 287 migrations with a `down.sql`, and the squash (M73 T73.6) keeps only each
folder's `migration.sql`.

**Rollback** means one of two things:

1. **Deploy the previous image on the expanded schema** (#1149 AC8). It works because a release's
   migrations are readable by the previous release's code: a minor carries expand-only migrations,
   and a destructive statement ships a release after the code stopped using the old shape, with its
   `-- contract-of:` header (D-004 rule 9, `db:check` invariant 6, `docs/migrations.md`). An API or
   worker image older than its database starts, with a warning, in rollback mode (T74.8); T74.10
   tests it on every release.
2. **Restore the backup** taken before the upgrade. Preflight asks for one whenever migrations are
   pending (T74.7), and the compose bundle's `backup` service takes it (T74.9).

### 7. A development build's version: `0.0.0-development`

A build that is not a release (a local checkout, `edge`, a branch image) carries the version
`0.0.0-development`. Every instance installed before the first release stores it in
`instance_bootstrap.version` **[measured]** (`src/data/bootstrap/bootstrap.ts`), and stage, which
deploys `edge`, will go on recording it after releases exist.

`0.0.0-development` has **no place in the release order.** SemVer would put it before every release
**[cited]** (§11 again), which would make any release a legal upgrade from any development install,
including one whose migration history a squash has since replaced. So the upgrade policy treats it
apart:

- **The installed version** is the most recent **release** version the instance has recorded: the
  newest `instance_upgrades` row whose version is a release (T74.8), else
  `instance_bootstrap.version`. Rows written by development builds are skipped. An instance that
  has recorded no release is a **development install**.
- **A development install** is judged by its migration history, not by a version: required stops,
  `minUpgradeFrom` and the downgrade-by-version rule do not apply. The upgrade is allowed when every
  migration the database has applied is in the target's folder (`schemaState()` reports no
  `unknown` one), and refused otherwise. A database from before a squash therefore cannot be
  upgraded in place; before 1.0 such databases are recreated (D-004 rule 10), and after 1.0 a
  squash sits behind a required stop that a development install never reaches.
- **A development target** (installing `edge` onto an instance) follows the same rule: the history
  decides. The instance's installed release version, as defined above, does not change.
- Preflight says which rule it applied: "installed version 0.0.0-development: a development install,
  checked by its migration history". T74.7 AC6 tests both directions.

**[inference]** The rule gives stage, the one long-lived instance that alternates between releases
and `edge`, a coherent history: its release upgrades are checked against the last release it ran,
and its `edge` deploys against the migrations it holds.

**Addendum, 2026-10-15 ([D-009](D-009-starting-a-project.md), D82.6; M82 T82.6).** A project's
build carries the core release with build metadata, `2.0.0+trial.7`, and is a release here: the
installed version may be one, and the policy reads its core part, because SemVer ignores build
metadata for precedence **[cited]** ([SemVer 2.0.0 §10](https://semver.org/spec/v2.0.0.html)). So
the stops and the downgrade rule hold for a project as for the core, and two builds of one core
release are equal; the newer one's migrations are pending ones. A version whose metadata is outside
§10's alphabet is no release, and the rule above applies to it.

### 8. Retention, and what deleting a tag frees (D74.9)

**Release images are kept for good**: the release-shaped tags, the rolling tags, `edge` and `cache`
are kept, and every other tag (merge-request and branch images) is removed after 14 days by the
project's cleanup policy (T74.4).

**Deviation from #1149 AC4** ("the most recent N release tags survive"): installs pin exact
versions, and a deleted release image breaks both a rollback and a fresh pull of the version an
operator runs.

**Deleting a tag frees no disk by itself.** The registry keeps the image's layers until **registry
garbage collection** runs: online, when the instance runs the registry metadata database, or
offline otherwise, run by the GitLab instance administrator **[cited]**
([registry administration](https://docs.gitlab.com/administration/packages/container_registry/),
[reducing registry storage](https://docs.gitlab.com/user/packages/container_registry/reduce_container_registry_storage/)).
`edge`'s superseded images become untagged, and only garbage collection reclaims them.

**On the company's GitLab, unconfirmed.** Whether the registry metadata database is enabled, or who runs
offline garbage collection, is not known: the owner was asked on 2026-09-29 and did not know. Until
the instance administrator answers, tag cleanup keeps the tag list short and the disk it frees is
not assumed.

## #1149, decision by decision

Each of #1149's decisions and acceptance criteria maps to the task that satisfies it, or to one of
the three deviations above. There is no other.

| #1149 | What it asked                                   | Satisfied by                                                                                                                               |
| ----- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| D1    | SemVer; `breaking-change` means MAJOR           | §1; T74.2 AC2 (the analyzer), T74.3 AC1 (label and marker agree)                                                                           |
| D2    | a manual semantic-release job on `main`         | §2; T74.2 (the job, the rc channel, the `1.0.0` guard); **deviation: no `package.json` write-back**                                        |
| D3    | `X.Y.Z` immutable, rolling `X.Y`, `X`, `latest` | §3; T74.4 AC1–AC3, AC6–AC8; stage pins a digest (D74.8, T74.4 AC5)                                                                         |
| D4    | a cleanup policy that fires                     | §8; T74.4 AC4; **deviation: releases kept for good (D74.9)**                                                                               |
| D5    | an executable install                           | T74.6 (`quarkino install`), T74.7 (preflight), T74.9 (compose bundle), T74.11 (`docs/install.md`)                                          |
| D6    | an update, and the migration rule               | §4, §6; T74.8 (upgrade), T74.9, T74.11 (`docs/upgrade.md`); the rule: D-004 rule 9, `db:check` invariant 6 and `docs/migrations.md` (M73)  |
| D7    | a version surface, not anonymous                | T74.5 (`/admin/system/*`, `/health` without version by default); **deviation: `instance:manage` only, without super_admin (D74.7)**        |
| AC1   | a release with a tag, notes, `package.json`     | T74.2 AC1, AC6, AC7 (a fixture-repository test; the first real run is M75 T75.3, D74.6); **deviation: the `package.json` write-back (§2)** |
| AC2   | `breaking-change` → MAJOR                       | T74.2 AC2; T74.3 AC1                                                                                                                       |
| AC3   | the four tags, `X.Y.Z` never overwritten        | T74.4 AC1, AC2; on the real registry at M75 T75.3's `v1.0.0-rc.1` (D74.6)                                                                  |
| AC4   | the cleanup policy, demonstrated                | T74.4 AC4 (applied through the bulk-delete API to a seeded tag); **deviation: "most recent N" (D74.9)**                                    |
| AC5   | a fresh install by the document                 | T74.9 AC1; T74.10 (`install_test`); T74.11 AC1                                                                                             |
| AC6   | an update by the document, data intact          | T74.10 (`upgrade_test`, AC3); T74.11 AC2                                                                                                   |
| AC7   | version, commit, last migration                 | T74.5 AC1, AC4                                                                                                                             |
| AC8   | the previous `X.Y.Z` starts on the new schema   | §6; T74.8 AC5 (rollback mode); T74.10 (`rollback_test`, AC2)                                                                               |

The **deviations** are three: the `package.json` write-back (§2, D74.2), the version surface
without super_admin (D74.7), and releases kept for good against "the most recent N" (§8, D74.9).

#1149's definition of done maps the same way:

- **3, 4 and 8 against the real registry and a real instance:** 4 in T74.4 AC4, 8 in T74.10, and 3
  at M75 T75.3's first real release (D74.6).
- **The install and update documents, each followed once by someone who did not write them:**
  T74.11 AC1 and AC2; rc to rc moves to M75 T75.3 AC5.
- **The migration rule written where migrations are written:** `docs/migrations.md` and `db:check`
  (M73 T73.3, T73.7).
- **`.gitlab-ci.yml`'s interim comments replaced, and #535 checked:** T74.4.

## What the wider practice says

- **GitLab** enforces required upgrade stops so that background migrations finish before a later
  release depends on them **[cited]** ([upgrade paths](https://docs.gitlab.com/update/upgrade_paths/)).
  → §4. **[inference]** Our stops can be rarer, because we have no background migrations yet; a
  squash is the one thing that forces one.
- **GitLab's maintenance policy** is the window §5 adopts **[cited]**
  ([maintenance](https://docs.gitlab.com/policy/maintenance/)).
- **Conventional Commits** decide the bump from the commit type, and `!` or a `BREAKING CHANGE:`
  footer means MAJOR **[cited]** ([Conventional Commits 1.0.0](https://www.conventionalcommits.org/en/v1.0.0/)).
  `@semantic-release/gitlab` publishes GitLab releases on self-hosted instances **[cited]**
  ([semantic-release/gitlab](https://github.com/semantic-release/gitlab)). **The argument against:**
  fully automatic releases on every merge take away the human "when"; #1149 D2 chose a manual
  trigger, and §2 keeps it.
- **A registry keeps layers until garbage collection** **[cited]** (§8's sources). → §8.
- **Fingerprinting.** **[inference]** A public build commit or exact version helps an attacker
  choose an exploit, which is why #1149 D7 asked for the surface not to be anonymous. → T74.5 keeps
  `/health` free of version detail unless `EXPOSE_VERSION` is set.
