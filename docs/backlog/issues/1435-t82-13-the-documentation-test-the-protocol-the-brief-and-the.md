# T82.13 — The documentation test: the protocol, the brief, and the first round

> Carried over from the previous tracker: issue 1435, opened 2026-10-14. Milestone: M82 — Starting a Project on the Core. Labels: area::api-contract, area::dx, area::ops, effort::M, persona::docs, persona::dx, persona::product, persona::qa, type::task.

> **Milestone:** M82 — Starting a Project on the Core · **Breakdown:** [`docs/milestones/M82-starting-a-project.md`](../blob/main/docs/milestones/M82-starting-a-project.md)
> **Depends on:** T82.9, T82.10, T82.11, T82.12

## Goal

The Handbook is tested the only way documentation can be: somebody who does not
know the core builds a project from it, and every place they stop is a defect (D82.10).

**Personas:** 📚 Docs · 🧪 QA · 👨‍💻 DX · 📊 Product

## Current state

The guide was timed once by its author on two steps. No reader without knowledge
of the core has used any of these documents. A fork carries the core team's agent files
(`.claude/`, `tools/project-mcp/`), which an agent would read by default and which would tell it
what the Handbook should.

## Target state

- **The protocol**, `docs/handbook/testing-the-handbook.md`: who the tester is (a fresh agent
  session with no memory, no skills and no instructions of this repository's, and no access to the
  issue tracker); what it may read (the Handbook, the pages it links to, the code; not
  `docs/milestones/`, `docs/mr/`, `docs/ISSUES.md`, `.claude/`, `tools/`, enforced by the agent's
  read permissions and checked in its transcript); what it is given (the brief, a fork at the
  trial's base, a database, the mirror); what it may not get (help: no question is answered); the
  friction-log format (each step: goal, page read, expectation, outcome, rating, time); what counts
  as a **blocking** defect (it could not continue without guessing) and a **minor** one.
- **The brief**: a neutral product different from the trial's (a person keeps a list of links; an
  operator sees everybody's; saving more than a free number costs from the wallet; a weekly digest;
  an outside metadata fetcher behind a slot; one npm dependency), with done-criteria the tester
  checks itself: the project gate green, its document generated, the client generated, its image
  built, an instance installed.
- **Round 1**, run, with its friction log committed as `docs/releases/handbook-test-round-1.md`,
  each defect classified and filed as a sub-task of T82.14 or a core issue.

## Affected files (likely)

`docs/handbook/testing-the-handbook.md` (new),
`docs/releases/handbook-test-round-1.md` (new).

## Sub-tasks

- [ ] The protocol and the brief; reviewed by the owner before the run.
- [ ] The environment: a fresh fork in a temporary directory, the agent's permissions, a check of
      its transcript for any denied read it attempted.
- [ ] The run, time-boxed (eight hours of agent time), and the log.
- [ ] The defect list.

## Acceptance Criteria

1. Given the protocol, then it says what the tester may and may not read, and how both are
   enforced and checked.
2. Given round 1's transcript, then it shows no read of a forbidden path; an attempted read that
   was denied is recorded as a finding (the Handbook did not answer something the tester went
   looking for).
3. Given the friction log, then every step has a goal, the page read, what was expected, what
   happened, a rating and a time, and a reader can retrace it.
4. Given each defect, then it is classified blocking or minor, and each is either a sub-task of
   T82.14 with the page to change, or a core issue named for the concept.
5. Given the brief and the log, then neither names a client or a product.
6. Given the run, then whether each done-criterion of the brief was reached is recorded, with the
   evidence (command output, pipeline or log line).

## Definition of Done

- [ ] All ACs verified on the committed log and the transcript.
- [ ] The owner has read the defect list.
- [ ] No AI trace in the committed files.

## Test notes

A test cannot judge the log's quality; the handbook test holds the protocol page's
paths and commands.

## Risks / edge cases

An agent is a proxy for a new developer, not one: it reads faster, skips
less, and guesses differently. The protocol says so; a human reading of the Handbook by a team
member who has not worked on the core is IDEA-82.6. A tester that cannot build at all in round 1
(the brief needs something the core cannot do) is a finding about the core, filed, and the brief is
not changed to avoid it.

---
