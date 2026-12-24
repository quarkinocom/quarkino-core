---
name: definition-of-done
description: The Definition of Done (DoD) gates — task-level, milestone-level, and per-commit checklists that must pass before anything is marked complete. Use before closing any sub-task or milestone, and as the final review gate before committing.
---

# Definition of Done (DoD)

Nothing is "done" until its gate passes. Do not skip items.

## Task / sub-task DoD
- [ ] `typecheck` clean (`tsc --noEmit`, strict) and `lint` clean (`eslint --max-warnings=0`); Prettier-formatted.
- [ ] Tests exist and are green; test-first honored for bugfixes (regression test) and core logic; coverage gate met (see `testing`).
- [ ] No `any`, no floating promises, typed errors (`AppError`), no swallowed errors.
- [ ] **Security (🔒):** all input validated at the boundary; no secrets in code/git/logs/URLs; passwords hashed (argon2); authorization checked server-side from the DB, not from client token claims; least privilege.
- [ ] **Architecture:** layered (Routes→Controllers→Services→Repositories→Prisma); services thin/single-responsibility; queue jobs idempotent; external calls behind adapters.
- [ ] **Personas:** every affected hat's concern addressed (see `personas`).
- [ ] Comments explain *why*; no commented-out/dead code; **no AI reference anywhere in code**.
- [ ] Docs updated if behavior changed.
- [ ] **Journeys and screens:** an endpoint added, or changed in shape or meaning, is told in its user journey (`docs/journeys/`, `manifest.json`) and, under `/admin`, in its screen (`docs/admin-panel/screens.md`, `screens.json`), in the same pull request, with a `###` note in `docs/api-versioning.md` saying per operation what it now does or refuses (a change of meaning `spec:diff` cannot see included); a finding the change fixes is marked fixed where a journey names it. `journeys:check` catches a missing operation, not a stale meaning: read the journey (see `endpoint-testing`).
- [ ] Matches surrounding code style ("our handwriting").

## Milestone / feature DoD
- [ ] Every sub-task done; every acceptance criterion met or explicitly deferred (tracked).
- [ ] The milestone's own DoD/exit criteria are met.
- [ ] Integration tests (real Postgres/Redis where relevant) green; no regression in existing tests.
- [ ] No secret committed; a secret scan is clean.
- [ ] The project's state/roadmap doc is updated (current phase/decisions) so context survives a context reset (`/compact`).
- [ ] Commits are Conventional, small, focused, and carry **no AI attribution**.
- [ ] Dependencies for the next milestone are unblocked.

## Commit gate (every commit)
- Conventional Commit type + concise subject; body references the task/goal when useful.
- One logical change per commit.
- **No AI trace in message or code.** Author = owner only.
- Commit only when the owner asks; the owner performs push/merge.
