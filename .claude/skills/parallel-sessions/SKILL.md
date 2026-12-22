---
name: parallel-sessions
description: How to work in a git worktree alongside other sessions on this repository — lane ownership, the forbidden-file set, resource isolation, push-but-never-merge, the rebase drill, and what to do on finding a defect that is not yours to fix. Use whenever a worktree is in play or another session is active, and as the operating manual for an M30 endpoint bundle.
---

# Parallel Sessions (working in a QA worktree)

You are one of several sessions working on this repository at the same time. Everything below
exists because the failure modes of parallel work are **quiet**: a truncated table, a flushed
cache, a merge that silently drops someone's file. None of them announce themselves — they show
up as a test that "sometimes fails" and cost an afternoon.

This skill was written for a session working an **M30 endpoint bundle** in a worktree, but the
rules apply to any parallel work on this repo, a lane of the findings work (#22) included.
> **GitHub, not GitLab.** The work is tracked on GitHub (`issue-tracking`) and lands as a pull request through the merge queue (`merge-request`). Where this skill says "merge request" or "MR" read **pull request**; `scripts/gitlab/*`, `glab` and `.gitlab-ci.yml` are the retired flow, still in the tree for now, and **are not used**. Numbers like `#1234` and `!123` in older documents belong to the previous tracker.

## Start here

If you are not already in a worktree, the main session creates one:

```bash
scripts/worktree/new.sh <n> <issue-number> [label]
```

That gives you `../qc-wt<n>` on a fresh branch off `origin/main`, its own Postgres databases,
its own Redis container, dependencies installed and migrations applied. It prints your brief.

Then, before writing anything:

1. Read your issue in full, with its comments (`gh issue view <n> --comments`): the checklist line you were given and what done looks like. Claim it by a comment (`issue-tracking`).
2. Read § _The scenario contract_ and § _The bundle contract_ in
   `docs/milestones/M30-endpoint-qa-performance.md`. They are inherited by your issue and are not
   repeated on it.
3. Read the `endpoint-testing` and `testing` skills for the QA kit's helpers. Use the kit; do not
   re-roll `loginAsAdmin` for the forty-sixth time.

## The nine rules

**1 — Single writer per file.** Your new files (`test/endpoint/<area>/*`,
`docs/endpoints/scenarios/<area>/*`, `docs/endpoints/perf/*.json`) cannot conflict, because no
other lane's paths overlap them. The shared artifacts — `docs/endpoints/INVENTORY.md`,
`endpoints.graph.yaml`, `.mmd`, the generated bundle sections of the
milestone document — are **derived**. Never edit them. The main session regenerates them after
each merge.

**2 — Stay in your lane.** Your bundle names its owned route files. Lanes are disjoint by
construction (`crossLaneRouteCollisions` enforces it), so as long as you stay inside yours,
nobody is editing what you are editing.

**3 — Forbidden in a worktree. Always escalate to the main session instead:**

| Forbidden | Why |
| --- | --- |
| `prisma/schema.prisma`, any migration | Parallel migrations create competing lineages. |
| `src/plugins/*`, auth, rate-limit, `src/i18n/request-locale.ts` | One edit changes every lane's results. |
| `src/i18n/messages/{en,fa}/*` | The most likely genuine collision. |
| `docs/endpoints/INVENTORY.md`, `endpoints.graph.*`, generated bundle sections | Generated (rule 1). |
| `scripts/**`, `.github/workflows/*`, `vitest.config.ts`, `test/helpers/*`, `test/setup/*` | Harness changes mid-run invalidate every other lane's measurements. |
| Merging anything | Rule 8. |

Escalating means: say what you need and why, in one message to the main session, and keep working
on everything the change does not block. Do not work around a forbidden file by copying its
contents somewhere you are allowed to write.

**4 — Never change product behaviour to make a test pass.** This is the rule that protects the
product from its own QA programme.

- A small, local, obviously-correct fix (a missing `await`, a wrong status constant) may ride in
  your pull request **with** a `bug` issue opened and linked.
- Anything touching a contract, a schema, shared logic or money: open the issue, label it
  `blocked`, `skip` the scenario with a comment linking the issue, and move on. Report it.

A skipped scenario with an issue is honest. A scenario quietly rewritten until it passes is a
lie that will be believed for months.

**5 — Your resources are yours; do not borrow.** Your `.env` points at your own databases and
your own Redis. Never point a worktree at `quarkino_core_test` or at `localhost:6385` —
that is the main session's, and you will truncate its tables mid-run.

**6 — Run the fast check, never the full gate.**

```bash
npx vitest run test/endpoint/<area>          # the edit loop
npm run typecheck && npx vitest run test/endpoint/<area> && npx vitest run test/endpoint/_meta/ && npm run check:changed
```

The second line is what you run before you push. The three parts are not interchangeable:

- `npm run typecheck` is **four** tsconfigs, and `tsconfig.test.json` is the strict one. A green
  `npx tsc -p tsconfig.build.json --noEmit` says nothing about it — strict index access in
  particular compiles for you and fails the gate.
- 🔴 **The `&&` is the instrument, and the ORDER is half of it.** The typecheck must *gate* the
  suite, not run beside it: a `src/` **type** error is invisible to vitest, which transpiles without
  type-checking, so it surfaces in the typecheck and leaves the area suite green. Run as two
  independent commands and read separately, you will believe both results. It also reads the exit code, and a test file that fails to COMPILE
  exits 1 while printing `Tests 1 passed` with nothing red — the failure appears only on the
  `Test Files` line above it. A sabotage run is exactly when the test count is expected to move, so
  a file silently dropping out of collection raises no alarm. Never conclude anything from a
  grepped `Tests` line.
- 🔴 **`npm run check:changed` is lint and prettier over YOUR OWN files** (#1021). Your area suite
  and `_meta/` see neither. In the M30 round a branch green by every tool available to it turned a
  gate step red on `main` **ten times, across all five lanes**, and not once was it carelessness —
  eslint was installed the whole time and simply was not in this list, and this list is what people
  run. Scoped to a branch's own files it costs **about a second**: eslint 0.57 s and prettier 0.41 s,
  against 45.8 s and 44.3 s repository-wide. Scoping is also the fair form — a lane must not be asked
  to fix lint it did not write.

- 🔴 `test/endpoint/_meta/` is the fail-closed registry set, and your own `vitest run <area>`
  never touches it. A bundle can be 46-for-46 green on its own tests and red twenty minutes
  later on a registry it did not know it owed a row to. It costs eight seconds.

**You do not run `npm run gate`.** It takes thirteen minutes, its test step alone is twelve, and
several lanes running it at once saturate the machine and slow everyone down including you. The
coordinator runs the full gate once per merged batch, on a quiet machine, against `main` — which
is the only place it can actually prove anything about the combination of your work and everyone
else's.

**7 — Do not benchmark.** Concurrent `autocannon` runs measure each other; the main session runs
the batch bench per area after merge, on a quiet machine.

🔴 **`perf: pending` is not a field.** `parseScenarioDoc` reads exactly one key under `perf` —
`notBenchable` — so anything else is silently ignored. **Omit `perf`** for an endpoint that can be
benched and has not been: the inventory cell stays empty and it reaches the bench manifest. Write
**`notBenchable`, with the reason**, only where a load test would measure something other than the
endpoint, because that excludes it permanently.

**8 — Push, never enqueue.** Push your branch and open a pull request against `main` with the
issue linked. A feature-branch push is harmless and means your work survives a broken worktree
and gets the `checks` and `tests` jobs before review. You do not put it in the merge queue
(`merge-request` says how, and the main session or the maintainer does), and you never push to
`main`. The queue lands pull requests in batches and the main session tells you when to merge
`main` into your branch.

**9 — Bring `main` in when told, not when you feel like it.**

```bash
git fetch origin && git merge origin/main
npx vitest run test/endpoint/<area>     # prove the merge did not break your lane
git push
```

A **merge**, never a rebase of a branch that is pushed: a pull request's review and its checks
follow the commits, and a rewritten branch loses them. Never `--force` a shared branch; if someone
else has touched yours, you want the push to fail rather than to erase them.

## Finishing a bundle

1. Every endpoint has a scenario document and a test file; `vitest run test/endpoint/<area>` green.
2. The fast check of rule 6, all three parts, reported with its real numbers:
   ```bash
   npm run typecheck \
     && npx vitest run test/endpoint/<area> \
     && npx vitest run test/endpoint/_meta/
   ```
   Report what it printed — file and test counts per run — not "green". If you do redirect a run
   to a log, derive the path from your worktree (`/tmp/<something>-$(basename "$(git rev-parse
   --show-toplevel)").log`): `/tmp/gate.log` is ONE path and a round has five worktrees writing to
   it, so the second writer wins and the loser reads a **coherent log about somebody else's
   branch** — worse than no log, because there is nothing to notice (M52, round 8).
3. Tick every acceptance criterion on the issue, and say plainly which scenarios are skipped and
   why, with issue links.
4. Push, open the pull request (see the `merge-request` skill), link the issue, and tell the main
   session the pull request number, the counts from step 2, the issues you filed, and anything you
   skipped.
5. Do **not** close the issue or tick its checklist yourself; the item is ticked after the pull
   request has merged.
6. Then take your next bundle from your lane's list and start again. Do not wait for the merge;
   the coordinator batches merges and will tell you when to rebase.

## When you find a defect

That is a success, not an interruption. The whole point of the programme is to find these.

1. Write the failing scenario first, so the defect is reproducible from the repository.
2. Open a `bug` issue with the reproduction, the expected behaviour, and the impact. Label
   its area, persona and priority (see the `issue-tracking` skill).
3. Decide by rule 4 whether the fix rides in your pull request or the scenario is skipped with a link.
4. Say so in the pull request description. A defect found and mentioned nowhere is a defect not found.

## Standing rules that still apply

- **No AI attribution** anywhere — commits, code, pull request descriptions.
- Never commit `.claude/**` or `tools/project-mcp/knowledge/99-notes.md`.
- Stage explicit paths; never `git add -A`.
- One commit per coherent unit of work, Conventional Commits.
