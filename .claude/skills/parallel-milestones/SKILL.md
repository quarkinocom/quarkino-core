---
name: parallel-milestones
description: How to build a whole FEATURE milestone in a worktree while other sessions build theirs — the registry protocol for the shared files a feature must write (schema, migrations, permissions, i18n, privacy and scope maps, generated artefacts), which conflicts are mechanical, which two are dangerous, and the push-never-merge rule. Use whenever a session owns a milestone rather than a QA bundle.
---

# Parallel Milestones (building a feature beside other features)

> **GitHub, not GitLab.** The work is tracked on GitHub (`issue-tracking`) and lands as a pull request through the merge queue (`merge-request`). Where this skill says "merge request" or "MR" read **pull request**; `scripts/gitlab/*`, `glab` and `.gitlab-ci.yml` are the retired flow, still in the tree for now, and **are not used**. Numbers like `#1234` and `!123` in older documents belong to the previous tracker.

There is a sibling skill, `parallel-sessions`, written for an M30 endpoint QA bundle. **Read this
one instead if you own a milestone.** The two differ on the point that matters: a QA bundle adds
tests and documents and is forbidden from touching schema, migrations, plugins or i18n. A feature
milestone **is** those files. Handing a milestone the QA rules would forbid the work.

What replaces the ban is a protocol. The shared surface is not vague — it is about eight files, they
are known by name, and each one has an answer.

## The shape of the day

1. Claim the work **in writing, on its issue**: a comment on the umbrella issue or the issue of the
   feature (`gh issue comment <n> --body "Taking <milestone or item>: … (branch feat/<name>)"`),
   before the first edit, after checking that the number is the right issue (`gh issue view <n>`)
   (see `issue-tracking` and `do-milestone.md` §1).
2. Work sub-task by sub-task, in the order the breakdown states, committing each on its own.
3. Gate, push, open one pull request for the milestone, report, **stop**.

You do not enqueue it. The coordinating session (or the maintainer) does, through the merge queue
(`merge-request`), in dependency order.

## Read before the first edit

- **`## Decisions taken`** in your milestone document. Every open question was answered before you
  were dispatched, and the answers are folded into the tasks they affect as numbered acceptance
  criteria. If you find a question that is NOT answered there, that is a finding — report it and
  keep working on what it does not block. Do not decide it yourself: a decision made in a worktree
  is invisible to the other sessions and to the coordinator until it is already load-bearing.
- The skills that are house rules and not optional: `code-standards`, `testing`,
  `definition-of-done`, `personas`, `merge-request`, `response-contract`, `endpoint-testing`, `i18n`.

---

## The registry protocol

Eight files that every feature milestone touches. Six are mechanical. **Two will corrupt another
session's work if you guess**, and both are escalations.

### Mechanical — append, never reorder

| File | What you do |
| --- | --- |
| `prisma/schema.prisma` | **Append** your models at the end of the file, in one block, with the milestone in the block comment. Adding a relation field to an existing model (`User`, `Entry`, `Order`) is unavoidable — put it beside the other relations of its kind and keep the diff to the lines you added. Never reformat, never reorder, never `prisma format` the whole file: a formatter run turns a three-line diff into an eight-hundred-line one that cannot be merged. |
| `src/services/privacy/personal-data.ts` | Every new model **must** be classified or `personal-data.test.ts` fails naming it. Insert alphabetically. |
| `src/services/authz/scoped-tables.ts` | Same — every new model is `global_()` or organisation-scoped, with a reason. `scoped-tables.test.ts` fails naming it. |
| `src/services/authz/catalog.ts` | A new permission resource goes in its group, with the comment saying why it is its own resource rather than a verb on a neighbour. |
| `src/i18n/messages/{en,fa}/*` | **A new domain file per milestone** — `media-policy.ts`, `history.ts` — plus one import and one array entry in each `index.ts`. Two sessions adding a whole file cannot conflict; two sessions editing one shared file do. The en/fa parity test covers you. |
| `src/routes/admin/index.ts`, `src/plugins/swagger.plugin.ts` | One import and one registration each, appended near their neighbours. |

**Generated artefacts are never hand-edited and never hand-merged.** `docs/endpoints/INVENTORY.md`,
`endpoints.graph.*`, the generated bundle sections of the M30 document, and
`test/fixtures/field-type-contract.json` are derived. On a conflict take **either** side and
regenerate:

```bash
npm run gen:inventory && npm run gen:bundles
```

A hand-merged 456-row table is a table nobody can trust again.

### Dangerous — escalate, do not guess

**1. Migration order.** Your migration directory is timestamped, so two sessions never collide on
the *file*. What collides is the *order*: if your migration is named earlier than one that merged
first, Postgres applies it afterwards anyway — which is fine while your migration only touches
tables that already existed, and broken the moment it references a table another milestone added.

> **The rule:** a migration may reference only tables that exist on `origin/main` at the moment you
> branched, plus your own. If you need a table another milestone is creating, that is a dependency
> between milestones — report it, do not build against it.

**2. Pinned counts.** Several tests assert an exact number: how many notification events are
registered, how many settings a security group has, how many types a surface accepts. Two sessions
each adding one both change the same number, both are right locally, and the merge is silently
wrong.

> **The rule:** when you change a pinned count, say so in your report with the old and new value.
> The coordinator reconciles them at merge. Do not "fix" a count that fails after a rebase without
> checking whether another milestone raised it — adding your `+1` to their `+1` is how the number
> stops meaning anything.

Grep for what you are about to change before you change it:

```bash
grep -rn "toHaveLength\|toBe([0-9]" test/unit test/endpoint | grep -i "<the registry you touched>"
```

---

## The gate

> **On GitHub the whole gate runs for you.** The pull request's `tests` job runs what the change can
> reach and the merge queue's `gate` runs everything, six shards, on GitHub's runners. Do **not** run
> the whole suite on a shared machine: run `npm run test:impacted -- --base origin/main`, the
> `static` and `generators` groups (`npx tsx scripts/gate/run.ts --group static`), and the guard
> tests the lane's brief names. The full local gate below is for a machine nothing else is using.

Run it at the end of each **sub-task**, not in the edit loop, and in full before you push:

```bash
GATE_LOG="/tmp/gate-$(basename "$(git rev-parse --show-toplevel)").log"
TEST_WORKERS=5 npm run gate > "$GATE_LOG" 2>&1; echo "EXIT=$? · log=$GATE_LOG"
```

> The log path is derived from the worktree, not fixed. `/tmp/gate.log` is ONE path and a
> round has five worktrees writing to it: the second writer wins and the loser is left reading
> a **coherent log about somebody else's branch** — which is worse than no log, because there
> is nothing to notice. An mtime check does not catch it either; the colliding writer is
> writing now too. Uniqueness of the NAME is the test (M52, round 8).


This block used to list six commands. The gate is ten, and the missing four included
two that only CI ran — which is how a lane came to push a branch its own green gate had
said nothing about. `npm run gate -- --list` prints the ten and where each runs (#698).

Three things people get wrong:

- **`format:check` will report `tools/project-mcp/knowledge/99-notes.md`.** That file is never
  committed and the warning is expected. Any other file is yours.
- **A generated-artefact check failing means you added an endpoint and did not regenerate.** Run
  `npm run gen:inventory && npm run gen:bundles` and commit the result *with* the change.
- **A new endpoint needs a bundle.** `gen:bundles` fails when an endpoint belongs to none. Append a
  new bundle as **phase 3** — never insert one, because the ids are contiguous and inserting
  renumbers every bundle after it and desyncs the issues cut from them.

## Verify every guard against the broken code

A test that has only ever been seen green is not known to guard anything. Break the thing, watch it
fail with a message that names the problem, restore, and say in the commit that you did. This is the
single habit that separates a suite that catches regressions from a suite that has 3,000 green
assertions and catches none.

## When you find a defect that is not yours

That is a success. Open a `bug` issue with the reproduction, link it, and decide by the same
rule the QA sessions use: a small, local, obviously-correct fix may ride in your pull request with the issue
linked; anything touching a contract, a schema, shared logic or money gets the issue and a skipped
test with a comment linking it. **Never change another milestone's behaviour to make yours pass.**

## Finishing

1. Every acceptance criterion in the breakdown is ticked, or reported as unmet **with the reason**.
   An AC you could not verify is reported unverified, never as met.
2. Full gate green, with the numbers in your report.
3. `docs/mr/<branch>.md` written **in the same commit as your work**, so opening the pull request costs no
   second push. Use the `merge-request` skill — a proportional description, not a blurb.
4. Push, open the pull request against `main`, and link every issue: `Closes #<n>` for a stand-alone
   issue, `Refs #<n>` for items of a checklist (ticked by hand after the merge), each item on **its
   own commit** ending in `Refs #<n>`.
5. Comment on the issue with the pull request's number. An issue filed outside the milestone and
   fixed here gets the same comment.
6. Report to the coordinator and **stop**. Do not poll CI. Run locally what your change can reach
   (`npm run test:impacted`) and the `static` and `generators` groups: the pull request's `tests`
   job and the merge queue's `gate` run the rest on GitHub's runners, so the whole suite does not
   need to load your machine. Leave the worktree in place — the coordinator may need it to bring
   `main` in.

## Standing constraints

- **No AI attribution** anywhere — commits, code comments, pull request descriptions, issue comments.
- **English** for every committed artefact.
- Never commit `.claude/**` or `tools/project-mcp/knowledge/99-notes.md`.
- Stage explicit paths. Never `git add -A` on a dirty tree.
- Conventional Commits, one coherent unit per commit, each passing the gate on its own.
- Node 26. Every Bash call starts with
  `export PATH="$HOME/.nvm/versions/node/v26.13.0/bin:$PATH"` — the shell is not a login shell and
  `node` is otherwise not on PATH.
