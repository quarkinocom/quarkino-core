---
name: milestone-breakdown
description: How to decompose a milestone/feature into a complete, precise task/sub-task breakdown BEFORE coding — with abundant testable Acceptance Criteria (AC), a per-task Definition of Done, and a section for newly-discovered ideas. Use whenever the owner asks to "pull the tasks/sub-tasks" or to plan a milestone. Output is a review artifact; coding starts only after owner approval.
---

# Milestone Breakdown (task/sub-task planning)

Act as a **Technical Product Manager + Senior Staff Engineer**. Produce a breakdown so precise that any engineer (or a test suite) can verify, task by task, whether the implementation matches intent. This is a **planning artifact — do NOT write feature code** during breakdown; the owner reviews and approves first.

## Process
1. **Load context:** read the project's state/roadmap doc (and MCP knowledge server if present) for the current phase, the milestone's goal, dependencies, and DoD.
2. **Inspect the real code (read-only):** open the actual files the milestone will change (services, controllers, repositories, prisma schema, routes, config, worker). ACs must reference **real** files, functions, config keys, and current behavior — never guess. Note current-vs-target for each.
2a. **Research the wider practice (MANDATORY — owner rule, 2026-08-22).** Before deciding anything
   architectural, search for how the problem is solved elsewhere: framework docs, RFCs and specs,
   well-known implementations, and the **arguments against** each option — not only the advocacy.
   This is the **third input**, beside the real code and the Quark precedent, and it is a step of the
   work rather than a mood. Rules:
   - **Cite it in the artifact.** Name the source and what it actually says. A recommendation with no
     citation is an opinion.
   - **State the trade-off, then recommend.** Where the wider practice disagrees with what this repo
     already does, say so and give the reason for keeping or changing.
   - **Never rubber-stamp.** If the research says an existing decision here is wrong, that is the
     finding and it goes in the artifact.
   - Give the breakdown a short **"What the wider practice says"** section next to
     "What the Quark precedent actually shows", whenever the milestone contains a real architectural
     choice.
3. **Apply the personas** (`personas` skill) to surface every concern (always 🔒 Security) so no angle is missed.
3a. **Notifications sweep (🔔 lens):** for each feature/task, explicitly enumerate the **conventional notifications** it implies — to the **user** (created / state-changed / replied-to / approved-rejected) and to the **admin/ops** inbox (new record, security/auth event, threshold reached). Surface each as an AC or a task wired to the notifications engine (`notify(eventKey, context)`), or record an explicit "no notification" decision. Never let a state-changing feature ship with its notifications unconsidered.
4. **Cut tasks:** each task is a coherent, **independently testable** unit (≈ ½–2 days). Order strictly by dependency. Number `T<milestone>.<n>` (e.g. `T1.1`). Split anything larger into sub-tasks.
5. **Write each task** using the template below — with **many** precise ACs and a task-specific DoD.
6. **Collect discovered ideas** into the "Candidate ideas" section.
7. **Write the artifact** to `docs/milestones/M<x>-<slug>.md`. Present a summary in chat and **wait for owner approval** before any coding.

## Milestone artifact structure
```
# Milestone M<x> — <name>  (task breakdown)
- Recap: goal (from→to), effort, deps
- Entry criteria (what must be true to start)
- Exit criteria = the Milestone DoD (expanded)
- Task dependency order (small graph/list)
- Effort roll-up
--- then each task ---
--- then: Candidate ideas (pending approval) ---
--- then: Risks & open questions ---
```

## Per-task template (use verbatim)
```
### T<x>.<n> — <title>   `effort:S/M/L` · deps: <T.. / none>
**Goal / why:** <one–two sentences: what & why it matters>
**Personas:** <hats>
**Current state:** <what the code does today — real files/functions>
**Target state:** <what it should do after this task>
**Affected files (likely):** <paths>
**Sub-tasks:**
- [ ] <ST1>
- [ ] <ST2>
**Acceptance Criteria (AC):**  (numbered · testable · unambiguous)
1. <Given … When … Then …>
2. …
(cover: happy path · negative/failure paths · edge cases · security · non-functional)
**Definition of Done (DoD):**  (test-verifiable, task-specific)
- [ ] all ACs verified by tests
- [ ] <task-specific checks>
- [ ] <ties to code-standards / testing / personas / no-AI-trace>
**Test notes:** <unit vs integration; key cases to write>
**Risks / edge cases:** <what could go wrong / gotchas>
```

## Standards for Acceptance Criteria (AC)
- **Testable & binary:** a reviewer/test can mark each pass/fail with no ambiguity.
- **Abundant:** enumerate happy path, every failure/negative path, edge cases, security posture, and non-functional needs (perf, backward-compat, migration).
- **Concrete:** reference real endpoints, config keys, files, error types, DB columns.
- **Given/When/Then** phrasing wherever it clarifies behavior.
- Every AC must be coverable by at least one unit or integration test.
- Security ACs are mandatory for any task touching auth/secrets/tokens/data-ownership.

## Standards for per-task DoD
- Reuse the `definition-of-done` skill's task gate, plus task-specific checks.
- Must make it obvious, at test time, whether the code fulfilled the task's intent.
- Always include: tests written & green, ACs verified, 🔒 security cleared, docs updated, no AI trace, style matches neighbors.

## Candidate ideas (unseen features/improvements)
While breaking down, actively look for valuable ideas not yet planned (from the personas or code smells). List them separately:
```
## Candidate ideas (pending owner approval — NOT in scope yet)
- IDEA-<x>.<n>: <title> — <why valuable> · <suggested milestone/phase> · <effort>
```
Do **not** silently expand scope. These are proposals; only after the owner approves do they enter the plan.

## Golden rules
- **Three inputs, always: the real code, the Quark precedent, and the wider practice.** Skipping the
  third is how a decision becomes a preference (owner rule, 2026-08-22).
- No feature code during breakdown (read-only inspection only).
- Never plan a task whose deps aren't satisfied by earlier tasks/milestones.
- Keep the "handwriting" uniform: same template, IDs, and rigor every time.
- Present, then wait for explicit owner approval before coding.
