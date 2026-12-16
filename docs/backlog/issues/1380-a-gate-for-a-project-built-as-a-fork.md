# A gate for a project built as a fork

> Carried over from the previous tracker: issue 1380, opened 2026-10-11. Labels: area::dx, effort::L, persona::dx, persona::qa, priority::medium, type::feature.

## Problem

A project built as an incremental fork (D80.6, `docs/building-a-project.md`) registers its modules in `src/projects/index.ts`. From that moment `npm run gate` is not green in the fork, and cannot be: the core's own suite pins the first-party composition.

- `test/contract/boot-cost.test.ts` pins the routes per prefix and per module.
- The endpoint inventory, the scenario documents, the collection and the bundle map are generated from every registered route, into core files.
- The reference-data fixtures pin what the first-party modules sync.

So a project's CI runs a hand-picked list today: `project:check`, `typecheck`, `lint`, `deps:check`, and its own tests. Everything else the gate holds a core route to (a scenario per endpoint, input bounds, declared statuses, the list contract, pagination, permissions) is not held for a project's routes.

## What is wanted

One command for a fork, `npm run project:gate`, that:

1. runs the guards that are about a route or a table **in general** over the project's modules as well (input bounds, declared statuses reachable, closed schemas, list pagination, key collisions, the model registries, `db:check`);
2. leaves out the guards that are about the core's own inventory (pins, generated documents);
3. runs the project's tests, composed with the modules it names.

## Notes

- Found while writing T80.14 (#1370).
- The guards that scan `src/` already see `src/projects/`; the ones that pin a count are the ones to separate.
- Related: M77 (packaging), which replaces the fork and needs the same split.
