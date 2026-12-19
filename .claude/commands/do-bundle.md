---
description: Take one M30 endpoint bundle from its issue to a reviewed merge request in its own worktree. Built for parallel QA sessions; the unit is a bundle, not a milestone.
argument-hint: <issue-iid> <worktree-number> (e.g. 622 1)
---

# Do bundle $1 in worktree $2

> Your arguments are **`$1` = the issue number** and **`$2` = your worktree number**, in that
> order. If those two look swapped or identical, stop: see § 1.

You are one of several sessions running endpoint QA on this repository at the same time. You take
**one bundle** — the issue you were given (written `<ISSUE>` below) — from its acceptance criteria to a merge request the coordinator can
merge without redoing your work. Then you take the next bundle in your lane.

This is not `do-milestone`. That command claims **every** issue in a milestone; M30 has more than a
hundred open bundles and claiming them all would tell four other sessions their work is taken.

Read this whole file before your first tool call.

---

## 0. Orientation

**Every Bash call needs `export PATH="$HOME/.nvm/versions/node/v26.13.0/bin:$PATH"` in front of it.**
Your shell is not a login shell, `node`/`npm`/`npx` are not on PATH, and it does not persist between
calls — each Bash invocation is a fresh shell. This is the first thing that bites, every time.

`glab` and everything under `scripts/gitlab/` are the exception: they need **v22.14.0**, and `glab`
must run from inside the repository directory.

Read these five, in this order, before writing anything:

1. **`docs/milestones/M30-parallel-round.md`** — the round. It tells you which lane you are in, which
   bundles are yours and in what order, and what the coordinator does instead of you. Its second half
   is your briefing.
2. **The `parallel-sessions` skill** — your operating manual. The nine rules, the forbidden-file
   table, how to finish a bundle, what to do with a defect that is not yours to fix. Not optional.
3. **Your issue in full, including its comments** — the endpoint checklist and the bundle's own
   acceptance criteria.
   ```bash
   export PATH="$HOME/.nvm/versions/node/v22.14.0/bin:$PATH"
   glab api "projects/689/issues/<ISSUE>" | python3 -c "import sys,json;d=json.load(sys.stdin);print(d['title']);print(d['description'])"
   glab api "projects/689/issues/<ISSUE>/notes?sort=asc&per_page=100"
   ```
4. **`docs/milestones/M30-endpoint-qa-performance.md`** § _The scenario contract_ and § _The bundle
   contract_. Your issue inherits both and does not repeat them.
5. **`docs/milestones/lane-contract.md`** — a catalogue of guards that were **green for the wrong
   reason**, each with the incident that produced it. It is long. It is also the highest-value read in
   this repository for the work you are about to do, and every shape in it cost somebody a day.

Then the `endpoint-testing` and `testing` skills for the shared QA kit. Use the kit. Do not re-derive
`asAdmin` for the fifty-eighth time.

---

## 0.5 Surviving compaction

**Do NOT run `compact-prep` in a worktree.** Both of its outputs are wrong from here: the auto memory
it updates is keyed to your worktree's path, so your notes go somewhere nothing reads — they vanish
rather than conflict, which is worse — and `tools/project-mcp/knowledge/99-notes.md` is a tracked
file that several lanes appending to produce a genuine multi-way conflict.

Your durable places are **the commit**, **`docs/mr/<branch>.md`**, and **the GitLab issue**. Only the
last survives the merge. A finding you are right not to fix still has to be *filed*.

**Leave auto-compact on**, and commit before you compact. With a clean tree the worst case is "where
was I", which the running report answers.

---

## 1. Claim it — before the worktree, before the first edit

🔴 **Confirm the issue number before you claim it, and do not trust this file's rendering of it.**
A round in September 2026 saw the placeholders in this command render the WORKTREE number where the
issue number belonged, so a session was told to claim `#5` — a closed, out-of-scope issue. Nothing
would have refused it: `issue-status.mjs` succeeds loudly on any issue that exists, and a success on
the wrong one reads exactly like a success on the right one.

So the number comes from a source you can read, not from this sentence. Both must agree:

```bash
export PATH="$HOME/.nvm/versions/node/v22.14.0/bin:$PATH"
glab api "projects/689/issues/<ISSUE>" \
  | python3 -c "import sys,json;d=json.load(sys.stdin);print(d['iid'],'|',d['state'],'|',d['title'])"
```

The title must begin with a `T30.` id and the state must be `opened`. Then find that same id in
`docs/milestones/M30-parallel-round.md` and check it sits in the lane you were given. If either
check fails, stop and ask the coordinator — you have been handed the wrong number.

Only then:

```bash
node scripts/gitlab/issue-status.mjs doing '#<ISSUE>'
```

The `#` is required and is not decoration: the command refuses a bare integer, because a target with
no local source of truth is the one that gets guessed. That guard protects the *shape* of the target,
not its value — the check above is what protects the value.

**If it refuses because the issue is already `status::in-progress`, stop and report it.** Another
session may hold it. Do not assume the label is stale.

---

## 2. Your own worktree — never the shared checkout

Other sessions are working in this repository right now. A git checkout has one `HEAD` and one index;
sharing it corrupts both.

```bash
export PATH="$HOME/.nvm/versions/node/v26.13.0/bin:$PATH"
cd <repo>
scripts/worktree/new.sh $2 <ISSUE> <bundle-slug>      # e.g. scripts/worktree/new.sh 1 622 t30.53
```

`$2` is your worktree number. It decides your databases, your Redis port and your paths, and the
coordinator gave it to you. The script branches from `origin/main` — not from whatever the shared
checkout happens to have — gives you **your own Postgres databases and your own Redis container**,
installs dependencies, applies migrations, and then **proves the isolation with a self-test** rather
than assuming it.

If that self-test fails, stop. Your worktree may be pointed at another checkout's database, and
running the suite would truncate its tables.

Everything after this happens inside `../qc-wt$2`.

---

## 3. Work the bundle, endpoint by endpoint

For each endpoint on the issue's checklist, in order:

1. **Audit what already exists first.** Grep for the route path in `test/` before assuming a gap. A
   bundle's generated "Current state" line has been wrong before — T30.8's said all eight endpoints
   were uncovered and two of its acceptance criteria were already met. Where coverage exists,
   reference it from the scenario document rather than writing a second test of one rule; two tests
   of one rule disagree the day the rule changes.
2. **Enumerate the scenarios before writing any of them**, by status class: success with *different*
   payloads, 400, 401, 403, 404, 409, 410, 422, 429, the edges (empty, max length, pagination bounds,
   unicode and RTL, duplicate submits), and the security set. Every protected endpoint asserts 401
   without auth **and** 403 with the wrong capability. Ownership-scoped endpoints assert one person
   cannot touch another's data.
3. **Write `docs/endpoints/scenarios/<area>/<file>.md`** — front-matter plus the scenario table plus
   the prose that says *why* the sharp ones are sharp. `perf: pending`.
4. **Write `test/endpoint/<area>/<file>.test.ts`.** One `describe` per endpoint, titled
   `METHOD /path — free text` with an **em dash**: `conventions.test.ts` reads your endpoints out of
   those titles and splits on it.
5. **Assert the round-trip.** A 2xx is not proof. Read it back, check the row, check every surface
   that should have changed.

🔴 **Check the nouns before you write the bundle.** A bundle's acceptance criteria are generated
from a breakdown written months earlier, and three lanes in one round found one that had gone
stale — an instruction to skip against an issue that had since closed, a coverage count that
overstated what a test does, and a criterion naming a column that does not exist on the model it
names. The last kind has a tell: **a criterion that cites an identifier is making a claim the
repository can settle in seconds.** A field name goes to the schema, a route to the route table, a
capability to the catalogue. Do that pass before you plan scenarios, not after you have written
one against a field that was never there.

If a premise is wrong, say so and invert it — do not quietly satisfy it. An instruction to *skip*
is the only kind that leaves no trace when it goes stale: a skipped scenario linked to a closed
issue reads as diligence for ever and tests nothing.

**What is actually being asked of you is not coverage — it is defects found.** A bundle that produces
none has more likely written shallow tests than found clean code. The seven bundles before this round
filed eight issues, including an admin account takeover by moving an email and a demotion that kept
its role grants.

**Prove every 🔴 scenario can fail.** Break the code, watch the guard go red with a message that names
the problem, restore it. Two things about that, both of which have cost real time here:

- The sabotage must be **proved to have applied, at a unique anchor**. Prettier reflows lines, and one
  guard's text appeared twice in a service, so the patch landed in a different function and the run
  reported the scenario passing — which reads exactly like "the test does not catch this" and would
  have cost a correct test:
  ```python
  assert old in s and s.count(old) == 1, f"anchor appears {s.count(old)} times"
  ```

  🔴 **Uniqueness is not enough either — it does not protect against patching one WRONG place.**
  The assertion above stops you patching two call sites at once. It says nothing about whether the
  site you patched is the one the route reaches. T30.31 dropped `status: "PUBLISHED"` from a WHERE
  clause in `entry.repository.ts`; the string was genuinely unique in the file, the assertion passed,
  the patch applied — and the suite stayed green. The clause belonged to `findPublishedEntryBySlug`,
  and the route calls `findEntryBySlug(..., { publishedOnly: true })`, a different function with its
  own predicate. Sabotaging that one turned **seven** scenarios red.

  The symptom of a wrong-place sabotage is identical to the symptom of a weak test, and that is how a
  correct test gets rewritten into a weaker one. **Follow the call chain from the route to the query
  before believing a green sabotage** — a green result is a claim about your instrument first and
  about the code second.
- Restore with `git checkout -- <explicit src path>`, never from a `/tmp` copy. And never a bare
  `git checkout --`: it restores from the index, so on unstaged mid-edit work it deletes your task
  rather than your sabotage.
- A sabotage that leaves the guard green because a **layer above** it compensates is the interesting
  case, not a failed experiment. Fastify's response schema strips undeclared fields, so a mapper
  returning `passwordHash` left the PII check green; breaking the *schema* turned it red. Record which
  of the two layers is the real guard, and file it.

**Never change product behaviour to make a test pass.** A missing `await` or a wrong status constant
may ride in your MR **with** a `type::bug` issue opened and linked. Anything touching a contract, a
schema, shared logic or money: file the issue, `skip` the scenario with a comment linking it, and say
so in the report. A skipped scenario with an issue is honest. A scenario rewritten until it passes is
a lie that gets believed for months.

One commit per coherent unit, Conventional Commits, **each updating `docs/mr/<branch>.md` in the same
commit**. That report is not paperwork for the end; it is the part of your working memory that
survives a compaction. Stage explicit paths — never `git add -A`.

---

## 4. The fast check — and not the gate

```bash
export PATH="$HOME/.nvm/versions/node/v26.13.0/bin:$PATH"
npm run typecheck \
  && npx vitest run test/endpoint/<area> \
  && npx vitest run test/endpoint/_meta/ \
  && npm run check:changed
```

- `npm run typecheck` runs **four** tsconfigs and `tsconfig.test.json` is the strict one. A green
  `npx tsc -p tsconfig.build.json --noEmit` says nothing about it — strict index access in particular
  compiles for you and fails the gate.
- 🔴 `test/endpoint/_meta/` is the fail-closed registry set, in a directory your own area run never
  touches. A bundle can be 46-for-46 green on its own tests and red twenty minutes later on a registry
  it did not know it owed a row to. Eight seconds. Three bundles have now fired this way.

- 🔴 `npm run check:changed` is **lint and prettier over the files this branch touched** (#1021).
  Nothing else in this list looks at either. Ten times in the M30 round a branch green by every tool
  it had turned a gate step red on `main`, in all five lanes, with nobody at fault — the tool was
  installed and was not in the list. **About a second** scoped this way, against ninety
  repository-wide, which is why it is scoped and why it is now here.

**You do not run `npm run gate`.** Thirteen minutes, twelve of them the test step, and five lanes
running it at once saturate the machine. The coordinator runs it once per merged batch against `main`,
which is the only place it can prove anything about the combination of everyone's work.

**Do not benchmark.** Concurrent `autocannon` runs measure each other; the coordinator benches per
area after merge, serially, on a quiet machine.

🔴 **`perf: pending` is not a field.** `parseScenarioDoc` reads exactly one key under `perf` —
`notBenchable` — so anything else there is silently ignored and the row renders as unmeasured, which
is the right outcome but by accident. Write it deliberately:

- **Omit `perf` entirely** when the endpoint can be benched and simply has not been. Its inventory
  cell stays empty and it lands in the coordinator's bench manifest.
- **`perf: { notBenchable: "<reason>" }`** when a load test would measure something other than the
  endpoint — a rate limiter, a one-time code, a fixture running out. That excludes it from
  `bench-all` permanently, so the reason has to be true.

Report what the commands printed — file and test counts per run — not the word "green".

---

## 5. Push, open the MR, report

```bash
git push -u origin <branch>
export PATH="$HOME/.nvm/versions/node/v22.14.0/bin:$PATH"
glab mr create --source-branch <branch> --target-branch main \
  --title "T30.x — <bundle title>" --description "$(cat docs/mr/<branch>.md)" --yes
node scripts/gitlab/issue-status.mjs review '#<ISSUE>' "MR !<n> open"
```

**Push, never merge**, and never push to `main`. Give the issue its own `Closes #<ISSUE>` line in a commit
message — GitLab drops the tail of a long closing list, and the description's reach is only four.

Then tell the coordinator, in one message: the MR number, the counts from §4, every issue you filed,
and everything you skipped and why. **Do not close your issue** — it closes when the MR merges.

Then start the next bundle in your lane without waiting for the merge. The coordinator batches merges
and will tell you when to rebase:

```bash
git fetch origin && git rebase origin/main
npx vitest run test/endpoint/<area>     # prove the rebase did not break your lane
git push --force-with-lease             # never bare --force
```

---

## 6. When you find a defect

That is the point of the programme, not an interruption.

1. Write the failing scenario first, so it is reproducible from the repository.
2. Open a `type::bug` issue with the reproduction, the expected behaviour and the impact; label its
   area, persona and priority (`issue-tracking` skill).
3. Decide by §3 whether the fix rides in your MR or the scenario is skipped with a link.
4. Say so in the MR description **and on the issue**. A defect recorded only in an MR body is
   recorded somewhere that stops being read the day the branch is gone.

---

## 7. If work stops

Hand it back rather than leaving the claim standing — `status::in-progress` on a bundle nobody is
touching reads as *someone has this* and stops the next session picking it up.

```bash
export PATH="$HOME/.nvm/versions/node/v22.14.0/bin:$PATH"
node scripts/gitlab/issue-status.mjs ready '#<ISSUE>' "stopped at <endpoint> — <where and why>"
node scripts/gitlab/issue-status.mjs blocked '#<ISSUE>' "<what external thing holds it>"
```

---

## Standing rules

- **No AI or assistant attribution anywhere** — commits, code, comments, issues, MR descriptions. The
  author is the owner.
- Never commit anything under `.claude/` except `skills/` and `commands/`, and never
  `tools/project-mcp/knowledge/99-notes.md`.
- Never point your `.env` at `quarkino_core_test` or `localhost:6385`. Those are the main session's,
  and you will truncate its tables mid-run.
- Escalate a forbidden file — schema, migration, `src/plugins/*`, i18n messages, `scripts/**`,
  `test/helpers/*` — to the coordinator, and keep working on everything it does not block.
- When you are done with the worktree: `scripts/worktree/remove.sh $2`.
