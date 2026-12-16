# M53 — Test-Suite Economics & Developer Loop

**Round 6, lane A.** Briefs: [`R6-A-m53-test-suite-economics.md`](R6-A-m53-test-suite-economics.md),
[`R6-round.md`](R6-round.md), [`lane-contract.md`](lane-contract.md).

This milestone changes **the instrument that judges every other lane's code**. Three of its issues
say the suite is currently lying; one says it is slow. The order below fixes the lying first,
because every measurement taken afterwards is only worth what the harness underneath it is worth.

M53 merges **first** in round 6, and a consequence the other lanes were told to expect is that a
stricter reset may turn their tests red. That reddening is a finding.

**Status:** ✅ **COMPLETE — milestone closed 2026-09-08.** All six tasks closed (T53.3 / #669
deliberately deferred, with its reason on the issue), and **#12 is closed too** — 11 of 11.

#12 was the last one open, and it took a different route to done than the issue imagined. It asked
for a `prisma migrate reset` against the owner's DEV database, gated behind
`PRISMA_USER_CONSENT_FOR_DANGEROUS_AI_ACTION`. The owner's go, on 2026-09-08, came with a condition
that improved it: run it against a **throwaway** database instead. Same proof, no risk — 252
migrations replayed from empty with nothing unfinished or rolled back, and the four triggers present
and enabled. Recorded in !143 with the date and the commit tested, per its AC 6.

Two of its ACs had already stopped being manual before that run, and that is the pattern worth
keeping: AC 4 became `test/integration/schema-triggers.test.ts`, AC 2 became
`test/integration/order-money-golden-master.test.ts`. A one-off confirmation is worth less than the
same claim asserted on every gate.

The run's real yield was not the parity it confirmed but the gap it exposed: **`seedAdmin()` and the
two statements guarded by `if (adminId)` were executed by nothing in this repository**, because the
only caller of `seedInstance()` in the suite deletes the operator environment first. That is now
`test/integration/install-seed.test.ts`.

---

## Decisions taken

No open question was left in the brief for this lane; the two the issues raised were answered on
the issues themselves and are folded in below as acceptance criteria.

| id    | decision                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D53.1 | **The milestone ships as TWO merge requests**, harness correctness first — see the section below. Taken by the coordinator on 2026-09-02 because four briefed lanes are idle until the harness lands.                                                                                                                                                                                                                                                                            |
| D53.2 | **#684 is prevention, not repair.** The owner measured the leak surface against the schema and it is **zero** today: 132 named, 48 reached by `CASCADE`, and the only two survivors are `_prisma_migrations` (must never be truncated) and `upload_policies` (a documented, restored invariant). AC 3's answer is therefore "none", and stating that is the finding. AC 5 — turning today's implicit exclusions into an explicit reasoned list — becomes the centre of the work. |
| D53.3 | **#682 is fixed in the shared helper, not per file.** Per-file discipline is precisely what failed. The reset must be one a file cannot opt out of by omission.                                                                                                                                                                                                                                                                                                                  |
| D53.4 | **#669 must not change `beginRequestContext`.** `enterWith` is correct for production; the leak is a property of `app.inject` sharing the test body's async scope.                                                                                                                                                                                                                                                                                                               |
| D53.5 | **#12 is owner-consent-gated** (`PRISMA_USER_CONSENT_FOR_DANGEROUS_AI_ACTION`). It is not run without an explicit go, and never against anything but this worktree's own dev and test databases.                                                                                                                                                                                                                                                                                 |
| D53.6 | **#22 must not touch `.gitlab-ci.yml`.** CI keeps running the full suite; the selector is a local-loop tool only. AC 6 is enforced by the absence of the change.                                                                                                                                                                                                                                                                                                                 |

---

## 🔴 Three merge requests, not one

**Coordinator decision, 2026-09-02, taken after the breakdown commit and before any feature code.**
M55, M56, M68 and M57 are briefed and idle until this lane's harness changes land, and the two
halves of this milestone have nothing to do with each other. So the branch is ordered with MR 1's
commits first and nothing from MR 2 interleaved.

| MR       | tasks        | issues                  | why it is a unit                                                                                                            |
| -------- | ------------ | ----------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| **MR 1** | T53.1–T53.4  | #684, #682, #669, #680  | **What the other lanes stand on.** One subject: state that survives a reset, and guards that cannot see what they claim to. |
| **MR 2** | T53.5, T53.8 | #30, #126               | **The reset itself.** Every other lane's tests run through it, so it goes in front of them.                                 |
| **MR 3** | T53.6–T53.11 | #668, #22, #12, #10, #9 | Housekeeping. No other lane depends on any of it, and #668 alone touches 48 test files.                                     |

**MR 2 was split again on 2026-09-02, coordinator decision, after `#30` was implemented.** The
original MR 2 held everything that was not the harness; once `#30` turned out to be a change to the
instrument every test runs through, it acquired the same property MR 1 had — it must land before
four lanes write tests against a reset that will not exist. The rest of the milestone does not, and
a 48-file test refactor riding along would have put the urgent change behind the unhurried one.

`#30` still comes after `#684` and is now free to take the time it needs: a derived truncate list is
the natural input to a smarter reset rather than a competitor to it, and doing both at once is two
hard problems sharing one blast radius.

---

## Task order — a dependency order, not a priority order

`#684 → #682 → #669` are one subject: **state that survives a reset**. Each currently makes some
other test's result meaningless. `#30` comes after them, because doing the largest change on top of
a harness whose leaks are closed is a much smaller problem than doing both at once — and #684's
derived truncate list is the natural input to a smarter reset. `#680` is independent. `#10` and
`#9` change nothing anybody else stands on.

| task       | issue | what                                                                     |
| ---------- | ----- | ------------------------------------------------------------------------ |
| **T53.1**  | #684  | Derive the truncate list from the database; make the exclusions explicit |
| **T53.2**  | #682  | A queue-mock reset a test file cannot forget                             |
| **T53.3**  | #669  | The request-context actor must not outlive its injected request          |
| **T53.4**  | #680  | Teach the organisation-scope registry to see a narrowing it receives     |
| **T53.5**  | #30   | Cheaper per-test database reset                                          |
| **T53.6**  | #668  | Consolidate the hand-rolled Redis doubles onto the shared one            |
| **T53.7**  | #22   | Test-impact selection from the dependency graph                          |
| **T53.8**  | #126  | A Prettier-clean issue index, by construction                            |
| **T53.9**  | #12   | Golden-fixture parity via `migrate reset` + seed — **owner-gated**       |
| **T53.10** | #10   | The commerce capstone e2e                                                |
| **T53.11** | #9    | A project-specific README                                                |

---

## T53.1 — Derive the truncate list (#684)

`resetDatabase()` truncates a hand-written list of table names. A hand-written list is a claim about
the schema, and only the schema is entitled to make one.

**Where the derivation comes from.** The **live test database's catalogue** (`pg_class` over the
`public` schema), not the Prisma DMMF. The catalogue is what `TRUNCATE` actually addresses, so it
also covers a table that exists with no model behind it — and the database is built from the
migrations, which is the same source of truth one step later. A schema-derived cross-check runs
beside it so the two cannot disagree silently.

### Acceptance criteria

1. The truncate list is **derived**, not written by hand; every table in the `public` schema is
   emptied unless it is on the explicit exclusion list.
2. A new model with no foreign key is reset with **no edit to any helper**, proved by creating such
   a table, writing a row, resetting, and asserting it is empty.
3. The tables that were surviving are **named**. Per D53.2 the answer is `_prisma_migrations` and
   `upload_policies`, both deliberate; the measurement and its method go in the MR.
4. Reset time does not regress measurably — before and after numbers in the MR.
5. Today's **implicit** exclusions become an explicit, reasoned list, and that list is the only
   hand-written part.
6. The invariants the helper already documents — the profile-field indexes, the system upload
   policies, the units of measure, the stock reasons, the numbering series, the root organisation,
   the default stock location — each still behave as documented, each with its own case.
7. 🔒 A test that asserts "nothing was written" cannot pass because a previous test's rows survived.

### Definition of done

- [ ] AC 2 verified by an actual FK-less table, created and dropped inside the test.
- [ ] AC 3's method reproducible: the FK fixpoint, seeded with the named set.
- [ ] Sabotage: drop a table from the derivation, watch AC 2's case fail naming it.

---

## T53.2 — A queue-mock reset a file cannot forget (#682)

A module-scoped queue double survives `resetDatabase()`, because it lives outside the database.
Adjacent, visible, correct cleanup of something else is what makes the gap invisible.

### Acceptance criteria

1. Every test file that mocks a queue at module scope is read, and each either clears the double
   between cases or is shown not to need it. Both counts reported.
2. At least one assertion is **shown to have been failing to fail** — by enqueuing deliberately in
   the preceding case, or by reordering two — and watched to go red where it previously stayed
   green.
3. The shared helper exposes a reset **the caller cannot forget**: a global `beforeEach` that clears
   every double the helper minted, so a file cannot opt out by omission.
4. No existing test changes behaviour except those that were passing for this reason, and each of
   those is listed.
5. A new test file mocking a queue inherits the reset without doing anything.

### Definition of done

- [ ] The reasoning is a comment on the shared helper, naming the trap.
- [ ] `mockClear`, never `mockReset` — implementations set at module scope must survive.
- [ ] Counts of files read / files fixed / assertions found false-green in the MR.

---

## T53.3 — The injected actor must not outlive its request (#669)

`beginRequestContext()` uses `storage.enterWith({})`, which mutates the current async scope. Under
`app.inject` the test body shares that scope, so the injected request's actor stays visible
afterwards.

### Acceptance criteria

1. The affected file passes in **any** order, verified by a shuffled run rather than by reasoning.
2. The leak is asserted **directly**: a test injects as an admin and then reads the request context
   and finds no actor. The symptom is not the property.
3. `beginRequestContext` is unchanged; the comment explaining `enterWith` stays.
4. Every other occurrence of the pattern is found and each is fixed or shown safe with a reason.
   The count is stated.
5. A guard makes the pattern hard to reintroduce.
6. The full suite is green at the standard worker count, and green again under a shuffled file
   order.

### Definition of done

- [ ] Sabotage: remove the fix, watch AC 2's assertion fail, restore with `git checkout --`.
- [ ] AC 1's shuffled run quoted in the MR.

---

## T53.4 — A narrowing the registry receives (#680)

`ORG_AWARE = /whereForOrg\(|sqlForOrg\(/` recognises only "the function calls the helper". It
cannot see the other legitimate form: a function that **receives** an already-narrowed `ScopedQuery`
and applies it. That gap is why `listEntries` needed an exemption, and #679 is what an exemption
costs.

### Acceptance criteria

1. A function that applies a `ScopedQuery`'s `where` (or `sql`) obtained from a parameter counts as
   organisation-aware with no exemption.
2. 🔒 A function that **takes** such a parameter and does not **apply** it still fails. Accepting is
   not the property; applying is.
3. `listEntries`'s exemption is deleted and the registry is green without it.
4. Every remaining exemption is re-read and either deleted or re-justified.
5. 🔒 Removing the sixth argument from `content-entry-admin.controller.ts`'s `scopedQuery` call
   fails **the registry**, not only the behavioural tests.
6. The predicate cannot be satisfied by a comment, a type annotation or a dead parameter; the test's
   own fixtures cover each of those failure shapes.

### Definition of done

- [ ] The exemption count before and after in the MR.
- [ ] The predicate's reasoning in a doc comment beside it, including why the regex was not enough.

---

## T53.5 — Cheaper per-test database reset (#30)

Summed test time roughly doubles under parallelism because `TRUNCATE` over a hundred tables runs in
`beforeEach` across hundreds of files against one Postgres.

### Acceptance criteria

1. A **before** measurement is recorded first: wall time and summed test time at the worker count in
   use.
2. Every existing test passes unchanged, or every test that must change is listed with the reason.
3. Two tests in the same worker in sequence: the second sees none of the first's rows.
4. 🔒 A write made by a **database trigger** is still removed by the reset. The four are
   `users_enrol_in_root_organization`, `entries_search_vector_trg`, `terms_search_vector_trg` and
   `organizations_forbid_root_delete`. A strategy tracking "what the ORM wrote" misses all four.
5. A test that commits inside its own transaction is still isolated — or the limitation is **named**
   and those files keep the old reset.
6. The seeded reference data is present after each reset at the same cost or cheaper.
7. The **after** measurement is beside the before, at the same worker counts.
8. The strategy is the one place a test's database lifecycle is decided; a test cannot opt out
   silently.
9. CI is green on both shards and the CI wall-clock change is reported **separately** from the
   local one.

### Definition of done

- [ ] AC 4 verified by a sabotage per trigger.
- [ ] The two rejected strategies recorded with why.
- [ ] `test/helpers/db-snapshot.ts`'s `sum(xmin)` + `count(*)` instrument still works.

---

## T53.6 — One Redis double (#668)

### Acceptance criteria

1. Every hand-rolled Redis double is replaced by the shared one or documented as genuinely needing
   its own behaviour. Both counts stated.
2. 🔒 The structural test fails, **naming** the method, when the shared double lacks something the
   source calls.
3. A test that depended on a hand-rolled double's incidental behaviour still passes for the right
   reason.
4. No assertion is weakened to fit the shared double.
5. The shared double's expiry, atomic increment, `SET NX`, list, sorted-set and lock primitives each
   match Redis's contract, each with its own test.
6. The suite is green and the test count is unchanged unless a test was deliberately added.

---

## T53.7 — Test-impact selection (#22)

### Acceptance criteria

1. A diff touching one service runs that service's tests, its endpoints' tests, and everything
   transitively downstream in `endpoints.graph.yaml`.
2. A diff touching a shared utility, an error type or the Prisma schema falls back to the **full
   suite**. Over-selecting is free; under-selecting is a false green.
3. A diff touching a test helper: the same fallback.
4. Every run prints **what it skipped and why**.
5. A migration or schema change always runs the full suite.
6. 🔒 CI keeps running the full suite — enforced by the absence of a `.gitlab-ci.yml` change.
7. A graph stale relative to the routes makes the tool refuse to select.
8. The saving on a representative single-service diff is measured.

---

## T53.8 — A Prettier-clean issue index (#126)

### Acceptance criteria

1. A freshly generated `docs/ISSUES.md` leaves `format:check` clean with no manual step.
2. The generator produces Prettier-clean output **by construction**; which mechanism is chosen is
   stated.
3. `gen:index:check` fails on a stale committed index, matching `gen:inventory:check`, and runs in
   shard 1.
4. The failure message names the command that regenerates the file.
5. Regenerating twice with no intervening change is byte-identical.
6. The check needs no network access, or is scoped to formatting only and says so.

---

## T53.9 — Golden-fixture parity (#12) — ⚠️ owner-gated

Per D53.5 this is not run without an explicit go. Deferred to the end and reported unrun if consent
does not arrive.

---

## T53.10 — The commerce capstone (#10)

One end-to-end HTTP flow: currency and rate, a shop type with EXCLUSIVE tax, a price list, a
campaign, an admin-seeded order state, then catalog → cart with two coupons → checkout part-wallet
part-card → workflow to delivered → invoice → refund. Then **change every rule** and prove the
placed order, its invoice and its refund are unchanged, while a **new** cart priced under the new
rules differs.

### Acceptance criteria

1. Entirely over HTTP — no service calls, no direct Prisma writes.
2. 🔒 After every rule changes, the order's totals, invoice and refund are byte-identical.
3. A new cart under the changed rules **differs** — the invariance is a snapshot, not a no-op.
4. A disabled feature's panel is both hidden from the read and refused on write, asserted
   separately.
5. Money assertions on exact minor-unit integers.
6. `Order.refundedCents` and the refund attempt record agree.
7. Runs inside the ordinary suite at the standard worker count.
8. A failure at any step names the step.

---

## T53.11 — A project-specific README (#9)

### Acceptance criteria

1. The first paragraph says what this actually is; no framework-template boilerplate anywhere.
2. Clean checkout to a passing suite: Node version, services, environment, migrations, seed, test
   command.
3. The documented steps are **executed** while writing it; anything that fails is fixed rather than
   written down as intended behaviour.
4. The 5435/6385 port remapping is documented where it bites.
5. All six gate commands, what each catches, and the note that CI does not run `format:check`.
6. A short map of `src/`.
7. Links to the docs that exist rather than restating them.
8. 🔒 No secret, no real host, no customer name.
9. Says what is **not** here — this is the core; a client's delivery lives in its own repository.

---

## Rules this milestone adds to other branches

Per §1 of the lane contract, a guard is a change to every branch in flight. This milestone adds
three, and they are announced here as well as in the running report:

1. **T53.1** — a stricter `resetDatabase()`. A test passing on a neighbour's leftovers starts
   failing.
2. **T53.2** — a global `beforeEach` clearing every queue double. A test reading the previous case's
   enqueue starts failing.
3. **T53.4** — a stricter organisation-scope predicate. Exemptions that were load-bearing may need
   to be re-justified rather than deleted.
