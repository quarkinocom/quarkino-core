# IDEA-82.9 — A module declares the permission its report is gated on

> Carried over from the previous tracker: issue 1454, opened 2026-10-15. Milestone: M82 — Starting a Project on the Core. Labels: area::admin-rbac, area::dx, effort::M, persona::dx, priority::low, type::idea.

## The idea

A module declares the permission its report is gated on, as it already declares its report, its dataset, its category and its capabilities. Today a report's `permission` must be a key of the permission catalogue, and that catalogue is the kernel's own list (`src/services/authz/catalog.ts`): a module's report can only borrow one of the kernel's permissions (the reference module gates its report on `audit.report`).

## Why it is worth doing

A project built as a fork edits no core file (D80.6). Its report is then readable by whoever holds the kernel permission it borrowed, and no role can be given that report alone. The guide says so in step 5, and the Project Handbook lists it under "not possible yet" (T82.9).

## Evidence

Found while writing the Handbook's list of what a project cannot do yet (M82 T82.9, #1431). `defineReport` refuses a permission the catalogue does not hold (`src/services/reports/define.ts`, `isDeclaredPermission`), and the catalogue's resources are declared in the kernel.

**Refs:** #1431, `docs/building-a-project.md` step 5.

## Sketch of the approach

A contribution slot for permission resources (or reports gated on a declared capability), composed like `capabilities`, with a contract test, `experimental`, named for the concept.

## What it depends on

Nothing that is not on `main`.

## Cost of not doing it

A project's report is visible to every role holding the borrowed kernel permission. Nothing breaks; access is coarser than the project may want.

## Decision

- [ ] Approved into a milestone — target: `M<x>`
- [ ] Deferred — revisit after: `M<x>`
- [ ] Declined — reason:
