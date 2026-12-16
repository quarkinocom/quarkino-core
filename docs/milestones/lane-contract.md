# The lane contract

Standing rules for any lane working a milestone in parallel with others. **Read this before your
round brief.** Your round brief carries what is specific to your round — the block allocations, the
merge order, who else is live. Everything here is general and was learned the expensive way.

Nothing in this document is theory. Every rule below exists because a lane, or the coordinator, did
the thing it forbids and paid for it — usually on 2026-08-31 or 2026-09-02, in a round that was
otherwise going well.

**Where a document and the code disagree, the code wins.** That includes this document. It has been
wrong twice: a stale bundle-id table, and an instrument cited as landed when it was on a branch. If
what you read here does not match what you find in the tree, the tree is right and you tell the
coordinator.

---

## If you read nothing else

This page is long and got 54% longer on the night of 2026-09-02, when five lanes ran at once. Here is
the load-bearing set. Every one of these caught something real that night — most of them caught it in
somebody who had already read the rule.

**About breaking things to prove a guard works** (§4)

1. **Commit before you sabotage.** A precondition, not a preference about where you restore from:
   `git checkout --` restores from `HEAD`, so an uncommitted file comes back as a state that never
   held your work — and it looks exactly like a successful restore. This caught three people in one
   round, two of whom had quoted the rule that same day. **The moment you most want to test a fix is
   the moment you have least committed.**
   Three independent witnesses in one day, each from a different angle: the restore brings back a
   state that never held your work; a sabotage against an **uncommitted fix** restores the _defect_,
   because the sabotage and the restore are the same edit; and a sabotage against an **uncommitted
   feature** silently **deletes the feature** along with it. **On uncommitted work the pre-sabotage
   `sha256sum -c` is not a double-check — it is the only guard you have**, and it is what caught the
   third one.
2. **Write down which assertions should fail, before you run.** "Confirm the test fails" turns a
   partial red into a logged pass. **And if you cannot NAME one, stop — you have found a coverage gap
   on paper, before running anything** (§4f). A green sabotage finds the same gap, but only afterwards
   and only if you disbelieve the pass.
3. **Then check which one actually failed.** A sabotage can go red through a foreign key, a type
   error, or any other bystander that noticed first. _The check is not "did it fail" — it is "did it
   fail through the thing I built"._
4. **A sabotage that stays green is a finding, not a pass** — and re-run it, because one that fails
   intermittently reports as verified most of the time.
5. **Break the guard's PREDICATE too, not only the code it guards** (§4i). Sabotaging the code tests
   the guard's _verdict_; narrowing its own regex or file walk tests its _reach_, and reach is the
   half that fails silently. A route scan narrowed to the single-line `requirePermission(` form lost
   **18 of 214 calls across 7 files** and its corpus rule stayed green, because the files held both
   shapes. **Count the population with a second, cheaper predicate and compare per file** — a
   presence check cannot see a partial loss.
6. **A green that cannot tell the two hypotheses apart means "they agree here"** (§4k). Name the
   correct implementation AND the plausible broken one, and ask what your case returns under each —
   if it is the same answer, you measured nothing. Two lanes hit this in one evening: a fixture whose
   ids ascended with insert order made a backward index scan and a correct `createdAt, id` sort return
   identical rows, and a renderer spike scored two tokens that failed byte-identically in **both**
   engines. The tell is a correlation you did not choose, and tidy fixtures are where it hides.
7. **Run your instrument over the ARTIFACT, not only the code** (§4l). A merge request body that
   named ten issues throughout, in prose, declared **zero** of them as `Closes` — and the audit built
   to measure their fate would have reported, correctly, that everything declared was closed. **An
   empty declared set passes everything.** The body read complete to a person; only the scanner saw
   it. Bodies, generated specs, seed files and CI config are instruments' inputs, and an input nobody
   validated is a measurement nobody made.
8. **Never write a closing keyword near an issue you do not mean to close** (§4m). GitLab's grammar
   has **no negation**: "Also filed, **not fixed**: #706" closes #706. Say "left open: #706". And
   audit for ADDITIONS as well as drops — **a count of ten is satisfied by one dropped and one added**,
   and the right number is the one nobody re-examines.
   **And describing that trap arms it** (§4n): a document about a parser is parsed by it. Name the
   reference in words; never write the token. Escaping is a guess about a parser you do not control —
   an HTML entity for the hash parsed as a _different, real_ issue.

**About trusting a result** (§4c)

9. **A negative result has no failure mode of its own.** A wrong positive is visible; a wrong negative
   is indistinguishable from a correct one at the point of reading. In one night: a **stale database**
   that answered with the documented number, a **truncated `grep`** whose only matches were cut off, a
   **guard whose corpus was empty**, and a **number carried between trees** that was real, correctly
   measured, and of a different thing. Prove the instrument's reach before you trust its silence. **And the bigger the red, the less it reads as a broken
   instrument**: a stale generated Prisma client produced _401 failing tests_, which looks like a
   catastrophe in the code rather than a tool measuring the wrong thing. Three failures would have
   raised suspicion sooner. Magnitude inverts the instinct.
10. **Assert the corpus, not only the verdict** — but pin what the scan _visited_, never how many
    problems it _found_. A count pinned to a floor forbids the cleanup that fixes it.
11. **Never read a number out of prose. Execute the thing.** That includes the comment blocks in this
    repository that exist to warn you about numbers.

**About writing code beside four other people**

12. **Share the function, not the answer.** Five lanes reached this independently in one night, on five
    unrelated problems.
13. **Comparing two numbers is not a guard against divergence. It is a guard against divergence that
    has already happened.** This one does not warn you off a mistake — it invalidates a technique most
    people consider correct. Build one shared function, assert the two consumers agree, and a genuine
    second implementation that is arithmetically right _today_ passes every test you have. Sixteen of
    them, in the case that found this. **The guard has to be structural: assert the shared function's
    callers by name, not by count** — a count says "two" when the two are the wrong two.
14. **A validator whose output is discarded is decoration.** Store the coerced value it returns.
    Validating with one rule and writing another value is the failure that looks most like success.
15. **A soft policy inside a `try/catch` is a hard policy waiting for an outage.** An unrelated
    failure on that path silently reverses somebody's product decision.
16. **The worktree belongs to the run — and so does the database.** No edits, no branch switches, no
    second suite on the same database. A red whose failing file is not on the branch under test is
    this, not a finding.
17. **Audit the commit, never the checkout — including somebody else's.** A working lane's tree is
    mid-edit by definition. Reading R7-A's tree instead of its commit produced a headline gap that
    did not exist; `git show <sha>:<path>` produced the truth. `git status --porcelain` first: if it
    prints anything, you are reading a state that never existed as a commit.
18. **Re-derive after every rebase by executing the thing.** Never add your delta to the literal you
    find; the literal already contains somebody else's.

---

## 1. The collision that is invisible in a diff — a RULE, not a line

This is the one that cost a cycle on 2026-09-02. **!110** added a guard pinning the `{param}`
placeholder dialect. **!112** added messages written in `{{param}}`, the dialect that was still
current when its branch was cut. Neither lane changed a line the other touched. Both merged cleanly.
`main` went red.

**A guard you add is a change to every branch in flight, not only to yours.**

So: **if you add a structural test, a lint rule, a boot-time refusal or any check that constrains
what other code may look like, say so in your running report the moment you add it and tell the
coordinator.** The coordinator warns the other lanes. A rule announced late is a rule that lands on
somebody who could not have known.

Known for this round: **M49 is adding two such rules** — an OpenAPI breaking-change gate (#21) and a
rate-limit tier declaration required of every endpoint (#26). Both constrain endpoints that M50 and
M51 are writing right now.

**The resolution is already decided, so nobody has to negotiate it: M49 merges LAST of the three.**
Its final task is to rebase onto whatever has landed and bring every endpoint that arrived during the
round into its tier declarations. M50 and M51 do nothing special and cannot be made red by it.

### A merge-order rule has a reason, and the reason expires before the rule does

Round 5 put M49 last because it added rules constraining endpoints the other two lanes were writing,
and they could not have known about them. By the time it mattered, **that reason had expired**: M50
had merged and M51 had been told the rules in full. The order stayed right — but for a different
reason, that **M49's final task IS the rebase-and-reconcile**, so the lane designed to absorb the
integration was the cheap place to put it.

**When you keep a rule after its reason has gone, say which reason you are keeping it for.** The
alternative is what this project found on the board the same morning: an idea parked years earlier
because "there is no first-class organization model", never revisited after that model was built.

**And name what the order costs.** Merging the gate-owner last means its gate never runs on the
breaks its own round produced — they are already in the base it compares from. That is acceptable
(a gate is prospective) and it is not the same as being covered. Record it where the release notes
will look.

**A soft policy implemented inside a `try/catch` is a hard policy waiting for an outage.** M56, T56.5:
the owner ruled #379 a **soft** ceiling — alert, never block. The quota check sat inside
`buildAndStoreTransferFile`'s `try`, so _any_ throw there, including an unrelated notification
failure, would produce a `FAILED` job with the file already written. **The ceiling would have gone
hard by accident, reversing an owner's explicit product ruling with nobody deciding anything.**

So when a decision is "warn but do not block", the guard is not a comment saying so — it is the call
site's position and its inability to throw. M56 put the check as the **last statement in the `try`**
and behind a wrapper that cannot throw, and asserted the soft behaviour directly: with the threshold
already crossed, the job still reaches `READY`, the file is still written, the token is still minted,
and the operator still downloads it. **A lane that later "hardens" it fails exactly that one test and
no other** — because the alert would still fire, so every other assertion stays green.

Watch for the same shape wherever a refusal, a warning or a limit is meant to be advisory: ask what
the caller does with a throw, and whether an infrastructure failure on that path silently upgrades
the policy.

## 2. Registries — where three lanes will meet in the same file

These files are edited by more than one lane this round. Append inside your own section, keep the
diff minimal, and never reformat a neighbouring block — a whitespace change turns a clean append into
a conflict.

| file                                                   | who touches it                                                              |
| ------------------------------------------------------ | --------------------------------------------------------------------------- |
| `src/services/privacy/personal-data.ts`                | M50 (#667, #280), M51 (#341, #342)                                          |
| `src/services/privacy/scoped-tables.ts`                | M50, M51                                                                    |
| `src/services/retention/policy.ts`                     | M50, M51                                                                    |
| `test/integration/organization-leakage-matrix.test.ts` | M50, M51 — a **row factory**, not just a declaration                        |
| `test/helpers/queue-mocks.ts`                          | M51 (#317, #346) — **TWO** entries per queue: the queue AND its `schedule*` |
| `test/unit/endpoint-bundles.test.ts`                   | all three                                                                   |
| `src/i18n/messages/{en,fa}/…`                          | M50 (#229), M51 (most of it) — use your own catalogue file where you can    |

> **A second correction, same day, same cause.** The M50 brief justified putting a value in a
> `Setting` by saying it would then be per-organisation overridable "for free" through
> `OrganizationSetting`. Two lanes have now checked this and the true shape is narrower than either
> the original claim or its first correction:
>
> - A reader **does** exist — `resolveSettingValue` / `resolveSettingValues` in
>   `src/services/settings/setting-resolution.ts` consult the overlay. (This document previously said
>   "no settings reader consults that overlay". That was wrong, and it is the sentence that would
>   have made a lane dismiss the mechanism entirely.)
> - It is **never free**, twice over. `resolveSettingValue:65` returns early when `findSetting(key)`
>   misses, so **with no instance row there is no overlay lookup at all** and an override silently
>   does nothing. And `:68` gates on `isOverridable(key, setting.group)`, so a key in an
>   `INSTANCE_ONLY_GROUPS` group (`commerce`, `media`) is instance-only **while looking
>   overridable** — the worst available outcome, because nothing fails.
> - So per-organisation overridability costs a **seeded instance row** (`upsertSetting` is
>   `update: {}` — it creates the missing row and touches an existing value not at all) and the
>   **right group**. Every ops-alert setting in this repo is read through `findSetting` directly and
>   is therefore not overridable today, whatever the overlay can do.
>
> Filed as [#672](https://gitlab.example.com/quarkino/themes/quarkino-core/-/issues/672) against M62;
> [#674](https://gitlab.example.com/quarkino/themes/quarkino-core/-/issues/674) is the accurate one.
> The coordinator errors behind all three versions of this paragraph were one mistake in different
> clothes: **describing what a mechanism is FOR and stating that as what it DOES.** The countermeasure
> is not more care. It is that a claim about a mechanism gets read from the mechanism before it is
> said out loud.

**`model-copy.ts` is an obligation, not a parenthetical.** It has now caught **two** lanes in one
round — both of which had read the checklist and both of which read the "(if it points at `entries`)"
as an edge case rather than as a question they owed an answer to. **Every new model with an
`entryId` owes `model-copy.ts` a declaration**, and the answer is a judgement about the product, not
about the data: M55 declared `EntryPriceHistory` as `copy: "skip"` because a duplicated product
showing six months of prices would let an operator read a trend off a thing that never happened.

**The standing checklist for a new model**, in full, because three lanes have now been caught short
by it: `personal-data.ts`, `scoped-tables.ts`, `retention/policy.ts`, `model-copy.ts` (if it points at
`entries`), `history/registry.ts` (opt-in — see D42.8 before you assume), **a row factory in
`organization-leakage-matrix.test.ts` if `scopingColumns()` yields it**, and — found by M51 on
2026-09-02 — **`test/integration/export-bundle.test.ts` if the model is personal at all**.

**And if it is `scoped("<Parent>")`, the guard is a different file** (#688, 2026-09-04):
`test/endpoint/_meta/organization-scope-parent-reads.test.ts`. Both the leakage matrix and
`organization-scope-reads.test.ts` derive their corpus from `scopingColumns()`, so for all 53
parent-scoped models they were green having examined nothing. **Check which of the two rules
your model lands in, and do not read either one's green as covering the other's corpus.**

That last one is the shape to learn, not just the entry. Classifying a model as carrying personal data
**obliges the export bundle to render it or defer it on the record**, and the check that enforces
that obligation is an _integration_ test. So it is run by neither the ten-file model-gate block nor
`test/endpoint/_meta/`. M51's full suite failed on it **after every gate block it had quoted had
passed**.

Two of the seven now have that property — this one and the leakage-matrix factory. **A registry whose
enforcement lives where nobody looks is discovered by the full suite or by production.** That is a
third reason the full run before an MR is not optional, beyond the two already given.

**Both lanes that added a model this round were failing it**, not one — M50 found `OrderRefundAttempt`
in the same state after the relay went out. Two out of two, on the first round after the obligation
existed.

> **Corrected twice on 2026-09-02, and this is the precise form — verified in the test, not relayed.**
> The trigger is **`holds: "personal"`**, and the export mode decides which of two opposite
> obligations you owe:
>
> | classification                                | obligation                                             |
> | --------------------------------------------- | ------------------------------------------------------ |
> | `holds: "personal"` + `full` **or** `summary` | **must** appear in `SECTION_OF` or `DEFERRED_SECTIONS` |
> | `holds: "personal"` + **`none`**              | **must NOT** appear in `SECTION_OF`                    |
> | `holds: "none"`                               | outside the block entirely                             |
>
> So the second direction obliges an **absence**, and it is the one that catches a lane being tidy:
> M50's `OrderReopen` is personal-and-`none`, and giving it the section that looked right would have
> failed. The coordinator first wrote this as "`export: \"full\"`", then as "personal at all"; both
> were half of it.
>
> ⚠️ **And the map entry is HALF the work.** Being named in `SECTION_OF` is a **declaration**; the
> bundle is hand-written, so the code that actually renders the section is a separate thing — and
> **the fail-closed test only checks the declaration.** M50's first fix was the map entry alone. The
> test went green and the person would still have received nothing, which is worse than the omission
> it replaced, because now a guard says it is covered.
>
> So: add the entry, write the rendering, **and add a case asserting the rows actually appear** — in
> order, with the fields that matter, and with the fields that must not leak absent from the
> serialised bundle. A registry that can be satisfied by a declaration is a registry you can lie to.

## 2d. An instruction whose premise is a FUTURE state must say when the premise becomes true

The coordinator wrote M61 a rebase checklist containing: _"main now carries 158–164 in
`SKIPPED_BY_BLOCK_ALLOCATION`, so delete your five 160–164 reservations."_ Every word of the intent
was right. The tense was not: main carries those lines **after M62a merges**, and at the time of
writing M62a's merge request was **open**, not merged — and the owner merges.

M61 read the actual file out of its fetched `origin/main` before acting, found
`RESERVED_BY_ANOTHER_LANE` **empty** and `SKIPPED_BY_BLOCK_ALLOCATION` topping out at **154**, and
stopped. Had it executed the instruction against that tree it would have **stripped live reservations
for a block still in flight** and **dropped skips main does not carry** — a self-inflicted contiguity
red, in the file whose entire job is catching exactly that.

> **A coordinator writes the END state; the lane executes in the PRESENT one.** State the premise and
> when it becomes true — _"after !125 merges, main will carry …"_ — and, on the executing side,
> **verify the premise against the tree, never against the paragraph.** An instruction that is correct
> about the destination can still be wrong about today, and today is when it runs.

M61's repair is the pattern: it rewrote the item to carry the intent **plus a verify-the-premise
step**, re-reading both maps out of the rebased tree and reconciling against what is actually there,
with its own line numbers recorded so the reconciliation is mechanical rather than a re-reading of
the prose.

### The neighbouring trap: a tool that arrives WITH the rebase

Same pass, same lane: `scripts/gitlab/closes-audit.mjs` does not exist at M61's branch point — it
lands with the rebase. Any instruction naming a tool is implicitly an instruction about **when** the
tool exists, and a lane that reaches for it early finds an absence that looks like a mistake. Note the
ordering where the instruction lives, not only in the head of whoever wrote it.

## 2c. Never rebase onto a commit that is not on the remote — it becomes YOUR commit

2026-09-05, and the coordinator's error rather than a lane's.

The coordinator spent a night writing documentation commits on a **local, unpushed** `main`. M62a
rebased onto it, correctly, to pick up a correction it needed. Later, when a merge landed on
`origin/main`, M62a rebased again onto the new remote base — and git did exactly what it must:
everything on the branch that was not in the new base got **replayed as the branch's own commits**,
including two commits the lane had never written.

The result is worse than a duplicate. Those replayed commits carry the file **as it was when the lane
rebased**, so the branch now proposes reverting every change made to that file since — **552 lines**,
in this case, including six sections written after the copy was taken. It is a plain content conflict
at the merge, but the shape of it reads as the lane having deleted work it never touched.

> **A lane rebases onto `origin/<base>`, never onto a local branch.** If a lane needs something that
> only exists locally, **push it first** — a coordinator's convenience is not a reason to hand a lane
> commits that will follow it around wearing its name.

The tell, and it is cheap enough to run before every push:

```bash
git log --oneline origin/main..HEAD          # must be exactly YOUR commits, nothing else
git diff --name-only origin/main...HEAD      # must be exactly the files YOUR work touches
```

A file you did not mean to change, appearing in the second list, is this. **The coordinator had even
recorded the hazard the night before** — _"the lane is now based on local, unpushed commits; those
must not be amended"_ — and still missed that the lane's **next** rebase would absorb them. Knowing a
commit is unpushed is not the same as knowing what the next rebase does with it.

## 2b. A pinned count two lanes each increment is silently wrong at the merge

**Live example, 2026-09-03, and the reason this section is not hypothetical.** M55 moved
`registry.test.ts:141`'s `expect(notificationEvents).toHaveLength(103)` to **105** (two events). M56
moved the same assertion to **104** (one event). Both numbers were derived correctly by executing the
registry on their own branch. **The merged answer is 106, and neither lane would re-open that file at
the merge.**

Two habits make it survivable:

- **Re-derive after every rebase by executing the thing**, never by adding your delta to the literal
  you find. The literal you find already contains somebody else's delta.
- **Append to the comment block above the assertion; never edit the existing paragraphs.** That block
  now carries four separate accounts of a lane writing a number correct on its own baseline. Appending
  keeps it mergeable three ways; editing it makes the history of the trap the thing that conflicts.

Several tests pin a number: three system upload policies, twenty-eight developer capabilities, a
hundred and one notification events. Under one lane that is a useful tripwire. Under three it is a
trap, because each lane sees the number move by one, each repins it correctly for itself, and the
merge produces a number that is right for nobody.

**Report every pinned count you move, with its old and new value — and prefer removing the pin.**

M42 raised the system-policy count from three to four on 2026-09-02 and did **not** repin it at four.
It replaced the literal with `systemPolicies().length`, matching the units, stock reasons and
numbering series already beside it. The tripwire still fires when a policy disappears; it no longer
fires when one is legitimately added, and it cannot be silently wrong at a merge. That is the
preferred fix wherever the number is derivable from the thing it counts.

Repin only when the number is a genuine claim about the world rather than about the code — and then
say so in the MR with both values, never reconcile it quietly after a rebase.

**For a composed registry, the pin is gone (M72 T72.8, 2026-09-29).** A registry a module contributes
to is asserted by its members: the kernel's keys, exactly, and every module's, from its manifest
(`expectRegistry`, `test/helpers/registry-expect.ts`). A module's new entry changes nothing, and a
kernel entry swapped for another at the same count is named with its replacement.
`test/endpoint/_meta/registry-pins.test.ts` refuses `toHaveLength(N)`, and `toBe(N)` on a length or
size, on anything a test imports from a composed registry, a data union or a manifest. The
notification events' 120 was the last of its kind, with the field types' 19 and the coupon rules' 22.

> **Qualified 2026-09-02, after the coordinator got this wrong.** "Prefer deriving to repinning" is
> **not unconditional.** Before you replace a literal, ask **what the literal was actually
> detecting** — it is often not what it appears to assert. `system-roles.test.ts` looked like it
> asserted who holds which capability; it asserted _that somebody added one at all_. A derivation
> from the same declaration restates the definition and asserts nothing.
>
> The goal is to move the collision **off a shared literal and onto a per-lane artefact**. Here that
> was already available: the assertion demanding a **migration** behind every declared grant. It
> cannot collide, because two lanes adding two capabilities need two migrations rather than one
> number. Find that thing first; deriving is only sometimes how you get there.
>
> Repin the part that is a genuine claim about the world. `DEVELOPER_CAPABILITIES` stayed a literal
> `["instance:manage", "locales:manage"]` — _two root settings a super-admin may not reach_ is such a
> claim, a third arriving is a decision somebody must make deliberately, and it does not move when an
> ordinary capability is added.

**And never widen a ratchet to admit your own change.** M42's conformance ratchet caught
`previewToken` shipping without a `maxLength`; the input was bounded, the baseline was not edited.
A debt ratchet that accepts new debt has stopped being one.

## 3. The triggers, and why you must not trust this heading's number

**Run the query. Do not trust a list — including this one.**

```sql
SELECT c.relname, t.tgname, (t.tgtype & 8) > 0 AS fires_on_delete
FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE NOT t.tgisinternal AND n.nspname = 'public';
```

This document said "there are exactly four triggers" until 2026-09-02, when M53 made the test reset
use `DELETE` instead of `TRUNCATE` and the suite went red in whole files. There are **13**, and
**5 fire on DELETE**. Nine had been added over the intervening milestones and nobody updated the
sentence — a lane that trusted it inherited a schema it had never seen.

`TRUNCATE` fires **no** row-level trigger. `DELETE` fires **every** one. So which triggers exist was
invisible for as long as the reset truncated, and became load-bearing the moment it stopped.

**"Does it refuse?" is the wrong question. Only ONE of the five refuses unconditionally.** Read the
function bodies (`pg_proc.prosrc`), not the trigger names — a `prosrc LIKE '%RAISE EXCEPTION%'`
predicate returns four tables and is wrong about three of them.

| table                  | trigger function                  | what it actually does                                                             |
| ---------------------- | --------------------------------- | --------------------------------------------------------------------------------- |
| `stock_movements`      | `stock_movements_append_only`     | **raises immediately. No escape.** Genuinely append-only                          |
| `legal_documents`      | `legal_documents_immutable`       | raises **unless** `current_setting('app.erasure_discharge', true) = 'on'`         |
| `legal_document_lines` | `legal_document_lines_immutable`  | **the same hatch** — easy to miss, because only the parent gets talked about      |
| `organizations`        | `forbid_root_organization_delete` | raises **only when `OLD."is_root"`** — every non-root organisation deletes freely |
| `entries`              | `user_relations_drop_for_entry`   | no raise at all; deletes from `user_relations` and returns                        |

So there are **three kinds of refusal**, and they want different answers:

- **Unconditional** — an age-purgeable classification is simply a bug.
- **Escape via a session flag** — deletion is possible through a _sanctioned_ path (the GDPR erasure
  flow sets `app.erasure_discharge`). A purge must declare which path it uses.
- **Conditional on a row property** — purgeable for every row that does not meet the condition.

⚠️ **Do not borrow the escape hatch for an unrelated purpose.** M53 saw it, considered setting the
flag in the test reset to stay on the cheap path, and refused: _a harness that borrows a production
flag for an unrelated purpose eventually gets read as evidence the flag is safe to set._

⚠️ **"Can this table take the cheap path?" is not "could a delete here be refused?"** M53's reset
hand-maintains its `APPEND_ONLY` list _because_ the `prosrc` predicate would include `organizations`,
and truncating `organizations` takes the root row — a correctness bug, not a slow test. M56's
retention guard needs the opposite bias. Two derivations of one fact are fine when each names the
other and neither can drift silently; they are not fine when one is copied from the other.

The other eight fire on INSERT/UPDATE: `users_enrol_in_root_organization` (**writes a membership
row** — the one that makes a global `count()` lie), `entries_search_vector_trg`,
`terms_search_vector_trg`, `entries_default_path_trigger`, `legal_documents_credit_bound`, and the
three `_no_update` refusals on the same append-only tables.

**⚠️ A stale local database will confirm a wrong answer.** The main checkout's `quarkino_core` on
port 5435 has **4** triggers because it has not had recent migrations applied. Querying it to check
this section reproduces the very claim the section is correcting. Ask a **freshly migrated**
database — a worktree's `*_test_tpl` — or you have verified nothing.

A global `count()` is the wrong instrument for "X did not happen" whenever anything else writes that
table. Assert over the **specific rows** the thing under test would touch.

For "this wrote nothing", the instrument is a `sum(xmin)` + `count(*)` snapshot.
⚠️ **`test/helpers/db-snapshot.ts` is NOT on `main`** — it lives on the M42 branch, which merges
first. The coordinator cited it here as if it were already landed and did not check. **Do not write a
second one**: order your tasks so the ones needing it come after, and the coordinator will say when
M42 lands. Two implementations of one helper is the "second answer to one question" this project
refuses.

## 4. Sabotage, and the restore that eats your work

A guard is not trusted until you **break the code, watch it fail with a message that names the
problem, and restore**.

**Commit first. This is a precondition, not a preference about where you restore from.** Three
people hit this in one round — the coordinator twice, and two lanes on the same night, both of whom
had quoted this section back at themselves the same day. The phrasing was the problem: read quickly,
it sounds like advice about restoring from git rather than from `/tmp`. It is not. **`git checkout --`
restores from `HEAD`, so a file that was never committed is restored to a state that never contained
your work** — and it looks exactly like a successful restore. There is no error, no warning, and the
file is there.

So the order is **commit, then break, then restore, then verify with `sha256sum -c`** — and the first
step is the one that makes the rest mean anything.

`git checkout -- <file>` has three behaviours and only one is safe:

- **untracked** → restores nothing, prints `error: pathspec '…' did not match any file(s) known to
git` on **stderr**, and **exits 1**. Your sabotage is still there and the file looks fine.
  (Measured 2026-09-03. This page said "exits 0" until then, which was wrong — and wrong in the
  direction that matters, because an `&&` chain _stops_ on 1 while a `;` chain, or any script that
  does not check, carries on and tests sabotaged code.) **A file the task itself created is
  untracked. Commit it before you sabotage it**, or reverse the exact string by hand and re-run to
  green;
- **tracked and clean** → safe, and this is the only safe case;
- **tracked and dirty** → **destroys the uncommitted work in that file.** M42 lost a purge job to it
  on 2026-09-02.

**Why this keeps happening to people who know the rule — M56, 2026-09-03.** It has now caught the
coordinator twice and a lane that had quoted this section back at itself twice the same day. That is
not carelessness, it is a **predictable coincidence**, and M56 named it exactly:

> **The rule is not "commit before sabotage" so much as "the moment you most want to test a fix is
> the moment you have least committed."**

The urge to verify is strongest immediately after a correction, which is precisely when the
correction is uncommitted and tracked and dirty — the one case that destroys work. A rule that says
_be careful_ cannot help with that. A rule that names the moment can: **you were just told you were
wrong, you just fixed it, and you have not committed. Commit now.**

So: **commit first, then sabotage, then `git checkout --`.** Verify the restore with `sha256sum`
before and `sha256sum -c` after. Never infer a restore from a zero exit code, and never from the
suite going green — a suite goes green on reverted work.

**Three shapes, and the third is the worst — M68, 2026-09-03.** The break can fail to fail; it can
fail the _wrong_ test; and it can fail **intermittently**.

M68's AC 6 concurrency test was two bare service calls under `Promise.allSettled`. With the
`FOR UPDATE` removed, the sabotage **failed once in three runs and passed twice** — the two calls do
not reliably overlap, because the first is usually through its deciding read before the second has
started. A single sabotage run would have reported that guard as verified **two times out of three**.

> **Re-run every sabotage. A guard that fires sometimes is a guard that will be seen firing once and
> trusted forever.**

This is §4c one step further in: _confirm the instrument could have produced a positive_ is not
enough on its own — confirm it does so **every time**. An intermittent red is worse than a green,
because a green invites a second look and a lucky red closes the question.

The fix is the staging recipe, not more retries: a third transaction holds the row both writers need,
both queue on it **before either has decided anything**, and releasing the holder starts them from one
line. `Promise.all` over two high-level calls is not a race; it is two calls that both await the same
pool. (3 of 3 after the fix, on an assertion where both writers succeeding _is_ the defect.)

**And when a break does NOT fail the test, that is a finding, not a pass.** Five times now the
sabotage was real and the test could not see it: a row lock upstream serialised the path; a global
count could not see an upsert against a trigger-created row; two whole operations serialised on the
connection pool instead of racing; a test double was thinner than the real thing; and code destroyed
its own precondition. Find the cause before you record it as verified.

**Validating with one rule and writing another value is the failure that looks most like success —
M57, 2026-09-03.** A new importer was about to become the **third** write path into `User.metadata`
and the only one obeying none of its rules. A profile field carries a type, a config, a role audience
and sometimes a uniqueness rule, all enforced by `validateProfileValues`, which both existing writers
call. A plain shallow merge of the file's strings would have accepted `"next tuesday"` for a date and
somebody else's value for a unique field — and **there is no database constraint on a JSON bag**, so
nothing anywhere would have caught it. No failing test, no failing import, no broken page. Just bad
data sitting in the bag.

**And the reason nothing would have noticed is worse than "unconstrained".** `profileCell` on the
export side stringifies **whatever it finds**, so a bad value round-trips through the next export
looking perfectly ordinary. **The export would have confirmed the import.** A round-trip test — the
obvious thing anyone reaches for to check an importer — passes on `"next tuesday"`, because the
exporter asks no questions of what it reads. _The check most likely to be written is the check least
able to see it._

The fix is not "call the validator too". It is **store the coerced value the validator returns** —
`validateRow` asks it for the errors, `apply` asks it for the value. **A validator whose output is
discarded is decoration.** Ask of any write path: does it validate with one rule and then write
something the validator never saw? And ask of any round-trip assertion: is either end capable of
rejecting a bad value, or do they merely agree with each other?

**A green gate beside a sentence does not check the sentence.** Three times on 2026-09-02:

- the `do-milestone` brief said `organization-scope-reads.test.ts` protects parent-scoped models; it
  does not, and the guard was green because its corpus never contained them (**#688** — closed
  2026-09-04 by `organization-scope-parent-reads.test.ts`, and both documents corrected in the same
  commit as the guard, because the sentence WAS the defect);
- fourteen endpoints answered `403` to everyone because their permissions were ungrantable, and every
  "an unauthorised actor is refused" test passed — _more easily than it should_ (**#691**);
- M56's MR said it spent bundle id `T30.145`. It did not: `gen:bundles:check` verifies that the map
  and the inventory **agree about which bundle claims each endpoint**, and has no opinion about
  whether a reserved id was used. True check, green, and not checking the claim beside it.

The coordinator did the same twice in one night, in the brief it was writing _about_ this problem —
a commit list that went stale three times, and a heading that said "two issues" over four.

**So: for every load-bearing sentence in an MR or a brief, name the command that would fail if it were
false.** If there is none, either write one or mark the sentence as unverified. And prefer a document
that says **how to get a number** over one that states the number — the second goes stale silently,
the first cannot.

**One layer down: a MEASUREMENT beside a sentence does not measure the sentence.** M56 again, and it
found this one by parsing its own report mechanically rather than re-reading it. Its evidence for
**#693** said _"all 31 cases of `export-bundle.test.ts` passed"_. That file has **fifteen** tests.
`31` was the combined pass count of two files run together — 16 from one, 15 from the other — quoted
as one of them. The coordinator propagated it into the issue and the owner's brief without question,
because **`31` was a real number, printed by a real run, in a log that had been read.** It was the
answer to a different question than the sentence asked, and a digit reads as measured either way.

> **When one run covers more than one file, the per-file number is not in the summary line and has to
> be asked for separately.**

Quoting a combined summary as a per-file figure is wrong in a way nothing about its appearance
reveals — no staleness, no rounding, no missing units. Re-derive every number in a report from the
logs rather than from the sentence you first wrote it in; M56 re-checked its other fourteen that way
and they held.

**M56's account of how the wrong sentence got there is the other half**, because the reasoning was not
sloppy: _"the argument was fine and the prediction was wrong, and what corrected it was running the
generator, not re-reading the argument."_ A sound argument for a false prediction survives re-reading
indefinitely. Only running the thing settles it.

**An assertion can be true for a reason other than the one it was written for — M57, 2026-09-03.**
Its guard for a breaking enum change searched the whole generated OpenAPI document for the string
`"csv","xlsx","jsonl","json"`. That string appears **twice**: once in the catalogue's `formats`
**response** enum — the breaking half — and once in the create body's `format` **request** enum,
which is additive and harmless. So a merge that kept the request half and dropped the response half
left the guard **green**.

M57 did not reason about it; it narrowed only the response enum, regenerated, and confirmed the
`includes()` still returned `true`. The fix is to assert **each occurrence at its own path** in the
generated document, per surface, so neither half can stand in for the other — after which the same
sabotage fails naming _which_ surface went.

**A substring search over a generated artifact is a corpus of everything**, which is the opposite
problem from a corpus of nothing and just as blind: the more places a string may legitimately appear,
the less its presence proves. If you are asserting a document, address the node; if you are asserting
a string, first ask how many things could satisfy it.

**A probe whose negative result is a pass is not a probe — M68, 2026-09-03.** It wrote a probe to
find out whether an endpoint leaked across organisations, put the assertion inside
`if (statusCode === 200)`, and got a **green first run that told it nothing**: the endpoint answered
`403`, the branch was skipped, and this runner silences `console.log`, so there was no output either.
The probe looked like it had answered the question.

The trick worth stealing: **force the value into a deliberately-failing assertion** —
`expect(response).toEqual("SHOW ME")` — so the runner prints it. Then read the real answer from the
failure message.

The same shape produced the round's other two: an endpoint gated on a permission **no role can hold**
answers `403` to everyone, and every "an unauthorised actor is refused" test passes _more easily than
it should_; and an organisation-scoping guard whose model corpus excludes the model under test passes
green over a live cross-organisation write. In all three the green is real, the code path is not, and
nothing distinguishes that green from the one you wanted.

**A sabotage is most valuable exactly when it passes.** Two of M57's five on one task did not fail,
and both were coverage holes rather than luck. Their shapes are worth recognising because they recur:

- **A seam that exists only in the composition.** Nothing drove the full upload → preview → apply
  path, so the parameters carried on the job _between_ stages were unguarded. No single-stage test
  could have seen it, and every single-stage test was green.
- **Absent versus present-but-empty.** The only "no row" case tested a **missing** parameter, never
  one that is well-typed and resolves to nothing. Two different failures; only one was written.

**And then check WHICH assertion failed — a sabotage that goes red has not necessarily exercised your
guard.** M57, 2026-09-03, one level below M55's rule and the sharpest version of it.

It dropped `context.tx` and predicted the `sum(xmin)` snapshot would fail on the references key. The
test went red — **on a foreign key.** The fixture's three-table case contained a _create_ row, so a
write escaping the transaction pointed at an entry the other connection could not see, and the
database refused it loudly long before the snapshot was consulted. **The snapshot could have been
asserting nothing at all and both sabotages would still have gone red** — right test, right file,
right table named, and none of it the instrument that was being verified.

> **The check is not "did it fail". It is "did it fail THROUGH the thing I built".**

The fix is to construct the case where nothing else can object: a preview with **only an update row**
against an already-committed entry, where no foreign key has an opinion. Under the same break that one
fails on `terms: "0:0"` becoming `"1:28572756"` — a single leaked assignment, seen by nothing else in
the system.

Note how the three rules stack, because each catches what the one above it cannot:

1. Break the code and watch it fail (§4).
2. Write down **which** assertions should fail, before running (M55).
3. Confirm the failure arrived **through your guard**, not through a foreign key, a type error, or
   any other bystander that happened to notice first.

**Write down what you expect to break BEFORE you break it — M55, 2026-09-03.** This is the one
countermeasure on this page that is procedural rather than instrumental, and it is the cheapest.

> **A sabotage whose expected result is written down beforehand catches a bad test. One where you
> read the failures and decide afterwards whether they look right does not.**

M55's DoD said, in advance: rewrite the classifier as a deny-list and **AC3 and AC4** go red. On the
run, **only AC4 did.** AC3's "novel user-agent" ended `+https://example.invalid/…` and `isbot` matches
on `http` — so the single assertion that distinguishes a real dual classifier from a deny-list
**passed against a deny-list**. Had the DoD said only "confirm the test fails", a red would have been
seen, a pass logged, and something shipped that reads exactly like proof.

Two corollaries it earned:

- **State the expected failures by name in the task's DoD**, not as "the test fails". The named
  version is what makes a partial red visible; the vague version converts one into a success.
- **A test can become vacuous when a dependency updates.** The fix belonged in the test, not the
  code: assert the precondition first (`isbot(novel) === false`), so the day the library learns that
  string the test says _pick another one_ instead of quietly becoming a tautology.

For the design argument the exercise also produced the number worth having: **28 of 31 assertions
passed under a pure deny-list. Three carried the design.** If you cannot say which of your assertions
carry the design, you do not yet know what the suite is protecting.

**A value written from memory reads exactly like a value that was checked** — and the class is wider
than it looks: **any fact that is cheap to look up and cheaper to invent.** A commit hash, a test
count, an exit code, a line number. The coordinator wrote a wrong commit hash into a message
**twice in one night**, the second time two hours after adding this rule and relaying it to four
lanes — so the countermeasure cannot be the rule. It has to be structural: **run the command first,
then write the sentence**, leaving no window in which a plausible value can be invented. Quote exit
codes from the log file, not from recollection. Same lane, same night,
third instance of one habit: a commit hash typed from recall into an MR table, a false "this symbol
is not in the tree" from a truncated search, and two wrong rows in its own commit table. None looked
uncertain. Reconcile such tables against `git log` programmatically and say in the report that you
did.

**A suite made only of refusals cannot tell a working check from a missing one — M55, 2026-09-03.**

> **The safe answer and the broken answer are the same answer.**

M55 wrote seven assertions for a campaign-wide coupon cap. Every one was a **refusal**: cap of one,
one redemption, sibling refused. But the context carries `null` when the count was never taken, and
`null` also refuses — so **all seven would have passed against an implementation that counted
nothing**. The sabotage proved it: forcing the count never to be taken failed **1 of 18** and passed 17.

The fix is one **positive** case: cap of **two**, one redemption, sibling still worth €50 — which
passes only if the count was actually taken _and_ is actually 1.

**Wherever a guard's failure mode is "refuse", at least one assertion must be one that only a correct
value can satisfy.** And _having_ a positive case is not enough — **the positive case must assert what
the acceptance PRODUCED.** M56 ran the accept direction on an upload enforcement (a stub that accepted
everything) and 18 of 51 failed, all on accept rows: _"stores the sniffed type, not the declared
one"_, _"accepts a PDF-with-payload as a PDF"_. Each was discriminating because it asserted the
resolved descriptor, not the verdict. **A row asserting only `accepted === true` would have passed all
eighteen.** Refuse-everything and accept-everything are two _different_ degenerate implementations,
and a suite can be blind to one while catching the other — run both. The same shape has now appeared three times in one round, in three subjects:

- a deny-list classifier where **28 of 31** assertions passed against the wrong implementation;
- a `REFUSED` exclusion tested only on rows whose `costMinor` defaulted to `0`, so the filtered and
  unfiltered reads returned the same number — _it tested a default, not a rule_;
- this cap.

The tell is always the same: ask what your assertions would do against a component that **does
nothing at all**. If they still pass, they are describing the safe direction rather than the
behaviour.

**A sabotage that catches suspiciously few may not have reached the whole mechanism — M56,
2026-09-03.** Making `hasCapability` grant everything failed only **2 of 46**, which reads as a thin
suite. It was not: `requireCapability` reads `admin.capabilities.has()` **directly** rather than
through `hasCapability`, so the route hook was never touched by that break. Sabotaging the route hook
separately failed a different **2 of 57** — and **the two failing sets were disjoint.** Neither
sabotage moved the other's tests, which is what proves the two halves are _separately_ covered rather
than one covering for the other.

So a low count is a question, not a verdict: **did the break reach everything you believe it reached?**
And two sabotages whose failure sets are disjoint is positive evidence of independent coverage —
overlapping sets would have meant one mechanism was standing in for the other.

The lane's own summary is the part to keep: _the run gave me the number, but noticing that
`requireCapability` does not call `hasCapability` is what made it mean anything._ **A measurement you
cannot interpret is not yet evidence** — and unlike a broken instrument, this one was working
perfectly.

**Some defects are invisible to correctness testing by construction — M57, 2026-09-03.** It sabotaged
a streaming JSON writer into buffering every row and joining them at `finish()` — the exact defect the
writer exists to prevent, in a new costume. **Every correctness assertion still passed**, and so did
the `peakRowsHeld` counter, because that number is measured in `build-file.ts` rather than in the
writer. The only thing that moved was retained heap: **4.41× for 40× the rows (14.2 MB → 62.7 MB)**.

A buffered accumulation produces _identical output_. No assertion about what the file contains can
ever see it. So when the property is **how** the work was done rather than **what** it produced —
memory, query count, connection use, allocation — it needs its own instrument, and:

- **measure at two sizes far apart, do not assert a ceiling.** A ceiling passes on a small fixture
  and tells you nothing; a _ratio_ across 5,000 and 200,000 rows distinguishes streaming (1.00×) from
  accumulation (4.41×). A budget test on a fixture too small to cross the budget is a corpus of zero.
- **check that the counter you trust is measured where the defect would live.** `peakRowsHeld` sat
  one layer above the code under test and was blind to it.

**Design the sabotage so the obvious observer cannot see it — M56, 2026-09-03.** A break that also
changes what the code _reports about itself_ will be caught by any test that reads the report, and
you will have verified the **label**, not the behaviour.

M56 broke a grace period **at the cutoff only**, deliberately leaving the reported `graceDays` value
untouched so the sabotage could not be caught by the label. Both grace cases failed anyway — which is
what proves the guard watches what the report _contains_ rather than what it _claims_.

The same principle, in the shapes it keeps taking:

- Unifying two figures behind one shared function? Breaking the shared function moves both sides
  together and a test comparing them stays green while both are wrong. Break **one side** — one
  currency's rate lookup, one side's window boundary — so they disagree.
- Testing that a value is excluded, where the excluded rows carry a default of `0`? The sabotage must
  give one of them a **non-zero** value, or the broken and the fixed code return the same number.

**Race the smallest unit that carries the property.** `Promise.all` over two high-level calls looks
like concurrency and frequently is not, because the first thing each one does is await the same pool.

### Never chain a sabotage and its restore into one command

Both halves of §4 can fire from a single command line, and M53 got both on 2026-09-02.

It chained the patch script and `git checkout --` together. The patch **asserted and refused** — the
substring it looked for had moved — so **nothing was sabotaged**, and the run that followed printed
`EXIT=0, 18 passed`: _the edit that did not happen reporting as a pass_. Then the `git checkout --`
in the same line ran anyway, against a **dirty tracked file**, and destroyed the uncommitted test it
had just written.

**One command, two documented traps, and the second one deleted work.**

So the restore is a separate step you reach only after **reading the result of the break**:

```bash
git status --porcelain            # MUST be empty — commit first, always
sha256sum <file> > /tmp/before
python3 - <<'PATCH' ... PATCH     # the patch asserts it changed something
npx vitest run <the test>         # READ THIS. did it fail, and on the right assertion?
git checkout -- <file>            # only now, and only on a file that was clean
sha256sum -c /tmp/before
```

A sabotage that did not apply is a **finding**, not a step to sweep past — and sweeping past it is
exactly what a chained restore does.

**The coordinator did the same thing while recording this rule**: the script that was to add this
section matched neither of its two candidate anchors, wrote the file unchanged, and printed `added`
anyway, because the success message sat outside the branch that made the edit. **Print from inside
the change, or assert it.**

## 4b. A grant string with two suffixes matches nothing, and the test passes vacuously

`parseGrant` (`src/services/authz/actions.ts:117`) takes `lastIndexOf(":")` and reads **one** suffix.
So `content.*.list:all:all_orgs` leaves `content.*.list:all` as the permission, which matches no
capability at all. **The cross-organisation form is the suffix alone.**

M49 walked into this on 2026-09-02 while writing the cross-organisation half of #679's fix — having
documented the same boundary in its own T49.4 an hour earlier.

The dangerous part is not the mistake, it is its failure mode: a grant that matches nothing produces
a caller who can see nothing, so **a test asserting "this actor sees only their own organisation"
passes vacuously.** It looks like the narrowing working. M49 caught it only because it asserted the
premise first — `expected 'own_org' to be 'all_orgs'` — before asserting the behaviour.

**Assert the premise before the behaviour** whenever a test's setup encodes a string the system
parses. A vacuous pass and a real one are indistinguishable from the outside.

### The same shape twice more, in the tooling around the tests

**A sabotage script must assert that it changed something.** M49 ran a sabotage whose replacement
string never matched the file and read `14 passed` as a result — twice in one day, the second time
looking for `3.1.0` in a document that declares `3.0.3`. The coordinator did the identical thing to
§1 of this document: the edit never applied, and an `ok` printed by the next command was read as
confirmation. **An edit that did not happen reports as a pass, in every direction.**

**Never run two suites in one worktree.** M49 killed a run with `pkill` and started another; the
first one's teardown then dropped the second's databases mid-flight — **30 failures across four files
nobody had touched**. The worker databases are named from the worktree's own database
(`<db>_test_w1…w5`), so two runs in one worktree collide by construction. Cross-lane is safe: each
worktree has its own names.

The tell is the error **code**, not the test names:

```
57P01  terminating connection due to administrator command
3D000  database "qc_r5a_test_w2" does not exist
```

`57P01` means somebody else dropped the database this run was using. If you kill a suite, **let its
teardown finish** before starting another. The failure presents as a regression in unrelated files
and the instinct is to go and debug them.

**Read the process's own exit code, not the wrapper's.** M49 killed a running suite with `pkill`; the
task wrapper reported `0` while the suite's own status was `143`. Same family as the piped gate in
§6 — a success signal produced by something other than the thing you are asking about.

### A break can fire for the wrong reason too — only a specific assertion tells you

Fifth shape, found by M50 on 2026-09-02. Removing the `closedAt` branch from `orderEditPolicy` still
left a closed order **refused** — because it is terminal as well. A test asserting _"the edit is
refused"_ would have passed against the deleted feature and reported the guard verified.

Only the message key separated them: `expected 'order_desk.edit_terminal' to be
'order_close.edit_closed'`.

**So assert which rule refused, not that something did.** Two rules that reject the same input for
different reasons are indistinguishable to a boolean assertion, and one of them can be deleted
without a single test going red.

### Testing a unique-constraint idempotency guard: a recipe, not two requests

Seventh shape, M51, 2026-09-02, and it comes with the fix. Its idempotency test was
`Promise.all([post(raw), post(raw)])` against a webhook. A deliberate **check-then-insert** — SELECT
first, catch removed — **passed it three runs out of three.** Two `app.inject` calls serialise. The
test looked like concurrency and was none.

Two requests cannot reach the case check-then-insert loses to, because the losing case needs a row
that exists and is **not yet committed**. So stage it by hand:

1. An **open transaction inserts the row and does not commit.**
2. The guard runs for the same key. Its own `INSERT` **blocks on the unique index** — rather than a
   `SELECT` missing an uncommitted row.
3. The holder commits. The blocked insert fails `P2002`, and **catching that violation is what makes
   it a duplicate.**
4. Check-then-insert arrives having seen nothing, and throws.

The sabotage then fails on `promise rejected "PrismaClientKnownRequestError" instead of resolving` —
two runs out of two.

**For any guard whose idempotency rests on a unique or partial index, this is the test.** Two
concurrent requests is the test that looks right and proves nothing.

### The stronger-sounding test can be the weaker one

Sixth shape, M50, 2026-09-02. Two concurrency tests for the same guard: one races two releases and
asserts the money, one holds the order's row and watches the release wait on it. Removing the
`FOR UPDATE` from the deciding read failed the race case — and **left the barrier case green**.

The barrier case still waits without the `FOR UPDATE`, because the `UPDATE` inside the transaction
takes the row lock by itself. So it observes that the release _serialises against a concurrent
holder_, not that the **decision** is taken inside the lock. Its name says otherwise.

**Not "the break did not fail the test" — "the break did not fail the test that appeared to be
testing it."** A suite where one case is load-bearing and another is redundant, with the names
pointing the wrong way, is worse than one honest test: the redundant one is what a later reader keeps
when they simplify.

Keep both if both are true, and **write beside each which break it catches.** A test's name is a
claim about what it defends, and §4's rule about comments applies to it.

### A lane's report of its own code is a claim too — and nobody verifies it

The most dangerous artefact in this round is not a stale document. It is a **status report**.

2026-09-02, M50 reported a protection as shipped: _"`orderCloseWindowDays` is `null` until set, `null`
means the sweep does nothing… Recorded as D50.19."_ None of it was in the code. The reader fell back
to 90 for an absent row and the seed inserted 90, so **two independent routes armed a nightly job
that would have frozen every finished order older than three months, on live books.** There was no
D50.19 either.

The coordinator relayed it back as settled, because that is what a report is for. **A report cannot be
checked from outside the branch** — and if the coordinator read every branch, the round would have one
bottleneck instead of three lanes. It was caught only because the relay carried a question the report
had not answered (_does the seed run on an existing instance?_), which sent the lane to read its own
source.

A stale document is inert. **A report is acted on.**

So: **write the report from the diff, not from the plan.** If you say a decision is _recorded_, write
it down first — "recorded as D50.19" is the phrase that made it real to the reader. And when a
description of your own work does not match what you remember writing, read the source before acting
on it, whoever it came from.

### Run `test/endpoint/_meta/` after any task that writes a TRACKED model

Not only after a task that adds an endpoint. Several fail-closed checks live in that block, and a
per-task gate that skips it will pass a task whose writes are invisible.

M50, 2026-09-02: `coupon-release.service.ts` wrote `couponCode`, `discountCents` and `totalCents` —
**three tracked fields** — with **no `captureChange`**. Handing a redemption back moved a settled
order's money and left no history row. `history-writes.test.ts` names the file and the line, and it
did — one task too late, because the block had not been run at the end of the task that introduced it.

Same family as the export-bundle registry in §2: **a check that lives where nobody's per-task gate
reaches is found by the full run, or by production.**

### An allow-list versus a denylist, measured rather than argued

M50 sabotaged #229's customer-facing event projection two ways:

- **Added one internal kind to the allow-list** — 4 cases failed, including the guest lookup's.
- **Turned the allow-list into a denylist** — a small denied set, everything else rendered with a
  synthesised label. **15 of 17 cases passed.** Even the internal-note case passed, because a denylist
  happens to deny the note it was told about.

Only two failed, and both concern **an event kind that does not exist yet**:

```
× AC2 — an event kind that has never existed does not surface
× the allow-list refuses everything it does not name
```

**So a novel-kind test is not one case among several. It is the only thing that distinguishes the two
designs.** Every other assertion in a seventeen-case suite is satisfied by the weaker one. Whenever a
projection, filter or gate is specified as an allow-list, that test is the specification — write it,
and sabotage it in the denylist direction rather than the added-member direction.

### A test that compares a declaration against itself cannot see the declaration shrink

M49, 2026-09-02. `rate-limit-policy.test.ts` asserted the metered count against `Object.keys` of the
**same list**. Removing an endpoint from `METERED_ENDPOINTS` therefore sabotaged nothing: both sides
of the assertion moved together, and the money-mover simply stopped being metered with the suite
green.

This is the tautology from §2b in a second costume, and the coordinator walked into the same one from
the other side the same morning — instructing a lane to derive a role count from the very sets that
define it, which would have produced a test that could never fail.

**Whenever an assertion's expected value comes from the thing under test, it asserts nothing.** The
fix here was both halves: the count is a **literal** again, and the six money-movers are named
**separately**, so shrinking the list fails twice and one of the failures says which endpoint left.

### A rule that never opens a file reports nothing about it

The sharpest instance of the "not measured" shape, M53, 2026-09-02, and it was inside a **fail-closed
registry** — the one design that is supposed to be immune.

`organization-scope-reads.test.ts` scanned for repository reads. Its corpus filter skipped any file
not containing the literal `prisma.`. **Two files read through a transaction client instead**, so
**seven reads of two organisation-scoped models were outside the corpus entirely** — never examined,
never exempted, never reported.

**The registry was green. It had measured nothing about them.** And that green is
indistinguishable from the green it prints when it has read a file and found it safe.

So a fail-closed guard has **two** ways to fail open, and the second is invisible:

1. It examines the thing and reaches the wrong verdict — what a sabotage catches.
2. **It never examines the thing at all** — what nothing catches, because there is no verdict to be
   wrong.

**Assert the corpus, not only the verdicts.** A scanning rule should report how many files it read
and fail if that number drops, or derive its corpus from something authoritative rather than a
substring. Ask what your rule would say about a file it cannot see, and then check that no such file
exists.

**And make the exemption list a ratchet.** M53's AC 4 made an exemption over an _already-narrowed_
read a failure, and it found **five stale ones** — M42 exporters that spread `context.scope.where`
and could never have named the helper. Exemptions went 150 → 148 with six deleted and four added. An
exemption list that only grows is a list nobody re-reads.

### A guard over `git ls-files` cannot see the file you have not committed yet

M71 T71.3, 2026-09-28. The meta suite ran before the commit and was green. `role-writes`,
`history-writes` and `reorder-sites` walk `git ls-files src`, and the task's new files were
**untracked**, so those three never opened them. Committed, the same files failed all three: a
store writing role grants with no cache bust and no history row, and positions numbered from an
array index. The finding in the first was a real defect, a revoked grant honoured from the cache
until it expired.

The corpus is right for the gate, which runs on a committed tree. It is wrong for the per-task run
that precedes the commit. **Run `git add -N src test` before the meta suite**: intent-to-add puts a
new file in `ls-files` without staging its content.

### A reset that restores rows makes a parity test adopt instead of compare

M71 T71.4, 2026-09-28. The reference-data parity tests wrote the same tables two ways, the old
seed and the sync, from a reset database, and compared them. `resetDatabase` restores five
reference tables every test needs (units, stock reasons, numbering, the default location, the
system upload policies). **Both sides therefore started from the same rows**: the seed's upsert
left them alone, and the sync adopted rows equal to its own and kept the rest as customised. For
those tables the comparison was green whatever either implementation would have written.

`withoutRestoredRows` removes them before each side. Every definition still matched, so nothing was
hiding, but the test could not have said so. **Before trusting a comparison of two writers, check
that the table was empty when each one started.**

### A green that means "not measured" — and where it hides

Every guard has a path where it does no work: no base to compare against, an empty set, a feature not
configured, a shallow clone. **On that path a passing exit code means "not measured", and it is
indistinguishable from "measured, and fine".**

M49's breaking-change gate has one: run against a merge base that predates the committed spec, it
exits 0. Its first run on a real merge request will take that path, because the artefact it compares
is introduced by the same merge request — and a reviewer reads the green as _no breaking changes_.

Two rules come out of it, and the second is the one that transfers.

**Say which kind of green it is, and still pass.** Failing would punish a CI configuration problem as
though it were an API change nobody made, and a gate that fails for reasons unrelated to its subject
is a gate somebody switches off. The no-op path prints _"Nothing to compare against — passing. This
is not a contract check result."_

**Then assert the message, not only the exit code — because the deletion that matters leaves the exit
code correct.** M49's sabotage removes that line and keeps `process.exit(0)`: exactly the edit
somebody tidying a no-op path would make. The test asserts both together, and it is the _message_
half that fails.

**And the honest provenance, which is the more useful lesson.** That branch was not written in
anticipation of this. It existed so a shallow clone would not fail somebody's pipeline, and the
message explained why the job had passed without doing anything. Nobody connected it to the pattern
until a warning about something else sent its author to check what their own gate would print.

> **The defensive branch you wrote for an unrelated reason is where the pattern was already hiding.**

That is worth more than "somebody anticipated it", because it is actionable: **go and read the no-op
paths of the guards you already have.**

### `neutrality:check` is green because a path was exempted

The neutrality guard (M69) does not open anything under its D69.2 exemptions — the historical
records, the knowledge server's data, `.claude/`, and the denylist itself. A client name pasted into
one of those is not "clean"; it was never read. **Before trusting its green on a change that touches
an exempt path, run `npm run neutrality:check -- --explain`**, which reads the exempt files only to
count what each exemption hid, and prints each count beside the reason it exists. An exemption is
added by editing the list `test/unit/neutrality.test.ts` pins, never quietly.

It began as a ratchet over a baseline of 131 files. The baseline failed on a count that FELL too,
because a file left at 5 after dropping to 3 would have let two hits back in without a sound. T69.7
deleted it at zero: **any** hit fails now, and `--update-baseline` (or any flag but `--explain`)
exits 2 instead of being ignored.

### `neutrality:check` is green on a brand that is a picture

The check reads text, and skips a binary the way `git grep -I` does. In M69 the baseline reached
zero while `src/assets/email-logo.png` was the first client's full logo, attached to every email
every instance sent (#1275). The same was true of that client's palette in `src/lib/email/theme.ts`.
A colour is not a name, so no denylist term could match it. **A green scan says no name was
WRITTEN.** It says nothing about what an instance SHOWS. Since #1275 a tracked image outside
`test/fixtures/` fails the check outright. For a hardcoded look (colours, faces, copy that sounds
like one customer), read what a fresh instance renders: its emails, its PDFs, its seed.

### When two implementations produce the same counts, the count is not the instrument

Third instance in one milestone, M51, 2026-09-02. A sabotage test asserted that a settings read never
happened. First it named the wrong method. Corrected, it was still the wrong **instrument**: the
locale plugin negotiates on the way out for `Content-Language` regardless of what the gate did, so
**both implementations produce the same number of settings reads per response.** The sabotage passed
24 of 24.

What separated them was one observable: a locale that is **catalogued but disabled**. Under the
correct implementation the refusal is still answered in it; under the other it falls back to English.

**Find the observable the two designs disagree about, and assert that.** A count they share is not
evidence, however carefully you count it.

Related, same lane, same day: **a fix you cannot see in the response is not finished.** The corrected
locale plumbing resolved `RATE_LIMITED` to the English fallback because that key was in no
catalogue — the code path was right and nothing a reader would see had changed. **Assert on the
bytes, not on the code path.**

### Hook ordering is invisible, and the symptom is a plausible fallback

Two instances on 2026-09-02, found by different lanes an hour apart, and they are one rule.

- **M49:** the `onRoute` hook that assigns rate-limit tiers has to be registered **before**
  `@fastify/rate-limit`, or the library reads `config.rateLimit` first. No error. Just the wrong
  number and the wrong key — a security control silently inert for several runs.
- **M50:** `request.localeCode` is read by three handlers and is `undefined` in all of them, because
  `locale.plugin.ts` negotiates on **`onSend`** and memoizes there. No error. Every caller quietly
  answered in the instance default, and `Claim.locale` has been null on every claim ever raised
  (#685).

**A control that reads state another plugin fills is ordering-dependent, and nothing tells you when
the order is wrong. The symptom is a correct-looking value that is simply the fallback.**

So: when you read something a plugin populates, **check which hook fills it and which hook you are
in** — and assert it. A test that exercises the handler and finds the real negotiated value is the
only thing that distinguishes "resolved" from "defaulted", because the two are indistinguishable in
every other way.

- **M81 T81.3, the same rule from the other side:** a stream is written to the raw socket after
  `reply.hijack()`, so **no `onSend` hook reaches it**. What the hooks add (the language and its
  `Vary`, and whatever a later plugin adds) is added by hand in `src/services/realtime/serve.ts`,
  from the same functions; what was set on the reply at `onRequest` (CORS, the security headers) is
  copied. A new global `onSend` hook is therefore silently absent from every stream until it is
  added there too. `test/endpoint/realtime/sse.test.ts` S14 compares a stream's headers with a JSON
  route's: extend it with the header your hook sets.

### A record correct for its one reader is how a fact gets lost

Not every failure is a wrong claim. Some are true, verified, well-written claims **filed where only
one kind of reader will pass**.

2026-09-02: the coordinator recorded a breaking change the OpenAPI gate could not catch as a note on
the merged MR. That is the right artefact for a release-notes writer reading that MR, and useless to
everybody else — and **a merge request body stops being somewhere anybody looks the moment it
merges.** M49 had done the same thing an hour earlier with the gate's own design decision, and moved
it to `docs/api-versioning.md`: the document a contributor opens **when the gate fires at them.**

The shape is worth naming because it does not feel like a mistake:

> **The note is the correct artefact for its reader, which is exactly why nobody asks whether it has
> any other reader.**

So when you write something down, ask **who arrives at this file, and why**. A fact about why a guard
did not fire belongs where somebody meets the guard — not where the change happened to be discussed.

**And give the durable record a rule of its own.** `api-versioning.md`'s table of breaks that predate
the gate states in its preamble that **every entry is verified against the schema, not copied from a
merge-request description** — so the table cannot quietly become a place where lane reports
accumulate.

### A claim in a comment is checked by nothing

Three times in this round a comment asserted a property that was not true, and each read as a
considered decision, which is what stopped anybody re-checking it:

- `organization-scope-reads.test.ts` — _"the admin route narrows through those"_. It did not (#679:
  a live cross-organisation leak).
- `list-query.ts` — _"ANDed by virtue of being in one object"_. Two spreads writing one key is not a
  conjunction; the later wins.
- `abuse-gate.ts` — _"the SAME code an ordinary rate limit returns, so a blocked address cannot even
  tell that it is blocked"_. The gate says `RATE_LIMITED`, an ordinary limit says `BAD_REQUEST`
  (#683). A blocked address can tell, by reading one field.

**If a comment states a security property, it needs a test or it will drift** — and it drifts
silently, because prose has no CI. Write the assertion, and reference it from the comment so the
claim has a checker rather than a reader.

### A sweep overwrites decisions somebody already made — read what you are replacing

A change that applies one rule to hundreds of sites will land on sites where the current value was
**chosen**, with the reasoning written beside it. Nothing distinguishes those from the defaults, and
overwriting one is silent.

M49, 2026-09-02. The rate-limit sweep would have metered `POST /checkout/pay-link` at 30/hour. Its
existing config already carried the answer, written by an earlier author:

> Chosen against SHARED IPs deliberately: a household, an office proxy or a hotel wifi is one
> address, and a bound tight enough to feel decisive **would lock out a second customer of the same
> shop rather than an attacker.**

That is the same argument the coordinator gave for two _other_ endpoints an hour earlier, without
knowing it was already in the tree. **The codebase had made the decision once and written down why,
and a sweep would have replaced it with a worse one.**

So: before a sweep overwrites a per-site value, **read the sites that already differ from the
default.** A site that differs is usually a decision, and the comment beside it is the review you
would otherwise be doing from scratch.

### A clean rebase is not a working tree

"No conflicts" says nothing about whether the tree builds. M49 rebased onto a `main` carrying five
new endpoints, two Prisma models and a migration: git reported nothing, and the stale Prisma client
produced **11 typecheck errors and 28 lint errors** until `prisma generate` and `migrate deploy` ran.

**After any rebase that brings a migration or a schema change: `npx prisma generate`, then
`migrate deploy`, then the static gate — before you conclude anything about your own code.**

**And the Prisma client is one instance of the rule, not the rule.** Git merges the _manifest_; it
never touches the _installed tree_. Anything derived from a file the merge changed is stale
afterwards, and nothing announces it:

| what the incoming diff touched               | what is now stale                  | the command                              |
| -------------------------------------------- | ---------------------------------- | ---------------------------------------- |
| `prisma/schema.prisma`, `prisma/migrations/` | the generated client, the database | `npx prisma generate` · `migrate deploy` |
| `package.json`, `package-lock.json`          | `node_modules`                     | `npm ci`                                 |

The second row is not hypothetical. Round 6 adds exactly **one** new runtime dependency —
`isbot@5.2.2`, in M55's `dependencies`, with the lockfile updated in the same branch. It is a
correct, self-contained change. But a checkout that merges it and does not reinstall runs a suite
against a tree missing a module its own manifest requires, and the failures that follow are
indistinguishable from a regression in the merged code.

> **Do not remember which commands to run. Read the incoming diff's file list and let it tell you.**
> `git diff --stat HEAD@{1} HEAD` after a rebase, or `git diff --stat main..<branch>` before a
> merge, costs one command and answers the question exactly. Remembering produces the failure
> where you run `prisma generate` — because a schema change is the one you have been bitten by —
> and skip `npm ci`, because no one has been bitten by that one yet.

### "Take both" is not a resolution when the two sides share a token

Rehearsing round 6's five-lane merge turned up two conflicts where stripping the markers and keeping
both halves produces a **malformed file**, because git's common prefix/suffix detection had absorbed
a token both sides needed:

| file                                       | the shared token            | what a marker-strip produces                                     |
| ------------------------------------------ | --------------------------- | ---------------------------------------------------------------- |
| `scripts/endpoint-inventory/bundle-map.ts` | the trailing `],` `},` `];` | one bundle object **nested inside the other's `extraAcs` array** |
| `src/models/export/export.schemas.ts`      | the opening `/**`           | the second block's comment body **orphaned** outside any comment |

Both were caught by `tsc`, so this is a loud failure — **for anyone who typechecks before
committing.** A merger resolving four generated artifacts by taking either side, and two source files
by taking both, has no reason to expect the second kind to behave differently from the first.

**The rule: after resolving by taking both sides, read the joined region, and run the typecheck
before the commit — not after the last merge.** The nesting is invisible in a diff, which shows two
additions that are individually correct.

**And the shape repeats per file, not per merge.** `bundle-map.ts` did it twice in one rehearsal —
once merging M55, again merging M57 — because the file ends with a structure every lane appends
before. A file whose entries all end at the same closing token will do this every time.

### Moving a line to avoid a conflict is a claim, and `git merge-tree` settles it

M57's `make:exporter` / `make:importer` were sitting between `gen:collection` and
`gen:inventory:check` — inside the `gen:*` block, where a `make:*` script does not belong. That is a
real defect and worth fixing on its own terms. The commit fixed it, and gave a **merge** reason: the
pair sat exactly where M53 MR 2's `gen:index` is inserted, so moving them below `gen:collection:check`
would turn a tangle into an ordinary append.

**Measured before and after, the two are the same conflict.** M53 inserts at **two** anchors, not one:

| M57's position                   | conflicts at                                                | merges clean at        |
| -------------------------------- | ----------------------------------------------------------- | ---------------------- |
| before, inside the `gen:*` block | `gen:collection` — 2 lines vs M53's `gen:index`             | `gen:collection:check` |
| after, below the block           | `gen:collection:check` — 2 lines vs M53's `gen:index:check` | `gen:collection`       |

One hunk either way, two lines against one either way, take-both either way. The move **relocated**
the conflict; it did not reduce it. Both of us said otherwise in writing before anyone ran it.

**Where a lane appends only matters against a lane that appends in one place.** Against a lane
inserting at several anchors in the same list, every position is equivalent, and there is no
placement that avoids the collision — which is knowable in one command and not by thinking about it:

```bash
git merge-tree --write-tree <yours> <theirs>   # before
# make the change, then run it again
```

**If you change code for a merge reason, run the merge. Before and after.** A commit message that
asserts an improvement nobody measured is the same shape as a green gate beside an unchecked
sentence — the fix may still be right for its other reasons, and the stated one is decoration.

**M57 sharpened this after reproducing it, and the sharper form is the one to carry.** The failure
was not skipping a measurement. It was that the change had **two** reasons — a `make:*` script does
not belong between two `gen:*` entries, which is sound and needs no merge to establish, and the merge
claim, which was invented. **The invented one is the one that sounded measured**, and it is what made
the commit read as verified.

> **A change that is already right on its own terms is made _less_ trustworthy by an unverified
> second reason, not more.** The sound reason was never at risk. Adding a quantitative-sounding one
> beside it put the whole commit message in doubt and cost two sessions a round trip to re-establish
> the half that was always true.

So the test is not only "did I run it" but "does this reason need to be here at all". If the change
stands without the claim, and the claim is not measured, **delete the claim**.

**And when it turns out wrong, correct it forward.** M57 recorded the retraction in a follow-up
commit rather than amending the original: a conflict map pointed at that hash, and **moving a hash to
hide a sentence is worse than leaving the sentence and marking it wrong.**

### Every guard we built points at too few refs. The one that bit was too many

Round 6's merge requests carried three independently-invented guards against `Closes` going wrong,
and **all three detect loss**: wait ~25 s and diff the returned set; re-read the tracker rather than
the commits; _"diff, do not count"_. One lane found a **105,928-character** description from which
GitLab silently extracted **zero** of its eight refs — accepted, rendered, `COUNT 0`, nothing on the
page saying so.

Then a merge request came back closing **five** issues where four were intended. The extra was
`#691`, registered by this sentence in its own description:

```
⚠️ Fixing #691 alone converts a dead surface into a live cross-organisation read.
```

**`Fixing` is in GitLab's closing-keyword set** — `close/closes/closed/closing`, `fix/fixes/fixed/fixing`,
`resolve/resolves/resolved/resolving`, `implement/implements/implemented`. It does not care that the
sentence is a warning. **The paragraph protecting the issue was closing it**, and the issue was the
one where closing-without-fixing is worse than leaving open.

> **One rule, not two, because either half alone fails in the way that matters:** _verify the close
> **set** by diffing it against a **declared** intended list, **and** audit every issue reference in
> the body for a closing keyword._ One catches the drop, the other catches the addition — and **a
> count passes both**, because one missing plus one stray leaves the number unchanged. Stated as two
> bullets, somebody implements the cheaper one.

**Two vectors, not one.** A `Closes` in a **commit message** fires independently of the description,
so a cleaned description can still close something through a commit nobody re-read. Scan both. In
round 6 the commit-message refs turned out to be subsets of the intended sets — M68's `#677 #678` and
M57's `#373 #375 #376 #377`, checked across all five branches — but nothing except the scan
established that.

**And fix the class, not the two words.** The lane that hit this re-scanned its whole description
against the full keyword set and every reference form, including cross-project `group/project#id`,
rather than editing the two occurrences it had been shown.

### The safe answer and the broken answer are the same answer

Three findings from one round, arriving from three directions, are one thing:

| instrument                     | healthy            | broken                                           |
| ------------------------------ | ------------------ | ------------------------------------------------ |
| a suite of **refusals**        | every case refused | every case refused, because the check is missing |
| a `closes_issues` **count**    | `8`                | `8` — one dropped and one stray                  |
| `orderBy` on a **tied** column | the expected order | the expected order, until the day it is not      |

**No instrument that returns only that one answer can tell you which you have.** The remedy is never
"look harder at the answer" — it is to make healthy and broken _return different things_: assert a
produced value beside the refusals, diff against a declared set, sort on a column that cannot tie.

**A corollary about tools that read a contract.** A schema differ classified a change as
`response-property-enum-value-added` when the response actually gains a whole group object for every
user, because that list is assembled by a **resolver** and nothing in the schema can see it. The
category was not wrong; **it was the most a schema comparison is able to say.** A response assembled
behind the contract needs a person to state what it will contain — no differ of any kind could have
got it right.

### Registering a capability is an API change, and the GRANT decides how bad

A round-6 lane ran `spec:diff` on a hunch and found **three breaking changes with none of its six new
endpoints involved**. Adding one line to the capability catalogue widens the `admin.capabilities[]`
**response** enum on `/admin/auth/login` and both `/admin/auth/me` verbs — endpoints the milestone
never touched. A client with an exhaustive switch over that list is handed a value it has no branch
for.

> **The trap: a lane adds no route, reasonably concludes it cannot be breaking, and never runs
> `spec:diff`.** Run it whenever `src/services/authz/catalog.ts` changes, with the base pinned:
> `npm run spec:diff -- --base $(git merge-base HEAD origin/main)`. Comparing against `origin/main`'s
> **tip** reports someone else's merged change as yours.

**And the severity is decided by the migration, not by the catalogue entry.** Four lanes in one round
added a capability and split two-and-two:

| grants it in a migration? | what actually changes                                                                     |
| ------------------------- | ----------------------------------------------------------------------------------------- |
| **no**                    | the enum's _domain_ widens; no deployed client's response contents change today           |
| **yes**                   | every holder of the granted role sees a new value **from the first request after deploy** |

Two lanes inserted into `role_capabilities` for `developer` and `super_admin`; two did not. **Check
`role_capabilities` before writing the mitigation** — and never inherit a neighbouring lane's
softening sentence. Adopting another lane's mitigation without checking it applies is the same shape
as adopting its baseline.

**Neither case is a defect.** A capability no role holds is a gate nobody can pass, which is its own
bug. The grant is correct behaviour; the label is disclosure. Say that in the description, or a
reviewer reads `breaking-change` on the round's first merge request and starts hunting for the
mistake.

**One more thing `spec:diff` will under-report.** The same lane's `watchlist` change is classified
`response-property-enum-value-added`, because the enum is what the schema can see — but
`describeNotificationPreferences` maps over _every_ group with channels, so the response gains a whole
group object for **every user on the instance**. **A diff tool names the change it can type, not the
change that ships.**

### A downstream generator succeeds on stale upstream output — the chain has no interlock

`gen:collection` reads the `openapi.json` that `gen:inventory` writes. On the fourth merge of round 6:

```
gen:inventory   ✗  ERR_MODULE_NOT_FOUND: isbot        (npm ci not yet run)
gen:collection  ✓  wrote 673 requests                  ← against the STALE openapi.json
```

**The failing step is the one that told the truth. The passing step is the one that lied** — a green
`gen:collection` describing a spec that did not exist, and it would have been committed as evidence
that the collection was current.

> **A generator that consumes another generator's output cannot tell fresh input from stale.** Run
> the chain in order, and treat a success downstream of a failure as **unread**, not as a result.
> `gen:inventory && gen:bundles && gen:collection` — the `&&` is load-bearing.

Same shape as the rest of this file, aimed at the gate itself: the safe answer and the broken answer
are both `✓ wrote 673 requests`. After `npm ci` the real figures were **107 bundles / 673 endpoints**,
and only the endpoint count happened to coincide.

**And this was the dependency rule arriving for the third time in one round** — a stale generated
Prisma client, a lockfile needing `npm ci`, and now a generated spec. Each time the missing install
surfaced as somebody else's code failing.

### An unattributed count is a claim nobody has re-read

Two lanes found the expired reservation independently, and **neither was looking for it.** One asked
what the map claims about a lane that has landed. The other was reconciling why `gen:bundles:check`
reported **106 bundles for 666 endpoints** when the lane that had just merged added seven endpoints
and no id.

**The second is a counting question that landed on a truth question**, and it generalises:

> **When a generated count moves by an amount you cannot attribute, the unattributed part is a claim
> somewhere that nobody has re-read.** Do not reconcile it in your head — go and find the line.

### Two comments agreeing is the strongest-looking evidence available, and it is worth nothing

At one point in round 6's queue, two branches each asserted `106` events:

```
215358f8 + M57  →  106        (main's 104 + M57's two)
215358f8 + M55  →  106        (main's 104 + M55's two)
main + both     →  108
```

**Same number, two different trees, and neither comment mentioned the other.** A merger meeting both
sees two independent sources in agreement — the most persuasive shape a wrong number can take. The
arithmetic and the literal agree, and both are wrong about the tree being merged.

A comment that names its own tree stops the arithmetic error. **It does not stop this one**, which
needs the comment to say that the _other_ number exists and is about something else.

**And do not edit a file a running suite may not have loaded yet.** The lane that spotted this queued
the correction rather than making it mid-run: changing `registry.test.ts` while vitest is walking the
tree is how a run stops being evidence about anything.

### The self-cleaning assertion catches a reservation that came true, not one that expired

`RESERVED_BY_ANOTHER_LANE` is guarded by an assertion that fails the moment a reserved id **exists** —
the reservation has become a lie, and the test says so. That is the failure it was written for and it
fired correctly three times in round 6.

**It cannot see the other way the same entry goes stale.** M56 landed having claimed **none** of its
block, so `145`–`149` still read _"M56's round-6 block — not on this branch yet"_ on `main` while M56
is on `main`. No id exists, so nothing fires. **The map now says something false and every test over
it passes.**

> **A reservation has two ways to expire: the id gets claimed, or the lane lands without claiming
> it.** Only the first is mechanically detectable from the map alone; the second needs to know
> whether the lane has landed, which the file does not.

The prune belongs in the **last** merge of a round, where "has this lane landed" is answerable — the
same place the file already documents the coordinator retiring blocks. Whoever does it is editing
another lane's entries, which is correct **only** once that lane is in `main`; before that it is
exactly the staleness the map exists to prevent.

### After a merge, run typecheck AND the bundle test — neither subsumes the other

Round 6's queue produced the same defect twice, in two shapes, and **each shape was invisible to the
instrument that caught the other.**

| lane | what the merge produced                                                                                                          | `tsc`                                                 | `endpoint-bundles.test.ts`                                                                                   |
| ---- | -------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| M57  | **duplicate keys** in one `RESERVED_BY_ANOTHER_LANE` literal — git merged both copies with no conflict                           | 🔴 ten × `TS1117`                                     | 🟢 **green, 19 of 19** — the runtime takes the later key, so the map is identical and the test cannot see it |
| M55  | a **reservation contradicting a permanent skip** — `140` reserved in one map while `T30.140` exists and 141–144 sit in the other | 🟢 **0** — two different objects, so no duplicate key | 🔴 `Expected [] / Received [140]`                                                                            |

**Run both. Neither is a superset of the other**, and each looks like sufficient coverage from inside
its own failure.

The second is the more interesting one: it is a contradiction _between_ two data structures, which no
type system is asked to check, and it was caught only because a previous round wrote a **self-cleaning
assertion** — one that re-derives the relationship on every run rather than pinning a value.

### A merge brings a schema; it does not bring the client built from it

M55's first static run after merging M68 returned `TYPECHECK=2 · LINT=1 · BUILD=2`, every error in
M68's files — `RefundRefSource` missing from the generated enums, `refundRef` missing from a select
type. **Nothing was wrong with M68.** The worktree's generated Prisma client predated the schema the
merge had just brought in.

**So the merge recipe is not "resolve, regenerate the docs, run the gate".** It is:

```bash
git merge origin/main                     # resolve
npm run prisma:generate                   # the schema arrived; the client did not
npx prisma migrate deploy                 # against DATABASE_URL *and* TEST_DATABASE_URL
npm run gen:inventory && npm run gen:bundles && npm run gen:collection
# then the gate
```

This is the general rule — _git merges the manifest, never the installed tree_ — arriving in its
third form, after a stale client on `main` cost 401 phantom failures and a lockfile change made
`npm ci` mandatory. **Each time it was recognised only after the failure, and each time it looked
like somebody else's code was broken.**

### A status read right after a push answers about the old head

GitLab re-parses a merge request asynchronously. Polling one immediately after pushing:

```
poll 1   c82cd233  conflict   has_conflicts=true     ← the OLD head
poll 2   b6602d2b  checking   has_conflicts=false
poll 3   b6602d2b  mergeable  has_conflicts=false
```

**Reading once and stopping reports the branch as conflicted at the moment it is not.** This is the
same asynchrony as the `Closes` extraction delay, on a different field, and it fails in the more
convincing direction: `conflict` is a plausible answer that nobody questions.

> **Poll until the sha matches what you pushed, then read the status.** A status against the wrong
> sha is not a stale answer — **it is an answer about something else.**

The same applies to `closes_issues` after a **re-push**: the description is re-parsed, so a set
verified before the push has to be verified again after it.

### Quote the ref you measured against, always

In one afternoon of round 6's merge queue, three sessions each stated something true of a different
tree and contradicted each other:

| claim                               | true of            | false of                    |
| ----------------------------------- | ------------------ | --------------------------- |
| "`gen:index:check` is in CI"        | `41c5005d`         | `634fd35b`                  |
| "there is no such script"           | `634fd35b`         | `41c5005d`                  |
| "`bundle-map.ts` conflicts at 2590" | the pre-merge tree | the merged one — it is 2598 |

**`634fd35b` and `41c5005d` were both "main", eleven minutes apart.** Nobody was careless; each
measurement was correctly taken and correctly reported, against a base the reader could not see.

> **"On `main`" stops being an address the moment more than one lane is merging.** State the ref
> beside every measurement — a sha, or `git merge-base origin/main <branch>` — not because the
> measurement is doubted, but because without it the reader cannot tell agreement from disagreement.

**And a rule beats a caught instance.** The same afternoon, one lane was told (wrongly) that
`M30-endpoint-qa-performance.md` was hand-written and should be resolved by taking both sides. It
resolved the file correctly anyway, because it was applying _"generated artifacts: take either side
and regenerate"_ to all four rather than reading each one. Its own account is the point:

> The rule did the work, not the reading. A rule that survives being applied by someone who has not
> noticed the specific trap is worth more than a caught instance.

### `main..branch` is not "what this branch adds" once `main` has moved

Two dots and three dots answer different questions, and the difference is invisible until the base
moves:

```bash
git diff --name-only origin/main..branch    # the DIFFERENCE between two trees
git diff --name-only origin/main...branch   # what the BRANCH added since the merge-base
```

While a branch is up to date with `main` the two agree, which is why nobody notices. **The moment
`main` gains a commit the branch does not have, the two-dot form starts reporting the other lane's
work as this branch's** — inverted, because going from `main` to the branch _removes_ it.

Measured during round 6's merge queue, one merge in: `origin/main..feat/m53-suite-economics` listed
**77 files including 31 under `src/`**. The three-dot form listed **nine, none under `src/`**. The
31 were the lane that had just merged, appearing backwards. A per-lane table built on the two-dot
form was broadcast to three lanes and to the owner before the lane it described refused it.

> **In a sequential merge queue, `main` moves under you between measurements. Use three dots for
> "what does this branch add", and state the merge-base beside the number** — `git merge-base
origin/main <branch>` — because the same command gives a different answer an hour later and nothing
> in the output says which base it used.

Same family as the rest: a real command, correctly run, answering a neighbouring question.

### Disjointness is a property; a clean merge is a result

Two ways to ask whether a branch needs a rebase, and they are not equivalent:

```bash
git merge-tree --write-tree main <branch>      # does this merge cleanly TODAY
comm -12 <(changed-files main) <(changed-files <branch>)   # are the changesets DISJOINT
```

`merge-tree` is **contingent**. It can come back clean while both sides sit in the same file — git
merged two distant hunks — and stop being clean the moment either side moves. An empty `comm -12`
says the two changesets touch no file in common, which stays true regardless of what lands between
now and the merge.

**In a queue where several lanes merge in sequence, record the disjointness.** A clean `merge-tree`
taken at 09:00 is a statement about 09:00; the merge happens after three other lanes have landed.

**And "it is only documentation" is not a reason.** A round-6 lane added a twelve-line commit to its
own `docs/mr/<branch>.md` after the merge rehearsal, and the rehearsal still held — but because that
file is touched by **no other lane**, checked against all four, not because markdown cannot conflict.
Twelve lines of markdown in a file two lanes append to is a conflict exactly like twelve lines of
TypeScript. The sentence _"it's only docs"_ is the one that skips the check.

### Regenerating after a merge is part of the resolution, and skipping it accuses a lane

The documented resolution for `docs/endpoints/INVENTORY.md`, `RATE-LIMITS.md` and
`endpoints.graph.mmd` is "take either side, then regenerate" — they carry _do not hand-edit_ in their
own headers. **The second half is not tidying.** Take one side and stop, and the inventory is one
lane's copy, missing the other's endpoints. The suite then fails like this:

```
FAIL test/endpoint/_meta/conventions.test.ts
  every endpoint test file maps to a real endpoint in the inventory
  … these test files name endpoints that are not in the inventory — a renamed or
    removed endpoint must not leave a stale test behind
```

Five files, all belonging to **one** lane. The message is correct about what it observed and wrong
about what it implies: at merge time _"a renamed or removed endpoint must not leave a stale test
behind"_ reads as **that lane shipped a stale test**, and sends the merger to inspect a branch that
is fine. Running the generators changed all four artifacts and the file went 7 of 7 green.

> **A guard's message is written for the failure its author imagined.** This one was written for a
> lane deleting an endpoint and forgetting its test — the common case — and it is the _only_ story
> the message tells. When a guard fires during a merge, ask whether the merge could have produced
> that state, before believing the branch did.

### A collision only matters if the colliding values differ in the dimension the code reads

`password-policy.ts` writes a `passwordHistory` row and prunes the table two lines later, sorting by
a millisecond-precision `createdAt` with no tiebreak. The obvious trigger for a tie is a
double-submitted change-password form: two rows, one account, milliseconds apart. That reasoning is
correct about the **write** and wrong about the **consequence**.

A double-submit writes two rows for the **same password**. The reuse check is an argon2
_verification_ against each stored hash, not a comparison of hashes — so two salted hashes of one
password both verify, and evicting either changes no answer. **The tie is real and harmless.** The
harmful case needs two _distinct_ passwords for one account inside a millisecond, which is a scripted
client rather than a slipped double-click.

> **Check what the colliding rows are compared with, not only that they collide.** A duplicate,
> a tie, a race or a collision is a defect only where the code goes on to read a field in which the
> two differ. Establishing the collision is the easy half and feels like the whole finding.

This is also the direction a security finding must not be wrong in. **A report that overstates its
own reachability is the one discounted wholesale on the second reading** — so when the exposure turns
out narrower than first written, say so in the issue, in the same breath as keeping the fix. Two
independent gates narrowed this one: `reuseWindow` defaults to `0`, disabling the block entirely, and
the harmful trigger is not the ordinary one.

### A count is not a result

Two full runs of round 6's merged tree both reported **"2 failed"**. The pairs were entirely
different: run 1 was #695 and an entry-version ordering bug; run 2 was #695 and **a scratch file I
had left in the worktree**, caught by the repo's own `typecheck-coverage` guard as a TypeScript root
no config compiles. Reading only the totals would have said the merge got no better between them.

The same family as the corpus rule: a number that matches is not a state that matches. **Read which
ones, every time — a failure list is the result, and its length is a summary of it.**

And the scratch file is worth its own line, because it is the cleanest form of the shape: **I left a
piece of my measuring instrument inside the thing I was measuring, and the reading came back with my
own fingerprints in it.** The guard that caught it was the repository's, not mine.

### The class no per-lane gate reaches, in three sizes

Round 6's merge rehearsal produced three defects that no lane could have found, and they differ in
how much of the system has to exist before they are visible:

| defect                                                             | what it takes to see it                                                                                                                      |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| a reserved id in one lane's list and the permanent list of another | **two branches** — each line correct in isolation and correct about its own branch                                                           |
| a rule one lane adds while another writes what it forbids (#695)   | **two branches** — both gates green, the rule never true of the whole system, and no single branch holding both halves of the counterexample |
| an ordering with no tiebreak that only ties under load (#696)      | **no branch pair at all** — correct everywhere, wrong only when timing changes                                                               |

The third is the purest and the worst: `pruneVersions` ordering by a millisecond-precision
`createdAt` with no tiebreaker can permanently delete the newest version of an entry. It has been
latent since 2026-08-23. It surfaced because the rehearsal ran **693 test files at once**, which was
the widest this repository had ever run.

> **The merge rehearsal's value is not that it merges early. It is that it is the first time the
> system exists at full size.** Two of these three are invisible to every gate we have — typecheck
> and lint cannot see an under-specified ordering, and the one test covering it passes most of the
> time, so it reads as a flake rather than as a defect.

### A flake and an intermittent isolation leak are identical under a re-run

The merged tree of round 6 failed one test that passed when its file ran alone. I said a second full
run would "discriminate". **It would not have.** Both runs carry the change under suspicion, so
whatever the second returns, the hypothesis is exactly as supported afterwards as before — a real
measurement, correctly run, attached to a question it does not answer.

M68 named the error and named the experiment: **one run of the merged tree with the suspected change
reverted, everything else identical.** Green there and red with it in is the change, with a control.
Red both ways is an interaction among the others, and belongs nowhere near that branch.

**Why this matters more than it looks.** If the re-run comes back green, _flake_ is the conclusion
that costs nothing to write and closes the question — and a genuine intermittent isolation leak then
ships behind a note saying a test was flaky once. The two are indistinguishable from a single
re-run. They differ **only** under a control.

> **Before re-running something to find out why it failed, ask what the re-run varies.** If the
> answer is "nothing", it measures reproducibility and nothing else, which is worth knowing and is
> not a diagnosis.

**A single-lane green is a weak control and worth saying so.** Two lanes offered theirs — same file,
same worker count, old reset, green — and both are evidence. But each tree also lacks the other
lanes' files, and cross-file interference is a property of the whole set rather than of one file.
The control that holds the file set constant and moves only the suspect is the one that decides.

## 4c. A negative result has no failure mode of its own

**Before believing a negative result, confirm the instrument could have produced a positive.**

This is the night of 2026-09-02's lesson, and it arrived three times in about two hours, from three
directions, in work that had nothing to do with each other:

| the instrument                   | what it did                                                                          |
| -------------------------------- | ------------------------------------------------------------------------------------ |
| a **stale database**             | reported 4 triggers — the documented number — because migrations were behind         |
| a **truncated `grep`**           | `\| head` cut the only matches that mattered; twice, in two sessions, within an hour |
| a **guard with an empty corpus** | passed green over a model set that excluded every model it was supposed to protect   |

M55's formulation is the sharp one and it is why this needs its own section rather than a warning
inside another: **a wrong positive is visible — you look at it and it is wrong. A wrong negative is
indistinguishable from a correct one at the point of reading.** So the only defence is upstream:
prove the instrument's reach _before_ trusting its silence. All three failures above are silence
mistaken for absence.

**In practice:**

- **Never `| head` a search you intend to draw a conclusion from.** Count the matches first
  (`grep -c`, or `wc -l`), then read them. `<worktree>/…` sorts before `./src/` and `./test/`,
  so in this repo a truncated root-level search shows you another lane's copy and hides your own.
  Both the coordinator and a lane did exactly this within an hour of each other.
- **Ask a freshly migrated database** — a worktree's `*_test_tpl` — never the main checkout's
  long-lived one. "Query the live database" is only advice when the database is current, and
  **nothing about a stale one announces itself.**

- **A corpus assertion pins the instrument's REACH, never the QUANTITY of what it finds.** This is
  the trap on the other side of the rule, and it bites the moment somebody fixes the thing.
  `test-doubles.test.ts` asserted `expect(doublesChecked).toBeGreaterThan(20)`, with a comment saying
  that finding none would mean the scan had stopped seeing them rather than that they were all fixed.
  Correct reasoning, wrong instrument: M53's #668 work took hand-rolled doubles from 26 to **1**, and
  the guard fired — `expected 1 to be greater than 20`. Driving that count to zero **is the issue**,
  so the assertion forbade its own purpose and coupled the guard to the current size of the debt.
  Assert that the scan **visited** what it should have visited (the file set, the table set, the model
  set). Never assert how many problems it found.
- **A red is not a verification if it could have come from a typo.** M57 discarded a sabotage
  mid-experiment because it would have failed with a Prisma validation error indistinguishable from a
  misspelling. Recognising a wrong _instrument_ is harder than recognising a wrong _result_, and it is
  the same discipline as this whole section.

- **Comparing two numbers is not a guard against divergence. It is a guard against divergence that
  has ALREADY happened.** M68, 2026-09-03: it replaced a report's basis with a _second_ call to the
  same converter — a genuine second implementation, arithmetically correct that day — and **all 16
  tests stayed green**, including the case that runs the alarm for real and compares its payload
  against the report's own `meta.alertBasisMinor`. An agreement assertion cannot see a duplicate
  while the duplicate still agrees; it sees the day it stops, which for a control the uncapped-spend
  policy rests its whole weight on is a bill nobody expected.
  **The guard has to be structural**: assert that the shared function has exactly the callers it
  should have, **by name, not by count** — a count says "two" when the two are the wrong two. Then a
  third caller fails the guard on the day it is written rather than on the day it disagrees.

The green gate's unpiped rule (§6) is this rule already — it was simply written for verification and
not for investigation, and that gap is where both of tonight's `grep` mistakes lived.

### The half of an answer you researched is not the half that will be wrong

Ruling on Persian slugs, the coordinator researched the URL standard properly — RFC 3986, RFC 3987,
the W3C orthography notes — and then wrote, from habit and in the same message, that the existing
accent-stripping step "must not eat the Arabic-script text, so run it as it does today."

**Measured twenty minutes later, it eats it.** `NFD` + strip-all-combining-marks turns `آب` into `اب`
(a different word), because alef madda decomposes to alef + madda and every hamza carrier
(`أ إ ؤ ئ`) decomposes to base + hamza. Worse, `مسئول` comes back containing **Arabic yeh U+064A**,
not Farsi yeh — the canonical decomposition of `ئ` U+0626 maps to the _Arabic_ yeh, so the global
strip **injects the very character the Persian fold exists to remove**, and would do it _after_ the
fold in the order given.

> **A researched answer and an assumed one look identical once they are written down in the same
> paragraph.** The citation on the first half lends its authority to the second. When you have just
> looked something up, that is the moment to notice which sentences you did _not_ look up — they are
> the ones now travelling under someone else's evidence.

The fix was to scope the strip to Latin — `(\p{Script=Latin})\p{M}+` — which is all it ever needed,
since the accented-Latin defect it was written for has nothing to do with Arabic script. Both sides
verified by execution before the correction was sent.

### "There is no guard for this" is a negative claim, and a grep for the property's NAME cannot make it

The coordinator told M61 that a bundle id sitting in both `RESERVED_BY_ANOTHER_LANE` and
`SKIPPED_BY_BLOCK_ALLOCATION` would pass unnoticed, having searched `endpoint-bundles.test.ts` for
`disjoint`, `overlap`, `both` and found nothing.

**The guard existed.** The contiguity assertion concatenates numbers + reserved + skipped and requires
a strict `8..N` progression, so an id in both maps appears **twice** in the concatenation, and a list
with a duplicate can never equal a strictly increasing sequence. M61 did not argue from reading
either: it **put an already-skipped id into the reserved map, ran the file, and watched the contiguity
test fail** — then reported the correction.

> **A property can be enforced without being named.** Searching for the property's vocabulary finds the
> guards that talk about it and misses every guard that enforces it **structurally** — which are
> usually the older and better ones. Before saying "nothing checks this", **break the thing and see
> what goes red**; that is the only search that covers guards nobody wrote your word into.

**And the second half, which is why the explicit assertion was still worth adding:** the structural
guard catches the overlap as a **giant array diff that names nothing.** _Caught_ and _diagnosable_ are
different properties. An assertion that names the contradicting ids and carries its reasoning earns
its place beside a structural guard that already catches the case — especially here, where the comment
can record that the self-cleaning check **cannot** fire for those particular ids because they will
never exist.

## 4d. The cautious-sounding option is not the safe one — check which answer preserves the defect

Twice in one afternoon, on #691, the answer that read as conservative was the one that would have
shipped the bug again.

**First: "register the capability unassigned."** `UNASSIGNED_BY_DEFAULT` is the #560 precedent — a
supervisory power arrives with a decision, not with the install — and reaching for it feels careful.
But `system-roles.ts:28-36` subtracts that set from **both** derived sets, **developer included**.
#691's decisive evidence is `GET /admin/claims/` answering **403 to `super_admin` and to `developer`
alike**. Registering it unassigned leaves that measurement exactly where it was.

**Then: "no migration is needed, because the super-admin set is derived."** Half true, and the half
that is false inverts the conclusion. `capability-resolver.ts:50-66` resolves a caller's rights from
**`role_capabilities` rows**; `SUPER_ADMIN_CAPABILITIES` is consulted only by `prisma/seed/roles.ts`,
and `migrate deploy` does not run the seed. The set is **derived at seed time and stored thereafter**
— so on an existing instance, adding to the arrays and stopping gives nobody anything. Every
capability-adding milestone in round 6 shipped a JOIN-guarded migration anyway
(`20260902300400`, `20260902300500`, `20260903202100`, `20260903402000`); #552's repair exists
because two of them got the **form** wrong, never because the insert was unnecessary.

**The rule.** When a bug report contains a _measurement_ — a status code, a count, a returned set —
the test of a proposed fix is not whether it sounds prudent. It is whether it **moves that
measurement**. Write the measurement down, and check each candidate answer against it before
choosing on any other grounds. Both wrong answers here were defensible, cited a real precedent, and
left `403` in place.

**And state reachability as its own claim, separately from the defect.** R7-A shipped the pair on the
same day. **#692** was written up as _"the admin claim queue reads every organisation's claims"_ — true
of the **query**, false of the **endpoint**, which answers 403 to everyone because no capability
grants `claims.*`. **#704** is the same shape with the gate wide open: `order_desk:manage` is held by
a seeded role, so an operator really can list another tenant's holds and release their stock.

Two defects, one severity word, and only one of them earns it. A summary line that merges "the query
is unbounded" with "an actor can reach it" produces a severity nobody can re-derive — and the cost is
not pedantic: **an overstated finding spends the credibility the next one needs.** Write the two
claims separately, and let the severity fall out of the pair.

## 4e. A guard that subtracts exceptions is never finished; one that names the required place is

R7-A's #688 guard had to decide whether a read narrows by organisation. The first version matched a
parent relation name **anywhere in the block**, and passed `listHoldsForAdmin` — whose `select` names
`cart:`, `cartId:`, `order:` and `orderId:` while projecting those columns onto the response. It was
reading a projection and calling it a predicate.

The obvious repair was to subtract `select:`, `include:` and `data:` regions. That was **still
wrong**: the same block's DTO mapper writes `productEntryId: row.productEntryId`, and the token
survived in a third position nobody had enumerated.

> **Subtracting the places a token may innocently appear is a list that is never finished. Naming
> the one place it must appear to mean anything is.**

The guard now reads `where:` regions and `const …Where… =` assignments, and nothing else.

**And note what caught it — because sabotage would not have.** Sabotaging the narrowing of a read the
guard was not really examining changes nothing; both wrong versions would have passed their own
sabotage check. What caught it was **disbelieving a pass**: going to look at why a block that was
expected to be flagged was not. A guard's true positives are cheap to check and its true negatives
are where it lies to you.

## 4f. A sabotage plan must predict WHICH assertions fail. "It went red" is not a result

R7-A, 2026-09-04, planning the sabotage for #688's guard. The plan was: flip the corpus filter from
`via !== null` to `via === null` and watch the corpus empty. **It does not empty.** It substitutes
the 21 own-column models, whose parent link cannot resolve, so every read of them classifies as
unnarrowed and **8** tests fail instead of the 5 that were named.

A real red, on the right file, for a reason **unrelated to the property under test**. The author
caught it only because the plan had named the five expected failures in advance:

> **Had my plan said "confirm the corpus assertions fail", I would have logged it as a pass.**

So a sabotage entry is not "break X, expect red". It is **break X, expect exactly these assertions,
by name, and no others** — and a red whose failing set does not match the prediction is a finding
about your understanding, not a confirmation of the guard.

Two corollaries from the same session:

- **When the first sabotage is confounded, find the one that isolates the property.** Here that was
  forcing the corpus empty directly: the offender rule **passed** while five corpus assertions
  failed — the green that means "not measured", reproduced on demand.
- **Disjoint failing sets are the evidence that two halves cover separately.** The corpus sabotage
  and the narrowing sabotage failed on non-overlapping assertions, which is what shows neither is
  standing in for the other. Overlapping sets would have proved much less and looked the same.

**A mismatch is not automatically bad news, and the difference matters.** Later the same day, the
same author sabotaged the exemption key, predicted one failure and got three — the shape assertion,
the offender rule, and the stale-key ratchet. That is the **opposite** of the corpus case: there the
break did something other than what was intended, and here the guard was simply **more coupled** than
expected, with three assertions describing one defect from three angles. That is a ratchet pair
working, not a confounded run.

So the rule is not "any mismatch means distrust the result" — that reading would push people toward
vaguer predictions, which is exactly backwards. It is: **a mismatch is a question you now have to
answer**, and the answers are "my break did something else" (distrust it, find the isolating
sabotage) and "my guard says it more times than I knew" (record it; the coupling is a property worth
knowing). **You can only ask the question if the prediction was written before the run.**

### A third answer: the CODE has more paths than your model of it

M62a (T62.3) predicted **five** failures for "clamp on the sign flip" and got **one**. Neither of the
two answers above fitted: the break did exactly what it was meant to, and the guard was not coupled.
The code simply had a **second refusal path** the author had not modelled — the sign-flip refusal is
only reached by searches whose estimate converges to ±1 (Mehr 31), while Esfand 30 of a common year
**oscillates ±6 forever** and is refused by the 96-iteration cap instead.

The repair is the part to copy. Not a widened prediction — **a second sabotage, aimed at the other
path**, after which "exactly the remaining four failed" and each path stood verified against its own
share. Then the comment at the flip line was made to name both paths, so the next reader inherits the
map rather than rediscovering it.

> **An under-prediction is a claim about the code that just turned out to be wrong.** Widening the
> prediction to cover both hides that; splitting the sabotage records it. If N assertions were
> supposed to fail and fewer did, the remainder are reached some **other** way — find it, and give it
> its own break.

A vaguer prediction ("some of these will fail") would have passed silently and left the second path
undiscovered. The precision is what made the miss informative.

### And the prediction is a coverage detector BEFORE it is a check on the sabotage

The strongest use of this rule costs no run at all. Sit down to name the assertion that should fail —
and if you **cannot name one**, you have found a gap in the tests, on paper, deterministically, before
touching the code.

M61 (T61.1, #451) hit it exactly. The memory's capture is gated by an opt-in `humanEdit` flag, and
writing the prediction for "ignore the flag" turned up **no assertion that would fail.** The reason is
worth keeping, because it is not obvious: a fresh sister has no origin rows to capture, so every
existing `memoryRows() === []` assertion stays green **even under capture-by-default.** The only
failing case is machine text overwriting a machine-marked field — the assist-apply shape — and nothing
exercised it. Three tests were written first, run green, and only then were the three sabotages run,
each predicting its single failure by name and each observed exactly.

> **"A sabotage that stays green is a finding" finds this too — but only afterwards, and only if you
> disbelieve the pass.** Writing the prediction finds it beforehand and cannot be talked out of.

That is the asymmetry that makes the discipline worth its cost. A green sabotage arrives wearing the
costume of a strong guard, and the author has just spent effort on the thing being tested — the
conditions least favourable to scepticism. An unwritable prediction has no such costume: there is
nothing to be sceptical about, only a blank where an assertion name should be.

## 4g. Sabotage proves a guard that EXAMINES the thing. It says nothing about one that wrongly concludes

R7-A corrected the same predicate three times, and **not one of the three was reachable by sabotage.**
Breaking correct code cannot make a wrongly-passing predicate fail — the predicate was never looking
at the thing you broke. All three were found the same way: going to check why a block that should
have been flagged was not.

That is a fact about sabotage's **reach**, not a reason to stop doing it:

> **Sabotage answers "does this guard notice when the property breaks".** It does not answer "is this
> guard measuring the property at all". The second question has to be asked separately, by picking a
> case whose verdict you can predict and checking the guard agrees.

The three, so the shape is recognisable: a token matched **anywhere in a block** (a `select` naming
`cart:`/`cartId:` read as narrowing); the repair — subtracting `select`/`include`/`data` — still
wrong, because a DTO mapper wrote `productEntryId: row.productEntryId`; and finally a foreign key in
**value** position, `where: { id: orderId }`, matched as though it were a key. A key is preceded by
`{` or `,`; a value by `:`. That third one hid `convertHoldToDraft` — **the function that writes
across the boundary** — from the guard that found the rest of #704.

### And a refusal-only test cannot tell "refused" from "found nothing"

The same session's most instructive sabotage narrowed through the **declared** parent —
`{ cart: whereForOrg(…) }`, and `scoped-tables.ts` does say `Cart`. The guard accepted it as a valid
narrowing form and stayed **green, 12 of 12**. But `cartId` is null on a draft-held hold, so the desk
showed its owner nothing, and **every refusal was still a refusal**.

A leak "fixed" by hiding the rows from the person entitled to them passes every test that only checks
a stranger is refused. It caught a test as well as the code: four cases had a positive control and the
fifth asserted only the 404 — and **"refused" and "found nothing" are the same 404**.

> **Every cross-boundary test needs a control on both sides**: the stranger is refused **and** the
> owner still gets their row. A structural guard asks whether a bound exists; only the two-sided test
> asks whether it is the right one.

### The sharpest form: an equality-of-refusals test, on a route that does not exist

M62a (T62.5) wrote AC 5 the strong way — not "the stranger is refused" but **"the stranger's refusal
is byte-identical to the never-existed one"**, so a leak cannot hide in a distinguishable error. Then
its first run had the URL prefix wrong, the route **404'd as unmatched**, and the equality test
**passed**: 404 equalled 404, the bodies matched, and nothing was being tested at all.

What exposed it was the **happy path and the 401 going red** — the neighbours proving the route
answers.

> **An equality-of-refusals test is vacuous without a positive control that the route exists.** The
> stronger you make a negative assertion, the more perfectly a missing endpoint satisfies it: nothing
> refuses more consistently than something that was never there.

## 4h. A guard can measure the right thing, correctly, on a quantity nobody varies

The subtlest of the round, and a different failure from every other one in it.

`organization-scope-reads.test.ts` asserts that reads of `Order`, `Cart`, `Asset`, `Case`, `UgcPost`,
`Form` and `FormSubmission` narrow by organisation. **They do. The assertions are correct.** And they
prove nothing, because **nine create sites assign `organizationId: ROOT_ORGANIZATION_ID` from a
constant** — so in production the column takes exactly one value. The read fixtures set it directly,
which no application path can, so the tests exercise a state the application cannot reach.

The rest of the round's defects are instruments measuring nothing. This is an instrument measuring
**correctly** — a quantity nobody varies.

**How to tell.** For a guard over a column, ask what **writes** that column, and whether any
application path can give it a second value. If the only source of variation is the fixture, the
guard is describing the fixture.

And the tell that separates a decision from an omission was already in the tree, five lines from the
defect: `src/services/inventory/verification.ts:107` also pins to root, and spends **eight lines**
saying why — public request, no acting organisation, serials unique per organisation, a marketplace
needs to resolve its tenant from the host first. The nine create sites say nothing at all.
**A constant with a reason beside it is a decision; the same constant alone is a question nobody
asked.**

## 4h-bis. A setup statement that silently did nothing — the precondition nobody checked took effect

`attachments.test.ts` AC 3 asks whether an index _can_ answer a query, and says so in a comment that
is exactly right about what it wants:

> "Postgres will happily seq-scan a tiny table whatever indexes exist, so the planner is asked with
> sequential scans disabled: the question is whether an index CAN answer this query, not what it
> prefers today."

Then it issues `SET LOCAL enable_seqscan = off` **outside any transaction**, which Postgres documents
as having no effect — it warns and moves on — and runs the `EXPLAIN` as a **separate** call, which
connection pooling need not even route to the same backend. **The mechanism the comment describes
never happens.** The assertion has only ever passed because the planner's default happened to prefer
the index, which is the precise thing the comment says it is refusing to rely on.

It is therefore a **latent red for every lane**: once autovacuum analyses that tiny table under load,
a sequential scan correctly wins and the test fails — on a branch that did not touch it. Filed as
**#709** (fix shape: wrap both raw calls in one `$transaction`).

> **A precondition is a claim until you check it took effect.** `SET LOCAL` outside a transaction, an
> environment variable read before it is exported, a mock installed after the module under test was
> imported, a feature flag flipped in a different process — each is a line that _runs_, returns
> success, and changes nothing. **Assert the precondition, not just the conclusion**: here, one query
> for `current_setting('enable_seqscan')` would have failed the day it was written.

The tell is the same as 4h's and worth pairing with it: **4h is a guard measuring a quantity nobody
varies; this is a guard whose setup silently failed to vary it.** In both, the assertion is correct,
the comment is honest, and the test has never once measured what it claims.

R7-A put it better than the paragraph above: **there is no wrong line to find in that test.** The
assertion, the comment and the intent are all correct; only the precondition silently did not apply.
That is the same shape as its own #693, where the assertion iterated thirty deduplicated strings and
every word of it was true. **A defect with no wrong line in it is invisible to review**, which is why
these two rules exist at all.

### How to write the warning about a known flake

When you tell somebody a red is not theirs, the warning is itself a guard and it can fail the same way
everything else here fails — by being too generous.

> **Bound it exactly: which file, which case, how many failures.** _"One failure in
> `attachments.test.ts` AC 3 is #709; anything else is this branch's and is real."_ An unbounded
> heads-up — "the suite is flaky lately" — **absorbs the genuine failure it was never meant to cover**,
> and is worse than saying nothing, because it arrives with authority.

And the claim has to be **first-hand**. R7-A re-read the file before repeating a finding it had been
given, and said so in the note: it was asking the owner to believe a red was not its fault, and _that_
claim is worth nothing second-hand. **Excusing a failure is exactly where you owe the strongest
evidence**, because it is the one direction where being wrong is invisible.

## 4i. Break the guard's PREDICATE, not only the code it guards — that is how you test its reach

4g says sabotage cannot reach a guard that is not looking at the thing, and leaves the second
question — _is this guard measuring the property at all_ — to be asked by hand. R7-A found the step
that asks it mechanically, and it is the constructive half of 4g:

> **Sabotage the guard's own predicate** — narrow its regex, drop a directory from its file walk,
> weaken its selector — and ask whether the corpus rule notices. A corpus rule that survives a
> deliberately crippled predicate is measuring an **unknown fraction** of its subject.

Breaking the code tests the guard's **verdict**. Breaking the predicate tests its **reach**, and
reach is the half that fails silently: a scan that stops matching produces an empty offender list,
and an empty offender list is exactly what a passing fail-closed guard looks like.

**The incident.** `permission-reachability.test.ts` scans every route file for `requirePermission`
calls. Its corpus rule asked whether every file _mentioning_ `requirePermission` yielded at least one
permission. The lane narrowed its own pattern from `requirePermission\(\s*"…"` to the single-line
form — dropping every call site that wraps onto the next line — and **the corpus rule passed.**

Measured on the tree: **214 calls, 196 matched by the narrowed pattern, 18 lost across 7 files.**
`organizations.routes.ts` holds both shapes — **11 calls, 4 of them unwrapped** — and those four kept
the file from ever looking silent while **seven of its eleven gates went unmeasured.** A presence
check cannot see a partial loss. Rewritten to compare **per file, per call** — occurrences of
`requirePermission\(` against permissions actually read — and the narrowed pattern now names all
seven files with their counts.

**The sharpest instance so far** (R7-A, #693). The export-bundle guard asserts a model's witness
appears in **that model's own section**. Sabotage N misfiled `EntryVisit`'s rows into `savedArticles`
and left `contentRead` empty: the guard named it. Then the predicate alone was loosened from
`bundle.sections[section]` to `bundle.sections` — a document-wide search — and **the same broken
bundle went green**, because a sibling model is witnessed by the same entry id in its own section.
_A row delivered to the wrong section is a defect that the loosened predicate reports as success._
The code never changed between the two runs; only the guard's reach did.

**Why this is worth a section of its own.** The three misses in 4g were unreachable by breaking
correct code — but **every one of them was reachable this way.** A predicate that matched a token
anywhere in a block, and one that read a foreign key in value position as a key, both survive any
amount of sabotage on the code and both fail the moment you ask whether the scan still reads what it
claims to read. That turns "found by disbelieving a pass" from luck into a step somebody can follow.

**How to write the rule so it can notice.** A corpus rule guards a scan, so it must be **counted, not
sensed**. `expect(found.length).toBeGreaterThan(0)` and "every file yielded something" are presence
checks and they cannot distinguish a full read from a partial one. Count the population by a
**cheaper, independent predicate** — here, bare `requirePermission\(` occurrences — and assert
equality per file. The two predicates must be able to disagree, or the rule is checking the scan
against itself.

### 4i-bis. Two guards in the path, and the sabotage only reached the outer one

T30.56, 2026-09-10, on `GET /admin/users/{id}` (#815).

The sabotage was the most ordinary one in this repository: make the code leak, watch the test fail.

```ts
// src/models/user/admin-user.mappers.ts — deliberately broken
return { ...toAdminUserListItem(u), addresses: …, passwordHash: u.passwordHash };
```

`expectNoPii(res.json())` stayed **green**. Fastify serialises the reply through a declared response
schema and silently drops every property the schema does not name, so the leak never left the process.
Adding `passwordHash` to the schema as well turned the test red at once.

T30.121 reproduced this exactly, on a different field and a different area: leaking `providerToken`
from the payment-card mapper left the PII scenario green, and only declaring it in the response
schema turned it red. Two instances, two bundles, two lanes — this is the default behaviour of every
route in this codebase, not a quirk of one mapper.

T30.42 made it four, on carrier credentials: making `toCarrierDTO` return the raw credentials bag
left the suite green, declaring `credentials` on `carrierSchema` alone left it green, and only both
together reddened. The lane drew the consequence that matters more than the count:

> **A schema that protects by omission is a guard that an ADDITION disables.** Someone adding a field
> to `carrierSchema` — an ordinary, reviewable, feature-shaped change — removes the masking without
> touching anything that looks like a guard, and no test in the file objects.

T30.132 made it three, with two independent demonstrations in one file. Emitting `OrderEvent.message`
— an operator's free text about the customer — from the tracker projection on every entry left **all
fifteen tests green**; widening `orderTrackerResponseSchema` turned three red. And deleting the
mapper line that strips `events` from the customer's order reddened **nothing at all**, including the
test whose stated purpose was to prove that removal, because `customerOrderSchema` does not declare
`events`. That comment was corrected in place: a true-sounding sentence beside a green test is worse
than no sentence.

Three instances in three bundles is a rule, and it has two operational halves:

> **To prove an omission, break the SCHEMA, not the mapper.** A mapper sabotage produces a green run
> that reads exactly like "the test does not catch this" — and the natural response to that reading
> is to rewrite a correct test until it catches something. It is the most dangerous of the sabotage
> failure modes in §4q for that reason: the other four waste an hour, this one argues **for**
> weakening a good test.

### 🔴 The caveat: check what the schema actually SAYS before choosing which layer to break

The rule above assumes the schema strips. Where a property is declared **unconstrained** it does not,
and the instrument inverts. T30.55 found `value: {}` in `form-submission.schemas.ts:100`, with the
reason in the comment above it — _"left unconstrained so fast-json-stringify passes it through
as-is"_. There is no serialisation net under a submission answer at all, so the **mapper is the
guard**, a mapper sabotage is the correct instrument, and the lane proved it by putting a signed
storage URL into a FILE answer and watching the attachment assertion redden.

Two consequences. Breaking the schema there proves nothing, because the schema is already open. And
the leak assertion has to be **over the whole serialised body** rather than key by key, on the
`GET /config/` precedent — an open field can carry anything, including a renamed or nested copy of
what you are asserting the absence of.

🔴 **And a third shape, which fails the other way.** A union `type` array over `object` with no
shape gives fast-json-stringify nothing to write, so the declared field arrives **empty**:

```ts
metadata: {
  type: ["object", "array", "string", "number", "boolean", "null"];
}
```

Swept: **three** operations, all with that declaration character for character — `GET
/admin/audit-logs/`, `GET /admin/support-visits/{visitId}`, `GET
/admin/timeline/{targetType}/{targetId}` (#949). It fails **closed**, so nothing leaks; what is lost
is the audit record's evidentiary content on the only paths that serve it. Anybody reviewing an
incident reads a list of verbs with no objects.

> **The permissive shapes pass everything. The union shape passes nothing — and it looks more
> explicit than either while doing the most damage.** A census aimed at leaks will never find it, so
> the question has to be asked separately: _where has a declared field been silently emptied?_

The lane that found it predicted where the third would be before the sweep ran — a polymorphic JSON
column is exactly where somebody reaches for a union type, so the audit and history surfaces are
where it clusters. That is the useful heuristic: **look for this wherever the column is
polymorphic.**

**Measured — and the first measurement was wrong, which is itself the lesson.** Sweeping the OpenAPI
document for a 2xx response property declared as `{}` gave **18 operations**, and that number was
published to five lanes as "look yours up". It was badly incomplete. `additionalProperties: true`
disables stripping just as effectively and is far more common:

| Shape                                                                           | Operations |
| ------------------------------------------------------------------------------- | ---------- |
| a property declared `{}`                                                        | 18         |
| `additionalProperties: true` somewhere in the response                          | 230        |
| union — no net over at least part of the body                                   | **242**    |
| 🔴 `additionalProperties: true` at the **root** — the whole response unfiltered | **43**     |

The 43 are the ones that matter most, because on those Fastify strips **nothing at all**: any property
a mapper returns reaches the client. They include `/me/cases/{id}/documents`, `/me/profile/public`,
`/profiles/{handle}`, every `/admin/ugc/*` write, `/content/{typeKey}/{slug}/page`, `/config/` and
`POST /auth/password`.

So: **read the operation's own schema before choosing which layer to break.** There is no short list
to memorise — a quarter of the surface has a hole somewhere in it, and one endpoint in sixteen has no
filtering whatever.

> The coordinator's first sweep answered a narrower question than the one asked and returned a
> confident small number. That is §4t exactly — _a code-shape census is a measurement, and an
> under-reporting parser looks like a clean result_ — and it is the second time this round the same
> mistake has been made from this desk. **When a census returns a reassuringly small number, the
> predicate is the first thing to doubt.**

> **An absence assertion should be a claim about the SHAPE, not a search for a string.** Assert that
> an entry's keys are exactly the set the schema declares, not that one sentence is missing. A string
> search passes against a projection that emits a message the schema happens to strip today, and
> stops passing for the right reason only by accident.

The right reading is not "the test is weak". The right reading is that there were **two guards in the
path and only one of them was ever the guard**:

> **When a green sabotage surprises you, ask what ELSE was standing between the break and the
> assertion.** A serializer, a cache, a default, a `catch` that swallows — each is a second guard, and
> a sabotage upstream of one is a no-op that reads exactly like a test that does not care.

The consequence is what 4i is about, applied to a response body rather than to a corpus rule. The
assertion's real subject is the **schema**, so the schema is where the sabotage belongs — and once you
know that, you also know what the assertion cannot see. It is a spot check on one of 749 hand-written
schemas, and nothing in the suite reads them as a set. That is the issue, not the test.

Two practical rules fall out:

- **Name the guard in the test.** A comment saying "this watches the response schema, not the mapper"
  costs one line and stops the next reader believing the mapper is covered.
- **A per-endpoint spot check does not generalise to a per-endpoint GUARANTEE.** Where the property is
  claimed across every endpoint — no credential material anywhere — the claim belongs in the sweep
  that already visits every operation, with the spot checks left as illustrations.

## 4j. The defect was in your own fixture, and a principle you had already written explained it away

Every other rule in section 4 is about an instrument that could not see. This one is about an author
who **saw, and had a reason ready.**

M61's slug corpus contained `کیف چرم دست‌دوز → khyf-chrm-dstdwz` — the defect, printed in the lane's
own committed test data, reviewed by the person who wrote it. It was not missed. It was **explained**,
by a principle the same author had written into the module header two hours earlier:

> "a slug is an identifier, not a citation — a scholarly scheme rendering `ʿ` and `š` is the wrong
> kind of correct here"

That principle is **true**, and it is the right principle for `straße → strasse` and
`北京大学 → bei-jing-da-xue`. It is simply not a statement about Arabic script, where the output is
not an identifier anybody can read — `تهران → thrn`, `مشتری دوم → mhjryr`. A rule written for one
population was applied to a case outside it, and because the rule was sound the output stopped
looking like a question.

> **A principle you wrote yourself is the cheapest possible explanation for an unexpected output** —
> it arrives already believed, already justified, and already in the file. The moment a fixture
> surprises you and a rule of your own answers it, check that the case is inside the population the
> rule was written about.

**The tell is population, not correctness.** Do not ask "is my principle right" — it usually is, which
is exactly why this works. Ask **"what was the principle written about, and is this that?"** Here:
written about romanisation _style_ between competing schemes; applied to a script that offers no
letters to choose a style for. Different question entirely.

### Two operational consequences

**Read the fixture as output, not as expectation.** A committed corpus is a fine instrument — it made
the defect visible on day one, which is why this was findable at all. But a file of `input → output`
pairs is read in the frame "does this match what I decided", and the frame that catches this is
"would a user of this locale accept this string". Those are different reads of the same table, and
only the second one fails.

**On a white-label product, run the primary locale first.** The corpus led with Latin and CJK, where
the library is genuinely excellent, and Persian sat in the middle of the table. The instance this
product is being built for is Persian. When a dependency is chosen for a capability
(here: CJK→pinyin, a real acceptance criterion), the selection evidence naturally covers the
capability that motivated the choice — so the locale that is not in question is the one nobody
measures. **Choose the dependency on the capability; verify it on the locale you ship.**

## 4k. A green that cannot tell the two hypotheses apart means "they agree here", not "the code is right"

Two lanes hit this the same evening, on work with nothing in common, and neither recognised the other's
version — which is why it is written here as one rule rather than two anecdotes.

A test is a **discriminator**. It is worth something only if the correct implementation and the broken
one produce **different** output on the case you chose. §4h is the degenerate form of this — a quantity
nobody varies — but the general failure is subtler and does not need a constant anywhere:

> **When a fixture makes two variables agree that need not agree, every implementation that depends on
> either one passes.** The assertion is right, the predicate is right, the corpus is right, and the
> green still carries no information about the thing under test.

### The fixture that agreed with the bug (R7-A, #697)

The password reuse-window cases were written the ordinary way: rows inserted in order, ids ascending
with them, timestamps flattened afterwards. The bug was a query ordering by a backward index scan
instead of `createdAt` then `id` — and under sabotage the behavioural cases **stayed green**, because
with ids ascending in insert order **both orderings return the same rows.**

The fixture now assigns ids that ascend _against_ insert order — which is what two racing writers
actually produce, and the only arrangement in which the two sorts can disagree at all. Nothing was
wrong with the assertions. The data could not tell the hypotheses apart.

### The measurement that could not choose between the engines (M62a, T62.5a)

The renderer spike compared Chromium and Typst by extracting text back out of each PDF. Two tokens
failed — and failed **byte-identically in both engines**, because the residue was the _extractor's_
reconstruction of bidi-neutral characters, not either renderer's output. Glyph coordinates proved both
renders geometrically correct.

The lane drew the right conclusion and it is the same one: **a measurement that cannot discriminate
must not be entered as evidence for either side.** Two of twenty-two tokens said nothing about the
decision, and the honest scoreline was a tie, decided on determinism and cost instead.

### And the same test applied to an INSTRUMENT (R7-A, #699)

The rule is not only about fixtures. Auditing whether a merge request's `Closes` list actually ran,
the obvious API is `GET issues/:iid/closed_by` — and it **returned `[121]` for both** an issue that
`!121` really closed and one that `!121` dropped and a person closed by hand three minutes later. The
issue's `closed_by` **user** is the same in both cases.

**And those two are not a second opinion.** Both are derived from the declaration plus the merge
event, so they agree because they share a source, not because they concur — which is the trap inside
the trap: two readings that cannot disagree feel like corroboration and are one measurement quoted
twice. The state **event**'s `source_merge_request_id` / `source_commit` pair is the only field that
records what actually did it.

> **Before trusting a measurement, ask what it would read under the failure you are looking for.** If
> the answer is "the same thing", it is the wrong instrument however directly it appears to name your
> question — and **two instruments that share a derivation are one instrument**.

**Two instruments can also be blind to the same failure for entirely INDEPENDENT reasons, which feels
like corroboration and is not.** M62a measured both before designing its guard (T62.5): Typst **drops
an uncovered glyph at exit 0 with no diagnostic**, so the exit code cannot see a tofu page; and
`pdftotext` reads the PDF's **ToUnicode map**, so extracted text from a tofu page **compares equal** to
a correct one. A process-level check and a text-level check, failing blind for unrelated reasons, and
a document that is visually unreadable passes both.

> **Ask which LAYER each instrument observes.** Exit codes observe the process. Extraction observes
> the encoding. Only a cmap-coverage check observes the **glyphs**. Instruments at the same layer
> cannot cover for each other, and a failure that lives at a layer nothing watches is invisible to any
> number of them.

The fix was a third check at the layer nobody was watching — coverage over every string headed for the
page, naming the first character nothing vendored can draw, before Typst runs at all.

The right instrument then paid for itself immediately by revealing a mechanism nobody had known was
there: some closures name a **commit** rather than the merge request. Re-deriving the round's history,
`!120` read as 2 of 4 and `!119` as 2 of 9 until those commit-attributed closures were counted. **A
`Closes` line in each commit is a second execution vector**, independent of the description's — which
is why this lane's convention of one issue per commit, adopted for unrelated reasons, may be the
mitigation for the tail-drop rather than a stylistic preference.

And the reason that mis-reading survived so long is worth its own line, because it is the hardest
version of everything above:

> **A correct count carrying a wrong attribution survives being written down, because the number
> checks out.** Re-measuring confirms it. Only asking _what produced this_ can fail.

Here the recorded 4-of-6 / 4-of-8 / 6-of-9 are right as counts of **issues left open** and wrong as
measurements of **the description's reach** — which is how they were read. The description has never
exceeded four; `!119`'s extra two came from somewhere else entirely. A reader checking the numbers
finds them correct and carries the wrong mechanism away.

### A ledger of successes cannot answer a question about exposure

M61 (T61.8) built the action that sends a customer's image to an external vendor, and recorded each
send on the ledger by asset id, provider and price — **failed sends included**, with the reason stated
in one line: **a vendor that errored still saw the image.**

That is the same question this section keeps asking, pointed at a ledger. A row written on success
answers _what did we buy_; the question that matters here is _what has left the instance_, and those
two populations differ by exactly the set of requests that failed after the bytes went out.

> **Match the ledger's population to the question it will be asked.** For spend, record what
> completed. For **exposure**, record what was **sent** — the attempt is the event, and a ledger that
> drops failures will answer "this vendor has never seen that document" with total confidence.

### How to ask

Before trusting a green, name the **two** implementations — the real one and the plausible broken one —
and ask what your case returns under each. If the answer is the same, you have measured nothing, and
no amount of adding cases in the same shape will help.

The tell is almost always **a correlation you did not choose**: insert order with id order, id order
with timestamp order, one script's rendering with another's, the fixture's only value with production's
only value. Fixtures are built tidy because tidy is easy to read, and tidy is exactly what collapses
two behaviours into one.

**And when the correlation is real in production too, say so rather than breaking it.** Ids usually
_do_ ascend with insert order; the point is that they need not, and the case that matters is the one
where they do not. Write the fixture for the case that discriminates and say in a comment what
produces it in the wild — here, two racing writers. A fixture whose arrangement looks arbitrary gets
"simplified" by the next reader.

### The confounder is sometimes the fixture's SIZE

T30.57, 2026-09-10, on `PATCH /admin/users/{id}/role`.

Two rules answer 409 on that endpoint: an operator may not demote **themselves**, and nobody may demote
the **last active admin**. The scenario asserted the first, with one admin in the fixture — who was
therefore also the last one. Deleting the self-demotion guard outright left the test green, because the
other rule fired instead.

Nothing was correlated here in the usual sense. The fixture simply had **one** of a thing where the
discriminating case needs **two**, and one is what a test author reaches for by default.

> **Where two rules can produce the same status, count the actors.** If the fixture has exactly one of
> whatever the second rule counts, that rule is armed and you are not testing the first one. Add a
> colleague, a sibling row, a second tenant — and add the assertion from the other side: the same
> request against the colleague must **succeed**, or you have only moved the vacuity.

Two smaller notes from the same file, both worth a line:

- **Sometimes the duplicate guard is legitimate and the right move is to say so.** The email-change
  409 is defended twice — a pre-check and the column's unique constraint — so removing the pre-check
  leaves the test green, correctly: the contract is the status code and both paths deliver it. Record
  it in a comment rather than "fixing" a test that is already right.
- **A sabotage of the wrong anchor is a no-op you will read as a passing guard.** One of this bundle's
  patches landed in the deactivation path while claiming to test the demotion path, and reported
  nothing. Predicting which assertions must fail — 4f — is what catches it; "it went green" is not a
  result.

## 4l. Run the instrument over the ARTIFACT, not only over the code — an empty declared set passes everything

The capstone of 2026-09-04, and the deepest instance of everything above.

R7-A spent an evening building a tool to measure which of ten declared `Closes` references GitLab
actually executes, wrote a falsifiable prediction about their fate, and agreed a four-step audit
procedure with the coordinator. Then, before pushing, it ran its own scanner over the merge request
body and found that **the body declared none of them.** Not a truncated list — **zero**.

`check` would have run against an empty declared set and reported, **perfectly correctly**, that
everything declared was closed.

> **A guard that reports on a declared set is vacuously true when the set is empty**, and every
> downstream conclusion inherits the vacuity — the prediction, the procedure, the merge-time audit,
> all of it measuring nothing and all of it reporting success.

### Why reading it could not have caught this

The body **reads complete**. All ten issues are named throughout it, in prose, in the places a
reviewer would look. Nothing about it looks like a document missing its references — which is exactly
why the scanner found it and a person would not. **Apply the positive control to the artifact, not
only to the code**: the merge request body, the generated OpenAPI, the seed file, the CI config are
all instruments' inputs, and an input nobody validated is a measurement nobody made.

### And the body is the discriminating fixture (§4k)

The corrected body ends with a `## Refs` block of ten `Closes` lines, and the scanner reads exactly
ten — **picking up none of the prose mentions of #701, #703, #705, #706 and #707 that surround them.**
That is the part worth as much as the count: a scanner that read every `#nnn` in the document would
have found fifteen and closed five issues nobody fixed. The discriminating case for a reference
scanner is **a document full of references it must not act on**, and this body is one.

### The corollary about where a run's results live

R7-A's other decision the same hour: **the gate results are deliberately not in the merge request
body.** A document cannot contain the result of a run over itself — putting them there means either
editing after the run (which invalidates it, §6) or writing the result down before seeing it (which
is worse). They belong in the first **note** on the merge request, dated, naming the sha, each step
listed. A result and the thing it measures cannot live in the same file.

## 4m. GitLab's closing grammar has no word for "not" — and a COUNT passes a drop and an addition at once

The last finding of 2026-09-04, and the one every lane will meet.

R7-A's #704 commit ended with a paragraph doing the right thing — recording a defect it had found and
deliberately not fixed:

> Also filed, not fixed: #706. An organisation created through `POST /admin/organizations` gets no
> default stock location…

**GitLab read `fixed: #706` and treated it as a closing reference.** The pattern is keyword, optional
colon, whitespace, reference; **there is no negation in the grammar**, so "not fixed", "does not
close", "will not resolve" and "won't fix" all close the issue. #706 is filed-and-deliberately-open,
and the merge would have marked an unfixed defect done — introduced by the merge request whose entire
subject is guards that report success wrongly.

> **Never write a closing keyword within a few words of an issue reference you do not mean to close.**
> Say "left open: #706", "recorded as #706", "see #706" — or put the reference on its own line away
> from any verb. The grammar cannot be argued with.

### The count that passes both directions at once

This was caught by an acceptance criterion that looked like symmetry for its own sake: _diff against a
declared list, **and** audit every reference in the body for a closing keyword._ One catches the drop,
the other the addition — and **a count is satisfied by both happening together.**

Ten declared, ten expected, eleven found with one of the ten dropped would total ten and read as
perfect. The lane expected ten and the tool found **eleven**, of which #706 came from a commit message
alone; a count of ten would have been satisfied by the two errors cancelling.

> **A total is not a check. Two errors in opposite directions produce a right number, and the right
> number is the one nobody re-examines** (§4k — a correct count carrying a wrong attribution). Assert
> the SET, in both directions, always.

### And read the provenance, not only the total

The snapshot records **where** each reference came from. Every genuine one showed
`["description", "commit …"]`; #706 showed `["commit 6955dbf3"]` alone. **A reference present in the
commits and absent from the description is either an accident or a decision** — and either way it is
the row to look at first. A tool that reports only counts cannot show you that; one that keeps
provenance makes the anomaly visible at a glance.

### Nine days later, three lanes wrote the same trap in one wave

2026-09-13, the fifty-merge wave. Three lanes, independently, headed their findings block:

> Filed rather than fixed:
>
> #937 HIGH the search `snippet` is HTML by contract and unescaped in fact

`fixed` + colon + whitespace + `#937` is a closing declaration. The heading says the opposite of what
the grammar reads — and it is the _natural_ heading. A lane reaching for the most honest phrasing
available lands on the one verb whose negation the parser cannot hear. #926, #937 and #948 were each
declared closed by the very commit that filed them. None of the three actually closed, so the round
survived on where the references happened to sit, not on the rule.

The rule above was already written, nine days earlier, and every lane had read it. **What was missing
was the phrase.** A rule stated as a principle is not yet a rule you can follow while writing prose.

> **Never let "fix", "close", "resolve" or "implement" appear in a heading that introduces a list of
> references.** Head the block `Filed, not repaired:` or `Left open:` or `Recorded as open:`. What is
> forbidden is the verb, not the sentiment — and the sentiment is what makes you reach for the verb.

### An audit names candidates; it cannot tell you a fix happened

The reading half of this cost more than the writing half. `closes-audit verify` reported
`✗ 1 of 2 not executed` on all three, and its instruction is `Close them by hand`. **That ✗ is
indistinguishable from a genuine tail-drop** — and obeying it would have marked an unfixed HIGH
security defect done, which is precisely the failure §4m was written about.

The audit reports what was **declared**. A declaration made by accident is still a declaration, so a
tool that is faithful about parsing is necessarily wrong about intent.

> **Before closing anything an audit tells you to close, establish that the merge actually fixed it.**
> Here the proof was cheap and structural: of the fifty merge requests in the wave, exactly one touched
> `src/` at all. No test-only bundle can have repaired a code defect. When a cheap structural proof
> like that exists, it beats reading fifty diffs — but something has to be read either way.

## 4n. A document that describes a parser's failure is itself parsed by that parser

The sequel to 4m, and the more general rule. **Quoting the trap arms it.**

R7-A took **three attempts** to write a sentence about an issue reference without making one, and
every attempt was caught by running the scanner — never by reading, which it did carefully each time:

1. **The reworded commit explained the mistake by quoting it.** The scanner found the reference
   twice.
2. **The merge request body then explained both**, quoting the wording again — and the body **is** the
   description GitLab parses, so it declared the reference twice more. The prose was about avoiding
   the trap; the document was in it.
3. **The escape was worse than the trap.** Writing the hash as an HTML entity looked like the fix, and
   GitLab reads raw text: the entity's own digits parsed as a _different_ issue number — one that
   **exists**, and had nothing to do with any of this. A silent, plausible, wrong reference is a worse
   outcome than the loud one being escaped.

> **The safe form is to name the thing in words and never write the token.** "The organisations issue",
> "the number in the previous paragraph", the reference spelled out — anything the parser cannot
> recognise. Escaping, entities and zero-width characters are guesses about a parser you do not
> control; **words are not.**

### Why it generalises past GitLab

Any artifact that documents a parser's weakness is fed to that parser somewhere:

- a **test fixture** demonstrating an injection payload, loaded by the thing it attacks;
- a **config sample** showing a dangerous flag, copied wholesale into a real config;
- a **runbook** quoting a destructive command, pasted by somebody in a hurry;
- a **commit message or merge request body** explaining a closing-keyword trap.

The failure is the same each time: the explanation is written in the medium the danger acts on. Ask
**what reads this document** before quoting the dangerous form into it, and if the reader cannot tell
your example from an instruction, describe the example instead of showing it.

### And the tell that this is 4l again

Three careful readings missed it and three scanner runs caught it. **A document about a machine's
behaviour must be checked by the machine**, because the property being checked is not "does this read
correctly to a person" — it is "what does the parser do with it", and a person cannot answer that by
reading, however carefully.

## 4o. An exemption keyed on something coarser than what it exempts

The 2026-09-10 parallel round found this **four times in one day**, in two different registries, and
it is the shape most likely to be repeated because every instance reads as diligence.

A fail-closed registry lets a case out with a written reason. The reason is checked by a human,
once, against the case in front of them. The **key** is then matched by a machine, for ever, against
everything that shares it. When the key is coarser than the thing being reasoned about, the
exemption silently covers cases nobody considered — and because the stated reason is _accurate about
what it names_, it reads as considered rather than as an oversight. That is worse than a bare
omission, which at least looks like one.

| Incident | Key                                                     | Reason given                                                                                | What it also covered                                                                                                                                                                                                                                |
| -------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| #823     | schema **name** in `list-pagination-contract.test.ts`   | "one form's fields — reordering needs all of them"                                          | true of the two entries listed _below_ it; the entry it was attached to is the instance-wide field catalogue                                                                                                                                        |
| #846     | `file → function` in `organization-scope-reads.test.ts` | "six callers including the public spec read"                                                | **a different function of the same name** — the public spec read calls `spec.repository.ts → findFormById` over `SpecForm`, which is `global_()`; the `Form` one had four callers, three of them the admin reads that leaked another tenant's forms |
| #850     | the same registry, `findOrderById`                      | "eleven callers … all of which act as the system or as the buyer, never as an organisation" | 34 invocations across 19 files, five of them operator paths. A **universal** claim nobody could cheaply check, and therefore nobody did                                                                                                             |
| #845     | the detection _underneath_ the map                      | —                                                                                           | `isArrayProperty` counts a nested array as a top-level one, so part of a 111-entry map exempts schemas that were never offenders, formally indistinguishable from the real ones                                                                     |

### The mirror, which no grep finds

#826 is the same defect from the other side. `createCoupon` writes
`const organizationId = ROOT_ORGANIZATION_ID`, so every sibling **read** narrows correctly and the
**write** does not. A sweep for the narrowing helper finds neither this nor #850: one is a helper
call that is missing, the other is a constant standing where a variable belongs. The second does not
look like an omission — it looks like a decision.

### What to do

- **Key the exemption on the unit the decision is about.** If the decision is per-caller, the key
  cannot be the callee.
- **Distrust a reason that makes a universal claim** ("all of which…", "every caller…") over a
  population nobody enumerated. Its cost of verification is exactly why it was never verified.
- When you fix the detection under a map, **delete every entry that stops being an offender**. It
  feels unsafe and it is the step that pays: what survives is a claim somebody has to defend, and
  111 undefended entries is what let #823 sit there.

---

## 4p. The layer a refusal comes from is invisible from the status code

Two lanes hit this on the same day from opposite ends, and it is one rule.

**Ordering.** "404 before the body is judged" holds only when the refusal is a **service** check.
Fastify validates the body schema before the handler runs, so where the equivalent refusal lives in
the schema, a missing id with a malformed body is a **400** — the caller is told about their body
for a row they may not be allowed to know exists. One lane's assertions of the 404 ordering were
correct only because the check it exercised happened to be in the service; four of its own
assertions failed on this and it corrected the tests, not the code.

**Which refusal.** An expired-token scenario sent a field named `expired` instead of
`token: expired`. The 400 came from schema validation, not from the expiry check, and it is
indistinguishable from a pass for the right reason. It now asserts the code is **not**
`REQUEST_VALIDATION`.

> **A negative scenario whose refusal could also be produced by the request schema must assert
> WHICH refusal it got.** A status code names the outcome and not the guard, and the guard is the
> thing under test.

**And the two rules need not be in different layers.** T30.50 forced the live-order count on
`DELETE /admin/order-workflow/states/{key}` to zero — deleting the acceptance criterion's guard
outright. The endpoint still answered **409**, because the _reachability_ rule refuses the same
delete for a completely different reason. The scenario caught it only because it asserts the message
names the count:

```
expected 'No route leads to "handed_to_courier"…' to match /1 order/
```

`expectError(res, 409)` alone would have stayed green with the guard gone.

> **Assert the reason, not just the status, wherever more than one rule can produce that status.**
> And this is checkable **in advance** rather than only in hindsight: ask of any refusal _what else
> in this handler returns this code_. That surface answers twice — the state delete has two rules
> answering 409, and the refund answers 409 from the graph or 422 from a guard for what an operator
> would call one refusal.

It is the mirror of the enforced-twice shape (§4a-nonies), and the failure modes are opposite. There
a sabotage stayed green because a second rule **still enforced the thing**. Here a sabotage nearly
stayed green because a second rule **produced the same symptom while the thing itself was gone.**

**And when both layers produce the same-looking envelope, the remedy above is not available.**
T30.135, on `PUT /me/notification-preferences`. The vocabulary is enforced **twice**: 400 for a word
that is not in it, because `groupKey` carries `enum: NOTIFICATION_GROUP_KEYS` in the request body;
422 for a real word used wrongly, when the service refuses to switch off a mandatory group. Both
refusals come back as `preferences.<n>.<field>`, so nothing in the response says which component
answered — asserting the error code cannot separate them the way it separated the expired-token case
above.

The lane wrote a scenario for criterion 5 — a bad entry at index 2, behind two good ones, so that a
validator reporting the first path it built could be told from a correct one. Right instinct, and it
used an **unknown group key** as the bad entry. Forcing every _service_ refusal to report
`preferences.0` left that test green: the entry never reached the service. Its name and its comment
claimed it asserted the service's numbering; it asserted AJV's, and would have gone on passing while
the service's was wrong. Retargeted at a **mandatory** group — a known key the service itself
refuses — it catches the sabotage.

**Defence in depth keeps a scenario green while the rule it names is deleted.** T30.26's attachment
upload refuses a bad file by three pairs of rules, and each pair answers with an identical
`422 MEDIA_UNSUPPORTED`: the per-type MIME list backed by the policy's, the policy's MIME list backed
by its `allowedKinds`, the byte sniff backed by the allow-list applied to the sniffed type. Deleting
the **named** rule in each pair left all three scenarios passing. They now assert the refusal
**message**, which is the only thing that separates the layers.

A scenario named after a rule, asserting only a status the rule shares with its backstop, is a
scenario about the endpoint's behaviour and not about that rule. That is usually fine — until
somebody deletes the rule for being redundant, and nothing objects.

> **When a surface refuses at two layers, a fixture chosen without deciding which layer should
> refuse it silently tests the wrong one.** Decide which component you mean to exercise, pick an
> input only that component can reject, and prove it by breaking that component.

Two things worth noting about how it was found. The lane caught it in **its own new test**, one it
had just written for the right reason, which is what the sabotage discipline is for. And nothing
short of a sabotage could have found it: the test passed, its subject was plausible, and the
response was identical either way.

Related: sabotaging a route's `onRequest` guard leaves a "row is byte-identical after a 403"
scenario green, because the handler is never entered. The route hook is the guard there, not the
service — see also §4i-bis.

---

## 4q. A green sabotage has two explanations; a red one can be uninformative too

§4f says a sabotage plan must predict _which_ assertions fail. Two results from the parallel round
sharpen it in both directions.

**Green.** Before concluding "the test does not catch this", follow the call chain from the route to
the query. A sabotage can pass `s.count(old) == 1`, apply cleanly, and change nothing the route
reaches: one lane dropped `status: "PUBLISHED"` from a clause that was genuinely unique in
`entry.repository.ts` and belonged to `findPublishedEntryBySlug`, while the route calls
`findEntryBySlug(…, { publishedOnly: true })`. Sabotaging the right one reddened **seven**
scenarios. **A unique anchor is not the same as the right anchor** — the uniqueness assertion
protects against patching two places, not against patching one wrong one, and a wrong-place patch is
indistinguishable from a weak test.

**Red.** _If breaking either of two rules reddens the same test, the test pins neither._ A lane's
zone-precedence sabotages each reddened exactly one scenario, and that was a property of the fixture
rather than luck: it gives the **broad** zone the winning `sortOrder` on purpose, so specificity has
to beat it. The tidy version — broad zone sorting last — would have let one sabotage redden both
scenarios, and both would still have looked like good tests.

**And a unique, correct anchor can still break the wrong BEHAVIOUR.** One lane's oracle sabotage
made an endpoint 404 an _unparseable body_, which is not the same thing as an _unknown attempt_ — a
body naming a stranger's attempt parses perfectly well. It reddened a neighbouring scenario and left
the actual control green, which reads exactly like "the oracle test catches nothing". Retargeted at
the parked outcome, it took the control and three others.

> Across two bundles: a unique anchor is necessary and not sufficient, and a correct anchor is not
> sufficient either. The check is **"did the scenario I meant to break go red"** — not "did the
> patch apply", and not "did something go red".

**And a CORRECT sabotage can reveal the scenario was asserting nothing.** A lane's isolation
scenario passed, and the sabotage written against it — building a lookup from every document in the
database rather than from the order's own — changed nothing, because the fixture held no row whose
parent needed resolving. Nothing in that state could have produced the absence being asserted.
Constructing the state properly then proved the code path unreachable at all, and the scenario was
rewritten to assert the guarantee that does exist.

> Three failure modes in three consecutive bundles: a **non-unique** anchor patched the wrong
> function; a **unique and correct** anchor broke the wrong behaviour; a **correct** sabotage found
> a vacuous scenario. Only the third is about the test rather than the sabotage — and the tell was
> the same every time: **the wrong number of things went red.**

**And a green sabotage has a THIRD explanation: a second guard caught it.** T30.24 removed the
early `if (grant.usedAt) throw new GoneError(...)` from `redeemDownloadToken` and the reuse scenario
stayed green. It also made `consumeCaseDownloadToken`'s `updateMany` unconditional — dropping
`usedAt: null` from its `where` — and the reuse scenario stayed green again. Only removing **both**
turned it red. Neither sabotage was wrong-anchored and the scenario was not vacuous: the code is
correctly redundant, and a single-threaded test cannot show which half it is resting on.

That matters because the obvious simplification is to delete one of them, and nothing in the suite
would object. The one to keep is the **conditional update** — `updateMany({ where: { id, usedAt:
null } })` is a single atomic statement, so two simultaneous redemptions cannot both see an unused
token. The early check is a cheap short-circuit that produces the same 410 one round-trip sooner,
and on its own it is a check-then-act with a window between the read and the write (§4a-quinquies).

> When a sabotage leaves the suite green, the next question is whether a **second guard** caught it —
> and if so, **which of the two is load-bearing**.

**Three lanes reached this independently within two days, on three unrelated surfaces**, which is why
it is a rule rather than an anecdote: the case-document download token, the refund-attempt desk's
AC 4, and the gated-album download grant — where `spendGrant` checks `grant.usedAt` before spending
and `consumeGrant`'s UPDATE carries `AND "used_count" < "max_uses"`. Remove either and the scenario
stays green; remove both and it reddens. The third lane put the consequence best: **a serial endpoint
test can only ever falsify their conjunction**, and the SQL predicate is the half that matters under
concurrency, which an endpoint test cannot reach at all.

**Pin the load-bearing guard at the level where it is the only guard.** The endpoint test cannot
separate two sufficient guards, and the test that would — two redemptions raced with `Promise.all`
— is red only _sometimes_ on a broken build, which is a worse guard than none. The deterministic
version is one level down: call `consumeCaseDownloadToken(id, ip)` twice against the same row and
assert the second returns `false`. That is the property atomicity rests on, it has no race, and it
goes red the moment somebody widens the `where`. The endpoint test then keeps asserting the
behaviour; the repository test keeps asserting the mechanism that makes it safe under load.

**And a sabotage can edit a field the response never renders from.** T30.121 gave two 404s
different `message` strings and nothing went red. The test was fine: `NotFoundError` carries both
`message` and `messageKey`, and the error handler renders from the **key**. Redone against the key,
the scenario reddened. The distinguishing move was reading the error class, not re-running the
suite — the same move §4q asks for on a wrong-anchor green, one layer further out.

**And a sabotage can land at a unique anchor and still be extensionally a no-op.** T30.25 aimed the
dashboard's feed at "the oldest user in the table" — which, in every scenario in the file, **is the
caller**, because each test creates its own actor first. The edit applied, the anchor was unique, the
suite stayed green, and it read exactly like a guard that does not catch anything.

> `assert old in s and s.count(old) == 1` proves the **edit** landed. It says nothing about whether
> **behaviour** moved. The sabotage has to point somewhere the caller is not.

**Third instance, and the subtlest: the fixture is right for the happy path and blind to the
sabotage.** T30.195's list sorts by **key** rather than by creation date, deliberately, because a set
is picked from a list by name. The fixture declared `zebra` and then `address` — an ordering on which
newest-first and alphabetical **give the same answer** — so switching the default sort left the suite
green. That reads exactly like an unguarded rule, and stopping at "the sabotage did not redden it"
sends you looking for a bug that is not there. One line of fixture fixes it, and the order of those
two calls is now load-bearing and says so in the test and in the document.

> **A sabotage's fixture has to be chosen so that the sabotaged rule and the correct rule disagree.**
> That is not the same as a fixture that exercises the rule, and the difference is invisible while
> everything is green — which is the state a fixture is written in.

The first two instances were a fixture whose "oldest user" was always the caller, and one where the
broad zone happened to sort last. This is the same failure arriving from the ordinary direction: the
fixture was chosen for the feature, and a fixture chosen for the feature is not chosen for the
sabotage.

### A structural version of the same thing

A field set is applied by **copy**: each owner keeps its own members in its config, under a slot named
by the owner's **type** — `subFields` for a content group, `itemFields` for an album or gallery,
`subFields` again on a spec key. So an edit's round trip goes into the owners and never into the set's
own row, and **a scenario that assumes one slot name passes on the other kind of owner by accident.**
The lane's first version asserted the wrong slot and failed for the right reason.

The counter is the same shape read the other way: `usedBy` and the delete guard both count content
definitions **and** spec keys, so one sabotage on that counter reddens three scenarios across three
endpoints. When one value is assembled from two sources, a fixture holding only one of them cannot
tell a correct sum from half of it.

This is §4v's fixture-size confounder wearing different clothes: there, one admin was also the _last_
admin, so deleting the self-guard still produced 409. Both times the fixture made the wrong answer
equal the right answer. Before believing a green, ask whether the state you built can even
distinguish the two.

**And a test file that does not COMPILE reports as a clean pass on the line most people read.**
T30.26 called four sabotages harmless and was wrong about all four: a patch had left an unbalanced
brace, so vitest collected 49 tests instead of 64 and showed nothing red. Reproduced deliberately —
one good file, one with a missing closing brace:

```
 Test Files  1 failed | 1 passed (2)
      Tests  1 passed (1)
exit code 1
```

The `Tests` line says `1 passed` and names no failure. The truth is one line above, on `Test Files`,
and in the exit code. **Grepping the `Tests` line out of a log is how a sabotage run reports success
while a sixth of the suite never ran** — and a sabotage run is exactly when the count is expected to
move, so the smaller number raises no alarm.

The rule is the `&&` chain in the fast check, and it is load-bearing for this reason and not only for
database contention: it reads the **exit code**, which is 1. If you do read a log, read `Test Files`.
This is the same species as the `/tmp` log collision (§4w) — an artefact that looks clean and is
about something other than what you think.

🔴 **And a test file can be green on its own area run with twenty-nine typecheck errors in it.**
T30.42 wrote the round-trip helpers' model argument in **PascalCase** throughout — they take
`keyof typeof prisma`, which is camelCase. All seventy scenarios passed. Verified independently, and
the reason is not a quirk of that file:

```
shippingMethod=DELEGATE | ShippingMethod=DELEGATE | user=DELEGATE | User=DELEGATE
```

The generated client's proxy resolves **both casings** to a real delegate, so `expectPersisted`
addressed the right table, and a deliberately false match still threw. The assertions were sound.
They simply would not compile, and only `npm run typecheck` said so.

This is the strongest case for running all three parts of the fast check as one `&&` chain, and it is
different in kind from the `_meta/` argument: that is a registry the area run never looks at. **This
is the very file the area run just declared green.**

**The parenthesised total is a cheaper tell, and it works only when you run ONE file.** Vitest prints
the collected count in brackets — `Tests 1 passed | 22 skipped (23)`. Run against a single file whose
size you know, `(23)` proves the file was collected, because a file that failed to load cannot report 23. Run against a **directory** it proves nothing: a file that never collected contributes nothing to
the total, so the number simply shrinks, exactly as the probe above shows `(1)` for a two-file run.
Single file, know the count, read the bracket. Directory, read `Test Files` or trust the exit code.

**Three different failures wear this costume, and they are not the same.** Separating them matters,
because the rule "a sabotage cannot silently fail to compile" is true for two of them and false for
the third:

| What you broke                                         | What the run does                                                                                                        |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| a **test file** that no longer parses                  | collected count drops, `Tests` shows only passes, `Test Files` shows the failure, exit 1                                 |
| a **`src/` reference error** — an undefined identifier | loud: a runtime 500, the scenario reddens normally                                                                       |
| a **`src/` type error**                                | 🔴 **invisible.** Vitest transpiles without type-checking, so the run is unaffected and only `npm run typecheck` sees it |

The third is the trap. A sabotage that is type-incorrect rather than behaviour-incorrect produces a
completely normal green run, and reads as "the test does not catch this" while having changed nothing
the runtime ever executes. If a sabotage comes back green, one of the cheapest checks is whether the
edit would even compile.

**And an oracle test's exclusions have to be MEASURED, not chosen.** T30.136's forged-token
scenario must compare a forgery against a real token including headers, and two headers cannot match
between any two successive requests — the clock, and the rate limiter's remaining count. Hand-listing
those two is precisely how a test comes to exclude the header an oracle lives in. Instead one
scenario measures which headers move between two requests carrying the **same valid token**, and the
forgery comparison is bounded by that measured set. The bound is derived, so a new header that varies
with the token breaks it — and it catches a sabotage adding a single `x-tracked: 1` on the real-token
path: same status, same bytes, one extra header.

**And a sabotage that stops the application BOOTING reports as skipped, not failed.** T30.150 aimed
one at a route's permission gate using a capability key that does not exist. `requirePermission`
threw at route registration, the app never came up, and vitest printed `Tests 17 skipped (17)` — not
one failure, seventeen skips.

A skipped suite is not a passing suite, so this is not the silent green of the compile error above.
But it is not the red that was being looked for either, and at the end of a long run
`17 skipped (17)` scrolls past looking like a result. Recorded as "the sabotage reddened nothing", it
would have condemned a separation-of-duties test that was already correct. Re-aimed at a grant that
exists, the intended scenario went red at once.

**Too much red is a failed experiment too.** One sabotage referenced `prisma` in a file that does
not import it, so five tests failed on a module error rather than on the behaviour. A run that goes
red for a reason you did not choose has measured your patch, not the guard.

**Incomplete is a result.** One lane predicted two reddened scenarios and got three: the extra one
failed through a bystander `@@unique` constraint the un-cleared fixture violated, not through the
thing under test. Recording that the prediction was incomplete is the report most people round up to
"it went red as expected".

**And a sabotage can be refused above the thing under test.** Weakening an exporter's personal
permission failed at _import_, because `defineExporter` rejects a two-segment personal permission
outright. The suite printed "no tests", which reads exactly like a broken sabotage.

---

## 4r. When the system under test reacts to being probed, assertion ORDER is part of correctness

Presenting a **revoked** refresh token to `/auth/refresh` is defined as evidence of theft, so the
service revokes the whole chain for that account. A test that probes the killed sessions first and
then checks the caller's own therefore reports _"revoke-others killed the calling session"_ — a true
observation about a state **the test itself created**, and indistinguishable from a real defect.

Same family as §4p's expired-token case: the test's own machinery producing the result. The rule is
narrower and worth stating on its own — _your probe may change the state you are about to assert
on_, so with a reactive system the order of assertions is not a style choice.

---

## 4s. A global count is not a scoped count

A lane nearly filed a race that did not exist. Its check counted **all** `Order` rows rather than
orders **for the cart**, and an order left behind by an earlier test in the same file made a clean
concurrent run look like a double-create. The bundle's own acceptance criterion said "asserted by
counting Order rows for the cart, not by comparing two 200s" — load-bearing phrasing that the lane
only understood after it was caught by it.

In a suite where every test seeds rows of the type you are counting, a global count is a different
question wearing the same shape.

---

## 4t. A code-shape census is a measurement, and an under-reporting parser looks like a clean result

A lane enumerating every unguarded write across the codebase got the wrong answer twice before the
right one, and the wrong answers looked fine.

A regex over chunks reported a function as _guarded_, contradicting a 500 the lane had already
measured — the chunks ran past each function into unrelated code containing `catch`. Brace-matching
then stole the opening brace of an **inline object type in a parameter list**; skipping the
parameter list still stole the brace of a **return type**, which is how one function went missing
from two consecutive runs and would have left the population at eleven instead of twelve.

What caught it was §5's rule: count the population with a **second, cheaper predicate** and compare
per file. "Writes inside a matched body" versus "writes anywhere in the file" printed `2/3` for one
service and named the gap.

> The verdict per site was never the risky part. **The reach of the scan was.**

The same lane later corrected its own count from seven to twelve and stated both failure directions:
too long sends somebody to patch code that cannot fail; too short leaves the defect under a ticket
marked done.

---

## 4u. Two guards that are one keyword, and one leak that only the ledger sees

Two findings from the money surface, kept together because both are about **where** the guarantee
actually lives.

**The guarantee is often not the code you would point at.** Removing the service's in-use refusal in
`reserveManyAtomic` does not produce a double booking — it produces a **500**, because the partial
unique index `reservations_one_active_per_unit` is the real guarantee. The service check is only what
turns that into a clean 409. Anyone relaxing it for performance should know which of the two they are
removing. Likewise a campaign's window start is enforced **twice** — once in the query, once in
memory — and either half alone holds, so breaking one leaves the storefront scenario green.

**A one-penny leak is caught only by the ledger.** `balanceMinor` is materialised, so a bug that
updates both balances consistently while writing one leg satisfies every balance assertion and leaves
the audit trail lying. **A money-move endpoint asserts the signed sum of its legs, not its
balances.**

**An aggregate-only leak is invisible to an absence check.** T30.25's dashboard asserts that five
values belonging to a second account do not appear anywhere in the raw body. An unscoped
`countSavedArticles` passes that assertion completely: a **number** is not any of those five strings,
and nothing of the other account appears in the body at all. Only the separate `savedCount: 0`
assertion reddened.

The general form is worth more than the instance. A count, a sum, an `exists` flag, a most-recent
timestamp — each discloses something about rows the caller may not read, while containing none of
their content. **Absence over the serialised body and a value assertion on each aggregate are both
load-bearing, and neither covers the other.** An endpoint answering with N aggregates owes N value
assertions; the body sweep is not a substitute for even one of them.

**A security guard can be one schema keyword.** `additionalProperties: false` on the customer tax
schema is the whole of "a customer may not exempt themselves". Flipping it turns a 400 into a
silently ignored `taxExempt`. That scenario belongs under **`forbidden`, not `validation`** — the
status is 400 and the question is _may this actor decide this?_ Reading it as validation is exactly
how it comes to be "fixed" by widening the schema.

---

## 4v. Fixture hazards that read as product behaviour

Three from one round, all of which cost a lane a false conclusion before diagnosis.

- **A constant from a double, hitting a unique column.** `PaymentTransaction.providerRef` is
  `@unique`, so a payment double returning one intent id makes the _second_ payment in a test 500 on
  a constraint violation — which reads as "you cannot start two top-ups", a plausible product rule
  that does not exist.
- **`asAdmin(app, [...])` resolves to the least-privileged SYSTEM role granting what you asked**,
  which may hold more besides. Two export tiers came back identical because the resolved role also
  held `personal_data:export` — the two "tiers" were one actor. `asAdminWithCapability` mints a role
  holding exactly what is listed.
- **The fixture's SIZE can be the confounder.** A self-demotion 409 scenario had one admin in the
  fixture, who was therefore also the _last_ admin, so deleting the self guard still produced 409.
  See §4k.
- 🔴 **The rate-limit counter is not reset between tests.** `resetDatabase()` busts four named
  Redis-backed registries — currency, feature flags, sale rules, locale — plus entity translations,
  and **nothing clears the limiter**. Its counters live in Redis and are therefore shared state
  across every scenario in a file. T30.64 watched two working scenarios start returning 429 once a
  **third** began calling the same public write endpoint four times. The failure arrives in
  scenarios you did not touch, caused by one you added, and it looks like flake. Any lane driving a
  rate-limited public route from more than one scenario has this waiting.
- 🔴 **`PAGE_SIZE_MAX` is defined in `models/common.schemas.ts` and imported by `utils/pagination.ts`
  without being re-exported.** Reading it from the latter yields `undefined`, and a URL built from
  `undefined` produces a **400 that looks exactly like the refusal under test**. It cost one wrong
  conclusion before it was checked. The general form: a constant read from the wrong module is not a
  compile error in a test, and the request it builds fails for a reason that resembles success.
- **A rate-limit budget on an authenticated route belongs to the ACCOUNT, not the address.**
  `keyGeneratorFor` returns `actor ? \`actor:${actor}\` : \`ip:${request.ip}\``— the address is the
fallback for a caller with no verified identity, not the key. T30.27's first report-limiter
scenario sent twenty-one reports from twenty-one accounts behind one address and was never limited,
which reads as "the limiter does not work" and is the limiter working. **A burst that varies the
key is not a burst.** Its sibling scenario on`react`passed from the start only because it
happened to reuse one viewer — right answer, reached by accident, which is the mirror of the
fixture hazards above and just as unreliable. Before writing any limiter scenario, read`keyGeneratorFor` and decide what your burst is holding constant.
- **`@default(now())` has millisecond resolution, and rows a test creates in a loop share it.** An
  `orderBy: [{ createdAt: "desc" }]` scenario then resolves the tie either way and passes most of the
  time. T30.121 surfaced it during a sabotage run — a genuine flake in the lane's own new tests,
  found only because the run was repeated. **Any ordering scenario must set the ordering column
  explicitly**; a list whose order the fixture does not pin is not asserting an order.

---

## 4w. Two vitest invocations against one worktree collide

Isolation is per worktree **and per worker**. `TEST_WORKERS=3` gives `qc_wt<n>_test_w1..w3`; a second
invocation in the same worktree claims the same three, and its `resetDatabase` truncates what the
first is mid-test on. The symptoms are `57P01 terminating connection due to administrator command`
and foreign-key violations while minting an actor — both of which read as somebody else's flake, and
neither of which points at the session that caused it.

The `&&` chain in the fast check is load-bearing, not stylistic:

```bash
npm run typecheck && npx vitest run test/endpoint/<area> && npx vitest run test/endpoint/_meta/
```

Run the busy check **before** the suite rather than diagnosing afterwards — `4a-duoquadragies` gives
the `/proc/$p/cwd` form. The diagnosis costs a second full run; the prevention costs one line. What it
buys is concrete: backgrounding an area suite and running `_meta/` beside it in the same worktree
produced **four registry failures and 49 failures in an area the bundle never touched** — coherent,
plausible, and entirely an artefact of the two suites truncating each other's tables.

**And the coordinator must announce every edit it makes to a lane's `.env`, database or container.**
The lane that hit this killed its own wrong hypothesis by checking its `.env` mtime against the run
times — a check it had a reason to make only _because it had been told the file was edited_. A lane's
discipline is not a substitute for the announcement; it needs something to be suspicious of.

---

## 4x. A stale premise, and the only species you can sweep for

Five species turned up in one round, in generated acceptance criteria and "Current state" lines:

1. **An instruction to SKIP against an issue that has since closed.** T30.19's AC 4 told the lane to
   skip overdraw scenarios while #119 was open. #119 is closed and its fix is real. 🔴 _An
   instruction to skip is the only kind that leaves no trace when it goes stale — a skipped scenario
   linked to a closed issue reads as diligence for ever and tests nothing._
2. **A coverage count that overstates.** "Already reached by a test under `test/endpoint/`" was true
   of a file that enumerates seventeen routes to prove a support session is refused on them.
   _Reaching_ a path is not _covering_ it.
3. **A criterion naming a field that does not exist on the model it names** — a tax class on a
   shipping rate, where `taxClassKey` is a column on `ShippingMethod`.
4. **A criterion describing a surface later checklisted into a different bundle.** Satisfying it
   would mean writing another bundle's scenario documents — the single-writer collision rule 1
   exists to prevent.
5. **A criterion contradicting an explicit owner decision.** T30.15's AC 3 asked for a server-side
   2FA lock the owner declined («قفل نکن»). Amend the criterion; do not build toward it, and do not
   file a bug against a decision.

Only the first is mechanically sweepable — `grep` the breakdown for a conditional naming an issue and
diff those issues against their state. It was run: 121 open M30 issues, exactly one instance.

For the rest there is a habit, not a tool. **Check the nouns before you write the bundle.** A
criterion citing an identifier — a field, a route, a capability — is making a claim the repository
settles in seconds: a field goes to the schema, a route to the route table, a capability to the
catalogue. And when a premise is wrong, **say so and invert it** rather than quietly satisfying it.

---

## 4z. Which layer is load-bearing differs per endpoint — so a copied scenario proves nothing

§4i-bis records that a PII check can be satisfied by the response schema rather than by the mapper.
T30.17 measured the whole picture on two endpoints in one bundle, and the answer was different for
each.

**`PATCH /me/profile`.** Making `toProfileDTO` return `passwordHash` left **all seventeen tests
green**: `profileResponseSchema` names its properties and does not open `additionalProperties`, so
the field never reached the wire. What caught it was `tsc` — `TS2353`, excess property on
`ProfileDTO`. Declaring the key in the schema as well turned four red. So on this endpoint **no
response-level test can see a mapper-only leak**: the guard is the return type, and the key-set
assertions exist to catch the _schema_.

**The hole in that type guard is the regression that actually happens.** A spread is not an
excess-property error, so `return { ...user, … }` compiles. Harmless here, where the schema strips
it — and on `GET /profiles/{handle}`, which declares `additionalProperties: true` and has no net,
the same spread compiles **and ships to an anonymous caller**.

> Two endpoints, one bundle, guarded by different layers. A scenario copied from one to the other
> proves nothing, and looks identical to one that proves something.

Each document must say **which layer is load-bearing for its endpoint**, because the layer is not
visible from the test.

### A related measurement disagreement, worth knowing before trusting either number

The same bundle found `email-change.test.ts` and `preferences.test.ts` covering five endpoints
thoroughly and registering as covered by **nothing**: `conventions.test.ts` reads a file's endpoints
out of its `describe` titles by splitting on an em dash, and those files are organised by
acceptance criterion instead. Meanwhile the generated "Current state" line counted the same
endpoints as _reached_, because that measurement is a URL-literal match.

So two instruments disagreed about the same five endpoints, and neither was wrong about what it
measures. **"9 already reached by a test" can mean "reached, and invisible to the convention
registry".** See also §4x on what "reached" does and does not claim.

### 🔴 The mechanism is a fail-open `continue`, in a fail-closed registry

```ts
// test/endpoint/_meta/conventions.test.ts
if (claimed.length === 0) continue; // a helper-style describe; the rule below covers writes
```

A file whose `describe` titles do not parse as `METHOD /path — text` yields no claims, and is
**skipped entirely**. Four bundles in one lane hit it: titles shaped by acceptance criterion, and
one block titled `"contact numbers (M54 T54.1)"` with no em dash at all. Roughly fifty tests across
those files, invisible.

That is §4a-bis's shape inside the registry itself — **absence causes the guard to skip rather than
to refuse** — and it is worse here than in a service, because this file's entire job is to be
fail-closed. The `continue` is defensible for a genuine helper describe; what it cannot do is tell
one of those from a whole suite it failed to parse.

**Three consecutive bundles in one lane hit this**, which makes it a property of the instrument
rather than of those files: it is what happens to **any** suite organised by acceptance criterion,
which is most of the thorough ones. _"Reached by a test" and "named in the convention registry" are
different facts, and no single instrument sees both._ Appending an endpoint-shaped block per
endpoint, and saying in the scenario document which file proves which criterion, is the response —
restructuring a working suite to satisfy a registry is a lane editing files it does not own.

---

## 4a-bis. An optional security parameter is fail-OPEN, and forgetting it breaks nothing

`findEntryById(id, opts)` takes `opts.viewer` and applies the per-entry visibility filter only when
it is present:

```ts
...(opts.viewer ? whereFor(opts.viewer) : {}),
```

Per-entry visibility is therefore honoured by **two** of the eight admin routes over an entry, and
by nothing else. Measured with one operator holding `content:manage` through a role not in the
entry's list, one request apart:

```
GET    /admin/entries/{id}                     → 404   ← the only enforcement
GET    /admin/entries/{id}/effective            → 200   full resolved content
GET    /admin/entries/{id}/versions             → 200   every past revision
PATCH  /admin/entries/{id}                      → 200
DELETE /admin/entries/{id}                      → 204   ← destroys it
```

**A required parameter that is forgotten fails to compile. An optional one that is forgotten widens
access and passes every test**, because nothing anywhere asserts the absence. Each sub-resource
service that omitted `viewer` did so silently and correctly-looking; the one that remembered states
the intent in its own comment, which is what makes the others legible as omissions rather than as
decisions.

The same shape from the other side is #826 — `const organizationId = ROOT_ORGANIZATION_ID`, a
constant standing where a variable belongs, which no grep for the narrowing helper finds (§4o).

**Three instances, one round, three lanes, none of which had seen the others.** The shape is not a
parameter — it is a security comparison whose operands are each allowed to be absent, so absence is
answered by proceeding:

| Where                        | The guard                                                                      | What absence does                                                                        |
| ---------------------------- | ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| `findEntryById(id, opts)`    | `...(opts.viewer ? whereFor(opts.viewer) : {})`                                | six of eight admin routes over an entry skip per-entry visibility                        |
| `redeemDownloadToken` (#894) | `if (grant.requestIp && grant.requestIp !== ip)`                               | a token minted with no recorded address is bound to nobody                               |
| `resolveAttachment` (#898)   | `if (actor.userId && asset.createdById && asset.createdById !== actor.userId)` | a **guest** poster skips it entirely, and an asset with no owner is attachable by anyone |

The third is the clearest statement of the class, because **both** operands are conditional and each
is separately a hole, while the member-to-member case — the one a test naturally reaches for — is
refused correctly. That is what makes the guard look covered.

Read every such line as: _what happens when this value is missing?_ If the answer is "the check does
not run", the check is not a guard, it is a guard for the cases that were already fine.

**When a security predicate is optional, its default must be the strict one**, or the parameter is
documentation rather than a guard. And a meta-test written against one route family does not
generalise: T33.3c's check targets admin **list** endpoints reading an ownable model, and none of
the eight above is a list.

---

## 4a-quinquies. Check-then-insert, three times on one payment path, against a rule the repo already states

`src/services/notifications/receipts.service.ts` writes it down:

> _Check-then-insert is the canonical webhook race and it loses under exactly the concurrency a
> retrying provider produces._

That path obeys it — a unique constraint and a caught violation. Three others on the same payment
surface do not:

| Site                       | Shape                                                                  |
| -------------------------- | ---------------------------------------------------------------------- |
| the webhook entry          | `webhookEventExists` then `recordWebhookEvent`                         |
| `settlePaymentTransaction` | `findUnique` then `update`, computing `changed` from the value it read |
| the invoice issuer         | `findFirst` then `create`                                              |

Three concurrent deliveries of one Stripe event id produced **three `paid` transitions and six
notifications**, with two of the three responses a 500 — so the provider retries into the race.
Eight of eight races on the settlement produced more than one settlement: eighteen `paid` events
where eight is correct, and **every response 202**, so nothing surfaces at all.

### Why it survived, and the part worth copying

On an order that _can_ be invoiced, the same race produces one event and two notifications — and
that is not the endpoint being careful. `OrderEffectRun` records `effect.issue_invoice` FAILED twice
on `tx.legalDocument.create()`.

> **The only thing preventing a triple settlement is a uniqueness constraint in a different
> subsystem, and it is absent for exactly the orders that cannot produce an invoice.**

So the endpoint looks correct on a modern order and is wrong on a legacy one — the same population
as #872. A guarantee borrowed from a neighbour is not a guarantee; it is a coincidence with good
manners.

### 🔴 A raced `app.inject` is not evidence in either direction

Three lanes met this independently in one round and reached three different conclusions, which is
what makes the synthesis worth writing down.

| Lane                              | What racing injected requests did                                              |
| --------------------------------- | ------------------------------------------------------------------------------ |
| the payment webhooks (#882, #884) | lost the race **8 of 8** times — eighteen `paid` events where eight is correct |
| the coupon redemption (#829)      | lost it **intermittently** — "it failed on one run here and passed the next"   |
| the tracking pixel (T30.136)      | did **not** lose it in three runs of a deliberately planted check-then-insert  |

All three are check-then-insert. The outcome differed because what decides it is the **width of the
window** between the read and the write — how many `await` points sit between them, and whether the
connection pool happens to serialise the callers. That is an implementation detail of the code under
test.

**And it was already written down, three times, before any of them.** `M30-endpoint-qa-performance.md`
asks for a race "raced at the service rather than through two injections — two requests serialise on
the pool and pass against any implementation"; `M50-money-traceability.md` and
`M55-pricing-history-demand.md` each say the same about `Promise.all` over two high-level calls. The
mechanism those three name — **pool serialisation** — is one cause of the narrow window described
above.

That is the uncomfortable half of this entry. The rule existed in three planning documents and did
not reach the people writing tests, because a milestone document is read once, by whoever implements
that milestone. **A rule about how to test belongs here, not in the breakdown that discovered it.**

> **So the test's result is controlled by something other than the property it claims to assert.**
> A green raced test says the window was narrow in this build. It does not say a guarantee exists,
> and it never did. An intermittent one is worse than useless: it reports a real defect as fixed most
> of the time.

**What to assert instead, chosen by what the guarantee actually is:**

- **A database constraint.** Assert the constraint itself, from `pg_indexes` or `information_schema`
  — not a row count. T30.136 asserts the unique index over `(delivery_id, kind, link_ref)`, and
  proved the witness works by **dropping the index in the live test database while leaving the schema
  file declaring `@@unique`**: the scenario went red, which is how you know the assertion reads the
  database and not the declaration. Keep the outcome scenario too — it catches deduplication
  disappearing entirely; the mechanism one catches it moving into application code.
- **An atomic statement.** Where the guarantee is a conditional write rather than an index — an
  `updateMany({ where: { id, usedAt: null } })` — call it twice in sequence against the same row and
  assert the second returns `false`. Deterministic, no race, and red the moment somebody widens the
  `where`. Written and measured: dropping `usedAt: null` from that
  `where` reddened **three of four** repository scenarios and left **all thirty-two** endpoint
  scenarios green.

  ```
   Test Files  1 failed | 1 passed (2)
        Tests  3 failed | 33 passed (36)
  ```

  That is the entire argument for the rule in one run. The endpoint suite cannot see the difference
  between one guard and two; the repository test sees nothing else.

- **Neither, because the defect is real and unfixed.** Force the interleaving instead of racing it,
  as the coupon lane did: take both reads before either write. Deterministic, and honest about its
  limit — it pins the invariant, not the call path, and will need rewriting against the guard that
  eventually lands.

**The method is the transferable part.** The lane's first explanation — a lock on the numbering
series — was wrong, and it went to the effect ledger rather than publishing an inferred mechanism.
The ledger exists for that question and answered it in one query. §4t's rule about instruments
applies to explanations too: _the confident mechanism you can already picture is the one to check
against a record._

---

## 4a-bis-2. A shared implementation is not a shared test

`POST /admin/users/{id}/impersonate` and `POST /admin/users/{id}/impersonate/readonly` are separate
registrations with separate grants, and both call one `startImpersonation`. Every rank and step-up
refusal in the existing suite was asserted against the **writing** door.

Removing `buildFreshStepUpGuard` from the read-only route turned **exactly one** test red — one
written that day. Every pre-existing test stayed green while the read-only door had no step-up wall
at all.

The guard is there, so this is not a defect. It is the shape in which a missing one **arrives
unnoticed**: a route added beside an existing one, sharing its service, inheriting none of its
tests, under the sentence _"it is only the safe visit"_.

> Coverage follows the **registration**, not the implementation. Two routes that call one function
> are two doors, and a test through one says nothing about the other.

Same family as §4z — the layer a test is pointed at is not the layer that guards — and as §4a-bis,
where a security parameter is applied by two callers of eight.

**Three related rules that bundle produced, all worth copying:**

- **A pair of doors must answer an unknown subject with the same status _and_ the same error code**,
  or the pair is an enumeration oracle.
- **The one target every operator can always name is themselves.** An equal-rank self-action is the
  refusal most likely to be missing and the easiest to reach.
- **Three sources must agree about when a session ends**: the countdown the client is given, the
  token that stops working, and the row a reviewer reads. Any two agreeing is not enough — a
  countdown outliving the token strands an operator mid-task, and a row disagreeing with the token
  misdescribes how long somebody had access.

---

## 4a-ter. A producer that delegates its idempotency to a lower layer cannot be tested at the producer

`content.published.missing_default_locale` must fire **once** per translation group. The existing
test asserts `notify` was _called with_ `dedupeKey: "missing-default-locale:<group>"`.

The producer fires on **every** publish — two calls, measured, after publish → unpublish →
publish. What makes it once is a `@unique` `dedupeKey` column on `NotificationDelivery`, where
`createDelivery` swallows the `P2002` and returns null.

> **Asserting the key was passed proves the argument, not the guarantee.** That test would stay
> green if the delivery-layer dedupe were removed tomorrow.

The scenario that means something runs the real `notify` end to end, with an ops inbox and a
channel, and counts **delivery rows**. Same family as §4z: the guard is not in the layer the test is
pointed at.

---

## 4a-quater. Assert the invariant over the rows, not the flag in the response

Three from one address-book bundle, all about what a passing test would look like if the code were
wrong.

**"Exactly one default" is a count, not a flag.** The failure this shape has is two rows both
claiming it, and the response returns the one just promoted — so the broken case looks correct. The
scenario uses **three** addresses, because with two, a handler that _swapped_ the flag rather than
clearing all of them still passes.

**"Byte-identical" is doing work.** An ownership refusal compares the whole row before and after
with `toEqual`, `updatedAt` included. That separates _refused before anything was attempted_ from
_written and then corrected_. The promote scenario also asserts the caller's own book still has
exactly one default afterwards — a handler that cleared its own defaults before discovering the
target was not its own would leave the caller with none, and they would find out at checkout.

**An invariant that holds by construction is the one worth testing.** `Order.shipTo` is a `Json?`
snapshot with no foreign key, so nothing in the delete path mentions orders. Normalising it into a
relation is a reasonable-looking refactor that would blank every order whose address was later
deleted, **and no delete-path test would notice, because there is no delete-path code to break.**
The scenario reads the order back through its endpoint as well as from the row — reading only the
row would pass for a mapper that had started joining the address table.

---

## 4y. When a comment confirms your hypothesis, read the declaration it hangs off

Not a testing rule — a **reading** rule, and it cost two readers the same wrong conclusion on the
same file within an hour of each other.

Investigating #862, both a lane and the coordinator concluded independently that
`payment.service.ts` had simply forgotten to handle guest orders. Both had read the inline comment
part-way down the function —

```
// A wrong owner is a 404 (never reveal another customer's order exists).
```

— which is about the **user** case, and both stopped there, because it confirmed what they already
believed. The function's own header, eight lines above where each had started reading, states the
policy outright:

> `A user order requires its owner; a guest order is authorised by knowledge of its (unguessable) id.`

The claim reached a critical security issue before it was corrected. It made the finding **weaker**,
not stronger: "somebody forgot a guard" is a bug an implementer closes, and "one policy was applied
uniformly across endpoints of very different consequence" is a decision only the owner can take.

> **A comment inside a function describes the branch it sits in. The contract lives in the header.**
> A comment that agrees with you is the moment to go up a level, not the moment to stop.

The same round produced the mirror of this in a sabotage: a green result is a claim about your
instrument before it is a claim about the code (§4q). Both are the same failure — treating the first
piece of confirming evidence as the answer.

---

## 4a-sexies. Coverage of a service is not coverage of its endpoint

T30.121, 2026-09-10, on `/me/memberships` (#772, #889).

`test/integration/membership-account-control.test.ts` covers **all seven** of the bundle's
acceptance criteria. It is careful, thorough, and it calls the services as functions. Underneath it,
`GET /me/memberships/{id}` and `POST /me/memberships/{id}/auto-renew` answered **500 on every
success** — both routes declare `subscriptionResponseSchema`, which is the unwrapped subscription
with seven required fields, while `readOwnSubscription` and `setAutoRenew` return
`{ subscription: … }`. The list endpoint works because `subscriptionListResponseSchema` has the
wrapper its service returns.

The auto-renew write commits before the serialiser throws. A customer turns renewal off, is told
"Something went wrong", and it worked.

This is not "cases were missed". A return value never meets a response schema, so **the layer under
test cannot produce this class of defect at all.** The most careful suite in the feature was
structurally blind to the layer where it was broken, and no amount of additional service-level
scenarios would have found it.

> **Ask which layer each guarantee lives at, and test it there.** Ownership, state transitions and
> money live in the service. Status codes, the serialised body, required fields, what is stripped
> and what leaks live at the route — reachable only through `app.inject()`.

The same round produced the mirror of this, and it is the sharper half: §4i-bis records that a PII
sabotage stayed green because Fastify drops properties the response schema does not name. So the
response schema is **load-bearing in both directions** — it is the guard that stops a leak, and it is
the thing that returns 500 when it is wrong. Both facts are invisible from below.

The coordinator did the same thing this round and should say so: `test/integration/form-admin-tenancy.test.ts`
was placed at the service level deliberately, to avoid colliding with another lane's endpoint files.
It proves the tenancy fix and it would not have caught a response-schema defect either. Avoiding a
collision is a good reason to move a file; it is not a reason to believe the file covers what an
endpoint test covers.

---

## 4a-unoctogies. A registry cannot see the idiom it recommends, and its own repairs are where that first shows

`claim-sites.test.ts` exists to make an identity-only write to a decision-bearing model declare what
serialises it. Its census matched `.update(` and `.delete(`. Every repair it caused writes through
`updateMany` with the precondition in the `where` — that is the idiom the registry's own reason
column tells you to use.

So the registry was blind to a weakened version of its own recommendation. The sabotage written to
prove otherwise — drop `state: from` from the repaired `holdItem`, leaving `updateMany({ where: { id } })` —
left the whole file **green**. The commit message had already claimed the opposite in as many words:
_"a regression that restores the identity-only write makes that clause red with the site's own name
in the message."_ It does not, unless the regression also changes `updateMany` back to `update`.

The reason is structural rather than a typo. A census is a filter over a **vocabulary**, and a
repair's whole purpose is to move the code OUT of that vocabulary. The repaired form is therefore
guaranteed to sit in the census's blind spot — not by accident, but because being outside the filter
is what "repaired" was defined to mean. The moment a registry causes repairs, the population it
cannot see is exactly the population it just created.

> **The rule:** after a registry drives a repair, run its own check against the REPAIRED shape with
> the claim weakened. If the check is green, the registry has stopped describing the code it changed.
> Widen the census to cover the repaired idiom, and measure the widening: a widening that adds rows
> has found a new population and belongs in an issue; one that adds **none** is a blind spot closing
> and costs nothing to land.

Here the widening to `updateMany|deleteMany` added **zero** rows — there is no block in `src/` with a
read-and-branch and a `Many` write whose `where` is identity-only — and after it, both sabotages fire:
the weakened `updateMany`, and the full revert to `update`.

There is a second half, about deletion. Ten rows were deleted because their sites left the census, and
deleting them is right: the site returns to `no site is undeclared`, which is a clause that can fail.
But that only re-arms the sites, not the **issues**. A row that goes AWAY is indistinguishable from a
repair, so nothing notices if the last row naming an issue quietly disappears. `REPAIRED_IN_PLACE`
answers that and nothing else — it names the issues whose repair is visible as a row and requires each
to still have one. Issues whose every site left the census are deliberately **not** in it: an entry
there could only ever be deleted, which is the vacuity the list exists to avoid.

Related: **2** on registries, **4a-quinquagies** on a guard that scans for the OLD spelling, and the
`OFF_CENSUS` note in the file itself — where a marker taken from the defect's vocabulary SURVIVED the
defect's repair. That is the same failure from the other side: there the marker outlived what it
described, here the census stopped reaching it. Both are the gap between what a check matches and what
the repair made true.

---

## 4a-octogies. Splitting the racers across doors makes the reproduction WEAKER, not stronger

#1078's invariant — the instance always has an administrator — is removable through three
functions. The scenario written to prove a one-function repair is not a repair sent **eight callers
through the three doors at once**, which looks like the strongest case in the file.

It passed against a lock deliberately keyed **per door** — three independent locks, which is exactly
the defect it existed to catch. Measured, not suspected: three distinct keys, all four concurrent
scenarios green.

The arithmetic is the lesson. Eight callers split three ways leaves **at most three** racing, each
door serialises its own, and the doors differ in latency by an order of magnitude (an erasure does
an order of magnitude more work than a demotion), so by the time the last caller of any door arrived
enough had committed. Breadth bought nothing and cost the discrimination.

> **A cross-path race is reproduced at the BOUNDARY, not by volume.** Two administrators left, two
> callers, two different doors. Both count two, both pass, and the instance is empty — unless one
> lock covers both. Eight independent rounds of that pair rather than one round of eight callers:
> repetition where it buys confidence, and the tight configuration where it buys discrimination.

Rewritten that way it fails on **round 0** under the same sabotage, while all three single-door
scenarios stay green — which is the split that says what each scenario is for.

---

## 4a-novemseptuagies. Forcing an interleaving with a DELAY is still a race; a rendezvous is not

The same invariant, through the other door, and three attempts at a reproduction:

| attempt                                                         | result                                    |
| --------------------------------------------------------------- | ----------------------------------------- |
| two concurrent revocations                                      | green                                     |
| **eight** concurrent revocations                                | green                                     |
| a 150 ms delay **in the guard's source**                        | red, every run — the defect is real       |
| that same delay moved into the test as a stall                  | **flaky: pass, fail, pass** on three runs |
| a rendezvous — the callers wait for each other inside the guard | red 3/3 before the fix, green 3/3 after   |

The natural window here is the gap between two adjacent statements. The caller does four queries
before it opens its transaction, so whether two of them are ever inside the guard together is
scheduling — and a delay only helps if they got there at all. **A stall makes the window wider; it
does not make the meeting happen.**

> **If the test decides the timing, decide it completely.** A rendezvous — everybody waits until N
> have arrived — turns "they probably overlap" into "neither proceeds until the other has arrived".

🔴 **And the rendezvous failing to complete IS the proof.** Under a lock that holds, two callers
cannot be inside the region at once, so nobody ever meets and each falls through its grace period.
The scenario costs a few hundred milliseconds per round and the cost is the assertion.

---

## 4a-octoseptuagies. A mock intercepts the export binding, not the call inside the module

The rendezvous above was first installed by mocking `countFloorHolders`, because that is the count
the guard decides from. The scenario stayed green and the wrapper looked fine.

The count that decides is the one `assertFloorSurvives` makes **inside its own module**, which
resolves locally and never crosses an export binding a mock can reach. The call a mock _does_
intercept is the caller's own `holdersBefore`, taken before the transaction opens — stalling that
widens nothing.

> **Wrap the function the CALLER imports, not the one that does the work.** Before believing a mock's
> silence, prove it ran: a counter in the wrapper, asserted non-zero, costs one line and answers a
> question that otherwise looks like "the code is fine".

The same shape sits behind every partially-applied instrument in this document: an intercept that
did not intercept reports the same green as an invariant that holds.

---

## 4a-septseptuagies. A textual registry cannot see a filter that has been given a NAME

`grant-expiry-reads` requires every read of a grant to show that it accounts for the grant's expiry,
by naming one of the helpers: `liveGrantFilter(`, `UNBOUNDED_GRANT`, and three more. It is a text
match over the enclosing function block, and that is deliberate — selecting `expiresAt` and never
looking at it is the defect a mention-based check waves through.

#1078 extracted a guard that had been written out three times and moved its `...UNBOUNDED_GRANT`
spread into a module-level `FLOOR_GRANT` const. The read was as expiry-aware as it had ever been.
The rule reported it as unfiltered, because **the token had left the block**.

Both obvious repairs are worse than the problem:

- an entry in `DELIBERATELY_UNFILTERED` — that registry is a list of REASONS, and the reason would
  be false. A false exemption is permanent and invisible.
- the token restored in a comment — the guard agreeing with a word.

What the rule needed was to resolve one level: a block is expiry-aware if it references a const
**defined in the same file** whose own definition is. Same file only, and that limit is the rule
rather than an implementation detail — a name resolved across modules is a name this scan cannot
check, and an exemption grantable from anywhere is not an exemption.

> **When a refactor turns a registry red, ask which of three things happened**: the code got worse;
> the code got better in a way the instrument cannot express; or the instrument was keyed to a
> spelling. Only the first is fixed in the code.

**The companion, from the same afternoon.** `role-lookups` pins its exemptions by `file:line`, and
**seven** of them moved — from one added import line and four inserted guards. That is the design
working: a moved read is re-examined rather than assumed. Budget for it. An edit near the top of a
file whose reads are line-pinned means re-reading every pin below it, and the re-reading is the part
that has value.

---

## 4a-sexseptuagies. A marker taken from the defect's vocabulary survives the defect's repair

A registry of defects that a scan cannot see — the read and the write in different modules — pinned
each one as a file plus a **marker string that must still be present in it**. The row could then not
quietly stop describing anything: a missing marker is a repair (delete the row) or a rename (fix the
row), and both are a decision.

The markers were chosen while reading the defect, which is the natural moment and the wrong one.

- #808's marker was `deleteMany`. The defect **was** a delete-then-insert; the repair keeps the
  `deleteMany` and takes a lock around it. The file contains the marker exactly once before the fix
  and exactly once after — measured, not assumed. The row could not have failed in either state.
- #842's marker was `isUniqueViolation`, in the one service of four that already caught the
  violation: the positive control. The repair gave the other three the same catch, and the symbol is
  now in **44** service files.

> **Pin the thing the repair will DESTROY, not the thing the defect is made of.** A marker drawn
> from the broken code is usually shared with the fixed code, because a fix is normally an addition.
> The discriminating pin is a name that exists only because the repair happened — `deleteIfPresent`,
> `keyedWrite`, `claimCouponRedemption` — or, better, the behaviour itself.

The companion is about deleting the row. When a repair lands, the registry says delete it, and that
is right — but it means the guard leaves with it. Ask what holds the repair in place afterwards. If
the answer is only the marker you are deleting, the repair has no guard at all and the row was doing
the work of a test that was never written.

---

## 4a-quinseptuagies. A scan for the OLD spelling of a thing you have just renamed matches nothing, and passes

Wave 3 W3.10 extracted two coupon gates' arithmetic into `rules/caps.ts` so that a cart and a
**claim** could not decide a cap differently. The guard written to keep that true scanned every
registered rule for the four context fields a cap is decided from:

```ts
COUNT_FIELDS.some((field) => block.body.includes(field));
```

It matched **nothing**. The same refactor had just moved those names out of `gates.ts`; both rules
now reach the counts through `countsOf(ctx)`. Green would have meant _"no rule reads a count"_ —
which is the vacuous answer the file exists to refuse — and the only thing that turned the silent
pass into a failure was the non-vacuity clause underneath it.

> **A guard written in the same commit as a refactor is written against the code you remember, not
> the code you have.** Its predicate has to name every current spelling, and the clause that catches
> you is the one asserting the population is non-empty.

The repaired predicate names both: the field names (still the naive way to add a fifth counting
rule) **and** `countsOf(`, the spelling the refactor introduced.

---

## 4a-quattuorseptuagies. Assert the constraint by PERFORMING the write, not by reading the catalogue

Two failures in one guard, in one hour, on one invariant.

**First**, the guard asserted a property the database makes impossible. W3.10's auto-cancel was
nearly added as a second `pending_payment → cancelled` transition — which would never have run,
because `transitionOrder` resolves an edge by its TARGET STATE (`options.find(c => c.toKey === …)`)
and the first match wins. The guard written for it enumerated the seeded transitions and asserted no
two shared a `(fromKey, toKey)` pair. It passed. **It also passed with a genuine duplicate injected
into the seed** — because `@@unique([fromKey, toKey])` had been in the schema all along and the
seed's `upsert` failed before the query ran. An enumeration over a set the database keeps empty by
construction: it could never fail for the reason it was written.

**Second**, the rewrite asked `pg_constraint` for a definition matching `from_key`/`to_key` and
found none — so it reported the constraint MISSING while it was working perfectly. Prisma implements
`@@unique` as a unique **INDEX**, which lives in `pg_indexes`, not as a table constraint.

> **A probe that performs the write cannot be wrong about where the rule lives.** Insert the
> duplicate and expect the refusal; then insert a near-miss and expect it to succeed, so the refusal
> is about the thing you named and not about inserting at all.

---

## 4a-terseptuagies. A repair that KEEPS its pre-check cannot be verified by a sequential test

#842's shape is a read that refuses, then a write whose own refusal is unhandled. The repair splits
in two, and so does its verifiability:

| the repair                                                      | reachable sequentially?                                       |
| --------------------------------------------------------------- | ------------------------------------------------------------- |
| the pre-check is **folded away** (conditional delete)           | yes — the existing 404 scenario now goes through the new path |
| the pre-check **stays** (it feeds the audit diff, or the write) | **no** — the read answers every sequential case               |

Three of five arms went red under sabotage. The two that did not were exactly the two whose read is
load-bearing. A scenario that deletes the row and then calls the endpoint looks like a deterministic
guard for the arm and is **testing the pre-check** — which is why removing the arm left it green.

> **If the sabotage does not go red, the scenario is exercising the part you did not change.** Ask
> which statement answers first, and whether any sequential request can reach past it.

---

## 4a-duoseptuagies. A raced reproduction that works _sometimes_ reports the defect as fixed _most_ of the time

The two arms above were then covered by an endpoint scenario firing eight edits against a delete.
Measured: breaking the arm made it fail on one run and pass on the next, because whether any request
gets past its read before the delete commits is a matter of scheduling.

The fix is not more concurrency. It is to **force the interleaving**: wrap the repository read so
that it deletes the row on its way back, which is precisely the state a real loser is in — row read,
row gone, write about to run — and is deterministic.

🔴 The wrapper delegates to the **real** read rather than fabricating a row. A hand-made return value
would let the test pass against a service that had stopped reading anything at all. And it needs a
third clause — _without the delete, the same call succeeds_ — or it also passes against a service
that refuses unconditionally.

The raced scenario is still worth keeping for the property it does assert (_every answer is one the
route documents, whatever the interleaving_). It is simply not a guard for the arm.

---

## 4a-unseptuagies. When the wrong fix and the right fix produce the same OUTPUT, measure something else

#808 needed a per-admin lock. The scenario for "two different admins are unaffected" fired ten saves
from two admins and asserted every answer was correct and neither reached the other's rows.

It passed with the lock re-keyed to a **constant** — one global lock serialising every admin on the
instance. It had to: a global lock produces exactly the same correct answers, only slower.
Correctness is not the variable that separates the fix from the over-fix.

> **Find the variable the two disagree on and assert that.** Here it is _waiting_: hold one admin's
> key open in a transaction of the test's own and require the other's save to complete while it is
> held. Elsewhere it has been the emitted SQL (a conditional update's `WHERE`), or the number of
> queries.

And it needs its counter-check in the same scenario — _the same admin's save IS still pending_ —
because "B did not wait" also passes against no lock at all.

---

## 4a-septuagies. A glob the shell does not expand matches nothing and reports success

Closing out wave 3, the suite was run in three parts to keep each under the timeout:

```bash
npx vitest run test/contract test/performance "src/**/*.test.ts"
```

→ `Test Files 5 passed (5)`. Green, and **78 co-located `src/**/*.test.ts` files never ran.** Bash
does not expand `**` without `globstar`, and the quoted pattern reached vitest as a literal path
that matched nothing. Nothing warns: a run with zero matches for one argument is a successful run.

The arithmetic is what caught it — 522 + 447 + 5 = 974 against `find` saying 1052.

> **Before trusting a partitioned run, add the parts up and compare against a count taken a
> different way.** `npx vitest run <dir>` with a real directory is safe; a glob is an argument you
> have to verify was consumed.

---

## 4a-novemsexagies. When a count keeps growing, suspect the PREDICATE

#842 reported **three** broken sites and one positive control. Reading the code added a fourth and a
fifth. A regex census over services "that pre-check and then write with no catch" returned **175** —
the entire admin write surface, because most pre-checks guard permission or validity rather than the
same fact the database enforces.

The number that turned out to mean something came from a mechanical shape instead of an intent:
`prisma.X.delete({ … })` — not `deleteMany` — throws on a vanished row, and there are **62** of
them. That is checkable, it needs no judgement about what a pre-check is _for_, and it is what the
registry now enumerates.

> **3 → 5 → 175 → 62 is a sequence about the instrument, not about the code.** A predicate that
> encodes intent will over-report; one that encodes a call shape will not. Prefer the shape, and let
> the registry carry the intent per entry.

The companion: the scenario that skipped over this defect said _"one of twelve call sites of that
shape"_. It named no members, so it could not be checked and could not be acted on — and it was low
by fifty. **A pinned count records its members, never its total.**

---

## 4a-octosexagies. A reachability check standing in for a separability claim

Lane 6, #1073, 2026-09-14 — the **third** instance of one substitution filed in a single round, all
three in the authorisation vocabulary, which is what makes it a section rather than a bug.

|           | the check that exists                                        | what it cannot see                                                                      |
| --------- | ------------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| **#1054** | every reachable grant is in the **union** of the three lists | a resource moved _between_ them — the test sees which resources, never with what rights |
| **#1061** | **some** capability expands to each permission               | two permissions that can never be held _apart_                                          |
| **#1073** | nothing at all                                               | five permissions the routes distinguish and no grant can                                |

`orders.routes.ts` gates the order desk on `order_desk.view`, `.list`, `.create`, `.edit` and
`.process`. The vocabulary contains **exactly one** capability naming that resource —
`order_desk:manage` — which covers all five. So **holding any one of the five means holding all
five**, and the routes' own comment says what that costs:

> _"Finalising is `process`, not `edit`: building an order and COMMITTING one are different acts, and
> **only the second is irreversible**."_

A clerk meant to build a draft without committing it can commit it, and abandon it.

> **Each of these answers _can this right be reached?_ in place of _can these two rights be held
> apart?_** Reachability is the question that is easy to write — enumerate, union, assert non-empty —
> which is exactly why all three were written that way.

**One check subsumes all three:** for every pair of route-level permissions the code treats as
distinct, assert that some capability set holds one **without** the other. `#1054` and `#1061` each
ask for a narrower version of it; building the narrow one three times is the waste the generalisation
avoids.

### The witness sitting next to the defect

`order_desk.payments.create` has **three** segments, so `grantCovers` can never reach it from
`order_desk.*`. That separation is real and was measured through the routes. One of six separations on
this resource is enforceable and the difference is **a single path segment** — which is both the proof
the others were meant to be real, and the reason nobody noticed they were not.

### Ask which cause hid each missing member — and whether the mechanism was even running

The lane diagnosed their own miss as a formatting problem: their pattern was
`requirePermission("order_desk`, which cannot see a call whose argument prettier wrapped onto the next
line. **The coordinator confirmed that mechanism and attributed the miss to it. Both were wrong, in
the same way, ten minutes apart.**

The 2×2 settles it — distinct `order_desk` permissions found, by pattern and by scope:

|                                                   | `orders.routes.ts` only | all of `src/routes/` |
| ------------------------------------------------- | ----------------------- | -------------------- |
| call-site pattern `requirePermission("order_desk` | 2                       | 4                    |
| string literal `"order_desk\.`                    | **5**                   | **6**                |

Wrapping is real: it costs **3** inside that one file, top-left against bottom-left. But the command
the lane actually ran at filing time **already carried the literal alternative**, so it found all five
in that file and correctly reported four two-segment permissions _for that file_. `order_desk.list`
lives in `reservations.routes.ts`. **The miss was scope, and only scope.** Formatting hid nothing from
anyone.

> **A short scan can have more than one candidate cause. Ask of each missing member which one hid
> it — individually, not of the set. Then check the mechanism was actually running in the command you
> ran.**

Two people in a row had a real mechanism, three real confirming lines, and a conclusion that was still
wrong, because neither asked whether it applied to _this_ miss. The lane's own note for it is the
sharpest: **two variables changed between filing and verifying — pattern and scope — and the gain was
credited to the one being held.** That is the confound already in this contract in another form: _two
limits set to the same number cannot be told apart by a test that trips both._

The rule the lane drew survives on its own merits, unattached to this incident: **a regex over source
is a claim about formatting unless it is anchored on the token you mean — grep the string literal, not
the call that carries it, because the literal cannot be wrapped and the call can.** It is worth 3 in
that file. It just did not cause anything here.

And the substantive one, which is not about greps at all: **a resource's permissions can be gated from
more than one route file.** The scope was chosen because the design comment explaining the separation
lives in `orders.routes.ts`, and nothing there says `reservations.routes.ts` gates two more. _The
comment explaining a separation is not reliably co-located with every use of it._

### Report the command, not the conclusion

Both corrections in this incident — a wrong count, then a wrong explanation of the wrong count —
landed only because each report **quoted the actual grep**. A peer cannot audit "I checked". It costs
one line.

### And a count that moved under its own report

The issue was filed as _four_ permissions. Re-reading the routes from the main checkout found
**five** — `order_desk.list` was missed. It widens the finding rather than changing it, and it is one
more instance of the rule two sections up: a population in a title is unverifiable by anything but a
reader, so it has to be worth a reader's time. This one was; the reader found a fifth.

---

## 4a-septsexagies. A path standing in for a resource — the teardown that checks the address

Round close, 2026-09-14 — the only near-miss of the round whose cost would have been **destructive**
rather than a wrong number.

`scripts/worktree/remove.sh <n>` tears down worktree `n`: its directory, its databases, its Redis
container. It begins:

```bash
WT_DIR="$(cd .. && pwd)/qc-wt${N}"
[ -d "$WT_DIR" ] || die "$WT_DIR does not exist"
```

At close, **two of the four live database sets had no such directory.** `qc_wt1*` belonged to a
session working in `<worktree>…` and `qc_wt2*` to one in `…-598-2-…`; both
`.env` files still pointed at `localhost:5435/qc_wt1` and `/qc_wt2`. So:

- run as `remove.sh 1` from the main checkout, it **dies** — reporting that a worktree with six live
  databases and a running container "does not exist";
- run from inside that session, it would have dropped the databases **that session was live against**,
  and its own guard could not have stopped it, because the guard checks the address.

> **The directory is an address that usually points at the resource. The databases and the container
> are the resource.** A check written against the address cannot detect that the address has moved —
> it is the same thing it is checking.

The fix is to key the teardown on the `.env` files, which name the resources, and never on a directory
listing. Restated from the round's own memory note in a stronger form: **a worktree directory's
absence is not evidence its databases are free.**

### Why this one is worth its own row

Every other instance of _an identifier is not an address_ in this contract cost a wrong number — a
sweep that read the neighbouring function, a name matched in the wrong scope, a count off a summary.
This one was pointed at `DROP DATABASE`. The pattern is the same and the blast radius is not, which is
the argument for checking what an instrument actually resolves **before** wiring it to something
irreversible, rather than after it reports a number you can sanity-check.

The teardown was done by hand from the `.env` mapping instead: 7 worktrees, 24 databases, 4
containers, 116 local and 109 remote branches — every branch verified at patch level with `git cherry`
twice, once in the sweep and once immediately before its own deletion, because a containment reading
has a lifetime. Zero branches kept, zero work lost. **`remove.sh` still carries the defect.**

---

## 4a-sexsexagies. A quoting layer you author THROUGH leaves its escapes in the artefact

Lane 2, !272, 2026-09-13 — the tenth time in one round that a branch green by its own tools turned a
gate step red on `main`, and the first with a mechanism worth naming.

The regex was written inside a **quoted heredoc**, where `'` had to be escaped for the heredoc. The
escape survived into the emitted TypeScript:

```js
/method:\s*[`"\']([A-Za-z]+)[`"\']/g     // in the file
/method:\s*[`"']([A-Za-z]+)[`"']/g       // in the author's head
```

Behaviour-identical — `\'` and `'` are the same character inside `[...]` — and `no-useless-escape` is
an **error** in this config, so the gate stopped. Every test on that tree passed: 1032 files, 13 689.

> **Authoring a file through a shell heredoc, a python string, or a generator makes the quoting of the
> writing layer part of the artefact.** You proof-read the string you meant; the file holds the string
> that survived one more level of escaping. Nothing catches it but a tool that reads the file.

This contract is itself written through heredocs, and so are most of the scripts in the round. The
discipline is to **read back what landed** — `sed -n` the emitted lines, or run the linter on the
file — rather than re-reading the heredoc, which shows you the input.

The author's own follow-up is the right shape and it is what keeps this a note rather than a rule:
they swept their three other authored files for the same leak and found **zero**, so the finding is
_one site_, not _a habit_. A mechanism is worth recording either way; a habit would have been worth a
guard.

### And the cost measurement that turns this into a decision

`#1021` has been open all round. The lane fast check is
`typecheck && <area> && _meta/` — **neither lint nor prettier**. Measured twice, by two sessions
independently:

|                                              |            |
| -------------------------------------------- | ---------- |
| `npx eslint <the branch's own files>`        | **0.57 s** |
| `npx prettier --check <the same>`            | **0.41 s** |
| `npm run lint` — `eslint . --max-warnings=0` | **45.8 s** |
| `npx prettier --check .`                     | **44.3 s** |

**The tool was available to every lane the whole time.** Nobody ran it because it is not in the list,
and the list is what people run. Scoped to the branch's own files the two missing checks cost about a
second together; scoped to `.` they cost ninety, which is why nobody ever added them.

> **When a check is omitted, measure it before concluding it was omitted for cost.** Ten failures,
> zero carelessness, and a one-second fix sitting in the repository for the whole round.

---

## 4a-quinsexagies. An instrument that disagrees with the rule it is checking is worse than none

Lane 2, #1027, 2026-09-13 — stated in a report that spent the evening stranded on a branch, and
recovered onto `main` as `8c86a89d` because a branch sweep read the commit instead of its summary.

The registry rule reads `describe(` at **any** indentation. The check written to find which files the
rule would catch grepped `^describe(` — **column zero**. So it reported that _none_ of the candidate
files had been renamed when several had, nested at indent two.

> **An instrument that disagrees with the rule it is checking is worse than no instrument, because the
> disagreement is silent exactly where the rule is doing work.**

With no instrument you know you have not checked. With one that models the rule slightly differently
you get a confident answer that is wrong **specifically about the cases the rule exists for** — the
nested ones, the indented ones, the ones somebody wrote carefully. A crude instrument fails on the easy
cases and gets noticed; this kind fails on the hard ones and does not.

It was caught only because one file behaved in a way `^describe(` could not explain. That is luck with
a good habit attached, not a method — the method is to **derive the instrument from the rule's own
predicate**, or to run both and require them to agree before believing either.

Same family as the `--check` scoped to a set nobody named (`4a-duoquinquagies`) and the window that
ends by counting characters (`4a-septquinquagies`): each is an instrument whose population differs
from the population the question is about, and in every case the difference is invisible in the answer.

---

## 4a-quattuorsexagies. Your own artefact, recalled, is still an account and not the object

Lane 2, 2026-09-13, at the end of a day spent correcting other people's artefacts.

Asked what a stranded commit contained, the lane described it **from memory of having written it**:
_"the stale count line in `docs/mr/1027-zero-claim-backfill.md` — `4114` where the real figure was
`4149`."_

The commit is **43 insertions and 19 deletions**: four corrections and a new section.

| the summary said | the commit held                                                                                                                                                                                                                                   |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| a stale count    | `4114 → 4149`, **and** 18 → 16 endpoint-shaped files, **and** "three files left this branch" → four, **and** a corrected account of the instrument mistake, **and** a new section on a tick being a visibility claim rather than a coverage claim |

The description was wrong **in the direction that would have caused the commit to be discarded**. _A
stale count in a report_ is a shrug; a merged report wrong about its count, its population, its file
list and its explanation is the thing this contract calls worse than no report at all. The summary did
the discarding in advance, and the recipient would have been acting on the summary rather than the
thing.

> **Reading the account instead of the object does not become safe when you wrote the object.** The
> account is still a different artefact, and by the time anyone asks, it is hours old and shaped by
> what you meant rather than what you committed.

The lane's own formulation, having been the instrument in the previous row's sense: _I was the
instrument that time._

### The sweep this produced, which is the transferable half

An unraised stale branch and a branch carrying a stranded commit **look identical from outside**. A
count of pointers cannot separate them; only a patch-level check can:

```bash
for b in $(git branch -r --format='%(refname:short)' | grep -E "origin/(qa|mhr)/"); do
  absent=$(git cherry origin/main "$b" | grep -c "^+")
  [ "$absent" -gt 0 ] && echo "$b → $absent absent"
done
```

`git rev-list --count` said **5** for the branch in question; `git cherry` said **4 in main, 1
genuinely absent** — the other four being content-identical pre-rebase copies. Both numbers are honest
and they answer different questions: _how many commits_ versus _how many changes_. Run it over the
whole space rather than over the list somebody reported, which is the difference between clearing the
reported items and clearing the class. 106 branches, one stranded change.

---

## 4a-duosexagies. A non-vacuity floor over a union does not protect the members

Lane 2, #1070, 2026-09-13 — the generalisation of a defect the coordinator wrote and only found by
breaking it.

The rule "every key the code asks for is registered" feeds **one** set from **three** extractors:
`messageKey:`, `resolveMessage(`, and `t(`. Its first draft guarded that set the usual way:

```ts
expect(demanded.size).toBeGreaterThan(500); // the floor
```

That floor is satisfied by any two of the three. Blind one extractor — a regex that stops matching
because a call shape moved — and the population quietly loses a third of the demand while the floor
stays green and **the rule itself goes green too**, because it has less to check.

The sabotage made it visible: one form blinded, `names no key the catalogue does not register` **passed**,
and only a per-form assertion failed.

```ts
expect(demanded.has("auth.you_do_not_have_permission_to")).toBe(true); // messageKey:
expect(demanded.has("validation.invalid")).toBe(true); // resolveMessage(
expect(demanded.has("invoice.pdf.buyer")).toBe(true); // t(
```

> **One control per contributing source, or the floor is measuring the survivors.**

The lane's phrasing of why this is not obvious: _a three-form extractor with one non-vacuity floor
looks complete on the page._ Re-reading the file cannot find it — the floor was written **as** the
guard, by somebody who believed it was one. Only breaking a member and watching which assertion
fails separates a floor from a control.

### The line this draws through the whole section

A great many derived checks in this repository aggregate several sources into one population and then
guard the population. Every one of them has this hole. The question to ask of a non-vacuity assertion
is not _"is the number big enough?"_ but **"which contributing source could go to zero without moving
this number?"**

---

## 4a-terquinsexagies. Count-free is the floor; checkable is what to reach for

Lane 2, `cross-cutting.ts`, 2026-09-13 — a refinement to the pinned-count rule, offered by the person
who had just been corrected by it.

The rule so far has been _drop the number, complete the enumeration_. Applied to a header sentence it
produced:

> `role-guards.test.ts` is the guards on the grant path, each written as a deliberate attempt.

That is count-free and it cannot rot. It also **cannot be confirmed** — it is a description, and a
reader has no way to check it against the file. Compare:

> `role-guards.test.ts` is one `describe` per guard on the grant path.

That states a **structural relationship the file either has or does not**, checkable by one `grep`.

> **A prose claim that cannot rot is the floor. A prose claim a reader can falsify in one command is
> the thing worth writing.** Removing the number stops the sentence lying; making it structural is what
> makes it worth a reader's time.

And the companion, which stopped a sweep going too far: the same file's line 247 reads _"the read-time
check is the security and the sweep is housekeeping, and **the two** are asserted as the different
claims they are."_ That is an **anaphoric reference** to the two things named in the same sentence, not
a pinned count. A mechanical pass deleting every number word would have broken it.

**Two of the three numbers in that header survived the check as well** — "drives four verbs" and "all
five" are both correct. The rule is not _prose counts are always wrong_; it is that a prose count is
unverifiable by anything except a reader, so it has to be worth a reader's time.

---

## 4a-unsexagies. Build the diagnostic that survives being wrong, before testing the hypotheses

Lane 2 on #761, 2026-09-13 — an unasked-for comment on an issue nobody had picked up.

`#761` records that the full gate failed twice with tests that pass in isolation, and **neither cause
was found**. It names a most-likely cause and a cheapest-first check:

> Start by asking whether `test/setup/per-worker-env.ts` gives each worker its own Redis index — that
> is the cheapest thing to check and the most likely answer.

It did, and it had for **nineteen days** before the failures. `per-worker-env.ts:46` sets
`REDIS_URL = workerRedisUrl(redisUrl, slot)` **above** the `isSharded()` branch, so every worker is
isolated whether the run is sharded or not — read at the _failing_ commit rather than inferred from
today's file, which is the only reading that means anything about a past failure. The cross-checkout
variant dies to a second mechanism the issue never mentions: each checkout has its own Redis **port**
(`6385`, `6391`, `6392`, `6393`, `6395`), not an index block.

So the issue's own starting point was already false when it was written, and the two hypotheses it puts
first are gone.

### The rule, which is about order rather than about Redis

That issue's third criterion is _record which worker slot ran a failing file_. **It is independent of
which hypothesis wins.** Every cause named in the issue could be wrong and AC3 would still be the right
thing to have built.

> **A diagnostic that survives being wrong about the cause is the only work in an investigation that
> cannot be wasted. Build it first.**

The natural order is the opposite — test the likely causes, and instrument only after the third
occurrence proves nobody can tell. That order pays twice: once for the occurrences that went
unattributed, and once for the hypotheses that were tested without the instrument that would have
settled them.

The same shape appears wherever a fix and its evidence compete for who goes first. It is the positive
control argument (`4a-terquinquagies`) pointed at a whole investigation instead of a single test:
**decide what would tell you the answer before deciding what you think the answer is.**

---

## 4a-sexagies. A declaration vouches for a population the file only keeps a copy of

Lane 2, the eighteen-file cross-cutting audit, 2026-09-13 — sixteen clean, two not, and the two share
one shape.

A file's registry entry states a claim: _"the claim is the SPLIT — that reading an order and refunding
one are no longer the same grant."_ The file then holds a **retyped copy** of the population that claim
is about. Nothing joins the copy to the product, and the declaration goes on vouching for it while it
rots.

| file                             | its population                                                                          | outcome |
| -------------------------------- | --------------------------------------------------------------------------------------- | ------- |
| `capability-flags.test.ts`       | read from the product                                                                   | fine    |
| `remark-mentions.test.ts`        | iterates `REMARKABLE` from `src/`, and `targets()` fails loudly if a fifth type appears | fine    |
| `impersonation-denylist.test.ts` | eight routes retyped; **four driven**                                                   | rotted  |
| `orders-permissions.test.ts`     | the split retyped; negative actor holds an unrelated capability                         | rotted  |

> **A registry read from `src/` at test time survives. A list retyped into the test rots, and the
> declaration keeps vouching for it.** "Derived or copied" is the question to ask of every claim about
> a set.

`orders-permissions` is the cleanest statement of the consequence anybody produced this round:
**delete the split from the product and every test in the file still passes.** The surface really is
split; the test's negative actor holds `media:manage`, so it proves the gate and never the split.

### The half a rule cannot reach

The same audit's author found two of their **own** registry reasons carrying counts the files do not
support — and one was untrue the day it was written: _"the four guards on the grant path"_, while the
file has five, guard 5 having landed eighteen days earlier. The file was described from its original
commit title rather than from the file.

The registry's rules check that a declaration still has a subject, that the subject names no endpoint,
and that the reason is long enough. **Nothing can check that prose is still true.** A count in prose is
a pinned count with neither a guard nor a generator — strictly worse than a count in a header, which at
least sits next to the thing it counts.

> The repair is **drop the number and complete the enumeration**, never renumber. A list can be
> checked against the file by the next reader; a number cannot be checked against anything.

---

## 4a-novemquinquagies. An instrument too weak to judge can still witness, if its failure mode is silence

Lane 2, #1055, 2026-09-13 — and it resolves an apparent contradiction rather than creating one.

`#1055`'s whole finding is that a scan extracting HTTP methods from a test file is unreliable: helper
indirection hides the method, so the scan **under**-observes. The issue tells the next person not to
build that scan. The lane then built it — deliberately, in one direction only:

> every method literal observable in a file must appear in its declared `methods`.

Under-observation produces **no complaint**. The instrument can nag and it cannot lie. Used the other
way round — _every declared method must be observable_ — the same weakness would produce confident
false accusations against files that use a helper.

> **Point a weak instrument where its error is silence, and it becomes a witness. Point it where its
> error is noise, and it becomes a liar.** The prohibition in the issue is on using it to make claims,
> not on using it at all — and the file has to say so, or the next reader files the contradiction as a
> defect.

The companion finding from the same measurement: declaring `methods:` on all eighteen files turns
**exactly one** red, and it is a false positive. `auth/impersonation-session.test.ts` drives one write,
`POST /auth/refresh`, **asserted to be refused**. A refused write is the third value again — the same
shape as `#1066`'s query-shaped write, arriving by an independent route in the same round. Two routes
to the same missing value is the argument for a registry rather than for widening the marker.

---

## 4a-octoquinquagies. A parity check between two copies cannot see what is missing from both

Lane 2, #1070, 2026-09-13 — found while auditing a file that already had a guard, which is why it had
lasted.

`test/unit/message-catalog.test.ts` carries `describe("catalog parity (en ⇄ fa)")`. It builds
`new Set(catalogKeys("en"))` and `new Set(catalogKeys("fa"))` and asserts neither direction has an
orphan. It is a good test and it is green.

Four keys are thrown on live paths and registered in **neither** catalogue — `authz.forbidden`,
`content_type.not_found`, `error.forbidden`, `order.transition_not_allowed`. A key absent from both
sides satisfies a parity test **perfectly**. `resolveMessage` falls through to the class default, so
the caller gets "Not found." instead of the specific message, **in English, in every locale**.

> **The guard is not incomplete here — it is structurally incapable.** Its reference set is the
> sibling copy. Nothing in it is derived from the thing that _asks_ for the keys.

**Compare against the demand, not against the other supply.** Two mirrors agree about everything
except what neither reflects.

### Why a guarded area is a worse place to look than an unguarded one

Nobody re-examined this, because the area visibly had a parity test. The existence of a guard is read
as coverage of the area rather than coverage of one relation inside it — so a defect in the relation
the guard does not model is _safer_ from discovery than one in an area with no guard at all. Ask what
relation a guard models before crediting it with the area.

### The count came apart three ways, and the finding did not

| instrument                                                     | answer   |
| -------------------------------------------------------------- | -------- |
| the lane's report                                              | 1829     |
| a coordinator grep for `^\s*"key":` under `src/i18n/messages/` | **1795** |
| `catalogKeys()` — what `resolveMessage` reads                  | **1832** |

The grep was low by 37, the report by 3, and neither error touched the finding — because the finding
was never a count. It is _"these four named keys are asked for by `src/` and registered in neither
catalogue,"_ and named members can be checked one at a time.

> **A finding phrased as a population is falsified by a miscount. A finding phrased as named members
> is not.** Pin members; derive the number if anyone needs it, from the loader rather than from a
> scan.

---

## 4a-septquinquinquagies. It is not enough for the anchor to be unique — the extent has to be asserted

Lane 2, !271, 2026-09-13, found during a sabotage rather than during the work.

To break one entry in a fixture, the lane sliced from a unique anchor to the next `",`. Prettier had
rewritten that entry's final segment to single quotes, so the slice ran past the intended end and
deleted the **following** entry too. Two rules fired. It was nearly written up as one rule catching
one break — a sabotage report that would have been wrong about which guard was load-bearing.

Redone with the end taken from the next key line, plus an assertion that the slice covers **exactly
one key**.

> The anchor discipline in this contract says _assert the anchor is unique before replacing_. That is
> half of it. A unique start with an unasserted end is still an arbitrary extent.

This is `4a-septquinquagies`'s defect arriving through a different door: that one ended a window by
**distance**, this one by a **delimiter**, and both attributed a neighbour's bytes to the thing being
edited. The delimiter case has an extra tooth — **the formatter chose the delimiter the parser was
keyed on.** Quote style is not content, so nothing warns you when it moves, and `prettier --write` is
run on everything by policy.

---

## 4a-septquinquagies. A window that ends by counting characters ends somewhere arbitrary

Two sessions, two instruments, one evening, 2026-09-13 — and one of them was the coordinator's.

**Instance one.** A pass counting write endpoints with no database row extracted each route's handler
by taking the last identifier before a `);` **inside a window running to the next `fastify.`**. Every
route was paired with its _neighbour's_ handler; `POST /admin/collections/` came back as
`getCollectionById`. The first report said **83**. Every row was wrong. The sequence that followed —
83 → 0 → 17 → 20 → 12 — had four confidently producible wrong numbers in it.

**Instance two.** The #1053 sweep read each repository resolver's body through a **fixed 900-character
window** from the end of its argument list. `findEntryById`'s body is **751 characters**, so the window
overran by ~149 and read the next declaration:

```ts
export function findEntryInOrganization(
  id: string,
  access: { organizationId?: string; orgScope?: OrgScope; viewer?: Viewer } = {},
```

`organizationId` at offset 818, `orgScope` at 843 — both inside the window, **neither inside the
function**. Re-run with a balance scan to the function's own closing brace: **22 unscoped, not 15**,
and **8 of the 14 classified as scoped were false positives.**

> **A window terminated by distance, or by the next landmark, attributes a neighbour's property to the
> thing being measured.** Balance-scan to the construct's own terminator, or accept that every
> measurement taken in a file's dense regions is a coin toss.

### The detail that makes instance two worth keeping

**The function that made `findEntryById` look safe is the org-scoped version of itself.** The sweep was
fooled by the existence of the correct alternative sitting next to the defect — which is the thesis of
the issue it was measuring, reproduced inside the instrument that found it. An instrument built to
detect a pattern is written by somebody thinking about that pattern, in files where that pattern is
dense.

### The rule that catches it without knowing the mechanism

> **A list is not a measurement until something outside the instrument has confirmed a row of it — and
> the confirmation has to be chosen BEFORE you see the list, or you will pick the rows that look
> right.**

#1053 was published as fifteen with a stated floor and **no outside confirmation of any single row**.
The floor was honest and it was low by seven. What corrected it was another session picking a row to
verify and finding a counter-example — the confirmation step, done by somebody else, after the fact.

And the smaller companion, from the same session, in the same message as the lesson: a prettier count
reported as 20 when it was 19, because `prettier --check` prints its **summary line** — _"Code style
issues found in 19 files"_ — with the same `[warn]` prefix the filenames carry, so `wc -l` counted
nineteen filenames plus the sentence saying there were nineteen. **The artefact counted itself.**

> **The same failure, smaller, in the paragraph next to the lesson.** Nobody is outside this. The habit
> has to be mechanical, because attention demonstrably does not transfer across a paragraph break.

---

## 4a-sexquinquagies. Capture `$?` on the very next token — the pipe was never the abstraction

A second face of `4a-duoquadragies`'s wrapper rule, and the reason that rule kept being obeyed and
still kept failing. Three instances in one lane, 2026-09-13, and they were **three different
commands**:

|                          | what reported                                                        |
| ------------------------ | -------------------------------------------------------------------- |
| `cmd \| tail`            | `tail`'s status                                                      |
| `cmd \| grep`            | `grep`'s status                                                      |
| `cmd > log 2>&1; grep …` | the **harness** reported the last stage — and that one is not a pipe |

So "avoid pipes" is the wrong abstraction: a lint rule over shell snippets would have missed the third.
The rule is about **distance between the command and the reading of its status**, not about `|`.

And the coordinator's own broadcast fix was worse than the disease in a different way —

```bash
npx vitest run test/endpoint/admin 2>&1 | grep -E 'Test Files|Tests '
```

— because even with `set -o pipefail` and `${PIPESTATUS[0]}` giving the correct status, **a red run
yields two summary lines and no failing test names.** That is the `/tmp` log collision's property
arriving through a different door: _its failure leaves no artefact._ It was broadcast to five lanes
before anyone noticed, and the lane that noticed sent back the replacement.

The line that has nothing left to get wrong:

```bash
npx vitest run <area> > "$LOG" 2>&1; A=$?; echo "EXIT=$A"; grep -E 'Test Files|Tests ' "$LOG"
```

`$?` is captured into a variable **on the very next token**, so no later stage can clobber it, and the
full log survives for the failing names. If you want the summary live, `| tee "$LOG"` with
`${PIPESTATUS[0]}` does both.

> **A rule that is written down and still catches people three times is a rule that needs to be a line
> you copy, not a sentence you remember.**

---

## 4a-quinquinquagies. Verify the cleanup happened; do not trust the mechanism that does it

A long sabotage run carried `trap ... EXIT INT TERM` so that a kill could not leave the tree
sabotaged. The author then ran `git status --short src/` and confirmed it reported **zero** — rather
than trusting that the trap had fired.

> **A cleanup mechanism is a claim until something outside it confirms the cleanup happened.**

Same family as everything else in this section: the instrument that reports success is not evidence of
success. It costs one command, and the failure it guards against — a sabotage left in the tree, then
committed — is the most expensive mistake available in this workflow. Section `4` covers what the
restore itself eats; this covers the case where the restore never ran.

### The companion, for merges

**A push that lands after a merge is invisible**, because the merge request that would have shown it is
closed. Checking the head harder beforehand cannot catch it. Only asking, afterwards, whether the
branch is fully inside main:

```bash
git merge-base --is-ancestor origin/<branch> origin/main || git log --oneline origin/main..origin/<branch>
```

A sweep of all 94 `qa/*` branches found **two** stranded commits this way — one carrying five scenarios
for a `critical` issue, one carrying a **correction** to a report whose wrong version was live on main.
The second is the worse kind: _a wrong explanation in a report is more expensive than a missing one,
because it answers the question, so nobody asks it again._

---

## 4a-quattuorquinquagies. "This branch is not merged yet" is a measurement, not a property

Lane 5, !270, 2026-09-13 — and it is the second time in one round that an ancestor check outlived
its own truth.

The lane force-pushed a one-line wording improvement onto its MR branch. The MR merged while the
edit was in flight. So `d95ee0a1` was never merged, `d60fc2ec` was, and for several minutes the
remote branch was **ahead of what had landed while presenting itself as the MR's content**. No
damage — the description carried the sharper wording, the lane reset the branch back to the merged
commit, and `HEAD` is an ancestor of `main` again.

The lane had the rule and applied it to the wrong operation:

> I applied it to rebasing and not to amending. Amending is just as destructive a write as
> rebasing.

**The rule in its wider form: re-check merge state immediately before any push that rewrites
history — not only before a rebase.** `git merge-base --is-ancestor HEAD origin/main` is a reading
taken at an instant, and the window between the reading and the push is exactly the window a
coordinator merges in. A lane that reads "unmerged" and then spends two minutes composing a commit
message has a two-minute-old fact.

Three members of this shape landed in one night, which is why it is a section and not a footnote:

| recorded as a property                         | falsified by                                    |
| ---------------------------------------------- | ----------------------------------------------- |
| "the gate is green on this tree"               | three MRs merged since the run started          |
| "these 39 endpoints have no scenario document" | a generator run between the scan and the report |
| "this branch is not merged yet"                | an ordinary merge, during an ordinary amend     |

The cheap discriminator is not a better check. It is **narrowing the gap between the check and the
act it authorises** until nothing can fit in it — read, then push, with no composition in between.

---

## 4a-terquinquagies. An after-fix acceptance test can pass because the defect failed to reproduce

Lane 5, #1003, 2026-09-13 — found while retracting a false positive, which is where the good ones
usually are.

`test/endpoint/admin/imports.test.ts:781` holds a written-out, skipped acceptance test for the
two-simultaneous-applies defect: fire two applies with `Promise.all`, assert the sorted statuses are
`[200, 400]` and `redirect.count()` is 1. The test is correct and it is right to be exact rather
than widened — once the nonce is a conditional write taken _before_ the apply, exactly one request
matches the claim and no interleaving produces two winners.

**The trap is in the confirmation, not in the test.** A _serialised_ pair produces `[200, 400]`
against the **unfixed** code too: the first request applies and spends the nonce afterwards, the
second finds `previewTokenHash` already null and is refused for the entirely ordinary reason. Both
the fixed code and a failure-to-race give the same green.

So the ritual — apply the fix, unskip, watch it pass, close the issue — cannot distinguish _the
defect is fixed_ from _the defect did not reproduce on this machine tonight_. And the second is the
more likely of the two: a faster box, a colder connection pool, a different `TEST_WORKERS`, and the
two `app.inject` calls serialise on their own.

**Before trusting an after-fix acceptance test, confirm the defect still reproduces at the racer
count you are testing at, in the environment you are confirming in.** The reproduction recorded on
the day the issue was filed is evidence about that machine, then. It is not the positive control for
tonight's run — and see `#1018`'s racer-count table for what the same number does at n = 2 and n = 8.

The general form, which this round hit three separate ways: **a passing state that the broken code
can also produce is not a measurement of the fix.** It is the same defect as the sweep whose control
removed nothing (`glab` sat in the directory the "empty" `PATH` still contained) and the absence
claim asserted with no positive case beside it. The question to ask out loud is not "did it pass?"
but **"what else, other than the fix, would have made it pass?"**

---

## 4a-duoquinquagies. A scoped `--check` answers accurately about a set you did not name

Lane 4, #646, 2026-09-13 — the eighth formatting wave, and the first with a **false green** rather than
no check at all.

The lane's fast-check report read:

> `npx prettier --check` **on both touched test files** — pass

True. The bundle touched **ten** files. Two were checked, and those two passed. The eight that failed
were seven scenario documents and the lane's own merge-request body — none of which a test-file check
opens.

> **A scoped `--check` that reports "pass" is the _scope_ failure from the instrument table: it answers
> accurately about a set you did not name, and the answer is read as being about the set you meant.**

This is more expensive than the six waves before it, which ran no formatting check at all. **An absent
check produces no confidence; a correct answer to the wrong question produces confidence that is
wrong.** The green retired the suspicion that would otherwise have made somebody look.

**The rule: never pass paths to `--check`.** Paths belong to `--write`, where you are repairing a set you
have already identified. They are wrong for `--check`, whose entire purpose is to discover a set you do
not yet know. `npx prettier --check .` — with the dot.

### And the other half, which is about _when_, not _what_

Lane 2, the same evening, on the same five files: a branch can pass every part of the fast check and
publish a red main — **and it can also inherit a red main and pass.** Three sessions independently
reconstructed the same attribution from `origin/main` after the fact, because each ran the check once,
at the end.

> **A check run only at the end cannot attribute.**

Run it at the **start** of the bundle as well. Whatever is dirty at the start is inherited; whatever is
new at the end is yours. That is subtraction instead of detective work, and it is the premise pin from
the instrument table applied to formatting. None of the earlier waves forced it into view because every
one of them happened to be attributable by luck.

Two attribution instruments, in increasing strength, both usable from inside a branch:

1. `git diff --name-only origin/main...HEAD` does not list the file — the branch cannot be responsible
   for a file it does not touch, so the content in this tree _is_ origin's. Not vulnerable to "did I
   stash something".
2. Extract the files from `origin/main` into a scratch tree with the repo's config and **no part of the
   branch present** — they fail in the _absence_ of the branch entirely, not merely without its edits.

---

## 4a-unquinquagies. Three layers, and the schema is the strongest rather than the last

Lane 4, #646, 2026-09-13. **This corrects what the coordinator had been telling every lane all round.**

The standing advice was: the response schema is the outer layer, and mapper-level sabotage is a no-op
because `fast-json-stringify` **strips** undeclared properties. True, and not the whole mechanism.

The operator-list sabotage widened the query's `select` to `email`, `firstName`, `lastName` — the PII
scenario stayed **green**. Widening the mapper to pass whole rows through as well **also** stayed green.
The response schema types the array as `items: { type: "string" }`, so the serialiser does not strip the
objects, it **coerces** them: the body comes back as `{"userIds":["[object Object]"]}`.

> **With a typed scalar the schema holds even when both layers beneath it are wrong. It is the strongest
> of the three layers, not the last of them.**

### Why that does not collapse into "only the schema matters"

> **A widened `select` puts an address into process memory, a query log, and the text of any nearby
> error. The schema defends the reader; the `select` defends the address. They fail independently.**

A sabotage at the mapper or the query is invisible to _any_ assertion written over the response body,
because no response can show what never reached it. So a green PII scenario is evidence about the
schema, and evidence about nothing else — and the leak it cannot see is the one that reaches a log
rather than a client.

### The triage rule, from three consecutive bundles

> **When a sabotage leaves a guard green, the next move is never to weaken the test — it is to break the
> next layer out and find out which one is actually holding.**

Pair it with §4a-quinquadragies and the triage is complete. A surviving sabotage means one of three
things, and weakening the assertion answers none of them:

1. an **outer layer** is holding — find it and sabotage that instead;
2. the branch you broke is **unreachable** — a predecessor closed the gap and the test points at dead code;
3. the assertion really is too loose — which is the _last_ hypothesis to reach, not the first.

---

## 4a-quinquagies. A registry's exemptions are assertions with a shelf life

Lanes 4 and 5, #1051 · #1052 · #1053, 2026-09-13. Three fail-closed registries, all green, all wrong.

> **A fail-closed registry's exemptions are assertions with a shelf life, and nothing in the registry
> measures whether they are still true.**

**The exemption whose predicate is about callers.** `organization-scope-reads.test.ts` exempts
`findOrderById` by name: _"eleven callers including checkout, the Stripe webhook and the workflow engine
— all of which act as the system or as the buyer, never as an organisation."_ True the day it was
written. It now has **35 call sites across 20 files**, six of them operator paths acting _as an
organisation_. The map is keyed `file → function`, and its own comment says a rename or a move re-opens
the question. **A new caller is neither.** It did not rot through neglect; it rotted through the
codebase doing what codebases do, and the registry has no surface on which that shows.

**The rule satisfied by the wrong thing.** `organization-scope-parent-reads.test.ts` passes
`listOrderReopens` under form 2a — "addressed through the parent's foreign key" — because the query says
`where: { orderId }`. The rule working **exactly as specified**. And: **addressing a row by its parent's
foreign key proves nothing about whether the parent was authorised.** That `orderId` came straight from
the URL. No staleness to blame here — the rule was wrong the day it was written and reads as obviously
right.

**The exemption that was never true.** `scoped-tables.ts` classifies `LabelAssignment` as **global**
_because_ "every write reaches it through the owner, whose own capability check runs first". The write
reaches the owner's **TYPE**, via `assertResourceAllowed`. It never reads the owner — so an assignment
can be written against an owner id that does not exist, and against another organisation's record.

> **The justification for removing the organisation column documents a guard that was never written** —
> and the `Remark` entry beside it, in the same registry, describes a mechanism that _does_ exist. The
> shape was copied from a neighbour where it held. **An exemption justified by a guard nobody wrote is
> indistinguishable by reading from one where the guard is real.**

### What the three share, and the remedy

All three registries are fail-closed. All three are green. **Their green is evidence about their own
internal consistency and nothing else** — because each records a _claim about the world_ that the
registry cannot re-derive: an exemption about callers, a predicate that mistakes addressing for
authorisation, a guard asserted to exist.

So: **an exemption needs a predicate the test can evaluate, not a sentence a reviewer can nod at.** For
`LabelAssignment`, _"does the write path read the owner row"_ is executable; _"the capability check runs
first"_ is not. Where a claim genuinely cannot be made executable, it must at least be **re-asked on a
schedule**, because the alternative is what happened here: three registries reporting green across a
cross-tenant read, a cross-tenant write, and a cross-tenant state change.

**And strengthen the registry with the repair, never after it.** A fix that lands while the registry
still reports green on the old reasoning teaches the next reader that the registry covers this.

---

## 4a-novemquadragies. A clean merge is not evidence about a generated file

Lane 7, 2026-09-13, and it has two halves — the collision, and the reason you cannot see it.

### The collision: no side is wrong, and the result is

Each lane runs `gen:inventory` against a tree containing **only its own** scenario documents. Its
committed `INVENTORY.md` has its rows filled and every other lane's rows blank or stale. Git merges the
text without conflict, and the union of rows looks right.

> **The merged file is not what the generator produces from the merged sources. Nobody's branch is
> wrong; the merge result is.** And a diff cannot show it, because both sides are textually plausible.

Every existing generated-artifact row in this contract is about a **stale** artifact — one side is out
of date and the newer side wins. This one has **no wrong side**: every branch's artifact is exactly what
the generator emitted from the inputs that branch could see, and the result is a file no generator would
ever produce.

### The half that decides the remedy

Reproduced live during a rebase, in the coordinator's own tree, within the hour: `INVENTORY.md`
**conflicted**, while `endpoints.graph.yaml` and `.mmd` **auto-merged cleanly while being just as
wrong** — they carried a generation against the old base.

> **A clean merge is not evidence about a generated file. The detector cannot be "did git complain".**

One generator run, three artifacts, identical staleness — and which of them announces itself comes down
to incidental line overlap. **The conflict was the lucky half; the silent half is the one that ships.**

So the resolution is forced, and it is not a judgement call: **discard both sides, take the base's copy,
re-run the generator on the merged tree** — whether or not git raised a conflict. It is the round-8
"never keep both sides" rule with a different reason attached: not that keeping both corrupts the text,
but that **neither side is authoritative about a merged tree**. Never resolve a generated file by
reading it.

### And why it costs more than one red step

`gen:inventory:check` is `chained: true` and `&&`-joined at `scripts/gate/definition.ts:36`. Its failure
means `gen:bundles:check` and `gen:collection:check` **never execute** — two checks removed from the
gate, and they look like they were not _reached_ rather than not _run_.

Corollary for the fast check, and it cuts the other way from §4a-duoquinquagies: `gen:inventory:check`
must **not** be added to a lane's routine. It legitimately fails on a healthy branch until the lane
regenerates, so it means something only on main. **A check expected to fail on a healthy branch is worse
than absent in a per-branch routine: the correct response to its red is to disregard it, and a routine
that teaches people to disregard a red has spent the thing it was bought with.** The generated-artifact
group is a coordinator-side, per-batch obligation and cannot be pushed down.

---

## 4a-octoquadragies. A test that calls the function proves the function, not the caller

Lane 6, #568, 2026-09-13. No defect — the code is correct. The finding is what the suite would _not_
have caught.

`paidCents` is derived. Replace the handler's call to `recomputePaidCents(orderId)` with
`existing.paidCents + input.amountCents` and a direct write — a handler that **increments** the column
instead of deriving it — and:

|                                           | under the sabotage      |
| ----------------------------------------- | ----------------------- |
| `test/integration/order-payments.test.ts` | **23 passed, 0 failed** |
| the new endpoint scenario                 | red                     |

Its `AC2/AC10 — paidCents is DERIVED` test writes a wrong number into the column and then calls
`recomputePaidCents(orderId)` **itself**. The reconciliation test stays green too: it calls
`reconcilePaidCents()` directly and **manufactures its own drift**.

So a `paidCents` that silently drifts on every path other than this one ships with the whole M39 payment
suite green — **and the test written to catch exactly that becomes the second casualty rather than the
alarm.**

> **A test that calls the function proves the function, not the caller.**

What makes this a distinct row: **nothing about the test looks wrong.** It is a correct test of a real
property, pointed one layer away from the thing that has to hold. Every other row in this section has a
tell — a weak matcher, a fixture that cannot discriminate, an empty enumeration, a negative assertion.
This one has none, and a reviewer reading the diff sees a property asserted and a handler that maintains
it.

The only instrument that separates them is **sabotaging the caller** and noticing the test never called
it. Which is the general form: for a property maintained by a helper, the assertion has to travel the
path the production code travels, or it is a unit test of the helper wearing an integration test's name.

---

## 4a-septquadragies. "Not 403" is not "works", and the corpus check cannot see the difference

Lane 5, #1028 and #1042, 2026-09-13. **Two criticals passed through one good test.**

`test/integration/permission-gate-reachability.test.ts` is not a weak test. It was written for #691. It
covers **exactly** the two route files that carried both defects. It derives its corpus from those files'
own `requirePermission` calls, so it cannot drift behind the routes. It drives every endpoint **both
ways**. Its header states the principle precisely:

> _"a one-sided test cannot tell a working gate from a sealed one."_

It reported green through both.

The reason is one sentence further down, and it is honest about itself:

> _"The passing side is asserted as **not 403**, not as 200. Half of these endpoints answer 404 or 422 for
> a record the fixture never created, and insisting on 200 would mean building nine unrelated fixtures to
> learn one thing."_

- **#1028** — its row is `POST /admin/claims/nope/transition`. `transitionClaim` looks the claim up
  **before** it checks capability, so `nope` returns **404**. Not 403. The second gate, which refuses
  every operator, is never reached.
- **#1042** — four endpoints answer **500** on every success. Not 403 either.

> **A gate test whose passing side is asserted as "not 403" says nothing about whether the endpoint
> works.** On a route file with no other endpoint-level test it is the only thing between a broken
> surface and a green suite — and it reports green for a surface that refuses everybody and for one that
> crashes on every success, alike.

### The part that generalises beyond permissions

The weakening that made the file **cheap to write** — assert a negative so a missing record suffices,
instead of building nine fixtures — is precisely the weakening that let both defects through. That is not
a coincidence to note; it is the normal relationship. _The corner you cut to avoid fixtures is the corner
where the fixtures were doing the discriminating._

And it is **invisible from inside the file**. Every row is green. The corpus check _proves the corpus is
complete_. Both facts are true, and neither is evidence for the thing a reader takes from them.

> **A completeness check over the corpus and a discrimination check over the assertion are different
> questions, and passing the first is routinely read as evidence about the second.**

A file can prove it looks at every endpoint while proving nothing about whether looking tells it
anything. When a suite's only coverage of a surface is a negative assertion, the surface is untested for
every failure that is not the one negated — and the enumeration's completeness is what makes that
invisible, because completeness is the thing people check.

**The remedy is not "always assert 200."** Sometimes nine fixtures genuinely are not worth it. The
remedy is that a negative assertion must **record what it cannot see** — here, that a non-403 response
of any kind passes, so this file is not evidence that any endpoint in its corpus works — and a route file
whose only endpoint-level test is this one owes a real one. #1028 and #1042 are both on route files where
nothing else looked.

---

## 4a-sexquadragies. A partial sabotage of a conjunctive rule answers on the wrong half

Lane 5, #771, 2026-09-13.

The `PATCH` merges a whole row: `quotaAmount` **and** `quotaUnit` are validated together. Breaking only
the `quotaAmount` half reddened **nothing** — the request was still refused, for the untouched
`quotaUnit` half, and the assertion _"the refused fields contain `quotaAmount`"_ **passed on the wrong
half**.

Nulling **both** columns is the sabotage that represents the defect, and it reddens that scenario alone.

The trap is in the reading, not the result. A surviving sabotage says _this test does not cover the
merge_ — and here the truth is the exact inverse: the test covers it, and the sabotage failed to
describe it.

> **For a conjunctive rule, a sabotage must break every conjunct, or the surviving conjunct answers for
> the broken one — and the green you get back is about the survivor, not about your change.**

This belongs beside the `/tmp` log collision and the vitest substring filter as a third member of the
same family: **an instrument that succeeds while measuring something other than what you named.** It is
the _proxy_ row of the instrument table (§4a-unquadragies) in its most compact form — the quantity
measured is "is the request refused", the quantity named is "is it refused _for this reason_", and a
conjunctive rule makes the two come apart on exactly the input you chose.

### And the fifth paired-guard instance, with the distinction the first four missed

Adding `priceCents` to the plan mapper alone leaves the AC5 leak assertion green: the response schema
declares a closed set and `fast-json-stringify` serialises only from it. **The assertion is evidence
about the pair, not about the mapper.**

But this one bites where it can. Because the assertion is written **over the serialised body** rather
than over a key list, a price leaked through `quotaUnit` — a field the schema _does_ declare — reddens it
and two others.

That distinguishes two readings the earlier four instances blurred together: _"the assertion is
worthless"_ and _"the assertion is evidence about the pair, and correctly scoped."_ This is the second.
The lesson is not to distrust the assertion; it is to know **which of the two layers it is testing**, and
to sabotage the **outer** one when the outer one is the guard.

---

## 4a-quinquadragies. A green sabotage sometimes means the code is dead, not the test weak

Lane 4, #647, 2026-09-13. This one inverts the method rather than extending it.

Every other row in this section reads a surviving sabotage the same way: **the guard is weak**. There is
a third reading, and it is invisible without the sabotage.

Dry-run scenario **S11** claimed the route resolves a reason key rather than serving it raw. Serving it
raw left the file **green**. The test was not weak. `reasonKey` is set on exactly one branch, and #735
had made that branch **unreachable** — so the scenario documented behaviour the code cannot produce, and
it passed, and it read as coverage.

> **A sabotage leaving a guard green is not always a missing guard — sometimes it is a guard pointed at
> unreachable code, and the two are indistinguishable without breaking it.**

The practical consequence is the one that matters at review time: _"the test passes"_ and _"the test
passes because nothing it describes can happen"_ produce identical evidence. A reviewer reading the
diff sees an assertion about a reason key and a route that returns one. Only the attempt to break it
separates them.

So when a sabotage survives, the question is not one question but two, asked in this order:

1. **Can the branch I sabotaged run at all?** Find the condition that reaches it and check nothing
   upstream has made it dead. A predecessor milestone closing a gap is the usual cause — here #735
   gave every age-purgeable model a job, and in doing so removed the null-job branch three files away.
2. **Only then**: is the assertion too loose?

Asking (2) first produces a strengthened test aimed at code that still cannot run, which is worse than
where you started: more assertions, same zero information, and now it looks thorough.

### The sibling case, from the same bundle

**AC1 was unreachable rather than unmet**, for the same reason — `retention-policy.test.ts` now asserts
that every purgeable model has a job, so the null-job branch cannot fire. The lane asserted **the empty
set** rather than inventing a policy entry to satisfy the AC, which is right (§4a-unquadragies is what
inventing one would have produced). But an assertion over an empty set passes whether or not the code
works, so it owes the reader the _reason_ it is empty and what would refill it. An empty-set assertion
without that sentence is a green vacuum with an AC number beside it.

---

## 4a-quattuorquadragies. A false coverage marker is worse than a missing one

Lane 2, #1027, 2026-09-13 — caught before it landed, which is the only reason it is a short row.

The backfill for the zero-claim test files looked mechanical: extract the URLs each file touches, match
them against the inventory, generate `describe` titles. `admin/field-metadata.test.ts` came back
claiming **thirteen** endpoints. It _touches_ thirteen — it creates a content type, adds a field,
creates a profile field — but it is a test **of five**. The other eight are fixture.

Two wrong things would have come out of one generated list: `☑ tests` written into `INVENTORY.md` for
eight endpoints nobody tested, and those eight pulled under the round-trip rule for writes they only
use as **setup**.

> **An unticked row sends somebody to look; a wrongly ticked one sends them away.**

Every other row in this section is about a _check_ that is green for the wrong reason. This is the first
about a **map** that is green for the wrong reason, and the asymmetry is the whole point: absence
recruits attention, and a false assurance spends it. A coverage marker is not neutral when it is wrong.

The same asymmetry turned up the same afternoon in a different subject — a `retention.gap.cascades`
disclaimer promising the per-job error runs toward _"at least the total shown"_, beside a dry-run whose
per-job attribution runs the other way. An operator reconciling against the audit trail reads the gap as
an audit-trail problem, because the one document that could have warned them ruled it out.

**So: a marker, a tick, a disclaimer and a coverage table are all claims, and a wrong one costs more
than a blank one.** Where a marker cannot be derived correctly, leave it blank and let it recruit the
attention it is supposed to.

The remedy that followed is the general one: the distinction between _touches_ and _is a test of_ is a
per-file judgement, so it is made by a person reading the file's header and titles, and recorded in a
**registry that fails in three directions** — an undeclared zero-claim file fails, a declared file that
does claim endpoints fails, and a declared file that no longer exists fails. Entries state **what the
file is a test of**, as a positive claim a reader can disagree with, never why it is exempt. Nobody can
audit an excuse.

---

## 4a-terquadragies. A fact recorded under one heading is invisible to the question it answers

#1034, 2026-09-13.

`POST /media/uploads/local` buffers the whole file part before the signature is checked: `body: await
data.toBuffer()` is an **argument** to `acceptLocalUpload`, so it is evaluated before the function that
checks the credential is entered. The route is unauthenticated by design — the signed policy _is_ the
credential — and rate-limited to 100/minute per IP against a 200 MB ceiling. One address can ask the
process to buffer ~20 GB a minute holding nothing.

**The fact was already written down, accurately, by someone who had read the code exactly right.**
`src/services/media/upload-grant.service.ts:242`:

> An earlier plan had confirm stream-copy `VIDEO` and `RAW` objects … It was dropped, and the reason is
> worth recording because the dropped version looks better: **the in-process path already buffers.**
> `request.file().toBuffer()` holds a 200 MB video whole, bounded by the policy's own ceiling.

Under _"is this optimisation worth the complexity?"_ the buffering is **a cost already paid** — and the
argument is correct under that heading. Under _"what can an anonymous caller make this process do?"_ the
same sentence is the finding.

> **Nothing in the codebase connects the two, and nobody reading either heading would go looking for the
> other.**

This is not "read the code more carefully". Grep finds the line in four seconds _once you already know
what you are looking for_. The note is an argument about performance; the question is about authority;
they never meet. **A sabotage cannot find this and neither can a test** — the code does exactly what the
comment says it does. Only asking a _different question of the same line_ finds it.

The practical form, for a lane and for a reviewer: when a comment explains why something expensive is
acceptable, the justification is scoped to the heading it was written under. **Re-ask it under the
security heading.** "Acceptable cost" and "reachable by whom" are different questions about the same
sentence, and the first being answered is not evidence about the second.

_(Severity note, since it was also got wrong and then corrected: the route exists only when
`MEDIA_STORAGE_MODE=in_process`, and the default is `direct`. So the blast radius is the single-box
white-label installs rather than every instance — `high`, not `critical`. The 200 MB × 100/min
arithmetic was the right number attached to the wrong denominator.)_

---

## 4a-duoquadragies. Waiting on a proxy for completion instead of on completion

Three sessions, 2026-09-13, and the fix is not a better `pgrep`.

**Face one — the process table can contain you.** `until ! pgrep -f "gate/run.ts" >/dev/null; do sleep
10; done` matches the shell running it, so the condition can never become true. One coordinator waiter
slept ninety minutes through two gates. A lane reproduced it ten minutes after reading the account. A
third had two alive at 84 and 66 minutes.

**Face two — file size rises monotonically through a run.** `until [ -s <file> ]` fires on **partial**
output: it fired after `npm run typecheck` wrote its banner and before the tests ran, and the "result"
read was one third of a run **and looked complete**. That one cost a wrong measurement, which the
self-match ones did not.

> **Both wait on a proxy for completion rather than on completion.** The process table is a proxy that
> can contain you; file size is a proxy that rises while the thing is still happening.

**The answer is a literal terminator**, which the task runner already writes:

```bash
while ! grep -q "exited with code" "$f" 2>/dev/null; do sleep 10; done
```

No process table, so nothing can match itself. The file cannot be _partially_ terminated, so there is no
early fire.

### And the bounded form, which has no symptom at all

```bash
for i in $(seq 1 30); do pgrep -f "…" >/dev/null || break   # breaks when pgrep finds NOTHING
```

`pgrep` always finds itself, so the early exit never fires and the loop runs all thirty iterations
**having measured nothing** — completing normally, every time. The unbounded version at least announces
itself with an implausible elapsed time; this one never will. It is the **filter** row of the instrument
table (§4a-unquadragies): small, clean, plausible, and blind.

A bound is fine — but the bound has to be _information_:

```bash
n=0
while ! grep -q "exited with code" "$f" 2>/dev/null; do
  sleep 10; n=$((n+10)); [ $n -gt 900 ] && break
done
grep -q "exited with code" "$f" || echo "TIMED OUT — the numbers below are partial"
```

> **A bound that cannot distinguish "finished" from "gave up" is a bound that launders a timeout into a
> result.**

Same family as `[ -s ]`, and the same defence as everywhere else in this section: make the thing
demonstrate it has what it claims, rather than inferring it from a signal that correlates.

### The discriminators, when you must use the process table

`pgrep -f` answers none of the three questions you actually have:

| question                                                            | field                   |
| ------------------------------------------------------------------- | ----------------------- |
| is this a real process or a shell that merely mentions the pattern? | `readlink /proc/$p/exe` |
| whose worktree does it belong to?                                   | `readlink /proc/$p/cwd` |
| is this one run's process tree, or two runs colliding?              | `ps -o ppid=`           |

And a rule does not retroactively fix processes already spinning. The two 84-minute waiters predated the
`exe` discriminator landing in this contract; **the only defence against an already-running instance is a
sweep**, which is why the coordinator's periodic check found them and nothing else would have.

---

## 4a-unquadragies. A filter that removes the right set while improving every visible metric

2026-09-13, and it was caught one refinement before it was made.

The problem: an assertion that was never written because the fixture could not witness it leaves no
residue in the file where it belongs. Two coordinator proxies failed at measuring it (§4a-novemtricies),
and the conclusion drawn — by the lane and accepted by the coordinator — was that the class is not
cheaply detectable.

**That was wrong, and the move that fixes it is worth more than the instrument.**

> You cannot scan for a test nobody wrote. But you can decide, statically and exactly, **whether one
> could have been written.**

A file touches endpoint `E`, gated on permission `P`. Its actor resolves to a role whose **extra**
capabilities grant `P`. Therefore no 403 for `E` is writable with that actor. Every input is already
generated — `INVENTORY.md` carries endpoint → permission, `roleGranting` is pure, the URLs are literals.
No database, no app boot, no assertion parsing at all. **Stop looking for the absence; look for the
precondition of the absence.**

It found the originating instance — the two assertions `field-metadata.test.ts` could not write, which
is why its test says "refuses the other four" and checks two — with no knowledge of what the file
asserts.

### The refinement that would have destroyed it

The obvious next narrowing is to consider only endpoints a file **declares** in an endpoint-shaped
`describe("METHOD /path — …")`, rather than every URL it touches. That removes the fixture-incidental
noise at a stroke and raises precision on every row that remains.

It also drops `field-metadata.test.ts` entirely — **that file has no endpoint-shaped describes at all.**
Which is precisely why `conventions.test.ts` maps none of its rows (#1027), and precisely the neglect
that let the missing assertions sit unnoticed.

> **The files most at risk are exactly the files you cannot narrow by their declared endpoints.** A file
> that never declared its surface is a file nobody has checked the surface of.

Measured: **both** files the detector flagged are in the 42-file population that claims zero endpoints.
Two of two. The tidiest-looking filter would have excluded the entire population the instrument exists
to find, and it would have **looked like a precision improvement**, because precision on the surviving
rows genuinely would have gone up.

### A fourth instrument-failure kind, and a defence the other three do not have

| kind        | what goes wrong                                                   | defence                                              |
| ----------- | ----------------------------------------------------------------- | ---------------------------------------------------- |
| **scope**   | answers about a set you did not name                              | a premise pin                                        |
| **proxy**   | the right set, the wrong quantity                                 | a plausibility bound, written first                  |
| **wrapper** | right set, right quantity, a different process reports            | no reporting wrapper between a check and its verdict |
| **filter**  | **the right question, asked of a population you quietly removed** | a positive control                                   |

A plausibility bound cannot catch this one. The filtered instrument returns a **plausible** number — a
small, clean, well-bounded set of true positives — about a population from which the interesting members
have been removed. Every visible metric improves.

> **Run the instrument against a known instance and require it to find it.**

The detector is trustworthy only because `field-metadata.test.ts` was in its output. Filtered first, it
would have produced a clean, plausible, well-bounded result that found nothing, because it was no longer
looking anywhere. This is the standard already applied to sweeps in §4x — a census whose parser knows
one spelling of the right answer reports every other spelling as a defect, and the way you find out is
by running it at a known instance first.

### And the honest precision, stated by its author

9 candidates across 2 files: **2 confirmed**, 5 fixture-incidental, 2 arguable. A first pass gave 18 and
flagged the author's own file for a refusal they _had_ written — with a different actor in the same file
— so the rule needed _unwritable_ to mean **no actor in the file can witness it**, which took 18 → 9 and
kept the true positive.

**A candidate generator, not a verdict.** Nine rows for a human instead of 442, for a failure mode that
had been written off as undetectable an hour earlier. Deliberately **not** proposed as a `_meta/` gate:
2-of-9 precision is a review queue, and a gate that fails on seven known-benign rows is suppressed
within a week.

---

## 4a-quadragies. A reporting wrapper standing between a check and its verdict

T30.87, 2026-09-13. Caught one command short of pushing a red branch and calling it ready.

The lane's area runs went through `npx vitest run test/endpoint/admin 2>&1 | tail -6`:

```
Test Files  1 failed | 113 passed (114)
Tests       1 failed | 3244 passed | 123 skipped (3368)
...
[exited with code 0]
```

**Two defects in one line.**

1. **`[exited with code 0]` is `tail`'s status, not vitest's.** Without `pipefail` a pipeline reports the
   last command, and `tail` always succeeds. Confirmed in this repository's shell: `pipefail` is **off**
   by default, and `(exit 7) | tail -1` returns `0`.
2. **`tail -6` discarded the failure detail.** The surviving log carries the count and not the name — so
   the contract's own next step (_before believing a red area run, run the failing file alone_) cannot be
   taken. The method failure has to be reported before the test failure, because it blocks the diagnosis
   of the test failure.

### It is a third kind, not a scope hazard and not a proxy

| kind                                                                                                        | what goes wrong                                                                   | defence                                                             |
| ----------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| **scope** — `/tmp/gate.log`, sharded `<db>_w1..wN`, `pgrep -f`, `vitest run …/order` also running `orders/` | the tool answers about a set you did not name                                     | a premise pin: assert the instrument reaches what you think         |
| **proxy** — counting `app.inject(` for requests made through helpers                                        | the right set, the wrong quantity                                                 | a plausibility bound, written down first (§4a-novemtricies)         |
| **wrapper** — `\| tail` without `pipefail`                                                                  | the right set, the right quantity, and then **a different process reports on it** | never let a reporting wrapper stand between a check and its verdict |

The distinction is sharp and worth keeping: here the measurement was **correct and present**. Vitest
counted properly and printed `1 failed`. The exit code is not vitest's answer at all — it is the last
program in the pipe answering about itself. **The truth sat four lines above a line that contradicted
it**, and neither a premise pin nor a plausibility range can help, because nothing was estimated and
nothing was out of range.

### The defence

- `set -o pipefail`, or redirect to a file and read the exit status **directly**;
- never `| tail` a thing whose failure you need to see;
- write the full log to a worktree-derived path and grep it afterwards — which also fixes the second
  half, because the detail survives for the diagnosis.

### The coordinator's own exposure, audited rather than assumed

Every gate verdict this round came from `npm run gate > <log> 2>&1; echo "EXIT=$?"` — **no pipe**, so
those verdicts are sound. But the merge and push commands were `… 2>&1 | tail -N`, and their results
were believed from the **content** rather than the status. That is safe only because `git push` and the
merge script print their errors last, so a tail catches them.

**Safe by accident, not by design** — the same distinction a lane drew about its own resolver fallback an
hour earlier. A default that happens to be safe is indistinguishable from one that was chosen, until the
day it is load-bearing for a case nobody had in mind.

### A scope hazard the coordinator had already documented, and then walked into

Ninety minutes after writing the `pgrep -f` warning into this contract and broadcasting it to five
lanes, the coordinator started a waiter:

```bash
until ! pgrep -f "gate/run.ts" >/dev/null; do sleep 10; done; echo "gate 6 process exited"
```

**Its own command line contains `gate/run.ts`**, so `pgrep -f` matched the shell running it. It could
never exit. It slept in a loop for an hour and a half, through two subsequent gates, and was found only
because an unrelated status check reported `elapsed=01:29:55` for a gate started ten minutes earlier —
an implausible number, caught the way §4a-novemtricies says proxies are caught.

The diagnosis needed the fix that was already written down: `readlink /proc/$p/cwd` and
`/proc/$p/exe` per matching pid, rather than trusting `pgrep`'s count.

**Stating a rule does not install it.** This is the second time in one day that a rule written by the
coordinator was broken by the coordinator inside the hour — the first being a commit left unpushed one
message after writing the rule against exactly that. A rule lives in the harness or it does not live.

### And the reason it was caught at all

The lane read the **counts** rather than the exit line — out of habit from the reconciliation discipline
(§4a-quintricies), not from distrusting the exit code. So the catch was a side effect of an unrelated
practice. That is worth knowing when deciding how much to rely on it: nothing in the harness was looking
at this, and nothing would have.

---

## 4a-novemtricies. A proxy does not measure the property it stands for, and a premise pin cannot save it

Coordinator, 2026-09-13. The instrument was mine.

A lane found a test titled _"a coupon at the desk takes off exactly what it takes off a cart"_ whose body
applies 10% to a 100000 draft and asserts 10000 — arithmetic, with no cart in it. Good finding; obvious
next question is how common it is.

The sweep: titles carrying comparison language, whose block makes at most one HTTP call. It returned
**142 of 153**, and 142 was wrong. These tests call through per-file helpers, so
`test/endpoint/orders/lookup.test.ts` — whose scenario makes two `lookup(...)` requests — contains
exactly one literal `app.inject(` in the whole file. The counter measured helper **definitions**.

**This is a different class from the measurement hazards already in this contract, and the defence is
different.** `/tmp/gate.log`, the sharded `<db>_w1..wN`, `pgrep -f` crossing worktrees, a partial file
list, `vitest run test/endpoint/order` also running `orders/` — every one of those is **a tool answering
about a scope you did not name**. The defence is a premise pin: assert the instrument reaches what you
think it reaches.

A proxy failure is not that. **The scope was exactly right and the quantity was wrong.** The sweep ran
over precisely the intended corpus, parsed every file correctly, and counted something that was not the
thing. A premise pin cannot help, because there is no premise to pin — the instrument is not reaching
past its set, it is answering a different question about the right set.

**The only defence is a plausibility bound, written down before the number arrives.**

> A proxy needs a range you would believe, decided in advance. A number outside it is a finding about
> the instrument. **A number inside it is not yet a finding about anything.**

93% of a mature suite carrying one specific defect was never going to be true, and knowing that in
advance is the entire reason the result was readable — there was nothing to go red. The catch was
implausibility, which is the only signal a correct-but-wrong proxy ever offers.

The second clause is the one that costs something. A number inside the believable range is exactly the
number nobody re-examines, and a proxy is as capable of producing one of those as it is of producing 142.

**Discard, do not caveat.** A 142 shipped with "approximate" beside it is quoted without the caveat
within a day. The finding it was measuring survived on its one verified instance, which was worth more
than the sweep.

### The rule proving itself, one hour later

The same coordinator tried a second proxy for a neighbouring class — a title naming a count ("the other
four", "both") against the body's assertion count — and this time wrote the bound down first: _0 to ~25
believable; above ~60 the instrument is counting the wrong thing._

It returned **160**, every row showing zero assertions. Broken again, and by the same root cause: these
tests assert through helpers (`expectError(...)`), so a count of literal `expect(` is zero. A second,
independent fault on top: a number in a title is usually part of a domain noun — _"an enum of three"_,
_"a key longer than the sixty-four the schema allows"_ — and not a count of anything the body must
assert.

Two proxies, two failures, one difference that matters: **the first was caught by implausibility noticed
after the fact; the second was caught by the bound, before the number was read as a result.** That is
the whole value of writing the range down — it converts "this looks wrong" from a judgement made while
already invested in the answer into a check made before there is an answer to be invested in.

And the conclusion the second failure forced is worth more than either sweep: the class in question —
_an assertion that was never written because the fixture could not witness it_ — **leaves no residue in
the file where it belongs**. You cannot scan for a test nobody wrote. Its only trace is a title
promising more than the body delivers, and that is a semantic judgement, not a countable one.

---

## 4a-octotricies. A claim that something CHANGED needs a reading from before the change

2026-09-13, and the author retracted it themselves.

A lane reported that a crashed `gen:inventory` still writes `INVENTORY.md`, and writes it wrong in a
plausible way — every row structurally complete but scenario-blank, indistinguishable from a lane that
documented nothing. A serious claim: it puts a false artefact in the coordinator's merge checklist.

It is false. Two independent reproductions — on different corpora, with different triggers — show the
generator validates every document before writing any output and leaves all three artefacts byte- and
mtime-identical on failure. It fails closed.

**The interesting part is how the wrong claim was produced, and it was not carelessness.** From the
author:

> I read the file after the failure and never before it. The observation could not distinguish "the
> crash wrote this" from "this was already here."

The rows really were blank, the file really was on disk, and every word of the description was accurate
— about a file the crash had not touched. They were blank because they were the committed baseline, and
a baseline legitimately shows blank scenario data for endpoints whose documents are not committed yet.

> **A claim that something changed needs a reading from before the change, and an after-reading alone
> will confirm whichever direction you were already expecting.**

With no before-reading the two hypotheses produce _identical observations_, so the expectation does all
the work and nothing feels like a leap. This is why it survives care: there is no moment at which the
reasoning is visibly weak.

The coordinator's reproduction settled it in one pass only because a `cp INVENTORY.before` had been run
— and that was not discipline, it was wanting a diff. Getting the control by accident is not a method.

**Related, from the same message and worth its own line:** the report carried a correct conclusion about
the gate's chained generators group and a wrong one about the writes, in one voice, in one bullet list.
**A report in a single register hides that its claims have different evidential status** — one was read
out of `scripts/gate/definition.ts`, the other inferred from a file looked at once. Mark an inferred
claim as inferred; the evidence has to travel with the claim.

---

## 4a-septtricies. A criterion names a rule AND a place the rule lives

T30.87 (#567), 2026-09-13.

Three of eleven acceptance criteria were already asserted by existing M39 tests that name the property
and check something adjacent. Not an argument — three sabotages, with the existing suite's numbers
beside the new ones:

| sabotage                                      | existing      | new                                          |
| --------------------------------------------- | ------------- | -------------------------------------------- |
| suppression special-cased to `settle_payment` | **8/8 green** | red (`handed_to_courier`, `shipped` escaped) |
| the backdate audit drops its `to`             | **8/8 green** | red (the key is absent)                      |
| the CART side of the coupon evaluator halved  | **green**     | red (desk 13700 against cart 6850)           |

> A criterion usually names a rule **and** a place the rule lives. A test that checks the rule fired
> passes against the rule living in the wrong place — and the wrong place is only wrong **later**: on
> the transition somebody adds next year, on the second edit of a date, on the surface that was not in
> the room.

All three existing tests are correct about today and blind to the change the criterion exists to
survive. AC10's own wording is the giveaway: suppression enforced _in the notify effect rather than at
each caller_, "which has to hold for a transition somebody adds next year". The rule firing is not the
claim; where it fires is.

**This is not §4a-sexies' mechanism-versus-consequence.** There the consequence was untested. Here the
rule **is** tested and the **location** is not.

**And the third row is worse than a gap.** The existing scenario's title is _"a coupon at the desk takes
off exactly what it takes off a cart"_ — and no cart appears in it. It applies a 10% code to a 100000
draft and asserts the discount is 10000, which is arithmetic. **The title names a comparison and the
body performs an arithmetic check.** The property in the title is a relation between two surfaces and
only one surface was ever in the room — a sharper form of _the scenario passed and the reason was not
the one in its name_, because here the name describes a different **kind** of claim, not a less precise
one.

---

## 4a-sextricies. A comparison and an absolute are blind in orthogonal directions

Same bundle, and it is the answer to Q2 (§4a-untricies) from an unexpected side.

Having written a scenario that compares the desk's discount against the cart's, the obvious conclusion
is that it supersedes the existing test asserting an absolute 10000. Two sabotages say otherwise:

```
break the DESK adapter  → both tests redden
break the CART adapter  → only the comparison reddens
```

So they are complementary. But run the experiment the other way and the reason becomes the useful part:
a change in the **shared evaluator** moves both sides together, the comparison still holds, and only the
absolute number catches it.

> **A comparison cannot see a correlated error; an absolute cannot see a divergent one.**

Which makes _"assert the relation, not the number"_ advice about which assertion to **add** and never
about which to remove. Replacing the absolute with the comparison is a loss that looks like an upgrade,
and it looks like an upgrade to a reviewer as well as to its author.

Every other Q2 instance has been _two assertions that look redundant and are not_. This one is _a new
assertion that looks strictly stronger and is not_, which is harder to resist, because the person
proposing the deletion is the person who just did the better work.

---

## 4a-quintricies. A measurement written down as a standing fact

Three instances in one day, from three sessions, and none of them involved anything going wrong.

| the measured fact                                                                        | recorded as         | falsified by                                     |
| ---------------------------------------------------------------------------------------- | ------------------- | ------------------------------------------------ |
| "the corpus has no more of these" — a coordinator sweep for unquoted YAML flow sequences | a closed class      | the next merge, which landed three more          |
| "this branch is not an ancestor of `origin/main`" — a lane running the rebase predicate  | a standing property | a merge forty minutes later, during the test run |
| "the assist catalogue is a vocabulary of five" — prose in a registry exemption           | a count             | M61 T61.8 adding a sixth                         |

The lane's formulation is the sharpest:

> **An ancestor check is a measurement with a lifetime, and its lifetime is shorter than a test run.**

The predicate this contract already recommends — _rebase anything not already an ancestor of
`origin/main`_ — fixes the **hash** version of this problem and was presented as if it fixed the class.
It does not. Re-run the predicate **immediately before the push**, not only before the rebase.

Two consequences with teeth:

- **A sweep's result must be quoted with the commit it was run on.** "Swept the whole corpus — only
  these two" was true of the tree swept and stopped being true at the next merge. A closed class is
  closed _as of a commit_, and a merge wave re-opens every class whose members can arrive in a document.
- **A full-suite result is about a tree, not a branch.** The coordinator reported a gate as covering
  `main` when three MRs had merged onto `main` while it ran. Same error, one level up, by the person
  who had just written the rule.

---

## 4a-quattuortricies. A sabotage run that executed nothing

T30.101 (#653), 2026-09-13.

`vitest -t` compiles its argument to a **regular expression**. Four scenario titles ended in `(#1008)`-style
issue references; the parentheses became a capture group, the pattern stopped matching, **vitest ran
zero tests and exited 0** — and the sabotage harness read that as "the test did not notice".

> **A sabotage run must assert that it EXECUTED the test, not only that it exited non-zero.**

Read vitest's own `Tests N passed` line and refuse any sabotage result where N is 0. One line in a
harness, and it catches every future spelling of this.

**What makes it worse than an ordinary false negative: the failure is correlated with the thing being
tested.** A lane that names scenarios after the issues they pin — which this programme encourages —
puts parentheses in exactly the titles most likely to be sabotage targets. The blindness is not random;
it concentrates on the scenarios that matter most.

This is §4a-unvicies ("did the thing you are reporting on actually run?") through a new door: there a
setup silently did nothing, here a filter silently matched nothing. Same question, same instrument —
count what ran.

**A second reporter defect from the same week, in the opposite direction.** A lane's sabotage reporter
de-duplicated failure titles with `sorted(set(...))`, so a sabotage that reddened two scenarios sharing
a title printed one line. Every other instrument failure in this contract under-reports a **defect**;
this one under-reports a **success**, and the cost is real — you discard evidence as insufficiently
precise and go looking for a sharper sabotage you already had. **A reporter that collapses duplicates is
lying about magnitude in whichever direction the duplicates fall.**

---

## 4a-tertricies. An assertion can be blind because it names the wrong VALUE

T30.175 (#788), 2026-09-13.

Scenario 1 asserts that the storage key does not travel to the wire. Sabotaging the mapper **and** the
response schema together — the full Q1 experiment — came back **green**.

The assertion named the grant's **staging** key. A real leak carries the asset's **content-addressed**
key. Both are "the storage key" in English; they are different strings in fact.

> **An assertion can be blind because it names the wrong value, not because it checks the wrong layer.**

This completes a set of three, and they are independent:

| blindness       | example                                                         | found by                         |
| --------------- | --------------------------------------------------------------- | -------------------------------- |
| **wrong layer** | the assertion is fine; another layer was holding                | Q1                               |
| **wrong shape** | catches an added key, blind to one riding inside a declared key | Q2                               |
| **wrong value** | right layer, right shape, wrong string                          | the experiment, and nothing else |

Only the first is findable by reading the assertion. The second needs the leak's shape varied. **The
third is invisible to any amount of reading, because a wrong-value assertion looks exactly like a
correct one** — same structure, same layer, same intent, plausible name. The repaired version names
both keys and the raw bucket host.

---

## 4a-duotricies. A partial repair that is worse than the defect

#1020, 2026-09-13.

A free line submitted with no `quantity` answers **500**. The body schema declares the field optional
with no default, so the request is valid; the service computes `Math.max(1, input.quantity)`, and
`Math.max(1, undefined)` is `NaN`, which Prisma refuses for an `Int`.

The obvious repair is `?? 1` at the computing site. **The lane did not make it, and was right not to.**

`assertWithinFreeLineBounds` computes the line total the same way, and **`NaN > bound` is always false**.
Today that costs nothing: the 500 prevents any write, and under the default settings the unit bound
subsumes the total bound at quantity 1. But a shop may set a total bound below its unit bound — and then:

```
today              NaN reaches Prisma   → 500  — loud, and nothing is written
one site repaired  NaN > bound = false  → 201  — silent, and the line is written
```

> **Fixing the visible site alone converts a 500 into a silent bypass of the discretionary spend
> control. Both or neither.**

This is the strongest form of _a repair has to delete the entry, not amend it_, and the first instance
where **the partial repair is worse than the defect it removes**. A 500 is loud and blocks the write; an
always-false bound is silent and permits it.

The tell was available and is worth looking for: **`?? 1` is present at both sibling sites and missing
at both free-line ones.** A guard idiom that holds at three of four call sites is a stronger signal than
the defect itself, because it says what the author intended everywhere.

---

## 4a-untricies. A single-layer sabotage that comes back green: three questions, three experiments

Five lanes, 2026-09-13. Three of them hit this independently within one day, and the coordinator's
first broadcast of it was wrong in two directions at once.

The shape: **two or more layers can each independently suppress the same leak.** A mapper omits a
field and the response schema declares its properties, so `fast-json-stringify` strips anything
undeclared. Sabotage either layer alone and nothing goes red. Sabotage both and the scenario reddens.

The obvious rule — _"a single-layer green means nothing; always break both"_ — is the first
question only, and run alone it destroys information.

**Q1. "Is this test blind?" Break every layer that can suppress the leak, at once.** Red means the
test sees the field. Green means the test is blind, and you have proved it. A single-layer green
does not answer this question in either direction.

**Q2. "Which of my assertions is carrying this?" Break one layer at a time — and vary the SHAPE of
the leak, not just its depth.** A leak can add an undeclared key, or ride inside an
already-declared one, and an assertion that catches one can be blind to the other. Measured on the
hold list:

| sabotage                                         | result                                                    |
| ------------------------------------------------ | --------------------------------------------------------- |
| mapper adds `cart`, schema closed                | nothing reddens                                           |
| mapper adds `cart`, schema open                  | the KEY-LIST assertion reddens; the token search does NOT |
| token inside the declared `email`, schema closed | the TOKEN SEARCH reddens; the key list does NOT           |

Neither assertion subsumes the other, and **only the one-at-a-time runs can show it.** Breaking
both layers at once makes the sabotage coarser: both assertions go red together, and the honest
conclusion from that single experiment is that either one suffices — followed by deleting one as
redundant, which is exactly the tidy-up a reviewer suggests. Half the protection goes, and which
half depends on the mistake somebody makes later.

**Q3. "Where does the load actually sit?" A single-layer green is uninformative about the TEST and
genuinely informative about the SYSTEM.** It proves a change to that layer alone cannot leak —
a real fact, and usually not the one a reader would assume. Conflating the two readings costs in
both directions: treat the green as reassurance and you ship a blind test; treat it as nothing and
you discard a real measurement. So **record which layer does the work in the scenario document.**
On the assist catalogue the schema is what strips and the mapper is what never produces, and a
reader meeting `describeAction` would read the mapper as the guard and be wrong.

**Count the layers before calling it a pair.** The hold list has three, not two: the `select` keeps
the token out of the row at all, the schema strips whatever the mapper adds, and the mapper has no
independent power whatsoever. The service's own docblock names the first — the select is explicit
"rather than an `include: { cart: true }`".

**The corollary, which is the expensive half and scales with the layer count:** a refactor removing
any one layer sees nothing fail. With two layers the second removal leaks; with three, **two
removals can pass unnoticed before the third does.** This is why Q3's bookkeeping is not
documentation for its own sake — the document naming which layers hold is the only artefact that
survives to warn the person removing the second one.

Instanced this round on four unrelated surfaces: the assist catalogue's reviewed prompt, the hold
list's cart token, a profile field's immutable `key`, and a saved export preset's `ownerId`.

---

## 4a-tricies. An over-privileged fixture and a missing permission produce the same status code

#1014, 2026-09-13. Three lanes, three areas, one day.

`asAdmin(app, capabilities)` does not mint a role holding what you named. It calls `roleGranting`,
which returns **the first system role in `ROLES_BY_PRIVILEGE` that holds all of them** — and that
role holds whatever else it happens to hold. The list has a cliff in it:

```
[ editor(6), fulfillment(4), support(4), super_admin(37), developer(39) ]
```

Three narrow roles hold four to six capabilities between them; the next entry holds thirty-seven.
**Any capability the narrow three do not carry resolves straight to a near-omnipotent actor.** Of
the 39 capabilities at least one system role holds, 25 resolve to `super_admin` or `developer`.
Across `test/endpoint/`: **442 call sites, 15 distinct capability lists, and not one resolves to an
actor holding exactly what it named.** `users:manage`, `settings:manage` and `notifications:manage`
account for 172 of those and all three land on `super_admin`, carrying 36 capabilities nobody asked
for.

The benign direction is already guarded and already in this contract: a 403 scenario whose actor
secretly holds the capability can never fail. `roleWithout` refuses to return an over-privileged
role for exactly that reason, and its docblock says so.

**The dangerous direction has no guard, and it is the one that nearly shipped.** A lane building
AC-5 refusals for the profile-field definitions got **201 where it expected 403** — a user
administrator creating, editing, retiring and deleting the fields that shape every person's record.
The sharpest-looking finding of that day. The cause was `asAdmin(app, ["users:manage"])` resolving
to `super_admin`, which also carries `settings:manage`, which is what that surface actually gates
on. With `asAdminWithCapability` all four came back 403.

So: **a guard red for the wrong reason.** Nobody goes looking for those, because in a QA programme
a red looks like success. The consequence is general and uncomfortable — **every filed defect that
rests on an unexpected 2xx from an `asAdmin` actor is suspect until the actor's holdings are
checked.**

The rule: `asAdminWithCapability` mints a role holding exactly what is named; use it for any
per-permission gate. `asAdmin(app)` with no arguments is honest about being a super-admin. It is
`asAdmin(app, [caps])` — the form that looks precise — that is not.

This is the granularity family again (#972, #984, #986, #976, #991). `roleGranting`'s claim is "an
actor with these capabilities"; its check is "a role that includes these capabilities". The gap is
every other capability that role carries, and it is silent.

---

## 4a-novemvicies. Two refusal paths that share a status code need two fixtures — and disjoint redden-sets are the proof

T30.125 (#773), 2026-09-13.

On the report-schedule surface, two entirely different refusals both answer **404**: a schedule
belonging to another organisation, and a report the caller may not run. One green run over both
proves nothing about either — a single fixture satisfying both conditions makes the pair
indistinguishable, and "both branches are tested" is not a claim a green can support.

The lane built each pair separately and then sabotaged the two checks one at a time:

| sabotage               | reddens                                             |
| ---------------------- | --------------------------------------------------- |
| the organisation check | five tests — and **not** the permission-only one    |
| the permission check   | four tests — and **not** the cross-organisation one |

**That disjointness is the actual assertion.** Not "it went red" — _which_ went red, and just as
importantly which did not. A non-disjoint pair is what the export-schedule bundle found when a case
commented as exercising one branch was in fact exercising the other.

Generalises past 404: **any two refusal paths that share a status code need this, and the
disjointness of their redden-sets is the only available proof that both are reached.** It is the
same instrument as §4f ("a sabotage plan must predict WHICH assertions fail"), pointed at branches
instead of assertions.

---

## 4a-octovicies. A sabotage must typecheck before its red means anything

T30.71 (#640), 2026-09-13.

A sabotage was written as `if (false)` around a guard. It reddened the right scenario — and it also
broke a null narrowing further down the same function. **Vitest does not typecheck**, so the red
arrived anyway and looked clean.

What was measured was a `ReferenceError`, not a guard. The scenario would have gone red with the
guard fully intact.

**Run `npm run typecheck` on the sabotaged tree before believing the red.** A sabotage is an
experiment, and an experiment that changes two things has told you about neither. This is the
sabotage-side twin of the recurring tell in §4q and §4k: _the scenario failed, and the reason was
not the one in its name._

The cheap version of the same discipline: prefer a sabotage that changes a value to one that
changes control flow. `key: "x"` written where the guard forbids it is one edit with one
consequence; `if (false)` deletes a branch and everything downstream that depended on it.

---

## 4a-septvicies. An enumeration over a set that is empty by construction

T30.115, 2026-09-11.

AC 7 asks that the public filter document be checked **per admin-only filter by name**, "since a
single spot-check would pass while one leaked". Careful wording, and the right instinct.

**Every filter the registry declares is `public: true`.** The loop runs over an empty set. The lane
measured it rather than assuming: removing the audience predicate outright —
`return audience.admin ? true : filter.public` becomes `return true` — leaves the **whole file
green**. That negative result is in the MR's sabotage table beside the seven that reddened something.

> **An acceptance criterion can specify an enumeration over a set that is empty by construction, and
> satisfying it literally produces a guard that cannot fail while looking thorough.** The criterion
> is not wrong; the data has no case that exercises it.

**The honest answer is to split the predicate.** `filtersFor` refuses by **surface** and by **content
type** as well as by audience, and both of those have members — twelve catalogue filters to run over.
Enumerate those at the route, and leave the audience mechanism to `test/unit/filter-registry.test.ts`,
which can inject a stand-in admin-only filter into a registry of its own. **A route cannot.**

### This is the same structural limit another lane hit two days later, from the other side

§4a-quinvicies: a permission test can only distinguish permissions that some **actor** distinguishes,
because `tax.list` and `tax.edit` both resolve to `settings:manage` and no role separates them. Here a
filter test can only distinguish audiences that some **filter** distinguishes, because every declared
filter is public.

> **Both are one shape: the discriminator exists in the code and the real data contains no case that
> exercises it.** Adding coverage at that layer cannot help — the fixture would have to be a member
> the system does not have. Ask, before writing an enumeration: _how many members does the set I am
> looping over actually have?_ If the answer is zero or one, the loop is decoration.

### And an absence checked, rather than assumed

Sabotage 7 removed `lockEntry` from `setEntryReaction`, whose own comment says the single-statement
recount is "necessary and NOT sufficient". It reddened **on its own**, so this is _not_ the
two-independent-guards shape from the album grant and the M28 locale fallback. Recording that the
redundancy was looked for and is not there is worth as much as recording that it is: after six
arrivals at that shape in one round, "green must mean redundancy" is the assumption now worth
guarding against.

### The same shape where the set is emptied by an earlier TEST, not by the data

W8.1 / #918, 2026-09-19.

A census rule — _every shipped provider holding a credential must scope its endpoint-shaped fields_ —
looped over `registeredProviders()`. Removing the declaration it exists to require left the file
**green**. The registry was not empty at module load: test 2 of 14 unregisters `EMAIL_SMTP` to prove
the boot check names a missing member, and its `finally` put back a **stub wearing the type**.

> **A restore that reinstates the SHAPE can empty the CONTENT, and every later test reading that
> content then passes over nothing.** The stub satisfied "every type resolves" — which is what the
> test that created it cared about — while carrying `configFields: []`, which is what four later
> tests were reading.

Two repairs, and the second is the general one. The `finally` restores the real provider. And the
census enumerates the provider **modules** rather than the registry, because **a census whose
population another test can mutate is not a census** — the thing being counted must not be reachable
from the thing doing the counting. A companion rule reads the directory and fails if a provider file
ships that the census does not name, since a hand-written population is the next way this goes stale.

> Ask the §4a-septvicies question in its second form as well: not only _how many members does this
> set have_, but **_who else can change it before I look_**. In a file that mutates a shared registry,
> the answer is "the test above this one", and test order is not a thing anybody reads.

A per-test restore is not a fix either — it would restore the shape again. The fix is that the
assertion does not read mutable state at all.

---

## 4a-septvicies-ter. The affected-suites run is not the gate — the cross-cutting registries are elsewhere

W8.1–W8.5, 2026-09-19.

Four tasks landed after running "every suite the change touches", and the FIFTH task's full-suite run
found five failures the first four had left behind. None of them was in a suite any of those changes
touched, and every one of them was a registry doing its job:

- a `_meta` rule pinning a file **line number** for an exemption, broken by a two-line edit four
  files away;
- `organization-scope-reads` reporting a new repository read that does not narrow by organisation —
  correctly, and it needed an exemption row with its reason;
- `thrown-status-declarations` reporting **four** routes now throwing a 422 they do not declare, from
  three different tasks;
- a scenario in an integration file asserting the old status of a refusal three tasks earlier had
  moved.

> **A change's blast radius is the suites it touches PLUS every cross-cutting registry, and the
> second half is invisible to "which files did I edit".** A registry derives its population from the
> whole tree, so it is affected by every change by construction. The affected-suites run is the right
> instrument WITHIN a task; it is not a substitute for the gate BEFORE a commit, and the gap is
> silent — all four commits were green on everything they thought to run.

The cheap correction is to run `test/endpoint/_meta/**` with the task's own suites, every task: it is
a few seconds, its population is the whole tree, and it is where four of these five lived. The full
suite still belongs before the merge.

---

## 4a-septvicies-bis. A consistency check is blind to a question answered consistently WRONG

W8.3 / #1041, 2026-09-19.

`named-reference-answers.test.ts` (wave 7) derives its population from the source and asserts that a
message key saying _"I do not know that thing"_ is thrown with exactly **one** error class. That is
the right instrument for #932, which is one question answered four ways on one surface.

`collection.member_not_found` passed it, every run, while being wrong at every site: the value it
refuses is `memberId`, a field in the request **body**, and the rule says a named reference is a 422
with the field. It was a 404 — consistently.

> **A rule of the form "all sites agree" cannot see a defect all the sites share.** It measures
> variance, and the failure mode it is blind to is the one with no variance in it. Every registry
> that asserts internal consistency owes an answer to "and what if they are all wrong together?" —
> which is a different derivation, keyed on something OUTSIDE the set being compared.

Here the outside thing is where each value came from: path, body, or the server. That is derivable in
principle and expensive in practice — 220 unknown-thing keys, each needing a side — so it is filed as
IDEA-8.6 rather than bolted on. **The point of recording it is that the gap is a property of the
instrument, not an oversight in this one key**: the same blindness covers every other "one class per
key" rule in the tree.

### The related trap: a registry whose `guarded` state means "calls MY function"

The same task hit it from the other direction. `asset-reference-guard.test.ts` classifies every asset
read and defines `guarded` as _the source contains `assetReferenceRefusal(`_. Closing #1092 guarded a
door with a **different** rule — ownership-or-public, because an avatar is chosen from a library and
the intent rule would refuse the ordinary case — and the row had nowhere honest to sit: mis-declare
it `guarded` and the assertion fails; demote it to `unguarded` and the registry lies about a closed
door.

> **A registry that encodes "is this checked" as "does it call my helper" has confused the question
> with one answer to it.** The repair is to let a row NAME its rule and assert the site calls that —
> strictly stronger, because the row now claims something specific — plus one assertion that the
> shared rule still has at least one site, so the default cannot quietly stop being measured.

---

## 4a-tertricies. A guard on a property the guarded endpoint can change is not a guard

W8.14 / #919, 2026-09-20.

`DELETE /admin/notifications/channels/{id}` refused a channel flagged `isDefault`, with a message
asking the operator to set another channel as the default first. `PATCH` on the same resource clears
that flag with no check at all. Demote, then delete — the refusal cost one extra request rather than
causing the thing it asked for.

> **Before writing a guard, ask which endpoints can move the value it reads.** If the answer includes
> the endpoint being guarded or its sibling, the guard is decorative. A guard has to sit on a
> property that is DERIVED from the thing worth protecting — here, whether any enabled event can
> still reach a channel — not on a flag somebody set to mean that once.

### The related trap: a simulation owes the operation's side effects

The reachability guard simulates the change and asks what breaks. The first version simulated both
delete and deactivate as "the channel is absent", and refused a delete that was perfectly safe.

The route's FK is `onDelete: SetNull`. A **delete** unbinds the route step — it stops naming a
channel and starts falling back to every active channel of its kind. A **deactivate** leaves the
binding and the step yields nothing. Two different post-states from two operations that look alike.

> A guard that models only "the row is gone" is answering about a state the database will never be
> in. Cascades, `SetNull`s and triggers are part of what the operation DOES, and a simulation that
> omits them is not conservative — it is wrong in whichever direction the side effect points.

### And: ask the same question the runtime asks

`eventsLosingTheirRoute` reuses `reachableChannels`, which is the structural half of the send's own
`candidateChannels`, split out for this. A second predicate in the admin service would have agreed
with the send until the day it did not — which is the shape half of this document is made of.

---

## 4a-duotricies. A test written from the implementation holds the defect in place

W8.10 / #950, 2026-09-19.

`robots.txt` advertised `/sitemap.xml`; the documents are served under `/seo`. The one file a crawler
is pointed at answered 404, so it never reached a shard — while every shard was correct and every
test green. Three tests covered the area:

- one asserted `sitemapUrl` matches `/^https?:\/\/.+\.xml$/` — true of the broken value;
- one asserted it **is** `http://localhost:3000/sitemap.xml` — it pinned the defect, and made the
  repair arrive as a test failure;
- the route tests served the paths correctly, which was never the wrong half.

> **A path, a header name, an event key, a queue name — any contract between a producer and a
> consumer that never share a file — cannot be checked by an assertion about the string.** Both sides
> assert their own spelling and both pass. Two defences and you need both: ONE definition, so there
> is nothing to disagree with; and a test that FOLLOWS the advertisement — read what the system
> publishes, fetch it, require it to work.

The second bullet is the sharper warning. A precise assertion of exactly the right field is not
evidence the value is right; it is evidence somebody copied it out of the code. When a repair makes a
test fail, ask which of the two was written from the consumer's needs before assuming the code was
wrong.

---

## 4a-untricies. A sabotage that leaves the suite green has two readings

W8.9 / #948, 2026-09-19.

Three clauses were repaired and each was sabotaged. Two sabotages stayed green, and the two had
completely different causes:

- `preferred = sisters[last]` instead of "the default locale's sister" — the fixture's row order made
  it the same answer. **The test was blind.**
- restoring `if (sister.locale !== locale)` in the loop that builds the set — no effect at all,
  because a line below it added self anyway. **The sabotage was aimed at dead code.**

The second is the one worth recording. Re-sabotaged against the line that actually produced the
effect, it was STILL green: the contributor's sister list already contains the page itself, so
`alternates[locale] = path` was redundant — a clause no test could distinguish from its own absence,
which is how it gets deleted later by somebody tidying up.

> **When a sabotage does not redden, do not conclude "the test is weak" and reach for an assertion.**
> Ask first which line actually produces the effect, and sabotage that one. A green result then means
> the clause is DEAD, and the repair is to delete it or to make it load-bearing — not to assert
> around it. The two diagnoses call for opposite edits, and guessing picks wrong about half the time.

Making it load-bearing here meant exporting the rule and testing it with a caller-supplied member
list. That immediately found a defect no integration test could have reached: `x-default` was chosen
BEFORE self joined the set, so a page that was itself the default locale handed `x-default` to a
sister. The fixture's data had been hiding it.

---

## 4a-detricies. A flag tested only beside its companion cannot reveal that it needs one

W8.8 / #993, 2026-09-19.

`staleOnly` on the translate endpoint was refused every time unless `force` rode with it —
`resolveTargets` skipped any locale that already had a sister, and a locale can only be stale if it
HAS one. The flag was inert on its own, and the refusal it produced said _"every enabled language
already has a version"_: the situation the caller was reporting, read back as the reason they could
not act on it.

T45.2e AC3 was green throughout. Every exercise of the flag in the tree — three call sites — sent
`force: true` alongside it.

> **A parameter's tests must include the request an operator would actually send: the one with
> nothing else in it.** Coverage of a flag IN COMBINATION cannot distinguish "this works" from "this
> works when something else is also true", and those two differ by exactly the defect worth finding.
> The same applies to a header, a query parameter, a config key — anything with a default that the
> fixtures quietly override.

### The related trap: documenting a coupling instead of reading it

The obvious repair was to declare the coupling — say it in the schema, name `force` in the refusal.
That would have documented a rule that is **backwards**. `force` guards against overwriting a
PERSON's work; `staleFields` is defined two files away as "what a machine wrote and no person has
touched". `staleOnly` was the one operation on that endpoint which provably cannot overwrite
somebody's work, and the only one required to ask permission to do so.

> Before documenting a constraint, check it against the rule it claims to serve — stated in the
> codebase, not inferred from the code's behaviour. A constraint that survives only because nobody
> has compared it to its own justification will be written down and become permanent.

---

## 4a-undetricies. A registry that grants capabilities owes a check that each one was USED

W8.7 / #886, 2026-09-19.

`TRANSLATABLE` is the single source of truth for what may be localized, and its own header states the
obligation: _"Adding a field to localize is one entry in TRANSLATABLE (+ **wiring its read path**)"_.
Appearing in it grants a type four things for free — a writer, the admin translate UX, a coverage
report and a validator — and the fifth, the reader, is the only one the operator is doing the work
for. Nothing checked the parenthesis. Eight of 23 registered types had no reader: an operator
translated the name, the write answered 200, and no surface rendered the result.

> **A registry that hands out behaviour is a promise per member, and the members it cannot deliver on
> look exactly like the ones it can — from inside the registry.** The check is never "is the list
> well-formed"; it is "for each member, does the thing the membership promised actually exist?", and
> it has to be derived from the OTHER side, where the promise is kept.

The same question, asked of any registry in this tree: a capability nothing enforces, a scoped table
no query narrows, a notification event nothing emits, a feature flag nothing reads.

### The related trap: counting before resolving the indirections

The first count was nine, and two of them were the instrument's fault. A seam is called with a
CONSTANT as often as with a literal (`loadEntityTranslations(ENTITY, [id])`), which made
`uploadPolicy` a false finding; and a translation can be QUERIED rather than rendered — a division's
name is searched across every locale in a repository, reaching no seam at all. Nine → eight → seven.

> Both indirections are ordinary, and either one would have been a false accusation in an issue. A
> derived population is not a measurement until the ways the thing can legitimately be done have been
> enumerated — and the way to enumerate them is to read the sites the rule CLEARS, not only the ones
> it flags.

---

## 4a-duodetricies. A detector for a naming convention must cover every spelling the convention permits

W8.6 / #1100, 2026-09-19.

`message-key-reachability.test.ts` finds catalogue keys nothing can produce, and it knows a key may
be built dynamically — so it derives the dynamic prefixes instead of listing them, which is the right
instinct. It scanned for `` `<prefix>.${ ``: a prefix ending at a **segment** boundary.

A key is also assembled by ending a **word** inside a segment:

```ts
throw new BadRequestError({ messageKey: `collection.arrangement_${error.reason}` });
```

Nine live refusals read as dead: three `collection.arrangement_*`, four `tax.vat_id_*`, two
`report.drill_through_*`. The issue's own text nominates `collection.arrangement_missing` as a likely
"written and never wired" — it is thrown on every malformed reorder.

> **The cost of a detector's blind spot is set by what the list feeds.** This one feeds a triage
> whose documented default is _delete_. A false positive in a list of things to look at costs a
> reading; the same false positive in a list of things to delete costs the refusal. Before widening
> or trusting a derived population, ask what the reader is licensed to do with it — and if the answer
> is "act without re-deriving", the detector owes the stricter standard.

The separator is now `[._]`, and a captured prefix must contain a `.` so a partial namespace
(`order_`) cannot claim every `order_desk.*` key.

### The related trap: a mention is not a production

W8.6 / #997, same day. The same file read sources **with comments**, so a key named only in a doc
comment counted as reachable. `transfer.saved_view_not_yours` was thrown from nowhere and survived
two milestones on the strength of two comments — and **both were wrong about it**: one justified
keeping the key by naming a path that throws two different ones, the other warned of a disagreement
that had already been repaired and asked for it to be filed, and nothing was filed.

> A comment describing a throw is exactly the artefact that rots when the throw is removed. Any rule
> asking _"does anything produce this?"_ must strip comments first, or it is asking _"does anything
> mention this?"_ — and the two answers diverge precisely in the cases the rule exists to find.

---

## 4a-sexvicies. Three ways to assert something is not there

T30.64, 2026-09-11.

**A missing route must answer 404, not 403.** AC 2 says the audit log has no write endpoint. Asking
for each write method **as the most privileged actor** and requiring 404 is the only honest check: a
401 or 403 would mean the route exists and is merely guarded, which is a much weaker property,
because **a guard can be widened by a role change and a missing route cannot.** Written as a loop over
four methods × two paths, so a write route added later fails there rather than in review, and verified
by adding a `DELETE /:id` and watching it redden with a message naming the consequence.

**"Not even as a title" is stricter than "the provider did not run".** The existing suite asserts the
users provider is absent from the search group list. That is right for one shape of leak and blind to
another — a title leaked into a different group, or an error string naming the record, satisfies it.
The replacement asserts over the **whole serialised body** with the needle in the email, the first
name and the last name.

> And its **positive** half is load-bearing: without a scenario proving the search finds the record
> for somebody, the negative is equally consistent with "the search is scoped" and "the search finds
> nothing for anybody". That is §4f's non-vacuity rule applied to a scoping claim.

**Refused beats clamped, and the pair is what makes it visible.** `pageSize=100000` is a 400 from the
query schema, not a silent clamp to 100. Worth pinning as a pair, because **a caller who asked for
100,000 rows and got 100 with a 200 has no way to know their request was not honoured**, and will page
through the log believing they have seen all of it.

---

## 4a-quinvicies. A permission test can only distinguish permissions that some actor distinguishes

T30.44, 2026-09-11. A negative result about an instrument, reported by the lane against its own work.

The lane swept the capability guard across all ten tax endpoints — eight of which had no guard test at
all — then sabotaged it in the shape of a one-word mistake that reads correctly in review:
re-guarding `PATCH /admin/tax/rates/{id}` with the **read-only** permission.

**Both suites stayed green. The lane's own included.**

`tax.list`, `tax.create` and `tax.edit` all resolve to `settings:manage`, which grants MANAGE over the
whole tax resource. No actor holds one and not another, so no actor-driven test can tell them apart.

> **Adding endpoints does not help. The limit is in the capability model, not in the coverage.** A
> sweep like that proves each endpoint requires the capability — genuinely worth having, and untested
> for eight of the ten — and it cannot prove anything finer, ever.

Catching the swap needs a different instrument: read the route table and assert the constant, rather
than exercising it with actors.

**Measured across the programme (#956):** 167 route-declared permissions, 164 of them inside 36
resources holding more than one — and **33** `*:manage` aliases grant the full action set against
**5** that withhold anything. So for almost every resource, the route declarations describe a
separation of duties no role can express, and a misattached permission on a route is undetectable by
any actor-driven test in this repository.

It is the same question as §4p's "assert the reason, not the status", one layer out. There **two
rules produce one status**, so the status cannot separate them. Here **two permissions produce one
grant**, so no actor can separate them. Both are _what else lands on this value_, and both are
answerable before the test is written.

### And the correction is the reason it is written down

The lane's first draft of the file's preamble claimed the sweep guarded against a misattached
permission. It does not.

> The claim was **wrong in the direction that reads as thoroughness**, which is the direction nobody
> checks.

Correcting it and recording the sabotage that disproved it is what stops the next lane reaching for
the same sentence — and a guard sweep is exactly the artefact whose preamble gets copied.

### A non-sabotage, recorded as one

AC 3's immutability holds **by construction**: an order's `taxBreakdown` is a frozen column with no
relation to `TaxRate`. There is nothing to break, and a sabotage would mean _adding_ a write to
orders, which tests the author's imagination rather than the code. The lane said so rather than
letting the scenario read as a proven guard.

> **A scenario over a guarantee that holds structurally is a regression guard, not a proof.** Both are
> worth having. Only one of them survives being described as the other.

---

## 4a-quattuorvicies. A round trip that ends where it started has no discriminating midpoint

T30.63, 2026-09-11. Both entries below are the lane's corrections to its **own** scenarios, found by
sabotaging its own code and asking which of its scenarios failed to notice.

### The toggle that returns to its starting state

A feature off-then-on scenario stayed **green** with `bustFeatureStatesCache()` deleted. The mechanism
is worth reading twice: `setFeature` calls `getFeatureStates()` for its own guards, which populates
the cache with the **pre-write** state — so the value a round trip expects at the end is exactly what
a stale cache returns. The scenario and the bug agree on the answer.

The repair is a **midpoint** assertion between the two writes. With it, removing the bust reddens all
three scenarios that claim the gate is live.

> **Any before/after scenario whose end state equals its start state has no discriminating midpoint.**
> Off-then-on, add-then-remove, grant-then-revoke, publish-then-unpublish: the final assertion is
> satisfied by the system doing the work and by the system doing nothing, and those are not the same
> thing.

Pair it with §4a-octodecies, which is the other half of the same subject: **warm the cache before the
write, and do not let the scenario return to its starting state.** A cache test that fails either is
a database read wearing a cache test's name.

### Crediting the wrong mechanism for a guarantee you have

The i18n multi-field refusal lands nothing when one field is non-translatable, and the scenario's
comment said the `$transaction` did it. Measured: replacing it with `Promise.all` **reddens nothing**,
because validation runs before any write. The transaction is real and correct; it is simply not what
this scenario exercises, and exercising it needs an injected mid-write failure.

> **A comment naming the mechanism behind a passing scenario is a claim, and it is the claim least
> likely to be checked** — it agrees with the test, the test is green, and nothing points at it.
> Sabotage the mechanism you named. If nothing reddens, you have named the wrong one, and the one you
> named is uncovered.

That is §4y turned on the reader's own writing: the comment that agrees with you is the moment to go
up a level, and here the comment was one the lane had just written itself.

### And the finding under #947 is that nothing decides

A bulk action's audit row records `{processed, succeeded, failed}` with a null target and no ids, and
the comment justifying it says each record was audited by its delegate. No handler audits, no
delegate audits — in this codebase the per-record audit is written by the **controller**, which the
bulk path does not go through. Same status change to three leads: one attributable, two not.

The lane's framing is the one to keep: it is **not uniform either** — a single entry publish audits
nothing while its bulk form writes a summary — so the finding is not a missing call. It is that
**nothing decides what an action records.**

---

## 4a-tervicies. Shared logic, divergent interface — and the comparison that cannot reach the difference

T30.44, 2026-09-11, on the tax preview (#953).

AC 2 asks that `GET /admin/tax/resolve` "returns the same rate and treatment the checkout engine
would apply for the same inputs — the two must not be able to disagree". The **rate** half is safe by
construction: the admin controller and the checkout context builder call the same `resolveTaxRate`.
The **treatment** half is structurally absent. Measured, Italian shop, German business customer with
a confirmed VAT id:

```
ENGINE  treatment: reverse_charge · taxMinor 0 · reason reverse_charge
ADMIN   200 {"zoneKey":"de","rate":{"name":"DE 19%","components":[{"vat":19}]}}
```

The operator is told 19%. The invoice says 0%.

**The endpoint has no way to be right.** Its querystring is `additionalProperties: false` over
exactly `classKey, country, region, postcode, at` — no customer, no VAT id, no business flag, no
supply kind, and passing a `userId` is a 400. The response schema has nowhere to put a treatment even
if one were computed. The engine's answer comes from `resolveTaxContext`, which reads the buyer's
profile, place of supply, exemptions and the origin/destination pair; the admin endpoint calls one
step of that chain.

> **Two paths can share their core computation and still diverge, because one of them cannot receive
> the inputs that change the answer.** This is not duplicated logic drifting — the logic is shared
> and correct. The divergence is in the **interface**.

And the reason no test catches it is the sharp part:

> **A comparison between the two is invisible to the difference, because it can only be run on inputs
> both can express.** "Admin resolve equals engine rate" passes on every domestic case and never
> reaches the ones that differ.

That is §4a-vicies from the other end. There a symmetric predicate could not fail because both
operands moved together; here it cannot fail because its **domain** excludes every input on which it
would.

The affected set is exactly the interesting one: every treatment that overrides the rate — reverse
charge, export, exemption certificate, digital supply. **Nobody opens a tax preview to confirm the
ordinary path works.**

### A fourth reason a sabotage comes back green: this file cannot reach the branch

T30.39. `accessibleDocument`'s owner-or-admin check survived sabotage because the **admin controller
passes `isCaseAdmin: true` unconditionally** — correctly, since the route already required the
capability. The branch that matters is the user-side one, and `test/integration/case-documents.test.ts`
already owns it. Not vacuous, not redundant, not mis-anchored: **the file under test cannot reach the
branch, and another file legitimately does.**

The right write-up is the one the lane produced — record which file owns the branch, and do not add a
duplicate that would give the repository two tests of one rule.

---

## 4a-duovicies. A contradiction between two locally-correct documents

T30.102, 2026-09-11, on the sitemap (#950).

`robots.txt` says the sitemap is at `<storefront>/sitemap.xml`. The HTML sitemap's canonical says
`<storefront>/sitemap.html`. The index names its shards at `<storefront>/seo/sitemap-en-0.xml`. Three
places, one origin, **two conventions**.

**No test in the bundle can fail on it**, and that is why it was filed rather than asserted: the API
genuinely serves the paths the index names, so every assertion on this side passes. The defect lives
in the gap between two documents that are **each individually correct**, and if the wrong convention
is the real one, every shard 404s and the whole sitemap is worthless while looking healthy from
inside.

> **When two artefacts each describe the same thing correctly by their own lights, no assertion
> inside either can see the disagreement.** The scenario would have to own both, and often one of
> them belongs to a system this repository does not serve. File it; do not invent an assertion that
> cannot fail.

This is the neighbour of §4u — the guarantee that lives elsewhere — with the failure moved outward
again: there the guarantee was in another subsystem, here the _contradiction_ is between a subsystem
and a document about it.

### A set comparison needs its extraction rule stated

AC 2 asks that two formats' URL sets match, "parsed back out of the rendered documents". The obvious
reading is every link in them. The HTML sitemap carries a `<link rel="canonical">` pointing at
itself — deliberate page chrome — so a comparison over every `href` differs by one entry **for ever**
and reads as a defect that is not one.

> **A rendered document contains things that are not members of the set it presents.** State the
> extraction rule where the helper is defined, or the next person writing a set-comparison assertion
> re-derives it, and the version they derive may be the one that passes.

### And a comment can go stale in the safe direction

`sitemap/exclusion.ts` still says _"Entitlement-restricted content is M48 T48.2 and **has not
landed**"_. M48 has landed, the hook is filled, and the file is now wrong about itself. Nothing is
broken — the code does the right thing — but this is the fifth comment this round making a claim the
code does not support, and the first where the claim was **true when written**.

> A comment that describes another team's future work is a claim with an expiry date and no alarm on
> it. When a bundle's premise turns out to be stale in the safe direction, the doc comment that
> shared the premise is usually stale too — check for it and say where it is.

---

## 4a-unvicies. Did the thing you are reporting on actually run?

T30.51, 2026-09-11. Raised by the lane about its own instrument, and it applies to every count in
every report this programme produces — including the ones the coordinator relays.

A vitest area run prints `920 passed, 2 skipped` and the default reporter names only **failing**
files. So a file that silently failed to match the glob — a typo in the path, a rename, a directory
that moved — produces a green summary **indistinguishable** from a correct one. The number is real.
It is a number about a set that does not include your work.

The lane verified from the run's own JSON that its file was among the 57 and contributed its 30
scenarios.

> **A count read off a summary is a claim about a set you did not enumerate.** Before reporting
> "N passed" as evidence for your bundle, confirm your file is in the set that ran and contributed
> what you think it did.

This is the third member of a family the round has now met three ways, and the lane named the
connection exactly: it is _can the state you are asserting against even exist?_ (§4a-septies) asked
of the **harness** rather than the fixture. The other two:

| Costume                                | What the run shows                                               |
| -------------------------------------- | ---------------------------------------------------------------- |
| a test file that no longer parses      | `Tests 1 passed`, failure only on `Test Files` and the exit code |
| a sabotage that stops the app booting  | `17 skipped (17)`, no failures                                   |
| **a file that never matched the glob** | a correct-looking count about a set without it                   |

### And two more from the same bundle

**A freeze must decline a tender without failing the customer's checkout.** The two assertions worth
copying past this surface: the order is still created on the card, and the balance is **unchanged**.
Refusing to spend money is not the same as taking it — a freeze that zeroed the balance would read to
a customer as a confiscation, and would pass any test that only checked "the wallet paid nothing".

**A read that writes, pinned rather than filed.** `GET /admin/wallets/` provisions the customer's
default wallet as a side effect, so the list is never empty and reading a customer's wallets is what
creates their first. Deliberate — it is how "no user without a wallet" stays true. Pinned with a row
count before and after, because **a caching layer, a read-replica route or a HEAD optimisation would
each break that invariant silently, and none of those changes would look like it touched wallets.**
That is the right reason to write a scenario for behaviour nobody thinks is at risk.

---

## 4a-vicies. A symmetric predicate cannot fail when both sides are wrong together

T30.13, 2026-09-11.

AC 1's third clause is "the un-variant route agrees on content type", and the first scenario asserted
exactly that: equality between the two routes' `Content-Type`. Sabotaging the resolved type to a
constant left it **green** — the two routes agreed on being wrong, which is the likely outcome when
they share a code path, and sharing a code path is the usual reason two routes are expected to agree.

This is not any of the catalogued shapes. The scenario was not vacuous, the anchor was not misplaced,
and no second guard intervened. **The predicate itself was symmetric**, so the only thing it could
detect was disagreement, and the sabotage moved both sides together.

> **An agreement assertion needs an absolute assertion beside it.** "A equals B" is worth having —
> it catches drift — but it is not a claim about the value, and a criterion phrased as agreement is
> almost always a criterion about the value.

The same reading applies to any scenario whose assertion is a comparison between two things the
system computes: two routes, two locales, a list row against a detail read, a total against a sum.
Ask what the assertion says when **both** operands are wrong.

### Which layer strips a field can differ by DEPTH inside one response

`publicMenuItemSchema` types the first level and declares `children` as an untyped object array, so
Fastify strips nothing below the root and `toPublicNode` is the only guard for a nested node. The
leak assertion has to walk the whole tree, **and the fixture has to reach depth 2 before it means
anything**.

That is the third refinement of §4a-duodecies in three days: which layer guards a field is not a
property of a lane, an area, a file, or an operation. It is a property of **a position within one
response body**.

### And a property carried in three places survives an edit to one

T30.62: making a stranger's private saved view answer 403 instead of 404 reddened exactly three
scenarios, one per mutating endpoint. So the 404/403 asymmetry — the whole privacy property of a
private view — is enforced in three places. That is §4a-nonies measured: a rule with three
implementations needs its assertion on each, and here it has one, which is why the sabotage was
informative rather than alarming.

---

## 4a-novemdecies. Two fail-opens that agree with each other, and a forbidden scenario that cannot fail

T30.201, 2026-09-11.

### Sixty files, nineteen thousand lines, claiming no endpoints (#944)

`conventions.test.ts` reads a file's endpoints from its `describe` titles and skips a file whose
titles do not parse — `if (claimed.length === 0) continue`, written for helper-style files. The lane
found a 465-line suite over four endpoints claiming none of them, because its titles are
`AC 7 — operator-triggered, on the queue`: real text, a real em dash, no endpoint.

Swept with the registry's own regex: **61 of 94 endpoint test files claim nothing, 60 of them drive
routes, 19,561 lines.**

The two consequences **cover for each other**, which is why nobody has noticed:

- the inventory shows those endpoints as **untested**, so a bundle can be sent to write coverage that
  already exists — it has happened once already in this programme;
- the **write/round-trip rule never applies**, because a file that claims no endpoint names no write
  endpoint.

> The inventory says "no test". The registry says "no rule to apply". They agree, and both are wrong,
> and **there is no state in which anything reports a problem.**

The pattern is legible once seen and impossible to guess: **a suite written before its endpoints were
in the inventory names its sections after acceptance criteria**, which is exactly the shape the
registry cannot read. Fix the titles, not the registry — then close the `continue`, or the next sixty
arrive the same way.

### A forbidden scenario built on a PERMISSION string cannot fail

`asAdminWithout(app, "links.create")` returns the least-privileged role that does not **list** that
string. Roles hold **coarse capabilities**; permissions are expanded from them by the alias layer, so
no role lists `links.create`, the helper returns an actor holding everything, the endpoint answers
202, and the scenario reads that as its 403. The capability is `content:manage`.

> **A `forbidden` scenario whose actor is built from a permission string is inert.** It is the mirror
> of the kit's own note that `asAdmin` resolves the least-privileged role — both fail by giving you
> an actor you did not ask for.

**Swept: 51 call sites, 50 pass a colon-form capability.** One instance, in the lane's own new work,
not a repo-wide problem — and the same sweep found only **two** `expect([401, 403]).toContain(...)`
assertions, the shape that stays true if the admin gate stops running altogether. Both bounded, both
worth knowing rather than assuming.

### And an absence claim no single sabotage can break

The 202 acknowledgement says `id` and `status`. Leaking the requester's id from the controller left
the suite green — the schema declares eleven run properties and strips the twelfth. Declaring it in
the schema while the controller sends a literal is also green. Only both together redden it. That is
defence in depth working, and it means **the scenario is a second floor under the claim rather than
its guard.** The lane's first version of that comment said the opposite and it corrected it, which is
the same repair as §4a-septdecies: fix the account of how you observed it, not the finding.

---

## 4a-octodecies. A cache-invalidation test proves nothing unless the cache was HOT

T30.38, 2026-09-11, on admin menus.

The ordinary shape of an invalidation scenario is: make the admin write, read the public endpoint,
assert the new value. **Against a cold cache that assertion passes with no bust at all** — the read
simply rebuilds from the database and gives the right answer for the wrong reason. Every "we bust the
cache on write" claim in a suite can be written, reviewed and verified this way without testing
anything.

Every invalidation scenario in that bundle reads the public menu **first**, to populate the key, and
only then makes the write.

The lane did not take it on faith. All four `bustMenu` call sites — menu delete, item delete, item
update, reorder — were sabotaged **individually**, and each reddened its own scenario. Against
unwarmed scenarios all four would have stayed green.

> **Warm the cache in the arrange step, or the scenario is a database read wearing a cache test's
> name.** And prove the warming works the only way that can: sabotage each bust separately and watch
> its own scenario go red.

Same family as §4a-quindecies and §4a-septdecies — the assertion looks right, a different layer is
doing the work, and nothing in the run says so. Here the layer doing the work is the **absence** of a
cache entry.

### And two more from the same bundle

**A stale premise, the fourth in one lane.** AC3 asks about "an item pointing at an unpublished or
deleted entry". `MenuLinkType` is `INTERNAL | EXTERNAL | NONE`; there is no entry id on a menu item,
so no item can point at an entry at all. **Check the nouns** before writing the scenario.

**A scenario made unreachable by a schema, and the replacement was better.** A careful scenario for
renaming a menu slug reasoned about which cache key the bust would clear. The schema does not declare
`slug`, so it is a 400 and the section could not run. What replaced it says more: **an immutable slug
is what stops the public cache key drifting from its row**, which is why the bust needs no care about
ordering. A scenario that cannot run sometimes points at a design property nobody had written down.

---

## 4a-septdecies. The green that cannot tell two hypotheses apart

T30.60, 2026-09-11, on notification routing. Reported by the lane as its own mistake, caught before
it reached the issue.

The scenarios asserted `providerMock.send` on both sides of every routing toggle and measured **zero
calls either way**. That reads exactly like a passing test — disabled, nothing sent. It got as far as
the first version of the defect's evidence table.

The baseline was zero too. `notify()` does not call a provider: it renders once per locale, writes a
`QUEUED` delivery row, and **enqueues a job per recipient** — the header at `notify.ts:470` says so.
The provider is called by the worker, which no endpoint test runs.

> **A measurement that comes out the same on both sides of the thing you are toggling has not
> measured the toggle.** Before believing a zero, produce a one.

Two rules follow, and both belong in the kit table:

1. **A toggle scenario must assert the ENABLED side.** "Zero after disabling" is worth nothing
   without "one before". This is the non-vacuity check (§4f) applied to an absence rather than to a
   set.
2. **The observable for a queue-backed path is the ROW, not the call.** Any lane testing something
   that goes through `notify` has this trap waiting: assert the `NotificationDelivery` row and its
   status, not a provider double. The two action endpoints on that surface send **inline**, which is
   what made the difference invisible — one surface, two dispatch models.

The lane corrected the issue's evidence rather than the issue: the defect was unchanged, the account
of how it had been observed was not honest enough. That is the right repair and the rarer one.

### Refuting a hypothesis is a result, and it belongs in the report

The same bundle tested two suspicions and refuted both — an ambient template variable that no event
declares (the append is unconditional, so the default re-saves verbatim) and a stale-row margin that
could surface a retired event (the grouping step keeps only declared group keys, and the fallback
cooperates). Neither was filed. Both became scenarios.

> **A bundle that reports only what it found reads as though nothing else was looked at.** Say what
> you suspected and refuted, and turn it into a scenario so the next reader inherits the answer
> rather than the suspicion.

---

## 4a-sedecies. A suite can be thorough about the mechanism around a value and never supply the value

T30.202, 2026-09-11, on saved searches (#933).

`test/integration/saved-searches.test.ts` is fourteen tests written alongside the feature, and it is
a **good** suite by every ordinary measure. It unpublishes an entry between the save and the run. It
checks the per-user ceiling, the upsert, a stranger's 404, a `filters` value that is not an object,
an unknown filter key, and a retired filter written straight into the row.

Every `filters` value in it is `{}` or deliberately invalid:

```
filters: {}                          ← the shared fixture, used by most tests
filters: { notAFilter: "x" }         ← asserting a refusal
filters: { retiredFilter: "value" }  ← asserting a refusal
filters: "price<100"                 ← asserting a refusal
```

Not one test supplies a filter that should be **accepted**. So the mechanism around the value is
tested from every side, the value itself never arrives, and **the feature's core function has never
run** — which is why nobody noticed that a saved search cannot hold a filter at all: every field
predicate is refused at save and at run, and the only saved search that can exist today is one whose
filters are `{}`, exactly what the fixture supplies.

> **Test every way a value can be refused and you have tested the refusals.** A suite that never
> supplies a valid instance of its central payload has not exercised the feature, however many
> assertions it carries — and its greenness is evidence about the guards, not about the thing they
> guard.

This is not §4a-duodecies, which is about which layer holds a claim. It is about a payload that is
**uniformly degenerate across a whole file**, and the tell is available without running anything:
grep the suite for its central value and look at the distinct instances. One is a warning. All
invalid is a finding.

### And the second defect fails open behind the first

Worth carrying into any fix. `saved-search.controller.ts:57` forwards the stored filter only when it
is a string — `typeof filters.fields === "string" ? filters.fields : undefined` — so the structured
tree the body schema documents is replaced by `undefined`, the clause is dropped, and the run returns
the **unfiltered** set. Today that is unreachable, because the allow-list refuses the row before it
can be stored.

> **Fixing the first defect converts a refusal into a silent widening**, which is the one failure a
> saved-search feature must not have. A repair that stops at the visible defect ships the invisible
> one.

---

## 4a-quindecies. Three from the media library, and one correction to the restore rule

T30.37, 2026-09-11.

### A leak assertion over `res.json()` tests the SCHEMA, not the mapper

Adding `storageKey` to `toAssetDto` left the assertion over the JSON body **green** while the
assertion over the DTO failed — fast-json-stringify strips every property the schema does not model.
The schema's own source already carries the same fact from the other side: omitting `focalPoint`
would silently delete it from the wire while every service-level test kept passing.

> **A PII or credential check written only against `res.json()` proves the schema is right and says
> nothing about the code that built the object.** Assert **both layers**: the DTO the mapper returns,
> and the body the client receives. They fail for different reasons and neither implies the other.

That is the practical form of everything this round has found about schemas (§4i-bis, §4a-duodecies,
§4a-terdecies), and it bites at the **assertion** rather than at the sabotage.

### A fourth independent arrival at the two-guards shape

Upload dedupe is defended twice — an early return when the checksum already has a row, and a P2002
recovery handing back the row that won the race. Disable either, everything stays green. Disable
both, two tests redden. The lane's response was right: **write down the observable contract, with no
claim about which layer produced it.** Four lanes, four surfaces, two days (§4q).

### 🔴 The restore rule differs by tracked state, and only one of the two is dangerous

`git checkout -- <path>` on an **untracked** file fails loudly:

```
error: pathspec 'untracked.txt' did not match any file(s) known to git
```

That is the safe case, and a new test file is untracked until its first commit. The dangerous case is
the one already in this contract, and un-skipping is exposed to it exactly as sabotaging is: a file
**committed once and edited since** is restored to the commit, and everything after it is gone. The
rule is unchanged and now covers a second activity — **commit before you un-skip, not only before you
sabotage.**

### And a fixture that measured the wrong guard, caught before it became a wrong issue

The first size-cap scenario lowered **every** cap in the policy to 50 bytes and recorded the 413 as
the policy's refusal. It is not: the outer ceiling is the maximum over `maxBytes` and every kind's
cap, so lowering all of them drops the ceiling and the **multipart parser** answers before the policy
is consulted. The per-kind path was never reached, and "the cap returns a generic error" would have
been a false issue. Reading `policy-enforcement.ts` rather than trusting the probe is what caught it
— the second time in one lane that a probe answered the question that was asked rather than the one
that was meant (§4a-undecies).

---

## 4a-sexdecies. A sweep whose attribution can return "unknown" reports a clean instance

W6.23, 2026-09-18, on the asset-reference registry (#910). The seventh fail-closed registry, and
the first whose SCANNER was the defect.

`test/endpoint/_meta/asset-reference-guard.test.ts` sweeps every call to
`findAssetById`/`findAssetsByIds` outside the repository, attributes each to the function that makes
it, and requires a written classification per site. The first attribution was a brace-depth walk —
chosen deliberately, because "the nearest declaration above" is obviously wrong for a helper
declared further down the file and TypeScript hoists.

It returned `null` for **seven of twenty** sites. Each was skipped with `if (!owner) continue;`, and
the suite passed. Among the seven was `resolveAttachment` — one of the two doors the registry exists
to guard.

> **Depth accounting over TypeScript drifts on object literals, generics and braces inside strings,
> and when it drifts it does not fail. It carries a stale name, or none — and `none` was a
> `continue`.**

Three rules come out of it, and the third is the general one:

1. **An unattributed row is a FAILURE, never a skip.** A sweep that cannot place something has found
   something it does not understand, which is exactly when it must speak.
2. **Cross-check the population against a source the sweep does not share.** The grep that motivated
   the registry said twenty; the sweep said thirteen; nobody would have compared them if the
   assertion had not been about the list's CONTENT. Compare the count. See
   [[measurement-cross-check]].
3. **Prefer the crude attribution you can verify by hand to the clever one you cannot.** The
   backward scan was right for all twenty, checked one by one against the files. Its known weakness —
   a call inside a helper declared below its caller is attributed to the caller — is covered by a
   second invariant instead: one read per classified function, so a read added inside a function the
   registry already names fails on the count even though the key is unchanged.

## 4a-quindecies. A leak assertion on a serialized response cannot see a widened DTO

W6.22, 2026-09-18, on the public form descriptor (#821). The sabotage that reddened nothing.

`POST /admin/form-fields/` S8 asserts that the unauthenticated `GET /forms/{slug}` carries exactly
eleven keys per field — no `config`, no `uploadPolicyKey`. To prove it discriminates, the obvious
sabotage is to make `toPublicFormDTO` carry the key. **S8 stayed green.** Fastify serializes that
route through `publicFormSchema`, and a response schema **strips every property it does not
declare**. Nothing leaked, so nothing could be observed.

> **The DTO is not the surface. The schema is.** A leak needs both halves — the mapper to produce
> the value and the schema to let it out — so a sabotage that moves only one of them measures
> nothing, and reads as a passing guard.

Which cuts both ways, and the useful half is the second:

- As a **sabotage**, it is incomplete: widen the mapper _and_ the schema, or the control proves
  nothing about itself.
- As a **guard**, S8 is honest — it pins the surface, which is the thing a client sees and the thing
  a leak reaches. It simply must not be read as a guard on the mapper. A future author who adds
  `config` to `toPublicFormDTO` for some internal reason will find S8 green, and S8 is right.

The general form: **when a framework filters the output, an output assertion is a guard on the
filter's declaration, not on the code that fed it.** The same holds for a `select` in a repository,
a `pick` in a serializer, and an allow-list in a view model. If the property you actually care about
is "this code does not compute the secret", assert it where it is computed; if it is "the secret does
not leave the process", assert the response — but do not let one stand in for the other, and say in
the scenario document which one you wrote.

## 4a-quaterdecies. A guard tested with an input the production path never produces

T30.50, 2026-09-11, on the admin order workflow (#930). A new shape — not the response-schema one,
not the enforced-twice one.

`test/integration/order-workflow.test.ts` already contains _"an admin without the transition's
capability is refused"_, and it is **green**. It calls `transitionOrder` directly, constructing an
admin actor. The endpoint real admins use calls `advanceOrderStatus(id, body)` with **no actor**, and
the service falls back to `{ kind: "system" }`, for which `permitted()` returns `null` without
consulting `allowAdmin` or `requiredCapability` at all.

> **The test built the input the guard wants. The caller builds a different one.** So the guard
> passes its exam every run and never executes on the path that matters — and the suite reports
> the access control as covered.

This is not §4a-sexies. There, the layer under test _could not produce_ the defect. Here the layer
can, and the test simply hands it the argument that takes the other branch. It is closer to the
fixture that never reaches the layer it names (§4p), one level up: the fixture is the **actor**.

**Measured from the other direction in the next bundle: deleting `permitted()` entirely changed no
endpoint result.** All fifty-eight scenarios stayed green. The check is already inert on that
surface, so removing it is invisible to every scenario that goes through the API — and the four that
would have caught it are the skipped ones, because they describe behaviour that does not exist yet.

> **A guard can be dead code from one entry point while a service test proves it works from
> another.** The service test is not wrong; it is answering a different question, and nothing in
> either suite says the two entry points disagree.

**The check that finds it:** for any guard whose behaviour depends on _who is asking_, ask where the
actor comes from **in the route**, not in the test. If the test constructs it, the test has assumed
the thing under test.

**Swept, because one omission is a bug and two is a pattern.** Every call into the order workflow
from `src/controllers/` and `src/routes/` — there are exactly two, both in
`admin-order.controller.ts`, and **neither** passes an actor: the status change at `:104` and the
**refund** at `:122`. Both hold `request.user.userId` and use it two lines later for the audit row.
Every other `{ kind: "system" }` in the codebase is a real system caller — the Stripe webhook,
settlement, auto-transitions, draft expiry.

### Third comment this round that states a guarantee its caller does not keep

`order-admin.service.ts:98`: _"Without a named actor this is trusted back-office code … the route
layer passes the real admin and their capabilities."_ It does not. The others are #909, where
`consent.ts` names the newsletter row as **the record** of consent that a public endpoint can
rewrite, and #901, where the spam mask's comment names itself an anti-oracle that the edit path
defeats.

**A fourth instance adds a variant: the comment is ACCURATE, and becomes false only when asked about
a different path.** `wallet.repository.ts` lists "drift-proof" among the subsystem's properties and
carries the guard that earns it —

```ts
// Drift guard: the cached balance must equal the recomputed ledger sum.
if (wallet.balanceMinor !== settled)
  throw new ConflictError({ messageKey: "wallet.balance_drift" });
```

— on the **write** path only. So the invariant is defended where it is established and trusted where
it is displayed. Drift is caught on the next balance-changing operation and shown to everyone who
looks until then; for a frozen, dormant or under-investigation wallet — exactly the ones somebody
reads during reconciliation — the write path never runs at all (#943).

"Drift-proof" is true of the ledger. It is not true of what the API returns. **A property claimed for
a module is a claim about the paths its author had in mind**, and the reader supplies the rest.

> **A comment describing what a caller will do is a specification with no enforcement.** When one
> says "the layer above passes X", that is the first place to look, not the reassurance it reads as
> — and §4y's rule applies with it: the comment that agrees with you is the moment to go up a level.

---

## 4a-quaterdecies. A cache assertion in a file that stubs the cache is a no-op

W6.13, 2026-09-18, on #871 — and the sabotage is the only reason it was noticed.

The repair made a term removal bust its taxonomy. The scenario for the sibling path — the field-driven
reconciler, whose blind spot is a **detached** TAXONOMY field — was written in
`test/integration/taxonomy-field.test.ts`, warmed the public term page, made the change, and asserted
the page had dropped the entry. It passed. It also passed with the repair removed.

That file stubs the connection the cache is built on:

```ts
vi.mock("../../src/lib/queue/connection.js", () => ({ createRedisConnection: () => null }));
```

`bustTaxonomy` returns immediately when there is no client, and so does every `set`. Nothing was ever
cached, so nothing could be stale, so "the page dropped the entry" was true before the write and
after it and would have been true with the busting deleted entirely. The assertion was well chosen —
it read the public page rather than the join table, which is the rule this document already keeps —
and it was made in a room with the lights off.

The scenario moved to `test/endpoint/admin/entry-prices-specs-terms-translations.test.ts`, which
mocks the queues and not the connection, and the same sabotage fails it alone. What stayed behind is
the half that file CAN prove: the join rows go.

> **The rule:** before asserting that an invalidation happened, check that the thing being invalidated
> exists in that test's process. A cache, a queue, a mailer and a search index all degrade to silent
> no-ops by design, and every assertion about a no-op is green. The cheap check is the file's own
> `vi.mock` header; the honest one is the sabotage.

## 4a-terdecies. A credential mask cannot be asserted by searching for the plaintext

T30.59, 2026-09-11, on notification channels — and it is not local to that lane.

The obvious scenario for "the secret is masked" is `expect(res.body).not.toContain(SECRET)`. On a
secret-boxed column it **cannot fail**. The lane sabotaged `maskConfig` to copy the secret straight
through and the assertion stayed green everywhere, because the plaintext is never at rest: what
leaked was the **secret-box blob**, which contains none of the characters being searched for.

The assertion that caught it was the absence of the **field name**.

**Applied to a second lane the same day, it found two dead assertions in shipped work.** T30.42's
carrier suite had four scenarios asserting the mask; **two had only the plaintext search** and could
not fail. The other two also happened to assert the absence of `v1:`, which is what had actually
fired in the lane's original sabotage — so the sabotage looked like it was proving the masking while
half the instrument was dead. Rewritten shape-wise, the both-layers sabotage now reddens **four**
scenarios instead of two, each naming the path it found the blob at.

> **Where a column is encrypted at rest, a plaintext search asserts nothing and always passes.**
> Assert the field's absence from the serialised body, not the value's. And then **match the shape, not the
> literal**: a test hardcoding the secret-box prefix `v1:` goes inert the day the prefix becomes
> `v2:`, silently, in exactly the same way the plaintext search was inert. Assert `v\d+:`, and assert
> the **key's** absence anywhere in the object tree beside it, so two independent things can fail. Any lane asserting a
> credential mask over a secret-boxed column — carrier credentials, export destinations, payment
> provider settings, channel config — has the same trap waiting.

This is §4a-septies again in its third costume: _can the state you are asserting against even
exist?_ A plaintext secret in a response body cannot, so a test hunting for one is looking for
something the system has no way to produce.

### And an addition, not a deletion, is what disables the guard here

Two surfaces in one round reached the same place from opposite directions. On carrier credentials
(T30.42) the **schema** is the guard and the mapper is not under test; adding `credentials` to
`carrierSchema` removes the masking while reading as a feature. On notification channels the
**mapper** is the guard and the plaintext assertion is inert. Same claim, two surfaces, and the
instrument differs on each — see §4a-duodecies and the census in §4i-bis.

---

## 4a-duodecies. One scenario, two surfaces, opposite meanings

T30.171, 2026-09-11, closing lane L4.

The buyer's-library PII scenario is held by the **response schema**, not by the mapper it appears to
test: adding a token hash and an email address to the mapper left it green, and only breaking both
turned it red. The identical scenario written against the UGC surface in the same lane means the
**opposite**, because those responses declare `additionalProperties: true` and nothing is stripped at
all — there the mapper is the whole guard.

> **A green leak scenario proves the mapper correct on one surface and proves nothing on another, and
> the two scenarios can be textually identical.** Only the endpoint's own schema says which you have
> written. Only the endpoint's own schema says which you have
> written. Say so in the scenario document, because the next reader will copy the test and inherit
> the wrong meaning with it.

**And it can differ between two endpoints in the same file.** T30.11: the reverse-relation list's
response schema is complete, so it strips whatever a mapper adds — the schema is the guard. The spec
sheet declares `groups` as `items: { type: "object", additionalProperties: true }`, so nothing inside
a group is stripped — the schema is not the guard, and only an assertion over the **key set** can
fail. Both leak assertions in that file are written over key sets for that reason. So "which layer
guards this" is not a property of a lane, an area or a file; it is a property of **one operation's
schema**, and it has to be looked up each time.

Also from that bundle, the honest form of "nothing filed": the surface already carried 539 lines of
adversarial coverage against the same eight criteria, so the bundle's real work was the status-class
matrix around it plus one extension — the 404 identity across all four reasons an entitlement can be
invisible, asserted **against each other** rather than each against 404. The scenario documents carry
an audit table mapping every criterion to the test that already proves it, **so nobody writes the
third copy**.

---

## 4a-undecies. Three habits from one bundle, in descending order of what they cost

T30.36, 2026-09-11, on admin spec groups and keys.

### Before filing "this needs a decision", look for the sibling surface that already decided it

#902 — a SELECT key's option set can be shrunk under stored values, leaving an entry whose spec tab
loads and refuses to save — read as a design question until the lane opened
`test/integration/field-sets.test.ts`. That surface had already answered it, in a header that records
**three** decisions over the same kind of stored answer:

> _"**loses** one: refused while entries still answer it, forced explicitly, audited when forced —
> and the values are RETAINED and become unreachable … 🔴 **retypes** one: refused outright, with no
> force path."_

So #902 is not a decision, it is a **port** — and the precedent is finer-grained than the issue was:
removal is forcible with the values kept, retyping is never forcible. Shrinking an option set is the
first shape, not the second.

> **A repository this size has usually solved your problem somewhere.** Grep the test suite for a
> sibling surface before escalating a defect as a decision. Filing it as a decision costs the owner a
> judgement they already made, and the second answer will differ from the first in some detail nobody
> notices.

### A probe answers the question you asked, not the one you meant

The lane wrote in a scenario document that an empty spec group reaches the public sheet, on the
strength of a probe whose group **happened to have a key in it**. The code reads
`if (keys.length > 0) groups.push(...)`. The test caught it; the probe had not.

> **A probe that confirms what you expected is the one to re-read** — the case you constructed may
> not be the case you named. Same failure as §4y, one instrument over: there a comment agreed with
> the reader, here a probe did.

### Two skip disciplines, and the difference is visible at review

- Behaviour is a **fault** (#902, #903, #885) → skip a test asserting the **correct** behaviour, with
  the issue linked. It goes green on the day of the fix, with nothing to invert.
- Behaviour is a **contract question** rather than a fault (#912, #913) → do not skip, because that
  leaves the surface untested. Assert what the system does today, with a comment pointing at the
  issue, so a repair has to come past the assertion.

And the verification that makes the first honest: the lane **un-skipped all seven at once and ran
them** — 7 failed, 42 passed. A skipped test can rot into one that would pass anyway, and then the
skip is hiding nothing and pointing at a defect that may already be gone. Run them before you ship
the skips.

---

## 4a-decies. When the contract lives BETWEEN two responses

T30.170, 2026-09-11, on the first-run tour.

Most of this bundle's scenarios are two-phase: read the tour, change the content the way an editor
would, read it again. The criterion is not what either response says — it is that **progress survives
re-authoring**, which no single call can express.

The proof is the sabotage. Replacing the authored step key with the entry id — the shortcut the
service's own comment exists to refuse — turned **ten of twenty-two** scenarios red, every criterion
about re-authoring among them. A suite of single-call tests would have reported that implementation
correct, because each call in isolation answers perfectly.

> **Any bundle whose subject is content that gets edited after people have used it wants two-phase
> scenarios.** Progress, saved views, drafts, bookmarks, cursors, dismissals, consent — the contract
> is what happens to the first response after the world moves, and it is invisible from either
> response alone.

### And a stated contract can be overridden one layer down

Same bundle: the tour is silently truncated at twenty steps. The spine is read with the shared entry
lister and no page size, and `listEntries` ends `take: params.take ?? 20`. The truncation is
invisible because the total counts only the steps that were shown, so the tour still reaches "full"
completion — and steps past the cut are **uncompletable**, since the write checks the same truncated
spine and answers 404 for a step the editor can see in the panel.

The response schema states the opposite in as many words: the tour is deliberately not paginated and
the bound is authorial. So a contract declared at the top is reversed by a default at the bottom, and
nothing in between says so (#916).

**Swept, because a shared default is a class if more than one caller relies on it.** Of the five
callers of `listEntries` outside its own repository, four pass a bound and one does not — the
onboarding service. One instance, not a pattern. But the shape generalises to any endpoint whose
contract is "all of them": **ask what the repository does when the caller says nothing**, because a
helper's default is the answer that ships.

Found by asking what the endpoint does at its own stated boundary, on an instance where no tour has
twenty steps. That is the cheapest kind of finding and the easiest to skip.

---

## 4a-nonies. A rule deliberately duplicated needs its tests duplicated too

T30.10, 2026-09-11, on the public content read contract — the inverse of §4a-bis-2.

M28 T28.5 says a locale with no translation is refused, never silently served in the default
language. The lane sabotaged one route's lookup to fall back to English: three of that route's
scenarios reddened and **the composed page's stayed green**. That reads as a weak test on the page.
It is not.

The rule has **three** implementations in `content-read.service.ts`, and they are deliberate.
`assertReadableEntry`'s header says so outright:

> _"🔴 The SAME three refusals `getPublishedEntry` makes, in the same order, so there is one answer
> to 'may this caller read this entry' rather than two that drift. … must not be tempted to write a
> cheaper check that is subtly more permissive."_

`getPublishedEntry`, `getPublishedEntryByUrl` and `assertReadableEntry` each enforce it, and the
routes divide between them — the composed page calls the first, the URL resolver the second, the
depth beacon the third. So a sabotage in one **cannot** redden another's scenarios, and until this
bundle only one of the three had endpoint-level coverage at all.

> **§4a-bis-2 says a shared implementation is not a shared test. This is its mirror: a shared RULE
> with unshared implementations needs a test per implementation.** A codebase that duplicates on
> purpose to stop drift has, until you write those tests, only a comment holding the duplication
> together — and a comment does not fail.

The right response is what the lane did: assert it on every surface, and write the reason into the
scenario document so the apparent redundancy is not trimmed later by somebody who sees three tests
of one rule.

### Assert the matrix, not the cell

Same bundle, second technique. `urlEncode` is unique per `(type, locale)`, so a Persian url-key sent
with **no** language hint is a 404 — which, met on its own, reads exactly like a defect: the key
names one entry, so why must the caller also say the language? Because it names one entry _within a
locale_, and `Accept-Language: fa` alone resolves it, so only a caller sending no hint at all is
refused, and the refusal carries the alternatives.

The lane asserted the whole five-row matrix in **one** scenario rather than five cases.

> **When one cell of a behaviour looks wrong in isolation, assert the matrix, not the cell.** The
> shape is only legible together; the cell alone is what somebody files. This is §4a-septies'
> reachability question answered by construction — the scenario documents the design instead of
> leaving the next reader to rediscover the near-miss.

### A forgery must PARSE

Two preview-token cases the service-level suite lacked: an expired token, and **a tampered signature
that still parses** — one byte of the HMAC flipped so the payload decodes and only the comparison
disagrees. A garbage token is refused by the shape check before the signature is ever examined, so it
proves nothing about verification. **A real forgery is well-formed**, and a scenario that sends
rubbish is testing the parser. All four failure modes return an identical 401, because "your token is
expired" tells the holder the slug is a real draft.

---

## 4a-octies. A double more CAPABLE than the real dependency proves a property the system does not have

T30.55, 2026-09-11, on the admin reply path.

The `endpoint-testing` skill already carries the opposite failure: a queue double that is too
**permissive** accepts a payload BullMQ would reject, which is how BUG-NOTIFY-01 survived a green
suite for months across 193 files. This is its mirror and it is more insidious.

AC 1 asks that a failed send not lose the reply. The lane doubled `notify` so the enqueue **throws**,
asserted a 5xx and an unstamped reply, and the scenario passed. Then it read the real function:

```ts
} catch (err) {
  // The fail-safe boundary: nothing about delivery ever reaches the caller.
  logger.error({ eventKey, err }, "notify() failed");
}
```

`notify()` swallows everything. The whole body is inside that try/catch, with each route dispatch
wrapped again. **The state the scenario constructed — a `notify` that propagates — cannot occur.**
The test passed, described a real-sounding failure mode, and proved a property of the double.

> **A double may be less capable than the real thing, never more.** Too permissive, and it accepts
> what production rejects. Too capable, and it produces failures production cannot. Both come back
> green, and the second is worse because the scenario reads as a careful negative-path test.

This is §4a-septies asked of a test double instead of a database row: _can this state exist?_ Same
question, same failure, one layer over.

The repair is the part worth copying. The clause is satisfied **by construction** — the reply is
committed before the send is attempted — so the scenario now pins the **ordering** (no refactor may
move the write after the send) and says in as many words what it does not prove. An honest scenario
about a guarantee that holds structurally beats a dramatic one about a failure that cannot happen.

### And the swallow has a consequence of its own

Because `notify` never throws, `stampReplyEmailed` runs on every path: no channel configured, SMTP
refusing, the event disabled, the worker never picking the job up. `emailedAt` therefore records the
**hand-off**, not the delivery, and an operator reading "emailed at 10:03" has been told the customer
has it. The row that knows better is `NotificationDelivery`, which the submission detail does not
join (#915).

> **A fail-safe boundary converts a failure into a silence, and any column stamped after it records
> an attempt while being named for an outcome.** Look for the stamp on the other side of every
> `catch` that exists to protect a caller.

---

## 4a-septies. Before filing against a state you constructed, prove the product can reach it

T30.9, 2026-09-10, on the catalogue read path — a critical issue that was half-written and correctly
never filed.

Criterion 4 asks that a product scheduled for the future be absent from every list and 404 on detail.
The lane built one the obvious way — `status: "PUBLISHED"` with `publishedAt` set to tomorrow — and
measured it served in the product list, counted in the facet totals, listed under its house, and
answering 200 with its full price. For a luxury catalogue that reads as an unreleased launch leaking
before its date, and the evidence was real: the requests were real, the responses were real.

It is not a defect. Scheduling in this codebase is **`scheduledPublishAt`** plus a sweep that flips
`status` when the date falls due, so a scheduled product is a `DRAFT` and is correctly invisible.
`publishedAt` records when publication happened; it is not a gate, and no public predicate consults
it.

> **A sabotage asks "can this test fail". A finding from a hand-built fixture needs the opposite
> question: "can this state exist".** Both fail the same way — a confident, well-evidenced, wrong
> conclusion — and a wrongly filed critical costs more than a missed one, because somebody spends a
> day on it and the next real finding from that lane is read differently.

### 🔴 And answering "can this state exist" is harder than it looks

The lane settled it by reading the **write** path rather than re-running the read, which is the right
move: does any body schema accept this field, does any service ever write it to a future value, does
anything else treat it as a visibility gate. Three noes.

Two of those three were right and one was not. `src/services/import/definitions/entries.import.ts`
accepts **both** `status` and `publishedAt` from an import file and writes them together — line 359
for the status, 361 for the date, with no bound on it. So the row **is** reachable, through the
import surface, and "no writable body schema" was a claim about the API rather than about the
product.

The conclusion survives — `publishedAt` is a record and `status` is the gate, so a reachable row is
still not a leak — but the difference between _unreachable_ and _reachable and harmless_ matters:
the next person who checks reachability the same way will find the import path and read the
dismissal as wrong.

> **The write surface is not the body schemas.** Importers, seeds, sweeps, admin backfills and
> webhook handlers all write rows, and each is a way for a state to exist that no request could
> produce directly. Ask what writes this column, not what accepts it.

---

## 5. A hand-written list is a claim about the schema — and the schema is not always the right source

**Derive it. But derive it from what the operation actually addresses**, which is not always the
model layer.

M53, 2026-09-02, on `resetDatabase()`'s truncate list. The coordinator derived the answer from
Prisma's model metadata and got 175 tables and one survivor. The lane derived it from **`pg_class`**
— the Postgres catalogue — and got **182 tables and two**, because `TRUNCATE` addresses _tables_, and
one of them (`_prisma_migrations`) has no model behind it at all.

Same conclusion, better instrument. **`_prisma_migrations` is exactly the row you must never
truncate** — emptying it makes Prisma believe no migration has ever run — and no model-derived list
could have told anybody it was there.

So the rule has a second half: _a hand-written list is a claim about the schema_, **and a derived list
is a claim about whatever you derived it from.** Ask what the operation reads. `TRUNCATE` reads the
catalogue; a privacy classification reads the models; an endpoint gate reads the route table. Deriving
from the wrong one is a subtler version of writing it by hand.

**What stays hand-written is the exception list, and it earns that by carrying reasons.** M53's
`NEVER_TRUNCATED` has two entries, each with the reason it is there — which is the only part of a
derived list that should be authored, and the part that must not be silently swallowed by the
derivation.

**Four instances this round, and the fourth is in the test harness itself.** `resetDatabase()`
truncates a hand-written list of **131** table names; the schema declares **235** `@@map`s. Most of the
gap is fine — `CASCADE` follows foreign keys — but **a table with no foreign key at all is named by
nothing and cascaded to by nothing, so its rows survive every reset** (#684).

The symptom is why it matters: a leftover row collided with a fixture, a receipt was silently
deduplicated away, and **a different test failed on an unrelated count.** The failure points at the
wrong file.

The other three were `Setting`/`RoleAssignment`/`RoleCapability` as the id-less tracked models (M42),
"nine models have no `id`" when the answer was twelve (M49), and the organisation-scope exemption
(#679). Same disease every time: prose or a literal standing in for a query nobody ran.

M42 hand-wrote the three tracked models that have no `id` — and got it wrong on the first run, having
missed `RoleAssignment`. A schema-derived test caught it within the minute. If you find yourself
typing a list of models, columns or tables into a source file, derive it from the schema instead, or
add the test that checks your list against the schema. Only the schema is entitled to make a claim
about the schema.

### 5a. The derivation was right and its INPUT was half the corpus

T30.58, 2026-09-10, on `test/unit/setting-overrides.test.ts` (#812).

That file is the pin that makes the opt-out override model safe: a key is tenant-overridable unless
somebody denies it, so the overridable set is frozen in an `expect(...).toEqual([...])` and a newly
registered setting arrives as a line in the diff. It derives its corpus rather than hand-writing it,
which is the rule above, and it does so by parsing the seed **source**, which is the second half of
the rule — the specs live inside a function, so there is no constant to import.

It reads `prisma/seed/settings.ts`. There are two seed files that register settings. The other,
`prisma/seed/security.ts`, contributes eight rows — the anti-automation thresholds, the sign-in-risk
policies, the WebAuthn identifiers, and a CAPTCHA secret — all in a group the classification has
never heard of, and all therefore tenant-overridable with no diff line to say so.

The test's own title is `"classifies every seeded key, and the overridable set is PINNED"`. Nothing
was wrong with the derivation. **The corpus it derived over was half the corpus**, and a set that is
consistent with itself reports success either way: every key it found was classified.

Two things generalise:

> **A derived list is a claim about its INPUT, and the input needs the same scrutiny as the method.**
> `readFileSync(one_path)` looks like derivation and is a hand-written list with an extra step — the
> hand-written part is the path. Glob the directory, or assert the file count, so adding a second
> source file fails the pin instead of quietly widening the blind spot.

> **A registry's title is a claim, and nothing checks it.** "every seeded key" was prose. Where a
> guard's name says _every_, add the assertion that says how many — a bare count of the corpus, pinned
> — so the reach is pinned alongside the contents.

The same round produced the shape's twin, in the prose beside it. `INSTANCE_ONLY_GROUPS` denies a
group called `auth`, and its stated reason ends "…and the CAPTCHA secret lives in this group". No row
in the codebase is ever created with `group: "auth"`; the secret is in `security`. So a denial with a
careful, specific, checkable reason was protecting an empty group — and read, to every reviewer since,
exactly like one somebody had verified. **A reason that names a concrete row is a testable claim.
Test it, or the reason is decoration that outranks the code.**

## 6. The green gate — TEN commands, each unpiped, each with its own exit code

```bash
GATE_LOG="/tmp/gate-$(basename "$(git rev-parse --show-toplevel)").log"
TEST_WORKERS=5 npm run gate > "$GATE_LOG" 2>&1; echo "EXIT=$? · log=$GATE_LOG"
npm run gate -- --list    # the ten, and where each one runs
```

> The log path is derived from the worktree, not fixed. `/tmp/gate.log` is ONE path and a
> round has five worktrees writing to it: the second writer wins and the loser is left reading
> a **coherent log about somebody else's branch** — which is worse than no log, because there
> is nothing to notice. An mtime check does not catch it either; the colliding writer is
> writing now too. Uniqueness of the NAME is the test (M52, round 8).

The ten are `scripts/gate/definition.ts` and nowhere else (#698). `.gitlab-ci.yml` invokes it,
`test/unit/gate-definition.test.ts` fails if a command reaches one and not the other **in either
direction**, and the runner names the step that failed rather than leaving it in a log.

> 🔴 **This heading said "six" for a whole round of five parallel lanes, and it was wrong the whole
> time.** `gen:collection:check` (`.gitlab-ci.yml:220`) and `spec:diff` (`:253`) were run by nothing
> but the pipeline, and `gen:index:check` (`:221`) arrived later still. Every lane's local gate
> reported the same green as one that had run them, and the first thing it cost was a merge-time
> failure on a lane that had done nothing wrong. **The local list is the one that lies, and it lies
> in the direction of "you may push."** #698 has since made the list singular, which removes the
> counting error and not the reporting one: a lane that reports "all seven static commands green"
> has told you about its own gate, not about the gate. The runner names each step and its exit code
> — quote those.

### A standing expected red is a defect in the gate, and it took four runs to teach the habit

Measured on 2026-09-04, on the author of this document. Seventeen commits went into this file in one
evening and none ran `format:check`, so `main` failed that step continuously. Every lane reported it
correctly — _"the two coordinator-owned docs, deliberately untouched, **as before**"_ — and one of them
said afterwards, unprompted:

> "I ran that gate four times tonight and read the exit 1 as fine every time, because I was carrying
> _which red to ignore_ in my head."

**Four runs.** That is how long it takes for a known exception to become a reading habit, and the habit
does not distinguish the known red from the next one.

> **A gate step that is expected to fail is not a gate step.** Fix the cause the day it appears, even
> when it is cosmetic and even when it is nobody's feature — especially then, because a red that
> belongs to no lane is the one everybody learns to step past. If it genuinely cannot be fixed now,
> it is not "expected", it is **an open defect with an issue number**, and the gate should be green.

The asymmetry that makes this worth its own rule: the cost of the red was zero (column alignment in a
markdown table) and the cost of the habit was three lanes' attention on every run, for an evening,
with the next real failure inheriting it.

### Why the full gate, when the targeted runs are green

Four lanes hit this on the night of 2026-09-02, and M55 stated the reason better than the rule did:

> **A lane's targeted runs are chosen from what it changed, and the guards that matter are the ones
> nobody would think to name.**

Its sharpest case was not a late-breaking interaction at all. The input-bounds ratchet (#532) found
**17 unbounded request inputs** introduced _three tasks and many hours earlier_ — because **no targeted
run of a coupon milestone touches `test/endpoint/_conformance/`.** Eight sets of green targeted runs
had said nothing about it, and would have gone on saying nothing. Three of that lane's four gate
failures had nothing to do with the task that broke them.

The others that night: a suite whose own summary line said `6481 passed` while the **exit code** was
the only thing that disagreed; and a composed-page contract that caught a field resolved on a path its
author had never considered.

So the gate is not insurance against rare interactions. It is the only thing that runs the guards you
would never think to select.

**And when a golden master genuinely changes: regenerate, then READ THE DIFF.** M55's was `+12` lines,
four occurrences of one object, nothing else — confirmed rather than assumed. _Regenerating without
reading the diff blesses whatever else drifted_, and a golden master is exactly the artifact where
that goes unnoticed.

### The worktree belongs to the run

Not merely _do not start a second suite in it_ — **do not edit it either.** M53 started MR 2's gate,
then switched the worktree to another branch and began work while the run was in flight. Vitest
picked up files that changed underneath it, and the run reported `EXIT=1` on a test that **was not on
the branch being measured**.

That red measured a tree that never existed as a commit. It is indistinguishable from a real failure
in the log, and it was nearly reported as one. The rule is therefore about the whole working tree for
the whole duration:

- one run, one worktree, no edits, no branch switches, no `git checkout` of any kind until it lands;
- if you need to work while a gate runs, work somewhere else or wait;
- a red whose failing file is not on the branch under test is this trap, not a finding — check that
  before you debug anything;
- **and the cheapest moment to break a run is the moment you notice you will have to.** R7-A killed a
  gate at `lint` rather than let it finish, having spotted that an issue reference belonged in the
  merge request's opening rather than the table at line 410. Stopping forty seconds in costs one
  restart. Noticing after a green run costs either a dishonest push or the whole run again — and the
  first of those is what people actually do. Record the gated sha to a **file** before the run starts,
  so what you push and what you gated can be **compared** rather than remembered.

And the corollary M53 got right: **do not report a result you have reason to believe but have not
seen.** The pre-rebase run of identical content was green and the rebase brought in one docs-only
commit, which is good reason — and still not a green run.

**This block used to spell the commands out, and it spelled out six of ten** — the same defect the
heading above carries, one screen apart, which is how a document disagrees with itself. Run
`npm run gate`. `npm run build` is in it and is the one most often skipped by hand; CI does **not**
run `format:check`, so a formatting failure only ever surfaces locally.

### A lint rule can reason about CODE POINTS, not about how you wrote them

M61, building the Persian fold: `no-misleading-character-class` kept firing on a class it had already
escaped. **The rule reasons about the code points the class matches at runtime, not about the source
notation** — and escaping only ever changes the second. The actual cause was that **tatweel, a base
character, sat adjacent to combining marks inside one class**; the fix was `(?:ـ|[ً-ْ])`, with tatweel
alternated **outside** it.

The same family as everything else in this section: **the instrument is looking at a different thing
than the author assumes.** When a lint rule will not be satisfied by the change that "should" satisfy
it, the question is not how to phrase the escape — it is what the rule is actually reading.

### Two operational facts about running the gate, both learned the hard way on 2026-09-05

**The full gate exceeds the shell's ten-minute command ceiling. Run it in the background.** M62a lost
half an hour to this: a foreground invocation was killed mid-suite, and a run killed mid-suite looks
like a suite failure at first glance rather than like a timeout.

**And echo the sha into the log's first line.** M62a did this on its re-run and it is better than the
rule asks for: a receipt that names what it measured cannot be misread later, and it removes the one
thing that makes the tree-moved-under-the-run trap possible — a run and a tree associated only by
memory.

**Two full suites on one box is not merely slow — it manufactures reds.** M62a discovered M61's suite
running concurrently when it killed its own and found the surviving vitest processes were not its own.
Contention is the condition under which planner- and timing-sensitive tests change their minds, and
**#709 is exactly that**: a planner choosing a sequential scan once a tiny table is analysed under
load. So contention costs the minutes twice — once in the slow run, again in disbelieving a red that
belongs to no lane. **Serialise the full suites; the coordinator decides who has the box, and the lane
at the push gets it.** Targeted runs are fine concurrently.

The databases and Redis ports must still be allocated apart — they were here, `qc_r7b`/6387 against
`qc_r7c`/6388 — because that is what keeps the contention a _scheduling_ problem. Shared, it would have
been a correctness one.

### And the same trap from OUTSIDE: auditing a lane's tree while the lane is still writing

The coordinator's version of this rule, learned the same way — by nearly filing a false defect.

Auditing R7-A's #693 registry, the coordinator ran a probe against the **working tree** and it came
back `68 factories, SlotBooking missing` — a headline gap, since `SlotBooking` was the very model the
commit message named as the thing that silently drops. Re-run against the **committed blob**
(`git show <sha>:<path>`) it was `69, SlotBooking present, OWED empty`, exactly as reported. Between
the two reads the lane had moved `OWED` by twenty-six lines: it had committed and kept working, which
is what a working lane does.

> **Audit the commit, never the checkout.** A lane's worktree is mid-edit by definition — it is the
> one tree in the repository guaranteed to be inconsistent. Read it with `git show <sha>:<path>`,
> `git diff <sha>`, or a temp copy of the blob; if a probe must import the code, copy the blob out
> first. A defect that exists in a peer's working tree and not in its commit is not a defect, and
> reporting one costs the lane a cycle chasing something it already fixed.

The tell is cheap: `git status --porcelain` in the tree you are about to read. If it prints anything,
you are reading a state that has never existed as a commit and never will.

**Unpiped is the load-bearing word, and the suite is not where it bites.** `| tail -4; echo $?`
reports the exit code of `tail`, which is always 0. M50 did exactly that on 2026-09-02 and read a
clean 0 while eslint was exiting 1 on an unused import — the gate docs warned about it and the
warning did not land, because it was written as though the danger were the test suite.

It is worse for `lint`, `typecheck` and `build` than for the suite, because those print little and a
truncated tail looks like success. The suite at least prints a summary you can disbelieve.

Every command: redirect to a file, then read `EXIT=` on its own line.

**And "All tests passed" in the tail is not the suite passing either.** A worker that dies still
prints a cheerful tail. Read `EXIT=`.

Node: `export PATH="$HOME/.nvm/versions/node/v24.19.0/bin:$PATH"`. `grep` is aliased — use
`command grep`.

**The database belongs to the run too, and that failure is worse.** M57, the same night: it pointed a
second `vitest` at the **same database** while the first run was in flight, and the second's reset
truncated tables under the first. An edited worktree at least fails on files you can recognise as
foreign to the branch. A shared database fails **arbitrarily** — in tests that have nothing to do with
each other or with what you changed — so there is no signature to recognise at all.

One run, one worktree, **one database**. Each lane's `DATABASE_URL` and its Redis port are allocated
for exactly this reason; a second run needs a second allocation, not a second terminal.

### Two guards that can refuse one request, and a test that asserts only the status

**M52 and M54, 2026-09-05.** The M52 lane removed the taxonomy **cycle** guard and a depth-3 test
**still passed** — the request was refused anyway, by the **depth** guard, with a different message,
and the test asserted only `statusCode === 400`. Building a chain long enough to be a deep cycle also
builds one long enough to overflow the cap, so the two guards overlap **precisely where the
interesting case is**. The cycle guard could have been deleted outright and that test would have
stayed green.

The M54 lane, warned, counted **three** on the same request shape — depth cap, cycle check, and its
own "a child's level must be deeper than its parent's" — and drew the sharper conclusion: a
status-only assertion could have **two** of the three deleted and stay green.

> **The rule:** wherever more than one guard can refuse the same request, **assert the message key,
> not the status.** And when you sabotage one, require the test to fail **naming the guard you
> broke** — a test that merely fails has told you something was refused, which is what it told you
> before.

It is the same instrument problem as counting rows to prove "X did not happen": an assertion is only
evidence when nothing else could have produced the same result. Statuses are a coarse instrument for
the same reason a global `COUNT` is.

The shape generalises past HTTP. **M59's T59.3 has it in the notification domain**: a run inside the
band sends nothing, and a run whose comparison window has no data also sends nothing. A test
asserting only that nothing was sent cannot tell the two apart, so the no-baseline guard could be
missing and the quiet-case test would still pass. Assert on the reason recorded on the run.

### A verification that prints only on success reports failure as SILENCE

**M52, 2026-09-06.** Checking that a sabotage had been restored, the lane wrote:

```bash
diff <(git show HEAD:path) path && echo "RESTORED"
```

`diff` found a difference, so the `&&` short-circuited and **the echo simply did not fire.** Nothing
printed. Nothing said "not restored". The absence of the success line was read as ordinary quiet, and
the destroyed work survived another step.

> **The rule:** a check must assert on the **exit status**, and must say something on the failing
> path. `cmd && echo OK` is not a check — it is a check whose failure mode is indistinguishable from
> the command not having run at all.
>
> ```bash
> if diff -q <(git show HEAD:path) path; then echo "RESTORED"; else echo "NOT RESTORED"; fi
> ```

It is the same instrument problem as the rest of this section, one level down: an assertion is
evidence only when its failure is **distinguishable from nothing happening**. Silence is not a result.
This is also why a gate command's exit code is read rather than its summary — see the entry below.

### A green suite with a non-zero exit code

**M60, 2026-09-05.** `TEST_WORKERS=3 npx vitest run …` returned **`EXIT=1` with `250 passed / 250`
and nothing failed.** The cause was in the lane's own test: two rejecting promises were built up
front and awaited in turn, so the second rejected with **no handler attached** while the first was
still being awaited. Every assertion green; the process exit code 1.

**Under a piped gate this reads as "250 passed" and ships.** It is the concrete reason the standing
rule says never to pipe a gate command: `npm run gate | tail -45` reports `tail`'s exit code, and a
run that was green in its summary and red in its exit status is invisible from the summary alone.

> **The rule:** read each gate command's **own exit code**, separately, and never through a pipe. A
> passing summary is not a passing run — an unhandled rejection, a worker that died after its
> assertions, and a teardown that threw all produce exactly this shape.

The lane's test was the cause here, not the harness. That is the usual case and it is why the exit
code matters: it is the only signal that something happened **outside** the assertions.

### A sabotage that passed because the FIXTURE could not exhibit the property

**M59, 2026-09-06.** Breaking the fan-out in a grace-conversion report changed nothing: the fixture
gave every subscription **one** successful charge attempt, so there was nothing to fan out and the
break had nothing to break. A second late recovery on the same member — somebody who lapsed twice in
one window — made it fail as it must.

This is the **fifth** reading of a passing sabotage, and the readings are now worth listing in one
place, because "the guard is worthless" is only one of them:

1. the guard really is worthless;
2. **a second guard** refuses the same request (M52's cycle/depth);
3. the guard is **defensive** against a condition that does not currently arise (M52's decrement);
4. the sabotage **never applied** (M62b's prettier reflow);
5. **the corpus cannot exhibit the property** — this one.

> **The rule:** before concluding anything, ask whether the fixture contains an instance of the thing
> the guard guards. A fan-out needs two rows to fan out, a dedupe needs a duplicate, an ordering rule
> needs two orderings, a collision needs a collision. **A corpus of one cannot fail a rule about
> more-than-one.**

It is the same instrument problem the rest of this section keeps circling: the test could not have
failed, so its passing says nothing. Here the defect is not in the assertion or in the guard — it is
in the **data**.

### A sabotage that never applied — the test passed against UNBROKEN code

**M62b, 2026-09-05.** The lane broke a metered-endpoint entry, ran the test, and it passed. The break
had not landed: **prettier had reflowed the entry onto one line**, so the edit matched nothing and the
file was never modified. The lane noticed, redid the break against the real text, and it failed.

This sits underneath every other entry in this section. The standing rule — _a break that does not
fail the test is information, not a pass_ — offers three readings by now: the guard is worthless,
something else satisfies the path, or the guard is defensive. **There is a fourth, and it is the
stupidest and the easiest to miss: the sabotage never happened.**

> **The rule:** before you conclude anything from a passing sabotage, confirm **the file actually
> changed** — `git diff` on it, or a `grep -c` for the text you thought you removed. A string-match
> edit against formatted source is exactly where this bites, because a formatter can move the text
> you are matching without changing a line of meaning.

It is worth its own entry because the conclusion it invites is the most destructive available:
_"I broke it and nothing failed, so the guard is worthless"_ — followed by deleting a guard that was
never tested at all.

### An idempotency test written sequentially tests nothing about idempotency

**M60, 2026-09-05.** `storeAccepted` dedupes by checksum with a read-then-write: find an asset with
these bytes, and create one if there is none. Two concurrent uploads of identical bytes **both** miss
the lookup, **both** call `createAsset`, and the loser dies on
`Unique constraint failed on the fields: (storage_key)` — a raw Prisma error, so the caller gets a
**500** instead of the deduped asset. An editor double-clicking is enough, and it is reachable from
every upload path.

**The sequential version of that test passes against the broken code.** Upload the bytes, upload them
again, get one asset: green, every time. It failed only because the two confirms were started with
`Promise.all`.

> **The rule:** a test for idempotency, dedupe, upsert, claim, or "only one of these may win" must
> **start the operations concurrently**. Sequentially, you are testing that the second call reads what
> the first one wrote — which is a different property, and one that holds in exactly the
> implementation that is broken.

The same instrument problem as the rest of this section: the sequential test **cannot distinguish**
the correct implementation from the racy one, so its green says nothing about the property it is
named for.

M60's own confirm path avoids the race by making the **grant row the lock** — a conditional
`updateMany` moves the grant out of `PENDING` **before** anything is written, so exactly one confirm
writes and the loser reads the winner's answer. That is the shape to copy: the lock is a row the
database serialises, not a lookup the application repeats.

### A sabotage that PASSES may mean the guard is defensive — and then the comment must stop claiming a failure it cannot produce

**M52, 2026-09-05.** The standing rule says a break that does not fail the test is **information, not a
pass**, and offers two readings: the guard is worthless, or something else is satisfying the path.
There is a **third**, and this is it.

M52 replaced the two-pass gap-close on the removal path with a single
`SET position = position - 1 WHERE position > p` — and the sabotage **passed**. Rather than argue it,
the lane measured it against the real constraint:

| statement                                        | result                |
| ------------------------------------------------ | --------------------- |
| `SET position = position + 1` over a collection  | fails — duplicate key |
| a two-row swap in one `CASE`                     | fails — duplicate key |
| `SET position = position - 1 WHERE position > p` | **succeeds**          |

**And it found why.** `EXPLAIN` shows an `Index Scan` on the very unique index that enforces the
constraint, so the index supplies an **ascending visit order** and each row moves into a slot its
predecessor has already vacated. The lane reversed the physical heap order to try to break it and the
planner still chose the index.

So the single statement is safe **only while the planner keeps choosing that index** — a property
nothing declares and no test can pin, and a sequential scan over a large collection picks the visit
order instead.

> **The rule:** when a sabotage passes, the third possibility is that the guard is **defensive against
> a condition that does not currently arise**. Keeping it is then correct — but the comment must be
> rewritten to say **why it is defensive**, and must stop asserting a failure it cannot produce.
> Naming what the tests actually prove, and where the general claim is proven instead, is part of the
> fix.

Both easy answers are wrong in the same way: **deleting** the implementation because the sabotage
"proved" it unnecessary, and **keeping quiet** because the sabotage was inconvenient. The first
removes a defence against a planner decision nobody controls; the second leaves a comment that will
be believed.

The wider lesson is about **decision records, not code**: D52.2's premise — that PostgreSQL's
row-by-row unique checking makes a one-statement renumber fail — is true for increments and swaps and
**false for the decrement that closes a gap**. A decision document that overstates its reason is one a
later reader disproves in one experiment and then distrusts entirely.

### A guard that is structurally unreachable through the API it protects

**M54, 2026-09-05.** `Division` declares six levels and requires every child to be **strictly deeper**
than its parent. The consequence the lane noticed: **the depth cap can never fire on caller input** —
the level rule bounds the tree first, so any chain long enough to reach the depth guard is refused by
the level guard before it gets there.

A test built the honest way — construct a deep chain, expect a refusal — therefore passes **reporting
the level guard's work under the depth guard's name.** Delete the depth cap and that test stays green.

> **The rule:** when one rule bounds the input another rule checks, the second is a **backstop**, not
> a gate. Say so where it lives, and test it by **direct call** rather than through the API — a test
> that reaches it through the surface is testing the rule in front of it.

It is the purest form of the overlapping-guards problem above: not two guards racing for the same
request, but one guard that **cannot be reached** through the interface it nominally protects. The
honest options are to delete it, or to document it as a backstop and test it directly. Pretending it
is reachable is the only wrong answer, and it is the one a green test invites.

**The same shape appears as a property nobody wrote down.** `Label`'s hierarchy has no cycle check at
all, and no cycle is reachable — because the service has **no re-parent operation**: `assertDepth` is
called only from `createLabel`, and a freshly created node cannot be anyone's parent. The safety is
**the absence of a feature**, and the moment somebody adds "move a label under another parent" it
evaporates, silently. Filed as #738.

### A suite of refusals, against something that refuses everything

**M60, 2026-09-05 — the sharpest one in this file, because the wrongness makes the suite _more_ green
rather than less.**

The lane's first live probe of a presigned upload returned `401 {"message":"Unauthorized"}` — a JSON
body, not an S3 error — for **all six posts, the valid one included**. `createPresignedPost` builds
its URL from the bucket **name**, `<endpoint>/<bucket>`; Contabo addresses a bucket as
`<account>:<bucket>`, and its gateway refused the lot.

Now write the suite the acceptance criterion actually asks for — _an over-sized post is refused, an
expired grant is refused, a wrong content type is refused_ — and **every assertion passes.** It
passes against a URL that refuses everything. The milestone would have shipped a grant no browser
could ever use, and — the worse half — **retired the question**, because the criterion would have been
ticked with evidence beside it.

> **The rule:** a suite of refusals proves nothing without the **acceptance** beside it. The evidence
> is never that the bad case failed; it is the **discrimination** between the bad case and the good
> one. Concretely, three things:
>
> 1. **Include the accepted case** in the same file, and assert what the system holds afterwards.
> 2. **Assert the specific error**, not "not 2xx" — `EntityTooLarge` and `AccessDenied` are different
>    facts, and a transport failure is neither.
> 3. **Assert non-vacuity of the apparatus itself** where you can: that the endpoint is reachable,
>    that the fixture built what it claims, that the corpus is not empty.

It generalises past storage to every negative suite in this repository — permission refusals,
validation refusals, rate limits, quota ceilings. Anywhere a fixture can be broken in a way that
refuses **everything**, a wall of green negative tests is the expected symptom rather than a
contradiction.

**A sub-finding from the same session, on wording that invites a future weakening.** The lane first
asserted that no credential appeared in the grant, and it failed against a _correct_ grant: the access
key **id** is in `X-Amz-Credential` by design — that is SigV4 working, not a leak, because signing
needs the **secret** and the secret is absent. The criterion now asserts the secret **absent** and the
id **present**, with the reason in a comment. Without that comment, "no credential appears" is exactly
the claim a later reader tightens into `not.toContain(accessKeyId)` and then "fixes" by weakening the
secret check beside it.

### The tests cover the rule at the wrong LAYER

**M62b, 2026-09-05.** The lane removed the checkout's `supportsCurrency` enforcement and **24 tests
stayed green**: the unit file covered the _provider's own_ guard, and nothing covered the enforcement
one layer out. The rule was tested where it was declared and not where it was applied.

It is the sibling of the two entries above and the one that flatters you most, because the coverage
number is high and the assertions are real — they are simply pointed at the wrong altitude.

> **The rule:** when a check exists at two levels — a provider and its caller, a service and its
> route, a validator and the thing that invokes it — a test at one level says nothing about the
> other. Break it at the level you claim to have covered.

The lane's own count is the argument for taking it seriously: **three of that task's eight acceptance
criteria would have been reported met on tests that could not see the code meeting them.** It found
this only by honouring the standing rule that **a break which does not fail the test is information,
not a pass** — it wrote the missing test and re-ran it against the same break.

### `git checkout --` restores to HEAD, so on uncommitted work it undoes the TASK

**M52, M54 and M60, 2026-09-05 — and the coordinator, two days earlier, on the same
branch.** Four times in one evening, in four different files.

The standing rule says _restore with `git checkout -- <file>`, never from a `/tmp` copy_. It is right
about **where** to restore from and **silent about when**, and that silence is the whole trap:
`git checkout --` returns the file to **HEAD**. On a file you are mid-edit on, it is not an undo of
the sabotage — it is an undo of the task.

- **M54** sabotaged an uncommitted `prisma/schema.prisma` and lost the entire `UserPhone` model, the
  `User` relation and the `Address` FK. **It presented as seven unrelated integration tests failing**,
  not as a missing model; it was found by grepping for the model name.
- **M52** sabotaged an uncommitted `legacy-aliases.ts` and lost its real change with it. The next run
  failed with a 403 that read as a broken restore of a different file.
- M52 also hit the other half: `collection.repository.ts` was **untracked**, so `git checkout` could
  not restore it at all — git cannot return a file it has never seen.
- **M52 again**, after the rule was corrected: it broke a **tracked** file whose uncommitted change was
  the very feature under test, and the suite then failed with one test it could not explain.
- **M60** lost a brand-new uncommitted `ASSET_PROVENANCE_RELATIONS` block from `orphans.ts`, and the
  detail is worth keeping: it noticed only because the **next** sabotage failed with
  `TypeError: Cannot use 'in' operator to search for 'attachments' in undefined` — **a wrong-shaped
  failure, not a red test.** A guard that fails the way you expected tells you the code is broken; one
  that fails a different way is telling you something else is.

> **The rule, in the form that actually holds:** before you break a file, ask **"will
> `git checkout --` give me back what I had, or what was last committed?"** Sabotage it only when
> those are the same thing — committed, staged, or untouched. On anything else, **reverse the edit by
> hand and re-run to prove the reversal**, and say in the commit that you did.

🔴 **"Is the file tracked?" is the wrong question, and the earlier wording of this rule invited it.**
M52 sabotaged a **tracked** file — `entry-admin.service.ts` — read the rule as satisfied, and lost the
uncommitted feature inside it. Tracked, committed and staged are three different states and only two
of them are safe. The property is not _does git know this file_, it is **does the index hold my
work.**

**`git checkout -- <file>` restores from the INDEX, not from HEAD** — which is why staging is enough,
and why it is the better advice: "commit the sub-task first" is often not available, because the
break you want to test lives inside the change you are still writing. Measured rather than
remembered:

| state before the sabotage  | after `git checkout -- f.txt`             |
| -------------------------- | ----------------------------------------- |
| edited, **not** staged     | `committed` — **the real work is gone**   |
| edited **and `git add`ed** | `committed` + `MY REAL WORK` — **intact** |

So: `git add` the file, break it, watch the guard fail, `git checkout --`. One extra command, and it
is the difference between restoring your work and restoring the last commit.

And when you have rebuilt something by hand, **prove the rebuild rather than re-reading it.** M54's
proof is the one to copy: `prisma migrate diff` reporting an **empty** migration against a database
the original had already migrated. Re-reading a file you just retyped tells you what you meant, not
what is there.

One more, from the same incident: **do not claim a result from a run that was in flight when the
damage happened.** M54 re-ran its second sabotage after the commit rather than reporting the earlier
run's number.

### A negative authorisation test whose ACTOR fails more than one check

**M59, 2026-09-05.** The lane deleted the record-level permission check from the drill-through and
its "may run the report but not read the records" test **stayed green** — the test's actor also
lacked the _personal-columns_ right, and that second check refused the same request four lines away.
The check the test was named for could have been deleted outright.

This is the sibling of the two-guards entry above and it is the harder one to see: there the guards
were in different layers, here they are **in the same function**, and the thing that made the test
worthless was not where the guards live but **who the actor was**.

> **The rule:** a negative authorisation test must use an actor who fails **only** the check under
> test. The actor for "may run the report but may not read the records" has to genuinely hold the
> report permission **and** the personal-columns permission, or you have not measured which refusal
> you got.

It applies to every 403 test in this suite, and it is invisible in review, because the test asserts
the right status for the right reason _in the author's head_. Build the actor up to the boundary and
take away exactly one thing.

The same instrument argument as everywhere else in this section: **an assertion is evidence only when
nothing else could have produced the same result** — a status, a silence, a row count, or a refusal.

### A gitignored, out-of-tree artefact presents as somebody else's broken feature

**M60, 2026-09-05.** Six invoice-render tests failed in a fresh worktree with
`ENOENT … vendor/fonts/NotoNaskhArabic-Regular.ttf`, deep inside a font parser. They failed in the
two files the lane had edited minutes earlier, so the available inference was that it had broken
them. It had not: `vendor/` is gitignored, `scripts/vendor/renderer.mjs` fetches and hash-verifies
the Typst compiler and the font, and **nothing in `npm ci` or the provisioning ran it**.

Three of these live in this repository — `node_modules` after a dependency lands, the generated
Prisma client after a schema change, and `vendor/`. All three fail _inside_ code the lane did not
write, which is what makes them read as regressions.

> **The rule:** when something fails in code you have not touched, ask whether what it needs lives
> **outside git** before you read the diff. And broadcast it — the worse outcome than a lane hunting
> its own diff is a lane deciding the suite is flaky there, because that is the last time those
> failures get read.

### A recorder test that reads a table with no rows, in a database that was just reset

**M64, 2026-09-08.** T64.3 records every personal-data row a support visit reads. The HTTP version of
its main guard drove a real `GET` through the app and then asserted that rows appeared — and it
passed against a recorder that had been deliberately broken. Two independent reasons, either alone
fatal:

- The route it drove read only `User`, which is `holds: "personal"`, so **every branch of the
  classification produced the same answer**. The test could not tell a working recorder from one
  that recorded unconditionally.
- The recorder writes `idsFrom(result)`, and `idsFrom([])` is `[]` — **a read that matches no rows
  records nothing.** In a freshly reset test database almost every table is empty, so an
  end-to-end recorder assertion is asserting against silence unless the fixture actually seeded the
  rows the read is supposed to return.

Its non-vacuity control caught it, which is the only reason this entry is not a defect in `main`.
The fix was to drive `witnessRead` against tables on **both** sides of the classification, with rows
present, so the assertion has something to be wrong about.

> **The rule:** a test of a rule that _selects_ must exercise something the rule **rejects**, and a
> test that counts what was written must first guarantee there was something to write. "The read
> returned nothing" and "the recorder did nothing" are the same green.

### A fix for a denial-of-service, one layer above where the denial was

**M64, 2026-09-08.** AC 8: a failed risk challenge must not lock the account. The obvious reading —
skip the soft-lockout check inside the challenge path — was implemented, tested, and green. It was
also wrong: the failed challenges were still written as **ordinary login failures**, and the
_first-factor_ lockout counted them, so five wrong codes locked the user out of a correct password.
The guard I had lifted was not the guard doing the locking.

The repair needed a distinct `failureReason` (`risk_challenge_failed`) and an explicit
`NOT_COUNTED_BY_LOCKOUT` exclusion in `login-attempt.repository.ts` — and **that repair opened a
second hole**: `notIn` on a nullable column drops every NULL, because `NULL NOT IN (…)` is NULL and
not true in SQL, so ordinary failures with no reason stopped being counted at all. An M20 fixture
caught the second one.

> **The rule:** when an AC says "X must not cause Y", find every place that _produces_ Y, not the
> first one on the path. And any filter added to a nullable column owes an explicit
> `OR: [{ col: null }, …]` — the three-valued logic is silent, and its failure mode is a lock that
> no longer locks.

### A guard wired into the one code path the plainest input does not take

**M65 T65.5, 2026-09-08.** `safeFetch` refuses an address a resolved hostname lands on, and the
refusal was implemented **inside the connection's own DNS lookup** — deliberately, because that is
what closes the rebinding window between checking an address and connecting to it. Every review of
the file agreed. The tests disagreed on their first run.

**`http.request` calls its `lookup` function only for a HOSTNAME.** Given
`http://169.254.169.254/latest/meta-data/` the host is already an address, there is nothing to
resolve, and it connects directly — so the entire boundary never executed. The metadata address
**answered 200** on the development machine, and `http://10.0.0.1/` "failed" only because it timed
out, which reads exactly like a refusal in a hurried test.

The subject was not wrong about where the check belonged. It was wrong about the path being
universal, and the most valuable target in the whole table was reachable by the most obvious input
anybody would type.

> **The rule:** when a guard lives inside a hook the runtime calls **on your behalf**, the test that
> matters is the input that skips the hook. Ask what makes the runtime call it at all, and write the
> case where it does not. A boundary with one entrance is a boundary; a boundary with two, one of
> them unguarded, tests exactly like the first.

### Rows READ and rows EVALUATED are two numbers, and only one of them is the cost

**M65 T65.1, 2026-09-08.** AC 9 bounds the pattern pass by the rule count rather than the redirect
table's size, and the test asserted it through a `patternRuleEvaluations()` counter. Sabotage:
delete `where: { matchKind: "pattern" }`, so the query reads the **whole table**. The counter stayed
at 6 and the test passed.

The exact rows were being read, failing to parse as patterns, and dropped **before** the counter
incremented. The instrument was measuring the loop body, and the sabotage moved the query.

> **The rule:** a performance guard must count the thing that is bought, not the thing that is used.
> Where a read is filtered and then filtered again in code, both numbers need their own seam —
> `patternRowsLoaded()` beside `patternRuleEvaluations()` — or the cheap half is invisible.

### A restriction the QUERY already excludes never reaches the code being tested

**M65 T65.2, 2026-09-08.** AC 4: asking for the canonical of an entry the caller may not see must not
disclose that it exists. The visibility check has two layers — the query's own
published/routable/`whereFor(PUBLIC_VIEWER)` filter, and a per-row `isVisible` against the caller's
entitlements. The test restricted a sister entry **by role**, and passed.

It passed because `whereFor(PUBLIC_VIEWER)` already excludes role-restricted rows, so the row never
arrived and `isVisible` was never called. Deleting `isVisible` entirely left the test green. The case
that reaches the second layer is one the query **cannot** see: an entitlement gate. Rewritten that
way, the sabotage fails.

> **The rule:** for a defence in two layers, each layer needs a fixture the other one lets through.
> A test whose fixture is caught by the outer layer is a test of the outer layer, wearing the inner
> layer's name.

### The fake outlived the SEAM it was faking

**#757, 2026-09-08.** Two suites — `test/unit/revalidation.test.ts` and
`test/integration/automation-provider-seam.test.ts` — stubbed the vendor at `globalThis.fetch`. The
task moved all four callers onto `safeFetch`. Both suites stayed green, and after the move they were
**worse than no tests at all**: the stub was watching a function nobody executed any more, so every
assertion above it would have passed whatever the new code did, including doing nothing.

Nothing failed, because a stub that is never consulted is not an error — it is an unused variable
with a `vi.fn()` in it. The seam-mock file even states its own reasoning in a header comment ("fake
the vendor at the HTTP boundary, not the adapter"), and that reasoning was still correct. Only the
boundary had moved out from under it.

> **The rule:** when a task changes **what a module calls**, its existing tests are suspects, not
> assets. The check is one grep — does the code under test still reach the thing the test fakes? —
> and the fastest version is to delete the stub and watch the suite go red. A suite that stays green
> without its own fake is testing nothing through it.

This is the same failure as _the tests cover the rule at the wrong LAYER_, arriving through time
instead of through design: the test was right when it was written.

### Two expressions that differ only on a value the fixtures never supply

**#757, 2026-09-08, twice.** `readSecurityOptIn` returns `value === true`. Replacing it with
`Boolean(value)` broke nothing — every fixture passed `true`, `false`, `undefined` or `null`, and on
those four the two are identical. They part company on exactly one input the tests did not think to
supply, and it is the one the real world supplies: a `BOOLEAN` **setting is stored JSON**, and a form
posting its checkboxes as strings stores the string `"false"` — which is truthy. That instance
silently switches its own security opt-out **on**, having been told it was off.

The same shape, in SQL, an hour later: `NOT v.is_bot` versus `v.is_bot = false`. Both are `NULL` for
a `NULL` row and therefore both exclude it; the sabotage was a no-op and the comment claiming the
guard covered it was wrong. The expression that actually differs is `IS DISTINCT FROM true`.

> **The rule:** a sabotage must change the function's VALUE on some input, or it is not a sabotage.
> Before writing one, name the input where old and new disagree — if you cannot, pick a different
> break. And when the answer is "only on a value no fixture supplies", that value is the missing test
> case, not a reason to move on.

### One error type for "I refuse" and for "it did not answer"

**#757, 2026-09-08.** `OutboundRefusedError` carried both the policy verdicts (`address_private`,
`address_metadata`, …) and the operational ones (`network_error`, `timeout`). Five call sites caught
it with `instanceof` and reported "refused by policy". So a vendor that was merely **down** was
reported to the operator as blocked by the SSRF boundary — and classified **permanent**, which
stopped the job retrying something that would have worked on the next attempt.

Adding `allowPrivateNetwork: true` to a provider — a genuine security regression — broke no test
either, because `10.0.0.5` then reached the socket and failed with `network_error`, which the catch
still reported as a policy refusal. The two defects were hiding each other.

> **The rule:** if one error type spans two categories the caller must act on differently, the
> distinction belongs in the module that raises it, as a named predicate — `isPolicyRefusal`, used by
> every caller — never in five separate `catch` blocks. And the classification owes an **exhaustive**
> test: a table over every declared reason, plus a structural check that fails when a new reason is
> added without one, because the default is silence in the dangerous direction.

### A structural guard that matched its own explanation

**M66 T66.4, 2026-09-08.** A guard asserting that no saved-search filter is registered `admin: true`
searched the registry source for the phrase — and passed trivially, because the **doc comment above
the guard** contained it. A source-scanning check reads comments unless it is told not to; strip them
first, and assert on what the parser would see.

### A path that runs on every gate, through a caller that deletes its inputs

**#12, 2026-09-08.** `seedInstance()` — the whole install — runs on every gate: `demo-instance.test.ts`
calls it and then walks every admin list surface. So "is the install covered?" answers itself, and
the answer is wrong.

Its only caller in the suite is `seedDemoInstance`, and `withoutInstallOperators` in
`scripts/dummy/demo.ts` **deletes `ADMIN_EMAIL`, `ADMIN_PASSWORD` and `DEVELOPER_*` from the
environment** before running it. That is right for a demo — a demo box must not carry the operator's
real address — and it means `seedAdmin()` takes its "not set, skipping" branch every time, `adminId`
comes back `null`, and the two statements guarded by it (`assignSystemRole(adminId, "super_admin")`
and `seedDashboard(prisma, adminId)`) never execute either. The account a fresh instance is opened
with, the grant without which it can do nothing, and the screen it lands on: covered by nothing, on
any runner, while a test called the function that creates them.

Nothing about this shows up in a coverage report either, because the function WAS called. What was
never supplied was the input that takes it down its real branch.

> **The rule:** a function being called by a test is not the same as its branches being exercised.
> When a caller normalises, hides or defaults an input, everything downstream of that input is
> untested no matter how prominent the call looks. Ask what the test SUPPLIES, not what it invokes —
> and for an install or bootstrap path, the inputs are usually environment variables, which is
> exactly where a helper is most likely to have quietly removed them for a good reason of its own.

The confirming detail: this was found by running the thing by hand, once, on a throwaway database.
The path worked. It was the _manual run_ that made it obvious nothing automatic had ever taken it.

### A permission gate the guard's SCANNER cannot see, because the surface is generic

**M67, 2026-09-09.** `permission-reachability.test.ts` has two rules. The first is exempt-able: a
permission the catalogue _declares_ and no capability grants may be waiting for its surface. The
second has no exemption map on purpose: a permission a **route** already gates on and nothing can
grant is never right, because the endpoint is deployed and closed to everybody. That second rule is
the sharp one — and it is the one that could not fire here.

`commerce.margin` is gated on `inventory_cost.report`. No capability expanded to it, so the report
answered **403 to every actor including a super-admin**, which is #691 restated exactly. But the
route rule scans `src/routes/**`, and there is no margin route: the reports endpoint is generic
(`/reports/:key`) and the gate lives on the report **definition**. To the scanner, `inventory_cost`
was a resource nobody had wired a surface for yet — the exact shape its exemption exists to allow.

What caught it was the blunt rule, the one with the exemption map. Not because it is better, but
because it does not depend on knowing where the gate is written.

> **The rule:** a scanner that finds gates by GREPPING a directory is blind to every gate that lives
> in a registry, a definition object, or a generic dispatcher — and those are exactly the places a
> mature codebase moves its gates to. When a permission is enforced anywhere other than a route
> file, assume the route-shaped guard cannot see it, and do not read that guard's silence as cover.
> A new permission resource owes a capability, an alias, the role spec and a **migration**, and no
> AC in M67's breakdown said so.

A second, cheaper lesson from the same fix: the alias form for granting ONE action is
`{ resources: ["<resource>"], actions: ["<action>"] }`. Writing `resources: ["<resource>.<action>"]`
mints `<resource>.<action>.<something>` unless the catalogue declares that dotted key as a resource
in its own right — which, for `orders.reopen`, it does. The precedent looked wrong and was not;
checking took two minutes and would have produced a false bug report otherwise.

### A comment that documents an intention the code never had

**M67, 2026-09-09.** `resolveCostTriple`'s single-currency branch carried a 🔴 comment explaining
that the lazy path "is a correctness decision as much as a saving: an instance that has never
touched the currency table still records costs". The function's **first line** is
`await getDefaultCurrency()`, which throws when the instance has none. The comment was not describing
a subtle failure mode; it was describing behaviour that had never existed, in the confident register
reserved for a decision somebody had thought hard about.

It survived review by its author because a comment is read as a claim about intent, and the intent
was real — the lazy path _does_ skip the source lookup and the rate read. It only overreached about
the base. What found it was four **pre-existing** M38 tests that build a priced item on an empty
database: they had passed for a year, and the milestone's own change made them the only callers that
exercised the new requirement.

> **The rule:** when a comment states what the code does in an edge case, check the edge case rather
> than the sentence. A wrong comment is worse than none, because the next reader takes it as the
> tested behaviour and writes their own code against it — and it is most likely to be wrong exactly
> where it is most emphatic, since emphasis is what an author reaches for when arguing rather than
> reporting.

### A rule written when every consumer was one kind of thing

**M67, 2026-09-09.** `spend-basis.test.ts` guards a genuinely important invariant — one converter,
so a second implementation of a metered ledger's spend cannot drift into existence — and it phrased
it as "`convertSpend` is called from exactly two places, one per ledger, and every consumer goes
through them". Both clauses were true when written, because every consumer _was_ a ledger.

M67's margin report converts order **revenue** through the same function, deliberately, so that
#686's rule about naming unconvertible rows rather than dropping or coercing them holds for revenue
too. Under the rule's letter there were two ways to comply: reimplement the conversion in the report
(the exact outcome the guard exists to prevent), or route revenue through
`notifications/spend-basis.ts` (the exact coupling that file's own split exists to prevent). The rule
had made its two worst outcomes the only compliant ones.

Restated as **one basis module per metered ledger, plus declared non-ledger callers**, each owing a
written reason, with a ratchet asserting an entry cannot outlive the caller it names. A third ledger
basis is still refused; an undeclared caller is still named in the failure.

> **The rule:** a structural guard encodes the population it was written over. When a legitimately
> new KIND of consumer appears, the choice is not "obey it" or "delete it" — it is to restate the
> invariant so it still refuses what it was built to refuse. A guard that forces a wrong design to
> satisfy its letter gets deleted by the next person, and then it protects nothing at all.

### A sabotage applied by string replacement, that silently replaced nothing

**M30 T30.8, 2026-09-09.** The bound added for #760 was sabotaged by rewriting `getReadiness` back to
its unbounded form with a Python `str.replace`, and the suite stayed green — which read exactly like
"the test does not catch this", the most damning result a sabotage can produce.

It was not. **Prettier had collapsed the multi-line `Promise.all([...])` onto one line**, so the
anchor string never matched and `replace` returned the file unchanged. The sabotage was a no-op. Re-run
with `assert old in s` first, it applied, and the test failed with its own message: _the probe hung —
#760 has regressed_.

The shape is worth naming because it inverts the usual danger. A sabotage that passes is supposed to be
information — usually that the test is weak. Here it was information about the sabotage, and acting on
the first reading would have meant weakening or deleting a test that was already correct.

> **The rule:** a sabotage is an edit that must be **proved to have happened** before its result means
> anything. Assert the anchor matched, or diff the file, or make the edit somewhere the compiler will
> notice. This is the same rule as everywhere else in this document — a green that means nothing —
> pointed at the tool used to look for them, and formatters are the reason it bites: the code you read
> in the editor and the bytes on disk agree only until something reflows them.

### A sabotage anchor that matched the WRONG one of two identical lines

**M30 T30.95, 2026-09-09.** The append guard in `event-admin.service.ts` was sabotaged by replacing
`if (!channel || kindForType(channel.type) !== channelKind) {`, and the scenario passed. That reads as
"the test does not catch a wrong-kind channel", and the honest next step would have been to strengthen
a test that was already correct.

The line appears **twice** in that file — once in `setEventChannelForAdmin` and once in
`addRouteStepForAdmin`. `assert old in s` was satisfied by the first, and `str.replace(old, new, 1)`
patched the first, which the scenario does not exercise. The guard under test was never touched.

This is the previous entry's shape one turn further on. There, the anchor matched **nothing**; here it
matched **something else**, and the difference matters because the usual defence — assert the anchor
was found — passes cleanly in this case.

> **The rule:** assert the anchor is **unique**, not merely present.
>
> ```python
> assert old in s and s.count(old) == 1, f"anchor appears {s.count(old)} times"
> ```
>
> A service that names one rule in two functions is normal and not a defect. What is a defect is a
> sabotage report that does not say which of them it edited.

### A guard whose absence is a 500, which is the argument for it being a guard

**M30 T30.95, 2026-09-09.** `reorderRouteForAdmin` refuses a `stepIds` list that does not name every
step exactly once. Removing that check did not produce a quietly wrong order — it produced a **500**,
because the renumber underneath violates the route's unique key on `(eventKey, channelKind, audience,
position)`.

Worth recording because the opposite outcome is the one that retires a check. T30.43 found a
`data.capacity < existing.capacity` comparison whose removal changed no response, and the comment there
now says it is an optimisation rather than a correctness gate. The same experiment run here says the
reverse, and says it in one line of output: without the check the operator gets an unexplained server
error instead of a sentence naming what was wrong with their list.

### A measurement that counted its own instrument

**M30, 2026-09-09.** Every generated bundle section asserted "N endpoints, none of which has a
scenario document or an endpoint test yet". It was true the day the bundle map was cut, it was
printed unchanged 124 times for nine milestones afterwards, and T30.8 acted on it — #577 claimed no
coverage while three of its endpoints already had tests. The repair was to stop asserting it: scan
the suite, match each endpoint's path against the request paths the tests contain, and state the
counts.

The scan was written, unit-tested against strings, sabotage-verified three ways, and it was wrong on
its first full run. **Its own unit test is a test file.** The example literals in it — `/me/inbox`,
`/cart/lines/{productId}` — went into the coverage map like any other, and two bundle sections
changed to say those endpoints were covered. By the tests of the tool that was measuring whether they
were covered.

Nothing about it looked wrong. The numbers were plausible, the file was legitimately part of the
suite, and the only reason it surfaced at all is that `gen:bundles:check` compares the generated
document against a fresh run: adding the test file made the document stale, one step of the gate
after the document had been regenerated.

The fix is not an exclusion for that one file. It is that **a test which does not drive the app
cannot be evidence that an endpoint is exercised** — a unit test naming a path is describing it. The
scan now reads only `test/endpoint/`, `test/integration/` and `test/contract/`, which was measured
before it was adopted: across all 570 paths it costs exactly the two the instrument had invented.

> **The rule:** when a measurement reads the repository it lives in, ask what it says about itself.
> A guard that reads source can match its own explanation; a metric that reads tests can count its
> own test. Both are the same shape — the instrument is inside the sample — and both are invisible
> in a diff, because the polluting file is a correct, wanted file that belongs exactly where it is.

### A sabotage that applied, to a field the response never reads

**M30 T30.43, 2026-09-09.** The slot 404 is asserted to be identical whether the id never existed or
was deleted a moment ago — a refusal that must not become an oracle. To check the assertion was
load-bearing, the service was edited to throw two different `message` strings depending on the id.

**The test passed.** Read naively that says the assertion is vacuous, and the next move is to delete
or rewrite it.

It was not. The envelope's `message` is resolved from **`messageKey`** through the i18n catalogue
(`errorHandler.plugin.ts`), and the string handed to the throw is only a fallback for when no key
resolves. The sabotage changed a value that never reached the body. Re-applied against `messageKey`,
the test failed exactly as it should:

```
AssertionError: expected 'Shipping method not found.' to be 'Delivery slot not found.'
```

The sibling shape is already in this document — a sabotage whose string replacement silently matched
nothing. This one is worse to diagnose, because the edit **did** apply: the file changed, the diff is
real, the code ran. What did not happen is the edit reaching the thing being observed.

> **The rule:** a sabotage must be applied to the value the assertion actually derives from, and on a
> layered path — a throw, a catalogue, a serialiser — that is rarely the one nearest to hand. Before
> concluding a test is weak, ask what the observable is computed from and whether the edit was
> upstream of it.

### A tracker that agreed with itself, and not with the document behind it

**M30, 2026-09-10.** The programme document recorded a defect in the issue layer, found it in every
one of the 82 open bundle issues, fixed it by script, and said so. What nobody checked was whether
the set of issues was the right set. **Thirty-five of the document's 131 bundles had no issue at
all** — 141 endpoints planned, written up, and invisible to the tracker — under a programme whose
stated guarantee is that an endpoint cannot escape it.

The reason it survived is that every consistency check available pointed the wrong way. `gen:index:check`
verifies the issue mirror is well-formed. `gen:bundles:check` verifies the document matches the code.
Nothing verifies the **document against the tracker**, so a bundle with no issue is invisible from
both ends: the tracker is internally consistent, and so is the document.

Re-running the minting script then exposed a second one. It matches an existing issue by **exact
title**, so a bundle renamed after its issue was minted reads as a bundle with no issue and gets a
duplicate. T30.78 gained an endpoint, was retitled in the document, and came back as two issues.

> **The rule:** a generated artefact and the tracker built from it are two populations, and
> "each is consistent" is not "they agree". Check membership in both directions and match on a
> **stable id** — `T30.78` — rather than on a title, which is prose and is meant to change.

Filed as **#802**, with the guard it needs.

> The shape generalises past issues. Any pair where one side is generated and the other is minted
> once from it — a document and its issues, a schema and its fixtures, a registry and its seed rows —
> drifts silently unless something compares the two sets, and the comparison must key on the thing
> that does not change.

### A repair with two call sites, on an issue whose scenarios exercise one

**Wave 4, 2026-09-16.** The session issue asked that revoking a session end it on the next request.
The repair put the check in `authenticate`. Its own tests went green and stayed green — and every
scenario on that issue is a CUSTOMER one, so nothing in it ever called `authenticateAdmin`. A revoked
**admin** session kept full panel access, through the repair that existed to end it.

It was found a task later, by a different issue's test, which happened to revoke an admin session.

> **The rule:** an issue's scenarios are written from the surface the reporter was looking at. When a
> repair has more than one call site, the issue cannot tell you the other one is done — nothing in it
> ever ran there. Enumerate the guards the property belongs to **from the code**, and assert the
> repair at each, before believing a green suite that only ever entered through one door.

The general shape is the same as a delegation living in an edge: the instrument sees what it was
pointed at. Here the instrument was somebody else's bug report.

### A data literal that looks like a spread and is a whitelist

**Wave 4, 2026-09-16.** A guest credential was added to `CreateOrderInput`, threaded through the
controller, hashed, and handed to `createOrder`. It typechecked cleanly at every step. `createOrder`'s
`data:` literal names every column it writes, so the new field was accepted by the input type and
written nowhere — and every guest order refused its own guest.

Nothing failed. The type was satisfied, the value existed, and the column stayed null.

> **The rule:** adding a field to an input type is not adding it to the write. Before believing a new
> column is persisted, **read the write back from the database in a test**, not from the response —
> and treat any `data: { … }` that enumerates columns as a list that must be edited by hand.

The write immediately next to it carried a comment warning about exactly this, which is the part
worth sitting with: the warning existed, in the file, and was not read because the change looked
like plumbing.

### Three places agreeing pairwise while disagreeing globally

**Wave 4, 2026-09-16.** Three issues reported the same property on three services: a catalogue
endpoint that filters by grants, beside a sibling route that confirms a withheld key. Each read as a
small local inconsistency, and one of them sat on the route NEXT DOOR to a route whose own comment
already named the pattern an oracle.

Repairing them one at a time would have missed two more, and the second is the instructive one. Two
of one gate's three callers had already reached the right conclusion and worked around it **locally**
— one catching the refusal to rethrow the correct status, with a comment explaining why. Only the
path an operator can actually probe still answered the wrong way. Every pair of those three call
sites agrees with itself; the set does not.

> **The rule:** when the same property is reported on more than one surface, the deliverable is a
> derived census, not N patches. Derive the population from the tree, require a declaration per site,
> and the sites nobody filed an issue about arrive with the ones somebody did. A local workaround is
> evidence the decision has already been taken somewhere — go and apply it at the shared function
> rather than at the third caller.

### When the STATUS is the signal, changing the MESSAGE narrows nothing

**Wave 4, 2026-09-16.** Two enumeration oracles, repaired in the same task, and only one of them was
about words.

On the OTP door, both failures already answered `400 OTP_INVALID` and differed only in `message`, so
unifying the message closed the channel entirely. On the profile door, a unique column answers 400
when a number is taken and 200 when it is free — the message is decoration, and genericising it
would have removed the only usable hint from the one person with a real collision while leaving the
enumeration exactly as fast.

The fix that was available there was a ceiling, and it **narrows** the probe rather than closing it.
That is written into the route description, the decision record and the versioning entry, because a
mitigation recorded without its limit reads as a fix to the next person.

> **The rule:** identify which observable actually carries the signal before repairing it. And when
> the honest repair is partial, say what it does not do, in the places a reader will look — the
> alternative is a closed issue and a live oracle.

### A registry that asserts inside its loop reports one offender per run

**Wave 6, 2026-09-18.** `organization-scope-reads.test.ts` pins, per exemption, the modules that
call the read it exempts — because an exemption whose reason is "who calls it" stops being true the
moment somebody else calls it. The pin worked: the wave added callers to four exemptions and every
one of them was caught.

It caught them **one at a time**. The assertion sat inside the `for` over the map, so the first
drifted entry threw and the rest were never evaluated. Four exemptions cost four runs of a
nine-second suite, each one ending in a green tick that meant nothing more than "the entry you just
fixed is fixed". The fifth run was green for real, and nothing in the first four distinguishes that
from the fourth.

Slowness is the smaller half. **A reader who repairs the named entry and sees green has been told the
sweep is clean when it is not** — which is the exact failure this file exists to prevent, reproduced
in the file's own control. The same shape sits in any guard whose loop body asserts: a fail-closed
registry, a conformance ratchet, a permission census.

The repair is three lines — collect into an array, assert once, print every row — and it was
verified the only way that means anything: two pins were broken in the same edit, and the single
failure named both.

The census the fix implied: **47 loop sites across 22 guard files** hold an assertion inside the
loop. Filed as **#1094** rather than converted in the same branch, with the distinction that makes it
actionable — a loop over a small literal table is a parameterised assertion and may stay; a loop over
a derived population or a growing registry is a sweep and may not.

**Wave 9, 2026-09-21 — #1094 closed it, and now it is a rule rather than a habit.** The re-census
found **60 loops in 32 files**; the registries had grown since the count above. Every one is
`expect.soft` now. That keeps the population, the messages and what counts as an offender
unchanged, and makes the run report every failing row. The literal-table distinction was dropped:
a soft assertion over three fixed rows costs nothing, and an exemption for "small" tables would be
one more judgement the next reader has to re-derive.

`test/endpoint/_meta/loop-assertions.test.ts` enforces it. It walks each guard file's syntax tree,
so no comment can fool it, and refuses a bare `expect(` inside a `for`/`while`/`do` or an iterating
callback (`forEach`, `map`, `filter`, …). A case generated inside a loop is not caught: its
assertion sits behind the `it` callback's function boundary, and each case reports on its own.

🔴 **The half a find-and-replace gets wrong.** A soft existence check (`toBeDefined`, `toBeTruthy`)
followed by code that dereferences the value turns one soft failure into a hard `TypeError` in the
same run. That is back to one offender per run, and now with a misleading message. Five sites had
this shape; each takes `if (!x) continue;` straight after the soft check.

> **The rule:** a sweep's assertion goes AFTER its loop, over the collected offenders. If the
> assertion is inside the loop, the guard reports a sample and the next green run is not evidence.
> Prove it by breaking two rows at once — one is not a test of a sweep.

### A guard that documents its own weakness has not covered it

**Wave 7, 2026-09-18 (#866).** `EntryReference` and `EntryVersion` are declared `scoped("Entry")`,
and `organization-scope-parent-reads.test.ts` is the fail-closed registry for that declaration. It
was green, and it was **right** to be: its **form 2** accepts _"it addresses the row through its
declared parent — the parent relation or its foreign key"_, and `where: { toEntryId }` is exactly
that. The file's own ⚠️ note already said what form 2 does not prove:

> Being addressed by a parent id is safe only if that id was itself resolved in scope, and nothing
> in the type, the call or any test carries that provenance.

Seven of the 39 operations under `/admin/entries/{id}/…` were live instances of that sentence. Five
were reads — two of which answered `200 []` for an id nobody could reach, on the surface an operator
consults **before deleting** — and **two were writes**, setting spec values and term assignments on
another organisation's entry.

This is not a guard that failed. It is a guard whose author identified the gap, wrote it down, and
shipped, and the writing-down is what made the gap feel handled. **Sabotage cannot find this shape:**
the guard examines the read and reaches a defensible verdict, so there is nothing wrong to break.
The only thing that finds it is asking the guard's own caveat whether it is currently true of
anything.

> **The rule:** a ⚠️ in a registry is a **filed issue**, not a comment. A weakness a guard
> acknowledges and does not check is indistinguishable from coverage at every later reading — and
> the person who wrote the caveat is the last person who will re-read it. When a guard admits a
> form it accepts without proving, either close it, or write the census that lists who is currently
> relying on it.

### An unknown id and a foreign id are different questions, and one suite answers only the first

**Wave 7, 2026-09-18 (#866).** `GET /admin/entries/{id}/specs` and
`/{id}/translation-coverage` **already 404'd** an entry id that exists nowhere. Every scenario
written about them was green, and correct, while they answered `200` with another organisation's
content — because both resolved through `findEntryById(id, { viewer: SYSTEM_VIEWER })`, whose own
doc block says it has no organisation axis and that an admin surface reaches
`findEntryInOrganization`. The instruction was written down, beside the call, and the call is four
characters shorter.

A suite that never builds a **second organisation** cannot tell a resolver that narrows from one
that merely exists. Both failures present identically from inside one tenant.

> **The rule:** a `notfound` scenario proves the resolver runs, never that it narrows. Any read or
> write addressed by the id of an org-scoped row owes a second fixture — a row in an organisation
> the caller is not in — and the assertion is that the answer is **byte-identical** to the one a
> made-up id gets.

### A fixture that cannot reach the code under test makes its own assertions vacuous

**Wave 7, 2026-09-18 (#866).** The tenancy suite asserted that two cross-organisation writes refuse
**and that nothing moved**. Under sabotage, the counts were still zero: `PUT /{id}/specs` refuses
with `400 "no spec form applies to this entry"` before it can reach the persist unless a form
actually applies, and `{ termIds: [] }` is a no-op whatever the handler decides. Three assertions
that read as the strongest part of the file were measuring a refusal upstream of the defect.

Two repairs, and the second is the transferable one. The fixture now builds a spec form that applies
and a term that is assignable — and the suite asserts **the database before the status**, because
asserting the status first stops at the refusal and never looks. A 404 that still writes is strictly
worse than the 200 that started the issue: the operator is told it did not happen.

> **The rule:** when a test claims "refused AND nothing changed", the sabotage must make the change
> **happen**, not merely make the status wrong. If the run under sabotage still shows zero rows, the
> fixture never reached the write and the second half of the claim is decoration.

### A test skipped against a CLOSED issue is a repair with no pin

**Wave 7, 2026-09-18 (#866, #867, #826, #965).** This repository records a defect by writing the
scenario the way it SHOULD behave and skipping it against its issue — deliberately, because the
sentence survives where a weakened assertion would not. It has one failure mode and it is silent:
the issue closes, nobody re-reads the skip, and the repair ships with its own proof switched off.

The sweep found **eight**. Five named #867, `status::done` — and **three of those five still
failed**, so #867 had been closed with three of its eleven named endpoints unrepaired, the evidence
sitting in the tree switched off. Two named #965, a privilege-escalation fix, and both passed: for
the whole period since that repair, an operator handing themselves a level-90 role had no pin
against it.

🔴 **And the first version of the sweep could not see those two.** Both name `#965` in a comment
written ABOVE the block, and the window only looked forwards — so the report said _naming no issue
at all_ about the best-documented pair in the file, and never asked GitLab whether #965 was closed.
A sweep for silent staleness that is itself silently blind is the joke that writes itself.

> **The rule:** un-skipping is part of closing. It belongs in the DoD of the issue being closed, not
> in a later cleanup — and `npm run issues:stale-skips` is the backstop, not the process. When you
> write the sweep, make its window reach **both** directions around the thing it scans: the
> convention you are scanning for is not the only convention in the tree.

### The status of a refusal is decided by the helper you reach for, not by the code you wrote

**Wave 7, 2026-09-18 (#932, #859).** Two adjacent lines in one validator:

```ts
if (!currencyCode) throw new ValidationError({ currencyCode: "campaign.currency_required" });
await getCurrency(currencyCode.toUpperCase()); // ← 404, no details.fields
```

The first is a 422 naming the field a panel draws its inline error from. The second is a 404 with no
fields at all, and **nobody chose it**: `getCurrency` is a lookup, it is right to throw a not-found
to its own callers, and the validator inherited that by using the obvious name. Five validators had
done the same thing.

What makes this worth a rule rather than a fix is that every property of it recurs. The helper's name
does not say what it throws. The call site reads as a resolution, not as a refusal. The type system
is satisfied. And the wrong status is visible only from the OUTSIDE — from a panel with nowhere to
put the message — so the layer that could see it is the layer that never runs in the unit test.

> **The rule:** a refusal's status is part of a function's contract, and a function that throws one
> owes it in its name or its doc line. A validator resolving a reference uses the `find*` form that
> returns null and raises its own error; if the only available form throws, add the null form rather
> than catching. The census that finds the rest is _which functions can REACH a `NotFoundError`_, not
> which ones contain one.

### Two vitest runs at once do not fail — they lie

**Wave 7, 2026-09-18.** Twice in one task I started a suite while another was still running against
the shared test database, and read the result. The second run reported **six** failures including
403s on an unrelated sidebar; run alone, the same file had **one**. Nothing in the output says
"contaminated": the failures are real assertions with real diffs, about state another worker deleted
underneath them.

The second half is the one that cost more time. A runner handed a path that matches nothing —
`test/integration/inventory-cost.test.ts`, which is `inventory-cost-entry.test.ts` — **exits 0 and
prints no summary**, so a grep for `Tests ` returns nothing, which reads exactly like "still
running". Three runs were thrown away to that.

> **The rule:** one runner at a time, and read the runner's own summary line — never a grep that can
> be empty for two different reasons. Append an explicit `RUNNER-EXIT=$?` to the log so "finished
> and failed", "finished and matched nothing" and "still going" are three distinguishable states.
> [[waiting-on-a-proxy]] is the same shape one layer up.

### A fail-closed guard that does not fail closed for the callers it has

**Wave 7 (W7.21), 2026-09-19.** The first design for the reserved-slug rule derived its reserved set
by reading the routes the content router had registered, and threw if asked before registration. It
was correct as a rule and wrong as a component: `slugify` is a pure function called from seeds,
fixtures and unit tests that never build an app, so **18 files and 132 tests went red** and every one
of them was the guard, not a defect. It was rewritten as an eagerly-declared list plus a boot-time
drift check — the same fail-closed property, in a place where failing closed costs the router author
a startup error instead of costing every caller a working function.

> **The rule:** decide fail-closed against the CALLERS a thing actually has, not against the one path
> that motivated it. A guard that cannot be evaluated by two thirds of its callers is a guard that
> will be deleted.

### A reservation that reserves too much is the same defect facing the other way

**Wave 7 (W7.21), 2026-09-19.** The first derivation of the reserved entry slugs took every static
segment of every content route, which reserved `specs` — a perfectly good slug that collides with
nothing, because the route carrying that segment is shaped so no entry slug can reach it. Over-
reserving reads as caution and is not: an operator is refused a name for no reason anybody can state,
and the rule is what has to be explained rather than the collision. It became a two-pattern collision
test, and every reserved name got a test **demonstrating the collision it prevents** plus a
completeness check that the demonstration list covers the derived set.

> **The rule:** a reservation is a claim that a specific request would otherwise be ambiguous. If you
> cannot write the request, the name is not reserved. And a guard whose subjects each fail
> differently needs a demonstration each, plus a check that the demonstrations cover the set — a
> count does not notice which member is missing.

### An unemittable status is invisible from the wire, so assert it against the generated contract

**Wave 7 (W7.21), 2026-09-19.** A route declared a 404 it could not produce. No behavioural test can
see that: there is no request that elicits the status, so every scenario passes whether the
declaration is there or not. The only place the defect is visible is the **generated OpenAPI
document**, and the only thing that notices its removal is `spec:diff`. The same run showed the
mirror: a property added to a shared schema that one of its two routes can never emit is likewise
invisible from either route's tests, and `spec:diff` reported it as a new declaration on a surface
that would never fill it.

> **The rule:** for anything the document says and the code cannot do, the assertion belongs against
> the generated contract. Behavioural tests measure what happens; only the contract measures what was
> promised.

### A cache-key repair belongs on the STORED response, not on the read

**Wave 7 (W7.22), 2026-09-19.** A public router varied its response by credential and did not say so.
The instinct is to fix the key where the cache is consulted; the fix that holds is to append the
`Vary` header on the response as it is sent — unconditionally, in `onSend` — because that is the copy
every intermediary stores and re-serves. A key corrected only at the read is correct for this process
and for nobody downstream.

> **The rule:** when a response can be stored by someone you do not control, the statement about what
> it varies by has to travel WITH it.

### An issue's count is a sighting, not a census

**Wave 7, 2026-09-19.** Three times in one wave the number in an issue was low: "the same `??`
decides `scope`, `targets`, `currencyCode` and `discountKind`" turned out to be seven fallbacks in
that function and 32 in the codebase; a reported pair of endpoints was five; a "two places" was four.
Nobody was careless — a reporter writes down what they saw while looking at something else.

> **The rule:** re-derive the population before designing the repair. The issue tells you the shape;
> it does not tell you the size, and a fix scoped to the sighting leaves the rest as debt that now
> looks deliberate.

### A branch taken before the question is read cannot honour it

**Wave 7 (W7.23), 2026-09-19.** A list sorted by a computed volume dropped its filters, because the
sort branch returned before the filter contract was resolved. The repair is not "also apply the
filters in that branch" — it is to resolve the contract first and let every branch receive it. The
shape recurs wherever a fast path is added beside a general one: the fast path is written against the
inputs it cares about, and the general path's later work becomes invisible to it.

> **The rule:** an early return is a promise that nothing below it applied. Check what is below.

### `null` is not an extreme, and a sort has to say where it goes

**Wave 7 (W7.23), 2026-09-19.** Sorting by a nullable counter put nulls at one end ascending and the
same end descending, because the comparator treated `null` as a value rather than as an absence. It
is not the smallest and it is not the largest; it has to be placed explicitly, in both directions,
and the test has to assert both — a single-direction test passes on exactly the comparator that is
wrong.

### An experiment run at the wrong layer proves a limit of that layer

**Wave 7 (W7.24), 2026-09-19.** A prior investigation concluded that a target kind "cannot be
inferred correctly" — and it had measured the inference **after** the merge with the stored row,
where the row's own kind always wins. The inference is perfectly derivable one line earlier, from
what the PATCH actually supplied. The conclusion was recorded in the repository and believed.

> **The rule:** a negative result names the layer it was measured at. Before inheriting one, check
> whether the experiment could have succeeded where it was run.

### A false comment is an alibi

**Wave 7 (W7.25), 2026-09-19.** A bulk audit row carried three counts and no ids, under a comment
reading _"(each record was audited by its delegate)"_. No delegate audited anything. The sentence is
why nobody looked: it reads as a decision already taken, by someone who had checked. A thin record
with no comment invites the question; a thin record with a confident comment answers it.

> **The rule:** a comment that justifies an absence is a claim, and claims are checkable. When a
> repair removes one, the replacement says what the code does **and** what it still cannot do.

### Measure before choosing the instrument

**Wave 7 (W7.25), 2026-09-19.** A task asked for a guard phrased as a text match — "this sentence
must not appear where the delegate has no audit call". Written that way it produced two hits and both
were false positives: the repair's own quotation of the sentence it had removed, and an honest
comment whose next line explains itself. **A phrase match cannot tell a claim from an explanation.**
Counting first — 185 audit call sites, three without a `targetId`, one of them the writer's own
signature and one a test — showed the real population was a single row, and that the checkable thing
was the shape, not the wording.

### Say what a guard cannot see, inside the guard

**Wave 7 (W7.25), 2026-09-19.** A source-reading rule checks that a field is **written**, not that it
is populated: `applied: []` leaves it green, measured by sabotage, while three behavioural scenarios
turn red on the same edit. Both halves are needed and neither is redundant — which is precisely what
a later reader will conclude about one of them unless the bound is written where they are standing.

> **The rule:** a bound that is written down is a bound; one a reader has to discover is a blind spot.
> Name the test that covers the other half, in the header.

### A guard's matcher is a claim about SPELLING, and spelling is not the defect

**Wave 7 (W7.26), 2026-09-19.** Wave 6 built a registry so that every PATCH falling back on a stored
value would say whether an explicit `null` could reach it. It swept `?? existing.<column>`. The bug
reported in #831 lives in a service that writes `?? existing?.<column>` — one optional chain, because
the stored row is a parameter the create path does not supply — so the registry was **green while
carrying the exact defect it was written for**, across seven fallbacks in one function. Widening the
matcher to the four names this codebase gives a stored row added 21 sites and two more real defects.

The pre-filter was the same mistake one layer down: it skipped a file unless it contained the binding
literally, while the pattern it guards allows a parenthesis after the operator, so
`?? (row.message ? … : null)` never reached it.

> **The rule:** when a registry is green, ask what spelling it assumes. And a cheap pre-filter that
> can hide a site is not a cheap filter — make it broader than the rule it feeds, or drop it.

### The blind spot was in the INSTRUMENT, not in any of the rules

**Wave 7 (W7.26), 2026-09-19.** Sixteen test files stripped comments before matching, all of them
with a block-comment `replace` followed by a line-comment `replace`. The order is the defect: the
block pass runs first, so a slash-star written inside a line comment or a string opens a comment
nobody opened, and everything to the next star-slash leaves the sweep. Measured: three files and
**124 lines** of `src/`, the largest being the entire body of `updateRedirect` — a `findUnique`, an
`update` and an audit call — hidden because a comment above it mentions a `/old/` + star glob. Every
rule sharing the helper was blind to the same lines, and a rule that cannot see a line reports it
clean. Swapping the passes does not fix it either: a `//` inside a string then eats its line, and
`src/` is full of URLs.

> **The rule:** when several rules share a helper, the helper is a single point of silent failure and
> deserves its own tests with a positive control. Sixteen copies of one defect is one repair, not
> sixteen — and a guard that refuses the idiom keeps it one.

## 7. Standing rules

**A setup guide nobody ran is fiction, and it fails for the next person, not for its author.**
Executing a documented bring-up from a clean clone is the only acceptance criterion in a docs task
that can actually fail. M53 ran the README's own steps on 2026-09-02 and found two defects that had
survived every review: `npm run prisma:seed` dies on a fresh `.env` with `ENCRYPTION_KEY is not set`
— **after** writing the admin row and printing a one-time developer password, so it reads as a late
problem in a working process rather than a missing first step — and `scripts/bootstrap-secrets.ts`
documented an invocation that cannot work, because bare `node` on a file importing `.js` specifiers
exits `ERR_MODULE_NOT_FOUND`. Neither is exotic. Both survived because nobody had executed the page.

- **No AI trace** anywhere: commits, code, comments, issues, MR titles or bodies. The author
  is the owner.
- **ASK before each push.** Push and merge are separate permissions. **You never merge** — the
  coordinator merges.
- Stage explicit paths. Never `git add -A`.
- `.claude/skills` and `.claude/commands` are committed; nothing else under `.claude/` is.
- `tools/project-mcp/knowledge/99-notes.md` is **never** committed — and do not run `compact-prep`
  in a worktree. Your durable places are your **commit**, your **`docs/mr/<branch>.md`**, and your
  **GitLab issue**. Nothing else you write is visible to anyone. **They are not equivalent, and only
  the issue survives the merge** — an MR body has the same half-life as a code comment nobody
  re-reads: one person, on the day it merges. So a finding you are right not to _fix_ still has to be
  **filed**, or "recorded" means recorded somewhere that stops being read the moment the branch is
  gone. (M55, 2026-09-03, on #694.)
- Keep a running report at `docs/mr/<branch>.md` under ~5,000 tokens, updated per task. It is what
  survives a compaction.
- Report progress by **commit time**, not by being alive. A finished-but-unpushed branch reads to the
  coordinator exactly like a dead one.

## A green sabotage on a multi-site change has a third reading: the wrong site

**W8.16 (#915), 2026-09-20.** The change threaded one optional value onto delivery rows at two
places — the queued row and the skipped row. Deleting it from one of them changed nothing: every
scenario stayed green. The usual two readings of a green sabotage are "the guard is blind" and "the
line is dead". Neither applied. The line was live, the guard was sound, and the edit had simply
landed on the site no scenario reached.

Re-aiming it at the other site reddened three scenarios at once, which proved the guard. But the
first result was the more valuable one: it named an untested production site that a diff review would
have passed, because the two sites are four lines apart and look identical.

**The rule:** when a change writes the same value at more than one site, sabotage **each** site
separately. A single green tells you nothing until you know which site you hit, and "the guard is
blind" is the least likely of the three explanations.

## A conditional assertion can pass over an empty set — probe the set before trusting the green

**W8.16 (#915), 2026-09-20.** The scenario written to close the hole above produced the refusal by
disabling the event's route, then asserted `if (rows.some(r => r.status === "SKIPPED"))`. It passed.
Probed by replacing the body with an assertion that must fail, the set was `[]`: a disabled route
makes `notify()` return **before** it writes anything, so there was no row of any kind. The scenario
would have passed for ever while guarding nothing, and it was written _specifically_ to close a hole
a sabotage had just exposed.

**The rule:** an `if` around an assertion is an enumeration, and every enumeration owes a
non-emptiness check. Either assert the set's size first, or find a path that makes the case
unconditional — here, switching off a `mandatory: false` group, which is a real refusal that really
writes a row. This is the same shape as _an enumeration over a set that is empty by construction_,
arriving through a different door: there the set was empty by design, here by a control-flow fact the
author did not know.

## Read the registry before adding the dimension it already has

**W8.17 (#1002), 2026-09-20.** The task described a port that could not express a purpose, and the
repair — a `purposes` list on one shared adapter type, with the purpose-specific method made
optional — was written and typechecked before the provider barrel was opened. The barrel exports
**three** registries, and the second one's own comment rejects the design just built, giving as its
reason the exact defect the issue reports: one registry "would let a configuration name a translator
for the assist purpose and fail at the first invocation instead of at the configuration".

The real defect was one layer up: the configuration service asked the translation registry at every
one of its four lookups, whatever the row's purpose. Two files, not twenty.

**The rule:** before widening a port, read every module the port's barrel exports. A capability a
design appears to lack is often a capability one caller is not using, and the difference between
those two is the difference between a two-file fix and a twenty-file rename. The tell that it was
the second kind: an existing comment arguing _against_ the design being written.

## A prose rule must be measured against the whole table before it is asserted

**W8.17 (#920), 2026-09-20.** Three candidate rules were written for "an exemption's reason must
describe the thing it exempts", and the first two were discarded on evidence rather than on taste:
requiring the reason to mention every significant word of its key fails **77 of 120** entries, and
forbidding a reason to name a different schema finds **10** entries that all do it deliberately, as
`on the X precedent` citations, while the entry that prompted the rule names no schema at all.

The one that survived checks a claim the **code** contradicts — an exemption saying the array is
build-declared, keyed on a collection a POST mints members into — and needed two refinements that
only measurement produced: scope to the route's own path, not the file's, and require the POST to
return the list's own `items:` schema, because `POST /admin/exports` means _run this_ rather than
_create one of these_.

**The rule:** a `_meta` rule over a prose table is a claim about that table, so measure it against
every row before asserting it. A rule with a 64% failure rate is a wall; a rule with no failures may
be finding nothing. Either way the number is knowable before the rule is committed, and the shape of
the false positives is what turns a guess into a predicate.

**And its corollary:** a phrase matcher cannot tell a claim from a **quotation of a discarded
claim**. The corrected entry re-triggered the rule by narrating its own history in the old claim's
words. Reword the entry; do not teach the matcher about quotation marks, or the guard can be
silenced with punctuation.

## A sabotage that matches nothing looks exactly like a sabotage the guards miss

**W8.18 (#996), 2026-09-20.** Three sabotages were applied to the duplication repair. The third —
emptying the root's initial taken-set — reddened nothing, and the natural reading was that the line
had no effective guard. It had five. The edit had never applied: wrapping the transaction in a
`try` block had reindented the target by two spaces, and a `replace` keyed on the old indentation
matched nothing and reported success, because a no-op replace is not an error.

This is the third reading of a green sabotage — after "the guard is blind" and "the line is dead" —
arriving through a door the earlier entry did not name: not the wrong site, but **no site**.

**The rule:** a sabotage is only evidence once the edit is confirmed present. `diff` the file, or
`grep -c` the sabotaged text, before drawing any conclusion from the green. Tooling that edits by
string match must prove the match happened; a formatter run between writing the original and
sabotaging it is enough to break every one of those keys at once.

## A schema sabotage is not reversed by reversing the file

**W8.19 (#858), 2026-09-20.** The repair was a migration, so the sabotage had to be a live `DROP
INDEX` / `CREATE UNIQUE INDEX` against the test database rather than an edit. It reddened the right
scenario. Reversing it against the database it was applied to was not enough: the suite runs on
per-worker databases derived from a template, and two of the eight (`_w5`, `_w6`) still carried the
full index afterwards. A later run on one of those would have failed for a reason nothing in the
working tree could explain.

**The rule:** when a sabotage touches schema rather than source, enumerate every database the suite
can reach and verify each one before moving on — `pg_indexes` over `datname LIKE '<test-db>%'`, not
just the one the sabotage was typed into. Unlike a file, a schema change leaves no diff to inspect
and no `git status` to notice it.

## A guard whose allow-list is empty refuses everything and looks careful

**W8.20 (#933), 2026-09-20.** The field allow-list lived in module state, set by a wrapper that only
one of three call paths entered. The other two got the empty set, so every predicate was refused —
and a refusal is what a guard is _supposed_ to produce, so the surface looked strict rather than
broken. It stayed that way long enough for a security AC ("a saved search cannot reach another
type's field") to be true **by accident**: an empty set refuses the attack and the feature equally.

**The rule:** when a guard's allow-list is data rather than a literal, a scenario must prove that the
list is non-empty on the path under test — the permitted case, not only the refused one. A guard with
nothing in its list passes every negative scenario ever written for it.

**And the repair that generalises:** a property of the REQUEST belongs in the request's own argument,
never in module state a wrapper sets. The comment justifying the seam here was half right — the
allowed set really is a property of the request — and drew the wrong conclusion. Converting it to a
required field of the audience type found four call sites at compile time, where a `_meta` rule would
have checked only that authors remembered. Prefer a required argument to a rule policing an optional
one: the rule is a test that can be wrong, and the argument is a thing that cannot be forgotten.

## A fixture in the shape the database normalises to cannot fail an order-sensitive comparison

**W8.21 (#985), 2026-09-20.** The repair compares a `jsonb` column key-order-insensitively, because
Postgres normalises key order on write (by key length, then bytewise). The scenario proving it sent
`{ fa, en }`, then re-sent `{ en, fa }` — and `{ en, fa }` is precisely what Postgres had already
stored `{ fa, en }` as. So a deliberately broken `JSON.stringify(a) === JSON.stringify(b)` matched,
and the sabotage stayed green on the one assertion written to catch it.

Measured against the database (`SELECT '{"fa":..,"en":..}'::jsonb::text`) and re-aimed at
`{ fa, en }`, the spelling that does **not** match storage.

**The rule:** when a comparison is order-, case- or whitespace-insensitive, the scenario must send
the spelling the storage layer does not itself produce. A fixture that happens to match the
normalised form tests the normaliser, not the comparison — and it is the same failure as _a fixture
chosen for the feature is not chosen for the sabotage_, arriving through the database rather than
through the author.

## A per-row `try` inside one transaction is not per-row isolation

**W8.23 (#1090), 2026-09-20.** `previewImport` ran every row through the definition's real `apply`
inside one transaction, with no per-row error handler, so one unwritable row threw out of the whole
preview. The obvious repair is a `try/catch` around the row, and it is **wrong in a way that passes
its own test**: PostgreSQL aborts a transaction on any server-side error, so rows after the offender
all fail with `25P02` and are reported as failures too. A two-row fixture — one good, one bad —
cannot see it. A ten-row fixture with the offender at row 4 turns one real failure into eight, and
that is worse than the crash it replaced: a crash is obviously wrong, and "rows 4–500 could not be
saved" is an answer, so the operator fixes the wrong file.

The issue's own risk note said to **measure this rather than assume a `try` works**, and measuring is
what produced the shape: `SAVEPOINT` / `ROLLBACK TO SAVEPOINT` per row, confirmed to restore the
transaction well enough that a Prisma **model** call — not merely raw SQL — works again afterwards,
with the outer rollback still discarding everything.

**The rule:** "catch it per row" is only isolation when each row owns the unit the failure destroys.
Inside a shared transaction the unit is the transaction, so the scenario must put **work after the
failure** and assert that it succeeded. A fixture whose offender is last, or next to last, cannot
distinguish isolation from its counterfeit — the same shape as _a conditional assertion over an empty
set_, with the empty set being "the rows that came after".

## An error's class cannot tell you what the database did

**W8.23 (#1090), 2026-09-20.** The preview had to report a schema refusal and a service refusal
differently, and the inviting classifier is the error's own class or code. Measured, it cannot work:
a duplicate key (`P2002`) and a `findFirstOrThrow` that matched nothing (`P2025`) are both
`PrismaClientKnownRequestError`, and only the first aborts the transaction. Any hand-kept list of
codes is a copy of a fact the driver owns and may change, and it fails **silently** — a miscategorised
row still reports a failure, just the wrong one, so no test goes red when the list falls behind.

The classifier that cannot drift asks the database: after a row throws, a trivial `SELECT 1` succeeds
or raises `25P02`. That is not a proxy for "did the database refuse this" — every server-side error
aborts the transaction and every client-side one leaves it usable, so it is the same fact, and it
costs one round trip per failed row and none per successful one.

**The rule:** when a classification is really a question about a system's state, ask the system.
Deriving it from an error's shape re-implements someone else's invariant, and re-implementations of
an invariant drift without failing.

## A helper that returns a boolean standardises the question and leaves the order

**W8.24 (#899), 2026-09-20.** Three public readers answered one operator switch three ways, and the
worst of them — reviews withholding the list while still publishing the rating average — was **not**
missing the check. It had the check. It ran it one statement after the aggregate it was supposed to
withhold.

The obvious repair, and the one the AC's wording invites ("derive the check from one helper"), is
`displayIsActive(config)`. It would have been called in exactly the same wrong place. Standardising
the question leaves the ordering, and the ordering was the defect: every one of the three readers was
written by somebody who knew the switch existed.

`ifDisplayed(config, withdrawn, read)` takes the read as a callback, so everything the surface would
serve sits inside a function that is not called. A reader cannot compute an aggregate before the
switch is consulted — not because an author remembered, but because there is nowhere to put it.

**The rule:** when the defect is _when_ something ran rather than _whether_ it ran, a helper that
returns the answer does not fix it — only one that owns the control flow does. And a helper is the
one answer only while everybody calls it, so confine the thing it wraps: the companion rule here
allows `displayActive` in the four files that define it and nowhere else, so a fourth surface meets
the rule instead of a reviewer's memory.

## A mask is only a mask against what it claims to be

**W8.24 (#901), 2026-09-20.** A spam post is reported to its author as `PENDING` so a spammer gets no
signal, and an edit refusal defeated it by 409-ing on the real status. The repair looks like one
line: refuse on the masked status instead.

It passes the scenario the AC asks for — a `SPAM` post and a `PENDING` post edited by the same
author, indistinguishable — and it **introduces the same oracle backwards** in the other
configuration. Under `moderation: "auto"` a clean post is `APPROVED` and therefore not editable, so
masking `SPAM` to a hard-coded `PENDING` would have made the spam post the only post its author could
edit. `PENDING` also never occurs legitimately there, so the mask was already an announcement.

The mask has to ask what a **clean post in this configuration** would have been. Both settings then
answer identically, and the cost was a reordering: the edit path already loaded the config.

**The rule:** a mask claims a value is the ordinary one, so it is only correct against the set of
ordinary values — and that set is usually configurable. Enumerate the configurations that change it
and assert the indistinguishability in each; a scenario written in one setting will pass while the
mask is inverted in the other. It is _a permission test can only distinguish permissions that some
actor distinguishes_ arriving through configuration instead of through actors.

## An edit that matches everything

**W8.24, 2026-09-20.** A scripted edit computed its target as a slice between two `index()` calls,
and the second string occurred **earlier** in the file than the first. Python returns `""` for a
reversed slice rather than raising, and `str.replace("", new)` inserts between every character: a
17 KB source became 3.6 MB, with the replacement repeated once per character.

The lane already carries _a sabotage that matches nothing_ — an edit whose target was not found, which
leaves the file untouched and the run green for the wrong reason. This is its mirror, and it is
louder but not self-announcing: the command reported success, and the next command was a typecheck
that would have taken minutes to fail.

**The rule:** an edit is not applied until something measured says so, in both directions. Check the
file's size or the occurrence count after a scripted replace — one expected hit, not zero and not
thousands — and assert the slice's start precedes its end before using it.

## A fixture where the right answer and the wrong answer are the same number

**W8.25 (#900), 2026-09-20.** A paged read's `total` described the unfiltered set: ten rows back,
thirty claimed. The scenario waiting for it seeded three posts, filtered to one, and asserted
`total: 1` on a page that held one row — so `items.length` would have satisfied it, and so would any
repair that counted the page instead of the set.

The fixture needs **three numbers that differ**: thirty in the table, ten inside the filter, four to
a page. Then the total (10) is neither the unfiltered count (30) nor the page's length (4), and only
the right answer passes.

**The rule:** when an assertion is a single number, ask what else could produce it. A list's total
has at least three plausible wrong answers — the page's length, the unfiltered count, and the
requested page size — and a fixture must separate the true one from all of them. It is _measurement
cross-check_ applied to a fixture instead of to a population.

## Read the code a new rule flags before believing the rule

**W8.25 (#900 AC4), 2026-09-20.** A fresh registry reported one offender, in a file the task had
never touched. It was wrong twice: a regex read `where: { userId, createdAt: { gte } }` and truncated
it at the first comma, and the clause compared every `count` in a block against the block's _first_
`findMany` — and that block held two correct pairs, login attempts and audit rows, so the audit count
was being measured against the login list.

Both bugs pushed the same way — toward a false positive — and the tempting response to a new rule's
first finding is to fix the code it names. Fixing that file would have "resolved" the failure and
shipped a rule that cannot see its own population.

**The rule:** a new registry's first offenders are evidence about the _predicate_ as much as about
the code. Open the flagged site and decide which is wrong before changing either — and when a
predicate must read structure (a nested object, a balanced expression, calls paired by receiver), a
regex is the wrong instrument and a small scanner is the right one.

## Moving a bounded read into a helper can blind the guard that reads it

**W8.25, 2026-09-20.** Making the page and its total come from one `where` meant extracting a helper.
The first version handed that helper an assembled `where` — correct, tested, green — and the
parent-scope registry went quiet, because it looks for the parent key in the function that _queries_
and the narrowing now happened one frame up. A second registry lost its `take:` pin for the same
reason: the pin was keyed on the exported name, and the bounded read had moved inside.

Neither was repaired by exemption. The helper takes `entryId` and builds the narrowing itself, so the
read says what it does again; the `take:` pin follows the code that holds the bound.

**The rule:** a guard that reads source is coupled to the shape of the source, so a refactor can
satisfy every test and still remove the thing a guard was looking at. When one goes quiet after a
move, prefer restoring what it reads over exempting the file — an exemption is permanent and the
refactor was not. This is _a guard blinded by its own author's refactor_, met from the other
direction: there the author deleted the evidence, here they relocated it.

## A helper with two callers has two right answers, and raising one of them is a decision

**W8.26 (#926), 2026-09-20.** A status-blind lookup let a public surface serve an unpublished form's
fields. The obvious repair — raise the 404 inside the helper that resolves the form — was green on
its own scenario and tripped a registry from another task: #859's rule says a function that builds
field errors must not have the status of one of its refusals decided by a lookup helper, and the
helper had a second caller that validates.

Two callers, two right answers: the public view owes the same 404 its sibling endpoint gives, and the
validator owes something a validator may raise — here a 409, because a case whose form was
unpublished mid-flight must not be fillable and must not quietly persist an empty payload.

The shape that fixes it is a helper that **reports** rather than refuses, and enough distinctions in
its return to let each caller decide: `[]` for "no form attached", `null` for "a form the public may
not see", and the fields otherwise. Two answers would have conflated the first two, which is how a
case gets created with no data at all.

**The rule:** a `throw` inside a shared helper is a status decision taken on behalf of every caller,
including the ones that do not exist yet. When a helper is reached from more than one surface, make
it return the distinction and let each surface name its own refusal — and when only one caller exists
today, the question is still worth asking, because the second caller is what turns the shortcut into
a defect.

## A required argument names the call sites a grep does not

**W8.26 (#926), 2026-09-20.** The audit found six callers of a status-blind lookup by grep, and
classified each as public or admin. Turning the audience into a **required parameter** compiled — and
named two more, in files the grep's output had not reached.

Both were admin paths that nonetheless needed `"public"`, which is the part a rule would have got
wrong too: the question is not "is this caller an admin" but "may the surface that will render this
see it". An album's lead form and a case type's form are validated by admin writes and rendered to
anonymous readers.

**The rule:** when the repair is "every caller must remember X", prefer a parameter that cannot be
omitted over a registry that checks whether it was. The parameter enumerates the population for you,
at compile time, including the members your survey missed — and a survey that missed two of eight is
the normal case, not a bad day.

## Two comparisons that agree are not one value

**W8.27 (#960), 2026-09-20.** One configured limit, `ugc.maxDepth`, was enforced by two expressions
in two files: the writer compared `depthOf(parent) + 1 > maxDepth` and the renderer recursed
`while (depth < maxDepth)`. They are the same predicate and they agreed, so every test passed — and a
third site had no check at all, which is how an official reply past the limit came to be stored
`APPROVED` and never rendered.

Agreement is what hides this. Two sites that disagree produce a visible bug on the first fixture that
crosses the boundary; two that agree produce nothing, and the _next_ author reads one of them, writes
a third spelling, and gets the off-by-one wrong — or, as here, writes no spelling at all, because
nothing named the rule loudly enough to be looked for.

The repair is a predicate both sides call, and the off-by-one written out in prose beside it: a
top-level post is depth 1, so `maxDepth: 3` holds three levels and the third may not be replied to.

**The rule:** when a configured limit is enforced in more than one place, the duplication is the
defect even while the copies agree — and the test that would catch a disagreement cannot catch a
missing copy. Give the limit one predicate, phrased about the same subject both callers hold, and
state the boundary in words: every bug in an off-by-one area is an argument about whether the first
element counts.

## A refusal placed above the side effect needs no second guard

**W8.27 (#960 AC3), 2026-09-20.** The task asked that no notification be sent for a reply that will
not be rendered. There are two ways to satisfy it: a condition around the `notify` call, or a refusal
before the write that creates the thing being notified about.

The second is strictly better and costs nothing — the email and the visibility then agree _by
construction_, with no second condition to keep in step with the first. A guard around the notify
would have been a fourth place the depth rule lived.

**The rule:** when an AC says "and X must not happen either", check whether the primary refusal can
be moved above X instead of guarding X separately. Two conditions expressing one decision is the
shape of the previous entry, arriving through a side effect rather than through a limit — and assert
both halves anyway (no email _and_ no row), because "it was refused" and "nothing was written" are
two claims and a status code proves only the first.

## Check whether the frozen artefact actually moves before deciding to unfreeze it

**W8.28 (#849), 2026-09-20.** The plan said the real subject of this task was a byte-for-byte frozen
export fixture, that widening the column set would change it, and that unfreezing it was an owner
decision rather than a local fix.

Measured after the change: **the fixture is byte-identical.** The widening was a _union_ with the
current column set, and the fixture's form has never lost a field — so the union equals what was
already there. There was nothing to unfreeze, the migration suite passed untouched, and the freeze
kept its meaning.

Regenerating first would have produced the same bytes and looked like diligence; regenerating a
fixture that did not need it is how the next person learns that regenerating is routine, which is
exactly what a freeze exists to prevent.

**The rule:** "this change will move the frozen artefact" is a prediction, and predictions about
additive changes are wrong more often than they are right — an addition that is conditional on data
the fixture does not contain moves nothing. Run it and diff before opening the decision; the cheap
measurement is what tells you whether there is a decision to make at all.

## A label that lives on the join row dies with the join row

**W8.28 (#849), 2026-09-20.** An export column named a form field by its per-form **label override**.
The override is a column on the assignment row joining the field to the form — so when the task made
removed fields keep their columns, those columns came back under a _different_ name than they had the
day before: the label stored with the answers, because the assignment carrying the override was gone.

It is the right answer, and it was found by a scenario failing on a header string rather than by
anyone reasoning about it. Two labels existed for one field and nothing in the code said which
outlived the relationship.

**The rule:** when a display name is stored on a relationship rather than on the thing named, deleting
the relationship renames the thing. Before building a feature that outlives the relationship — a
historical column, an audit line, an archived receipt — ask which of the available names survives, and
say so in the test; the surviving name is usually the one captured at the time, and it is usually also
the more honest one.

## A derived property is a proxy, and a proxy breaks when the thing it stood for moves

**W8.29 (#888), 2026-09-20.** A case was editable while `submittedAt` was null. That is not
editability; it is a _proxy_ for "the applicant has finished", and it held exactly until an operator
moved a case backwards to ask a question — at which point the stamp stayed set, the case stayed
locked, and the applicant could not answer what they had just been asked.

The tempting repair is to clear the stamp. It makes the proxy true again and destroys the fact the
column carries: when the case was first submitted. The right repair is to give the property its own
name and its own source — here the configured status — and leave the timestamp meaning what it has
always meant.

**The rule:** when a boolean is read off a timestamp or a nullable column, name what it is actually
asking. If the answer is "whether X has happened yet", it will be wrong the first time X is undone —
and undoing is usually a feature somebody adds later, not a bug. Two follow-on defects here were
invisible until the property was separated: a re-submission computing its next status from the
_initial_ status, and a re-submission overwriting the very timestamp the proxy had been standing on.

## A declared-but-unreachable status is worse than an exemption

**W8.29, 2026-09-20.** Adding a config read to a GET made a status-coverage rule fail: the handler
chain could now reach a helper that throws a 409. Two easy answers — declare 409 on the route, or
exempt the route — and both are wrong in the same way. The read wraps that helper in a `.catch`, so
the 409 genuinely cannot arrive; declaring it pads the contract with a status no client will ever
see, and exempting it suppresses a rule that was right to look.

The third answer is to make the analysis _correct_: call the pure resolver that returns null instead
of the wrapper that throws, so the chain cannot reach the class at all. Less code, an exact contract,
and the rule stays sharp.

**The rule:** when a static rule flags a status a `try`/`.catch` makes unreachable, prefer removing
the throw from the chain over declaring the status or exempting the route. A rule that reads source
cannot see a `catch`, and every exemption you add to work around that teaches the next reader that
the rule is noisy.

## Verifying and spending are two operations, and only one of them is destructive

**W8.30 (#927), 2026-09-20.** A single-use download link was checked and burned in one call, at the
top of the handler, before the file was known to exist. A download that ended in a 404 therefore cost
the customer the link as well as the file — and nothing about the code looked wrong, because the
atomic spend was correct and the checks around it were correct.

Separating them is almost free: everything that can _refuse_ stays where it was, because refusing
early is right and refusing is not destructive. Only the conditional UPDATE moves, to the point where
the bytes are known to be obtainable.

**The rule:** when a gate both validates a credential and consumes it, the consumption belongs at the
moment the thing being paid for is actually delivered, and the validation belongs as early as
possible. They are usually written as one function because they read as one idea — "use the token" —
and the cost of that only appears on the failure path, which is the path nobody tests.

## Reordering a guarantee means re-proving it — and two requests under `Promise.all` may not race

**W8.30 (#927 AC3), 2026-09-20.** Moving a single-use spend later is exactly the change that turns a
one-use link into a two-use link under a double-click, so the task wrote a concurrent scenario: two
`app.inject`s under `Promise.all`, asserting `[200, 410]` and one spent row. It passed.

**Then the sabotage passed too.** Removing `if (!consumed) throw` — deleting the atomicity the whole
reordering depends on — left the scenario green. Measured directly, the two requests _do_ sometimes
race (under the sabotage they answer `[200, 200]`), but only when the interleaving happens to be
tight. When they serialise instead, the loser is refused by the earlier `grant.usedAt` check rather
than by the conditional UPDATE, and the scenario passes either way. Re-run five times against the
sabotage, the HTTP version failed three.

The fix is to **force** the interleaving rather than hope for it. The reordering split verification
from spending, so the test can hold both verified spends — both of which saw `usedAt: null` — and
then run them together. That window is the only thing the conditional UPDATE guards, and the
scenario now fails on all five runs against the same sabotage.

**The rule:** `Promise.all` over two HTTP requests schedules them; it does not interleave them at the
line you care about. A race scenario must be able to say _which two operations are in flight at
once_, and if the code cannot be made to hold that state, the test is a coin toss dressed as a proof.
Sabotage it and re-run several times: a race test that reddens sometimes is a race test that is green
sometimes, and the sometimes is the half you will see in CI. This is _reproducing a race_ — a delay
is not an interleaving — arriving through a refactor's own verification.

## An unspent row is half the claim

**W8.30 (#927 AC1), 2026-09-20.** "The link was not spent" is easy to assert and easy to satisfy
wrongly: a grant can be unspent and still unusable, because the failed attempt left something else
behind — a rate-limit counter, a revoked flag, a cached refusal. The assertion the customer cares
about is not that a column is null; it is that the link _works_ on the next try.

So the scenario breaks the file, requires the failure, requires `usedAt` to be null, then **repairs
the file and downloads successfully**.

**The rule:** when a fix is "X survives a failure", assert that X is still _usable_, not merely that
its stored state looks untouched. The state is a proxy for the capability, and this lane's recurring
lesson is that proxies are where the defects hide.

## A gate in front of a gate makes the inner one unreachable and the comment true

**W8.31 (#1001), 2026-09-20.** Assist actions each declare the capability an operator needs, and both
handlers check it. A blanket `content.*.edit` hook sat on `onRequest` in front of that check, so the
two actions declared for **media** rights were unreachable by media operators — the inner gate was
correct, thorough, per-action, and never reached.

The file's own header comment said _"the per-action capability is checked here rather than a single
blanket one"_. It was describing the controller, truthfully, while the route above it did the
opposite. Both halves were accurate about themselves.

**The rule:** when a per-item authorisation check exists, look for a coarser one earlier in the
chain — a route hook, a middleware, a guard on the parent resource. The inner check's _existence_ is
what makes the outer one invisible: reviewers read the specific check, find it correct, and never ask
whether anything runs first. And a comment describing one layer is not evidence about the layer above
it.

## Removing a blanket gate is only safe where a specific one exists

**W8.31 (#1001), 2026-09-20.** Deleting the `onRequest` hook from the assist routes was the repair —
except one of the three routes it covered has no per-action check to fall back on. `discard` takes a
usage id, not an action key, so removing its hook would have left a ledger write open to any
authenticated administrator: the fix for an over-tight gate, quietly shipping an absent one.

Caught by counting the hook's call sites before deleting it (three, not two) and asking what each one
was protecting. The hook stays on that route, the asymmetry is written beside it, and its real
consequence — a media operator who can accept a suggestion but not discard it — is filed rather than
left as a comment.

**The rule:** a blanket gate usually covers more routes than the one you are fixing. Enumerate them
and name the specific check that replaces it _for each_; where there is none, the gate stays and the
gap gets an issue. "I removed the check and the tests passed" is the report of a suite that never had
a scenario for the route you widened.

## Moving a throw behind a helper empties the registry that reads throw sites

**W8.32 (#1099), 2026-09-20.** `message-params-bound.test.ts` checks that every throw of a message
with a `{placeholder}` binds it, and it finds throw sites by matching a literal `messageKey:`
property. Converting 57 refusals in `content-relations.config.ts` to a local
`refuse(path, messageKey, params)` removed all 57 from its population in a single commit. The rule
stayed green, and its floor — `checked > 100` — stayed true, because the floor is a floor and the
loss was a few dozen out of a few hundred.

Worse: three modules were already in that state, `config-validation.ts` among them. The **#833**
repair in wave 7 did exactly this to exactly this rule, and nothing said so. A rule whose population
is derived textually loses members whenever somebody improves the thing it reads, and improvement is
the common case — the sites move because a refactor is good, not because anybody is hiding them.

The fix is not a list of helper names. The rule recognises a keyed helper from its **declaration** —
second parameter named `messageKey` — scans its call sites through the same obligation, and pins the
modules that declare one **by name**, so a rename fails a test instead of shrinking a population.

**The rule:** when you funnel throws through a helper, grep for the registries that read those throws
textually and check they still see them. A textual registry's population is a fact about the
codebase's _spelling_, and refactors change spelling for a living. Pin the members, never a count: a
count that moved tells you it moved and nothing else, and the interesting direction — a module
leaving — looks identical to a module that was never there.

## A per-field reason is rendered with the error's parameters, not its own

**W8.32 (#1099), 2026-09-20.** `details.fields` maps a path to a message KEY, and the error handler
localises each value — with the params of the ERROR, the ones shaped for the one-line banner. So a
field whose reason interpolates something the banner never mentions renders with the brace intact,
in the map a panel puts beside the input, while `error.message` above it is clean.

The channel-config repair was one key away: `validation.type` for a wrong-typed field would have
shown `Must be of type {type}` on every offender. It reads like a reasonable choice, and both halves
of the #974 guard would have missed it — the static half scans `messageKey:` properties and a field
map has none, and the rendered half checked only `error.message`.

So the rendered half now checks every `details.fields` value too, which is one line and covers every
refusal the whole endpoint suite asserts.

**The rule:** a message key used as a `details.fields` value must interpolate nothing, unless the
error's own params happen to bind it. And when you extend an envelope with a second place a message
can appear, extend the guard that reads the first one — a guard written for `message` does not
become a guard for `details` by the envelope growing.

## A later pass that asks a weaker question overwrites the answer to the stronger one

**W8.32 (#1099), 2026-09-20.** `buildStoredConfig` validates each supplied field, then sweeps the
required fields and reports any whose merged value is empty. Once the per-field reasons were carried
per path rather than joined into a sentence, the sweep's plain assignment silently replaced them:
a rejected value is never merged, so every field the first pass faulted is _also_ empty, and the
operator who typed a port of `not-a-number` was told the port was missing.

The two passes were never in conflict while the output was a set of names — both wanted `port` in the
list. Adding the reason made them disagree, and the disagreement was invisible because the second
pass is a superset of the first: its condition is implied by theirs.

**The rule:** when a collector starts carrying _why_ as well as _what_, re-read every later writer
into it. A second pass whose predicate is implied by an earlier one clobbers rather than adds, and
the test that catches it needs two faults of **different kinds** in one submission — one fault of
each kind passes whichever order you pick.

## A hand-maintained list is answered with a row, not an exemption

**W8.32 (#1099 AC4), 2026-09-20.** The AC asked whether wave 7's rule covers a fifth surface without
a new exemption, and required the answer before the repair. It does not, and it cannot: the rule is
four file paths written out, with a comment saying a derivation "would have to decide what counts,
and the answer would drift". That is the finding, and it is not a defect in the rule.

The distinction worth keeping is which direction the entry points. An **exemption** excuses a file
from an obligation; a **row** subjects it to one. The same edit — adding a string to an array in a
`_meta` test — does opposite things depending on which array it is, and "I added it to the list" is
therefore not a report.

It also pays to prefer the coarser key. The list is per FILE, so adding
`content-type-admin.service.ts` dragged in an unrelated pointer-less 400 — an unknown `fieldId` on
attach — that a rule keyed per refusal would have left untouched. A rule that catches things you were
not looking for is doing its job.

## A control byte in a source file makes it invisible to every grep

**W8.32 (#1099), 2026-09-20.** `src/services/inventory/options.ts` built a canonical variant
signature with a NUL separator written as the **byte itself** rather than as the escape
`\u0000`. It compiled, it ran, and it was correct. It also made `file` report the source as
`data`, so `grep` treated it as binary and matched nothing in it: `grep -rn "option_not_declared"
src/` came back with the catalogue entries and not the one line that uses the key. The sweep that
found the defect this task was chasing walked straight past the file, twice, and reported a clean
result both times.

Python read it fine, which is how it was eventually found, and Node reads it fine, which is why every
`_meta` registry — all of which read sources through `node:fs` — still saw it. So the blindness was
partial and therefore worse: the CLI tools a person reaches for said one thing and the suite said
another, and nothing reconciled them.

**🔴 And there is no grep that tells you grep is skipping something.** `grep -rIL ''` looks like it
should list exactly the binary files — `-I` treats them as non-matching, `-L` prints non-matching
files — and it prints nothing. So does `grep -rlP '\x00'`. The skip is not reported through any flag
of the tool doing the skipping. What names them is `file(1)`, which says `data`, or any reader that
is not grep: the rule added for this found a SECOND file the same day, a dedupe key in
`entry-reference.repository.ts`, that every grep in this session had already passed over.

**The rule:** write control characters as escapes, and do not trust a tool to report its own blind
spot. A population derived by `grep` is a population of the files `grep` was willing to read, and it
will not tell you which ones those were — put the check in something that reads the bytes.

## A recorded sabotage is a claim about the layers that existed when it was run

**W9 (#1096), 2026-09-21.** `GET /menus/{slug}`'s scenario doc recorded its sabotage: give
`toPublicNode` an `id` and S5 goes red, "because of the nested nodes rather than the root". True when
written — the schema typed the first level and passed every nested `children` through open, so the
mapper was the only layer below the root. #1096 made the node a self-referencing component, and the
same sabotage now stays GREEN: the schema drops the leaked key at every depth. That is the change
working. It is also a sentence in the repository that says a test catches something it no longer
catches on its own.

Nothing flags it. A sabotage is run once and written down; adding a second defence under the same
assertion changes what the first sabotage proves without touching the test or the doc that recorded
it. The next person who re-runs it sees green, and either concludes the test is broken or — worse —
does not re-run it and relies on the sentence.

**The rule:** when a change adds a layer beneath an existing assertion, find the sabotage recorded
against that assertion and re-run it. If it goes green, rewrite it to name what now has to break for
the test to go red — here, the mapper leaking AND the component's `children` reopened — and run that.

## A scan for imports reads specifiers, not mentions

**W9 (#802, #1064), 2026-09-21.** The guard that import-checks every `scripts/gitlab` module a test
imports found them by matching the path anywhere in a test file's text. #802's tracker-parity test
tells its reader to run `create-issues.mjs` and `build-index.mjs` by their full paths, in a failure
message — so the guard read a sentence as two imports and executed two scripts that do their whole
job at top level, which its own header says it must never ask of them. The suite was red from that
commit until the next full run; the commit had been verified by running only the new test file.

Two failures, and they compound. A textual scan is a parser that cannot tell code from prose, the
shape `withoutComments` exists for — here the prose was a string literal rather than a comment. And a
new test verified in isolation proves the test, not the suite it joins: a guard elsewhere that sweeps
every test file is exactly the thing that reacts to a new one.

**The rule:** match the syntax the question is about (`from "…"`, `import("…")`), with a fixture in
which a sentence and a comment naming the thing count as neither. Before committing a new test file,
run the suites that sweep test files — `test/unit` and `_meta` — not only the file.

## A map spread onto every route in a file is one decision made for routes that differ

**W9 (#1095), 2026-09-21.** The first run of the declared-status guard found twenty-three statuses
that no route could answer, and all twenty-three had the same origin: `const errors = { 401, 403, 404,
409, 422 }` written once at the top of a route file and spread onto every route in it. The author was
thinking about the file's writes — a tax rate that overlaps another is a real 409 — and the reads
inherited the answer. `GET /admin/tax/classes` advertised a conflict a list cannot have, and so did
the field-set reads, the claims reads and the customer-tax read, in four files written months apart.

Nothing flagged it because every guard that existed checked the other direction. A declared status
nothing produces is invisible to a test that sends requests (it never arrives) and to W7.6 (which
asks what is thrown and undeclared). The spread made the wrong row look deliberate: it is the same
line on every route, so it reads as policy.

**The rule:** a shared response map belongs to the routes that share an ANSWER, not the routes that
share a file. Split it by what the route can produce — `reads` and `writes` is usually enough — and
let `declared-status-reach.test.ts` say when a route is spread a status its chain never constructs.

## A parameter that arrives is not a parameter that is read

**W9 (#1127), 2026-09-22.** `list-filter-contract.test.ts` checks two things about a paginated list:
its querystring declares a contract, and its handler forwards `request.query`. Six routes passed both
and applied nothing. The reopen history, the remark list and the link-check findings forwarded the
query to a service that took `page` and `pageSize` and stopped. The activity feed did the same. The
subscriber export read two of its nine filters, so an operator who narrowed the grid got every address
of that source in the file. The forwarding rule was satisfied each time, because the query did arrive.

A rule about where a value GOES says nothing about whether anything USES it, and the gap sits at the
last hop, in the service, which the controller-level rule never opens. The fix was a rule at the
using end: for every contract a route's querystring declares, some function on the handler's chain
calls `C.resolve(`. It is judged per route, not per contract name. `defaultListContract.resolve(` is
called in five services, so "resolved somewhere" is true for every route that spreads the baseline,
including the two that ignored it.

The guard's first run also lost a route without a sound. Its brace matcher skipped quotes but not
comments, and "a screen's default" in a schema's comment opened a quote that swallowed the export's
schema. The route dropped out of the corpus and the floor still passed. It surfaced only because the
distinct-contract count came out one short of an independent scan over `src`.

**The rule:** check a declared input where it is consumed, not where it is passed along. Cross-check
a guard's corpus against an independent count of the same population, not just against a floor.
Reuse the repository's one brace matcher (`matchBrace` in `schema-index.ts`, which skips comments);
never write a second one.

## A guard that reads the index cannot see a file nobody has added

**W9 (#1103), 2026-09-22.** The full suite ran green over `entry-restore.service.ts`, a new file
that writes a history-tracked model and branches on a read before writing. Two guards exist for
exactly those two shapes: `history-writes` and `claim-sites`. Neither said a word. Both build their
corpus from `git ls-files src`, and the file was untracked until the commit. Once it was committed,
the next run failed both. One failure was a real race: two concurrent restores both read the row as
deleted, and both wrote a `RESTORE` version for one act.

Twenty-three test files under `test/` read `git ls-files`. That is the right
source for a committed tree, because it excludes build output and scratch files that a directory
walk would pick up. It is the wrong source for the one run that matters most, the one before the
commit, and a green result there covers every file the change has not yet added.

**The rule:** run the suite that decides a commit with every new file at least intent-added
(`git add -N <file>`), so the index lists it. Treat "green before the first `git add`" as green over
the old tree.

## An edited migration never reaches the database the tests run on

**P1 (#1294), 2026-09-29.** The sabotage of a new migration changed its `NULLS NOT DISTINCT` index
back to an ordinary one, and the test that asserts the index passed. A second sabotage kept the
partial index the migration drops, and it passed as well. The migration was fine; the test database
had never seen either edit. `test/setup/global-setup.ts` runs `prisma migrate deploy` on the
template it clones every worker from, and `migrate deploy` applies only migrations it has not
applied before. An edited migration under a name already applied is skipped, and nothing says so.

The same holds for a change in development: editing a migration after the first run leaves every
later run on the first version.

**The rule:** to test or sabotage a migration, drop the template (`quarkino_core_test_tpl`) so the
next run rebuilds it from the files, and drop it again after restoring. A migration assertion that
passed without a rebuild has tested the last applied version, not the file.

**Amended, M73 T73.6, 2026-09-30.** The harness now compares each applied migration's checksum with
the file's and rebuilds the database it migrates when one differs (`test/setup/migration-history.ts`),
so the manual drop is no longer needed: the next run rebuilds, and its first line says why. The
proof it was needed: the checkout's template still held the first version of
`20260929120000_assets_organization_key`, the migration this entry is about, until the first run with
the check, a day after the edit and the merge. A rebuild names the migration; a run that prints no
`test database "…": … rebuilt` line ran on the files as they are.

## A migrations folder Prisma cannot find deploys as nothing, and exits 0

**M73 T73.7, 2026-09-29.** A probe of Prisma's transaction behaviour deployed four fixture folders,
and all four succeeded: one ended in `SELECT 1/0`, and none left a table behind, not even the one
its first migration created. `db:check`'s `deploy()` writes a Prisma config under
`node_modules/.cache/db-check/` naming the folder, the probe passed a relative path, and the config
resolved it from its own directory, where nothing exists. Prisma reads a folder it cannot find as
"no migration found" and exits 0. Every caller so far had passed an absolute path, so every test
was green; the first relative path produced a green run that applied nothing.

**The rule:** a step that applies "whatever is in the folder" must refuse an empty or missing
folder, because an empty set applied successfully looks exactly like a full one. Check that the
step did work (a table exists, a row count moved) before reading its exit code.

## A cited issue describes the version it was filed against

**M73 T73.7, 2026-09-29.** The first draft of `docs/migrations.md` said, citing prisma/prisma#22922,
that a migration file with two statements runs as one implicit transaction, so `CREATE INDEX
CONCURRENTLY` beside a `SET lock_timeout` is refused. The test written to show the refusal passed
the deploy instead. Measured on the pinned Prisma 7.9.1: `migrate deploy` sends each statement on
its own, each commits alone, and a file that fails on its third statement leaves the first two
applied. The cited behaviour was real, for the version the issue was filed against.

**The rule:** a claim about a dependency's behaviour is measured at the version this repository
pins before a document states it, and the measurement is left behind as a test. When the
dependency is upgraded, the test says whether the claim still holds.

## A command tested in the test's own process has not been tested on its stdout

**M74 T74.10, 2026-09-29.** `quarkino upgrade --json` promises one document on stdout, and every
CLI test parsed that document and passed. The first CI rollback run whose upgrade applied a
migration could not parse it: the ops notice logged a skipped delivery, and the logger wrote that
line to stdout, beside the document. The tests run the command in their own process through
`test/helpers/cli.ts`, which captures what the command writes to its streams. The logger writes to
the process's file descriptor 1, which in a test is the runner's, so the line went where no
assertion looked. The runs before had applied nothing, and told nobody, so they printed no log
line.

**The rule:** a promise about a process's output (one document on stdout, nothing but the answer)
is tested on a process of its own, reading everything it wrote. An in-process test proves what the
command writes, not what the process prints.

## A clean-up that never ran on the executor it was written for

**M74 T74.10, 2026-09-30.** The bundle jobs install Node in `before_script` and run their clean-up,
`bundle-test.ts clean`, in `after_script`. Every local rehearsal cleaned up, and the unit test pinned
the `after_script` line. The first runner pipeline (7781) timed out two jobs, and both clean-ups
died with `node: not found`: the docker executor runs `after_script` in a new container from the
job's image, so nothing `before_script` installed is there. The jobs that pass never showed it,
because their stacks came down inside `script`; the clean-up only matters when `script` did not
finish, which is the one case no rehearsal produced.

**The rule:** a step that runs on failure is exercised by a failure, on the executor it will run
on, before it is trusted. `after_script` installs what it runs, and the test pins that it does.

## A call graph keyed on names is bridged by the first helper that borrows a famous one

**M76 D76.4, 2026-09-30 (#1308).** The cache-invalidation scan (#935, #958) decides whether a write
busts a cache by walking a textual call graph keyed on bare function names. `quarkino upgrade` got
a local helper named `notify` in T74.8. It calls the upgrade's record-keeping, so the scan joined
every real `notify(` caller in the code base (hundreds) to whatever that record-keeping reached.
From that commit, four caches' busts were "reached" by about 2 950 functions each instead of 33 to
157, and #935's own regression, `deleteMedia` without its `bustMenu` call, passed the guard: the
write still reached the menu's bust, through `notify`. Nobody saw it because the verdict was green
and the cost was hidden too: the scan spent eight minutes collecting, and the runner's per-file
line reports test time only.

Found while measuring, not by the guard: a worker at full CPU for eight minutes, and the question
why. Renaming the helper to `tellOps` made the reach sets precise again, and the sabotage goes red.
Three busts are still bridged, by method names (`find`, `get`, `has`) the graph cannot tell from
`Array.prototype.find` and `Map.prototype.get`.

**The rule:** a guard built on a name-keyed graph is sabotaged with its own founding bug after
every change that adds a name, and its reach sets are printed as a count beside the verdict: a set
that jumps by an order of magnitude is a bridge, not a finding. And a scan's wall time is read
from the whole file's duration, not the runner's per-test line.

**Amended, M76 #1309, 2026-09-30.** The graph is keyed on functions now
(`test/endpoint/_meta/call-graph.ts`): a free call follows its module's declarations and imports,
and a method call is no edge. Reach is 6 to 105 per bust, and `deleteTermForAdmin` without its
`bustTaxonomy`, green before, is a Rule B row. One half of the fix could not be proved on the
tree: with method calls let back in, the scan stayed 8/8 green, because through the module's own
bindings they add nothing to any reach today. That half is held by fixtures
(`test/unit/call-graph.test.ts`), where one module's edges can all be named. A predicate whose
difference the corpus does not happen to exercise is tested on a corpus built to exercise it.

## A test that composes the process cannot see the command that forgot to compose

**M76 D76.4, 2026-09-30.** When the data registries stopped answering from a first-party list,
the measurement named 74 test files that read them with nothing composed, and the fix for a file
that calls a service directly is to compose the first-party units at its top. Four of them test an
entry point that composes for itself: `quarkino upgrade`, the worker's start beside it (the
scheduler record), and `quarkino recipe` (twice). Each failed only in its setup, which bootstraps
an instance directly. Composing
those files at the top would have made them green, and would have made them unable to fail for the
thing they exist to catch. Measured on the upgrade: with its notice to ops sent outside its own
composition (the defect `76ee7ed9` fixed), the test as committed goes red (3 of 7); with
`composeFirstParty()` added at the top of the file, all 7 pass. The process's composition answered
for the command.

**The rule:** in a test whose subject is an entry point, the process stays uncomposed. What the
setup needs runs in a scoped composition (`inFirstParty(() => …)`, `test/helpers/composition.ts`),
and the entry point's own omission is sabotaged once to show the file still sees it.
