# Contributing to Quarkino Core

Thank you for helping. Quarkino Core is built to be changed safely, by people and by coding agents
alike, and the same rules apply to both.

## Before you start

- Read [`AGENTS.md`](AGENTS.md): the layering, the gate, and the rules every change follows.
- For anything larger than a small fix, open an issue first and describe the problem, not only the
  solution. Design changes cite how mature systems solve the same problem.
- Security problems are never reported in a public issue: see [`SECURITY.md`](SECURITY.md).

## Making a change

1. Fork, then branch from `main` (`fix/short-name`, `feat/short-name`, `docs/short-name`).
2. Set up as in the [README](README.md#getting-started).
3. Write the test first for a bug fix; every change ships with its tests, against the real
   database and Redis the test setup provides.
4. Run what your change can affect (`npm run test:impacted -- --base origin/main`), and the gate
   before you ask for review (`npm run gate`; it prints `The gate passed` at the end).
5. Commit with [Conventional Commits](https://www.conventionalcommits.org): `fix(orders): an
operator may cancel an order`. The release notes are generated from these.
6. Open a pull request (a draft runs no CI; a ready one runs the static checks, about ten minutes): what changed, why, how you proved it, and what it deliberately does not do.
   A change to the API's shape needs a row in `docs/api-versioning.md`.
7. A maintainer adds it to the merge queue, which runs the whole gate on exactly what will land
   and merges it only when the gate is green.

## What we will ask for in review

- Tests that fail without the change.
- No client- or company-specific names, data or branding (`npm run neutrality:check`).
- No hard-coded user-facing text: error codes and the message catalogue (`docs/locales.md`).
- Generated files regenerated, never edited by hand (`npm run gate` names any that are stale).

## Licence

By contributing you agree that your contribution is licensed under the
[Apache License 2.0](LICENSE), the licence of this repository.
