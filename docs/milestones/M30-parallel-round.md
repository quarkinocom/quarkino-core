# M30 — the parallel round: lane assignment and session briefing

The endpoint-QA programme has run in one session for seven bundles. This document opens it to
five. It carries two things and nothing else: **who works where**, and **the text handed to each
session when it starts**.

Everything about _how_ a session works is in the `parallel-sessions` skill, which each session
reads on its first turn. Nothing here restates it.

## Why this is safe to parallelise at all

Not because the sessions will be careful. Because they **cannot** collide on a route file:
`crossLaneRouteCollisions` in `npm run gen:bundles` fails the gate when any route file is claimed
by bundles in two different lanes. The lanes below are the enforced partition, not a convention.
A session that stays in its lane is writing files no other session can be writing.

The files that would collide are the **generated** ones — `docs/endpoints/INVENTORY.md`,
`endpoints.graph.yaml`, `endpoints.graph.mmd`, and the "Current state" lines of this milestone's
bundle sections. No session edits them. The coordinator regenerates them after each merge batch.

## The assignment

> ## ✅ This round is COMPLETE — the table below is a record, not a queue
>
> All 57 bundles shipped. `INVENTORY.md` reads **749 endpoints · 749 with a scenario document**,
> and every row carries `☑ scen · ☑ tests`. Nothing in the lane table below is outstanding, and
> no session listed there has work waiting.
>
> It is written down because the table reads as a plan and will keep reading as one: a lane row
> saying _"L3 identity → then L4 member-services, 8 + 8 bundles"_ looks like sixteen bundles
> waiting for somebody, and nothing in this document will ever contradict it. A number a guard
> recomputes is self-correcting; a number in prose beside it can only rot.

Five worktree sessions, one lane each, each starting in a different area of the panel. The
coordinator (the main checkout) takes no lane — it merges, gates, benches and regenerates, and a
coordinator that is also writing tests is a coordinator that stops answering.

| Session | Worktree | Lane                                         | Open bundles | Endpoints | Starts at   | Panel area                                 |
| ------- | -------- | -------------------------------------------- | -----------: | --------: | ----------- | ------------------------------------------ |
| 1       | `qc-wt1` | L7 platform-back-office                      |           38 |       219 | #622 T30.53 | 7 — forms & submissions                    |
| 2       | `qc-wt2` | L5 content-back-office                       |           21 |       137 | #598 T30.29 | 5, 6, 8 — content types, entries, products |
| 3       | `qc-wt3` | L6 commerce-back-office                      |           22 |       156 | #615 T30.46 | 9, 10 — coupons, shipping, payment, orders |
| 4       | `qc-wt4` | L3 identity → then L4 member-services        |        8 + 8 |   54 + 38 | #583 T30.14 | 1 — sign-in and password recovery          |
| 5       | `qc-wt5` | L2 storefront-commerce → then L1 public-read |       11 + 7 |   47 + 40 | #581 T30.12 | 10 — cart, then the public reads           |

Sessions 4 and 5 carry two lanes each because L1–L4 are small; they finish the first lane before
opening the second, and the second lane's route files are still nobody else's.

A session takes its **next** bundle from its own lane's list the moment it opens an MR. It does
not wait for the merge. The coordinator batches merges and says when to rebase.

## The order inside each lane

The first entries follow the owner's panel order. After the panel runs out, numeric order.

### L7 platform-back-office → session 1

#622 T30.53 · #623 T30.54 · #624 T30.55 · #628 T30.59 · #629 T30.60 · #631 T30.62 · #632 T30.63 ·
#633 T30.64 · #634 T30.65 · #635 T30.66 · #636 T30.67 · #637 T30.68 · #640 T30.71 · #641 T30.72 ·
#642 T30.73 · #643 T30.74 · #644 T30.75 · #645 T30.76 · #646 T30.77 · #647 T30.78 · #651 T30.82 ·
#652 T30.100 · #653 T30.101 · #767 T30.110 · #768 T30.111 · #773 T30.125 · #779 T30.155 ·
#780 T30.156 · #781 T30.157 · #784 T30.165 · #785 T30.166 · #786 T30.167 · #787 T30.168 ·
#795 T30.186 · #797 T30.195 · #798 T30.200 · #799 T30.201 · #800 T30.202

### L5 content-back-office → session 2

#598 T30.29 · #599 T30.30 · #600 T30.31 · #601 T30.32 · #602 T30.33 · #603 T30.34 · #604 T30.35 ·
#605 T30.36 · #606 T30.37 · #607 T30.38 · #608 T30.39 · #609 T30.40 · #648 T30.79 · #649 T30.80 ·
#650 T30.81 · #563 T30.83 · #564 T30.84 · #770 T30.116 · #788 T30.175 · #789 T30.176 · #792 T30.180

### L6 commerce-back-office → session 3

#615 T30.46 · #610 T30.41 · #611 T30.42 · #618 T30.49 · #620 T30.51 · #613 T30.44 · #614 T30.45 ·
#616 T30.47 · #617 T30.48 · #619 T30.50 · #565 T30.85 · #566 T30.86 · #567 T30.87 · #568 T30.88 ·
#569 T30.89 · #657 T30.90 · #658 T30.91 · #771 T30.120 · #774 T30.130 · #775 T30.131 ·
#782 T30.140 · #796 T30.190

### L3 identity, then L4 member-services → session 4

#583 T30.14 · #584 T30.15 · #585 T30.16 · #586 T30.17 · #587 T30.18 · #638 T30.69 · #639 T30.70 ·
#794 T30.185 — then #592 T30.23 · #593 T30.24 · #594 T30.25 · #595 T30.26 · #596 T30.27 ·
#597 T30.28 · #790 T30.170 · #791 T30.171

### L2 storefront-commerce, then L1 public-read → session 5

#581 T30.12 · #588 T30.19 · #589 T30.20 · #590 T30.21 · #591 T30.22 · #659 T30.92 · #772 T30.121 ·
#776 T30.132 · #777 T30.135 · #778 T30.136 · #783 T30.150 — then #578 T30.9 · #579 T30.10 ·
#580 T30.11 · #582 T30.13 · #654 T30.102 · #769 T30.115 · #793 T30.181

## Who runs what

|                                                             | Session | Coordinator                       |
| ----------------------------------------------------------- | ------- | --------------------------------- |
| Scenario documents and endpoint tests                       | ✔       |                                   |
| `npm run typecheck` + its own area + `test/endpoint/_meta/` | ✔       |                                   |
| `npm run gate` (ten commands, ~13 min)                      |         | ✔ once per merged batch           |
| `npm run perf:bench`                                        |         | ✔ serially, on a quiet machine    |
| `gen:inventory` / `gen:bundles` / the graph                 |         | ✔ after each batch                |
| Opening an MR                                               | ✔       |                                   |
| Merging                                                     |         | the **owner**, never either of us |

The split exists because the gate's test step alone is twelve minutes. Five sessions running it
would spend an hour of machine time per round proving five times over something that is only true
of `main` anyway — the combination of everyone's work, which no branch contains.

## 🔴 The coordinator says when it has touched a lane's environment

A lane debugging a flake reasons from what it believes about its own worktree. Change that without
saying so and its reasoning is built on a false premise, and a wrong hypothesis about a shared
resource is expensive in both directions: it sends the coordinator cleaning up something innocent,
and it leaves the real cause running.

This happened once in the round's first hour and was caught only because the change had been
announced. A lane hit two fixture failures on files its bundle did not touch, escalated them as a
neighbouring worktree's forced database drop, and then killed its own hypothesis by checking its
`.env` mtime against the run times — a check it had a reason to make **because it knew the file had
been edited**. The real cause was two `vitest` invocations against one worktree: isolation is per
worktree and per worker, `TEST_WORKERS=3` gives three worker databases, and a second invocation
claims the same three and truncates what the first is mid-test on. That is why the `&&` chain in the
fast check is load-bearing rather than stylistic.

So: announce every edit to a lane's `.env`, database or container, before or immediately after, in
the same channel the lane reports on. The lane's own discipline is not a substitute — it needs
something to be suspicious of.

## Before the round starts — needs the owner

- 🔴 **`qc_wt*` databases that look like leftovers may belong to a LIVE session. Verified
  2026-09-13.** `<worktree-1>` and `<worktree-2>` do not exist, are absent from
  `git worktree list`, and their databases and Redis containers are still running — every surface
  signal says "leftover". They are not. Both lanes moved into other worktree directories and their `.env`
  files still point at the old resources:

  | session      | database                | redis            |
  | ------------ | ----------------------- | ---------------- |
  | `<worktree>` | `qc_wt1`, `qc_wt1_test` | `localhost:6391` |
  | `<worktree>` | `qc_wt2`, `qc_wt2_test` | `localhost:6392` |

  **The directory's absence is not evidence the resources are free.** The test is the `.env` files,
  not the directory listing:

  ```bash
  grep -l "qc_wt<n>" <worktree>/.env ../qc-wt*/.env 2>/dev/null
  ```

  `remove.sh <n>` is safe today only by accident — it derives `WT_DIR` from `../qc-wt<n>` and dies
  with _"does not exist"_ before touching anything. **The danger is a manual `dropdb`, or somebody
  "fixing" that refusal so the script can clean up after a directory that is already gone. That fix
  would be the bug.** Dropping either set truncates a live session's tables mid-run.

- **Stale worktree leftovers, the genuine ones.** Databases and stopped `qc-wt*-redis` containers
  from earlier rounds. `scripts/worktree/new.sh` will reuse the names. Dropping them is destructive
  and is the owner's call — and the check above must be run first, per name, every time.
- **~14 GB of reclaimable Docker** (images, volumes, build cache). A prune would also touch the
  other project on this machine, so it is not something to do quietly.
- **Postgres `max_connections` is 100.** Five worktrees at the default `TEST_WORKERS=5` is
  twenty-five test processes plus the coordinator's gate. Either raise the limit or start each
  session with `TEST_WORKERS=3`.

---

# The briefing (hand this to each session, with the header filled in)

> **You are session `<N>`. Your lane is `<LANE>`. Your first bundle is issue `<#ISSUE>`.**

You are one of five sessions running endpoint QA on this repository at the same time. A sixth —
the main checkout — coordinates: it merges, runs the full gate, benchmarks, and regenerates the
shared documents. You never do those four things.

**Set up your worktree.** From the main checkout:

```bash
scripts/worktree/new.sh <N> <ISSUE>
```

It gives you `../qc-wt<N>` on a branch off `origin/main`, its own Postgres databases, its own
Redis container, dependencies installed, migrations applied, and an isolation self-test. Work only
in that directory.

**Read these, in this order, before writing anything.**

1. The `parallel-sessions` skill. It is the operating manual for this round: the nine rules, the
   forbidden-file table, how to finish a bundle, what to do with a defect. Everything below assumes
   you have read it.
2. Your issue in full — the endpoint checklist and the bundle's own acceptance criteria.
3. `docs/milestones/M30-endpoint-qa-performance.md` § _The scenario contract_ and § _The bundle
   contract_. Your issue inherits both and does not repeat them.
4. The `endpoint-testing` skill — the shared QA kit. Use it; do not re-derive `asAdmin`.
5. `docs/milestones/lane-contract.md`. It is long, and it is a catalogue of guards that were
   **green for the wrong reason**, each with the incident that produced it. It is the single
   highest-value read in this repository for the work you are about to do.

🔴 **Check the nouns before you write the bundle.** A bundle's acceptance criteria are generated
from a breakdown written months earlier, and three lanes in one round found one that had gone
stale — an instruction to skip against an issue that had since closed, a coverage count that
overstated what a test does, and a criterion naming a column that does not exist on the model it
names. The last kind has a tell: **a criterion that cites an identifier is making a claim the
repository can settle in seconds.** A field name goes to the schema, a route to the route table, a
capability to the catalogue. Do that pass before you plan scenarios, not after you have written
one against a field that was never there.

If a premise is wrong, say so and invert it — do not quietly satisfy it. An instruction to _skip_
is the only kind that leaves no trace when it goes stale: a skipped scenario linked to a closed
issue reads as diligence for ever and tests nothing.

**Your unit of work is a bundle.** For each endpoint in it: enumerate the scenarios by status
class first, write the scenario document under `docs/endpoints/scenarios/<area>/`, write the test
under `test/endpoint/<area>/`, and assert the round-trip. A 2xx is not proof of anything.

**What is actually being asked of you.** Not coverage. The programme's output is **defects
found**, and a bundle that produces none is more likely to have written shallow tests than to have
found clean code. Seven bundles have produced eight filed issues, including an admin account
takeover and a demotion that kept its privileges. Look for those.

**Prove every 🔴 scenario can fail.** Break the code, watch the guard go red, restore it. Two
things about that, both of which have cost real time here:

- Assert the sabotage anchor is **unique** before writing it, or you will patch a different
  function, see the test pass, and conclude the test is weak when it is fine:
  ```python
  assert old in s and s.count(old) == 1, f"anchor appears {s.count(old)} times"
  ```
- Restore with `git checkout -- <explicit src path>`, never a `/tmp` copy — and never a bare
  `git checkout --`, which restores to HEAD and therefore deletes any fix you have not committed.

**Never change product behaviour to make a test pass.** A missing `await` or a wrong status
constant may ride in your MR with a `type::bug` issue linked. Anything touching a contract, a
schema, shared logic or money: file the issue, `skip` the scenario with a comment linking it, say
so in the MR. A skipped scenario with an issue is honest. A scenario rewritten until it passes is
a lie that gets believed for months.

**Before you push, run exactly this — not the full gate:**

```bash
npm run typecheck && npx vitest run test/endpoint/<area> && npx vitest run test/endpoint/_meta/
```

`npm run typecheck` is four tsconfigs and the test one is strict. `test/endpoint/_meta/` is the
fail-closed registry set your own area run never touches; it takes eight seconds and it is the
single most common reason a bundle goes red twenty minutes after it looked finished. The full
`npm run gate` is thirteen minutes and belongs to the coordinator, once per merged batch.

**Do not benchmark.** Concurrent `autocannon` runs measure each other; the coordinator benches per
area after merge. 🔴 **`perf: pending` is not a field** — `parseScenarioDoc` reads only
`perf.notBenchable`. Omit `perf` entirely for an endpoint that can be benched and has not been, and
write `notBenchable` with a true reason for one where a load test would measure a rate limiter, a
one-time code, or a fixture running out.

**Push, never merge.** Open the MR against `main` with the issue linked, then report: the MR
number, the counts your fast check printed, every issue you filed, and everything you skipped and
why. Do not close your issue — it closes on merge. Then start your lane's next bundle without
waiting.

**Escalate on the GitLab issue, not only in chat.** A finding mentioned only in a message dies
with the session; a comment on the issue outlives the branch. That applies to anything you need
from the coordinator too: a forbidden file, a migration, an i18n message, a harness change.

**Standing rules.** No AI or assistant attribution anywhere — commits, code, comments, issues, MR
descriptions; the author is the owner. Never commit anything under `.claude/` except `skills/` and
`commands/`, and never `tools/project-mcp/knowledge/99-notes.md`. Stage explicit paths; never
`git add -A`. Never point your `.env` at `quarkino_core_test` or `localhost:6385` — those belong
to the main session and you will truncate its tables mid-run.
