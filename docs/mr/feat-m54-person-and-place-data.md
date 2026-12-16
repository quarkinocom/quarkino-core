# M54 — Person & Place Data

**Branch:** `feat/m54-person-and-place-data` · **Worktree:** 4 (`qc_wt4` / `qc_wt4_test`, Redis 6394,
`TEST_WORKERS=3`) · **Base:** `origin/main` at `c57dd920`.

Breakdown: `docs/milestones/M54-person-and-place-data.md`. Every decision in it was approved by the
owner on 2026-09-05 and is folded into the task it affects as a numbered acceptance criterion.

**The thesis.** This system stored facts about people and places as free text, so it could hold them
and could not ask anything of them. A place becomes a row — one `Division` tree from continent to
neighbourhood that an address points at, a shipping zone can name, a coupon can gate on and a report
can group by — and a person holds as many contact numbers as they have, with the OTP identity column
left exactly as it was.

---

## Status

| task  | issue | what                                         | state   |
| ----- | ----- | -------------------------------------------- | ------- |
| T54.1 | #557  | `UserPhone`, identity column untouched       | ✅ done |
| T54.2 | #719  | The `Division` model and its registries      | ✅ done |
| T54.3 | #720  | Tree rules, reused from `Term`               | ✅ done |
| T54.4 | #721  | Administering the tree                       | ✅ done |
| T54.5 | #722  | `Address.divisionId`, beside the free text   | ✅ done |
| T54.6 | #723  | A shipping zone that can name a place        | ✅ done |
| T54.7 | #724  | A coupon that can gate on where it is going  | ✅ done |
| T54.8 | #725  | Retire `Province`                            | ✅ done |
| T54.9 | #554  | Seed the tree, and record where it came from | ✅ done |

Also closes **#711** — `country-state-city` is GPL-3.0 and this programme distributes instances. It
rides with T54.9 because the replacement IS the resolution, not a separate change.

## The gate

**`EXIT=0`.** Ten of ten commands, read from the exit code rather than from the summary line:

```
✓ typecheck  ✓ lint  ✓ build  ✓ format:check  ✓ gen:inventory:check
✓ gen:bundles:check  ✓ gen:collection:check  ✓ gen:index:check  ✓ spec:diff
✓ test → Test Files 758 passed (758) · Tests 7698 passed (7698)
```

No `Unhandled` anywhere in the log. `TEST_WORKERS=3` by the coordinator's instruction for this round.

**The first full run was `EXIT=1`** — three real failures, all this branch's, each a whole-repository
sweep that no per-task run could have reached. They are written up under _"The gate caught three
things the sub-task gates did not"_ below rather than repaired silently, because one of them is the
most useful result in this MR.

**Test-count delta: +18 test files** (18 added, 10 existing files extended), base `c88f376b`.

⚠️ **Both gate runs wrote to lane-private paths and the second to a session-private one.** `/tmp` is
shared by all five worktrees and a generic log name is read back as a clean, well-formed, plausible
report about somebody else's branch — this round has a measured instance of it, and this lane was the
writer. `EXIT=$?` on the same line as the command is the only part that is unconditionally yours.

---

## Lane log

### Provisioning

Corrected mid-flight. I had guessed worktree 2 from the milestone ordering; the coordinator holds the
lane table (`docs/milestones/round-8-lane-brief.md`) and **M54 is worktree 4**. `qc_wt2` had already
been created and one isolation run made against it, before M60 had any `.env`; nothing of M60's
existed to damage, and the coordinator confirmed M60 has since dropped and re-created both. Moved to
`qc_wt4` / `qc_wt4_test`, `qc-wt4-redis` on 6394, `TEST_WORKERS=3`, migrations applied to both, and
`test/harness/worker-isolation.test.ts` passing with `EXIT=0` — the log naming `qc_wt4_test` once and
`qc_wt2` zero times, which is proof where a config file is only a claim.

**Filed against the tooling, fixed on `main` while this lane ran:** `issue-status.mjs doing <milestone>`
relabelled **closed and parked** issues. It moved #172 — closed, deliberately `status::declined` — to
`status::in-progress`. Three lanes hit it within ten minutes; the coordinator has since made the
command partition a milestone-wide target and refuse when nothing is left. #172 is restored.

---

### T54.1 — `UserPhone` (#557)

`UserPhone` many-to-one on `User`; `User.phone` and `phoneVerifiedAt` byte-for-byte untouched, and
absent from the migration. `@@unique([userId, number])`, never global. `Address.userPhoneId` with
`onDelete: SetNull`, plus a same-owner check in the service on **both** create and update — a
create-only check is one somebody walks around with an extra request. Five `/me/phones` endpoints.

**The design decision that cost thought: the E.164 normaliser.** There were already two phone
normalisers — `identifiers.ts`'s (deliberately loose: it is a LOOKUP key and must accept a national
format, or a real account becomes unreachable) and the Twilio provider's (strict E.164). A contact
number needs the strict one. Writing a third would have been the exact defect T54.3 exists to
prevent, and importing an SMS provider into an account service to borrow a regex is how a regex gets
copied instead. So the strict one **moved** to `src/utils/phone.ts` and `sms-twilio.provider.ts`
re-exports it: one implementation, and its own tests pass unchanged. `phone.test.ts` asserts the two
normalisers **disagree** on a national format, so nobody later "fixes" them into one.

**The second: the primary swap is ONE statement.** `setDefaultAddress` is the precedent and it is two
writes in a transaction, which serialises against a reader but not against a second writer taking the
same two steps. The flag here is derivable from the id, so the whole swap is
`SET is_primary = (id = $1) WHERE user_id = $2` — the invariant is never briefly false. No partial
unique index backs it: a non-deferrable one can trip on this very swap depending on row order, and
Prisma cannot declare a constraint deferrable. Written in the repository's doc comment.

**A guard corrected me.** The list read was written unpaginated, arguing a person has a handful of
numbers. `list-pagination-contract.test.ts` refused it, and it was right: every exemption in that
list is bounded by CODE (a registry, a closed vocabulary, a schema cap), and this list is bounded by
nothing — "people will not add ten thousand" is not a bound. Paginated on `/me/addresses`'s contract.

## Registries touched

| registry                                       | entry                                                                                                 |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `src/services/privacy/personal-data.ts`        | `UserPhone` — `holds: personal`, linked by `userId`, `export: full`, `erase: delete`, with its reason |
| `src/services/authz/scoped-tables.ts`          | `UserPhone` — `global_()`: a contact number belongs to the person, as their address book does         |
| `src/services/retention/policy.ts`             | `UserPhone` — `retained()`: a clock deleting these removes the number a courier was to ring           |
| `src/services/privacy/export-sections.ts`      | `UserPhone → "contactNumbers"` — its own section, not folded into `profile`                           |
| `src/services/privacy/export-bundle.ts`        | the `contactNumbers` section itself, plus `userPhoneId` on the address rows                           |
| `test/integration/export-bundle-furnishing.ts` | a `UserPhone` factory whose witness is a valid E.164 number                                           |
| `scripts/endpoint-inventory/bundle-map.ts`     | **T30.185**, lane `L3`                                                                                |
| `src/i18n/messages/{en,fa}/contact.ts`         | new domain file per locale + one import and one array entry in each `index.ts`                        |

**No leakage-matrix factory, and that is a decision rather than an omission.** The matrix derives its
corpus from `scopingColumns()`, which yields only models carrying their OWN organisation column.
`UserPhone` is `global_`, so it is not in that corpus — and the test fails on a _stale_ factory as
well as a missing one, so adding one would have broken it.

**No `history/registry.ts` entry.** Tracking there is opt-in — six models, and its test refuses an
entry for a model but never demands one. T54.2 AC 9 asks both registries to "answer"; the answer for
a contact number is that its changes are not audit-answerable, and it is recorded here.

**No queue, no permission, no new capability** — `/me/phones` is `cookieAuth` like the rest of `/me`.

## Bundle ids

Coordinator-assigned block **T30.185–T30.189** (round 8; see `docs/milestones/round-8-lane-brief.md`).
**Used so far: T30.185, T30.186.** 187–189 will be recorded as skipped once the real count is known.

🔴 **One deviation from the assignment, and the coordinator should overrule me if I have it wrong.**
The block came with "lane letter `L8`, this round's cohort marker". `LANES` in
`scripts/endpoint-inventory/bundles.ts` is a map of **semantic ownership groups** — `public-read`,
`identity`, `platform-back-office` — with no round dimension, and `lane` is typed to that union, so
`L8` does not compile without inventing a domain name. M61 used `L7` because its bundles genuinely
were platform back office, not because `L7` marked its round. **T30.185 is `L3` (`identity`)**, which
is where the address book's own bundle T30.18 already sits: same actor, same question.

## Pinned counts changed

None. Both bundle-id maps in `test/unit/endpoint-bundles.test.ts` gained entries, and neither is a
count:

- `RESERVED_BY_ANOTHER_LANE` — **170–184**, round 8's other three blocks beneath mine (M62b 170–174,
  M60 175–179, M52 180–184). Recorded because the contiguity check trips on the gap _under_ my own
  ids, which is the obligation M62a carried for M57's tail. M59's 190–194 are deliberately **not**
  listed: they sit above my highest id and break no run.
- `SKIPPED_BY_BLOCK_ALLOCATION` — **169**, M61's unused tail. M61 is on `main`, so the id will never
  exist: permanent, not in flight, on the M56/M68 precedent.

Each of the other four lanes will want reservations too; these will conflict textually and are
mechanical to merge. **Do not add a `+1` to anybody's — the maps are keyed by id, not counted.**

## Guards verified by breaking them

| #   | the break                                                                                                                                                        | what failed                                                                                                                                                                                                                                                                                                                                    | restored                                                                                                                                                                                                                                           |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `@unique` added to `UserPhone.number` (schema + a real unique index on every worker database)                                                                    | **exactly one test**, AC 1's "two people may store the SAME number" — 500 instead of 201. Nothing else moved, which is what makes it the guard for that AC and not a bystander.                                                                                                                                                                | index dropped from all five `qc_wt4_test*` databases and verified absent                                                                                                                                                                           |
| 2   | `onDelete: SetNull` → `Cascade` on `addresses.user_phone_id` (schema **and** the real constraint on every worker database)                                       | **exactly one test**, AC 7's "deleting the number leaves the address standing" — `expected null not to be null`, i.e. the address had vanished with the phone number. The other eight passed.                                                                                                                                                  | `git checkout -- prisma/schema.prisma` (safe this time — the work was committed first), `prisma generate`, and the constraint put back to `ON DELETE SET NULL` in all six databases, verified by reading `pg_constraint.confdeltype` = `n` in each |
| 3   | the `divisions_latitude_range` CHECK dropped from every worker database (the constraint IS the guard, so it was removed in the database rather than in the file) | **exactly one test**, AC 5's latitude case — `promise resolved "1" instead of rejecting`, i.e. latitude 91 was accepted. The LONGITUDE test still passed, which is what proves the two ranges are separately guarded rather than one check covering both.                                                                                      | re-added in all six databases and `pg_constraint` read back to confirm                                                                                                                                                                             |
| 4   | the `Division` entry deleted from `scoped-tables.ts`                                                                                                             | **three tests**, each naming `Division` — including the `REFERENCE_DATA` rule, so the registry says both _"nobody classified this"_ and _"this is reference data that must stay global"_. A fail-closed registry that names the model is worth the whole mechanism.                                                                            | the entry re-applied **by hand at its anchor**, not restored from a copy, and `git diff --stat` read back as exactly 11 insertions                                                                                                                 |
| 5   | the CYCLE guard replaced with a direct-child check (`newParent.id === node.id`) — the parent-walk shape that works at depth 1                                    | **three tests**, at depths 1, 2 and 3+, each `expected undefined to be 'geo.cycle'`. Crucially the level and depth guards did **not** cover for it, which is only visible because the assertion reads the key rather than the status.                                                                                                          | the edit reversed by hand — the file is new and untracked, so `git checkout` has nothing to restore                                                                                                                                                |
| 6   | the LEVEL rule short-circuited to accept any parent                                                                                                              | **three tests**, each `expected undefined to be 'geo.level_not_deeper'`, including the one asserting the refusal names both levels                                                                                                                                                                                                             | reversed by hand                                                                                                                                                                                                                                   |
| 7   | the descendant DEPTH delta dropped from `reparentWrites` (paths still rewritten)                                                                                 | the unit test `[2,3]` vs `[1,2]` and the integration test `[0,3,4]` vs `[0,1,2]`. **The taxonomy suite stayed green** — which is the finding above: `reparentTerm`'s descendant depth shift had no coverage until this shared function gave it some.                                                                                           | reversed by hand                                                                                                                                                                                                                                   |
| 8   | `ON DELETE SET NULL` → `CASCADE` on `addresses.division_id`, in all four worker databases (the constraint IS the guard, so the break belongs in the database)    | **exactly one test**, T54.5 AC 4's "deleting the division leaves the address standing" — `expected null not to be null`: the address had gone with the place. The other eight passed, including both AC 2 prefix reads, so the FK is what carries AC 4 and not a bystander.                                                                    | put back to `ON DELETE SET NULL` in all six databases and `pg_constraint.confdeltype` read back as `n` in each. Sabotage run **after** T54.3's commit, per the rule row 2 cost us.                                                                 |
| 9   | `path` added to `createDivisionBodySchema` and honoured by `createDivision` — the exact defect AC 6 forbids                                                      | **exactly one test**, T54.4 AC 6's "a body carrying `path` or `depth` is refused" — `expected 201 to be 400`, i.e. a caller had just named its own ancestors. The other twenty passed.                                                                                                                                                         | `git checkout --` on the three committed files, verified by a clean `git status`                                                                                                                                                                   |
| 10  | `"divisions"` removed from `settings:manage` in `legacy-aliases.ts` — the resource declared and reached by nothing (#691's exact shape)                          | **twenty of twenty-one**, and the shape is the finding: AC 1 and AC 2 failed with `expected 403 to be 201`, the REACHABLE half. The only survivor was the unauthenticated case, which 401s before any permission is read — so a suite testing refusals only would have been entirely green with the surface unreachable to everybody.          | `git checkout --`, the entry read back at `legacy-aliases.ts:179`, suite green again at 21/21                                                                                                                                                      |
| 11  | `SPECIFICITY_RANK.division` moved from 4 to 1.5 — below `country`, the break T54.6's definition of done prescribes                                               | **four tests**: both AC 3 rank assertions, the end-to-end quote (9999 instead of 1234), and AC 5 — but AC 5 only after the fixture was fixed. See the note below.                                                                                                                                                                              | `git checkout --`, `division: 4` read back at `zone-match.ts:46`, 19/19 green                                                                                                                                                                      |
| 12  | the `SHIP_TO_DIVISION` null-path refusal turned into `{ ok: true }` — `COUNTRY`'s shape, the exact "fix" the comment warns a later reader against                | **three tests**, all three of them AC 3's: the unit refusal, the assertion that it does NOT copy `COUNTRY`, and the guest case end to end. Nothing else moved — the inside/outside/deep cases all still passed, which is the point: with an address the gate looks perfect.                                                                    | `git checkout --`, 18/18 green                                                                                                                                                                                                                     |
| 13  | the published-promotion check removed from `deleteDivisionForAdmin` (AC 5)                                                                                       | **exactly one test**, AC 5's — and NOT the `has-children` refusal or any of the 21 admin endpoint tests, which is what shows the two 400s are told apart by their key rather than their status.                                                                                                                                                | `git checkout --`, 29/29 green                                                                                                                                                                                                                     |
| 14  | the `level: "PROVINCE"` filter dropped from the new `listProvinces` — the failure the flat table could not have had                                              | **three tests**: the ordering, the ISO codes, and the one written for exactly this — "only PROVINCES, never everything inside the country", which caught the city the fixture puts under Roma.                                                                                                                                                 | `git checkout --`, 7/7 green                                                                                                                                                                                                                       |
| 15  | the `DELETE FROM "divisions"` removed from `down.sql`, so the reversal leaves the tree rows it restored                                                          | **exactly one test**, AC 3's "reversing it restores the table" — the division count after the reversal. See the note below: `up → down → up` did NOT fail, and that is worth stating.                                                                                                                                                          | `git checkout --`, 5/5 green                                                                                                                                                                                                                       |
| 16  | `isEu` derived from the extract's `continent` field — the exact shortcut `geo-source.ts` forbids                                                                 | **both EU tests**: the 27-by-name assertion and the CH/NO/GB one. The second is the sharp one — it names the three countries the shortcut hands free shipping to.                                                                                                                                                                              | `git checkout --`, 12/12 green                                                                                                                                                                                                                     |
| 17  | the seed made to UPSERT — matching on `isoCode` and rewriting `name` and the coordinates, the policy AC 4 rejects                                                | **both AC 4 tests**: the hand edit was overwritten, and the stated cost stopped being the stated cost. First attempt did NOT fail — see the note.                                                                                                                                                                                              | `git checkout --`, 12/12 green                                                                                                                                                                                                                     |
| 18  | the service stopped passing the calendar context — `divisionListContract.resolve(listQuery, context)` → `resolve(listQuery)`                                     | **two of the three new calendar tests**, both `expected 500 to be …`. The refusal is total rather than silent, which is the contract's own design: a calendar-qualified request an endpoint cannot interpret is thrown on, not answered in Gregorian.                                                                                          | re-applied by hand — see the note below, this is the sabotage that cost the wiring                                                                                                                                                                 |
| 19  | `listDateContext()` made to read civil days in **UTC** instead of the instance's reporting timezone — #405 itself, in one line                                   | **exactly one test**, the Persian boundary case: `expected [] to deeply equal [ '…' ]`. The row that sits inside 1 Farvardin 1405 but before UTC midnight had been dropped, which is the precise defect the fixture was built around and the reason every date in it is late March. The other 23 passed, so the arithmetic is what carries it. | `git checkout --` on `report-settings.ts`, which is committed and untouched by this branch, and the line read back                                                                                                                                 |

🔴 **The restore itself found a trap worth recording, because it nearly cost the task.**
`git checkout -- prisma/schema.prisma` — the restore the standing rule prescribes — reverted the file
to `HEAD`, and the schema work was **not yet committed**. It took the whole `UserPhone` model, the
`User` relation and the `Address` FK with it, and the damage presented as _seven unrelated
integration tests failing_, not as a missing model.

The rule "restore with `git checkout --`, never from a `/tmp` copy" is right about where to restore
_from_ and silent about _when_: it only restores a good state that is **committed**. Sabotaging
uncommitted work has no good state to return to. **Sabotage after the commit, not before** — and the
schema was rebuilt and then proved faithful by `prisma migrate diff` reporting an empty migration
against the database the original had already migrated, which is a stronger check than re-reading it.

A second sabotage (`SetNull` → `Cascade`, for AC 7) was in flight when this happened; its schema edit
never applied, though the database constraint did. It was **re-run cleanly after the commit** rather
than claimed from that run — a verification I cannot cleanly attribute is one I have not done. Row 2
above is that re-run, and the restore behaved exactly as the rule promises once there was a committed
state to return to.

🟡 **Sabotage 11 found a weak test before it found a strong one, and the first run is the finding.**
The definition of done predicts the break fails "AC 5's deeper-wins test". On the first run it did
**not** — AC 5's fixture held only division zones, and depth is compared _within_ a rank, so demoting
the whole dimension left the deeper division still winning among its peers. Three other tests caught
it, so the guard was not absent; but the test named in the DoD was measuring half of what it claimed.
A plain country zone was added to that one fixture and the sabotage re-run: four failures, AC 5 among
them. **A break that does not fail the test it was aimed at is information, not a pass** — and here
the information was that one assertion had been written against a fixture that could not see the rule
it was asserting.

🟡 **Sabotage 15's non-failure, stated rather than left implied.** Leaving the tree rows behind did
not break `up → down → up`, and the reason is that the up migration's `NOT EXISTS` guard absorbs it —
the second run finds the rows already there and skips them, so the count is right for the wrong
reason. The reversal test caught it on the other assertion (the division count after the down), which
is the one written for it. Worth recording because the redo test was added specifically to catch a
one-way door, and this particular door it does not see.

🟡 **Sabotage 17's first attempt did not fail, and the reason is worth keeping.** The first version
added an `update` to the existing-row branch but kept the lookup keyed on `name` — so the update
wrote the name it had just matched on, a no-op, and the hand-renamed row was never found at all. The
sabotage was structurally incapable of hitting the behaviour it was aimed at. Re-run as the
implementation the policy actually rejects — **upsert keyed on `isoCode`** — and both AC 4 tests
failed. **A sabotage that cannot reach the code under test proves nothing about the test**, and it
looks exactly like a passing guard.

🟡 **Sabotage 18 destroyed the change it was testing — and the rule already said so, in this
repository, on this branch, in a section that names this milestone.** The break was against an
**uncommitted** edit, so `git checkout --` restored the file to `HEAD` and took the calendar wiring
with it: the sabotage "passed", the feature was gone, and the only symptom was a `grep` run for an
unrelated reason.

My first write-up of this said the rule needed its other half. **That was wrong and is worth
correcting rather than quietly deleting.** `docs/milestones/lane-contract.md` says it three times —
§4 line 26, again at line 455, and at line 2830 in a section of its own whose _first bullet is this
milestone's earlier incident_: M54 sabotaging an uncommitted `prisma/schema.prisma` and losing the
whole `UserPhone` model, presenting as seven unrelated integration tests failing.

So the finding is not the rule. **The finding is that the contract is 2,955 lines across 78 sections,
and "read the lane contract" has stopped being an executable instruction.** The entry I needed was
three scrolls from the entry I was living, in a file I had read, about an incident I had caused, and
I still walked into it the same night. Nobody re-reads three thousand lines mid-task. Every incident
this round has made the document longer, which makes the next entry less likely to be read — the
growth is now a hazard in its own right, and it is not fixed by adding a seventy-ninth section about
`git checkout`. What round 9 needs is a §4 short enough to re-read in a minute, with the long-form
incidents kept behind it as evidence rather than as the thing anyone is asked to hold in their head.

The operational half stands unchanged and unoriginal: **commit before you sabotage.** Row 2 already
taught it for a different reason; this is the second.

### T54.2 — the `Division` model (#719)

One self-referencing table, `path`/`depth` following `Term`'s convention **exactly** (path excludes
the row's own id; depth 0 at a root), so T54.3's shared arithmetic has one shape to serve. Six-level
enum declared whole though the seed reaches three — extending an enum is cheap and seeding a tier is
what costs, and it is what lets an operator add a city on day one instead of after a migration.

**`Country` stays and the pair is not a duplicate (D54.2).** The tree owns PLACES; `Country` owns
customs ATTRIBUTES — `isEu` drives VAT treatment and EU-free shipping, both binding client rules. A
`COUNTRY`-level division carries `countryCode` referencing it, so the split is a foreign key rather
than a convention. Both the model comment and the `Country.divisions` relation say so, because R54.3
predicts the next reader will try to "clean it up" and thereby move a VAT rule.

**The delete behaviour is `Restrict`, declared before it was implemented** (T54.3 AC 7). Deleting
"Iran" must not silently take every province and city under it — and, through `Address.divisionId`'s
`SetNull`, quietly unlink every address in the country. An operator who means to remove a subtree
does it deliberately.

**The coordinate ranges are CHECK constraints in the migration, and the tests write raw SQL to prove
it.** This table has three writers — the seed, the admin endpoints, and whatever imports a gazetteer
next — and the database is the only place all three pass through. The bounds are tested at the exact
values (−90, 90, −180, 180) because a `<` where a `<=` belongs refuses the South Pole and nobody
would find that with a test using 45.

**One uniqueness caveat stated rather than worked around.** `@@unique([parentId, level, name])`
does not bind ROOT rows, because Postgres treats NULLs as distinct. Acceptable and documented: roots
are seven continents seeded once, and T54.9's loader resolves before inserting.

### T54.2 registries

| registry                   | entry                                                                                                                                                  |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `scoped-tables.ts`         | `Division` — `global_()`, **and** added to `REFERENCE_DATA`: scoping it is the quiet break, where a checkout stops matching a zone rather than failing |
| `personal-data.ts`         | `Division` — `holds: "none"` **with its argument**: a place is not about anybody; the address's LINK to one is personal and is `Address`'s             |
| `retention/policy.ts`      | `Division` — `retained()` with a reason: places do not expire, and curation is an operator action rather than an age                                   |
| `src/i18n/translatable.ts` | `division: [{ field: "name", maxLength: 200 }]` — AC 6's whole mechanism                                                                               |
| `history/registry.ts`      | **deliberately absent** — tracking is opt-in there, and a gazetteer's edits are not audit-answerable                                                   |

No leakage-matrix factory, for the same reason as `UserPhone`: instance-scoped models are not in
`scopingColumns()`'s corpus, and the matrix fails on a stale factory too.

### T54.3 — the tree rules, reused (#720)

🔴 **The design decision this task exists to make, and its answer.** The choice was: geography calls
taxonomy's helpers directly, or both call an extracted module. **Extracted** — but only the part that
can silently diverge. `src/services/tree/materialized-path.ts` holds the prefix arithmetic, the depth
arithmetic and the subtree rewrite, and it is **pure**: no Prisma, no delegate, no interface to
implement, no generic over a model. `term-validation.ts` and `taxonomy.repository.ts` re-export their
existing names from it, so every taxonomy caller and every taxonomy test is untouched.

The task's own risk is that this move goes too far, and the line it must not cross is `reparentTerm`.
Its ALGORITHM is generic; its table is not. So `reparentWrites(node, newParent, descendants)` is a
pure function that **computes the writes**, and each repository reads its own descendants and applies
them in its own transaction — five lines apiece. A shared function taking a Prisma delegate would be
exactly the "generic tree service both must bend to" the risk names. AC 1 asks for one
implementation, not one abstraction.

**What is reused, concretely:** `descendantPrefix`, `childPathDepth`, `ancestorIdsFromPath`,
`isWithinSubtree` (the cycle check), `assertWithinMaxDepth` and `reparentWrites`. Nothing was
rewritten. **What could not be, and why:** the domain rules — a term's parent must share its taxonomy,
a division's child must be at a deeper level — have nothing in common but the word "parent"; and each
tree keeps its own maximum depth and its own message key, because "too deep" is read by a different
person in each.

**Evidence the extraction was behaviour-preserving:** the entire taxonomy suite — 7 files, 28 tests —
passes **unchanged**.

**The structural test asserts identity, not behaviour.** `expect(termIsWithinSubtree).toBe(isWithinSubtree)`
— two functions that behave alike today are precisely what AC 1 exists to refuse. It also scans `src/`
for a hand-rolled `path + id + "/"`, and refuses I/O in the shared module.

**Three guards answer one request shape, so every assertion reads the MESSAGE KEY.** A cycle deep
enough to be interesting is also a chain long enough to trip the level rule and the depth cap — so a
status-only assertion could have two of the three deleted and stay green. (The coordinator flagged
this after a sibling lane hit it in the same machinery; it landed harder here because M54 adds a third
guard.)

**The depth cap is a backstop and the code says so.** Six levels, each child strictly deeper than its
parent, means a legal tree cannot exceed depth 5 — so `assertDivisionDepth` can never fire on caller
input. It is tested by being **called directly**, never through a built chain, because a chain deep
enough to reach it is refused by the level rule first and the test would then be reporting the level
guard's work under the depth guard's name. `MAX_DIVISION_DEPTH` is derived from the ladder, not typed.

**The level-skip rule has its own test** (AC 4) because it is the behaviour a reader will assume is a
bug: a `CITY` directly under a `COUNTRY` is accepted, and must be — several countries have no province
tier at all.

🟡 **A finding the sabotage turned up in EXISTING code.** Breaking the descendant depth shift failed
my unit and integration tests and **did not fail the taxonomy suite** — `reparentTerm`'s descendant
depth shift had no test before this milestone. It has one now, through the shared function, without
a line being added to a taxonomy test file. That is the extraction paying for itself.

🟡 **`Label` is a third hierarchy and is deliberately NOT a caller.** It has no `path` column: it
walks parents one query at a time, and it has **no cycle check at all**. Bringing it in needs a
migration and a backfill — its own task, not a side effect of M54. Recorded in both the module's doc
comment and the structural test so it reads as known rather than missed. **Worth filing.**

**T54.3 AC 8** (an address pointing at a deleted division survives) cannot be verified here: the
column arrives in T54.5, which depends on this task. It is verified there.

### T54.5 — an address that names a place (#722)

**Run before T54.4, deliberately.** The breakdown's order is a dependency order and T54.5 depends only
on T54.3; running it next makes the compatibility argument — the milestone's exit criterion — the
thing that is proved earliest rather than last, and gives T54.4's admin surface a column that is
already load-bearing.

`Address.divisionId` is nullable, `ON DELETE SET NULL`, and sits **beside** the free text rather than
replacing it (D54.3). The free-text `city`/`province`/`zip` are EVIDENCE — what the person actually
typed — and an address must stay deliverable after the place row is curated away. The migration
carries **no backfill**, stated in its header: matching 'Rome' against a gazetteer is a guess, and a
wrong guess here is an address that quietly ships to a different province.

**AC 1 is a before/after measurement, not an assertion of belief.**
`test/integration/address-division-compatibility.test.ts` (5 tests) was written and run **green against
the tree without the column**, then run green again after it landed. It covers the three paths an
address is load-bearing on — the READ (`GET /me/addresses`), the QUOTE (`/shipping/offers`, which
resolves through the free-text province as `regionCode`) and the ORDER (checkout, which freezes a
`shipTo` snapshot and whose EU-free rule runs through `Country.isEu`). A compatibility test written
afterwards could only have said "it works now".

**AC 2 and AC 6 are about COST, and are asserted as such.** `findAddressesWithinDivision` answers "is
this address inside Tehran province" with one prefix comparison, three levels up, and
`groupAddressesByAncestorLevel` groups by ancestor in **one** statement — raw SQL, because the ancestor
join is a self-join Prisma has no shape for and because it must stay one statement to mean anything.
The test counts the statements issued for a deep tree and a shallow one and asserts they are equal: a
parent-walking implementation returns the _right_ answer while issuing a query per level per address,
which is exactly why a correctness assertion cannot catch it.

**AC 3 — an unknown division is refused at the service, on BOTH paths.** `assertDivision` throws
`geo.not_found`. It first landed only on update, and the integration test caught it as a 500 FK
violation instead of a 400 — a create-only check is one somebody walks around with a second request,
the same shape as T54.1's same-owner check.

**AC 5 is asserted so the scope decision stays load-bearing**: `Division` is instance data, so an
address's division cannot be a cross-organisation channel. If somebody later scopes it per
organisation, `address-division.test.ts` fails and names the reason.

Three `toAddressDTO` implementations exist — `address.mappers.ts`, `admin-user.mappers.ts` and one
inline — which typecheck found only because adding a field broke two of them. Pre-existing
duplication, reported, **not** fixed here: it is not this milestone's contract to change.

**T54.3 AC 8 is verified here**, as promised there: an address whose division is deleted survives with
a null reference and its free text intact.

No registry, no bundle id and no pinned count: the column rides on `/me/addresses`, which already has
its bundle and its personal-data classification through `Address`.

### T54.4 — administering the tree (#721)

Nine endpoints under `/admin/divisions`: paginated list, ancestor-qualified search, read one,
create, update, move, reorder, delete, and a per-locale name. **This is not the administrative
convenience it looks like** — the seed stops at `PROVINCE` (D54.6), so this surface is the only
mechanism by which the tree ever gains a city, which is why AC 7 has a test creating all three shapes
the seed cannot produce: a city under a province, a neighbourhood under a city, and a city **directly
under a country** for the several countries with no province tier.

**The permission was written as a PAIR, because half of it is worthless alone (#691).** The
`divisions` resource is declared in `catalog.ts` **and** `settings:manage` expands to it. A resource
nothing expands to answers 403 to everybody including a super-admin — so the "unauthorised actor is
refused" half of AC 1 passes on its own, for the wrong reason. Both halves are asserted, and AC 2 is
asserted by **minting a role holding exactly `settings:manage` and passing the gate**: that a string
is in a catalogue proves nothing about whether anyone can hold it.

`settings:manage` rather than a new capability: it is the grant that already carries the instance's
other reference data — currencies, tax, payment methods — and a division is that same kind of thing.
Its own **resource** for the same reason those are their own, and with **no `trash`/`restore`**: a
division has no soft-delete column, and declaring a verb the surface cannot perform mints a
permission somebody can be granted and can never use.

**Moving is its own route**, not a `parentId` on the PATCH body. A rename must never be able to
relocate a subtree because a form posted every field. The write itself is T54.3's `reparentDivision`
— one transaction, whole subtree, never a second implementation.

**Two rules that are corruption rather than validation if left out.** A **level change on update**
is checked against the parent _and_ every child: promoting a city to a country under a province that
still contains it leaves rows whose level ordering contradicts their path, and no later create would
ever be refused for it. And a **move** checks the DEEPEST descendant against the depth bound, not
just the moved node — `term-admin.service.ts`'s rule, for the same reason.

**Search is two queries and matches every locale.** A place's name lives in two places: the
authoring column and `Translation` rows under `entityType: "division"`. A search reading only the
column would answer "no such place" to the operator running a Persian panel — silently, which is the
worst way to be wrong. The translation half resolves to ids and folds into ONE `where`, so the count
and the rows come from the same predicate. Each hit carries its **ancestors** (AC 4), and the test
that proves why is two "Springfield"s under different parents.

**Three refusals, one status code, and every assertion reads the message.** Cycle, level and depth
answer the same request shape with a 400. The move test deliberately builds the level violation in a
_different branch_, because the obvious construction — moving a country under a province it contains
— is refused by the CYCLE guard first, and a test written that way would have reported the cycle
rule's work under the level rule's name.

### T54.4 registries

| registry                                               | entry                                                                                                                                          |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/services/authz/catalog.ts`                        | `divisions` — `system` group, `[...READ, create, edit, destroy]`; no `trash`/`restore`, because there is no soft delete                        |
| `src/services/authz/legacy-aliases.ts`                 | `divisions` added to **`settings:manage`**'s resource list — the other half of the pair, without which the resource is unreachable             |
| `src/services/audit/audit.service.ts`                  | `DivisionCreate/Update/Move/Reorder/Delete` + `AuditTargetType.Division`                                                                       |
| `src/routes/admin/index.ts`                            | one import, one registration at `/divisions`                                                                                                   |
| `src/plugins/swagger.plugin.ts`                        | the `admin-divisions` tag                                                                                                                      |
| `src/i18n/messages/{en,fa}/geo.ts`                     | `geo.country_unknown`, `geo.reorder_siblings` (the other six keys were pre-declared in T54.2/T54.3 and are now used)                           |
| `scripts/endpoint-inventory/bundle-map.ts`             | **T30.186**, lane `L7` (platform back office — the actor is an operator administering reference data, not a person managing their own profile) |
| `test/endpoint/_meta/list-filter-contract.test.ts`     | `/search` in `NO_FILTERS` with its reason: it is a PICKER, and a contract would publish `path`/`depth` as sortable columns                     |
| `test/endpoint/_meta/list-pagination-contract.test.ts` | `divisionSiblingsResponseSchema` in `EXEMPT`: the sibling set THIS reorder just wrote, bounded by the request's own 500-id cap                 |

Regenerated and committed with the change: `INVENTORY.md`, `RATE-LIMITS.md`, `endpoints.graph.*`,
`openapi.json`, the generated bundle sections of `M30-endpoint-qa-performance.md`.

### T54.6 — a shipping zone that can name a place (#723)

`ShippingZone.divisionIds String[] @default([])`, a fifth entry in the specificity ladder, and
`Destination.divisionPath` **resolved upstream and injected** — `zone-match.ts` still imports
nothing, awaits nothing and touches no repository, which is the property the whole shipping engine's
testability rests on. The precedent was already in the file: `isUnionMember` is resolved the same way.

**AC 1 is a genuine before/after.** `src/services/shipping/shipping-engine.test.ts` ran **24/24 green
before a line was added and 24/24 unchanged after**. Nothing in it was edited.

🔴 **The rank decision (AC 3), argued rather than asserted: `division` sits BETWEEN `postcode` and
`region`.**

- **Above `region`** because a division _is_ a region, named better. `regionCodes` holds ISO 3166-2
  strings — `IR-07` — and a division is the same place picked from a curated tree. The task's whole
  premise (F2) is a rate a human can audit; if the readable form lost to the unreadable one exactly
  where both apply, the feature would not deliver the property it exists for.
- **Below `postcode`**, which is the half that took thought. A postcode pattern is the finest
  instrument on the ladder — `1001?` addresses a few streets. A division is anything from a
  neighbourhood to a **continent**, so ranking it top would let a zone naming "Asia" beat one naming
  `1001?`: more specific in intent, dramatically less specific in fact.

**Depth is a SEPARATE number from the rank, and that is AC 5.** Two division zones compare by how
deep the matched place sits — a neighbourhood rule beats a province rule — and `sortOrder` breaks
ties only _within_ a depth, so a shallow zone sorted to the top cannot overturn a deeper one. Folding
depth into the rank would have reintroduced exactly the continent-beats-postcode anomaly the rank
comment rejects.

**The match is over path SEGMENTS, not a substring.** `/d_tehran_p/` must not match a zone naming
`d_tehran`; there is a test for it, because `path.includes(id)` is the obvious implementation and it
quotes a province rate for a place that is not in that province.

**No foreign key on `divisionIds`, deliberately** — the same reasoning `regionCodes` already carries:
the matcher is pure and runs on every quote, and a division curated away must **narrow** a zone
rather than fail a checkout. The end-to-end test asserts that a stale id degrades to today's matching
rather than erroring.

**No backfill, and there could not be a correct one:** deriving a division from a stored `1001?` is
precisely the guess this feature exists to stop people making.

**What was deliberately NOT changed:** the public `GET /shipping/offers` querystring. A browsing
visitor has no division id to send, and adding an optional parameter nothing supplies would be a
public contract change for no caller. The checkout address body **does** accept `divisionId`, because
that is where a real address exists — and an id the tree does not have resolves to no place rather
than a 400, so a stale id in a saved address cannot stop a checkout.

AC 6 needed no work and is asserted anyway: the union rule reads `Country.isEu`, which D54.2 left
where it was.

### T54.7 — a coupon that can gate on where it is going (#724)

`SHIP_TO_DIVISION`, registered through `registerRule`. **`src/services/coupon/engine.ts` does not
appear in the diff** — that is AC 1, and it is the seam paying for itself: the gate is unit-testable
against a hand-built context with no database anywhere.

🔴 **The null path REFUSES, and the comment is the load-bearing part.** `AUDIENCE`'s written rule is
that an unasked question is not a passed one, and here the consequence is sharper: a destination gate
that passed on `null` would honour "free shipping to Tehran" for **every address on earth**, and it
would look right in every test that had an address. The refusal carries its own key
(`coupon.destination_unknown`) rather than `coupon.wrong_destination`, because "we do not know where
this is going" and "you are in the wrong place" are different things to tell a customer — and the
difference is what stops the refusal reading as a bug.

**It deliberately does NOT copy `COUNTRY`'s shape**, which passes on a null country. The risk section
predicted this and it turned out to be worse than predicted — see the finding below.

**Populating the context was part of the task, not an assumption about it.** `resolveCartDiscounts`
takes an optional destination: the **order desk** passes the draft's own `shipTo.divisionId`, and a
signed-in **cart** falls back to the buyer's **default address** — the one checkout pre-fills. A
guest has neither, and is refused. One query, and only when `usesDestinationDivision(rules)` says a
rule asked — the same predicate the gate refuses by, so the query the service spends and the refusal
the gate gives cannot come apart.

**AC 5's declared answer: the delete is REFUSED.** `deleteDivisionForAdmin` refuses a place a
**published** version names, with `geo.named_by_promotion`. The alternative is the silent failure the
AC exists to prevent — the frozen rule keeps an id that resolves to nothing, and every code behind
that promotion stops applying with no error and nothing to read. A **draft** naming a place does not
lock it: a draft promises nobody anything. The check is a `jsonb_array_elements` + `jsonb_exists` scan
over the frozen rules, so it reads what a redemption reads.

**AC 4 is tested by actually moving the tree.** A published version, a buyer inside the named
province, then the city reparented under a different province — the coupon stops applying because the
**world** changed, not the promotion, and the frozen `rules` JSON still names the original id. A
second publish leaves version 1 saying what it said.

🟡 **A defect in existing code, found while writing this: the `COUNTRY` gate has never been
enforced.** `destinationCountry` is `null` at every real call site — `coupon-cart.service.ts:166`
hard-codes it with a comment saying checkout will set it (M6), and checkout never did. The gate
passes on `null`, so **a coupon restricted to Italy is redeemable from anywhere**. Not fixed here:
populating it would change what every shipped promotion means, in the direction that takes discounts
away from customers who currently qualify. **To be filed as a `type::bug` issue** — see "Findings to
file".

### T54.8 — retire `Province` (#725)

The tree made `Province` a second place that knows what a place is, and M58 T58.8's rule is that a
milestone which adds without retiring produces the duplicate it was meant to remove. The table is
gone; the endpoint answers exactly as it did.

🔴 **AC 1 is a real before/after, and the fixture is what makes it one.**
`test/endpoint/reference/provinces-shape.test.ts` seeds **both stores while both exist** — so the
file is a statement about the RESPONSE rather than about the storage, and the same seven assertions
ran green in three states: against `provinces`, against the tree with the table still standing, and
against the tree with the table dropped. The `provinces` half of the fixture was removed only in the
commit that dropped the table.

**The reader is two queries, and the schema is why.** A `COUNTRY`-level division carries the
`countryCode` and nothing below it does (D54.2's split, enforced by a foreign key) — so the country's
node is found first and its `PROVINCE`-level descendants second, by path prefix. **The level filter is
load-bearing**: the tree now holds cities and neighbourhoods under provinces, and a reader that
forgot it would answer the same question with a hundred times the rows and no error anywhere. There
is a test for exactly that.

**One contract detail, stated rather than hidden.** `ProvinceDTO.code` was ISO 3166-2 and stays a
required string; it is now `isoCode ?? id`. Every migrated row and every seeded row has an ISO code,
so the fallback fires only for a place an operator adds through the panel — which the flat table
could not hold at all. A client using the field as an opaque key is unaffected.

🔴 **AC 3 — reversibility — is evidence, not a claim.** Prisma has no down mechanism, so this
milestone introduces a convention: **`down.sql` beside `migration.sql`**.
`test/integration/province-retirement.test.ts` reads both files verbatim off disk and runs them
against a real database, and it runs **up → down → up**, which is stronger than up → down: it proves
the reversal did not leave the tree in a state the migration cannot be applied to again — the failure
that makes an "undo" a one-way door in practice. It also asserts the reversal does **not** drag back a
city or an ISO-code-less province, because those were never the table's.

The task named this as the AC that would be skipped, and named the cost: a place migration nobody can
undo is one nobody will dare run on production.

**The migration creates the `COUNTRY` node when the tree has none**, because a real instance runs this
against a tree that was never seeded — and reuses an existing one when there is, tested both ways.
Ids come from `gen_random_uuid()::text`: `divisions.id` has no database default, since Prisma mints
cuids client-side.

**AC 4 is structural**, not a grep somebody ran once — and it strips comments before scanning, because
the new reader's doc comment says what it replaced and a rule that punishes a file for explaining the
rule teaches people to stop explaining. (The same false positive T54.3's structural test hit.)

**AC 5**: `Country` keeps `code`, `name`, `region`, `isEu`, asserted by name. `isEu` drives VAT
treatment and EU-free shipping, and it is the reason `Country` and the tree are not duplicates.

⚠️ **Between this commit and T54.9, a freshly seeded database returns an empty list for every
country** — the table is gone and the tree seed has not landed. Both are in this merge request, and
`test/integration/reference.test.ts` was narrowed to what `seedReference` still owns (countries, the
27 EU members) with a note pointing at where subdivisions are now asserted.

### T54.9 — seed the tree, and record where it came from (#554, and #711)

🔴 **AC 7 was a gate, and it was open.** The owner's answer arrived during the lane: **#711 option 3
— source from an explicitly permissive dataset and drop the dependency.** That is what shipped.

**`country-state-city` is gone from `package.json` entirely**, in this commit — not moved to
`devDependencies`, which option 1 would have been. The programme's direction is that an instance is
handed to a client, and GPL-3.0's obligations attach on distribution.

**Two MIT sources, both verified from the installed packages' own LICENSE files** (not from a
registry field, and not from memory):

| source                      | licence                                              | provides                                              |
| --------------------------- | ---------------------------------------------------- | ----------------------------------------------------- |
| `countries-list@3.4.1`      | MIT — `node_modules/countries-list/LICENSE`          | continents; ISO 3166-1 countries with their continent |
| `country-region-data@4.1.0` | MIT — `node_modules/country-region-data/LICENSE.txt` | first-level subdivisions with their ISO 3166-2 parts  |

🔴 **VENDORED, not imported — and that is what makes "drop the dependency" true rather than "move
it".** `scripts/geo/build-geo-seed.mjs` runs once and writes `prisma/seed/data/geo.json` (7
continents, 252 countries, 1,280 subdivisions across 35 countries). The seed imports **that JSON and
nothing else**, so both generators are `devDependencies`, a production image installs neither, and a
client receives a data file rather than a library. The provenance block is written **by the script
from the packages actually installed** — name, version, licence, licence-file path, URL and the
retrieval date — so refreshing a year from now is `npm i -D` and one command.

**#711's bar is "not shipped", not "no longer imported", so here is the evidence.**
`country-state-city` appears in **neither** `dependencies` nor `devDependencies`, and
`grep -c country-state-city package-lock.json` returns **0** — it is gone from the lockfile, which is
what `npm ci` actually installs, so no built image can carry it. Both replacements resolve as
`devDependencies` only (`countries-list@^3.4.1`, `country-region-data@^4.1.0`), and the seed's single
data import is `require("./data/geo.json")`. `seed-divisions.test.ts` asserts the absence from both
manifest sections and that no source file imports it; the lockfile is verified here rather than
asserted, because the general form of that check is a gate step and not a seed test (finding 3).

🔴 **`Country.isEu` survives intact and the 27 are asserted one by one.** The list is written out in
`geo-source.ts` and **never derived**, with the reason beside it: the extract carries a `continent`
field and the tempting shortcut is to compute membership from it. **Europe is not the European
Union** — the test asserts CH, NO and GB are seeded with `region: "Europe"` and `isEu: false`, which
is the assertion that makes the shortcut impossible to reintroduce. A wrong value here gives three
countries free shipping nobody agreed to and charges the wrong VAT, in the direction nobody notices
until a tax return.

`Country.region` is now populated for the first time — it has always meant "continent/region, when
known" and has always been null.

**AC 4's re-seed policy, declared in the module before it was coded: a hand edit is PRESERVED. The
seed creates and never updates.** This tree is meant to be edited — an operator fixes a
transliteration, adds coordinates the source lacks — and discarding that on the next deploy is
silent by construction, because nobody diffs a gazetteer. **The cost is stated and tested rather than
hidden**: identity is `(parentId, level, name)`, so a RENAME makes the row unrecognisable and the
source's version comes back beside it. One failure loses somebody's work; the other only fails to
save them some typing.

**AC 5 is verified by WALKING**, not by reading: 25 sampled provinces have their path rebuilt from
their actual parent chain and compared, and every chain's root is checked to be a real root. Asking
the loader whether the loader was right is not a test.

**AC 6**: this extract carries no coordinates at all, so every seeded row is the null case — which is
exactly T54.2 AC 4's requirement that a nullable coordinate must not make a place unseedable.

**D54.6 is honoured**: continents and countries complete, provinces only for the declared
`SUBDIVISION_FOOTPRINT` (the EU 27 plus GB, CH, NO, US, CA, AE, TR, IR). Extending it is one entry in
the build script and a re-run — deliberately a decision somebody makes rather than a default that
loads a hundred thousand rows.

## The gate caught three things the sub-task gates did not

The first full-suite run after the last sub-task returned **`EXIT=1`** with `The gate failed at:
test` — nine of the ten commands green, three tests failing out of 7,695. All three were real, all
three were mine, and none could have surfaced in a per-task run, because each is a whole-repository
sweep that only sees a model or a file once it exists.

1. **`inventory-schema.test.ts` — `Division.latitude` / `Division.longitude` are `Decimal` and
   unlisted.** D38.1's rule is that `Decimal` is for a ratio and forbidden for a count, and the
   allow-list carried three rate fields. A coordinate is neither: there is no smallest meaningful
   increment to denominate it in, so the integer-minor-unit answer money and stock take has nothing
   to count. Declared as a third category — **measurement** — in the list's own doc comment rather
   than described loosely as a ratio, so the next `Decimal` still has to argue.

2. **`tree-rules-shared.test.ts` — `reference.repository.ts` builds a descendant prefix by hand.**
   🔴 **This is T54.3's own guard, written in this MR, catching T54.8's code written five tasks
   later.** `listProvinces` had `` `${country.path}${country.id}/` `` inline — a second
   implementation of the one piece of arithmetic AC 1 exists to keep singular, added by the same
   author who wrote the guard, in the same branch, without noticing. It now calls
   `descendantPrefix()`. A guard is worth having precisely because its author is not exempt from it.

3. **`list-date-calendar.test.ts` — two new date-ranged contracts, neither wired to the calendar.**
   T62.3's map is asserted in both directions, so a new contract with `dateRanges` fails until it is
   wired or argued in. The two were treated differently and on purpose:

   - **`Division` is WIRED.** It is an operator's grid on an instance whose panel may be Persian —
     #405's exact shape. Wired at the moment the endpoint was written, which is the cheapest point
     there will ever be: unwired now means adding a query parameter to a contract somebody has
     already built against. `GET /admin/divisions` gains `dateCalendar`, three tests, and the
     `wired` set becomes `["Division", "PaymentTransaction"]` — **that assertion is exact in both
     directions too, so wiring it failed the test a second time until the expected set was updated.**
   - **`UserPhone` joins the map, with the reason written in.** `/me/phones` is the customer's own
     list and `listDateContext()` reads instance **report** settings — an operator's preference about
     operator grids. Whether a storefront surface follows it is a decision about the whole
     storefront, not one to take in a worktree.

   ⚠️ **And a structural note left in that file for the coordinator.** Its header says the map "may
   only shrink", but the mechanism is the opposite: a milestone that adds a date-ranged contract must
   wire it or add a line, so the map **grows on every lane that adds a surface**. #708's completion
   condition is unreachable unless each lane wires its own, and no rule says they must. Reported
   rather than decided — it is a rule about every future milestone.

## Findings filed

Three, all about existing code and none fixed here. The first two were traced independently by
the coordinator and filed before this MR opened.

1. 🔴 **#746 — the `COUNTRY` coupon gate has never been enforced.** `destinationCountry` is `null` at every
   real call site (`coupon-cart.service.ts` hard-codes it with an M6 comment; checkout never wired
   it), and the gate passes on `null` — so **a coupon restricted to Italy is redeemable from
   anywhere**. The coordinator traced it further: **all three production call sites pass `null`**
   (`cart.service.ts:238`, `order-desk.service.ts:531`, `order-desk.service.ts:1030`), so the
   comment's "enforced at checkout (M6)" names one of the callers that does not do it; the only place
   the gate has ever seen a real destination is the admin simulator, and `engine.test.ts:148` asserts
   the null case as **eligible**, recording the hole as intent. Not fixed here because populating it
   changes what every shipped promotion means, in the direction that takes discounts away from
   customers who currently qualify. `type::bug`, `priority::high`.
2. 🟡 **#747 — three separate `toAddressDTO` implementations** — `address.mappers.ts`,
   `admin-user.mappers.ts` and one inline. Found by typecheck when T54.5 added a field, and two of
   the three had to be edited by hand. Pre-existing duplication, not this milestone's contract to
   change. `type::chore` — filed as **#747**.
3. 🟡 **Nothing in the gate checks dependency licences.** #711 — a GPL-3.0 package in `dependencies`
   in a programme that distributes instances — was found by reading `package.json` by hand. The
   assertion T54.9 leaves behind names one package, so it cannot see the next one, and it reads
   `package.json` rather than the lockfile, so it cannot see a copyleft package arriving
   transitively. A licence step in `scripts/gate/definition.ts` is the artefact; a lane should not
   invent a gate command in a worktree. `type::chore` — filed as **#749**.

## Deliberately not done

Six things this branch could have done and did not. Each is a decision, not an omission.

1. **The `COUNTRY` coupon gate is left broken** (#746). Fixing it is a one-line change and that is
   exactly the trap: populating `destinationCountry` silently retires every promotion a customer
   currently qualifies for under a country restriction that has never once been applied. It needs an
   answer on shipping-vs-billing-vs-account country, on guest carts with no address, and on whether
   live promotions are grandfathered — a commercial decision on a shared money path. T54.7's new gate
   refuses on an unknown destination instead of copying the pass-on-null, so the two rules now
   disagree in the source; that disagreement is deliberate and is the argument #746 has to settle.

2. **`toAddressDTO` is still written three times** (#747). T54.5 added a field to two of them because
   the typechecker demanded it. Unifying them touches an admin response shape and a public one in a
   milestone that owed neither.

3. **No public read of the tree.** `GET /admin/divisions` is the only list surface M54 ships. A
   storefront country/province picker wants a cached public read with a different shape and a
   different cache policy, and guessing it now fixes a contract nobody has asked for yet. The
   repository functions it would need are already here and tested.

4. **`Address.province` is still free text and still written.** D54.3 keeps it as evidence of what
   the person typed. Migrating existing addresses onto `divisionId` by matching that text is a
   data-quality exercise with a false-match rate nobody has measured, and a wrong match is worse than
   a null: it makes an address confidently reportable under a province it is not in. The column is
   nullable and adoption is opt-in by design.

5. **Subdivisions stop at the declared 35-country footprint** (D54.6). The extract can produce more;
   loading every country's first level is roughly 4,000 rows and every country's second level is
   six figures. Extending the footprint is one array entry and a re-run of the build script.

6. **No licence check in the gate.** #711 was found by reading `package.json` by hand, and nothing
   would have caught it — or will catch the next one, including a GPL package arriving transitively,
   which the `package.json` assertion in `seed-divisions.test.ts` cannot see. A dependency-licence
   step belongs in `scripts/gate/definition.ts`; building it here would be a lane inventing a gate
   command in a worktree, which is the coordinator's call. **Filed as a finding rather than left in
   this document** — an MR body stops being read the day it merges.

## One more, found by filing the others

🟡 **Two of the issues above were filed with labels that do not exist, and creating them was silent.**
`type::debt` and `area::tooling` are not in `scripts/gitlab/taxonomy.json`; the GitLab API creates a
label on the spot when `--label` names an unknown one, and `sync-taxonomy.mjs` never deletes, so both
are now permanent project configuration. The issues have been relabelled to `type::chore`; the empty
labels are left for the owner rather than deleted unattended.

Nothing failed. Both commands reported success and the issues looked correctly labelled. **A synonym
does not announce itself — it splits a query**, and a board filtered on `type::chore` omitting the
`type::debt` issues is indistinguishable from there being none.

It is the shape the fail-closed registries exist to prevent, one layer up: **a declared vocabulary
whose consumer reads a file while the underlying API accepts anything is a registry with no guard.**
Filed as **#752**, with the distinction that matters — validating in the scripts is not enough,
because both of these were created by a bare `glab issue create` that no script mediates.

## A new convention this branch introduces

**`down.sql` beside `migration.sql`.** Prisma has no down-migration concept, so a reversal has always
been something a person reconstructs under pressure from a migration they did not write. T54.8's
retirement drops a table, which is the case where that is least acceptable, so the reversal is
written as a file and `test/integration/province-retirement.test.ts` executes **both files verbatim
off disk, up → down → up**, against a real database. The rollback is therefore tested rather than
asserted to exist.

It is offered as a convention to adopt deliberately, not slipped in: it costs a file and a test per
destructive migration, and it is worth it only for migrations that drop or rewrite data. Nothing in
the gate enforces it and this branch does not add such a check.
