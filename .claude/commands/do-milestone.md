---
description: Take one milestone or feature from its issue to a pull request, gated, in its own worktree. Built for parallel sessions on GitHub.
argument-hint: <milestone> (e.g. M36)
---

# Do milestone $1

You are building **all of $1**, alone, in your own worktree, and taking it to a pull request a
coordinator can put in the merge queue without redoing your work. One milestone, one worktree, one
branch, one pull request, one report. You touch nothing else.

> **GitHub, not GitLab.** Work is tracked on GitHub with `gh` (the `issue-tracking` skill) and lands
> as a pull request through the merge queue (the `merge-request` skill). `scripts/gitlab/*`, `glab`
> and `.gitlab-ci.yml` are the retired flow: still in the tree for now, **never run**. A milestone
> breakdown under `docs/milestones/` is history; a new piece of work is described by its issue, and
> the issue is the breakdown. `$1` is whatever names the work: a milestone id with a breakdown, or an
> issue number (`#123`).

Read this whole file before your first tool call.

---

## 0. Orientation

**Every Bash call starts with `source ~/.nvm/nvm.sh >/dev/null && nvm use 26 >/dev/null`.** The
shell's default Node is old, and nothing persists between calls — each Bash invocation is a fresh
shell. This is the first thing that bites, every time.

Three sources, in this order:

1. **The issue** (`gh issue view <n> --comments`) and, where one exists, **`docs/milestones/$1-*.md`** — the breakdown, authoritative over any summary of it.
   Read **`## Decisions taken`** first. Every open question this document once ended with was
   answered before you were dispatched, and each answer is folded into the task it affects as a
   numbered acceptance criterion. That section is why you can work unattended.
2. **The project MCP** — `tools/project-mcp` serves the knowledge base.

   > 🔴 **MCP tools are deferred.** Not seeing `mcp__quarkino-core-knowledge__*` in your tool list does
   > not mean the server is missing — the coding agent defers tool schemas once they pass a context
   > threshold. Load them, then use them:
   >
   > ```
   > ToolSearch("select:mcp__quarkino-core-knowledge__search,mcp__quarkino-core-knowledge__read_doc")
   > ```
   >
   > Only if that returns **no match** has the server actually failed. Then read
   > `tools/project-mcp/knowledge/` directly and say so in your report.

3. **The skills.** `parallel-milestones` is your operating manual and is **not optional**. Then
   `code-standards`, `testing`, `definition-of-done`, `personas`, `merge-request`,
   `response-contract`, `endpoint-testing`, `i18n` — whichever the work touches.

Then read **every issue the work covers, in full, including the comments** (`gh issue view <n>
--comments`). The decisions were mirrored onto the issues they affect; the comments are not
decoration. There is no per-task issue on GitHub: an item is a line of a checklist in an umbrella
issue (#3 to #21; the order of work is #22), and the number to check against the work you were
given is the umbrella's.

---

## 0.5 Surviving compaction — read this before you write anything

A milestone does not fit in one context window. Yours **will** be compacted, probably more than
once, and probably not at a moment you chose. This section is what makes that a non-event.

**What compaction actually does:** it replaces the conversation with a summary. Your files, your
commits and your branch are untouched — nothing you built is at risk. What you lose is what you
only ever *knew*: a decision you took, a guard you verified by breaking it, a pinned count you
changed and why.

**What comes back on its own, from disk:** the project instruction file, the auto memory, and **up to five
of the files you most recently read or edited**. A file over ~5,000 tokens comes back as a path
reference without its content. Invoked skills are re-injected but capped, oldest dropped first.

**Everything else is a summary of a summary.** So write the things that must not be lost into a
file, and keep that file small enough to come back whole.

### The running report — start it with your first commit, not your last

`docs/mr/<branch>.md` is the pull request description you owe anyway (see the `merge-request`
skill). Write it **as you go**, and it doubles as the thing that restores you after a compaction —
it is in your worktree, in git, on your branch, and because you touch it every task it is almost
always among the five files re-read for you.

After **every** task, in the same commit as the work:

- [ ] The commit you just made — hash and one line.
- [ ] **Any pinned count you changed, with the old value, the new value, and the reason.**
- [ ] **Any registry or shared file you touched** (`bundle-map.ts` entries, `scoped-tables.ts`,
      `personal-data.ts`, `retention/policy.ts`, `catalog.ts`, i18n catalogues).
- [ ] **Every guard you verified by breaking it** — and what the break was. This is the single
      thing most expensive to lose: a verification you cannot remember doing is a verification you
      must do again, and a verification you *wrongly* remember doing is worse than none.
- [ ] Any decision the coordinator gave you, in one line.
- [ ] Acceptance criteria met, and any you know are NOT met.
- [ ] What is left.

Keep it under ~5,000 tokens. If it grows past that, it stops being re-read in full — trim the
narrative, keep the facts.

### Do NOT run `compact-prep` in a worktree

That skill is written for the coordinating session and both of its outputs are wrong from here:

- The **auto memory** it updates lives under a project directory keyed to *your worktree path*, not
  the repository's. It is a different, empty memory that nothing else reads — your notes vanish
  silently rather than conflicting, which is worse.
- The **MCP note** it appends to, `tools/project-mcp/knowledge/99-notes.md`, is a **tracked file**.
  Three lanes appending to it produce a genuine three-way conflict at merge.

Your durable places are: **the commit**, **`docs/mr/<branch>.md`**, and **the GitHub issue**
(a comment). All three are visible to every other session and to the coordinator. Nothing
else you write is.

> ⚠️ **They are not equivalent, and only the issue survives the merge.** A pull request body has the same
> half-life as a code comment nobody re-reads: one person, on the day it merges. A finding you are
> right not to *fix* still has to be **filed** — otherwise "recorded" means recorded somewhere that
> stops being read the moment the branch is gone. (M55, 2026-09-03, on #694.)
### Leave auto-compact ON

Turning it off does not give you more room; it replaces a summary with a hard "prompt is too long"
error, mid-task. If you want to control *when* it happens, run `/compact <what to keep>` yourself at
a clean boundary — right after a commit, with a clean tree — rather than being caught mid-edit.

**Commit before you compact.** With a clean tree the worst case is "where was I", which the running
report answers. With twenty-seven modified files it is "what were these".

---

## 1. Claim it — before the worktree, before the first edit

Confirm the number is the right issue, then claim by a comment on it:

```bash
source ~/.nvm/nvm.sh >/dev/null && nvm use 26 >/dev/null
gh issue view <n> --json number,state,title --jq '"\(.number) | \(.state) | \(.title)"'
gh issue view <n> --comments | grep -i "taking\|claimed" || true     # is it already taken?
gh issue comment <n> --body "Taking $1: <what, in a line> (branch feat/<name>)"
```

**If someone already claimed it and the branch exists, stop and report it**: another session may
hold it. Do not assume the claim is stale.

> **Why the number is checked first.** A guessed identifier looks exactly like a known one until it is
> checked; a claim on an unrelated issue reads as success and silently stops the next session from
> picking up the work that is actually free. Every other identifier in this flow comes from a file you
> can read (the branch name, the breakdown filename, the report header). This one comes from
> `gh issue view`, which you run.

If work stops for any reason, hand it back (§7). A claim nobody is progressing reads as "someone
has this" and stops the next session picking it up.

---

## 2. Your own worktree — never the shared checkout

Other sessions are working in this repository right now. A git checkout has one `HEAD` and one
index; sharing it corrupts both.

```bash
source ~/.nvm/nvm.sh >/dev/null && nvm use 26 >/dev/null
cd <repo>
WT_MODE=feature WT_BRANCH=feat/<milestone-slug> scripts/worktree/new.sh <n> <any-issue-iid>
```

`<n>` is your worktree number, 1–3 — the coordinator gives it to you, and it decides your databases,
your Redis port and your paths. The script branches from `origin/main` (not from whatever the shared
checkout has), gives you **your own Postgres databases and your own Redis container**, installs
dependencies, applies migrations, and then **proves the isolation** with a self-test rather than
assuming it. If that self-test fails, stop: your worktree may be pointed at another checkout's
database, and running the suite would truncate its tables.

Everything after this happens inside your worktree.

---

## 3. Build it, sub-task by sub-task

Follow the breakdown's task order — it is a dependency order, not a preference. One commit per
sub-task, each passing the gate on its own, **and each updating `docs/mr/<branch>.md` in the same
commit** (§0.5). The report is not paperwork for the end; it is the only part of your working memory
that survives a compaction.

The parts that get skipped and should not be:

- **The acceptance criteria are the specification.** Work through them; do not re-derive the design
  the breakdown already settled.
- **A reproducing test first** wherever you are fixing a defect. Write it, watch it fail, then fix.
- **Verify every new guard against the broken code.** Break the thing, watch the test fail with a
  message that names the problem, restore **with `git checkout -- <file>`, never from a `/tmp`
  copy** — and **only on a file that is committed, STAGED, or untouched**. `git checkout --` restores
  from the **index**, so on unstaged mid-edit work it undoes your task rather than your sabotage (it lost an entire
  Prisma model once, presenting as seven unrelated test failures). **`git add` the file before you break it** —
  one extra command, and it is the difference between restoring your work and restoring the last
  commit. On anything else, reverse the edit by hand and re-run to prove it, and say so in the commit AND in the running report. A test that has only ever been seen
  green is not known to guard anything.

  ⚠️ **A break that does NOT fail the test is information, not a pass.** Either the guard is
  worthless or something else is serialising or satisfying the path. Two rounds running, a sabotage
  passed for the wrong reason here: once because an unrelated row lock serialised the whole path,
  once because the assertion was a global row COUNT and the forbidden write was an upsert against a
  row a database trigger had already created. Counting is the wrong instrument for "X did not
  happen" whenever anything else writes that table — assert over the specific rows, in a context
  where the thing under test is the only possible writer.

  This database has **13** triggers, invisible in the application source, and **5 of them fire on
  DELETE** — four of those five **refuse** it (`stock_movements_no_delete`,
  `legal_documents_no_delete`, `legal_document_lines_no_delete`, `organizations_forbid_root_delete`).
  `users_enrol_in_root_organization` (AFTER INSERT on `users`) **writes a membership row**, which is
  the one that makes a global `count()` lie.

  **Do not trust that number — query `pg_trigger`.** It said "exactly four" until 2026-09-02 and had
  been wrong for nine triggers and several milestones; the claim only surfaced when the test reset
  stopped using `TRUNCATE` (which fires no row-level trigger) and started using `DELETE` (which fires
  every one). And query a **freshly migrated** database: a stale local one will confirm the wrong
  answer.
- **Match the neighbours** — comment density, naming, error shape, structure. The house style is not
  a preference here; it is what makes 337,000 lines readable by one person.
- **The registry protocol** in `parallel-milestones` governs every shared file you touch. Two of
  them — migration order and pinned counts — are escalations, not judgement calls.

### If you meet an unanswered question

The breakdown's `## Decisions taken` exists so you should not. If you meet one anyway:

- If it does **not** block the rest, note it and keep building everything it does not block.
- If it **does**, stop that task, report the question, and continue elsewhere.

**Do not decide it in the worktree.** A decision made here is invisible to the other sessions and to
the coordinator until it is already load-bearing — which is exactly how a codebase acquires its
second way of doing something.

---

## 4. The gate — local, and authoritative

> **On GitHub the whole gate runs for you.** The pull request's `tests` job runs what the change can
> reach and the merge queue's `gate` runs everything, six shards, on GitHub's runners. Do **not** run
> the whole suite on a shared machine: run `npm run test:impacted -- --base origin/main`, the
> `static` and `generators` groups (`npx tsx scripts/gate/run.ts --group static`), and the guard
> tests the lane's brief names. The full local gate below is for a machine nothing else is using.

```bash
source ~/.nvm/nvm.sh >/dev/null && nvm use 26 >/dev/null
TEST_WORKERS=5 npm run gate > /tmp/gate-$1.log 2>&1; echo "EXIT=$?"
npm run gate -- --list        # what it is about to run, and where each step runs
```

**This block used to list the commands, and it listed seven of ten.** `gen:collection:check`,
`gen:index:check` and `spec:diff` ran in CI and in no document any lane had, so every lane's local
gate reported the same green as one that had run them — and the first thing that cost was a
merge-time failure on a lane that had done nothing wrong. The list now lives once, in
`scripts/gate/definition.ts`, which `.github/workflows/ci.yml` invokes (the `.gitlab-ci.yml` that `test/unit/gate-definition.test.ts`
also reads is the retired pipeline, kept for now) and which that test fails on if they drift.

The runner prints `✓ <step> → exit N` per command and ends with **`The gate failed at: <ids>`**, so
the failing step is named rather than found by scrolling. Report those ids; a lane that says "the
gate is green" without them has told you about its own gate, not about the gate.

⚠️ **NEVER PIPE A GATE COMMAND — not one of them, not just the suite.** One command per line,
output unpiped, exit code read. Piping into `tail` replaces the exit code with `tail`'s, which is
always 0, and it discards all but the last line of a multi-line report.

This warning used to name only the suite, and a lane read it, applied it correctly to `vitest`, and
then did the forbidden thing to the other five commands in the same gate:

```bash
npm run typecheck 2>&1|tail -1; npm run lint 2>&1|tail -1
```

Three faults: `tail -1` throws away a multi-line eslint report, `;` lets a failure pass without
stopping the chain, and the exit code being checked is `tail`'s. Four real lint errors survived a
whole milestone while every gate run reported green. **CI caught it because CI pipes nothing.**

⚠️ **"All tests passed" is NOT "the suite passed". READ THE EXIT CODE.** Vitest sets a non-zero
exit code for an **unhandled error** even when every test passes — and the exit code is then the
only symptom. A lane's suite reported `562 passed / 5285 tests` with `EXIT=1`, and the cause was a
stream being `destroy()`ed with writes still queued: `ERR_STREAM_DESTROYED` thrown asynchronously
from a filesystem callback, outside any try/catch, which in the worker crashes the process on every
cancelled export. Nothing failed. Nothing could have — no assertion can see an unhandled rejection.
Under a piped gate it would have read "562 passed" and shipped.

So: `> "$GATE_LOG" 2>&1; echo "EXIT=$?"` on the same line, and **believe the number, not the
summary line**. `GATE_LOG` is per-worktree — `/tmp/gate-$(basename "$(git rev-parse
--show-toplevel)").log` — because one fixed path across five lanes hands the loser a coherent
log about somebody else's branch, and nothing about that looks wrong. If it is non-zero and nothing failed, search the log for `Unhandled`.

**Where each step runs is part of the definition, not folklore.** Shard 1 runs the three static
commands, the four generator checks and `spec:diff`; both shards run their half of the suite. The
asymmetry goes the other way too: **CI does NOT run `format:check`**, so a formatting problem never
surfaces there and is entirely yours to catch. `npm run gate -- --list` prints all of that, and
`--ci` shows the same list as CI runs it.

- **`tsc` is separate from the suite.** Vitest transpiles without typechecking, so a green suite is
  not a green `typecheck`.
- **`format:check` will name `tools/project-mcp/knowledge/99-notes.md`.** That file is never
  committed; the warning is expected. Any other file is yours.
- **`TEST_WORKERS=5`, not the default.** Three concurrent suites on one machine oversubscribe the
  CPU and tests start failing on timeouts that have nothing to do with your change.
- **A generated-artefact check failing means you added an endpoint and did not regenerate.** Run
  `npm run gen:inventory && npm run gen:bundles`, and commit the result *with* the change. The three
  are a chain: a downstream generator reads what an upstream one wrote and **succeeds on stale
  input**, so the runner stops the group at the first failure rather than collecting a green about
  yesterday's tree.

---

## 5. The side-effect sweep — before you commit

You changed one thing. Now ask what else it touched, using the `personas` skill as the checklist. A
change that is correct in its own file and wrong one layer out is the expensive kind.

🔒 **Security always applies.** Then whichever fit: 🗄️ Data · 🌐 API · 🌍 i18n · 📊 Product ·
🧪 QA · 🎨 Admin experience.

**Run the gate layer directly rather than discovering it one failure at a time.** There are about
twenty-seven fail-closed checks, not the handful anyone remembers, and thirty-one seconds now beats
finding five of them inside a twelve-minute run later. Run the first block the moment a **model**
exists — per model, so the failure names one thing — and the second the moment an **endpoint** does:

```bash
# model-level gates — 10 files, 138 tests, ~11 s
npx vitest run test/unit/scoped-tables.test.ts test/unit/personal-data.test.ts \
  test/unit/retention-policy.test.ts test/unit/entry-copy-behaviour.test.ts \
  test/unit/layout-copy-behaviour.test.ts test/unit/field-copy-behaviour.test.ts \
  test/unit/history-registry.test.ts test/unit/conformance-rules.test.ts \
  test/unit/endpoint-bundles.test.ts test/unit/policy-enforcement-meta.test.ts

# endpoint-level gates — 17 files, 101 tests, ~20 s
npx vitest run test/endpoint/_meta/
```

Concretely, and not by feel:

- **New model?** Four registries, not three, and a fifth if it is organisation-scoped:
  `personal-data.ts`, `scoped-tables.ts`, `retention/policy.ts`, `model-copy.ts` (if it points at
  `entries`), **and a FACTORY in `test/integration/organization-leakage-matrix.test.ts` if
  `scopingColumns()` yields it** — that last one has caught three separate lanes and is not on
  anybody's mental list. It fails rather than skipping, but only for models carrying their own
  organisation column; a model scoped through a parent correctly has nothing to prove there, which
  means the matrix passing is NOT coverage of it. What protects those is
  **`test/endpoint/_meta/organization-scope-parent-reads.test.ts`** — a separate rule, with a
  separate corpus.

  ⚠️ **This paragraph named `organization-scope-reads.test.ts` until 2026-09-04 and that was wrong**
  (#688). That rule derives its corpus from `scopingColumns()`, which yields only models with their
  own column — so parent-scoped models were in **neither** guard, and both were green having
  measured nothing about them. A missing guard is a gap; a guard a document says covers you is a gap
  plus a reason not to check, which is why this sentence is the defect rather than a symptom of it.
  Two live cross-organisation leaks were sitting behind it (#692, #704).
- **New queue?** `test/helpers/queue-mocks.ts` needs TWO entries — the queue AND its `schedule*`
  function — or `conventions.test.ts` names the missing one. It has caught two lanes. And
  `queue-names.ts` plus `worker.ts` (five hunks) conflict for every lane that registers one.
- **New endpoint?** Regenerate the inventory and the bundle map; a new bundle appends as **phase 3**.
- **New permission?** It belongs in `catalog.ts`, and a route declaring one the catalog lacks fails
  at boot. **And prove an operator can actually HOLD it**: roles grant the coarse capabilities, so a
  fine-grained permission no capability expands to is a gate nobody can pass — indistinguishable
  from one that works until somebody needs to pass it. The test that proves it exists is one that
  BUILDS an operator holding it and passes the gate, never one asserting the string is in a catalog.
- **A new migration?** Read the generated SQL before committing it. And note that
  `migrate diff --from-config-datasource` diffs your LIVE database, not the migrations directory, so
  anything already applied there is invisible to it — build a probe database from the migrations
  alone if you need certainty, under your own probe name.
- **New message?** Both `en` and `fa`, or the parity test fails.
- **Changed a pinned count?** Report the old and new value — see the registry protocol.
- **Callers.** Grep every caller of what you changed. A changed signature, a new thrown error type
  or a changed return shape reaches further than the file you edited.

**Write the outcome into your report**, one line per hat that applied. "No side effects" is a valid
answer *when you looked*; it is not a default.

---

## 6. Push, open the pull request — and then stop

```bash
source ~/.nvm/nvm.sh >/dev/null && nvm use 26 >/dev/null
git fetch origin && git merge origin/main
```

A **merge**, never a rebase of a branch you have pushed: the pull request's review and checks follow
its commits. **Then run what your change can reach again, and the generators** (`npm run
test:impacted`, `npx tsx scripts/gate/run.ts --group generators`): a conflict-free merge is not proof
of correctness; two changes can merge with no textual conflict and still break a pinned count or a
generated artefact. If a generated file conflicts, take either side and regenerate, never hand-merge it.

Write `docs/mr/<branch>.md` **in the same commit as your work**, so opening the pull request costs
no second push (a second push cancels the first run of `checks` and doubles the CI queue).

```bash
git push -u origin feat/<milestone-slug>
gh pr create --base main --title "$1 — <name>" --body-file docs/mr/<branch>.md
gh issue comment <n> --body "Pull request #<pr> is open for $1."
```

Link every issue: `Closes #<n>` for a stand-alone issue, `Refs #<n>` for items of a checklist (a
`Closes` on an umbrella issue would close it with items left). Give each item **its own commit**
ending in `Refs #<n> (F-123)`. The items are ticked by hand after the merge.

A defect you filed **outside** the milestone and fixed on this branch is linked the same way.

### 🛑 You do not enqueue.

Push, open the pull request, report, stop. The coordinating session (or the maintainer) enqueues it
after review (`merge-request` says how), in dependency order. This is the rule that keeps parallel
work safe: independent merges produce races on pinned counts and generated files that a clean
merge will not catch, and only the coordinator can see every dependency at once.

**Do not poll the pipeline. Do not wait for CI.** What you ran locally is the verification you are
responsible for; the `checks` and `tests` jobs run the rest on GitHub's runners, not on your machine.

---

## 7. If you cannot finish

Stopping is a legitimate outcome. Leaving the work looking claimed is not:

```bash
gh issue comment <n> --body "Stopped at T$1.x: <where and why>. The branch is feat/<name>; free to take."
gh issue comment <n> --body "Blocked: <what external thing holds it>."
```

Push whatever is finished and open the pull request for it anyway, saying plainly in the
description which tasks are done and which are not. Half a milestone, merged and honest, is worth
more than a branch nobody can read.

---

## 8. Report

- **What you built**, and the one or two design decisions that cost real thought.
- **Which acceptance criteria are met, which are not, and why.** An AC you could not verify is
  reported unverified — never as met.
- **The gate result with the exit code**, and the test-count delta.
- **Every registry you touched**, and any pinned count you changed, with old and new values.
- **The pull request number and the branch.**
- Anything you deliberately did not do.
- Whether the MCP server and the skills were available to you.

Then stop. Leave the worktree in place — the coordinator may need it to bring `main` in.

---

## 9. What the COORDINATOR owes after the merge — not the lane

This section is not for you if you are the lane. It is here because a merge-time step that is
written only in a coordinator's memory runs exactly as often as that memory is loaded, and one was
once silently skipped forty-two times. A procedure not written where the work happens runs by luck.

After a pull request has merged (`git fetch origin main && git log origin/main --oneline -3` shows it):

```bash
source ~/.nvm/nvm.sh >/dev/null && nvm use 26 >/dev/null

# 1. Tick the items it did on the umbrella issue (read, edit, write back only if the read was
#    not empty: the `issue-tracking` skill), and close the issue if its list is done.
# 2. Comment the closing note of `issue-tracking` (pull request, commits, proof, decisions, limits).
# 3. A stand-alone issue the pull request said `Closes` on is closed by the merge: check it.
gh issue view <n> --json state --jq .state
# 4. Remove the branch and the worktree: `git branch -d`, `git push origin --delete <branch>`,
#    `scripts/worktree/remove.sh`.
```

**An item ticked before the merge, or a claim left on finished work, is a defect, not untidiness:**
the first describes work that is not on `main`, the second stops the next session picking up work
that is free. Sweep an umbrella issue's comments for claims whose pull request has merged or closed.
