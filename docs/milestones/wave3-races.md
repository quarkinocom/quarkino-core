# Wave 3 — R: races (12 issues)

> Planning artifact. **No feature code until the owner approves.** One decision in §7 changes the
> size of two tasks and has to be answered before phase 3 starts; everything else is bounded.
>
> Companion to `docs/milestones/issue-triage-2026-09-14.md` §R (the triage that cut the waves),
> `docs/milestones/wave2-authorisation-vocabulary.md` (the wave that shipped before this one) and
> `docs/milestones/lane-contract.md`. Measurements were taken on `1cd1cc08`; every one is
> reproducible by the command quoted beside it.

## 1. Recap

**From:** twelve reported defects that are all one sentence — _a value is read, a decision is made
from what was read, and the write that acts on the decision cannot refuse._ Three are `critical`
and two of those move money or hand out a session. The codebase already contains four correct
answers to the problem, each written out with the reasoning, each local to the file that needed it,
and none of them reachable as a shared word. A fifth thing that ought to be shared — the
unique-violation predicate — exists as **26 hand-copied functions in 26 files** with **five
different bodies**, which is why the three sites in #842 have no catch: there was nothing to import.

**To:** a claim is a thing this codebase can _say_. One `isUniqueViolation`, one documented set of
four idioms with the criteria for choosing between them, and a fail-closed registry that makes every
identity-only write to a decision-bearing model declare what serialises it. The twelve reported
defects are then fixed by naming which idiom each one needed, and the tests that currently assert
each defect **as it is** are inverted in the same commit.

**Effort:** phase 1 is the vocabulary, ≈3 tasks and the one real technical risk (§8.1). Phases 2–4
are the twelve issues, ≈12 tasks, each small once phase 1 exists. Phase 5 is close-out.

**Entry criteria:** wave 2 merged (`240ca669`, `main` at `1cd1cc08`); `main` green on the
ten-command gate; no other lane live in this worktree (`for p in $(pgrep -x node); do case
"$(readlink /proc/$p/cwd)" in "$PWD"*) echo busy;; esac; done` prints nothing).

**Exit criteria (milestone DoD):** in §9.

---

## 2. The census — and why it is not the scope

### 2.1 What was measured

`scripts` kept at `.../scratchpad/cta2.ts` (to be committed as the registry in W3.3). The predicate,
stated so it can be argued with:

> a block that (1) reads a model with `findUnique`/`findFirst`, (2) branches on something it read,
> and (3) writes **that same model** with a `where` naming only identity columns — so the write
> cannot refuse.

|                                                                                                       |                                                   |
| ----------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| Prisma `update`/`delete` calls in `src/` (excluding generated, tests)                                 | **313**                                           |
| …with an identity-only `where`                                                                        | **310**                                           |
| …**check-then-act** on one model inside one block                                                     | **69**                                            |
| Prisma models carrying a decision column (`status`, `state`, `outcome`, `consumedAt`, `revokedAt`, …) | **53**                                            |
| **check-then-act sites writing a decision-bearing model**                                             | **40**, across 26 files and 20 models             |
| `SELECT … FOR UPDATE` sites — the correct heavyweight idiom                                           | **13**, in 6 files                                |
| hand-copied `isUniqueViolation`                                                                       | **26 files, 5 distinct bodies, no shared helper** |

### 2.2 Neither direction of that number is the population

**It is an upper bound.** The verification row was chosen **before the list was produced** (lane
contract §4a-quinquagies-bis) — `raiseSeriesFloor`, `src/services/numbering/numbering.service.ts:239`
— and it is a **false positive**. Its identity-only `update` is the _recovery branch_ of a fully
conditional raw `UPDATE … WHERE key = $1 AND period_key = $2 AND current_value < $3`, reached only
when that matched zero rows. Three false-positive shapes are known:

1. a `FOR UPDATE` row lock taken earlier in the same transaction — `claimOrderRefund`,
   `appendEntryLocked`, `releaseOrderCoupon`, `resolveRefundAttempt`, `attemptRenewal`;
2. a conditional raw `UPDATE` upstream, with the identity write as a recovery branch — `raiseSeriesFloor`;
3. a write whose outcome does not depend on the read at all, where last-write-wins is correct.

**And it is a floor.** `postStripeWebhook`/`handleStripeEvent` (#882) and `verifyOtp`/`consumeOtpToken`
(#1018) split the read and the write across **two functions in two modules**, and are invisible to a
per-block scan. Of the twelve issues, exactly **three** land in the census on their own
(`settlePaymentTransaction` #884, `claimPaymentTransaction` #1019, `revokeMandate` #892).

> **So the wave is scoped by the twelve issues, and the census is scoped by the registry** — a list
> of 40 sites each of which must _declare_ what serialises it. A number that is wrong in both
> directions cannot be a plan; it can be a fail-closed baseline, which is what W3.3 makes of it.

### 2.3 Two instrument failures worth keeping

Both happened while taking the numbers above, and both produced a coherent wrong answer.

**The splitter's brace was the parameter's.** v2 of the census took `src.indexOf("{", start)` as the
body's opening brace. A function with a destructured or object-typed **parameter** —
`extra: { bankRef?: string | null } = {}` — opens a brace first, so its "body" was the parameter
list and it scanned as empty. The count was **43**. Re-run with the repo's own
`test/endpoint/_meta/function-blocks.ts`, it is **69** — and the 26 dropped sites included
`settlePaymentTransaction`, _the single most obvious instance of the shape being counted_ (#884).
The repo already had the shared splitter, written for exactly this reason; hand-rolling a second one
was the whole mistake.

**`join` warned, and answered anyway.** The intersection of the census with the decision-bearing
models first came back as **11**. `join` had printed `input is not in sorted order` — a locale
collation difference — and then produced a plausible, coherent, short answer next to its own warning.
With `LC_ALL=C sort` it is **21** (and **40** after the splitter fix).

> Both belong in `docs/milestones/lane-contract.md` at close (W3.16). They are the same shape twice:
> **a measuring instrument that fails partially reports a number, not an error.**

---

## 3. The four idioms this codebase already has

Each of these is already written, already correct, and already carries the reasoning in a docblock.
None of them is reachable as a shared word, so each new site re-decides from scratch — and the twelve
issues are the sites that decided wrong.

| #     | idiom                                                                                           | the reference implementation                                                                                                           | what it costs                                                |
| ----- | ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| **A** | **conditional write** — put the precondition in the `WHERE`, treat `count === 0` as the refusal | `moveUnitAvailability`, `src/repositories/cart/reservation.repository.ts:97` (raw, because the rule compares two columns)              | nothing; the default answer                                  |
| **B** | **insert-first, catch the violation** — let a unique constraint be the claim                    | `recordReceipt` / `src/services/notifications/receipts.service.ts:20`                                                                  | a table, or a column, to be unique on                        |
| **C** | **`SELECT … FOR UPDATE`** — serialise a whole region against one row                            | `claimOrderRefund`, `src/services/order/refund-claim.ts:173`, which also documents why the gateway is called _outside_ the transaction | a lock held for the region; deadlock ordering to think about |
| **D** | **conditional write with a recovery branch** — A, plus a read that explains a zero              | `raiseSeriesFloor`, `src/services/numbering/numbering.service.ts:245`                                                                  | a second query, only on the loss                             |

`moveUnitAvailability`'s comment already names the family — _"A read-then-decide would let two
concurrent customers both pass it and both take the last piece: the BUG-WALLET-02 shape."_ The wave's
job is to turn that sentence from a local kindness into the rule.

### What the outside world says

Researched before the plan was written (`technical-research-rule`), and it agrees with the four:

- **Insert-first is the webhook answer, and SELECT-first is the named anti-pattern.** Claim the
  event id with a unique constraint _before_ applying the effect; a concurrent duplicate loses at
  the index rather than at a `SELECT` that both callers pass. This is idiom **B**, and #882 is
  precisely the SELECT-first shape ([DEV](https://dev.to/eventdock/exactly-once-webhook-processing-the-pattern-every-developer-gets-wrong-35ca),
  [The Road to Enterprise](https://theroadtoenterprise.com/blog/stripe-webhook-idempotency-production),
  [snowinch](https://www.snowinch.com/en/blog/stripe-webhook-idempotency-duplicates)).
- **The coupon race is a known CVE class, not a theoretical one.** Sylius **CVE-2026-31824**
  (CVSS 8.2) is #829 exactly — the eligibility check reads an in-memory counter, the increment
  happens at order completion, and nothing locks between the two. Stripe's own promotion codes were
  reported for the same thing (H1 #1717650). The recommended repairs are a **unique constraint on a
  redemption row** or an **atomic conditional update**, with the application-level check kept for
  fast feedback ([jsmon](https://blogs.jsmon.sh/what-is-race-condition-in-coupon-redemption-ways-to-exploit-examples-and-impact/),
  [Arcjet](https://arcjet.com/learn/race-condition-attacks),
  [DEV](https://dev.to/roxdavirox/race-conditions-in-apis-toctou-in-payments-coupons-and-rate-limiting-4l9k)).
- **⚠️ Prisma's `updateMany` is not unconditionally a conditional write.** Open Prisma issues
  [#28840](https://github.com/prisma/prisma/issues/28840) and
  [#10207](https://github.com/prisma/prisma/issues/10207) report that on **MySQL** the emitted
  `UPDATE` drops the non-primary-key predicates, so `count === 0` stops detecting the conflict, and
  [#8612](https://github.com/prisma/prisma/issues/8612) reports a `SELECT`-then-`UPDATE` shape.
  This repo is **PostgreSQL** (`prisma/schema.prisma:15`), where it should compile to one statement
  — **but nine tasks in this plan would depend on that, so W3.2 proves it in this repo instead of
  assuming it.** See §8.1.

---

## 4. The twelve issues, traced to the line

| #         | pri | where the check-then-act is                                                                                                                                                                                                                                                                   | what the write should have been                                                                 | phase |
| --------- | --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ----- |
| **#882**  | 🔴  | `postStripeWebhook` ctrl: `if (await webhookEventExists(id)) return 200;` … `await handleStripeEvent(e); await recordWebhookEvent(...)` — the claim is taken **after** the effect, so the window is the whole handler                                                                         | **B** — `create` first, catch P2002, 200 on the loss                                            | 2     |
| **#909**  | 🔴  | **not a race** — `subscribe()` `newsletter.service.ts:43`: any caller naming an email that has an account gets `setMarketingConsent(user.id, true)` with no verification at all                                                                                                               | an authorisation fix, not a claim — §5.1                                                        | 2     |
| **#1018** | 🔴  | `verifyOtp` returns `token.id`; `consumeOtpToken` (`otp-token.repository.ts:51`) writes `update({ where: { id } })` unconditionally. The docblock documents the split as deliberate                                                                                                           | **A** — `updateMany({ where: { id, consumedAt: null } })`, `count === 0` ⇒ `InvalidOtpError`    | 2     |
| **#884**  | 🟠  | `settlePaymentTransaction` (`payment-transaction.repository.ts:240`): read → `if (current.status !== "PENDING" && … "CLAIMED") return {changed:false}` → `update({where:{id}})` → `changed: true`                                                                                             | **A** — the status set moves into the `where`; `changed = count === 1`                          | 2     |
| **#1019** | 🟠  | `claimPaymentTransaction` (same file, :132) — same three lines, same `changed` flag                                                                                                                                                                                                           | **A**, identically                                                                              | 2     |
| **#863**  | 🟠  | `holdCartForCheckout` (`reservation.repository.ts:390`): `if (active.cartId !== cartId) throw; continue; // already ours`. The all-or-nothing hold defends against a **different** cart and deliberately not against the **same** one                                                         | claim the **cart**, not the piece — §7.2                                                        | 3     |
| **#829**  | 🟠  | the `USAGE_LIMIT` gate (`rules/gates.ts:142`) counts **paid orders**; nothing is claimed between applying the code and being paid                                                                                                                                                             | a redemption claim — **the wave's one open decision, §7.1**                                     | 3     |
| **#1029** | 🟠  | `decideClaimItem` (`claim.service.ts:414`): `if (item.outcome !== "PENDING") throw 409` **outside** the transaction; `claimItem.update({where:{id}})` inside. `captureChange(tx, …, { before: item })` then records the **stale** read, which is why the history shows two exits from PENDING | **A** inside the transaction, and `before` re-read there — §5.2                                 | 3     |
| **#1003** | 🟡  | `POST /admin/imports/jobs/{id}/apply` — `checkPreview` is pure, over a job already read; the nonce is cleared **after** the apply                                                                                                                                                             | **A** — claim `previewTokenHash` to `null` first, `count === 0` ⇒ 409                           | 3     |
| **#892**  | 🟡  | `revokeMandate` (`mandate.service.ts:259`) reads the row and **never consults `row.status`**: it re-calls the gateway and rewrites `UNUSABLE` → `REVOKED`, losing "nobody chose this"                                                                                                         | **A** + a status guard; `chargeMandate` twenty lines above already refuses a non-ACTIVE mandate | 3     |
| **#842**  | 🟡  | three admin writes pre-check and then write with no catch, so the loser's Prisma error escapes as a **500**. `createCouponForAdmin` is the fourth and **does** catch — it is the positive control                                                                                             | **B** — the missing catch, which W3.1 finally gives them something to import                    | 4     |
| **#808**  | ⚪  | `replaceLayoutForAdmin` — `deleteMany` then `create` inside a transaction. Atomic is not serialisable: under READ COMMITTED both delete, and the second insert violates `(adminId, widgetKey)` → 500 at 10 connections, clean at 1                                                            | **B** (`upsert` per row + delete of the remainder), or **C** on the admin row                   | 4     |

---

## 5. Corrections to the issues' premises

### 5.1 #909 is not a race, and the triage grouping should say so

It is filed under R and its title says "restore". The reproduction is **one sequential request**:

```
POST /newsletter/subscribe { email: <a real account's email> }
  → findUserByEmail hits → setMarketingConsent(user.id, true) → SUBSCRIBED
```

There is no second thread. The account branch exists because "they logged in, so the address is
verified" — true about the **address**, and it is being used to conclude something about the
**requester**, who was never authenticated. A withdrawn marketing consent is restorable by anyone
who knows the address. That is a GDPR consent defect with a race-shaped title.

**It stays in the wave** — the fix is small, its reproduction (`newsletter.test.ts:134`, currently
`it.skip`) is already written, and splitting it out buys nothing. But the artifact, the issue and the
triage doc should all stop calling it a race, because the next reader will otherwise look for a
concurrency fix and not find the defect.

### 5.2 #1029 is two defects, and the second one generalises

The reported defect is that two simultaneous decisions both succeed. The **second** is that
`captureChange(tx, "claim_item", { before: item, after: updated })` passes a `before` captured by a
read taken **before the transaction opened**. Even after the claim is fixed, a `before` read outside
the transaction that writes is a change record that can describe a transition that never happened.

`captureChange` has other callers. W3.11 fixes this one; **W3.3's registry should ask the same
question of the rest**, and if the answer is "several", that is a finding to file, not to fold in.

### 5.3 #842's fix is cheap only in this order

The issue's own diagnosis is right: the guard exists once and is missing three times. What it does
not say is that "the guard" is one of **26 copies with 5 different bodies**. Fixing #842 before W3.1
means writing a **27th**. The sequencing in §6 is not a preference.

### 5.4 #882's answer code

The title says the endpoint answers 500 so Stripe retries. The controller's own path answers 200;
the 500 arrives because the **second** concurrent delivery throws inside `handleStripeEvent` — most
often at a uniqueness constraint reached by the duplicated effect (`stripe.test.ts:192` records the
invoiceable-order variant, where a constraint elsewhere is what stops the third settlement). The
issue's conclusion is right and its mechanism is one layer deeper than stated.

---

## 6. The plan

Task ids continue the wave numbering: **W3.n**. Every task commits on its own.

### Phase 1 — the vocabulary (blocks everything else)

#### W3.1 — one `isUniqueViolation`, and a rule against a 27th `effort:M` · deps: none

**Goal / why:** three of #842's four sites have no catch because there was no import. Twenty-six
copies is not duplication, it is an absent abstraction, and every new writer re-derives it (badly:
one copy is column-aware, one inspects `driverAdapterError`, two use `instanceof`, one types `code`
as `string` and twenty-one as `unknown`).
**Personas:** 🏗️ architecture · 🧪 testing · 🔒 security (a swallowed P2002 is a silent overwrite)
**Current state:** `grep -rn "function isUniqueViolation" src/ --include=*.ts | grep -v generated`
→ 26 files, 5 distinct bodies.
**Target state:** `src/lib/db/unique-violation.ts` exports `isUniqueViolation(error)` and
`isUniqueViolationOn(error, column)`; 26 local copies deleted; a `_meta` rule fails on a local
redefinition.
**Affected files:** new `src/lib/db/unique-violation.ts`; the 26 listed above; new
`test/endpoint/_meta/db-helpers.test.ts`; `test/unit/unique-violation.test.ts`.
**Sub-tasks:**

- [ ] write the one helper, taking the **union** of what the five bodies check (P2002, both
      `instanceof` and duck-typed, `meta.target`, `driverAdapterError.cause.constraint.fields`)
- [ ] `isUniqueViolationOn` keeps the column-aware behaviour `payment-transaction.repository.ts` needs
- [ ] delete the 26, import the one
- [ ] `_meta` rule: no file outside `src/lib/db/` may declare a function matching `/isUniqueViolation/`
      **Acceptance Criteria:**

1. Given a `PrismaClientKnownRequestError` with `code: "P2002"`, When `isUniqueViolation` is called, Then it returns `true`.
2. Given a plain object `{ code: "P2002" }` (the duck-typed shape twenty-one copies accepted), Then it still returns `true` — no caller loses behaviour.
3. Given a `P2003` or a `TypeError`, Then it returns `false`.
4. Given a P2002 whose `meta.target` is `["provider_ref"]`, When `isUniqueViolationOn(e, "provider_ref")`, Then `true`; for `"id"`, `false`.
5. Given a P2002 reported only through `driverAdapterError.cause.constraint.fields` (the `subscription.service.ts` shape), Then the column-aware form still resolves it.
6. `grep -c "function isUniqueViolation" src/ -r --include=*.ts | grep -v generated` reports exactly **1**.
7. Given a new file declaring its own `isUniqueViolation`, When `_meta` runs, Then it fails naming the file.
8. The full suite is green with no scenario changed — this task changes no behaviour.
   **DoD:** all ACs covered by tests · the `_meta` rule sabotage-verified (add a 27th copy, watch it fail, restore with an inverse patch whose anchor is unique **in both directions**, F16) · no AI trace.
   **Test notes:** unit for the predicate (all five input shapes); `_meta` for the ban.
   **Risks:** the union could accept something a caller relied on rejecting — AC8 is the check, and the five bodies are all _narrower_ than the union, so the risk is a false `true`, not a false `false`.

#### W3.2 — the concurrency contract, and the proof that `updateMany` is a claim `effort:M` · deps: W3.1

**Goal / why:** nine of the twelve fixes are "move the precondition into the `where` and read the
count". If Prisma's `updateMany` weakens the predicate on this stack, all nine are no-ops that
_look_ fixed and whose tests pass sequentially. Prove it once, here, and write the four idioms down
so the next site does not re-decide.
**Personas:** 🏗️ · 🧪 · 🔒
**Current state:** four correct idioms (§3), each documented locally, none named anywhere shared.
The repo's only proven conditional write is **raw SQL** (`moveUnitAvailability`).
**Target state:** `docs/concurrency-contract.md` names A/B/C/D with the criteria for choosing;
`src/lib/db/claim.ts` exposes the thin helper the fixes use; and an integration test **proves** on
this Postgres that a conditional `updateMany` racing itself reports `count === 1` exactly once.
**Affected files:** new `docs/concurrency-contract.md`, `src/lib/db/claim.ts`,
`test/integration/conditional-update.test.ts`.
**Sub-tasks:**

- [ ] write the contract doc: the four idioms, the reference implementation of each, and _when each is wrong_
- [ ] `claim(model, where, data)` → `{ won: boolean }`, thin enough that the raw-SQL escape hatch stays obvious
- [ ] the proof test: N concurrent conditional `updateMany` on one row, exactly one `count === 1`
- [ ] **if the proof fails, the contract's default idiom becomes raw `$executeRaw`** and every
      downstream task changes shape — this is the wave's gate, not a formality
      **Acceptance Criteria:**

1. Given one row with `status = "PENDING"`, When 8 concurrent `updateMany({ where: { id, status: "PENDING" } })` run, Then exactly one reports `count === 1` and seven report `0`.
2. Given the same race through `claim()`, Then exactly one `won: true`.
3. The emitted SQL for a conditional `updateMany` is a single `UPDATE … WHERE` carrying **both** predicates (asserted from the query log, not from the count alone — a count can be right by luck).
4. Given `count === 0`, When the caller asks why, Then the contract's idiom **D** (recovery read) is documented and exercised at least once.
5. `docs/concurrency-contract.md` names all four idioms, each with a file:line reference that exists.
6. **Eight** concurrent requests, not two — the reproduction rule of §8.2 is written into the contract doc, with the `otp-verify-concurrency.test.ts` measurements as its evidence.
   **DoD:** all ACs verified · the proof test is an integration test against the real database, not a mock · the contract doc links from `docs/milestones/lane-contract.md` · no AI trace.
   **Risks:** 🔴 **AC3 is the whole task.** A green AC1 with a weakened predicate is possible on a fast machine; the query log is the only thing that answers the question.

#### W3.3 — the claim registry `effort:L` · deps: W3.2

**Goal / why:** make the 40 sites declare themselves, so a 41st cannot arrive silently and the
twelve fixes are visible as diffs in one file.
**Personas:** 🧪 · 🏗️
**Current state:** the census lives in a scratchpad script.
**Target state:** `test/endpoint/_meta/claim-sites.test.ts` recomputes the census and compares it to
a committed declaration keyed by `file::function::model`, each row carrying one of:
`conditional` · `insert-first` · `row-lock` · `recovery` · `last-write-wins` (with a stated reason) ·
`check-then-act` (with an issue number). **An undeclared site fails the suite.**
**Affected files:** new `test/endpoint/_meta/claim-sites.test.ts` and its declaration; reuses
`test/endpoint/_meta/function-blocks.ts`.
**Sub-tasks:**

- [ ] port the census, using the repo's `functionBlocks` (§2.3)
- [ ] classify all 40 by hand, each with a one-line reason
- [ ] the 12 issue sites (and the 9 not in the census) are declared `check-then-act` with their issue number
- [ ] a fourth rule: **every `last-write-wins` declaration must say why last-write-wins is correct** — a bare exemption is the wave-2 `MAY_WRITE_DIRECTLY` lesson
      **Acceptance Criteria:**

1. Given the tree as committed, When the registry runs, Then it passes and the declaration has exactly one row per detected site.
2. Given a new identity-only write to a decision-bearing model, Then the suite fails naming `file:line`.
3. Given a declaration row whose site no longer exists, Then the suite fails — **both directions**, so a fix that deletes a site must delete its row.
4. Given a `check-then-act` row, Then it must carry an issue number that exists, or the suite fails.
5. Given a `last-write-wins` row with an empty reason, Then the suite fails.
6. The registry anchors on the **write site**, never on the enclosing function, and the test says so in a comment — the wave-1 node-vs-edge lesson.
7. The nine issue sites invisible to the scan (#882, #1018, #909, #863, #829, #1003, #808 …) are declared **explicitly by file:line** so the registry covers all twelve, and a rule asserts each declared line still matches the shape it claims.
   **DoD:** all ACs · sabotage-verified in both directions · every `check-then-act` row disappears or changes class by the end of phase 4, and W3.16 asserts that · no AI trace.
   **Risks:** 🔴 a registry written to match today's tree proves nothing. AC2, AC3 and AC5 are the non-vacuity checks and each needs its own sabotage.

### Phase 2 — money and identity (the criticals)

| task     | issue | shape                                                                                                                                 | effort |
| -------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| **W3.4** | #882  | webhook event claimed **B** before the effect; loser answers 200; a handler that throws leaves no claim so Stripe's retry still works | M      |
| **W3.5** | #884  | `settlePaymentTransaction` → **A**; `changed = count === 1`                                                                           | S      |
| **W3.6** | #1019 | `claimPaymentTransaction` → **A**; **and its first reproduction** (none exists)                                                       | S      |
| **W3.7** | #1018 | `consumeOtpToken` → **A**; both callers (`auth.service.ts:114`, `two-factor-login.service.ts:258`) handle the loss                    | M      |
| **W3.8** | #909  | consent restoration: the account branch stops being a bypass — §7.3                                                                   | M      |

Each carries the same three ACs beyond its own: **(i)** the existing test that asserts the defect is
**inverted in this commit**, not deleted; **(ii)** the inversion is driven at **eight** concurrent
requests asserting a property, never a number (§8.2); **(iii)** the W3.3 row changes class.

W3.4's own ACs, as the template for the rest:

1. Given one event id delivered twice **sequentially**, Then the second answers `200 {"received":true}` and `handleStripeEvent` runs **once**.
2. Given eight **concurrent** deliveries of one event id, Then exactly one applies the effect and the order's paid transition runs **once**.
3. Given the same eight, Then no response is a 5xx.
4. Given a handler that throws, Then **no** claim row survives, so Stripe's retry re-runs it (a claim that outlives a failure is a lost payment).
5. Given two **distinct** event ids for one intent, Then both are processed — the claim is per event, not per intent (`stripe.test.ts:257`, #882's S9, stays green).
6. `stripe.test.ts` S6 and S7 are inverted: the assertions that currently name the triple settlement now assert exactly one, and their failure messages are rewritten forward.
7. Given a deposit top-up intent (`metadata.depositId`), Then the wallet is credited once — the branch that returns early is inside the claim, not outside it.

### Phase 3 — the commerce claims

| task      | issue | shape                                                                                                                 | effort |
| --------- | ----- | --------------------------------------------------------------------------------------------------------------------- | ------ |
| **W3.9**  | #863  | the **cart** is claimed for checkout, not the piece — §7.2                                                            | M      |
| **W3.10** | #829  | the redemption claim — **§7.1, the open decision**                                                                    | M–L    |
| **W3.11** | #1029 | **A** inside the transaction, and `before` re-read there (§5.2)                                                       | S      |
| **W3.12** | #1003 | the preview nonce is claimed before the apply, not spent after it                                                     | S      |
| **W3.13** | #892  | `revokeMandate` guards on status; `UNUSABLE` survives; a second delete is a 200 no-op with **no** second gateway call | S      |

### Phase 4 — the lost races that answer 500

| task      | issue | shape                                                             | effort |
| --------- | ----- | ----------------------------------------------------------------- | ------ |
| **W3.14** | #842  | the three missing catches, importing W3.1's helper; 500 → 409/404 | S      |
| **W3.15** | #808  | layout save made idempotent; 33.7% 2xx at 10 connections → 100%   | S      |

### Phase 5 — close-out

- **W3.16** — every `check-then-act` row in W3.3 is gone or reclassified, and a rule asserts the
  class `check-then-act` is **empty**; the two instrument failures of §2.3 and the reproduction rule
  of §8.2 go into `docs/milestones/lane-contract.md`.
- **W3.17** — full gate, `docs/mr/wave3-races.md`, MR, and the `Closes` list given **one issue per
  commit** (the description's reach is four — `closes-tail-drop`).

---

## 7. Decisions the owner owns

### 7.1 🔴 #829 — what is "a redemption", and when is it claimed?

The gate counts **paid orders**. Nothing is claimed between applying the code and being paid, so two
customers can both hold the last redemption of a single-use coupon for as long as checkout takes.
Three answers, and they are genuinely different products:

|                              | claim at                                      | a customer who checks out and never pays                      | complexity                                                                                                                         |
| ---------------------------- | --------------------------------------------- | ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| **(a) redemption ledger** ⭐ | **order creation**, released on cancel/expiry | holds the code until their reservation expires, then loses it | a table + a unique key + a release path — the release path already exists (`coupon-release.service.ts`)                            |
| **(b) conditional counter**  | **payment**                                   | never held it; the last redemption goes to whoever pays first | one conditional `UPDATE`; contradicts the committed comment that `timesUsed` is display-only and the gates derive from paid orders |
| **(c) reserve at apply**     | **applying the code to the cart**             | holds it for the life of the cart                             | worst — an abandoned cart eats a redemption                                                                                        |

**Recommendation: (a).** It matches what the reservation system already does with the _piece_ — a
one-of-one shop already accepts "checking out holds it, abandoning releases it", and a coupon
behaving differently from the stock beside it is the surprise. It is also the repair the CVE
literature names first (a unique redemption row), and it leaves `timesUsed` display-only, which
keeps the existing comment true. (b) is a third of the work and quietly changes the promise: a
customer can reach the payment page with a valid code and be refused there, which is the worst place
to be told.

### 7.2 🟠 #863 — a second concurrent checkout: refuse, or return the first order?

Refusing (**409**) is the smaller change and matches `checkout.piece_unavailable`. Returning the
first order is **idempotent checkout** — the industry answer, keyed on a client-supplied
`Idempotency-Key` header, and the one that makes a double-clicked Pay button harmless rather than
merely non-destructive.

**Recommendation: 409 now, idempotency key as an IDEA.** The 409 closes the defect in this wave with
no contract surface added; an idempotency key is a cross-cutting API decision that deserves its own
milestone rather than being introduced as a side effect of a bug fix. Filed as IDEA-W3.1.

### 7.3 🔴 #909 — what should the account branch do?

The branch exists to spare a logged-in customer a confirmation email. Two repairs:

- **(a) double opt-in for everybody who is not the authenticated caller** ⭐ — if the request carries
  a session whose user owns the address, subscribe immediately; otherwise send the confirmation
  email exactly as for an unknown address. No enumeration either way: both answers are `pending`.
- **(b) keep the branch, refuse only when consent was explicitly withdrawn** — smaller, and still
  lets a stranger set consent on an account that never had an opinion.

**Recommendation: (a).** It is the only one that makes the endpoint's answer independent of whether
an address has an account, which also closes the account-enumeration side of it. Note the response
shape changes for an authenticated-but-mismatched caller (`subscribed` → `pending`) — an observable
change to record in `docs/api-versioning.md` (§8.4).

---

## 8. Risks and open questions

### 8.1 🔴 `updateMany` might not be a conditional write here

Nine tasks assume `updateMany({ where: { id, status: X } })` compiles to one `UPDATE … WHERE id = …
AND status = …` and that `count` is the claim. Prisma has open issues reporting exactly that
predicate being dropped on MySQL, and a `SELECT`-then-`UPDATE` shape elsewhere. This repo is
Postgres and should be fine — **and the failure mode if it is not is nine fixes that pass their
sequential tests and change nothing.** W3.2 AC3 reads the query log rather than trusting the count.
If it fails, idiom **A**'s default becomes `$executeRaw`, as `moveUnitAvailability` already does.

### 8.2 🔴 a two-way race is not a reproduction

`test/endpoint/auth/otp-verify-concurrency.test.ts` measured it: against a returning account,
**2 → 1 session, 3 → 2, 4 → 3, 6 → 5, 8 → 8**. At n = 2 the second request's read lands after the
first request's write often enough to be flaky in-process, and the issues ask for two. Every
reproduction and every inversion in this wave uses **eight**, and asserts a **property** ("exactly
one", "more than one") rather than a count — the number is a property of the machine, the claim is
not.

### 8.3 🔴 the existing tests assert the defect, and must be inverted in the fix's own commit

Ten of the twelve issues already have a reproduction (§4). They are of two kinds and neither is
"un-skip it":

- **running and green**, asserting the defect as it is, with the inversion written into the failure
  message — #882 (`stripe.test.ts` S6/S7/S9), #863 (`create.test.ts` S4), #1029 (`claims.test.ts`),
  #892 (`payment-cards.test.ts` S6/S7), #1018 (the whole file);
- **`it.skip` placeholders** waiting for the fix — #909 (`newsletter.test.ts:134`), #842
  (`campaigns.test.ts:449`, `:785`; `coupons.test.ts:841`), #1003 (`imports.test.ts:766`).

A fix landing without its inversion turns `main` red for the right reason, which is the worst kind
of red. **#1019 and #808 have no reproduction at all** and must get one first.

### 8.4 spec and label hygiene

#1003 (200 → 409 on the losing apply), #863 (201 → 409 on the second checkout) and #909
(`subscribed` → `pending` for an unauthenticated caller) are observable contract changes. Adding a
409 is additive; changing a 200 body is not. Each needs its row in `docs/api-versioning.md` **before**
the code, and the `breaking-change` label is applied only after reading every BREAKING row and
trying to make it additive. `spec:diff` is always red locally on an API-changing branch — **do not
report 10/10** on those branches.

### 8.5 operational

- One vitest run at a time in this worktree — database shards are per **worker**, not per run.
- `TEST_WORKERS=4 npm run gate` with Node **v24.19.0**; `glab` and `scripts/gitlab/*` need **v22.14.0**.
- Concurrency tests are slow and order-sensitive; they belong in `test/integration/` where they can
  own their fixtures, except where an existing endpoint file already holds the reproduction.

### 8.6 open questions

1. §7.1 — which definition of "a redemption". **Blocks W3.10 only.**
2. §7.2 — 409 or idempotent checkout. **Recommendation stands unless the owner objects.**
3. §7.3 — which repair for the consent branch.
4. Does `captureChange` have other stale-`before` callers (§5.2)? To be answered **by W3.3**, and
   filed as its own issue if the answer is more than one.

---

## 9. Exit criteria (milestone DoD)

- [ ] all twelve issues closed, each by its own commit carrying its own `Closes`, verified by
      **diffing** the MR's refs against the closed set (`closes-audit.mjs verify`) — never by counting
- [ ] `isUniqueViolation` exists exactly once, and a `_meta` rule prevents a second
- [ ] `docs/concurrency-contract.md` names the four idioms with live file:line references
- [ ] `test/endpoint/_meta/claim-sites.test.ts` is green, covers all 40 census sites **and** the
      nine off-census issue sites, and the class `check-then-act` is **empty**
- [ ] every inverted test asserts a property at n = 8, and every one of them was watched to fail
      before the fix landed
- [ ] `docs/api-versioning.md` carries a row for each observable change, and `breaking-change` is
      applied only where it is genuinely breaking
- [ ] ten-command gate green (`TEST_WORKERS=4 npm run gate`), `spec:diff` understood rather than
      reported as passing
- [ ] `docs/mr/wave3-races.md` records every finding, including the ones not fixed
- [ ] §2.3 and §8.2 appended to `docs/milestones/lane-contract.md`
- [ ] no AI trace anywhere

---

## 10. Candidate ideas (pending owner approval — NOT in scope)

- **IDEA-W3.1: `Idempotency-Key` as a cross-cutting request contract** — one header, one table, one
  plugin; makes every double-clicked POST harmless instead of merely non-destructive. §7.2's real
  answer, and too big to smuggle into a bug fix. · next round · L
- **IDEA-W3.2: a `claim` lint rule, not just a registry** — the registry catches a new site at test
  time; an eslint rule catches it at edit time, where the author is still thinking about it. · M
- **IDEA-W3.3: `perf:bench` at 10 connections as a concurrency gate** — #808 was found by the bench
  harness refusing to write a record (33.7% 2xx, floor 99%). That harness already knows how to find
  this family; nothing schedules it against the endpoints this wave repairs. · M
- **IDEA-W3.4: audit `captureChange` for stale `before` reads** — §5.2; may be one site or twenty,
  and the answer arrives free with W3.3. · S
- **IDEA-W3.5: a webhook claim shared by all four providers** — `stripe`, `payment`, `carrier` and
  `notifications` webhooks each answer the replay question their own way; W3.4 fixes one of them. · M
