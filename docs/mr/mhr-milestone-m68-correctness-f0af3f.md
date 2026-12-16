# M68 — the round-5 correctness tail

Four defects round 5 **found and deliberately did not fix**, because fixing each inside the milestone
that found it would have buried a behaviour change in a merge request where no reviewer would be
looking for it. This lane is where that kind lands.

| issue    | what was wrong                                                                                       |
| -------- | ---------------------------------------------------------------------------------------------------- |
| **#677** | a refund could not record the gateway's own reference, so the attempt ledger could not be reconciled |
| **#678** | an indeterminate refund held its claim forever, with no operator path out                            |
| **#686** | the metered-spend alert summed minor units across currencies                                         |
| **#681** | `notify()` sent push to an email address                                                             |

**Three of the four are cases where the system already believed something it could not prove.**

> 🔴 **This merge request also contains the evidence for two security issues it does NOT fix —
> [#691](https://gitlab.example.com/quarkino/themes/quarkino-core/-/issues/691) and
> [#692](https://gitlab.example.com/quarkino/themes/quarkino-core/-/issues/692) — and they have an
> ordering hazard between them.**
>
> **#691:** fourteen shipped admin endpoints answer 403 to every actor that exists, `developer`
> included, because no capability grants `claims.*`, `membership_plans.*` or `subscriptions.*` —
> 22 of 307 declared permissions are unreachable. M40's return desk and M48's membership plans are
> built, merged and unusable.
>
> **#692:** the claim queue reads every organisation's claims — no narrowing, and no guard examines
> the model.
>
> ⚠️ **A repair to #691 alone converts a dead surface into a live cross-organisation read.** #692 first,
> or the same merge request. Both were found while confirming the scoping of a NEIGHBOURING model
> here; the section near the end has the measurements.

---

## Status

**All four tasks done — T68.1 (#677), T68.2 (#678), T68.3 (#686, both ledgers), T68.4 (#681).**

- Branch `mhr/milestone-m68-correctness-f0af3f`, worktree provisioned (`qc_r6d`, Redis 6397);
  `test/harness/worker-isolation.test.ts` passes (4/4).
- Rebased onto `origin/main` `1efe2326`; `prisma generate` + `migrate deploy` clean after it.
- All four issues claimed `status::in-progress`.
- **Gate, unpiped, each exit code read on its own line:** `TYPECHECK=0` `LINT=0` `FORMAT=0`
  `BUILD=0` `INVENTORY=0` `BUNDLES=0`, and the suite **`EXIT=0` — 651 files, 6393 passed, 1
  skipped**, searched for `Unhandled` and `ERR_STREAM` (none). `origin/main` is still `1efe2326`,
  so no rebase was owed; re-checked after the gate.
- **Delta: +6 test files, +52 tests.** `main` @ `1efe2326` is **645 files / 6341 passed / 1
  skipped**; this branch is **651 / 6393 / 1**. Both runs `EXIT=0`. The baseline was run in the main
  checkout by the coordinating session at `TEST_WORKERS=3`, not by me — the durations are therefore
  not comparable with this branch's 5-worker run, and nothing else about them is affected.

  **Both halves check out two independent ways, which is why they are quoted as facts.**

  - **Files.** `git ls-tree -r --name-only origin/main | grep -c '\.test\.ts$'` is **645** and this
    branch is **651**; vitest's own `Test Files 651` agrees with the git count, which additionally
    confirms the runner collects every test file rather than a subset.
  - **Tests.** The +52 was reconciled against the source without re-running anything: the six new
    files carry **39** (measured together), and counting `it(`/`test(` in each modified file at both
    revisions gives **+13** — `automation-alerts` +4, `order-refund-attempts` +5,
    `notification-cost-report` +2, `stripe-client` +2. 39 + 13 = **52**, which is exactly
    6393 − 6341 arrived at from the other end.

  Before the baseline existed this section published a floor of **"44 or more"**, which proved
  conservative by 8. Recorded rather than quietly overwritten: a floor that later turns out low tells
  a reader how the number was made, and in which direction it was safe to be wrong.

  ⚠️ **A `646 / 6356` pair circulated as "main" before this and was in fact M53's MR 2 branch**,
  which adds one test file of its own — a number that was real, correctly measured, and of a
  different thing. It is recorded because the digits are worthless to a later reader and the failure
  mode is not.

  The mismatch surfaced because that net (+37) was **lower than this branch's new files alone**
  (+39), which cannot happen without deleted tests, and this branch deletes none. A mismatch failing
  in a direction the arithmetic cannot produce is cheaper to chase than an off-by-one, because it
  rules out a slip immediately.

## Commits

| commit     | what                                                                              |
| ---------- | --------------------------------------------------------------------------------- |
| `a55a1247` | `docs(M68)`: the breakdown, its findings and its decisions                        |
| `6606e978` | `feat(payments)`: a refund records the gateway's own reference                    |
| `ae01554b` | `feat(orders)`: an operator can settle a refund nobody heard back about           |
| `03fb96a8` | `test(orders)`: stage the refund-resolution race behind a lock barrier            |
| `40e7c2cc` | `fix(metered)`: a spend alert compares money, not a sum across currencies         |
| `e3c76702` | `test(metered)`: a refusal costs nothing, and the guard has to say so with a cost |
| `d496cda2` | `refactor(metered)`: one place per ledger where spend becomes money               |

## Registries and pinned counts

**No pinned count moved.** Checked, not assumed:

- **`METERED_ENDPOINTS` stays 19.** Metering asks whether a call spends money or a provider quota;
  recording an operator's decision about a refund that already happened reaches no gateway. Both new
  endpoints take the derived tiers — `authenticated-read` and `authenticated-write`.
- **The capability counts are already derived, not pinned.** `system-roles.test.ts` replaced its
  20/18-then-28/26 literals with a relationship (`developer` is everything unassigned,
  `super_admin` is that minus the developer tier), and the collision-safe instrument it kept is the
  assertion demanding a **migration** behind every declared grant — which
  `20260903402000_m68_refund_resolve_capability` is. `DEVELOPER_CAPABILITIES` stays the two-entry
  literal, untouched.
- **No new model.** `OrderRefundAttempt` gains columns only, so `personal-data.ts`,
  `scoped-tables.ts`, `retention/policy.ts` and the leakage-matrix factory are unchanged. It is
  **not** in `history/registry.ts` — checked rather than reasoned about, given where M50's only
  shipped defect landed — so no `captureChange` is owed.

**Registries touched**, all append-only, nothing reflowed or re-sorted:

| file                                          | what                                                                                                   |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `authz/catalog.ts`                            | `orders.refund_resolve` appended beside `orders.reopen` (`:121`), forty lines from M57's `links` entry |
| `authz/capabilities.ts`                       | `order_refund_resolve:manage`                                                                          |
| `authz/legacy-aliases.ts`                     | its alias                                                                                              |
| `bundle-map.ts`                               | **`T30.150`**, one bundle, two endpoints, new area `admin-refund-attempts`                             |
| `endpoint-bundles.test.ts`                    | `RESERVED_BY_ANOTHER_LANE` **refilled** — 140–149, see below                                           |
| `_meta/bundle-map.test.ts`                    | `T30.150` added to the under-floor allow-list, with its reason                                         |
| `i18n/messages/{en,fa}/order-refund.ts`       | new catalogue, both locales                                                                            |
| `export-bundle.test.ts`                       | the withheld-token case gains the two new columns                                                      |
| `events/ops.events.ts`                        | `notification.spend_threshold` **gains a variable**, `unconvertible` — declared, not just interpolated |
| `events/content.events.ts`                    | `automation.spend_threshold`, the same variable                                                        |
| `reports/definitions/notification.reports.ts` | `meta.alertBasisNote` **removed**, `meta.alertBasisUnconvertible` added                                |

⚠️ **`meta.alertBasisNote` is a REMOVED response field.** Not a breaking OpenAPI change — a report's
`meta` is free-form and only its `columns` are declared — but it is a field a client could have been
reading, so it is named here rather than left in a diff. It existed solely to tell a reader the
alarm's figure was a naive cross-currency sum. **A field that exists to warn about a defect must not
outlive the defect**: leaving it would state, in the product, that a fixed bug is still live.

⚠️ **`RESERVED_BY_ANOTHER_LANE` was empty and I refilled it — 140–149.** M68's block sits ABOVE two
lanes still in flight, so the contiguity check reads the gap as a numbering error. Reserved as WHOLE
blocks per the standing rule beside it (M55 140–144, M56 145–149), including the 146–149 the
coordinator says M56 released: reserving one too many costs a prune the self-cleaning assertion
already points at, reserving one too few costs a red build on somebody else's merge.

## Guards verified by sabotage

Each: commit first, break, **read the failure**, restore with `git checkout --` on a clean tracked
file, verify with `sha256sum -c`.

| #   | the break                                                                                                                  | what failed, and on what                                                                                                                                                                                              |
| --- | -------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `answerAttempt`'s optional reference collapses to a `NONE` default — the edit somebody tidying an optional away would make | `🔒 AC4 — an unanswered call leaves BOTH null` failed on **`expected 'NONE' to be null`**, plus the refusal case. Not "a column differs": the message names the fact.                                                 |
| 2   | `refundPaymentIntent` returns `json.payment_intent` instead of `json.id`                                                   | `returns the REFUND's id, not the payment intent's` failed on **`expected 'pi_3Nk…' to be 're_3Nk…'`** — the failure mode the recorded fixture exists to catch.                                                       |
| 4   | `convertSpend` adds `row.costMinor` whatever its currency — the naive sum #686 reported, put back                          | **8 tests across 3 files.** The two ledgers' AC 1 cases on **`expected 1500 to be 1450`**, and both alert payloads on **`expected '1200' to be '700'`**. The number itself names the defect.                          |
| 5   | the `no_rate` branch drops the row instead of naming it — silent exclusion                                                 | 3 tests, on **`expected '' to be '500 USD'`**. 🔴 The **total stayed right** (700) under this break: only the named list moves, which is exactly why AC 2 needs its own assertion.                                    |
| 7   | the target currency is looked up eagerly instead of lazily — the "tidy the lazy away" edit                                 | **7 tests**, including four of M45's own, on **`expected [] to include 'automation.spend_threshold'`** and **`expected +0 to be 4000`**.                                                                              |
| 8   | the report computes the basis itself with a naive sum — one side only, the alert untouched                                 | 2 tests, on `expected 1500 to be 1450` and `expected 1200 to be 700`.                                                                                                                                                 |
| 8b  | the report computes it with a SECOND call to the same converter — a duplicate, correct that day                            | 🔴 **NOTHING FAILED. 16 of 16 green**, including the case that runs the alarm for real and compares its payload with the report's. See below.                                                                         |
| 8c  | the same duplicate, against the structural guard written in answer to 8b                                                   | `🔒 exactly two modules call the converter` failed, **naming the third file**. The 16 behavioural tests stayed green under the identical break.                                                                       |
| 9   | the `REFUSED` exclusion removed from both spend reads, with refusals carrying a real cost                                  | 2 tests, on **`expected 1900 to be 1000`** and **`expected 1400 to be 500`** — money the instance was never charged.                                                                                                  |
| 10  | #681's ternary put back in both branches — the defect exactly as reported                                                  | 3 tests. AC 5 failed on **`expected [] to deeply equal ['cmtkj8ub…']`** — the provider's own query returning NO devices, which is the defect's whole signature — and AC 3 on a job queued that should not have been.  |
| 11  | `email` pointed at `"user"` in `CHANNEL_ADDRESSING` (the DoD names this one)                                               | 5 tests. The structural one on **`expected ['email','inbox','push'] to deeply equal ['inbox','push']`**, AC 6 on an id where an address belongs, and **three of M10's own** `notify()` tests.                         |
| 12  | `push`'s entry deleted outright                                                                                            | **Both halves, as the DoD asks.** `tsc` on **`TS2741: Property 'push' is missing`**, and 4 runtime failures naming `push` and `WEB_PUSH` — the type is the first guard, the test is for somebody widening it by hand. |

All twelve restored (`sha256sum -c` OK), all suites green again.

### 🔴 Sabotage 8b is the finding of this task: the agreement assertion was worth nothing

#349 AC 6 and #686 AC 4 ask that the alert and the cost report agree about what a period cost, and
the suite asserted it the obvious way — run the alarm for real, compare its payload with the
report's `meta.alertBasisMinor`. Replacing the report's basis with a **second call to the same
converter**, arithmetically correct that day, left **all sixteen tests green**.

That is the honest result, and it generalises: **comparing two numbers cannot see a second
implementation while it still agrees.** It sees the day it stops agreeing, which for the control an
uncapped-spend policy rests its whole weight on is a bill nobody expected.

So the answer is structural, not another assertion. `notificationSpendBasis()` and the automation
ledger's `spendBasis()` are now the **only** callers of `convertSpend`, and `spend-basis.test.ts`
holds that by NAME rather than by count, with comments stripped so the two policy notes can keep
naming the function in prose. Sabotage 8c is 8b run again against it: the structural guard is the
only thing that fails, and it names the file that duplicated the computation.

### ⚠️ And a restore went wrong, in the way the rule exists to prevent

Sabotage 8c was run against a file whose refactor was **not yet committed**. `git checkout --` did
exactly what it says — restored from `HEAD` — and took the refactor with the sabotage. Re-applied
and re-verified; nothing was lost. It is recorded because the rule reads like a preference about
_where_ to restore from, and it is not: the restore is only a restore if the file was committed
first. **Commit, then break.**

### 🔴 Sabotage 7 is a fail-open I introduced myself, and the tests for it were written after it

The first version of `convertSpend` resolved the target currency up front. That is the obvious
shape, it typechecks, and against a seeded test database it passes — and it would have made **every
instance that has never touched the `Currency` table report a spend of zero and never fire its
alarm.** Both ledgers stamp the instance's own `usageCurrency` on every row, so that is not an edge
case: it is the default deployment.

A fix to the one control an uncapped-spend policy rests on, switching that control off. It surfaced
because the automation alerts went quiet in a run where nothing was seeded — not because anything
asserted it. Spend already in the target currency now sums without consulting the currency table at
all, and three tests seed **nothing** on purpose to hold that.

### 🔴 Sabotage 3 is a finding in its own right — a race that reported a broken lock as working

The first version of the AC 6 concurrency test was two bare `resolveRefundAttempt` calls under
`Promise.allSettled`. With the `FOR UPDATE` removed it **failed once in three runs and passed twice**:
the two calls do not reliably overlap, because the first is created first and is usually through its
deciding read before the second has started.

A test that reports a broken money lock as working two times out of three is worse than no test —
it is the one a later reader keeps. Rewritten (`03fb96a8`) so a third transaction holds the order's
row lock and both resolutions queue on the same row before either has decided anything; releasing the
holder starts them from one line. It now fails **3 of 3** under the same break.

### 🔴 And sabotage 6 demonstrates #688 rather than arguing it

With the organisation narrowing removed — a live cross-organisation read **and write** on
`/admin/refund-attempts` — `organization-scope-reads.test.ts`, `organization-scope.test.ts` and
`organization-leakage-matrix.test.ts` were run together: **3 files, 60 tests, all green.** The guards
have no verdict about this model because `scopingColumns()` never yields it. That is a reproducible
demonstration for #688's audit, and it is why the two-organisation case in the bundle asserts its own
corpus before its verdict.

**A third guard was verified by the compiler rather than by a test, and it is worth naming:** widening
the port turned **ten** test doubles red at `typecheck` because they returned `Promise<void>`
(`TS2322: 'void' is not assignable to 'RefundReference'`). That is #677's DoD — "the port change must
not be additive-with-a-default in a way that lets a provider silently return nothing" — holding as a
type obligation. An optional field would have left all ten silently returning no reference.

## Decisions

Recorded in full in `docs/milestones/M68-correctness-tail.md` (D68.1–D68.8). The two a reviewer
should read first:

- **D68.2** — the reference is **two** columns, `refundRef` + `refundRefSource`, so null never means
  two things: `null`/`null` is _has not answered yet_, `NONE` is _this gateway issues no reference_,
  `OPERATOR` is _a person entered it_.
- **D68.3** — `RefundAttemptOutcome` does **not** grow. A human decision is `resolvedAt` +
  `resolvedByActorId` + `resolutionNote`, and `answeredAt` stays null: **`answeredAt` means the
  gateway answered, `resolvedAt` means a person decided.** New enum values would have obliged every
  sum over `SUCCEEDED` to be widened — the invisible behaviour change this lane exists to avoid.

## Coordinator rulings

- **Q68.1 — fix both.** The AI-automation spend alert (`automation.repository.ts:78` over
  `ModelUsage`) carries the identical defect. Ruled in scope: a policy that declines a ceiling rests
  its whole weight on the alert, so these are a **control**, and shipping the converter while leaving
  the identical defect live in the sibling instance of that control is half a fix. Post the evidence
  on #686 so M61 does not re-find it. Stop and report if it costs more than one call site.
- **D68.8 — approved**, #677 built before #678.
- **D68.5 — approved**, and #686 AC 1 is being amended on GitLab: the coordinator wrote "exactly as
  #349's report does" believing the report froze both cost and FX at send time. It does not.

## Acceptance criteria

**#678 — all eight met.** AC 1/2 as two cases (FAILED releases, SUCCEEDED moves nothing); AC 3 as
`resolvedAt` set with `answeredAt` null; AC 4 by message key, both terminal outcomes; AC 5 by
BUILDING an operator who holds `orders:manage` and one who also holds the resolution grant; AC 6 by
the staged race; AC 7 by the D50.15 invariant asserted over both resolutions; AC 8 by the queue,
including the case that a fresh `PENDING` is excluded. D50.15 in the M50 breakdown now points here
instead of recording the gap.

**#681 — all six met.**

| AC  | how                                                                                                                                        |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | `CHANNEL_ADDRESSING` declares it per kind; `destination` carries the user id for `inbox` and `push`, from one lookup rather than a ternary |
| 2   | email and SMS still carry the address — asserted on the SHIPPED `order.confirmation`, against a recipient who HAS an id                    |
| 3   | a push recipient with no account is a `SKIPPED` row reading `no account for the push kind`, and nothing is queued                          |
| 4   | `channel-addressing.test.ts`, corpus derived from `CHANNEL_KINDS` — plus the `Record<ChannelKind, …>` type, which fails first              |
| 5   | the end-to-end case: a seeded `PushSubscription`, and **the provider's own `listPushSubscriptions(destination)`** returns it               |
| 6   | the email case above, plus 40 tests across five send-path suites unchanged; **no event was added or removed** (registry executed: 103)     |

⚠️ **AC 5 extends the registry for the test file rather than declaring `push` on a shipped event, and
that is the conservative reading, not the expedient one.** `registry.ts` freezes its map at module
load and exposes no runtime seam (F68.6). Declaring `push` on one of the 103 shipped events to make
the test possible would change that event's behaviour — which is precisely what **AC 6 forbids**, the
criterion the same test serves. So the mock delegates every other key to the real registry, the shape
`admin-notification-channels.test.ts:19` and four others already use for the provider registry.

🔴 **The issue names one ternary; there were two** (F68.5). `notify.ts:407` for addressed recipients
and `:435` for anonymous ones. Fixing only the cited line would have left the second live, and the
anonymous branch is the worse of the two — it usually has no account at all.

**#686 — all six met, on BOTH metered ledgers.**

| AC  | how                                                                                                                                       |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | grouped by currency in the repository, converted by `convertSpend`; two-currency cases on both ledgers assert **1450, `not.toBe(1500)`**  |
| 2   | unconvertible spend kept whole and named — in the report's `meta`, in the alert body, and as a declared event variable in both catalogues |
| 3   | the unit stated on `SPEND_ALERT_KEY` and `USAGE_CURRENCY_KEY` in both policy notes, with what the honest answer used to be                |
| 4   | one function per ledger, held **structurally** by `spend-basis.test.ts` — the behavioural assertion could not do it (sabotage 8b)         |
| 5   | `meta.alertBasisNote` removed, `alertBasisMinor` re-noted, `alertBasisUnconvertible` added                                                |
| 6   | the agreement case runs the alarm for real and compares its payload with the report's, on the two-currency fixture                        |

⚠️ **AC 1 is met as amended (D68.5)**: conversion is at ONE instant per call, not at each attempt's
own rate. The cost stays frozen at send time and a closed period never converts at today's rate —
both of the dimensions the criterion was protecting. Per-attempt rates would make AC 4 and AC 6
impossible by construction, since the report converts per source currency at `min(window.to, now)`.

**The automation twin was ruled in scope (Q68.1) and is done**, including a guard that did not
exist: every test in `automation-alerts.test.ts` billed in ONE currency, where the converted total
and the naive sum coincide — so all eight passed against the defect and none of them was coverage of
it. Three cases were added there, plus the costed-refusal case on both ledgers.

**#677 — now complete.** AC 6 landed with T68.2: an operator-entered reference is recorded as
`OPERATOR`, never `GATEWAY`.

Its own criteria, for the record:

| AC  | how                                                                                                                              |
| --- | -------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `RefundReference` is a union; the reference is optional **at the provider level** by having a `none` branch, not by being absent |
| 2   | Stripe returns the refund's `id`, asserted against a recorded `/v1/refunds` body with `payment_intent` intact beside it          |
| 3   | the offline provider returns `{ kind: "none", reason }` — declared and tested, never an empty string                             |
| 4   | the two columns; `null`/`null` vs `NONE`/`null` has its own case, and sabotage 1 is the one that proves it                       |
| 5   | a row shaped as M50's writer left it keeps both columns null, and is asserted `not.toBe(providerRef)`                            |
| 6   | met in T68.2 — an operator-entered reference is recorded as `OPERATOR`, never as `GATEWAY`                                       |
| 7   | plain columns, not boxed; rendered to an operator, withheld from the person's export (D68.6)                                     |

## Found here, not fixed here — two issues filed

Both came out of confirming an organisation-scoping suspicion on a **neighbouring** model, and
neither belongs in this merge request: one is a milestone's worth of work, the other has an ordering
hazard against it.

- 🔴 **#691 — three admin resources are gated on permissions no capability grants.** Expanding every
  capability in `CAPABILITIES` and diffing against every declared permission: **22 of 307 are
  unreachable**. **Fourteen shipped endpoints answer 403 to every actor that exists, including
  `developer`** — M40's entire return desk and M48's membership plans, built, reviewed, merged and
  unusable. It survived because **a 403 from an ungrantable permission is indistinguishable from a
  403 for an ordinary refusal**: every "an unauthorised actor is refused" test passes, more easily
  than it should, because the surface refuses everyone.
- 🔴 **#692 — the claim queue reads every organisation's claims.** `listClaimQueue` spreads the
  contract's `where` into `prisma.claim.findMany` with no narrowing, and the controller has no
  acting organisation to pass. Measured: 2 rows, 2 total, both organisations. `Claim` is
  `scoped("Order")`, so neither organisation guard examines it — the same gap this lane demonstrated
  for `OrderRefundAttempt` (#688), found by looking at the **first** neighbour in that class.

⚠️ **The two have an ordering hazard and it is written on both.** Granting a capability that carries
`claims.list` while #692 stands converts a dead surface into a live cross-organisation read. #692
first, or the same merge request.

The probe that produced this was **run and then deleted** — evidence for a report, not a fixture
this lane owns. One method note from it, because it nearly cost the finding: the probe's assertion
sat inside `if (statusCode === 200)`, so a 403 skipped it and the runner reported green with
`console.log` silenced. **A probe whose negative result is a pass is not a probe.**

## Status of the four issues

| issue | state                                                          |
| ----- | -------------------------------------------------------------- |
| #677  | all seven ACs met, AC 6 completed in T68.2                     |
| #678  | all eight ACs met                                              |
| #686  | all six met, on BOTH metered ledgers; AC 1 as amended by D68.5 |
| #681  | all six met                                                    |

---

## 🔴 This merge request is BREAKING — and not in the way the neighbouring lane's is

`npm run spec:diff -- --base $(git merge-base HEAD origin/main)` → **3 breaking, exit 1**:

```
POST  /admin/auth/login  — 200 `admin.capabilities[]` may now be `order_refund_resolve:manage`
GET   /admin/auth/me     — 200 `admin.capabilities[]` may now be `order_refund_resolve:manage`
PATCH /admin/auth/me     — 200 `admin.capabilities[]` may now be `order_refund_resolve:manage`
```

Plus four additive: the two new `/admin/refund-attempts` paths, and the same value admitted into the
`capabilities[]` **request** enum on `POST /admin/roles` and `PUT /admin/roles/{id}/capabilities`.

**Registering a capability widens a published response enum**, and it reaches three authentication
endpoints this milestone never touched. Nothing here added a route to `/admin/auth`; the breakage
comes from one line in `src/services/authz/catalog.ts`. That is why it was nearly missed — a lane
that adds no endpoint in an area reasonably concludes it cannot break that area, and never runs the
check. Found because M56 hit the identical shape and said so.

### ⚠️ The mitigation that applies to M56 does NOT apply here

M56's `history:search` is `UNASSIGNED_BY_DEFAULT`, so its enum domain widens while no deployed
client's response contents change. **Mine is granted on migration.**
`20260903402000_m68_refund_resolve_capability` inserts `order_refund_resolve:manage` for
`role_sys_developer` and `role_sys_super_admin`. So from the first request after deploy, **every
developer and super-admin sees a new value in `admin.capabilities[]`** — the response contents
change for real, for the two highest roles, on day one.

A client with an exhaustive `switch` over that array, and no default branch, meets a value it has no
case for. That is the concrete risk; it is small in likelihood and it is not zero, and it should not
be described with M56's sentence because M56's sentence is not true of this change.

**Not a defect and nothing to fix** — a capability that no role holds is a gate nobody can pass
(#691 is what that looks like when it is left that way). The grant is the correct behaviour; the
label is the disclosure.

---

Closes #677
Closes #678
Closes #686
Closes #681

⚠️ **Deliberately NOT closed by this merge request:** #691, #692, #688, #695, #696, #697. The first
two were found by this lane and the evidence for them is in the section above; none is fixed here.
#691 and #692 have an ordering hazard between them — repairing #691 alone converts a dead surface into
a live cross-organisation read.
