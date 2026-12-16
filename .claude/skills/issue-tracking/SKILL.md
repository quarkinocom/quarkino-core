---
name: issue-tracking
description: How every unit of work becomes a GitLab issue on quarkino/themes/quarkino-core — the taxonomy, the templates, the lifecycle from creation to close, and the rule that the markdown breakdown and the issue tracker must never disagree. Use when creating, updating or closing issues, when planning a milestone, or when a bug or idea appears mid-task.
---

# Issue Tracking (GitLab, quarkino/themes/quarkino-core)

Every unit of work is an issue **before** it is code, and its issue tells the story after
the code lands. The repo's markdown is the reasoning; the tracker is the state. Neither is
allowed to be the only place a fact lives.

> **Golden rule:** the breakdown doc and the issue never disagree. The doc is written
> first (with the `milestone-breakdown` skill) and is the source for the issue body; the
> issue carries the live status, the MR link and the conversation. If they drift, the doc
> wins and the issue is corrected.

## Where things live

| | |
|---|---|
| Project | `quarkino/themes/quarkino-core` on the company's GitLab (project id **689**) |
| CLI | `glab` (authenticated to the company's GitLab); scripts read its token, no second credential |
| Taxonomy (labels + milestones) | `scripts/gitlab/taxonomy.json` — the source for labels and for every milestone's title, summary and areas. A milestone's `doc` is `null` until its breakdown is written; `create-issues.mjs` refuses to generate issues for one that has no doc, which is the golden rule enforced in code. |
| Apply the taxonomy | `node scripts/gitlab/sync-taxonomy.mjs [--dry-run]` (idempotent) |
| Issue templates | `.gitlab/issue_templates/{Task,Idea,Bug,Chore,Spike,Epic}.md` |
| Issue index (generated) | `docs/ISSUES.md` (regenerated, MCP-readable) |
| Breakdowns | `docs/milestones/M<x>-<slug>.md` |

**Everything on GitLab is English** — titles, bodies, comments, labels. Chat may be
Persian. Owner's standing rule. And **no AI trace** anywhere in an issue, comment or
title — the author is the owner.

## The label taxonomy

Scoped labels (`key::value`) are mutually exclusive within their scope, so exactly one of
each applies. Full colors + descriptions live in `taxonomy.json`.

| Scope | Values | Rule |
|---|---|---|
| `type::` | epic · task · idea · bug · chore · docs · spike | Always exactly one. |
| `status::` | backlog · ready · in-progress · in-review · blocked · done · deferred | Always exactly one; it moves as the work moves. |
| `area::` | content · catalog · commerce · cart-checkout · tax · wallet · payments · shipping · i18n · auth-2fa · admin-rbac · admin-panel · media · notifications · search · dashboard · seo · leads-forms · ugc-cases · white-label · api-contract · testing-perf · dx · database · ops | One or more, from the milestone's declared areas. |
| `effort::` | S · M · L · XL | From the breakdown's `effort:` field. |
| `priority::` | critical · high · medium · low | |
| `persona::` | security · api · data · devops · dx · qa · product · notifications · i18n · admin-experience · finance | One per lens the `personas` skill says applies. `persona::security` on anything touching auth, secrets, money, tenancy or data ownership. |

Flags (unscoped, add as many as are true): `needs-migration` · `breaking-change` ·
`security-review` · `manual-gate` · `new-dependency` · `needs-frontend` · `out-of-scope` ·
`backfilled`.

**Never delete a label** to tidy up — it strips silently from every issue carrying it.
Edit `taxonomy.json` and re-run the sync instead.

## Titles

| Type | Format | Example |
|---|---|---|
| Epic | `M<x> — <milestone name>` | `M30 — Endpoint QA & Performance` |
| Task | `T<x>.<n> — <imperative summary>` | `T30.3 — Scenario tests for /admin/orders` |
| Idea | `IDEA-<x>.<n> — <short name>` | `IDEA-29.4 — Digital file-delivery storefront UX` |
| Bug | `BUG-<area>-<n> — <what is wrong>` | `BUG-WALLET-01 — stale currency cache 404s wallet create` |
| Spike | `SPIKE — <the question>` | `SPIKE — orval or kubb for the typed client?` |

A title says what, not how, and never carries the status.

## The lifecycle

```
backlog → ready → in-progress → in-review → done
                       ↓
                    blocked  (the blocker is named in a comment, with who unblocks it)
```

1. **Created** with the right template, full body, `status::backlog`, and its milestone.
   A task issue without ACs and a DoD is not finished being written.
2. **`status::ready`** once the owner has approved the milestone breakdown. Nothing is
   coded from a `backlog` issue.
3. **`status::in-progress`** when work starts.
4. **Comment as you go** — every decision a future reader would otherwise reverse-engineer:
   a design choice and why, a scope change, an approximation accepted, a discovered dep.
5. **`status::in-review`** when the branch is pushed and the MR references the issue.
6. **Closed** by the MR (`Closes #<n>`) or by hand with the closing comment below.
7. **`status::done`** is set at close.

### 🔴 The label is not paperwork — it is the only signal anyone else has

Owner rule, binding:

- **Starting work on an issue → set `status::in-progress` FIRST**, before the first
  edit. Not after the branch, not at the commit. The label is how a second person —
  or a second session — knows this issue is taken.
- **Finishing → `status::done`**, at close.
- **Stopping for ANY reason → REMOVE `status::in-progress`.** Deferred, blocked,
  handed to a later session, interrupted by the owner: all the same. An issue left
  wearing `in-progress` that nobody is progressing is worse than an unlabelled one,
  because it tells the next reader to stay away from work that is actually free.
  Drop it back to `status::ready` (or `status::blocked`, with the blocker named).
- **Default is `status::ready`** for anything approved, `status::backlog` for
  anything not yet.

The three words the owner used — `todo` / `doing` / `done` — map onto the labels
that already exist: `ready`/`backlog`, `in-progress`, `done`. Deliberately NOT
added as new labels; a second vocabulary for the same three states is the thing
this repository keeps having to undo.

**Partial work counts as stopping.** Landing tranche two of five and moving on
means the label comes off and a comment says where it stopped.

## Closing comment (paste-able)

```markdown
### Delivered

**Commits:** `<hash>` · `<hash>`
**MR:** !<iid>
**Gate:** `npm run gate` green — <N> tests, and the steps the runner named

**Decisions locked**
- <the one or two things a future reader must not re-derive>

**Stated limits**
- <what was deliberately not done, and why — "none" is a valid answer>
```

## Things found mid-task

A bug, an idea or a missing dependency found while doing something else is **captured as
its own issue immediately**, not folded into the current one and not left in a comment.

- **Bug** → `Bug.md`, `type::bug`, reproduce-first. If it blocks the current task, link it
  and set `status::blocked` on the task.
- **Idea** → `Idea.md`, `type::idea`, `status::backlog`, and a line in the milestone doc's
  *Candidate ideas* section. The doc entry and the issue are created together.
- **Scope discovered inside a task** → decide honestly: either it is part of the task (say
  so in a comment) or it is a new task issue. Never silently widen a task.

## Planning a milestone (the order that matters)

1. Write `docs/milestones/M<x>-<slug>.md` with the `milestone-breakdown` skill. **No code.**
2. Owner reads and approves it. Nothing below happens before that.
3. Add the milestone (with its `areas` and `doc`) to `scripts/gitlab/taxonomy.json`; run
   `node scripts/gitlab/sync-taxonomy.mjs`.
4. `node scripts/gitlab/create-issues.mjs --m M<x>` — creates one **task** issue per
   `T<x>.<n>`, an **idea** issue per candidate, and the **epic**, all from the breakdown so
   the two cannot disagree. Re-run with `--update` to refresh bodies after a doc edit.
5. `node scripts/gitlab/build-index.mjs` → regenerate `docs/ISSUES.md`; commit it.
6. Only now: move the issues to `status::ready`, and the first task begins.

## Scripts

| Script | Does |
|---|---|
| `scripts/gitlab/gl.mjs` | Shared REST helper (token from `glab`, retry, pagination). |
| `scripts/gitlab/sync-taxonomy.mjs` | Applies `taxonomy.json`. Idempotent, never deletes. |
| `scripts/gitlab/parse-breakdown.mjs` | Parses a breakdown doc into epic/tasks/ideas (strict about the mandated headers). |
| `scripts/gitlab/create-issues.mjs` | Creates the epic + task + idea issues for one milestone. `--m M<x> [--dry-run] [--update] [--backfill]`. |
| `scripts/gitlab/create-backlog-issues.mjs` | Creates ad-hoc idea/chore/bug issues from `backlog-issues.json` (items not from a breakdown). |
| `scripts/gitlab/build-index.mjs` | Regenerates `docs/ISSUES.md` from the live tracker. |

`glab` gotcha: right after `glab mr create`, GitLab may report the branch as un-mergeable
for a second while it computes mergeability — re-query `merge_status` (or just retry the
merge) rather than treating the first 422 as real. (See the `merge-request` skill.)

## Standing constraints

- **English only** on GitLab; Persian only in chat.
- **No AI trace** in any issue body, comment or title.
- Every task issue has **acceptance criteria and a definition of done**, or it is not ready.
- 🔒 Anything touching auth, secrets, money, data ownership or tenancy carries
  `persona::security`, and security ACs are mandatory.
- The tracker is not a substitute for the docs: a decision worth keeping goes in `docs/`
  **and** the issue.
