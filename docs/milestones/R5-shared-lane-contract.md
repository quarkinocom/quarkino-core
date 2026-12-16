# Round 5 — the contract every lane in this round shares

Three lanes run in parallel: **M49** (list contract & API governance), **M50** (money traceability &
order effects), **M51** (notification preferences & delivery truth). A fourth, **M42's import half**,
is still finishing and is not part of this round — do not touch its files.

Read this before your own brief. It exists because the last two rounds each lost a cycle to a
collision that was invisible in a diff.

## 1. Your block allocations — these are yours, and only yours

| lane            | bundle ids                      | migration timestamps              |
| --------------- | ------------------------------- | --------------------------------- |
| M42 (finishing) | `T30.111`                       | `202609021…`                      |
| **M49**         | **none** — it adds no endpoints | `20260902200000`–`20260902209999` |
| **M50**         | `T30.130`–`T30.134`             | `20260902300000`–`20260902309999` |
| **M51**         | `T30.135`–`T30.139`             | `20260902400000`–`20260902409999` |

> **Corrected 2026-09-02, twice, and the second correction is the instructive one.** The first
> allocation gave M49 `120`–`124` and M50 `125`–`129`; both were already spent (`T30.120`/`121` are
> M48's, `122`–`124` are permanently in `SKIPPED_BY_BLOCK_ALLOCATION`, `T30.125` is M43's tail). The
> coordinator had grepped `test/endpoint` for the highest id and never opened
> `scripts/endpoint-inventory/bundle-map.ts`, **which is where bundles are actually declared**.
>
> The fix was written, the script that wrote it **failed its own assertion**, and the coordinator read
> an `ok` printed by the _next_ command as confirmation — so this table stayed stale on `main` for
> ninety minutes while every other document said otherwise. M50 caught it by noticing that §1
> disagreed with its own brief and with the comment in `endpoint-bundles.test.ts`.
>
> That is the same failure as the piped gate in §7: **a success signal read from the wrong command.**
> When three documents disagree, the one to trust is `scripts/endpoint-inventory/bundle-map.ts` and
> `test/unit/endpoint-bundles.test.ts` — the code, not the prose about it.

Never count forward from the highest id you can see — you cannot see the other lanes' work, and
counting forward is how two branches claim the same number. Take the next id **from your own block**.

If your block's low ids leave a gap below them, record the other lanes' ids in
`RESERVED_BY_ANOTHER_LANE` in `test/unit/endpoint-bundles.test.ts` so the gap reads as somebody
else's work rather than as a numbering error. Those entries are self-cleaning: the assertion fails
the moment a reserved id actually exists, which forces whoever merges to delete the entry rather than
leave a stale excuse behind. If you finish your block without using all of it, the unused tail goes
in `SKIPPED_BY_BLOCK_ALLOCATION`, which is the permanent list.

## 2. The collision that is invisible in a diff — a RULE, not a line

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

## 3. Registries — where three lanes will meet in the same file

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
> `OrganizationSetting`. **No settings reader consults that overlay** — the model is declared in all
> three registries and has no reader behind it. The lane checked instead of believing it. Filed as
> [#672](https://gitlab.example.com/quarkino/themes/quarkino-core/-/issues/672) against M62. Both of this
> round's coordinator errors were the same mistake in different clothes: **a claim about the tree,
> made from memory, that a thirty-second check would have refuted.**

**The standing checklist for a new model**, in full, because three lanes have now been caught short
by it: `personal-data.ts`, `scoped-tables.ts`, `retention/policy.ts`, `model-copy.ts` (if it points at
`entries`), `history/registry.ts` (opt-in — see D42.8 before you assume), **a row factory in
`organization-leakage-matrix.test.ts` if `scopingColumns()` yields it**, and — found by M51 on
2026-09-02 — **`test/integration/export-bundle.test.ts` if you classify the model `export: "full"`
in `personal-data.ts`**.

That last one is the shape to learn, not just the entry. Classifying a model `export: "full"`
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

> ⚠️ **And the map entry is HALF the work.** Being named in `SECTION_OF` is a **declaration**; the
> bundle is hand-written, so the code that actually renders the section is a separate thing — and
> **the fail-closed test only checks the declaration.** M50's first fix was the map entry alone. The
> test went green and the person would still have received nothing, which is worse than the omission
> it replaced, because now a guard says it is covered.
>
> So: add the entry, write the rendering, **and add a case asserting the rows actually appear** — in
> order, with the fields that matter, and with the fields that must not leak absent from the
> serialised bundle. A registry that can be satisfied by a declaration is a registry you can lie to.

## 3b. A pinned count two lanes each increment is silently wrong at the merge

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

## 4. The four triggers that write rows no application code touches

| trigger                            | on                   | what it does                |
| ---------------------------------- | -------------------- | --------------------------- |
| `users_enrol_in_root_organization` | `users` AFTER INSERT | **writes a membership row** |
| `entries_search_vector_trg`        | `entries`            | maintains the FTS vector    |
| `terms_search_vector_trg`          | `terms`              | maintains the FTS vector    |
| `organizations_forbid_root_delete` | `organizations`      | **refuses** a delete        |

A global `count()` is the wrong instrument for "X did not happen" whenever anything else writes that
table. Assert over the **specific rows** the thing under test would touch.

For "this wrote nothing", the instrument is a `sum(xmin)` + `count(*)` snapshot.
⚠️ **`test/helpers/db-snapshot.ts` is NOT on `main`** — it lives on the M42 branch, which merges
first. The coordinator cited it here as if it were already landed and did not check. **Do not write a
second one**: order your tasks so the ones needing it come after, and the coordinator will say when
M42 lands. Two implementations of one helper is the "second answer to one question" this project
refuses.

## 5. Sabotage, and the restore that eats your work

A guard is not trusted until you **break the code, watch it fail with a message that names the
problem, and restore**.

`git checkout -- <file>` has three behaviours and only one is safe:

- **untracked** → restores nothing, exits 0, and your sabotage is still there;
- **tracked and clean** → safe, and this is the only safe case;
- **tracked and dirty** → **destroys the uncommitted work in that file.** M42 lost a purge job to it
  on 2026-09-02.

So: **commit first, then sabotage, then `git checkout --`.** Verify the restore with `sha256sum`
before and `sha256sum -c` after. Never infer a restore from a zero exit code, and never from the
suite going green — a suite goes green on reverted work.

**And when a break does NOT fail the test, that is a finding, not a pass.** Five times now the
sabotage was real and the test could not see it: a row lock upstream serialised the path; a global
count could not see an upsert against a trigger-created row; two whole operations serialised on the
connection pool instead of racing; a test double was thinner than the real thing; and code destroyed
its own precondition. Find the cause before you record it as verified.

**Race the smallest unit that carries the property.** `Promise.all` over two high-level calls looks
like concurrency and frequently is not, because the first thing each one does is await the same pool.

## 5b. A grant string with two suffixes matches nothing, and the test passes vacuously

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
§7 — a success signal produced by something other than the thing you are asking about.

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
claim about what it defends, and §5's rule about comments applies to it.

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

## 6. A hand-written list is a claim about the schema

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

## 7. The green gate — six commands, each unpiped, each with its own exit code

```
npm run typecheck
npm run lint
npm run format:check
npm run build
npm run gen:inventory:check
npm run gen:bundles:check
TEST_WORKERS=5 npx vitest run > /tmp/suite.log 2>&1; echo "EXIT=$?"
```

`npm run build` is in the gate and is the one most often skipped. CI does **not** run
`format:check` — a formatting failure only ever surfaces locally, so run it.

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

## 8. Standing rules

- **No AI trace** anywhere: commits, code, comments, issues, MR titles or bodies. The author
  is the owner.
- **ASK before each push.** Push and merge are separate permissions. **You never merge** — the
  coordinator merges.
- Stage explicit paths. Never `git add -A`.
- `.claude/skills` and `.claude/commands` are committed; nothing else under `.claude/` is.
- `tools/project-mcp/knowledge/99-notes.md` is **never** committed — and do not run `compact-prep`
  in a worktree. Your durable places are your **commit**, your **`docs/mr/<branch>.md`**, and your
  **GitLab issue**. Nothing else you write is visible to anyone.
- Keep a running report at `docs/mr/<branch>.md` under ~5,000 tokens, updated per task. It is what
  survives a compaction.
- Report progress by **commit time**, not by being alive. A finished-but-unpushed branch reads to the
  coordinator exactly like a dead one.
