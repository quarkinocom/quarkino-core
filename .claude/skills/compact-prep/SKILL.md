---
name: compact-prep
description: Run BEFORE the user presses /compact. Persists everything needed to resume with zero loss into memory + the project MCP knowledge server, so no context is lost across the compaction. Invoke when the user says they're about to /compact, asks to "save before compact", or types /compact-prep.
---

# Compact Prep (save-everything-before-/compact)

## 🛑 This is for the MAIN checkout only. Do not run it in a worktree.

Check first: if `git rev-parse --show-toplevel` is not `<repo>`,
**stop and do the worktree routine instead** (`.claude/commands/do-milestone.md` §0.5).
Both outputs below are wrong from a worktree, and one of them fails silently:

- **The auto memory** lives under a project directory keyed to the checkout's PATH. A worktree
  gets its own — and none of them have a memory directory at all. Notes written there go
  somewhere nothing reads. They do not conflict; they **vanish**, which is worse, because a
  conflict is visible.
- **The MCP note** appends to `tools/project-mcp/knowledge/99-notes.md`, which is a **tracked
  file**. Several lanes appending to it produce a genuine multi-way conflict at merge.

A lane's durable places are its **commit**, its **`docs/mr/<branch>.md`**, and its **GitHub
issue**. Those three are visible to every other session and to the coordinator. Nothing else it
writes is.

> ⚠️ **They are not equivalent, and only the issue survives the merge.** A pull request body has the same
> half-life as a code comment nobody re-reads: one person, on the day it merges. A finding you are
> right not to *fix* still has to be **filed** — otherwise "recorded" means recorded somewhere that
> stops being read the moment the branch is gone. (M55, 2026-09-03, on #694.)
## What this costs, and the cheaper thing

This routine is thorough and therefore slow. It is the right price at a genuine boundary — the
end of a round, a handover, a deliberate `/compact`. It is the wrong price after every task.
Per-task, the running report in `docs/mr/<branch>.md` is a minute and covers the same ground for
the work in flight.

The user compacts often and doesn't want to repeat the same "save this to memory/MCP"
instructions each time. When they signal a compaction is imminent, run this routine so a
fresh context window can pick the work up exactly where it stopped.

**Do NOT run `/compact` yourself** (only the user can). **Do NOT start the next task**
until after the user has compacted and given the go. Your job here is purely to persist state.

## What to do (every time)

1. **Update the ⭐ RESUME block in `current-position.md`** (the auto-memory file). Prepend a
   fresh, dated block and demote the previous one to `(historical)`. It MUST contain, concretely:
   - **Where work stopped** and the **immediate next step** (the exact next task id / action).
   - **Active branch + base commit**, and whether it's pushed/merged (pull request number if any).
   - The **current milestone + task**, and the per-task commit list so far (short hashes + one-liners).
   - **Every owner decision locked this session** (verbatim intent, not paraphrase), especially
     anything that overrides a default.
   - **Grounding facts**: the real files / functions / migrations / settings a resumer must know,
     and any gotcha discovered (so it isn't re-derived or contradicted).
   - The **green-gate command** and how long tests take, Node version bootstrap, and standing rules
     (no AI attribution in commits; `.claude/` never committed; ASK before each push).
   - Open questions still pending an owner answer.
2. **Append a comprehensive MCP note** (`mcp__quarkino-core-knowledge__append_note`) that mirrors the
   resume block — the MCP survives independently of the memory files. Include commit hashes, the
   design, the decisions, and the roadmap position.
3. **Update the milestone artifact + roadmap memory** if the phase moved: mark the milestone doc's
   status line, and update the white-label programme roadmap line (and its `[[links]]`).
4. **Sweep for anything living only in ephemeral chat context** — a decision, a security constraint,
   an in-flight uncommitted change, a test that was adjusted, a naming choice — and write it down.
   Prefer over-capturing the *why* behind a change (the code already records the *what*).
5. **Confirm to the user**: state plainly what was saved and that it's **safe to `/compact` now**,
   then stop and wait. After they compact and say to continue, resume from the RESUME block.

## Golden rules

- Persist the **why** and the **next step**, not a code dump — the repo + git history hold the code.
- Convert relative dates to absolute; keep one canonical RESUME block (don't fork the truth).
- Never delete a still-true memory; demote to `(historical)` instead.
- This skill only *saves*; it never compacts, pushes, merges, or starts new build work.
