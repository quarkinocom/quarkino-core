---
name: merge-request
description: How to push a milestone/task branch and open (or update + merge) a GitLab merge request with a professional, standard description on quarkino/themes/quarkino-core. Use whenever pushing a branch and asking the owner to merge, or when writing/refining an MR title & body. Ensures the description is proportional to the change — never a 10-line blurb for a 40-commit branch.
---

# Merge Request (professional handwriting)

A merge request is a **review artifact + a permanent change record**. Its description must
let a reviewer understand *what changed, why, how it was verified, and what to watch*
without reading every commit. Match the depth of the description to the size of the change.

## Repo mechanics (the company's GitLab)

- Remote is a **self-hosted GitLab** (the company's GitLab instance, project **689**). `glab` **is**
  installed and authenticated — use it (not `gh`, which is GitHub-only).
- **Push/merge is the owner's call.** Only push when the owner asks; only merge when the
  owner explicitly authorizes it. Push and merge are separate permissions — a "yes" to one
  is not a "yes" to the other.
- **No AI trace** anywhere in the title or body — the author is the owner.
- Write the body to a file (scratchpad or `docs/mr/<branch>.md`) so multiline quoting is
  never fragile, then pass it with `--description "$(cat <file>)"`.

### `spec:diff` is red locally on EVERY branch that changes the API. That is not a failure.

The local gate runs `spec:diff` with no `--allow-breaking`, because locally there is no merge
request whose labels could be read. CI reads them — `.gitlab-ci.yml` turns `breaking-change` in
`$CI_MERGE_REQUEST_LABELS` into the flag. So a red `spec:diff` locally is a QUESTION, not a
verdict, and the answer is one command:

```bash
npm run spec:diff -- --base $(git merge-base HEAD origin/main) --allow-breaking
```

Exit 0, and it still prints the whole change list — which is the point.

**Standing rule (owner, 2026-09-07): apply the `breaking-change` label yourself. Do not ask each
time.** What still has to happen every time, before the label goes on:

1. **Read the BREAKING list.** Every row must be a change this branch meant to make. A row you
   cannot explain is a real finding — stop and say so.
2. **Try step 2 first.** `docs/api-versioning.md` asks whether the change can be made additive
   instead. Usually it cannot, and the reason must be written down, not assumed.
3. **Write the row.** `docs/api-versioning.md`, under _Breaks that were taken, with the label_:
   the surfaces, the rule, why it could not be additive, what a caller must do, the exact values
   after the change, and what stops the enum vanishing while the label stays. A label six months
   old is a boolean; that file is where the reasoning lives.
4. **Say whether a client exists.** That section opens with the fact that every break so far was
   taken with no consumer — no panel, no storefront, no third party. The first row added after a
   client ships must say so; it is a different decision from that day on.

Then label it. The label is not permission to break the API — it is the record that somebody
looked. Merging is still, separately, the owner's.

### The commands

```bash
# 1. push
git push -u origin <branch>

# 2. open the MR (targets main; --yes skips prompts)
glab mr create --source-branch <branch> --target-branch main \
  --title "M<x> — <name>" --description "$(cat <body-file>)" --yes

# 2b. the label, when spec:diff reported a break that steps 1-4 above cleared
glab mr update <iid> --label breaking-change
# (or pass `--label breaking-change` to the create above)

# 3. merge — ONLY after the owner authorizes it
glab mr merge <iid> --yes
```

> **`glab` gotcha (observed):** immediately after `glab mr create`, a `glab mr merge` can
> fail with `422 {message: Branch cannot be merged}` because GitLab is still computing
> mergeability asynchronously. It is **not** a real conflict — re-query and retry:
>
> ```bash
> glab api "projects/689/merge_requests/<iid>" \
>   | python3 -c "import sys,json;d=json.load(sys.stdin);print(d['detailed_merge_status'])"
> # → 'mergeable' → retry: glab mr merge <iid> --yes
> ```

### Before the merge, and again after it: audit the `Closes` list

GitLab executes a **prefix** of a merge request's `Closes` list and abandons the tail,
silently. Measured on this instance across six merges, the description's own reach has
never exceeded **four** references: `!118` closed 4 of 6, `!121` 4 of 8, `!123` 4 of 5,
and `!119` looked like 6 of 9 only because four of its issues carried their own
per-commit `Closes` — a **second, independent execution vector** that has not yet been
seen to drop anything.

So two obligations, and the first one is not enough on its own:

```bash
node scripts/gitlab/closes-audit.mjs check <iid>      # before: declared vs parsed
node scripts/gitlab/closes-audit.mjs snapshot <iid>   # before: freeze the parsed set
node scripts/gitlab/closes-audit.mjs verify <iid>     # after: what actually closed, and by what
```

`check` is a **parse-time** question and it passed on `!121` minutes before that merge
dropped half its list. Only `verify` answers the execution question, and it needs the
snapshot to tell "GitLab never parsed this reference" from "GitLab parsed it and did not
run it" — after the merge the parsed set cannot be recovered.

`verify` reads the issue's **state event**, not its state: an issue closed by hand three
minutes after the merge is indistinguishable from one the merge closed if you only look
at `state`, and `GET issues/:iid/closed_by` reports the *declaration*, so it names the
merge request for both. Close the tail by hand, then record the measured reach — it is an
observed behaviour of this instance, not a documented limit, and it moves.

**Give every issue a per-commit `Closes` as well as a place in the description.** One
commit per issue, each carrying its own reference, is the only vector observed executing
a list longer than four.

After a merge, verify: `git fetch origin main && git log origin/main --oneline -1` should
show the merge commit, and update the memory RESUME + the epic issue (`status::done`,
closing comment).

## Title

`M<x> — <Milestone/Feature name>` for a milestone branch, or `type(scope): imperative
summary` for a single-topic branch. Concise, specific, no ticket noise.

## Body structure (use every section that applies)

```
## Summary
<2–4 sentences: what this branch delivers and WHY it matters. Lead with impact,
 not mechanics. State the from→to.>

## Scope
<Task IDs (T30.1–T30.x) or the logical units. Note commit count. Reference the
 breakdown doc: docs/milestones/M<x>-*.md, and the epic/task issues (Closes #<n>).>

## Key changes
<Grouped by theme, NOT a raw commit dump. Bullet the meaningful changes; call
 out new modules/interfaces/migrations, and anything a reviewer must understand.
 A table (area → before→after) works well for refactors.>

## Testing & verification
<typecheck · lint · format · unit/integration test counts (before→after) · build ·
 how it was exercised. Be concrete with numbers.>

## Behavior / compatibility
<"Zero behavior change" for pure refactors, or enumerate behavioral changes.
 Note preserved public APIs/contracts.>

## Migrations & ops
<Prisma migrations (name), one-off scripts to run per environment, config/env-var
 changes, breaking changes. "None" if none. Flag manual/consent-gated steps.>

## Security 🔒
<Auth/secrets/money/data-ownership impact, or "No security-relevant changes.">

## Reviewer guide
<"Start here": the 2–3 files that anchor the change; what to focus on.>

## Refs
<Closes #<epic/task iids>. Related MRs, IDEA-*/BUG-* ids, the milestone.>

## Checklist
- [ ] All ACs met / DoD passed
- [ ] Green gate: `npm run gate` — every step's exit code quoted, not summarised
- [ ] `spec:diff` read: no break, or `breaking-change` labelled AND a row in `docs/api-versioning.md`
- [ ] Docs + OpenAPI + MCP note/memory updated
- [ ] No AI trace
```

Match the depth to the change: a one-commit `fix:` needs Summary + Testing + Refs; a
40-commit milestone earns every section.
