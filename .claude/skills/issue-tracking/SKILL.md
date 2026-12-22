---
name: issue-tracking
description: How work is tracked on GitHub (quarkinocom/quarkino-core) — the umbrella issues with checklists, the labels, how an item is claimed, ticked and closed, and what to do with a bug or idea found mid-task. Use when creating, updating or closing issues, when planning work, or when a defect appears while doing something else.
---

# Issue Tracking (GitHub, quarkinocom/quarkino-core)

Work is tracked on GitHub with `gh`. The repository's markdown is the reasoning; the issue is the
state. Neither is allowed to be the only place a fact lives.

> **The GitLab flow is gone.** Until December 2026 every unit of work was a GitLab issue created by
> `scripts/gitlab/*` from a milestone breakdown, with `status::` labels, merge request numbers and
> `docs/ISSUES.md`. That history stays readable (`docs/milestones/`, `docs/mr/`, `docs/ISSUES.md`,
> `docs/backlog/issues/`), and `scripts/gitlab/*` with its pinning tests are still in the tree until a
> later step retires them. **Do not run them**: they talk to a private GitLab that no longer holds
> the work. Numbers like `#1234` and `!123` in older documents are that tracker's.

## Where things live

| | |
|---|---|
| Repository | `quarkinocom/quarkino-core`; the `gh` CLI, authenticated for it |
| The order of work | issue **#22** (`type:roadmap`): which category comes in which order, and why |
| Category issues | **#3 to #18** (`type:category`): one per area, a checklist of findings each |
| Release, panel, parked | **#19** (release work), **#20** (the admin panel's needs), **#21** (parked ideas) |
| Findings | [`docs/journeys/FINDINGS.md`](../../../docs/journeys/FINDINGS.md): 654 findings, `F-nnn`, ranked S1 to S5 |
| The old backlog, one file per item | `docs/backlog/issues/`; the umbrella issues link into it |
| Where the work stands | [`docs/STATUS.md`](../../../docs/STATUS.md) |

There is no per-task issue. An item of work is **a line of a checklist** in an umbrella issue; a
piece of work big enough to need its own conversation gets its own issue and a line that links it.

**Everything on GitHub is English** (titles, bodies, comments, labels, commit messages); chat may be
Persian. **No AI attribution** anywhere: no `Co-Authored-By` naming a tool, no "Generated with"
line, in an issue, a comment, a commit or a pull request. The author is the maintainer.

## Labels

Few, and no `status::` ladder: the state of a checklist item is its checkbox, and the state of a
piece of work is whether a pull request is open.

| Label | Meaning |
|---|---|
| `sev:S1` … `sev:S5` | S1 security or personal data · S2 money, stock or lost data · S3 a feature that can never work · S4 wrong behaviour a person meets · S5 polish, wording, stale documents |
| `size:S` / `M` / `L` | hours in one place · a day or two across layers · a design or a migration |
| `area:*` | the area of the code (`area:auth`, `area:payments`, `area:release`, `area:admin-panel`, …) |
| `type:category` · `type:roadmap` | an umbrella checklist · the order of work |
| `needs-decision` | waits for the maintainer; nobody starts it |
| `bug` · `enhancement` · `documentation` | the usual, for an ordinary issue |

There is **no `breaking-change` label before 1.0.0 is released** (the maintainer's decision,
recorded on #22): nothing is built on the core until then. CI's contract check accepts a breaking
change on its own while no final release tag exists. A behaviour change is recorded in
`docs/api-versioning.md` instead (see the `merge-request` skill).

**Never delete a label** to tidy up: it strips silently from every issue carrying it. List them with
`gh label list`; create one with `gh label create`.

## The lifecycle of an item

1. **Read the checklist line and the finding behind it.** An item says the severity, the size, the
   file to start from and what done looks like. The finding can be stale or wrong: read the code
   before trusting it. If it is wrong, say so on the issue with `file:line` and tick it with the
   reason; do not "fix" it.
2. **Claim it** by a comment on the umbrella issue (`gh issue comment <n> --body "Taking F-123: …
   (branch fix/<name>)"`), before the first edit. A second person, or a second session, learns
   that the item is taken from that comment and from the branch name. Two sessions on one item is
   how work is done twice.
3. **Work on a branch and a pull request**; each item (a finding, a line) gets **a commit of its
   own**, with `Refs #<issue> (F-123)` as the last line of its message. See `merge-request`.
4. **Tick the item when the pull request has merged**, not before. The merge queue can take a pull
   request out; an item ticked early describes work that is not on `main`.
5. **Stopping, for any reason**: delete or amend the claim comment (or add one saying where you
   stopped and what is left). A claim nobody is progressing tells the next reader to stay away from
   free work. Partial work counts as stopping: land the part that is done, and say what remains.
6. **Closing**: an umbrella issue closes when its whole checklist is ticked. A pull request that
   completes a stand-alone issue says `Closes #<n>` in its description; a pull request that does
   part of a checklist says `Refs #<n>` and the item is ticked by hand.

### Editing a checklist safely

An issue's body is read to a file, edited, and written back. Write it back **only if the read
succeeded and the file is not empty**: a dropped connection used to empty an issue.

```bash
gh issue view 19 --json body --jq .body > /tmp/issue-19.md          # read
test -s /tmp/issue-19.md || { echo "empty read, stop"; exit 1; }
# edit the file: change "- [ ] 1420 ..." to "- [x] 1420 ..."
gh issue edit 19 --body-file /tmp/issue-19.md                       # write back
```

(Use the session's scratchpad, not `/tmp`, when it has one.)

## Closing comment (paste-able)

```markdown
### Delivered

**Pull request:** #<n> · **Commits:** `<hash>` · `<hash>`
**Proof:** <the test that was seen failing first, and its message>; the gate's last line

**Decisions locked**
- <the one or two things a future reader must not re-derive>

**Stated limits**
- <what was deliberately not done, and why; "none" is a valid answer>
```

## Things found mid-task

A bug, an idea or a missing dependency found while doing something else is **captured at once**,
not folded into the current pull request and not left in a comment.

- **A defect that is a finding of FINDINGS.md** → it is already on a checklist; add a comment there
  with what you saw.
- **A new defect** → `gh issue create --label bug --label area:<x> --label sev:S<n> --label
  size:<s>` with the reproduction first (the request, the response you got, the one you expected).
  If it blocks the current item, link it from the claim comment and stop that item.
- **An idea** → a line in #21 (the parked rest), or a new `enhancement` issue when it needs a
  conversation. Not a backlog file unless the maintainer asks.
- **Scope discovered inside an item** → decide honestly: it is part of the item (say so in the pull
  request), or it is a new line. Never silently widen an item.

## Planning

1. Read #22 for the order, and `docs/STATUS.md` for where the work stands.
2. For a design question, **research first** (how mature systems solve it, cited), state the
   trade-off, then recommend, in the issue or in an ADR under `docs/decisions/`.
3. Anything a product decision settles waits under `needs-decision`; do not start it.
4. Only then branch.

## Standing constraints

- **English only** on GitHub; Persian only in chat.
- **No AI trace** in any issue body, comment, title or commit.
- Every item has a way to **prove it is done**: a test seen failing first, or a documented check.
- Anything touching auth, secrets, money, data ownership or tenancy gets the Security lens of the
  `personas` skill, and is `sev:S1` or `sev:S2`.
- The tracker is not a substitute for the docs: a decision worth keeping goes in `docs/` **and** the issue.
