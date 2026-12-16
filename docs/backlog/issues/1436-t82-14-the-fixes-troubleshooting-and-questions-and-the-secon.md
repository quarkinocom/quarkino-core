# T82.14 — The fixes, troubleshooting and questions, and the second round

> Carried over from the previous tracker: issue 1436, opened 2026-10-14. Milestone: M82 — Starting a Project on the Core. Labels: area::api-contract, area::dx, area::ops, effort::M, persona::docs, persona::dx, persona::qa, type::task.

> **Milestone:** M82 — Starting a Project on the Core · **Breakdown:** [`docs/milestones/M82-starting-a-project.md`](../blob/main/docs/milestones/M82-starting-a-project.md)
> **Depends on:** T82.13

## Goal

Fix what round 1 found, collect what the trial and the test learned about failure
into the troubleshooting page, and run again until nothing blocks.

**Personas:** 📚 Docs · 🧪 QA · 👨‍💻 DX

## Current state

After T82.13, a defect list; the trial's report (T82.8) with its snags; no
troubleshooting page. The guide's "Not possible yet" notes are scattered through its steps.

## Target state

- Each round-1 defect fixed in the page it names, or recorded as a core issue the page now links.
- `docs/handbook/troubleshooting.md`: symptom → cause → fix → link, for each failure the trial,
  the proof and round 1 met (a refused `project:check`, a stale document, a missing tag in a
  shallow clone, a boot that refuses a module list, a migration the upgrade refuses, an instance
  that is a development install, a lockfile conflict); and the questions a new team asks, each
  answered with a link (why a fork and not packages; when packages come; may I edit this file;
  how to ask for a seam).
- **Round 2**, a fresh tester on a fresh fork with the same brief, its log committed as
  `docs/releases/handbook-test-round-2.md`. If it finds a blocking defect, it is fixed and a third
  round is run; M82 does not close with a blocking defect open.

## Affected files (likely)

Any `docs/handbook/*.md`, `docs/building-a-project.md`,
`docs/handbook/troubleshooting.md` (new), `docs/releases/handbook-test-round-2.md` (new),
`test/unit/handbook.test.ts`.

## Sub-tasks

- [ ] One commit per fixed defect, naming it.
- [ ] The troubleshooting page.
- [ ] Round 2 under the same protocol; round 3 only if needed.

## Acceptance Criteria

1. Given round 1's defect list, then each blocking defect has a commit that fixes it or a linked
   core issue, and each minor one the same or a recorded reason to leave it.
2. Given the troubleshooting page, then each entry has a symptom a user would see (an error text,
   an exit code), its cause, its fix, and a link; each error text is copied from a real run.
3. Given round 2's log, then it records no blocking defect, or a round 3 follows and records none.
4. Given round 2, then the tester reached every done-criterion of the brief, or the one it could
   not is a filed core gap that the Handbook names as not possible yet.
5. Given the Handbook after this task, then the handbook test is green and every page is linked
   from the entry page.

## Definition of Done

- [ ] All ACs verified on the committed logs and commits.
- [ ] The final round's time to each done-criterion recorded beside round 1's.
- [ ] No AI trace.

## Test notes

As T82.13.

## Risks / edge cases

Fixing for one tester's path can over-fit; a fix is written as the general
answer, and round 2 uses a fresh agent, not the round-1 transcript.

---
