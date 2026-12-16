---
name: milestone-workflow
description: How to execute any milestone or coding task end-to-end in this backend. Use at the START of every work session, when picking up a milestone/feature, breaking work into sub-tasks, or before writing/committing any code. Ties together context recovery, architecture, testing, personas, DoD, and commit rules.
---

# Milestone Workflow (the master loop)

The entry point for ALL work. Follow it every time.

## Step 0 — Recover context (never work blind)
1. If the project has an MCP knowledge/state server or a state doc, read it first for the current phase, active milestone, and standing decisions (so you don't re-derive or contradict them).
2. Read the target milestone/feature's goal, dependencies, acceptance criteria, and DoD (from the roadmap/breakdown doc, e.g. `docs/milestones/*`).
3. **Do not start work whose dependencies aren't done.** Foundation before features.

## Step 1 — Decompose into sub-tasks
- Break the milestone into small, independently-testable sub-tasks (target: each ≤ ~1 day).
- Sequence sub-tasks by internal dependency. Note which of the 7 personas each touches.

## Step 2 — Build each sub-task (test-first)
Follow **red → green → refactor**:
1. Write a failing test first (mandatory for bugfixes and core/foundation logic). Enumerate scenarios first — see the `testing` skill; for any endpoint work also follow `endpoint-testing` (per-endpoint tests + round-trip verification).
2. Implement per the `architecture`, `code-standards`, `response-contract`, and (for user-facing text/data) `i18n` skills (layered, thin services, typed errors, Node 24, no `any`, validated input, standard error envelope, nothing hardcoded).
3. Make it green; refactor for clarity; keep functions/services small.

## Step 3 — Review through the personas
Run the change through the 7 hats (see `personas`). Always apply 🔒 Security. Address each affected hat's concern before considering the work done.

## Step 4 — Definition of Done
Gate the sub-task and the milestone against the `definition-of-done` skill. Nothing is "done" until its DoD passes (typecheck + lint + tests + coverage + security + no AI trace).

## Step 5 — Commit
- **Conventional Commits** (`feat:`, `fix:`, `refactor:`, `test:`, `docs:`, `chore:`), small and focused (one logical change per commit).
- Reference the milestone/task in the body when useful.
- **HARD RULE: no AI trace anywhere** — no `Co-Authored-By` trailer, no "Generated with", no AI mention in messages or code. Author is the owner only.
- Commit or push only when the owner asks; the owner handles push/merge.

## Step 6 — Keep the knowledge current
When the phase/milestone changes, a decision is made, or a major piece lands, update the project's state/roadmap doc so context survives `/compact`. Update relevant docs if behavior/plan changed.

## Working alongside other sessions
If you are in a git worktree, or another session is active on this repository at the same time,
read the **`parallel-sessions`** skill before touching anything. It owns the lane rules, the
forbidden-file set, the push-but-never-merge protocol, the rebase drill, and what to do when you
find a defect that is not yours to fix. Worktrees are provisioned by `scripts/worktree/new.sh`.

## Consistency ("our handwriting")
Keep the same patterns, structure, naming, and conventions across the codebase. Read neighboring files before writing new code and match them. Uniformity is a feature.
