## Summary

The endpoint-QA programme has run in one session for seven bundles — 37 endpoints, 195 scenarios,
eight defects filed. This opens it to five sessions working simultaneously, and settles the one
question that decides whether that is faster or merely louder: who runs the gate.

It adds the round's assignment document and corrects the `parallel-sessions` skill, which until now
told every lane to run the full gate at the end of its bundle.

## Scope

Four files, three commits. No product code, no test code, no schema.

- `docs/milestones/M30-parallel-round.md` — new.
- `.claude/skills/parallel-sessions/SKILL.md` — rule 6 and § _Finishing a bundle_.
- `.claude/commands/do-bundle.md` — new.
- `scripts/worktree/new.sh` — the QA brief it prints.

## Key changes

**The assignment.** Five worktree sessions, one lane each, each starting in a different area of the
owner's panel order: L7 platform-back-office, L5 content-back-office, L6 commerce-back-office,
L3 identity then L4 member-services, L2 storefront-commerce then L1 public-read. The document lists
every open bundle in each lane, in the order it is to be taken.

The lanes are not a convention. `crossLaneRouteCollisions` in `npm run gen:bundles` already fails
the gate when a route file is claimed by bundles in two different lanes, so the partition is
machine-enforced and a session that stays in its lane is writing files no other session can write.
What would genuinely collide is the **generated** set — `INVENTORY.md`, `endpoints.graph.yaml`,
`endpoints.graph.mmd`, and the bundle sections' "Current state" lines — and no session touches
those; the coordinator regenerates them after each merge batch.

The coordinator takes no lane. It merges, gates, benches and regenerates, and a coordinator that is
also writing tests is a coordinator that stops answering.

**The gate split.** A lane now runs, before pushing:

```
npm run typecheck && npx vitest run test/endpoint/<area> && npx vitest run test/endpoint/_meta/
```

Not `npm run gate`. Its test step alone is twelve minutes, and five lanes running it would spend an
hour of machine time per round proving five times over something that is only true of `main` — the
combination of everyone's work, which no branch contains. The coordinator runs it once per merged
batch.

Adding `test/endpoint/_meta/` matters more than removing the gate. It is the fail-closed registry
set, it lives in a directory a lane's own area run never touches, and it is the most common reason a
bundle goes red twenty minutes after it looked finished. It costs eight seconds.

**`do-bundle`.** `do-milestone` is the wrong shape for this milestone: it claims **every** issue in
the milestone it is given, and M30 has 124 open bundles, so running it would tell four other sessions
their work was taken. The new command's unit is one bundle. It takes an issue iid and a worktree
number, claims the single issue with the `#<iid>` form `issue-status.mjs` insists on, provisions the
worktree, and carries the same fast check as the skill. `scripts/worktree/new.sh` printed the old
instruction in its own brief and now prints the new one.

**The briefing.** The round document ends with the text handed to each session verbatim, with three
blanks: session number, lane, first issue. It points at the `parallel-sessions` and
`endpoint-testing` skills and at `lane-contract.md`, states that the programme's output is defects
found rather than coverage, carries the two sabotage rules that have cost real time here (assert the
anchor is unique; never restore with a bare `git checkout --`), and repeats the standing rules on
attribution, staging and resource isolation.

## Testing & verification

Documentation only. `npx prettier --check` clean on both files. No code path changes, so no suite
was affected; the next full gate run is the coordinator's first batch of the round.

## Behavior / compatibility

No runtime behaviour. One process change: lanes no longer run the ten-command gate, so a bundle's
MR now arrives with typecheck, area and registry counts rather than gate exit codes. The gate still
runs before anything reaches `main`, once per batch, which is where it can prove something.

## Migrations & ops

None.

Three prerequisites for the round need the owner and are deliberately **not** done here, all
destructive or machine-wide: 32 stale `qc_wt*` databases (833 MB) and five stopped `qc-wt*-redis`
containers that `scripts/worktree/new.sh` will want the names of; ~14 GB of reclaimable Docker that
a prune would take from the other project on this machine too; and Postgres `max_connections` at
100 against five worktrees at the default `TEST_WORKERS=5`, which is twenty-five test processes
plus the coordinator's gate. Raise the limit or start each session at `TEST_WORKERS=3`.

## Security 🔒

No security-relevant changes. The briefing repeats the existing prohibition on pointing a worktree
at the main session's database or Redis.

## Reviewer guide

Start with the assignment table and the "Who runs what" table in
`docs/milestones/M30-parallel-round.md` — between them they are the whole proposal. Then rule 6 of
the skill, which is the only behavioural change, and § 1 of `do-bundle.md`, which is the only place
this round can quietly damage another session's work.

## Refs

Milestone M30 — Endpoint QA & Performance. Follows !152, !153, !154.

## Checklist

- [x] All ACs met / DoD passed
- [x] Prettier clean; no code touched
- [x] Docs updated
- [x] No AI trace
