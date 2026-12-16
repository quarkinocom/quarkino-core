# Milestone M77 — Packaging & Distribution for Custom Projects (task breakdown)

**Status:** ✅ **APPROVED by the owner (2026-09-28), deferred per Q77.1:** it starts when a
third custom project is in sight, or a customer needs a source delivery that keeps receiving
updates. Epic #1260. No feature code written.
**Programme:** P1 Core Foundation — 1.x track. Report phase 5.
**Standing rules:** `docs/milestones/lane-contract.md`. **Re-verify before dispatch** (written
against `ef88f165`).

---

## Recap

**From:** after M69–M76 there is one repository that composes itself from modules, releases itself,
installs and upgrades itself, and enforces its boundaries. Two kinds of project can use it:

- **Tier A (no repository)** already works: a corporate site or a standard shop runs the release
  image with `QUARKINO_MODULES` and a recipe.
- **Tier B (a custom project)** cannot yet: a dating app with chat, a marketplace or an AI product
  needs **its own modules and its own npm packages**. Today the only way to add code is to edit
  this repository, which means a fork.

**To:**

- Tier B works **without a fork**. The core publishes versioned packages (`@quarkino/*`, lockstep)
  and a **builder image**.
- A project is a thin repository created from a template: `quarkino.config.ts` lists modules, local
  modules live in `modules/`, recipes live in `recipes/`, and CI is about twenty lines of
  component includes.
- `quarkino build` composes the project's schema, migrations and manifests with the core's.
- Internals are sealed by `exports` maps, and the module API has a machine-checked report in every
  MR.

**Owner's words (2026-09-28):** _«تازه ممکنه پروژه های دیگه خودشونم پکیج های جدید نصب کنن»_.

**Effort:** XL — 10 tasks: 1 S · 6 M · 3 L (T77.3, T77.5 and T77.8 are the long ones). About 4–5
weeks.

**Depends on:** M76 T76.1 and T76.8 (the kernel → module rule is hard, so packages have clean
edges), M74 (releases). **Blocks:** M78.

**When this pays for itself.** The report's break-even for automating this is **three to five custom
projects**. With fewer in sight, the report's alternative holds: after M72, a project can live as an
**incremental fork** (history intact, only new files under `projects/<name>/`, and CI proves no core
file changed). **Approving M77 is therefore a business decision as much as a technical one**, and
it is flagged for the owner (Q77.1).

---

## Entry criteria

- [ ] Owner approval and **Q77.1** answered (build this now, or run projects as incremental forks
      until the third).
- [ ] M76 T76.8 merged.
- [ ] Spike results from T77.2 accepted (it runs first and can stop the milestone).

## Exit criteria (the milestone DoD)

1. A sample project repository **outside** this repository (created from the template, with one
   local module that adds a table, a route, a worker and a recipe) builds an image from
   `core-builder:X.Y.Z`, passes its own tests and the core's contract tests, and deploys with
   `quarkino install`.
2. Every tag publishes `@quarkino/*` packages at one version, and `core-builder` and `core-runtime`
   images.
3. A deep import into a core package's internals fails to compile in the project.
4. The API report for the module API is diffed in every MR, and a change to a `stable` point
   without the label fails.

---

## Q77.1 — for the owner: build packaging now, or run projects as incremental forks until the third?

|                                   | Incremental fork (after M72)                                        | Packages (this milestone)                                         |
| --------------------------------- | ------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Cost now                          | near zero                                                           | 4–5 weeks                                                         |
| Cost per core update, per project | a rebase, conflict-free if no core file was edited (CI proves it)   | a Renovate MR, usually automatic                                  |
| Right when                        | ≤ 2–3 custom projects in the next 12 months                         | ≥ 3 custom projects, or a customer who receives a source delivery |
| Risk                              | the discipline "never edit a core file" is enforced by one CI check | build and publish machinery to maintain                           |

**Recommendation:** build it **when a third custom project is in sight**, or earlier if a customer
needs a source delivery that must keep receiving updates. The report's break-even and the rule of
three agree. Until then, the incremental fork is the documented fallback and costs nothing to
adopt.

**Answered (owner, 2026-09-28):** the recommendation. The milestone is deferred to that trigger,
and its issues carry `status::deferred` until then.

---

## Decisions this milestone's ADR must make (D-006)

| #     | Question                 | Recommendation to test in T77.2                                                                                                                                                                                                                                                                                                    |
| ----- | ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D77.1 | npm workspaces or pnpm   | **pnpm** with a catalog: strict node_modules exposes phantom dependencies, which is exactly what packages need. **Against:** a tooling change for every contributor and CI job.                                                                                                                                                    |
| D77.2 | The package list         | `@quarkino/kernel`, `@quarkino/contracts`, `@quarkino/content`, `@quarkino/commerce`, `@quarkino/engagement`, `@quarkino/cli`; `apps/reference` composes them all                                                                                                                                                                  |
| D77.3 | Lockstep publishing tool | semantic-release computes the one version and a script stamps it on every package, **or** Changesets `fixed` (all packages in one group, bumped together; [Changesets fixed](https://github.com/changesets/changesets/blob/main/docs/fixed-packages.md)). Keep semantic-release unless T77.2 shows the stamping script is fragile. |
| D77.4 | Registry                 | the GitLab **group** npm registry (private, same auth as the code)                                                                                                                                                                                                                                                                 |
| D77.5 | Project template tool    | Copier (`copier update` re-applies template changes three-way; Renovate has a Copier manager; [Copier](https://copier.readthedocs.io/en/stable/updating/)) **vs** a built-in `quarkino new` (one tool fewer, no update story). **Copier**, because template updates matter across N projects.                                      |
| D77.6 | Images                   | `core-builder:X.Y.Z` (toolchain + packages; builds a project) and `core-runtime:X.Y.Z` (Tier A image, all first-party modules). The runtime image **keeps a migration runner** (M74 T74.6 risk).                                                                                                                                   |
| D77.7 | Prisma 8                 | revisit **contract spaces** (one migration history per package) now that the reason to want them exists. Adopt only if GA and the missing features (`$extends`, atomic `increment`, isolation levels) have landed.                                                                                                                 |

---

## What the wider practice says

- **Rails engines** copy migrations into the host with fresh timestamps and namespace their tables
  ([Rails engines](https://guides.rubyonrails.org/engines.html)). **Vendure** generates one
  application-level migration history from core and plugin entities
  ([Vendure migrations](https://docs.vendure.io/guides/developer-guide/migrations/)). → T77.5
  composes at build time. Spike S1 decides whether timestamps are rewritten on copy.
- **Magento prices access to non-API code in the version constraint**: depending on an `@api`
  interface needs a MAJOR constraint, depending on anything else needs a PATCH one
  ([AdobeDocs versioning](https://github.com/AdobeDocs/commerce-php/blob/main/src/pages/development/versioning/dependencies.md)).
  → `exports` maps make internals unreachable instead of merely expensive (T77.4).
- **API Extractor** produces a reviewed `.api.md` report per package, so a change to the public
  surface is a visible diff ([API Extractor](https://api-extractor.com/)). → T77.9.
- **GitLab CI/CD components** are versioned, reusable pipeline pieces included by reference
  ([GitLab components](https://docs.gitlab.com/ci/components/)). → T77.7.
- **The argument against**, from Krüger and Berger (cited in the report): in a platform, releasing a
  change can cost more, because every breaking change reaches N projects. The answers are few
  majors, codemods, the Churn rule (whoever breaks a point migrates its known users) and Renovate.
  Without them, the platform drifts like the per-project forks it replaced.

## What the Quark precedent actually shows

Quark distributed **each module as its own repository** and the owner merged them back because it
was a disaster (grievance 6). Models were published into the app by an artisan command. **The
difference here:** first-party modules stay in **one** repository and are **packaged** for
distribution, the way Laravel and Symfony ship components from a monorepo. Only **projects** get
their own repository. The build composes; nothing is "published into" source.

---

## Task dependency order

```
T77.1  ADR D-006 (D77.1–D77.7, Q77.1)
T77.2  spikes S1, S5, S6            ── can stop the milestone
T77.3  workspace + physical moves   (after T77.1, T77.2)
T77.4  @quarkino/contracts + exports maps           (after T77.3)
T77.5  quarkino build — project composition         (after T77.3)
T77.6  publishing: registry, builder + runtime images   (after T77.3)
T77.7  CI components                                (after T77.6)
T77.8  project template + new-module --local        (after T77.5, T77.7)
T77.9  API reports in MRs                           (after T77.4)
T77.10 apps/reference: the gate on the composed app (after T77.3)
```

**Effort roll-up:** T77.1 M · T77.2 M · T77.3 L · T77.4 M · T77.5 L · T77.6 M · T77.7 M · T77.8 L ·
T77.9 S · T77.10 M.

---

### T77.1 — ADR D-006: packaging `effort:M` · deps: none

**Goal / why:** Decide D77.1–D77.7 with the spikes' evidence, and record Q77.1's answer.

**Personas:** 👨‍💻 DX · ⚙️ DevOps · 📊 Product

**Acceptance Criteria (AC):**

1. Given each decision, then the ADR shows the option, the evidence (spike numbers or citations) and
   the argument against.
2. Given Q77.1's answer, then the ADR records the trigger to (re)start this milestone if it is
   deferred.
3. Given D77.7, then it lists the Prisma 8 conditions and what "adopt" would change in T77.5.

**Definition of Done (DoD):**

- [ ] Owner approval recorded.

---

### T77.2 — Spikes: S1 (out-of-order migrations), S5 (back-relations), S6 (Renovate) `effort:M` · deps: T77.1 (draft)

**Goal / why:** Three unknowns can each sink the approach. Answer them on throwaway branches first.

**Personas:** 🗄️ Data · ⚙️ DevOps

**Target state:** A written report per spike, attached to the ADR:

- **S1:** a migration folder of core migrations plus fake module migrations with **interleaved
  timestamps**, including one **older than migrations already applied**. `migrate deploy` is run on
  a fresh database and on a previous-release database. Record the order, checksum and `migrate
status` behaviour. If out-of-order application is refused or silently skipped, adopt the Rails
  rule: rewrite timestamps on copy.
- **S5:** a project module relating to `User` in two ways. (a) `quarkino build` injects the
  back-relation field into the **copied** kernel schema only. (b) A scalar FK column plus an
  SQL-level constraint, with `db:check` taught to accept it. Measure generate and diff cleanliness.
- **S6:** Renovate on the self-hosted GitLab bumps a private `@quarkino/*` package from the group
  registry and a component include pinned to `$CI_SERVER_FQDN`, and runs `postUpgradeTasks`. Record
  a green MR with no human edit.

**Acceptance Criteria (AC):**

1. Given S1, then the report states the rule the build adopts, with the observed behaviour quoted.
2. Given S5, then one option yields clean `generate` and `migrate diff --exit-code 0`, and it is
   chosen, or the milestone stops with the reason.
3. Given S6, then a Renovate MR on a sample project is green and merge-ready without edits.

**Definition of Done (DoD):**

- [ ] Three reports in `docs/decisions/D-006-packaging/spikes/`.

**Risks / edge cases:** If S5 fails both ways, project modules cannot relate to kernel models through
Prisma relations. The fallback is ids plus service calls, recorded as a limitation. It is not a
blocker for modules that only add their own tables.

---

### T77.3 — The workspace, and the physical moves into packages `effort:L` · deps: T77.1, T77.2

**Goal / why:** Move files into the package layout D77.2 names, with behaviour unchanged, using the
path-guard list M70 T70.7 produced.

**Personas:** 👨‍💻 DX · 🧪 QA

**Current state:** One package. Only `newsletter` has moved (`src/modules/engagement/newsletter/`,
M70 T70.7). That move produced the list of every path-based guard to update.

**Target state:** `packages/{kernel,contracts,content,commerce,engagement,cli}` and `apps/reference`,
with pnpm (if D77.1), TypeScript project references, and the gate running from the root.

**Sub-tasks:**

- [ ] ST1 Workspace tooling and CI caching.
- [ ] ST2 Move packages one at a time (engagement → content → commerce → kernel), each its own MR
      with `openapi.json` byte-identical and the gate green.
- [ ] ST3 Path-based guards updated per M70 T70.7's list, each sabotage-checked on the new path.

**Acceptance Criteria (AC):**

1. Given each move MR, then `openapi.json` is byte-identical, the test count is equal, and `git log
--follow` works on moved files.
2. Given each path-based guard, then it is sabotage-verified on the new layout (it still fails when
   its subject is broken).
3. Given the workspace, then a package importing another package's internal path fails `tsc`
   (project references plus `exports`, completed in T77.4).

**Definition of Done (DoD):**

- [ ] ACs per MR; CI time recorded before and after (moves must not cost more than the noise band).

---

### T77.4 — `@quarkino/contracts` and `exports` maps that seal internals `effort:M` · deps: T77.3

**Goal / why:** What a project may use is exported; everything else is unreachable. This is the
compiler enforcing Magento's rule 8.5 instead of review.

**Personas:** 👨‍💻 DX · 🔒 Security · 🌐 API

**Target state:**

- `@quarkino/contracts` exports extension-point ids and types, event and filter types, manifest and
  recipe types, and the data-contract types.
- Every package's `package.json` `exports` lists only its public entry points.
- A project's lint rule warns on any `@quarkino/*/…` deep path, then errors (the Dynamics 365
  soft-then-hard sealing).

**Acceptance Criteria (AC):**

1. Given a project importing `@quarkino/commerce/src/services/…`, then resolution fails
   (`ERR_PACKAGE_PATH_NOT_EXPORTED`) at build.
2. Given `@quarkino/contracts`, then it has no runtime dependency on any other `@quarkino/*` package
   (a test on its `package.json` and its import graph).
3. Given the extension-point catalogue, then every `stable` point's types are exported from
   contracts.

**Definition of Done (DoD):**

- [ ] ACs.

---

### T77.5 — `quarkino build`: composing a project `effort:L` · deps: T77.3, T77.2

**Goal / why:** A project declares modules. The build produces one schema, one migration folder and
one set of manifests, deterministic and checked, so the project runs the same gate the core runs.

**Personas:** 🗄️ Data · 👨‍💻 DX · 🧪 QA

**Target state:** `quarkino build` reads `quarkino.config.ts` (`modules: [...]`, local module paths,
options) and writes `.quarkino/build/`:

- schema fragments from the installed packages plus local modules;
- the back-relations per S5;
- merged migrations per S1;
- a generated `modules.ts` that `buildApp`/`startWorker` import.

Then it runs `prisma generate`. The result is deterministic: same inputs, byte-identical output. A
`--check` mode proves the committed build is current.

**Acceptance Criteria (AC):**

1. Given the sample project, then `quarkino build` then `db:check` pass, and the generated client's
   model count equals kernel + enabled first-party + local models.
2. Given a local module migration that references a kernel column outside the data contract, then
   the build fails naming it.
3. Given two builds of the same inputs, then the outputs are byte-identical.
4. Given a local module declaring `quarkinoCore: "^2.3"` against core 1.x, then the build fails
   naming the range (Vendure-style compatibility at build **and** at boot).

**Definition of Done (DoD):**

- [ ] ACs; `docs/modules.md` gains the project section.

---

### T77.6 — Publishing: the GitLab npm registry, and builder and runtime images `effort:M` · deps: T77.3

**Goal / why:** Every release produces what projects consume.

**Personas:** ⚙️ DevOps · 🔒 Security

**Target state:** Tag pipelines publish all `@quarkino/*` packages at the release version to the
group registry, and build `core-builder:X.Y.Z` and `core-runtime:X.Y.Z` with M74's tag scheme and
OCI labels. Provenance: the image labels carry the package versions.

**Acceptance Criteria (AC):**

1. Given a release, then every package exists at exactly that version, and a sample project installs
   them with the group registry token.
2. Given a republish of the same version, then it fails (registries refuse; the job treats that as
   an error, never a skip).
3. Given `core-runtime`, then `QUARKINO_MODULES=content` works exactly as the M74 image did (Tier A
   is unchanged).

**Definition of Done (DoD):**

- [ ] ACs on the real registry.

---

### T77.7 — CI components (`quarkino/ci`) `effort:M` · deps: T77.6

**Goal / why:** A project's pipeline is about twenty lines of includes, versioned with the core.

**Personas:** ⚙️ DevOps · 👨‍💻 DX

**Target state:** A `quarkino/ci` project publishing components: `build` (from `core-builder`),
`test` (project tests plus core contract tests), `migrate-check` (`db:check`), `deploy-compose`
(M74's bundle and `quarkino upgrade`), and `smoke`. Each is pinned by version.

**Acceptance Criteria (AC):**

1. Given the sample project's `.gitlab-ci.yml` of includes only, then a pipeline builds, tests,
   checks and deploys it to a test host.
2. Given a component version bump, then Renovate (S6) opens the MR.

**Definition of Done (DoD):**

- [ ] ACs on a real pipeline.

---

### T77.8 — The project template, and `quarkino new-module --local` `effort:L` · deps: T77.5, T77.7

**Goal / why:** Starting a custom project takes minutes. A new module is generated with every
registry entry it owes, so "nothing in the authoring path asks" stops being true
(`memory/new-model-registry-checklist.md`).

**Personas:** 👨‍💻 DX · 🔒 Security

**Target state:**

- A Copier template (D77.5) produces `quarkino.config.ts`, `modules/`, `recipes/`, `.gitlab-ci.yml`
  (includes), `renovate.json` (extends the org preset), `Dockerfile` (`FROM core-builder`),
  `.env.example` and a README.
- `quarkino new-module --local <id>` generates:
  - a manifest;
  - a schema fragment with a prefixed table carrying `organization_id` and a composite FK;
  - a migration folder with the naming and the `depends-on` header;
  - `contributes.models` classifications (scoping, personal data, retention, export) and a leakage
    row factory;
  - `en` and `fa` catalogues;
  - a capability;
  - a route with a rate-limit tier;
  - a contract-test skeleton.

**Acceptance Criteria (AC):**

1. Given `copier copy` then `quarkino new-module --local sample`, then the project's pipeline passes
   with no hand edit.
2. Given the generated module with its `scoped-tables` classification deleted, then the project's
   gate fails (the M72 T72.7 guard runs in projects too).
3. Given `copier update` after a template change, then the project receives it with a three-way merge,
   and conflicts show inline.

**Definition of Done (DoD):**

- [ ] ACs; the template has its own CI (generate a project, run its pipeline).

---

### T77.9 — API reports for the module API, in every MR `effort:S` · deps: T77.4

**Goal / why:** A change to the surface projects build on is visible in review as a diff, not
discovered by a project's broken build.

**Personas:** 🌐 API · 👨‍💻 DX

**Target state:** API Extractor reports (`*.api.md`) for `@quarkino/contracts` and each package's
public entry, committed. CI fails if a report changes without being regenerated. A change to a
`stable` point's signature without the `breaking-change` label fails T74.3's hygiene check.

**Acceptance Criteria (AC):**

1. Given a signature change in contracts, then the MR shows the `.api.md` diff, and CI fails until it
   is regenerated.
2. Given a removed `stable` export without the label, then hygiene fails.

**Definition of Done (DoD):**

- [ ] ACs, each sabotage-verified; the reports are committed and regenerated by one script.

---

### T77.10 — `apps/reference`: the gate runs on the composed app `effort:M` · deps: T77.3

**Goal / why:** The core's gate must test what projects get: the composed application, not the
packages one by one.

**Personas:** 🧪 QA · ⚙️ DevOps

**Target state:** `apps/reference` composes every first-party package through the same build path a
project uses. The whole gate (typecheck, lint, the suite, generators, `spec:diff`, `db:check`,
`deps:check`, `neutrality:check`) runs from it.

**Acceptance Criteria (AC):**

1. Given the gate, then its command list and results equal the pre-M77 gate's, run from
   `apps/reference`.
2. Given a package change that breaks the composed app but not the package's own tests, then the
   gate fails. A sabotage case is recorded.

**Definition of Done (DoD):**

- [ ] ACs; the gate's log `The gate passed` line comes from `apps/reference`, and the suite count is
      unchanged.

---

## 🔔 Notifications sweep

No product notifications. Renovate MRs and CI results notify through GitLab as usual.

## Candidate ideas (pending owner approval — NOT in scope yet)

- **IDEA-77.1: A fleet list** (`fleet.yaml`: project → version → environment) and a fan-out job that
  opens upgrade MRs in every project on a security release. · M78 · M
- **IDEA-77.2: Codemods** shipped with majors (`quarkino migrate-code <from> <to>`), the Churn rule
  in tooling. · first major after 1.0 · M

## Risks & open questions

1. **Q77.1** decides whether this runs now.
2. **Spike S5** can limit what project modules may relate to (T77.2 risk).
3. **CI cost** of packages and a composed reference app. It is measured per MR in T77.3.
