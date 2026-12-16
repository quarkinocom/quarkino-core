# M77 — Packaging & Distribution for Custom Projects

> Carried over from the previous tracker: issue 1260, opened 2026-09-28. Milestone: M77 — Packaging & Distribution for Custom Projects. Labels: area::api-contract, area::dx, area::ops, type::epic.

> **Milestone:** M77 — Packaging & Distribution for Custom Projects · **Breakdown:** [`docs/milestones/M77-packaging.md`](../blob/main/docs/milestones/M77-packaging.md)
> **Not started.**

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

## Tasks

- [ ] #1248 — T77.1 ADR D-006: packaging
- [ ] #1249 — T77.2 Spikes: S1 (out-of-order migrations), S5 (back-relations), S6 (Renovate)
- [ ] #1250 — T77.3 The workspace, and the physical moves into packages
- [ ] #1251 — T77.4 `@quarkino/contracts` and `exports` maps that seal internals
- [ ] #1252 — T77.5 `quarkino build`: composing a project
- [ ] #1253 — T77.6 Publishing: the GitLab npm registry, and builder and runtime images
- [ ] #1254 — T77.7 CI components (`quarkino/ci`)
- [ ] #1255 — T77.8 The project template, and `quarkino new-module --local`
- [ ] #1256 — T77.9 API reports for the module API, in every MR
- [ ] #1257 — T77.10 `apps/reference`: the gate runs on the composed app
