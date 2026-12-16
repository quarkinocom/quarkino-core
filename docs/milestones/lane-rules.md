# Lane rules

The standing brief for a lane working under a coordinator (P1, from M76 T76.2, 2026-09-30). A lane
is one session, usually an agent, doing one scoped task in its own worktree while the coordinator
integrates. **Read this first, then [`lane-contract.md`](lane-contract.md) (at least "If you read
nothing else"), then your lane brief.** The lane brief carries only what is specific: the task, the
files, the base commit, the issue. Everything that holds for every lane is here, so it is said once.

Where this page and `.claude/skills/parallel-milestones/SKILL.md` disagree, this page wins for a
lane under a coordinator: that skill is for a session that owns a whole milestone, gates it, pushes
and opens the merge request. Here those are the coordinator's.

## Who does what

| The lane                                                                                   | The coordinator                                                                                                                                 |
| ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Works only in its worktree (`<worktree>`) and on its branch, from the base its brief names | Creates the worktree (`WT_BASE=<base> WT_MODE=feature scripts/worktree/new.sh <N> <issue>`) and removes it                                      |
| Commits, one logical step each, and runs the targeted checks below                         | Merges the lane's branch into the milestone branch, one lane at a time, in dependency order                                                     |
| Fixes what it finds, files what it cannot (below)                                          | Runs the full suite and `npm run gate`, alone, one at a time                                                                                    |
| Creates issues for its findings, and comments on the issues it works                       | Pushes, opens and updates the merge request, sets `status::in-progress` on the lane's issue before the lane starts, then `in-review` and `done` |
| Reports once, at the end (below), and stops                                                | Writes the record (`docs/mr/<branch>.md`, the milestone document) from the lane's report                                                        |

A lane never pushes, never opens or updates a merge request, never merges or rebases another
branch into its own, never runs `npm test`, the whole suite or `npm run gate`, and never touches
another worktree, the main checkout, `docs/mr/*.md` or the milestone document.

## Fix what you find, file what you cannot

Owner rule: everything stays one piece, and clean.

- **Found in the code you touch, small, and needing no decision** (a defect, a stale comment or
  doc, a test green for the wrong reason, a wrong name): fix it at once, in its own commit, with
  its test. If it is a real defect, also create its issue (`type::bug`) so the fix has a home, and
  name the issue in the commit.
- **Larger, outside your files, or needing a decision:** create the issue at once and keep working
  on what it does not block. Do not fold it into your task and do not leave it only in your report.
- **An issue is written the tracker's way**: English, no trace of AI anywhere, the template in
  `.gitlab/issue_templates/` (`Bug.md`, `Task.md`, `Idea.md`, `Chore.md`), a title in its format
  (`BUG-<AREA>-<n> — what is wrong`; find the next `<n>` with a search first), labels that exist
  (`scripts/gitlab/taxonomy.json`): one `type::`, one `status::`, `area::`, `priority::`, and
  `persona::security` for auth, secrets, money, tenancy or data ownership. The milestone when it
  belongs to one (M76 is id 513). `status::backlog` for what you file and leave;
  `status::in-progress` for what you fix in your branch, with a comment naming the commit.
- **Mechanics**, from your worktree (so `glab` reaches the right host): write the body to a file and
  post JSON, never a quoted string with backticks.

  ```bash
  glab api -X POST "projects/689/issues" --input <file.json> -H "Content-Type: application/json"
  # file.json: {"title": "...", "description": "...", "labels": "type::bug,status::backlog,...", "milestone_id": 513}
  glab api -X POST "projects/689/issues/<iid>/notes" --input <note.json> -H "Content-Type: application/json"
  ```

## Every commit

- Node first: `export NVM_DIR="$HOME/.nvm"; . "$NVM_DIR/nvm.sh"; nvm use 24`.
- `git status --short`, then stage explicit paths. Never `git add -A`, never `commit -a`. Never
  commit `tools/project-mcp/knowledge/99-notes.md`, `.claude/**` or a scratch file.
- Conventional Commits in the house style (read the branch's last thirty subjects): a subject that
  says what, not how, a body that says why, and the decision ids (`D76.8`, `#1301`). **No AI
  attribution**: no co-author trailer, no tool names, in commits, code, comments or issues. The
  author is the owner.
- Checks, all green before the commit:
  - `npm run typecheck` (four configurations, not `npx tsc`);
  - `npx eslint <changed .ts files>` and `npx prettier --check <changed files>` (never with an empty
    list: that lints the whole repository);
  - `npm run deps:check`; when an import is gone, `npm run deps:check -- --tighten` and commit
    `scripts/deps/ratchet.json` and `docs/module-boundaries.md` with the change. A new kernel →
    module import is refused: find the seam instead;
  - a generator your change touches: its `gen:<name>:check`; regenerate with its `gen:<name>` and
    commit the output with the change, never edited by hand.
- **Tests, targeted only**: `TEST_WORKERS=2 npx vitest run <files>`: the tests of what you changed
  and the tests that read it (`grep -rln "<export>" test src --include=*.test.ts`). One vitest run at
  a time. Every change is tested; a file you touch that has no test gets one.
- **Style**: the neighbours' comment density, naming and idiom. A comment says why, and cites the
  task or decision its neighbours cite.
- **Research before an architectural choice** (owner rule): how the problem is solved elsewhere and
  the arguments against, cited in the commit body and in your report.

## Proving a guard

For every rule or guard you add or move: commit it, **name the test that must fail**, break the
rule, watch that test fail, restore with `git checkout -- <file>`, verify with `sha256sum -c`
against a sum taken before. Never on uncommitted work. A sabotage that stays green is a finding:
write the missing test, then sabotage again.

## Safety

- Never open, print or copy `.env*`, a secret, a token or a key. Never touch the development
  database `quarkino_core`. No `docker` commands (the worktree script owns the lane's Redis).
- No deletions of tracked files (`git rm`, `rm`): the permission classifier refuses them. A rename
  (`git mv`) is fine. If a deletion is needed, stop and list it in your report. Never work around a
  refused action.
- Never wait by polling (`sleep`, `pgrep`, `[ -s file ]`): run a command in the foreground with a
  timeout, and read its own exit line.
- **Stop and report** when the task needs a decision your brief does not give, when you would edit a
  file outside your brief's list (`src/modules/composition.ts`, `src/modules/contributions.ts` and
  `src/modules/compose-registry.ts` are the coordinator's unless your brief names them), or when a
  check fails for a reason outside your lane.

## The report (your last message)

English, short, in this order:

1. **Commits**, oldest first: hash and subject.
2. **What changed and why**: the decisions a reader would otherwise re-derive, with the sources of
   any research.
3. **Checks**: typecheck, lint, format, `deps:check` before → after, each test file run with its
   counts.
4. **Sabotages**: what was broken, which test went red.
5. **Issues** created or commented (`#iid` title), and fixes made beyond the task.
6. **Not done**, and why; **questions** for the coordinator.
7. **A record paragraph** for the merge request's running record, in its style. The coordinator
   places it.
