# T77.5 — `quarkino build`: composing a project

> Carried over from the previous tracker: issue 1252, opened 2026-09-28. Milestone: M77 — Packaging & Distribution for Custom Projects. Labels: area::api-contract, area::dx, area::ops, effort::L, persona::data, persona::dx, persona::qa, type::task.

> **Milestone:** M77 — Packaging & Distribution for Custom Projects · **Breakdown:** [`docs/milestones/M77-packaging.md`](../blob/main/docs/milestones/M77-packaging.md)
> **Depends on:** T77.3, T77.2

## Goal

A project declares modules. The build produces one schema, one migration folder and
one set of manifests, deterministic and checked, so the project runs the same gate the core runs.

**Personas:** 🗄️ Data · 👨‍💻 DX · 🧪 QA

## Target state

`quarkino build` reads `quarkino.config.ts` (`modules: [...]`, local module paths,
options) and writes `.quarkino/build/`:

- schema fragments from the installed packages plus local modules;
- the back-relations per S5;
- merged migrations per S1;
- a generated `modules.ts` that `buildApp`/`startWorker` import.

Then it runs `prisma generate`. The result is deterministic: same inputs, byte-identical output. A
`--check` mode proves the committed build is current.

## Acceptance Criteria

1. Given the sample project, then `quarkino build` then `db:check` pass, and the generated client's
   model count equals kernel + enabled first-party + local models.
2. Given a local module migration that references a kernel column outside the data contract, then
   the build fails naming it.
3. Given two builds of the same inputs, then the outputs are byte-identical.
4. Given a local module declaring `quarkinoCore: "^2.3"` against core 1.x, then the build fails
   naming the range (Vendure-style compatibility at build **and** at boot).

## Definition of Done

- [ ] ACs; `docs/modules.md` gains the project section.

---
