---
name: merge-request
description: How to push a branch, open a pull request on GitHub with a proportionate description, and land it through the merge queue on quarkinocom/quarkino-core. Use whenever pushing a branch, opening or updating a pull request, enqueueing it, or writing its title and body. The description matches the size of the change — never a 10-line blurb for a 40-commit branch.
---

# Pull request and merge queue (GitHub)

> The name `merge-request` is the GitLab flow's. It is kept because other skills and old documents
> link to it; **everything below is the GitHub flow.** `glab`, `scripts/gitlab/*`
> (`closes-audit.mjs`, `issue-status.mjs`) and merge request numbers (`!123`) belong to the retired
> tracker; the scripts and their pinning tests stay in the tree until a later step retires them,
> and **nothing here uses them.**

A pull request is a **review artifact and a permanent change record**. Its description lets a
reviewer understand what changed, why, how it was proved, and what to watch, without reading every
commit.

## Mechanics

- The remote is `quarkinocom/quarkino-core` on GitHub; use `gh`. Work on a branch, never on `main`:
  `fix/<short-name>`, `feat/<short-name>`, `docs/<short-name>`, `chore/<short-name>`.
- **Push and merge are separate permissions.** Push when asked. **Enqueue** (below) only when the
  maintainer authorised it, or when the task you were given says to. "Open a pull request" is not
  "enqueue it".
- **No AI trace** in a title, a body or a commit: no `Co-Authored-By` naming a tool, no "Generated
  with" line. The author is the maintainer.
- One pull request per coherent change. When one pull request closes several items, **each item
  has a commit of its own**, ending in `Refs #<issue> (F-123)`.
- Commits are [Conventional Commits](https://www.conventionalcommits.org) (`fix(orders): an
  operator may cancel an order`), the subject in the present tense saying what is now true. The
  release notes are generated from them.
- Write the body to a file so multiline quoting is never fragile, then
  `gh pr create --title "…" --body-file <file>`. The body of a change large enough to earn it is
  kept at `docs/mr/<branch>.md` in the same commit (history, not instructions).

## What CI does with it

`.github/workflows/ci.yml`:

| Job | Runs | When | Required |
|---|---|---|---|
| `checks` | the static group (typecheck, lint, build, licences, neutrality, dependencies, format) and the API contract; about ten minutes, no database | every push to a pull request that is **not a draft** | yes |
| `tests` | only the tests the change can reach (`scripts/test-impacted.ts`), in three shards, and the generated files | every push to a ready pull request | no, but **read it**: it spends GitHub's runners, not your machine |
| `gate` | the migrations, the whole suite in six shards, the generated files; about eighteen minutes | **in the merge queue**, on exactly what will land | yes (one job standing for the six shards) |

A draft runs no CI: open it ready when you want the checks. A stale generated file fails the queue
after eighteen minutes, not the pull request's own check, so regenerate **before** enqueueing.

## The commands

```bash
git push -u origin <branch>

gh pr create --base main --title "type(scope): subject" --body-file <body-file>

# before enqueueing: bring main in (a merge, never a rebase of a pushed branch)
git fetch origin && git merge origin/main
for g in inventory surface collection error-keys data-contract modules bundles extension-points admin-panel inventory; do npm run -s gen:$g; done
npx tsx scripts/gate/run.ts --group generators        # read its last line: "The gate passed"

gh pr checks <n>                                       # checks green; the three tests shards green
gh pr view <n> --json id --jq .id                      # the node id for the queue

# ONLY when authorised: put it in the merge queue
gh api graphql -f query='
  mutation($id: ID!) {
    enqueuePullRequest(input: { pullRequestId: $id }) { mergeQueueEntry { position } }
  }' -f id=<node-id>
```

(`gen:inventory` runs twice on purpose: the inventory lists the error keys, so one pass after
`gen:error-keys` leaves it stale. The set of generators grows; `npm run gate -- --list` names the
group's commands. `gen:index` belongs to the retired GitLab flow: ignore it.)

The queue merges with the whole gate green and batches up to five pull requests. A red gate takes
the pull request out and nothing lands; read the failing shard's log (`gh run view <id> --log-failed`),
fix on the branch, push, and enqueue again. **Never bypass the queue and never push to `main`.**

Two pull requests that each add a route both raise the same pins (`test/contract/boot-cost.test.ts`,
the inventory counts): git merges the identical edits cleanly and the sum is wrong. The second one
merges `main` after the first lands, regenerates and sets the pins before it is enqueued. Two
sections added at the same place in `docs/api-versioning.md` conflict in the queue the same way:
add a new section at the end, where no other open pull request adds one.

## The API contract and `api-versioning.md`

`spec:diff` compares the OpenAPI with the merge base. A change of shape fails it unless it is
accepted; **before 1.0.0 is released, a breaking change needs no label** (the maintainer's
decision, #22), but it still needs a row in a **new section at the end of `docs/api-versioning.md`**:
the surfaces, the rule, what a caller must do, the exact values after the change. A green
`spec:diff` says nothing about a change of **meaning**; check that yourself, and record the
behaviour change in the same section. No `breaking-change` label and no `!` or `BREAKING CHANGE`
marker until the maintainer says 1.0.0 is out. After that the label is applied and the reasoning
(could it be additive instead? is there a client?) is written down.

## Linking issues

- A pull request that completes a stand-alone issue: `Closes #<n>` in the description.
- A pull request that does items of a checklist: `Refs #<n>` in the description and as the last
  line of each item's commit. **Tick the items after the merge**, by hand (see `issue-tracking`).
  `Closes` on an umbrella issue would close it with items left.
- After the merge: `git fetch origin main && git log origin/main --oneline -3` shows it; comment on
  the issue with the closing comment of `issue-tracking`.

## Title

`type(scope): imperative summary`, concise and specific, no ticket noise; the title of a pull request
that is a squash of one change is its commit's subject.

## Body structure (use every section that applies)

```
## Summary
<2–4 sentences: what this delivers and WHY it matters. Lead with impact, not mechanics.>

## What changed
<Grouped by theme, not a commit dump. New modules, migrations, anything a reviewer must understand.
 A table (area → before → after) works well for refactors.>

## How it was proved
<Per item: the test that was seen failing first, with the message that named the problem, and the
 fix that turned it green. The checks you ran and their test counts, and the last line of each gate group.
 Be concrete with numbers; never report as passed what was not run.>

## Behaviour / compatibility
<"No change in behaviour" for pure refactors, or enumerate the changes and the row in
 docs/api-versioning.md. Preserved contracts.>

## Migrations and operations
<Migration names (and `npm run db:lock`), upgrade note, env or config changes, steps an operator takes.
 "None" if none.>

## Security
<Auth, secrets, money, data ownership, tenancy: impact, or "No security-relevant changes.">

## What it does not do
<Deliberate limits and what follows.>

Refs #<issue> / Closes #<issue>
```

Match the depth to the change: a one-commit `fix:` needs Summary, How it was proved and the issue
reference; a forty-commit feature earns every section.

## Checklist before asking for review

- [ ] every change ships with its tests, each seen failing first
- [ ] `npx tsx scripts/gate/run.ts --group static` and `--group generators` end in `The gate passed`
- [ ] a new migration: `npm run db:lock` committed, an upgrade note of `kind: migration`
- [ ] an endpoint changed in shape or meaning: a `###` note at the end of `docs/api-versioning.md`,
      a row per operation saying what it now does or refuses, also when `spec:diff` is green
- [ ] an endpoint added or changed in shape or meaning: its journey in `docs/journeys/` (and
      `manifest.json`) and, under `/admin`, its screen in `docs/admin-panel/` say what it now does;
      `journeys:check` passing does not prove the meaning, so the description names the journeys
      read
- [ ] no AI trace, English only
